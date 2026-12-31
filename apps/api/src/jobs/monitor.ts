import { sql, withContext, type Db, type Tx } from "@pb/db";
import type { EmailProvider } from "@pb/providers";
import type { Config } from "../config.js";

/**
 * Watches the platform from inside the API and emails the studio when
 * something breaks: the background worker stops, jobs pile up or fail, a
 * webhook keeps being rejected, server errors spike, the nightly B2 backup
 * hasn't succeeded in 36 hours, or the restore test is
 * overdue. Each alert goes out at most once per window, across every API
 * instance. An outside uptime checker on /api/health/ready covers the API
 * itself being down, which this can't report.
 */

export interface Health {
  checkedAt: string;
  lastBeatAt: string | null;
  workers: { name: string; beatAt: string; detail: Record<string, unknown> }[];
  jobs: {
    waiting: number;
    overdue: number;
    oldestOverdueAt: string | null;
    failedLastDay: number;
    retrying: number;
    recentFailures: {
      id: number;
      kind: string;
      attempts: number;
      error: string | null;
      failedAt: string;
    }[];
  };
  webhooks: Record<string, number>;
  serverErrorsLastHour: number;
  serverErrors: { route: string; at: string; detail: Record<string, unknown> }[];
  alerts: { key: string; at: string; detail: Record<string, unknown> }[];
  lastRestoreTest: { at: string; detail: Record<string, unknown> } | null;
  lastBackup?: { at: string; detail: Record<string, unknown> } | null;
  lastBackupFailure?: { at: string; detail: Record<string, unknown> } | null;
  alertTo: string[];
}

export interface Problem {
  /** Same key, same alert: sent once per window. */
  key: string;
  windowMinutes: number;
  title: string;
  detail: string;
}

const MIN = 60_000;
export const THRESHOLDS = {
  workerStaleMinutes: 10,
  overdueMinutes: 15,
  webhookRejections: 5,
  serverErrors: 5,
  restoreTestDays: 35,
  backupHours: 36,
};

/** What's wrong, in plain words, from one health reading. */
export function problems(
  h: Health,
  o: { now: number; startedAt: number; expectWorker: boolean; production: boolean; config: Config },
): Problem[] {
  const out: Problem[] = [];
  const ago = (t: string) => Math.round((o.now - Date.parse(t)) / MIN);
  if (o.expectWorker && o.now - o.startedAt > THRESHOLDS.workerStaleMinutes * MIN) {
    const last = h.lastBeatAt ? ago(h.lastBeatAt) : null;
    if (last === null || last >= THRESHOLDS.workerStaleMinutes)
      out.push({
        key: "worker_stalled",
        windowMinutes: 60,
        title: "Background jobs have stopped",
        detail:
          last === null
            ? "No background worker has checked in. Reminders, emails, texts and billing are not going out."
            : `No background worker has checked in for ${last} minutes. Reminders, emails, texts and billing are waiting.`,
      });
  }
  if (
    h.jobs.overdue > 0 &&
    h.jobs.oldestOverdueAt &&
    ago(h.jobs.oldestOverdueAt) >= THRESHOLDS.overdueMinutes
  )
    out.push({
      key: "jobs_overdue",
      windowMinutes: 60,
      title: "Background jobs are running late",
      detail: `${h.jobs.overdue} job${h.jobs.overdue === 1 ? " is" : "s are"} overdue; the oldest was due ${ago(h.jobs.oldestOverdueAt)} minutes ago.`,
    });
  const fresh = h.jobs.recentFailures.filter((f) => o.now - Date.parse(f.failedAt) < 60 * MIN);
  if (fresh.length)
    out.push({
      key: "jobs_failed",
      windowMinutes: 60,
      title: "Background jobs gave up",
      detail: `${fresh.length} job${fresh.length === 1 ? "" : "s"} failed after every retry in the last hour: ${[
        ...new Set(fresh.map((f) => f.kind)),
      ].join(", ")}. Latest error: ${fresh[0]!.error ?? "none recorded"}`,
    });
  for (const [source, n] of Object.entries(h.webhooks))
    if (n >= THRESHOLDS.webhookRejections)
      out.push({
        key: `webhook_rejected:${source}`,
        windowMinutes: 60,
        title: `${source} webhooks are being rejected`,
        detail: `${n} ${source} webhooks failed their signature check in the last hour. Check the signing secret, or someone may be sending fake events.`,
      });
  if (h.serverErrorsLastHour >= THRESHOLDS.serverErrors)
    out.push({
      key: "server_errors",
      windowMinutes: 60,
      title: "The API is returning errors",
      detail: `${h.serverErrorsLastHour} requests failed with a server error in the last hour, most recently on ${h.serverErrors[0]?.route ?? "an unknown route"}.`,
    });
  if (o.production) {
    const days = h.lastRestoreTest ? ago(h.lastRestoreTest.at) / 1440 : null;
    if (days === null || days > THRESHOLDS.restoreTestDays)
      out.push({
        key: "restore_test",
        windowMinutes: 24 * 60,
        title: "The backup restore test is overdue",
        detail:
          days === null
            ? "No backup has been test-restored yet. Run the restore drill (docs/operations.md) before clients rely on it."
            : `The last backup restore test was ${Math.floor(days)} days ago. Run the restore drill (docs/operations.md).`,
      });
    const hours = h.lastBackup ? ago(h.lastBackup.at) / 60 : null;
    if (hours === null || hours > THRESHOLDS.backupHours) {
      const failed = h.lastBackupFailure?.detail.error;
      out.push({
        key: "backup",
        windowMinutes: 24 * 60,
        title: "The nightly backup to B2 isn't working",
        detail:
          (hours === null
            ? "No backup has reached Backblaze B2 yet. Set up the backup service (docs/operations.md)."
            : `The last backup to Backblaze B2 finished ${Math.floor(hours)} hours ago. Check the backup service's logs in Railway.`) +
          (typeof failed === "string" ? ` The last attempt failed: ${failed}` : ""),
      });
    }
    if (!o.config.PRIVACY_URL || !o.config.TERMS_URL)
      out.push({
        key: "legal_links",
        windowMinutes: 24 * 60,
        title: "Legal links are missing",
        detail: "Set PRIVACY_URL and TERMS_URL so every app links the privacy policy and terms.",
      });
  }
  return out;
}

export class Monitor {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private readonly startedAt = Date.now();

  constructor(
    private readonly d: {
      db: Db;
      email: EmailProvider;
      config: Config;
      expectWorker: boolean;
      log?: (msg: string, extra?: Record<string, unknown>) => void;
      now?: () => number;
      /** When this process started; the worker gets ten minutes to check in. */
      startedAt?: number;
    },
    private readonly intervalMs = 5 * MIN,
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
      this.running ??= this.checkOnce()
        .then(() => undefined)
        .catch((e) => this.d.log?.("monitor check failed", { error: String(e) }))
        .finally(() => {
          this.running = null;
        });
    };
    this.timer = setInterval(tick, this.intervalMs);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Reads health, then sends each alert not already sent in its window. Returns the alerts sent. */
  async checkOnce(): Promise<Problem[]> {
    const now = this.d.now?.() ?? Date.now();
    const h = await this.tx(
      async (tx) =>
        (await sql<{ h: Health }>`SELECT app.system_health() AS h`.execute(tx)).rows[0]!.h,
    );
    const found = problems(h, {
      now,
      startedAt: this.d.startedAt ?? this.startedAt,
      expectWorker: this.d.expectWorker,
      production: this.d.config.NODE_ENV === "production",
      config: this.d.config,
    });
    const to = this.d.config.ALERT_EMAILS.length ? this.d.config.ALERT_EMAILS : h.alertTo;
    const sent: Problem[] = [];
    for (const p of found) {
      const claimed = await this.tx(
        async (tx) =>
          (
            await sql<{
              ok: boolean;
            }>`SELECT app.claim_alert(${p.key}, ${p.windowMinutes}, ${JSON.stringify({ title: p.title })}::jsonb) AS ok`.execute(
              tx,
            )
          ).rows[0]!.ok,
      );
      if (!claimed) continue;
      this.d.log?.("alert", { key: p.key, title: p.title });
      const stamp = new Date(now).toISOString().slice(0, 13);
      for (const addr of to)
        await this.d.email
          .send({
            to: addr,
            from: this.d.config.EMAIL_FROM,
            subject: `Alert: ${p.title}`,
            text: `${p.detail}\n\nSee System health in the studio: ${this.d.config.DASHBOARD_URL}/studio/system\n\nYou'll get this alert at most once every ${p.windowMinutes >= 1440 ? "day" : "hour"} while it lasts.`,
            tags: { kind: "alert" },
            idempotencyKey: `alert:${p.key}:${stamp}:${addr}`,
          })
          .catch((e) => this.d.log?.("alert email failed", { key: p.key, error: String(e) }));
      sent.push(p);
    }
    return sent;
  }
}
