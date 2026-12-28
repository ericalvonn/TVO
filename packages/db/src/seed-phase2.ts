import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";

/**
 * Phase 2 seed: fictional services, hours, bookings and events. Runs once per
 * organization (skipped when it already has services or events). Times are
 * placed relative to today in the organization's timezone.
 *
 * Seeded appointments and registrations have no encrypted manage token (the
 * seed does not hold the API's key), so their emails link to the portal.
 */

type Q = pg.Client;

const one = async <T>(c: Q, text: string, params: unknown[] = []) =>
  (await c.query(text, params)).rows[0] as T;
const id = async (c: Q, text: string, params: unknown[] = []) =>
  (await one<{ id: string }>(c, text, params)).id;
const userId = (c: Q, email: string) => id(c, "SELECT id FROM users WHERE email = $1", [email]);
const orgId = (c: Q, slug: string) => id(c, "SELECT id FROM organizations WHERE slug = $1", [slug]);
const tokenHash = () => createHash("sha256").update(randomBytes(32)).digest("hex");

/**
 * How many days from today (in timezone `tz`, a SQL expression) the `n`th working day (Monday to
 * Friday) after today falls, as SQL. Seeded bookings and days off sit on working days, so
 * they land inside the business's hours whatever weekday the seed runs on; the tests find the
 * same days with it.
 */
export const WORKDAY = (n: number, tz = "o.timezone") =>
  `(SELECT d FROM generate_series(1, ${2 * n + 7}) d
    WHERE extract(isodow FROM (now() AT TIME ZONE ${tz})::date + d) < 6 ORDER BY d OFFSET ${n - 1} LIMIT 1)`;

/** A local wall-clock time `days` (a number or SQL) from today in the organization's timezone, as SQL. */
const LOCAL = (days: number | string, time: string) =>
  `((date_trunc('day', now() AT TIME ZONE o.timezone) + make_interval(days => ${days}) + time '${time}') AT TIME ZONE o.timezone)`;

interface ServiceSeed {
  slug: string;
  name: string;
  description: string;
  duration: number;
  bufferAfter?: number;
  travel?: number;
  price?: number | null;
  location: "in_person" | "video" | "phone" | "travel";
  details?: string;
  minNotice?: number;
  maxDays?: number;
  step?: number;
}

async function service(c: Q, org: string, s: ServiceSeed, staff: string[]) {
  const sid = await id(
    c,
    `INSERT INTO services (org_id, slug, name, description, duration_minutes, buffer_after_minutes, travel_minutes,
                           price_cents, location_type, location_details, min_notice_minutes, max_days_ahead,
                           slot_step_minutes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [
      org,
      s.slug,
      s.name,
      s.description,
      s.duration,
      s.bufferAfter ?? 0,
      s.travel ?? 0,
      s.price ?? null,
      s.location,
      s.details ?? "",
      s.minNotice ?? 120,
      s.maxDays ?? 60,
      s.step ?? 30,
    ],
  );
  for (const u of staff)
    await c.query("INSERT INTO service_staff (org_id, service_id, user_id) VALUES ($1,$2,$3)", [
      org,
      sid,
      u,
    ]);
  return sid;
}

async function hours(c: Q, org: string, user: string, days: number[], start: string, end: string) {
  for (const d of days)
    await c.query(
      "INSERT INTO availability_rules (org_id, user_id, weekday, start_time, end_time) VALUES ($1,$2,$3,$4,$5)",
      [org, user, d, start, end],
    );
}

async function appointment(
  c: Q,
  s: {
    org: string;
    service: string;
    staff: string;
    contact: string;
    days: number | string;
    time: string;
  },
  extra: { status?: string; location?: string; notes?: string } = {},
) {
  return id(
    c,
    `INSERT INTO appointments (org_id, service_id, staff_user_id, contact_id, starts_at, ends_at, blocked_from,
                               blocked_until, timezone, status, cancelled_at, location, notes, source,
                               manage_token_hash)
     SELECT o.id, sv.id, $3, $4, t.s, t.s + make_interval(mins => sv.duration_minutes),
            t.s - make_interval(mins => sv.buffer_before_minutes + sv.travel_minutes),
            t.s + make_interval(mins => sv.duration_minutes + sv.buffer_after_minutes + sv.travel_minutes),
            o.timezone, $5, CASE WHEN $5 = 'cancelled' THEN now() END, $6, $7, 'widget', $8
     FROM organizations o JOIN services sv ON sv.org_id = o.id
     CROSS JOIN LATERAL (SELECT ${LOCAL(s.days, s.time)} AS s) t
     WHERE o.id = $1 AND sv.id = $2
     RETURNING id`,
    [
      s.org,
      s.service,
      s.staff,
      s.contact,
      extra.status ?? "booked",
      extra.location ?? "",
      extra.notes ?? "",
      tokenHash(),
    ],
  );
}

async function seedProofAndBatter(c: Q) {
  const org = await orgId(c, "proof-and-batter");
  const avery = await userId(c, "avery.admin@proofandbatter.example");
  await service(
    c,
    org,
    {
      slug: "free-consultation",
      name: "Free 30-minute consultation",
      description:
        "Tell us where your business or nonprofit is today and where you want it to go. We'll suggest a next step, no strings attached.",
      duration: 30,
      bufferAfter: 15,
      location: "video",
      details: "We'll email you a video link before the call.",
      minNotice: 24 * 60,
      maxDays: 30,
    },
    [avery],
  );
  await hours(c, org, avery, [1, 2, 3, 4, 5], "09:00", "17:00");
}

async function seedMagnolia(c: Q) {
  const org = await orgId(c, "magnolia-notary");
  const nia = await userId(c, "nia.owner@magnolianotary.example.com");
  const chris = await userId(c, "chris.customer@magnolianotary.example.com");
  const general = await service(
    c,
    org,
    {
      slug: "mobile-notary",
      name: "Mobile notary visit",
      description: "We come to your home, office or hospital room. Bring a photo ID.",
      duration: 30,
      bufferAfter: 10,
      travel: 20,
      price: 5000,
      location: "travel",
    },
    [nia],
  );
  const loan = await service(
    c,
    org,
    {
      slug: "loan-signing",
      name: "Loan signing",
      description: "A full loan or refinance signing with every borrower present.",
      duration: 60,
      bufferAfter: 15,
      travel: 30,
      price: 15000,
      location: "travel",
      minNotice: 24 * 60,
    },
    [nia],
  );
  await hours(c, org, nia, [1, 2, 3, 4, 5], "09:00", "17:00");
  await hours(c, org, nia, [6], "10:00", "14:00");
  await c.query(
    `INSERT INTO blackout_dates (org_id, user_id, starts_on, ends_on, reason, created_by)
     SELECT $1, $2, d, d, 'Continuing education class', $2
     FROM (SELECT (now() AT TIME ZONE o.timezone)::date + ${WORKDAY(9)} AS d FROM organizations o WHERE o.id = $1) x`,
    [org, nia],
  );
  const chrisC = await id(
    c,
    `INSERT INTO contacts (org_id, first_name, last_name, email, portal_user_id, contact_type, source)
     VALUES ($1, 'Chris', 'Customer', 'chris.customer@magnolianotary.example.com', $2, 'customer', 'booking')
     RETURNING id`,
    [org, chris],
  );
  const dana = await id(
    c,
    `INSERT INTO contacts (org_id, first_name, last_name, email, phone, contact_type, source)
     VALUES ($1, 'Dana', 'Whitfield', 'dana.whitfield@example.com', '713-555-0142', 'customer', 'booking')
     RETURNING id`,
    [org],
  );
  await appointment(
    c,
    { org, service: general, staff: nia, contact: chrisC, days: WORKDAY(3), time: "10:00" },
    { location: "1200 Example St, Houston, TX", notes: "Power of attorney, two signers." },
  );
  await appointment(
    c,
    { org, service: loan, staff: nia, contact: dana, days: WORKDAY(5), time: "14:00" },
    { location: "Bayou City Title, 500 Sample Ave" },
  );
  await appointment(
    c,
    { org, service: general, staff: nia, contact: dana, days: -6, time: "11:00" },
    { status: "completed", location: "Dana's office" },
  );
}

async function seedBayou(c: Q) {
  const org = await orgId(c, "bayou-youth");
  const mina = await userId(c, "mina.manager@bayouyouth.example.org");
  const event = async (e: {
    slug: string;
    title: string;
    description: string;
    days: number;
    start: string;
    end: string;
    location: string;
    capacity: number | null;
    audience: string;
    minAge?: number;
    maxAge?: number;
    price?: number | null;
    medical?: boolean;
    pickup?: boolean;
  }) =>
    id(
      c,
      `INSERT INTO events (org_id, slug, title, description, starts_at, ends_at, timezone, location, capacity,
                           audience, min_age, max_age, price_cents, collect_medical_notes, collect_pickup, status,
                           created_by)
       SELECT o.id, $2, $3, $4, ${LOCAL(e.days, e.start)}, ${LOCAL(e.days, e.end)}, o.timezone, $5, $6, $7, $8, $9,
              $10, $11, $12, 'published', $13
       FROM organizations o WHERE o.id = $1 RETURNING id`,
      [
        org,
        e.slug,
        e.title,
        e.description,
        e.location,
        e.capacity,
        e.audience,
        e.minAge ?? null,
        e.maxAge ?? null,
        e.price ?? null,
        e.medical ?? false,
        e.pickup ?? false,
        mina,
      ],
    );
  const camp = await event({
    slug: "summer-day-camp",
    title: "Summer Day Camp: Week 1",
    description: "Games, art and a splash pad afternoon. Pack a lunch and a water bottle.",
    days: 4,
    start: "09:00",
    end: "15:00",
    location: "Bayou Youth Center, 300 Example Rd",
    capacity: 3,
    audience: "youth",
    minAge: 6,
    maxAge: 12,
    medical: true,
    pickup: true,
  });
  await event({
    slug: "family-movie-night",
    title: "Family Movie Night",
    description: "A free outdoor movie for the whole family. Bring a blanket.",
    days: 9,
    start: "19:00",
    end: "21:00",
    location: "Bayou Youth Center lawn",
    capacity: null,
    audience: "all",
  });

  const contactId = (first: string, last: string) =>
    id(c, "SELECT id FROM contacts WHERE org_id = $1 AND first_name = $2 AND last_name = $3", [
      org,
      first,
      last,
    ]);
  const pat = await contactId("Pat", "Parent");
  const jamie = await contactId("Jamie", "Parent");
  const avery = await contactId("Avery", "Lopez");
  const rosa = await id(
    c,
    `INSERT INTO contacts (org_id, first_name, last_name, email, phone, contact_type, source)
     VALUES ($1, 'Rosa', 'Lopez', 'rosa.lopez@example.com', '832-555-0177', 'guardian', 'event') RETURNING id`,
    [org],
  );
  await c.query(
    "INSERT INTO contact_relationships (org_id, contact_id, related_contact_id, kind) VALUES ($1,$2,$3,'guardian')",
    [org, rosa, avery],
  );
  const register = async (
    registrant: string,
    pickup: [string, string],
    kids: { contact: string; age: string; notes: string | null }[],
  ) => {
    const reg = await id(
      c,
      `INSERT INTO registrations (org_id, event_id, registrant_contact_id, status, pickup_name, pickup_phone,
                                  guardian_attested_at, source, manage_token_hash, consents)
       VALUES ($1,$2,$3,'confirmed',$4,$5, now(), 'widget', $6, $7) RETURNING id`,
      [
        org,
        camp,
        registrant,
        pickup[0],
        pickup[1],
        tokenHash(),
        JSON.stringify([
          {
            channel: "email",
            purpose: "registration",
            granted: true,
            at: new Date().toISOString(),
            wording: "We email your confirmation and any changes to this event.",
          },
        ]),
      ],
    );
    for (const k of kids)
      await c.query(
        `INSERT INTO event_participants (org_id, event_id, registration_id, contact_id, age_or_grade, medical_notes,
                                         status)
         VALUES ($1,$2,$3,$4,$5,$6,'confirmed')`,
        [org, camp, reg, k.contact, k.age, k.notes],
      );
  };
  await register(
    pat,
    ["Pat Parent", "713-555-0101"],
    [{ contact: jamie, age: "8", notes: "Peanut allergy. EpiPen is in the backpack." }],
  );
  await register(
    rosa,
    ["Luis Lopez (uncle)", "832-555-0178"],
    [{ contact: avery, age: "3rd grade", notes: null }],
  );
}

export async function seedPhase2(c: Q): Promise<void> {
  const steps: [string, (c: Q) => Promise<void>][] = [
    ["proof-and-batter", seedProofAndBatter],
    ["magnolia-notary", seedMagnolia],
    ["bayou-youth", seedBayou],
  ];
  for (const [slug, fn] of steps) {
    const done = await c.query(
      `SELECT 1 FROM organizations o WHERE o.slug = $1 AND (
         EXISTS (SELECT 1 FROM services WHERE org_id = o.id) OR
         EXISTS (SELECT 1 FROM events WHERE org_id = o.id))`,
      [slug],
    );
    if (done.rowCount) continue;
    await fn(c);
  }
}
