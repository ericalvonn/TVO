import type pg from "pg";

/**
 * Phase 7 seed: Magnolia Mobile Notary has finished carrier registration and
 * texts its customers (Chris and Dana agreed to texts), with last month's text
 * history; Bayou Youth's brand is waiting on the carriers; Northside and
 * Crumb & Copper each have last month's report. Numbers are in the fictional
 * 555-01xx range. Skipped once any registration exists.
 */

type Q = pg.Client;

const one = async <T>(c: Q, text: string, params: unknown[] = []) =>
  (await c.query(text, params)).rows[0] as T;
const id = async (c: Q, text: string, params: unknown[] = []) =>
  (await one<{ id: string }>(c, text, params)).id;
const orgId = (c: Q, slug: string) => id(c, "SELECT id FROM organizations WHERE slug = $1", [slug]);

export const MAGNOLIA_NUMBER = "+17135550100";

export async function seedPhase7(c: Q) {
  if ((await c.query("SELECT 1 FROM sms_registrations LIMIT 1")).rowCount) return;
  const avery = await id(
    c,
    "SELECT id FROM users WHERE email = 'avery.admin@proofandbatter.example'",
  );
  const mag = await orgId(c, "magnolia-notary");
  const bayou = await orgId(c, "bayou-youth");

  await c.query(
    `INSERT INTO sms_registrations (org_id, brand_status, brand_ref, brand_submitted_on, brand_decided_on,
       campaign_status, campaign_ref, campaign_submitted_on, campaign_decided_on, sending_number,
       messaging_service_ref, help_contact, updated_by)
     VALUES ($1, 'approved', 'BN-seed-magnolia', app.today() - 40, app.today() - 33,
       'approved', 'CM-seed-magnolia', app.today() - 33, app.today() - 21, $2,
       'MG-seed-magnolia', 'Call (713) 555-0110 or email hello@magnolianotary.example.com.', $3)`,
    [mag, MAGNOLIA_NUMBER, avery],
  );
  await c.query(
    `INSERT INTO sms_registrations (org_id, brand_status, brand_submitted_on, notes, updated_by)
     VALUES ($1, 'submitted', app.today() - 5, 'Submitted with the EIN letter on file.', $2)`,
    [bayou, avery],
  );

  // Who agreed to texts, and on which number.
  const people = [
    {
      email: "chris.customer@magnolianotary.example.com",
      phone: "+17135550123",
      source: "booking",
    },
    { email: "dana.whitfield@example.com", phone: "+17135550142", source: "manual" },
  ];
  const wording = (
    await one<{ w: string }>(
      c,
      "SELECT app.sms_wording(name) AS w FROM organizations WHERE id = $1",
      [mag],
    )
  ).w;
  for (const p of people) {
    const contact = await id(c, "SELECT id FROM contacts WHERE org_id = $1 AND email = $2", [
      mag,
      p.email,
    ]);
    await c.query("UPDATE contacts SET phone = $2 WHERE id = $1", [contact, p.phone]);
    await c.query(
      `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, address, created_at, recorded_by)
       VALUES ($1, $2, 'sms', 'service', 'granted', $3, $4, $5, now() - interval '20 days', $6)`,
      [
        mag,
        contact,
        p.source === "booking" ? wording : "Said yes to text reminders on the phone.",
        p.source,
        p.phone,
        p.source === "manual" ? avery : null,
      ],
    );
    // Last month's reminders and a reply, priced as the carrier reported them.
    for (let i = 0; i < 3; i++)
      await c.query(
        `INSERT INTO sms_messages (org_id, contact_id, direction, purpose, to_number, from_number, body, status,
           segments, provider_ref, cost_cents, priced_at, sent_at, created_at)
         VALUES ($1, $2, 'outbound', 'reminder', $3, $4,
           'Magnolia Mobile Notary: reminder of your appointment tomorrow. Reply STOP to stop texts.',
           'delivered', 1, $5, 0.83, now() - interval '30 days', now() - make_interval(days => 35 + $6 * 3),
           now() - make_interval(days => 35 + $6 * 3))`,
        [mag, contact, p.phone, MAGNOLIA_NUMBER, `SMseed${p.phone.slice(-4)}${i}`, i],
      );
  }
  await c.query(
    `INSERT INTO automation_recipes (org_id, recipe, enabled, settings, updated_by)
     VALUES ($1, 'booking_reminders', true, '{}', $2)`,
    [mag, avery],
  );

  // Last month's reports, fixed as the worker would on the 1st.
  await c.query("SELECT set_config('app.job_worker', 'on', true)");
  for (const slug of ["northside-neighbors", "crumb-and-copper"])
    await c.query(
      `SELECT app.build_report(o.id, (date_trunc('month', now() AT TIME ZONE o.timezone) - interval '1 month')::date)
       FROM organizations o WHERE o.slug = $1`,
      [slug],
    );
  await c.query("UPDATE report_snapshots SET emailed_at = created_at");
  await c.query("SELECT set_config('app.job_worker', '', true)");
}
