/**
 * Phase 2 permission and scheduling rules: booking, calendars, events,
 * registrations, guardians, rosters, check-in and the job queue.
 * Seed: magnolia-notary (Nia owner, Chris member, three appointments),
 * bayou-youth (summer camp, capacity 3, Jamie and Avery registered),
 * proof-and-batter (free consultation, weekdays).
 */
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { resolveEntitlements } from "../src/entitlements.js";
import { WORKDAY } from "../src/seed-phase2.js";
import { ADMIN_URL } from "./env.js";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

const MAG = "magnolia-notary";
const BAYOU = "bayou-youth";
const NIA = "nia.owner@magnolianotary.example.com";
const CHRIS = "chris.customer@magnolianotary.example.com";
const PAT = "pat.parent@bayouyouth.example.org";
const BAYOU_OWNER = "olu.owner@bayouyouth.example.org";
const MINA = "mina.manager@bayouyouth.example.org";
const SID = "sid.staff@bayouyouth.example.org";
const VIC = "vic.volunteer@bayouyouth.example.org";
const FAKE_CIPHER = "v1.k1.aaaa.bbbb.cccc";

type Row = Record<string, unknown>;
type Out = Awaited<ReturnType<Scenario["as"]>>;
const rows = <T = Row>(o: Out) => (o.ok ? (o.rows as T[]) : []);
const first = <T = Row>(o: Out): T => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows[0] as T;
};
const code = (o: Out) => (o.ok ? "ok" : o.code);
const token = () => {
  const t = randomBytes(24).toString("base64url");
  return { t, hash: createHash("sha256").update(t).digest("hex") };
};

/** Today on the organizations' (Houston) calendar, as SQL. Never `current_date`: the session runs in UTC. */
const LOCAL_TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";

/**
 * Magnolia's seeded calendar, in working days (Monday to Friday) after today: its hours are
 * weekdays 9-5, Saturdays 10-2 and no Sundays, so tests that need a full working day pick
 * one of these rather than a fixed number of calendar days.
 */
const DAY = { visit: 3, free: 4, loanSigning: 5, race: 6, continuingEducation: 9 } as const;
const workdaySql = (n: number) => WORKDAY(n, "'America/Chicago'");

/** Days from today (Houston) to the `n`th working day after it. */
async function workday(s: Scenario, n: number): Promise<number> {
  return (await s.admin<{ d: number }>(`SELECT ${workdaySql(n)} AS d`))[0]!.d;
}

async function openSlots(s: Scenario, org: string, service: string, fromDays = 0, toDays = 14) {
  const r = await s.as<{ r: { slots: string[] } }>(
    { user: null },
    `SELECT app.public_slots($1, $2, ${LOCAL_TODAY} + $3::integer, ${LOCAL_TODAY} + $4::integer) AS r`,
    [org, service, fromDays, toDays],
  );
  return first<{ r: { slots: string[] } }>(r).r.slots;
}

/** Magnolia's mobile-notary open times on the `n`th working day after today. */
async function slotsOnWorkday(s: Scenario, n: number) {
  const d = await workday(s, n);
  return openSlots(s, MAG, "mobile-notary", d, d);
}

/** Minutes `zone` is ahead of UTC at `instant`, from Node's zone data (not Postgres's). */
function utcOffsetMinutes(zone: string, instant: number): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
    .formatToParts(instant)
    .find((p) => p.type === "timeZoneName")!.value; // "GMT-05:00", or "GMT" at UTC
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** `zone`'s offset on local date `day` (YYYY-MM-DD), after any 2-3am change that day. */
function dayOffset(zone: string, day: string): number {
  return utcOffsetMinutes(zone, Date.parse(`${day}T12:00:00Z`));
}

/** 9am local on `day` in `zone`, as an ISO instant. */
function nineAm(zone: string, day: string): string {
  return new Date(Date.parse(`${day}T09:00:00Z`) - dayOffset(zone, day) * 60_000).toISOString();
}

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The next local date on which `zone`'s clocks spring forward or fall back, with the day before
 * it, when both are at least a day ahead and inside a 365-day booking horizon.
 */
async function nextChange(s: Scenario, zone: string, kind: "spring forward" | "fall back") {
  const [{ today }] = (await s.admin<{ today: string }>(
    "SELECT to_char((now() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS today",
    [zone],
  )) as [{ today: string }];
  for (let n = 1; n < 364; n++) {
    const before = addDays(today, n);
    const day = addDays(today, n + 1);
    const shift = dayOffset(zone, day) - dayOffset(zone, before);
    if (kind === "spring forward" ? shift > 0 : shift < 0) return { before, day };
  }
  return null;
}

async function book(
  s: Scenario,
  opts: { user?: string | null; org?: string | null },
  org: string,
  service: string,
  at: string,
  details: Row,
) {
  const { hash } = token();
  return s.as<{ r: Row }>(
    { user: opts.user ?? null, org: opts.org ?? null },
    "SELECT app.book_appointment($1, $2, $3::timestamptz, $4::jsonb, $5, $6) AS r",
    [org, service, at, JSON.stringify(details), hash, FAKE_CIPHER],
  );
}

async function register(
  s: Scenario,
  opts: { user?: string | null; org?: string | null },
  event: string,
  payload: Row,
  org = BAYOU,
) {
  const tk = token();
  const r = await s.as<{ r: Row }>(
    { user: opts.user ?? null, org: opts.org ?? null },
    "SELECT app.register_for_event($1, $2, $3::jsonb, $4, $5) AS r",
    [org, event, JSON.stringify(payload), tk.hash, FAKE_CIPHER],
  );
  return { r, token: tk };
}

const camper = (name: string, age = "9", notes = "") => ({
  first_name: name,
  last_name: "Rivera",
  age_or_grade: age,
  medical_notes: notes,
});
const guardianPayload = (email: string, kids: Row[]) => ({
  registrant: { first_name: "Gabe", last_name: "Rivera", email, phone: "713-555-0199" },
  participants: kids,
  pickup: { name: "Gabe Rivera", phone: "713-555-0199" },
  guardian_confirmed: true,
});

describe("modules: SQL has_module matches resolveEntitlements", () => {
  it("agrees for every organization and module", async () => {
    await scenario(async (s) => {
      const orgs = await s.admin<{
        id: string;
        modules: string[] | null;
        limits: Record<string, number> | null;
        module_overrides: Record<string, boolean>;
      }>(`SELECT o.id, p.modules, p.limits, o.module_overrides
          FROM organizations o LEFT JOIN plans p ON p.code = o.plan_code`);
      // Also a site-care-only org and one with a module switched off.
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"booking": false}' WHERE slug = $1`,
        [A],
      );
      const after = await s.admin<{ id: string; module_overrides: Record<string, boolean> }>(
        "SELECT id, module_overrides FROM organizations",
      );
      for (const o of orgs) {
        const overrides = after.find((x) => x.id === o.id)!.module_overrides;
        const ts = resolveEntitlements(
          o.modules ? { modules: o.modules, limits: o.limits ?? {} } : null,
          overrides,
        ).modules;
        for (const key of ["booking", "calendar_sync", "events", "reminders", "site_care"]) {
          const sqlOn = (
            await s.admin<{ on: boolean }>("SELECT app.has_module($1, $2) AS on", [o.id, key])
          )[0]!.on;
          expect(sqlOn, `${o.id} ${key}`).toBe((ts as string[]).includes(key));
        }
      }
    });
  });

  it("booking and events pages are not found when the module is off", async () => {
    await scenario(async (s) => {
      expect(code(await s.as({ user: null }, "SELECT app.public_booking($1)", [MAG]))).toBe("ok");
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"booking": false, "events": false}' WHERE slug = $1`,
        [MAG],
      );
      expect(code(await s.as({ user: null }, "SELECT app.public_booking($1)", [MAG]))).toBe(
        "PB404",
      );
      expect(code(await s.as({ user: null }, "SELECT app.public_events($1)", [MAG]))).toBe("PB404");
      // A plan without booking (site care only).
      await s.admin(
        `UPDATE organizations SET plan_code = 'site_care', module_overrides = '{}' WHERE slug = $1`,
        [BAYOU],
      );
      expect(code(await s.as({ user: null }, "SELECT app.public_events($1)", [BAYOU]))).toBe(
        "PB404",
      );
      // Managers cannot create services or events with the module off.
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"booking": false}' WHERE slug = $1`,
        [MAG],
      );
      const ins = await s.as(
        { user: NIA, org: MAG },
        `INSERT INTO services (org_id, slug, name, duration_minutes) VALUES ($1, 'x-service', 'X', 30)`,
        [await s.orgId(MAG)],
      );
      expect(ins.ok).toBe(false);
    });
  });
});

describe("open times", () => {
  it("leave room for buffers and travel around existing bookings", async () => {
    await scenario(async (s) => {
      const tz = "America/Chicago";
      const slots = await slotsOnWorkday(s, DAY.visit);
      const local = await s.admin<{ t: string }>(
        `SELECT to_char(x AT TIME ZONE $1, 'HH24:MI') AS t FROM unnest($2::timestamptz[]) x ORDER BY x`,
        [tz, slots],
      );
      const times = local.map((r) => r.t);
      // The seeded 10:00 visit holds 09:40-11:00 (20 min travel each way, 10 min buffer).
      expect(times).not.toContain("09:00");
      expect(times).not.toContain("10:00");
      expect(times).not.toContain("11:00");
      expect(times[0]).toBe("11:30");
      expect(times.at(-1)).toBe("16:30");
    });
  });

  it("respect minimum notice, the booking horizon and days off", async () => {
    await scenario(async (s) => {
      const all = await openSlots(s, MAG, "mobile-notary", 0, 42);
      const now = Date.now();
      for (const t of all)
        expect(new Date(t).getTime()).toBeGreaterThanOrEqual(now + 120 * 60_000 - 1000);
      // The seeded continuing-education day (a working day, about 12 days out) has nothing.
      expect(await slotsOnWorkday(s, DAY.continuingEducation)).toEqual([]);
      // Sundays have no hours. Count days to Sunday from the same local date openSlots offsets from.
      const sunday = await s.admin<{ d: number }>(
        `SELECT ((7 - extract(dow FROM ${LOCAL_TODAY})::integer) % 7) + 7 AS d`,
      );
      expect(await openSlots(s, MAG, "mobile-notary", sunday[0]!.d, sunday[0]!.d)).toEqual([]);
      // At most 42 days per request.
      expect(
        code(
          await s.as(
            { user: null },
            `SELECT app.public_slots($1, $2, ${LOCAL_TODAY}, ${LOCAL_TODAY} + 60)`,
            [MAG, "mobile-notary"],
          ),
        ),
      ).toBe("PB422");
      // Calendar busy times block slots.
      const nia = await s.userId(NIA);
      const org = await s.orgId(MAG);
      const conn = await s.admin<{ id: string }>(
        `INSERT INTO calendar_connections (org_id, user_id, provider, tokens_encrypted) VALUES ($1, $2, 'memory', $3)
         RETURNING id`,
        [org, nia, FAKE_CIPHER],
      );
      const before = await slotsOnWorkday(s, DAY.free);
      expect(before.length).toBeGreaterThan(4);
      await s.admin(
        `INSERT INTO calendar_busy_blocks (org_id, user_id, connection_id, starts_at, ends_at)
         VALUES ($1, $2, $3, $4::timestamptz, $4::timestamptz + interval '1 hour')`,
        [org, nia, conn[0]!.id, before[2]],
      );
      const after = await slotsOnWorkday(s, DAY.free);
      expect(after).not.toContain(before[2]);
      expect(after.length).toBeLessThan(before.length - 2);
    });
  });

  it("stay on local wall-clock time across daylight saving changes", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(MAG);
      const nia = await s.userId(NIA);
      const svc = await s.admin<{ id: string }>(
        `INSERT INTO services (org_id, slug, name, duration_minutes, max_days_ahead, min_notice_minutes, location_type)
         VALUES ($1, 'dst-check', 'DST check', 60, 365, 0, 'phone') RETURNING id`,
        [org],
      );
      await s.admin("INSERT INTO service_staff (org_id, service_id, user_id) VALUES ($1, $2, $3)", [
        org,
        svc[0]!.id,
        nia,
      ]);
      await s.admin("DELETE FROM availability_rules WHERE org_id = $1", [org]);
      for (const d of [0, 1, 2, 3, 4, 5, 6])
        await s.admin(
          `INSERT INTO availability_rules (org_id, user_id, weekday, start_time, end_time)
           VALUES ($1, $2, $3, '09:00', '10:00')`,
          [org, nia, d],
        );
      const at = async (zone: string, day: string) =>
        (
          await s.admin<{ t: Date }>(
            `SELECT slot_start AS t FROM app.open_slots($1, ($2::date)::timestamp AT TIME ZONE $3,
                     ($2::date + 1)::timestamp AT TIME ZONE $3, NULL, NULL)`,
            [svc[0]!.id, day, zone],
          )
        ).map((r) => r.t.toISOString());
      // Check the next spring-forward and fall-back changes, so the test never runs out of dates.
      // The day before and the day of must both be ahead and inside the 365-day horizon. Twice a
      // year, for about a week, Houston's next change of a kind is past that; Sydney's changes
      // (April and October) then stand in. Expected times come from Node's own zone data.
      for (const kind of ["spring forward", "fall back"] as const) {
        let checked = false;
        for (const zone of ["America/Chicago", "Australia/Sydney"]) {
          const change = await nextChange(s, zone, kind);
          if (!change) continue;
          await s.admin("UPDATE organizations SET timezone = $2 WHERE id = $1", [org, zone]);
          const before = nineAm(zone, change.before);
          const after = nineAm(zone, change.day);
          // 9am stays 9am on the wall clock: in UTC, 23 hours apart springing forward, 25 falling back.
          expect(Date.parse(after) - Date.parse(before)).toBe(
            (kind === "spring forward" ? 23 : 25) * 3_600_000,
          );
          expect(await at(zone, change.before), `${zone} ${change.before}`).toEqual([before]);
          expect(await at(zone, change.day), `${zone} ${change.day}`).toEqual([after]);
          checked = true;
          break;
        }
        expect(checked, `a ${kind} change within the booking horizon`).toBe(true);
      }
    });
  });
});

describe("booking", () => {
  it("a visitor books an open time; it lands with reminders and a calendar write queued", async () => {
    await scenario(async (s) => {
      const [slot] = await slotsOnWorkday(s, DAY.free);
      const r = await book(s, {}, MAG, "mobile-notary", slot!, {
        first_name: "Ivy",
        last_name: "Tran",
        email: "ivy.tran@example.com",
        address: "77 Example Blvd",
        notes: "Two documents",
      });
      const appt = first<{ r: Row }>(r).r as {
        id: string;
        status: string;
        contact: { email: string };
      };
      expect(appt.status).toBe("booked");
      expect(appt.contact.email).toBe("ivy.tran@example.com");
      const jobs = await s.admin<{ kind: string }>(
        "SELECT kind FROM jobs WHERE payload ->> 'appointmentId' = $1 ORDER BY kind",
        [appt.id],
      );
      expect(jobs.map((j) => j.kind)).toEqual([
        "appointment.reminder",
        "appointment.reminder",
        "calendar.push",
      ]);
      const c = await s.admin<{ source: string; consents: unknown[] }>(
        `SELECT c.source, a.consents FROM appointments a JOIN contacts c ON c.id = a.contact_id WHERE a.id = $1`,
        [appt.id],
      );
      expect(c[0]!.source).toBe("booking");
      expect(c[0]!.consents).toHaveLength(1);
      // The time is gone, and so is the next one (travel and buffer).
      const left = await slotsOnWorkday(s, DAY.free);
      expect(left).not.toContain(slot);
      expect(
        code(
          await book(s, {}, MAG, "mobile-notary", slot!, {
            first_name: "Al",
            email: "al@example.com",
            address: "x",
          }),
        ),
      ).toBe("PB409");
    });
  });

  it("refuses times that are not offered, and travel visits need an address", async () => {
    await scenario(async (s) => {
      const [slot] = await slotsOnWorkday(s, DAY.free);
      const offGrid = new Date(new Date(slot!).getTime() + 7 * 60_000).toISOString();
      expect(
        code(
          await book(s, {}, MAG, "mobile-notary", offGrid, {
            first_name: "A",
            email: "a@example.com",
            address: "x",
          }),
        ),
      ).toBe("PB409");
      expect(
        code(
          await book(s, {}, MAG, "mobile-notary", slot!, {
            first_name: "A",
            email: "a@example.com",
          }),
        ),
      ).toBe("PB422");
      expect(
        code(
          await book(s, {}, MAG, "mobile-notary", slot!, { email: "a@example.com", address: "x" }),
        ),
      ).toBe("PB422");
      // Within minimum notice.
      const soon = new Date(Date.now() + 30 * 60_000).toISOString();
      expect(
        code(
          await book(s, {}, MAG, "mobile-notary", soon, {
            first_name: "A",
            email: "a@example.com",
            address: "x",
          }),
        ),
      ).toBe("PB409");
    });
  });

  it("the database refuses overlapping bookings for one person even when written directly", async () => {
    await scenario(async (s) => {
      const r = await s.admin<{
        id: string;
        staff_user_id: string;
        contact_id: string;
        service_id: string;
        org_id: string;
        starts_at: Date;
      }>(
        "SELECT a.* FROM appointments a JOIN organizations o ON o.id = a.org_id WHERE o.slug = $1 AND a.status = 'booked' ORDER BY starts_at LIMIT 1",
        [MAG],
      );
      const a = r[0]!;
      await expect(
        s.admin(
          `INSERT INTO appointments (org_id, service_id, staff_user_id, contact_id, starts_at, ends_at, blocked_from,
                                     blocked_until, timezone, source, manage_token_hash)
           VALUES ($1,$2,$3,$4,$5::timestamptz + interval '50 minutes', $5::timestamptz + interval '80 minutes',
                   $5::timestamptz + interval '30 minutes', $5::timestamptz + interval '100 minutes', 'America/Chicago', 'staff', $6)`,
          [a.org_id, a.service_id, a.staff_user_id, a.contact_id, a.starts_at, token().hash],
        ),
      ).rejects.toMatchObject({ code: "23P01" });
    });
  });

  it("two people racing for the same time: exactly one gets it", async () => {
    const setup = new pg.Client({ connectionString: ADMIN_URL });
    await setup.connect();
    const slot = (
      await setup.query<{ r: { slots: string[] } }>(
        `SELECT app.public_slots('magnolia-notary', 'mobile-notary', ${LOCAL_TODAY} + ${workdaySql(DAY.race)}, ${LOCAL_TODAY} + ${workdaySql(DAY.race)}) AS r`,
      )
    ).rows[0]!.r.slots[0]!;
    const clients = [
      new pg.Client({ connectionString: ADMIN_URL }),
      new pg.Client({ connectionString: ADMIN_URL }),
    ];
    await Promise.all(clients.map((c) => c.connect()));
    const made: string[] = [];
    try {
      const attempt = async (c: pg.Client, email: string) => {
        await c.query("BEGIN");
        await c.query("SET LOCAL ROLE app_user");
        try {
          const r = await c.query<{ r: { id: string } }>(
            "SELECT app.book_appointment('magnolia-notary', 'mobile-notary', $1, $2::jsonb, $3, $4) AS r",
            [
              slot,
              JSON.stringify({ first_name: "Race", email, address: "1 Race St" }),
              token().hash,
              FAKE_CIPHER,
            ],
          );
          made.push(r.rows[0]!.r.id);
          return { ok: true as const, c };
        } catch (e) {
          await c.query("ROLLBACK");
          return { ok: false as const, code: (e as { code: string }).code };
        }
      };
      const a = await attempt(clients[0]!, "dana.whitfield@example.com");
      expect(a.ok).toBe(true);
      // The second waits on the first's lock, then fails once it commits.
      const pending = attempt(clients[1]!, "dana.whitfield@example.com");
      await new Promise((r) => setTimeout(r, 150));
      await clients[0]!.query("COMMIT");
      const b = await pending;
      expect(b).toMatchObject({ ok: false, code: "PB409" });
    } finally {
      for (const id of made) {
        await setup.query("DELETE FROM jobs WHERE payload ->> 'appointmentId' = $1", [id]);
        await setup.query("DELETE FROM activities WHERE metadata ->> 'appointment_id' = $1", [id]);
        await setup.query("DELETE FROM appointments WHERE id = $1", [id]);
      }
      await Promise.all(clients.map((c) => c.end()));
      await setup.end();
    }
  });

  it("the token holder can reschedule and cancel; reminders follow", async () => {
    await scenario(async (s) => {
      const slots = await slotsOnWorkday(s, DAY.free);
      const tk = token();
      const made = first<{ r: { id: string } }>(
        await s.as(
          { user: null },
          "SELECT app.book_appointment($1, $2, $3::timestamptz, $4::jsonb, $5, $6) AS r",
          [
            MAG,
            "mobile-notary",
            slots[0],
            JSON.stringify({ first_name: "Ivy", email: "ivy@example.com", address: "x" }),
            tk.hash,
            FAKE_CIPHER,
          ],
        ),
      ).r;
      const later = slots.at(-1)!;
      const moved = first<{ r: { startsAt: string; previousStartsAt: string } }>(
        await s.as(
          { user: null },
          "SELECT app.reschedule_appointment(NULL, $1, $2::timestamptz) AS r",
          [tk.hash, later],
        ),
      ).r;
      expect(new Date(moved.startsAt).toISOString()).toBe(new Date(later).toISOString());
      const pending = await s.admin<{ run_at: Date }>(
        `SELECT run_at FROM jobs WHERE kind = 'appointment.reminder' AND payload ->> 'appointmentId' = $1
           AND done_at IS NULL ORDER BY run_at`,
        [made.id],
      );
      expect(pending.map((p) => p.run_at.getTime())).toEqual([
        new Date(later).getTime() - 1440 * 60_000,
        new Date(later).getTime() - 120 * 60_000,
      ]);
      // A wrong token reaches nothing.
      expect(
        code(
          await s.as({ user: null }, "SELECT app.cancel_appointment(NULL, $1, 'x')", [
            token().hash,
          ]),
        ),
      ).toBe("PB404");
      // Another org's owner cannot cancel it by id.
      expect(
        code(
          await s.as({ user: P.owner, org: A }, "SELECT app.cancel_appointment($1, NULL, 'x')", [
            made.id,
          ]),
        ),
      ).toBe("PB404");
      const cancelled = first<{ r: { status: string } }>(
        await s.as(
          { user: null },
          "SELECT app.cancel_appointment(NULL, $1, 'Plans changed') AS r",
          [tk.hash],
        ),
      ).r;
      expect(cancelled.status).toBe("cancelled");
      const still = await s.admin(
        `SELECT 1 FROM jobs WHERE kind = 'appointment.reminder' AND payload ->> 'appointmentId' = $1 AND done_at IS NULL`,
        [made.id],
      );
      expect(still).toHaveLength(0);
      expect(
        code(
          await s.as({ user: null }, "SELECT app.cancel_appointment(NULL, $1, 'again')", [tk.hash]),
        ),
      ).toBe("PB409");
      // The time is open again.
      expect(await slotsOnWorkday(s, DAY.free)).toContain(slots[0]);
    });
  });

  it("a portal member books on their own record; a member of another org cannot", async () => {
    await scenario(async (s) => {
      const slots = await slotsOnWorkday(s, DAY.free);
      const slot = slots[0];
      const r = first<{ r: { contact: { email: string }; source: string } }>(
        await book(s, { user: CHRIS, org: MAG }, MAG, "mobile-notary", slot!, {
          address: "1 Home St",
        }),
      ).r;
      expect(r.contact.email).toBe(CHRIS);
      expect(r.source).toBe("portal");
      // Someone working elsewhere is treated as the public: details are required.
      expect(
        code(
          await book(s, { user: P.owner, org: A }, MAG, "mobile-notary", slots.at(-1)!, {
            address: "x",
          }),
        ),
      ).toBe("PB422");
    });
  });
});

describe("appointments: who sees what", () => {
  it("owners see all, members see theirs, other organizations see nothing", async () => {
    await scenario(async (s) => {
      expect(rows(await s.as({ user: NIA, org: MAG }, "SELECT id FROM appointments"))).toHaveLength(
        3,
      );
      const mine = rows<{ contact_id: string }>(
        await s.as({ user: CHRIS, org: MAG }, "SELECT contact_id FROM appointments"),
      );
      expect(mine).toHaveLength(1);
      for (const user of [P.owner, P.otherOwner, BAYOU_OWNER, P.outsider])
        expect(rows(await s.as({ user, org: MAG }, "SELECT id FROM appointments"))).toHaveLength(0);
      // Forged context: an owner elsewhere naming Magnolia's id.
      expect(
        rows(
          await s.as({ user: P.owner, orgId: await s.orgId(MAG) }, "SELECT id FROM appointments"),
        ),
      ).toHaveLength(0);
      // A studio admin needs a support session.
      expect(
        rows(await s.as({ user: P.studio, org: MAG }, "SELECT id FROM appointments")),
      ).toHaveLength(0);
    });
  });

  it("staff see their own appointments and those clients; volunteers see none", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      const sam = await s.userId(P.staff);
      const svc = await s.admin<{ id: string }>(
        `INSERT INTO services (org_id, slug, name, duration_minutes, location_type, min_notice_minutes)
         VALUES ($1, 'intake-call', 'Intake call', 30, 'phone', 0) RETURNING id`,
        [org],
      );
      await s.admin("INSERT INTO service_staff (org_id, service_id, user_id) VALUES ($1,$2,$3)", [
        org,
        svc[0]!.id,
        sam,
      ]);
      for (const d of [1, 2, 3, 4, 5])
        await s.admin(
          "INSERT INTO availability_rules (org_id, user_id, weekday, start_time, end_time) VALUES ($1,$2,$3,'09:00','17:00')",
          [org, sam, d],
        );
      const [slot] = await openSlots(s, A, "intake-call", 1, 7);
      const made = first<{ r: { id: string; contact: { id: string } } }>(
        await book(s, {}, A, "intake-call", slot!, {
          first_name: "New",
          last_name: "Neighbor",
          email: "new.neighbor@example.com",
        }),
      ).r;
      const samSees = rows(await s.as({ user: P.staff, org: A }, "SELECT id FROM appointments"));
      expect(samSees).toHaveLength(1);
      expect(
        rows(
          await s.as({ user: P.staff, org: A }, "SELECT id FROM contacts WHERE id = $1", [
            made.contact.id,
          ]),
        ),
      ).toHaveLength(1);
      expect(
        rows(await s.as({ user: P.volunteer, org: A }, "SELECT id FROM appointments")),
      ).toHaveLength(0);
      expect(
        rows(await s.as({ user: P.manager, org: A }, "SELECT id FROM appointments")),
      ).toHaveLength(1);
      // Staff record the outcome only after the time.
      expect(
        code(
          await s.as(
            { user: P.staff, org: A },
            "SELECT app.set_appointment_outcome($1, 'completed')",
            [made.id],
          ),
        ),
      ).toBe("PB409");
      // The manage token and its ciphertext are never readable.
      expect(
        code(await s.as({ user: P.manager, org: A }, "SELECT manage_token_hash FROM appointments")),
      ).toBe("42501");
      expect(
        code(await s.as({ user: P.manager, org: A }, "SELECT manage_token_enc FROM appointments")),
      ).toBe("42501");
      // Nobody writes appointments directly.
      expect(
        code(
          await s.as({ user: P.manager, org: A }, "UPDATE appointments SET status = 'cancelled'"),
        ),
      ).toBe("42501");
    });
  });

  it("merging contacts carries their appointments", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(MAG);
      const ids = await s.admin<{ id: string; first_name: string }>(
        "SELECT id, first_name FROM contacts WHERE org_id = $1 AND first_name IN ('Chris', 'Dana')",
        [org],
      );
      const chris = ids.find((r) => r.first_name === "Chris")!.id;
      const dana = ids.find((r) => r.first_name === "Dana")!.id;
      expect(
        code(
          await s.as({ user: NIA, org: MAG }, "SELECT app.merge_contacts($1, $2)", [chris, dana]),
        ),
      ).toBe("ok");
      const left = await s.admin("SELECT 1 FROM appointments WHERE contact_id = $1", [dana]);
      expect(left).toHaveLength(0);
      expect(
        await s.admin("SELECT 1 FROM appointments WHERE contact_id = $1", [chris]),
      ).toHaveLength(3);
    });
  });
});

describe("services and hours", () => {
  it("managers edit services; staff edit only their own hours; volunteers cannot be booked", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      const [sam, val, marcus] = await Promise.all([
        s.userId(P.staff),
        s.userId(P.volunteer),
        s.userId(P.manager),
      ]);
      expect(
        code(
          await s.as(
            { user: P.manager, org: A },
            "INSERT INTO services (org_id, slug, name, duration_minutes) VALUES ($1, 'clinic', 'Clinic', 30)",
            [org],
          ),
        ),
      ).toBe("ok");
      expect(
        code(
          await s.as(
            { user: P.staff, org: A },
            "INSERT INTO services (org_id, slug, name, duration_minutes) VALUES ($1, 'clinic2', 'Clinic', 30)",
            [org],
          ),
        ),
      ).not.toBe("ok");
      const hours =
        "INSERT INTO availability_rules (org_id, user_id, weekday, start_time, end_time) VALUES ($1, $2, 1, '09:00', '12:00')";
      expect(code(await s.as({ user: P.staff, org: A }, hours, [org, sam]))).toBe("ok");
      expect(code(await s.as({ user: P.staff, org: A }, hours, [org, marcus]))).not.toBe("ok");
      expect(code(await s.as({ user: P.manager, org: A }, hours, [org, val]))).toBe("PB422");
      expect(code(await s.as({ user: P.volunteer, org: A }, hours, [org, val]))).not.toBe("ok");
      // Org-wide days off are for managers.
      const off =
        "INSERT INTO blackout_dates (org_id, user_id, starts_on, ends_on) VALUES ($1, $2, current_date, current_date)";
      expect(code(await s.as({ user: P.staff, org: A }, off, [org, null]))).not.toBe("ok");
      expect(code(await s.as({ user: P.manager, org: A }, off, [org, null]))).toBe("ok");
      // Another organization's people cannot write here, even naming its id.
      expect(
        code(
          await s.as(
            { user: P.otherOwner, org: B },
            "INSERT INTO services (org_id, slug, name, duration_minutes) VALUES ($1, 'sneak', 'Sneak', 30)",
            [org],
          ),
        ),
      ).not.toBe("ok");
      expect(
        rows(
          await s.as(
            { user: P.otherOwner, org: B },
            "SELECT id FROM availability_rules WHERE org_id = $1",
            [org],
          ),
        ),
      ).toHaveLength(0);
    });
  });
});

describe("calendar connections", () => {
  it("only bookable people connect; tokens must be ciphertext and are never readable", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(MAG);
      const save = "SELECT app.save_calendar_connection($1, 'google', 'nia@example.com', $2) AS id";
      expect(code(await s.as({ user: NIA, org: MAG }, save, [org, "plain-access-token"]))).toBe(
        "23514",
      );
      const id = first<{ id: string }>(
        await s.as({ user: NIA, org: MAG }, save, [org, FAKE_CIPHER]),
      ).id;
      expect(code(await s.as({ user: CHRIS, org: MAG }, save, [org, FAKE_CIPHER]))).toBe("PB403");
      expect(code(await s.as({ user: P.owner, org: A }, save, [org, FAKE_CIPHER]))).toBe("PB403");
      expect(
        rows(await s.as({ user: NIA, org: MAG }, "SELECT id, provider FROM calendar_connections")),
      ).toHaveLength(1);
      expect(
        code(
          await s.as({ user: NIA, org: MAG }, "SELECT tokens_encrypted FROM calendar_connections"),
        ),
      ).toBe("42501");
      expect(
        rows(await s.as({ user: P.otherOwner, org: B }, "SELECT id FROM calendar_connections")),
      ).toHaveLength(0);
      const audit = await s.admin(
        "SELECT 1 FROM audit_log WHERE action = 'calendar.connected' AND target_id = $1",
        [id],
      );
      expect(audit).toHaveLength(1);
      // Connecting queues a sync and pushes existing future bookings.
      const queued = await s.admin<{ kind: string }>(
        "SELECT kind FROM jobs WHERE org_id = $1 AND done_at IS NULL",
        [org],
      );
      expect(queued.filter((j) => j.kind === "calendar.sync")).toHaveLength(1);
      expect(queued.filter((j) => j.kind === "calendar.push")).toHaveLength(2);
      // Worker-only functions refuse request handlers.
      expect(
        code(
          await s.as(
            { user: NIA, org: MAG },
            "SELECT app.job_calendar_connection($1, NULL, NULL)",
            [id],
          ),
        ),
      ).toBe("PB403");
      const conn = first<{ r: { tokensEnc: string } }>(
        await s.as(
          { user: null, worker: true },
          "SELECT app.job_calendar_connection($1, NULL, NULL) AS r",
          [id],
        ),
      ).r;
      expect(conn.tokensEnc).toBe(FAKE_CIPHER);
      expect(
        code(
          await s.as({ user: NIA, org: MAG }, "SELECT app.disconnect_calendar($1, NULL)", [org]),
        ),
      ).toBe("ok");
      expect(
        rows(await s.as({ user: NIA, org: MAG }, "SELECT id FROM calendar_connections")),
      ).toHaveLength(0);
    });
  });
});

describe("job queue", () => {
  it("is reachable only through the worker functions", async () => {
    await scenario(async (s) => {
      expect(code(await s.as({ user: NIA, org: MAG }, "SELECT * FROM jobs"))).toBe("42501");
      expect(code(await s.as({ user: null }, "SELECT * FROM app.claim_jobs('w', 5)"))).toBe(
        "PB403",
      );
      await s.admin("UPDATE jobs SET done_at = now()");
      await s.admin(
        "INSERT INTO jobs (kind, payload, run_at, max_attempts) VALUES ('test.job', '{}', now() - interval '1 minute', 2), ('test.later', '{}', now() + interval '1 hour', 2)",
      );
      const claimed = rows<{ id: string; kind: string; attempts: number }>(
        await s.as({ user: null, worker: true }, "SELECT * FROM app.claim_jobs('w1', 5)"),
      );
      expect(claimed.map((j) => j.kind)).toEqual(["test.job"]);
      // Claimed jobs are not handed out twice.
      expect(
        rows(await s.as({ user: null, worker: true }, "SELECT * FROM app.claim_jobs('w2', 5)")),
      ).toHaveLength(0);
      // A failure retries later; a second failure gives up.
      await s.as({ user: null, worker: true }, "SELECT app.finish_job($1, 'boom')", [
        claimed[0]!.id,
      ]);
      const retry = await s.admin<{ run_at: Date; locked_at: Date | null }>(
        "SELECT run_at, locked_at FROM jobs WHERE id = $1",
        [claimed[0]!.id],
      );
      expect(retry[0]!.locked_at).toBeNull();
      expect(retry[0]!.run_at.getTime()).toBeGreaterThan(Date.now());
      await s.admin("UPDATE jobs SET run_at = now() - interval '1 second' WHERE id = $1", [
        claimed[0]!.id,
      ]);
      const again = rows<{ id: string; attempts: number }>(
        await s.as({ user: null, worker: true }, "SELECT * FROM app.claim_jobs('w1', 5)"),
      );
      expect(again[0]!.attempts).toBe(2);
      await s.as({ user: null, worker: true }, "SELECT app.finish_job($1, 'boom again')", [
        claimed[0]!.id,
      ]);
      const failed = await s.admin<{ failed_at: Date | null }>(
        "SELECT failed_at FROM jobs WHERE id = $1",
        [claimed[0]!.id],
      );
      expect(failed[0]!.failed_at).not.toBeNull();
    });
  });
});

describe("events and registrations", () => {
  it("a guardian registers children; they become minor records linked to the guardian", async () => {
    await scenario(async (s) => {
      // Make room: camp holds 3 and has 2.
      await s.admin("UPDATE events SET capacity = 10 WHERE slug = 'summer-day-camp'");
      const { r } = await register(
        s,
        {},
        "summer-day-camp",
        guardianPayload("gabe@example.com", [
          camper("Lena", "7", "Asthma inhaler"),
          camper("Max", "2nd grade"),
        ]),
      );
      const reg = first<{ r: { status: string; participants: { firstName: string }[] } }>(r).r;
      expect(reg.status).toBe("confirmed");
      expect(reg.participants.map((p) => p.firstName)).toEqual(["Lena", "Max"]);
      const kids = await s.admin<{
        is_minor: boolean;
        email: string | null;
        portal_user_id: string | null;
        source: string;
      }>(
        `SELECT c.is_minor, c.email, c.portal_user_id, c.source FROM contacts c
         JOIN contact_relationships r ON r.related_contact_id = c.id AND r.kind = 'guardian'
         JOIN contacts g ON g.id = r.contact_id WHERE g.email = 'gabe@example.com'`,
      );
      expect(kids).toHaveLength(2);
      for (const k of kids)
        expect(k).toMatchObject({
          is_minor: true,
          email: null,
          portal_user_id: null,
          source: "event",
        });
      // The same children again: refused, not duplicated.
      const again = await register(
        s,
        {},
        "summer-day-camp",
        guardianPayload("gabe@example.com", [camper("Lena", "7")]),
      );
      expect(code(again.r)).toBe("PB409");
    });
  });

  it("youth registrations need a guardian's confirmation, a pickup contact and an age in range", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE events SET capacity = 10 WHERE slug = 'summer-day-camp'");
      const base = guardianPayload("gabe@example.com", [camper("Lena")]);
      expect(
        code((await register(s, {}, "summer-day-camp", { ...base, guardian_confirmed: false })).r),
      ).toBe("PB422");
      expect(code((await register(s, {}, "summer-day-camp", { ...base, pickup: {} })).r)).toBe(
        "PB422",
      );
      expect(
        code((await register(s, {}, "summer-day-camp", { ...base, participants: [] })).r),
      ).toBe("PB422");
      expect(
        code(
          (
            await register(s, {}, "summer-day-camp", {
              ...base,
              participants: [camper("Lena", "15")],
            })
          ).r,
        ),
      ).toBe("PB422");
      expect(
        code(
          (
            await register(s, {}, "summer-day-camp", {
              ...base,
              participants: [{ first_name: "Lena" }],
            })
          ).r,
        ),
      ).toBe("PB422");
      // Draft events are not found.
      await s.admin("UPDATE events SET status = 'draft' WHERE slug = 'family-movie-night'");
      expect(
        code(
          (
            await register(s, {}, "family-movie-night", {
              registrant: { first_name: "A", email: "a@example.com" },
            })
          ).r,
        ),
      ).toBe("PB404");
    });
  });

  it("a full event puts a family on the waitlist together, and a cancellation moves them up", async () => {
    await scenario(async (s) => {
      // Camp: capacity 3, two taken. A family of two does not fit.
      const { r } = await register(
        s,
        {},
        "summer-day-camp",
        guardianPayload("gabe@example.com", [camper("Lena"), camper("Max")]),
      );
      const reg = first<{ r: { id: string; status: string } }>(r).r;
      expect(reg.status).toBe("waitlisted");
      // A single child still fits.
      const single = first<{ r: { status: string } }>(
        (
          await register(s, {}, "summer-day-camp", {
            ...guardianPayload("hana@example.com", [camper("Kai")]),
            registrant: { first_name: "Hana", last_name: "Mori", email: "hana@example.com" },
          })
        ).r,
      ).r;
      expect(single.status).toBe("confirmed");
      // Without a waitlist, full means full.
      await s.admin("UPDATE events SET waitlist_enabled = false WHERE slug = 'summer-day-camp'");
      expect(
        code(
          (
            await register(
              s,
              {},
              "summer-day-camp",
              guardianPayload("ola@example.com", [camper("Ola")]),
            )
          ).r,
        ),
      ).toBe("PB409");
      // Pat cancels Jamie (from the portal) and the manager raises capacity by one: the family moves up.
      const patReg = await s.admin<{ id: string }>(
        `SELECT r.id FROM registrations r JOIN contacts c ON c.id = r.registrant_contact_id WHERE c.first_name = 'Pat'`,
      );
      expect(
        code(
          await s.as({ user: PAT, org: BAYOU }, "SELECT app.cancel_registration($1, NULL, NULL)", [
            patReg[0]!.id,
          ]),
        ),
      ).toBe("ok");
      expect(
        first<{ status: string }>(
          await s.as({ user: MINA, org: BAYOU }, "SELECT status FROM registrations WHERE id = $1", [
            reg.id,
          ]),
        ).status,
      ).toBe("waitlisted");
      expect(
        code(
          await s.as(
            { user: MINA, org: BAYOU },
            "UPDATE events SET capacity = 4 WHERE slug = 'summer-day-camp'",
          ),
        ),
      ).toBe("ok");
      expect(
        first<{ status: string }>(
          await s.as({ user: MINA, org: BAYOU }, "SELECT status FROM registrations WHERE id = $1", [
            reg.id,
          ]),
        ).status,
      ).toBe("confirmed");
      const promoted = await s.admin(
        "SELECT 1 FROM jobs WHERE kind = 'registration.promoted' AND payload ->> 'registrationId' = $1",
        [reg.id],
      );
      expect(promoted).toHaveLength(1);
      // Someone else's registration cannot be cancelled by a member or another org.
      expect(
        code(
          await s.as({ user: PAT, org: BAYOU }, "SELECT app.cancel_registration($1, NULL, NULL)", [
            reg.id,
          ]),
        ),
      ).toBe("PB404");
      expect(
        code(
          await s.as({ user: P.owner, org: A }, "SELECT app.cancel_registration($1, NULL, NULL)", [
            reg.id,
          ]),
        ),
      ).toBe("PB404");
    });
  });

  it("an adult event registers the registrant; a token cancels it", async () => {
    await scenario(async (s) => {
      const { r, token: tk } = await register(s, {}, "family-movie-night", {
        registrant: { first_name: "Ana", last_name: "Diaz", email: "ana@example.com" },
      });
      const reg = first<{ r: { participants: { firstName: string }[]; status: string } }>(r).r;
      expect(reg.participants.map((p) => p.firstName)).toEqual(["Ana"]);
      const byToken = first<{ r: { status: string } }>(
        await s.as({ user: null }, "SELECT app.registration_by_token($1) AS r", [tk.hash]),
      ).r;
      expect(byToken.status).toBe("confirmed");
      const c = first<{ r: { status: string } }>(
        await s.as({ user: null }, "SELECT app.cancel_registration(NULL, $1, NULL) AS r", [
          tk.hash,
        ]),
      ).r;
      expect(c.status).toBe("cancelled");
    });
  });

  it("registrations: managers and the family see them; staff, volunteers and other orgs do not", async () => {
    await scenario(async (s) => {
      expect(
        rows(await s.as({ user: MINA, org: BAYOU }, "SELECT id FROM registrations")),
      ).toHaveLength(2);
      expect(
        rows(await s.as({ user: MINA, org: BAYOU }, "SELECT id FROM event_participants")),
      ).toHaveLength(2);
      const pat = rows<{ age_or_grade: string }>(
        await s.as({ user: PAT, org: BAYOU }, "SELECT age_or_grade FROM event_participants"),
      );
      expect(pat).toEqual([{ age_or_grade: "8" }]);
      expect(
        rows(await s.as({ user: PAT, org: BAYOU }, "SELECT id FROM registrations")),
      ).toHaveLength(1);
      for (const user of [SID, VIC])
        expect(
          rows(await s.as({ user, org: BAYOU }, "SELECT id FROM event_participants")),
        ).toHaveLength(0);
      for (const user of [NIA, P.owner, P.outsider]) {
        expect(rows(await s.as({ user, org: BAYOU }, "SELECT id FROM registrations"))).toHaveLength(
          0,
        );
        expect(rows(await s.as({ user, org: BAYOU }, "SELECT id FROM events"))).toHaveLength(0);
      }
      expect(
        code(await s.as({ user: MINA, org: BAYOU }, "SELECT manage_token_hash FROM registrations")),
      ).toBe("42501");
      // Members read published events only.
      await s.admin("UPDATE events SET status = 'draft' WHERE slug = 'family-movie-night'");
      expect(rows(await s.as({ user: PAT, org: BAYOU }, "SELECT slug FROM events"))).toEqual([
        { slug: "summer-day-camp" },
      ]);
    });
  });

  it("the roster is for people working the event, and every view is audited", async () => {
    await scenario(async (s) => {
      const ev = await s.admin<{ id: string }>(
        "SELECT id FROM events WHERE slug = 'summer-day-camp'",
      );
      const roster = first<{
        r: {
          participants: { firstName: string; medicalNotes: string | null; pickupName: string }[];
        };
      }>(await s.as({ user: VIC, org: BAYOU }, "SELECT app.event_roster($1) AS r", [ev[0]!.id])).r;
      expect(roster.participants.map((p) => p.firstName).sort()).toEqual(["Avery", "Jamie"]);
      expect(roster.participants.find((p) => p.firstName === "Jamie")!.medicalNotes).toMatch(
        /Peanut/,
      );
      const audit = await s.admin(
        "SELECT 1 FROM audit_log WHERE action = 'event.roster_viewed' AND target_id = $1",
        [ev[0]!.id],
      );
      expect(audit).toHaveLength(1);
      for (const [user, org] of [
        [PAT, BAYOU],
        [NIA, MAG],
        [P.owner, A],
        [P.studio, BAYOU],
      ] as const)
        expect(code(await s.as({ user, org }, "SELECT app.event_roster($1)", [ev[0]!.id]))).toBe(
          "PB404",
        );
    });
  });

  it("the workspace event list is for people working there, and only their own events", async () => {
    await scenario(async (s) => {
      const list = first<{ r: { slug: string; spotsLeft: number | null }[] }>(
        await s.as({ user: VIC, org: BAYOU }, "SELECT app.workspace_events() AS r"),
      ).r;
      expect(list.map((e) => e.slug).sort()).toEqual(["family-movie-night", "summer-day-camp"]);
      expect(list.find((e) => e.slug === "summer-day-camp")!.spotsLeft).toBe(1);
      for (const [user, org] of [
        [PAT, BAYOU],
        [NIA, BAYOU],
        [P.studio, BAYOU],
      ] as const)
        expect(code(await s.as({ user, org }, "SELECT app.workspace_events()"))).toBe("PB404");
      // Another organization's worker gets their own (empty) list, never Bayou's.
      const other = first<{ r: unknown[] }>(
        await s.as({ user: NIA, org: MAG }, "SELECT app.workspace_events() AS r"),
      ).r;
      expect(other).toEqual([]);
      // event_json stays private: callers can't read events by id.
      const ev = await s.admin<{ id: string }>(
        "SELECT id FROM events WHERE slug = 'summer-day-camp'",
      );
      expect(
        code(await s.as({ user: NIA, org: MAG }, "SELECT app.event_json($1, true)", [ev[0]!.id])),
      ).toBe("42501");
    });
  });

  it("volunteers check people in; waitlisted people and outsiders cannot be checked in", async () => {
    await scenario(async (s) => {
      const jamie = await s.admin<{ id: string }>(
        "SELECT p.id FROM event_participants p JOIN contacts c ON c.id = p.contact_id WHERE c.first_name = 'Jamie'",
      );
      const r = first<{ r: { checkedInAt: string | null } }>(
        await s.as({ user: VIC, org: BAYOU }, "SELECT app.check_in($1, true) AS r", [jamie[0]!.id]),
      ).r;
      expect(r.checkedInAt).not.toBeNull();
      const who = await s.admin<{ checked_in_by: string }>(
        "SELECT checked_in_by FROM event_participants WHERE id = $1",
        [jamie[0]!.id],
      );
      expect(who[0]!.checked_in_by).toBe(await s.userId(VIC));
      expect(
        first<{ r: { checkedInAt: string | null } }>(
          await s.as({ user: VIC, org: BAYOU }, "SELECT app.check_in($1, false) AS r", [
            jamie[0]!.id,
          ]),
        ).r.checkedInAt,
      ).toBeNull();
      for (const [user, org] of [
        [PAT, BAYOU],
        [NIA, MAG],
        [P.outsider, BAYOU],
      ] as const)
        expect(
          code(await s.as({ user, org }, "SELECT app.check_in($1, true)", [jamie[0]!.id])),
        ).toBe("PB404");
      // A waitlisted child cannot be checked in.
      await s.admin("UPDATE event_participants SET status = 'waitlisted' WHERE id = $1", [
        jamie[0]!.id,
      ]);
      expect(
        code(
          await s.as({ user: VIC, org: BAYOU }, "SELECT app.check_in($1, true)", [jamie[0]!.id]),
        ),
      ).toBe("PB409");
      // Nobody updates participants directly.
      expect(
        code(
          await s.as(
            { user: MINA, org: BAYOU },
            "UPDATE event_participants SET checked_in_at = now()",
          ),
        ),
      ).toBe("42501");
    });
  });
});
