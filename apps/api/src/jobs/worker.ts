import { hostname } from "node:os";
import { sql, withContext, type Db, type Tx } from "@pb/db";
import {
  CalendarError,
  type CalendarProvider,
  type CalendarTokens,
  type EmailProvider,
} from "@pb/providers";
import type { Config } from "../config.js";
import type { Encryptor } from "../lib/crypto.js";
import {
  appointmentEmail,
  manageUrl,
  openManageToken,
  registrationEmail,
  whereText,
  type AppointmentJson,
  type RegistrationJson,
} from "../domain/scheduling.js";

export interface WorkerDeps {
  db: Db;
  email: EmailProvider;
  calendars: CalendarProvider[];
  encryptor: Encryptor;
  config: Config;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

interface Job {
  id: string;
  kind: string;
  org_id: string | null;
  payload: Record<string, unknown>;
  attempts: number;
}

interface Connection {
  id: string;
  orgId: string;
  userId: string;
  provider: CalendarProvider["name"];
  calendarId: string;
  tokensEnc: string;
  horizonDays: number;
}

/** A job that should stop without retrying (its work no longer applies). */
class Skip extends Error {}

export const calendarTokenContext = (orgId: string, userId: string) =>
  `calendar:${orgId}:${userId}`;

/**
 * Runs background jobs from the Postgres queue, inside the API service. Each
 * job is claimed with FOR UPDATE SKIP LOCKED, so several API instances can run
 * workers side by side; a job whose worker died is taken again after five minutes.
 * Database steps run in short transactions; calls to calendars and email happen
 * between them, never inside one.
 */
export class JobWorker {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private readonly name = `${hostname()}:${process.pid}`;

  constructor(
    private readonly d: WorkerDeps,
    private readonly opts = { intervalMs: 15_000, syncEveryMinutes: 15 },
  ) {}

  private tx<T>(fn: (tx: Tx) => Promise<T>) {
    return withContext(this.d.db, { userId: null }, async (tx) => {
      await sql`SELECT set_config('app.job_worker', 'on', true)`.execute(tx);
      return fn(tx);
    });
  }

  start() {
    if (this.timer) return;
    const tick = () => {
      this.running ??= this.runOnce()
        .then(() => undefined)
        .catch((e) => this.d.log?.("job worker tick failed", { error: String(e) }))
        .finally(() => {
          this.running = null;
        });
    };
    this.timer = setInterval(tick, this.opts.intervalMs);
    this.timer.unref();
    tick();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Queues due calendar syncs, then works through due jobs. Returns how many ran. */
  async runOnce(max = 100): Promise<number> {
    await this.tx((tx) =>
      sql`SELECT app.enqueue_calendar_syncs(${this.opts.syncEveryMinutes})`.execute(tx),
    );
    let done = 0;
    while (done < max) {
      const jobs = await this.tx(
        async (tx) =>
          (await sql<Job>`SELECT * FROM app.claim_jobs(${this.name}, 10)`.execute(tx)).rows,
      );
      if (!jobs.length) break;
      for (const job of jobs) {
        let error: string | null = null;
        try {
          await this.handle(job);
        } catch (e) {
          if (!(e instanceof Skip)) {
            error = e instanceof Error ? e.message : String(e);
            this.d.log?.("job failed", {
              id: job.id,
              kind: job.kind,
              attempt: job.attempts,
              error,
            });
          }
        }
        await this.tx((tx) => sql`SELECT app.finish_job(${job.id}::bigint, ${error})`.execute(tx));
        done++;
      }
    }
    return done;
  }

  private async handle(job: Job) {
    switch (job.kind) {
      case "appointment.reminder":
        return this.reminder(job);
      case "calendar.push":
        return this.push(String(job.payload.appointmentId));
      case "calendar.sync":
        return this.sync(String(job.payload.connectionId));
      case "registration.promoted":
        return this.promoted(String(job.payload.registrationId));
      default:
        throw new Error(`Unknown job kind ${job.kind}`);
    }
  }

  private hasModule(orgId: string, key: string) {
    return this.tx(
      async (tx) =>
        (
          await sql<{ on: boolean }>`SELECT app.has_module(${orgId}::uuid, ${key}) AS on`.execute(
            tx,
          )
        ).rows[0]!.on,
    );
  }

  private appointment(id: string) {
    return this.tx(
      async (tx) =>
        (
          await sql<{
            r: AppointmentJson | null;
          }>`SELECT app.job_appointment(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
  }

  private async reminder(job: Job) {
    const a = await this.appointment(String(job.payload.appointmentId));
    // Moved or cancelled since this was queued: a newer reminder (or none) applies.
    if (
      !a ||
      a.status !== "booked" ||
      new Date(a.startsAt).getTime() !== new Date(String(job.payload.startsAt)).getTime()
    )
      throw new Skip();
    if (!(await this.hasModule(a.org.id, "reminders"))) throw new Skip();
    const token = openManageToken(this.d.encryptor, "appointment", a.manageTokenEnc);
    const msg = appointmentEmail("reminder", a, {
      from: this.d.config.EMAIL_FROM,
      manage: manageUrl(this.d.config.PORTAL_URL, a.org.slug, "appointment", token),
      minutesBefore: Number(job.payload.minutesBefore),
    });
    if (msg) await this.d.email.send({ ...msg, from: this.d.config.EMAIL_FROM });
  }

  private async promoted(id: string) {
    const r = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: RegistrationJson | null;
          }>`SELECT app.job_registration(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!r || r.status !== "confirmed") throw new Skip();
    const token = openManageToken(this.d.encryptor, "registration", r.manageTokenEnc);
    const msg = registrationEmail("promoted", r, {
      from: this.d.config.EMAIL_FROM,
      manage: manageUrl(this.d.config.PORTAL_URL, r.org.slug, "registration", token),
    });
    if (msg) await this.d.email.send({ ...msg, from: this.d.config.EMAIL_FROM });
  }

  // --- Calendars --------------------------------------------------------------

  private connection(by: { id: string } | { orgId: string; userId: string }) {
    return this.tx(async (tx) => {
      const r =
        "id" in by
          ? await sql<{
              r: Connection | null;
            }>`SELECT app.job_calendar_connection(${by.id}::uuid, NULL, NULL) AS r`.execute(tx)
          : await sql<{
              r: Connection | null;
            }>`SELECT app.job_calendar_connection(NULL, ${by.orgId}::uuid, ${by.userId}::uuid) AS r`.execute(
              tx,
            );
      return r.rows[0]!.r;
    });
  }

  private provider(c: Connection) {
    const p = this.d.calendars.find((x) => x.name === c.provider);
    if (!p) throw new Error(`The ${c.provider} calendar is not configured on this server.`);
    return p;
  }

  /** Decrypts the tokens, refreshing (and saving) them when they are about to expire. */
  private async tokens(c: Connection, p: CalendarProvider): Promise<CalendarTokens> {
    const ctx = calendarTokenContext(c.orgId, c.userId);
    const raw = JSON.parse(this.d.encryptor.decrypt(c.tokensEnc, ctx)) as {
      accessToken: string;
      refreshToken: string;
      expiresAt: string;
    };
    let t: CalendarTokens = { ...raw, expiresAt: new Date(raw.expiresAt) };
    if (t.expiresAt.getTime() - Date.now() < 120_000) {
      t = await this.guard(c, () => p.refreshTokens(t));
      const enc = this.d.encryptor.encrypt(JSON.stringify(t), ctx);
      await this.tx((tx) =>
        sql`SELECT app.update_calendar_tokens(${c.id}::uuid, ${enc})`.execute(tx),
      );
    }
    return t;
  }

  /** Refused tokens mark the connection for reconnecting and stop retries. */
  private async guard<T>(c: Connection, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof CalendarError && e.needsReconnect) {
        await this.tx((tx) =>
          sql`SELECT app.mark_calendar_error(${c.id}::uuid, ${"Please reconnect your calendar. " + e.message})`.execute(
            tx,
          ),
        );
        throw new Skip();
      }
      throw e;
    }
  }

  private async push(appointmentId: string) {
    const a = await this.appointment(appointmentId);
    if (!a) throw new Skip();
    if (!(await this.hasModule(a.org.id, "calendar_sync"))) throw new Skip();
    const current = await this.connection({ orgId: a.org.id, userId: a.staff.id });
    const setEvent = (conn: string | null, eventId: string | null) =>
      this.tx((tx) =>
        sql`SELECT app.set_appointment_calendar_event(${a.id}::uuid, ${conn}::uuid, ${eventId})`.execute(
          tx,
        ),
      );

    // An entry on a calendar that is no longer this booking's: take it off.
    if (
      a.calendarEventId &&
      a.calendarConnectionId &&
      (a.status !== "booked" || a.calendarConnectionId !== current?.id)
    ) {
      const old = await this.connection({ id: a.calendarConnectionId });
      if (old) {
        const p = this.provider(old);
        const t = await this.tokens(old, p);
        await this.guard(old, () => p.deleteEvent(t, a.calendarEventId!));
      }
      await setEvent(null, null);
      a.calendarEventId = null;
    }
    if (a.status !== "booked" || !current) return;

    const p = this.provider(current);
    const t = await this.tokens(current, p);
    const entry = {
      title: `${a.service.name}: ${[a.contact.firstName, a.contact.lastName].filter(Boolean).join(" ")}`,
      description: [a.notes, `Booked through ${a.org.name}.`].filter(Boolean).join("\n\n"),
      start: new Date(a.startsAt),
      end: new Date(a.endsAt),
      timezone: a.timezone,
      location: whereText(a),
    };
    if (a.calendarEventId) {
      try {
        await this.guard(current, () => p.updateEvent(t, a.calendarEventId!, entry));
        return;
      } catch (e) {
        // Deleted on the calendar side: make it again.
        if (!(e instanceof CalendarError && (e.status === 404 || e.status === 410))) throw e;
      }
    }
    const made = await this.guard(current, () => p.createEvent(t, entry));
    await setEvent(current.id, made.id);
  }

  private async sync(connectionId: string) {
    const c = await this.connection({ id: connectionId });
    if (!c) throw new Skip();
    if (!(await this.hasModule(c.orgId, "calendar_sync"))) throw new Skip();
    const p = this.provider(c);
    const t = await this.tokens(c, p);
    const from = new Date(Date.now() - 24 * 3600_000);
    const to = new Date(Date.now() + (c.horizonDays + 1) * 24 * 3600_000);
    const busy = await this.guard(c, () => p.listBusy(t, { from, to }));
    const blocks = busy.map((b) => ({ start: b.start.toISOString(), end: b.end.toISOString() }));
    await this.tx((tx) =>
      sql`SELECT app.replace_busy_blocks(${c.id}::uuid, ${from.toISOString()}::timestamptz,
            ${to.toISOString()}::timestamptz, ${JSON.stringify(blocks)}::jsonb, NULL)`.execute(tx),
    );
  }
}
