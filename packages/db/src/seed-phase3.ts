import type pg from "pg";

/**
 * Phase 3 seed: email settings, marketing consents, tags, a template, a draft
 * campaign waiting to be submitted, and a message thread, all for Crumb &
 * Copper. Fictional people and addresses only. Skipped once the bakery has a
 * campaign.
 */

type Q = pg.Client;

const one = async <T>(c: Q, text: string, params: unknown[] = []) =>
  (await c.query(text, params)).rows[0] as T;
const id = async (c: Q, text: string, params: unknown[] = []) =>
  (await one<{ id: string }>(c, text, params)).id;
const userId = (c: Q, email: string) => id(c, "SELECT id FROM users WHERE email = $1", [email]);
const orgId = (c: Q, slug: string) => id(c, "SELECT id FROM organizations WHERE slug = $1", [slug]);

const NEWSLETTER =
  "Yes, email me news and offers from Crumb & Copper. I can unsubscribe at any time.";

async function consent(
  c: Q,
  org: string,
  contact: string,
  status: "granted" | "revoked",
  source: string,
  daysAgo: number,
  wording = NEWSLETTER,
) {
  await c.query(
    `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, address, created_at)
     SELECT $1, $2, 'email', 'marketing', $3, $4, $5, email, now() - make_interval(days => $6)
     FROM contacts WHERE id = $2`,
    [org, contact, status, wording, source, daysAgo],
  );
}

async function person(
  c: Q,
  org: string,
  first: string,
  last: string,
  email: string,
  source = "manual",
) {
  return id(
    c,
    `INSERT INTO contacts (org_id, first_name, last_name, email, contact_type, source)
     VALUES ($1, $2, $3, $4, 'customer', $5) RETURNING id`,
    [org, first, last, email, source],
  );
}

async function tag(c: Q, org: string, name: string, contacts: string[]) {
  const t = await id(
    c,
    `INSERT INTO tags (org_id, name) VALUES ($1, $2)
     ON CONFLICT (org_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [org, name],
  );
  for (const ct of contacts)
    await c.query(
      `INSERT INTO contact_tags (org_id, contact_id, tag_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [org, ct, t],
    );
  return t;
}

export const SPECIALS_BLOCKS = [
  { type: "heading", text: "January at Crumb & Copper" },
  {
    type: "paragraph",
    text: "Hi {{first_name|there}}, the citrus is in. All month we're baking blood-orange morning buns and a Meyer lemon loaf.",
  },
  {
    type: "paragraph",
    text: "Regulars get a free drip coffee with any pastry before 9 a.m., Monday to Friday.",
  },
  { type: "button", text: "See the January menu", url: "https://crumbandcopper.example.com/menu" },
  { type: "divider" },
  { type: "paragraph", text: "Thanks for being part of the neighborhood. — Bea and the team" },
];

async function seedCrumb(c: Q) {
  const org = await orgId(c, "crumb-and-copper");
  const bea = await userId(c, "bea.owner@crumbandcopper.example.com");
  const sky = await userId(c, "sky.staff@crumbandcopper.example.com");

  await c.query(
    `UPDATE organizations SET settings = jsonb_set(settings, '{email}', $2::jsonb) WHERE id = $1`,
    [
      org,
      JSON.stringify({
        from_name: "Crumb & Copper",
        reply_to: "hello@crumbandcopper.example.com",
        mailing_address: "Crumb & Copper, 100 Example Street, Houston, TX 77008",
      }),
    ],
  );
  // The order form's news checkbox is for marketing, not replies about the order.
  await c.query(
    `UPDATE form_fields SET consent_purpose = 'marketing' WHERE org_id = $1 AND key = 'email_ok'`,
    [org],
  );

  const cam = await id(c, `SELECT id FROM contacts WHERE org_id = $1 AND email = $2`, [
    org,
    "cam.customer@crumbandcopper.example.com",
  ]);
  const dana = await person(c, org, "Dana", "Reyes", "dana.reyes@example.com", "newsletter");
  const lee = await person(c, org, "Lee", "Park", "lee.park@example.com");
  const omar = await person(c, org, "Omar", "Haddad", "omar.haddad@example.com");
  const jo = await person(c, org, "Jo", "Bounce", "jo.bounce@example.com");
  const ren = await person(c, org, "Ren", "Ito", "ren.ito@example.com");

  await consent(c, org, cam, "granted", "portal", 40);
  await consent(c, org, dana, "granted", "newsletter", 30);
  await consent(c, org, lee, "granted", "manual", 20, "Signed the paper list at the counter.");
  await consent(c, org, omar, "granted", "newsletter", 25);
  await consent(c, org, omar, "revoked", "unsubscribe", 5, "Unsubscribed from an email.");
  await consent(c, org, jo, "granted", "newsletter", 15);
  // Ren never agreed to marketing email.
  await c.query(
    `INSERT INTO email_suppressions (org_id, email, reason, detail) VALUES ($1, 'jo.bounce@example.com', 'bounce', 'Mailbox does not exist.')`,
    [org],
  );

  await tag(c, org, "Regulars", [cam, dana, lee, omar, jo, ren]);
  await tag(c, org, "Wholesale", [lee]);

  const template = await id(
    c,
    `INSERT INTO templates (org_id, name, subject, preheader, blocks, created_by)
     VALUES ($1, 'Monthly specials', 'This month at Crumb & Copper', 'What is fresh this month', $2, $3) RETURNING id`,
    [org, JSON.stringify(SPECIALS_BLOCKS), bea],
  );
  const regulars = await id(c, `SELECT id FROM tags WHERE org_id = $1 AND name = 'Regulars'`, [
    org,
  ]);
  await c.query(
    `INSERT INTO campaigns (org_id, name, template_id, subject, preheader, blocks, audience, created_by)
     VALUES ($1, 'January specials', $2, 'Citrus season at Crumb & Copper', 'Blood-orange buns and free coffee for regulars', $3, $4, $5)`,
    [
      org,
      template,
      JSON.stringify(SPECIALS_BLOCKS),
      JSON.stringify({ kind: "tags", tagIds: [regulars] }),
      sky,
    ],
  );

  const thread = await id(
    c,
    `INSERT INTO message_threads (org_id, contact_id, last_message_at)
     VALUES ($1, $2, now() - interval '1 hour') RETURNING id`,
    [org, cam],
  );
  await c.query(
    `INSERT INTO messages (org_id, thread_id, direction, channel, body_text, author_user_id, status, created_at)
     VALUES ($1, $2, 'inbound', 'portal', $3, $4, 'received', now() - interval '3 hours'),
            ($1, $2, 'outbound', 'portal', $5, $6, 'sent', now() - interval '2 hours'),
            ($1, $2, 'inbound', 'portal', $7, $4, 'received', now() - interval '1 hour')`,
    [
      org,
      thread,
      "Hi! Could the wedding cake tasting include a gluten-free option?",
      await userId(c, "cam.customer@crumbandcopper.example.com"),
      "Yes, we'll add an almond-flour sponge to the tasting box.",
      sky,
      "Perfect, thank you. See you on the 14th.",
    ],
  );
}

export async function seedPhase3(c: Q): Promise<void> {
  const done = await c.query(
    `SELECT 1 FROM campaigns cp JOIN organizations o ON o.id = cp.org_id WHERE o.slug = 'crumb-and-copper' LIMIT 1`,
  );
  if (!done.rowCount) await seedCrumb(c);
}
