import type pg from "pg";

/**
 * Phase 1 seed: fictional contacts, cases, forms and studio work. Runs once per
 * organization (skipped when the organization already has contacts).
 */

type Q = pg.Client;

async function one<T = Record<string, unknown>>(c: Q, text: string, params: unknown[] = []) {
  const { rows } = await c.query(text, params);
  return rows[0] as T;
}
const id = async (c: Q, text: string, params: unknown[] = []) =>
  (await one<{ id: string }>(c, text, params)).id;

const userId = (c: Q, email: string) => id(c, "SELECT id FROM users WHERE email = $1", [email]);
const orgId = (c: Q, slug: string) => id(c, "SELECT id FROM organizations WHERE slug = $1", [slug]);
const stageId = (c: Q, org: string, key: string) =>
  id(
    c,
    `SELECT s.id FROM stages s JOIN pipelines p ON p.id = s.pipeline_id
     WHERE p.org_id = $1 AND p.is_default AND s.key = $2`,
    [org, key],
  );

interface ContactSeed {
  first: string;
  last: string;
  email?: string | null;
  phone?: string | null;
  type?: string;
  assignedTo?: string | null;
  portalUser?: string | null;
  isMinor?: boolean;
  source?: string;
  custom?: Record<string, unknown>;
  city?: string;
}

async function contact(c: Q, org: string, s: ContactSeed) {
  return id(
    c,
    `INSERT INTO contacts (org_id, first_name, last_name, email, phone, contact_type, assigned_to, portal_user_id,
                           is_minor, source, custom_fields, city)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [
      org,
      s.first,
      s.last,
      s.email ?? null,
      s.phone ?? null,
      s.type ?? "client",
      s.assignedTo ?? null,
      s.portalUser ?? null,
      s.isMinor ?? false,
      s.source ?? "manual",
      JSON.stringify(s.custom ?? {}),
      s.city ?? null,
    ],
  );
}

async function item(
  c: Q,
  org: string,
  s: {
    stage: string;
    title: string;
    description?: string;
    contact: string;
    assignedTo?: string | null;
    source?: string;
    priority?: string;
    valueCents?: number;
    dueInDays?: number;
    custom?: Record<string, unknown>;
  },
) {
  const stage = await stageId(c, org, s.stage);
  return id(
    c,
    `INSERT INTO items (org_id, pipeline_id, stage_id, title, description, contact_id, assigned_to, source, priority,
                        value_cents, due_on, custom_fields)
     SELECT $1, s.pipeline_id, s.id, $3, $4, $5, $6, $7, $8, $9,
            CASE WHEN $10::int IS NULL THEN NULL ELSE current_date + $10::int END, $11
     FROM stages s WHERE s.id = $2 RETURNING id`,
    [
      org,
      stage,
      s.title,
      s.description ?? null,
      s.contact,
      s.assignedTo ?? null,
      s.source ?? "manual",
      s.priority ?? "normal",
      s.valueCents ?? null,
      s.dueInDays ?? null,
      JSON.stringify(s.custom ?? {}),
    ],
  );
}

async function note(
  c: Q,
  org: string,
  itemId: string,
  body: string,
  by: string,
  opts: { shared?: boolean; sensitive?: boolean } = {},
) {
  await c.query(
    `INSERT INTO activities (org_id, item_id, kind, visibility, sensitive, body, created_by)
     VALUES ($1, $2, 'note', $3, $4, $5, $6)`,
    [org, itemId, opts.shared ? "shared" : "internal", opts.sensitive ?? false, body, by],
  );
}

async function moveStage(c: Q, org: string, itemId: string, key: string, by: string) {
  await c.query("SELECT set_config('app.user_id', $1, true)", [by]);
  await c.query("UPDATE items SET stage_id = $2 WHERE id = $1", [
    itemId,
    await stageId(c, org, key),
  ]);
  await c.query("SELECT set_config('app.user_id', '', true)");
}

interface FieldSeed {
  key: string;
  label: string;
  type: string;
  mapsTo?: string;
  required?: boolean;
  options?: string[];
  showIf?: { field: string; equals: unknown };
  consent?: "email" | "sms";
  help?: string;
}

async function form(
  c: Q,
  org: string,
  f: { slug: string; title: string; intro: string; submitLabel: string; contactType: string },
  fields: FieldSeed[],
) {
  const formId = await id(
    c,
    `INSERT INTO forms (org_id, slug, title, intro, submit_label, status, contact_type)
     VALUES ($1,$2,$3,$4,$5,'published',$6) RETURNING id`,
    [org, f.slug, f.title, f.intro, f.submitLabel, f.contactType],
  );
  let order = 0;
  for (const x of fields) {
    await c.query(
      `INSERT INTO form_fields (org_id, form_id, key, label, help, field_type, maps_to, consent_channel, required,
                                options, show_if, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        org,
        formId,
        x.key,
        x.label,
        x.help ?? "",
        x.type,
        x.mapsTo ?? null,
        x.consent ?? null,
        x.required ?? false,
        x.options ?? [],
        x.showIf ? JSON.stringify(x.showIf) : null,
        ++order,
      ],
    );
  }
  return formId;
}

/** Submits through the real function, as an anonymous visitor (or as `asUser`). */
async function submit(c: Q, orgSlug: string, formSlug: string, answers: object, asUser = "") {
  await c.query("SELECT set_config('app.user_id', $1, true), set_config('app.org_id', '', true)", [
    asUser,
  ]);
  const r = await one<{ r: { submissionId: string; itemNumber: number } }>(
    c,
    "SELECT app.submit_form($1, $2, $3) AS r",
    [orgSlug, formSlug, JSON.stringify(answers)],
  );
  await c.query("SELECT set_config('app.user_id', '', true)");
  return r.r;
}

const NORTHSIDE_NEEDS = [
  "Rent or utilities",
  "Food",
  "Transportation",
  "Home repair",
  "Something else",
];

export const NORTHSIDE_REQUEST_FIELDS: FieldSeed[] = [
  { key: "first_name", label: "First name", type: "text", mapsTo: "first_name", required: true },
  { key: "last_name", label: "Last name", type: "text", mapsTo: "last_name", required: true },
  { key: "email", label: "Email", type: "email", mapsTo: "email", required: true },
  {
    key: "phone",
    label: "Phone",
    type: "phone",
    mapsTo: "phone",
    help: "Only if you'd like a call back.",
  },
  {
    key: "need",
    label: "What do you need help with?",
    type: "select",
    mapsTo: "item_title",
    required: true,
    options: NORTHSIDE_NEEDS,
  },
  {
    key: "utility_company",
    label: "Which company is the bill from?",
    type: "text",
    showIf: { field: "need", equals: "Rent or utilities" },
  },
  {
    key: "details",
    label: "Tell us a little more",
    type: "long_text",
    mapsTo: "item_description",
    required: true,
    help: "Please don't include Social Security, bank or card numbers.",
  },
  {
    key: "email_ok",
    label: "Yes, Northside Neighbors may email me about my request.",
    type: "consent",
    consent: "email",
  },
  {
    key: "texts_ok",
    label: "Yes, Northside Neighbors may text me about my request. Message rates may apply.",
    type: "consent",
    consent: "sms",
  },
];

async function seedNorthside(c: Q) {
  const org = await orgId(c, "northside-neighbors");
  const olivia = await userId(c, "olivia.owner@northside.example.org");
  const marcus = await userId(c, "marcus.manager@northside.example.org");
  const sam = await userId(c, "sam.staff@northside.example.org");
  const val = await userId(c, "val.volunteer@northside.example.org");
  const maria = await userId(c, "maria.member@northside.example.org");
  const avery = await userId(c, "avery.admin@proofandbatter.example");

  await c.query(
    `UPDATE organizations SET launched_at = '2026-11-03T15:00:00Z',
       settings = settings || '{"widget_origins": ["https://northside.example.org", "http://localhost:8080"]}'
     WHERE id = $1`,
    [org],
  );
  await c.query(
    `INSERT INTO operating_profiles (org_id, answers, current_step, completed_at, applied_at, updated_by)
     VALUES ($1, $2, 'done', now(), now(), $3)`,
    [
      org,
      JSON.stringify({
        mission: "We help Northside families stay housed, fed and connected.",
        audience: ["individuals", "families", "seniors"],
        contact_label: "Members",
        item_label: "Cases & requests",
        channels: ["phone", "walk_in", "website_form"],
        time_sinks: ["answering_requests", "following_up", "reporting"],
        serves_minors: "no",
        financial_info: "no",
        team_size: "6_15",
        first_win: "Stop losing requests that come in by phone and email.",
      }),
      olivia,
    ],
  );

  await form(
    c,
    org,
    {
      slug: "request-help",
      title: "Request help",
      intro:
        "Tell us what's going on and a neighbor will get back to you within two business days.",
      submitLabel: "Send my request",
      contactType: "client",
    },
    NORTHSIDE_REQUEST_FIELDS,
  );

  for (const [key, label, type, options] of [
    ["household_size", "Household size", "number", []],
    ["preferred_contact", "Best way to reach", "select", ["Phone", "Email", "Text"]],
  ] as const) {
    await c.query(
      `INSERT INTO custom_fields (org_id, entity, key, label, field_type, options) VALUES ($1,'contact',$2,$3,$4,$5)`,
      [org, key, label, type, options],
    );
  }
  const tags: Record<string, string> = {};
  for (const name of ["Rent help", "Food pantry", "Seniors", "Spanish speaker"]) {
    tags[name] = await id(c, "INSERT INTO tags (org_id, name) VALUES ($1, $2) RETURNING id", [
      org,
      name,
    ]);
  }

  // Maria has portal access (her staff invited her); the rest do not.
  const mariaC = await contact(c, org, {
    first: "Maria",
    last: "Member",
    email: "maria.member@northside.example.org",
    phone: "(713) 555-0101",
    portalUser: maria,
    custom: { household_size: 4, preferred_contact: "Email" },
    city: "Houston",
  });
  const james = await contact(c, org, {
    first: "James",
    last: "Carter",
    email: "james.carter@example.net",
    phone: "(713) 555-0144",
    assignedTo: sam,
    city: "Houston",
  });
  const linh = await contact(c, org, { first: "Linh", last: "Nguyen", email: "linh@example.net" });
  const rosa = await contact(c, org, {
    first: "Rosa",
    last: "Delgado",
    email: "rosa.delgado@example.net",
    phone: "(832) 555-0190",
  });
  // A duplicate, as happens when someone calls and also fills in the form.
  const rosa2 = await contact(c, org, {
    first: "Rosa",
    last: "Delgado",
    email: null,
    phone: "(832) 555-0190",
    source: "import",
  });
  const dev = await contact(c, org, {
    first: "Dev",
    last: "Patel",
    email: "dev.patel@example.net",
  });
  const ruth = await contact(c, org, {
    first: "Ruth",
    last: "Okafor",
    phone: "(713) 555-0177",
    type: "volunteer",
  });

  for (const [cid, tag] of [
    [mariaC, "Food pantry"],
    [james, "Rent help"],
    [rosa, "Seniors"],
    [rosa, "Spanish speaker"],
    [rosa2, "Spanish speaker"],
  ] as const) {
    await c.query("INSERT INTO contact_tags (org_id, contact_id, tag_id) VALUES ($1,$2,$3)", [
      org,
      cid,
      tags[tag],
    ]);
  }
  void ruth;

  // Maria's request comes in through the real form pipeline.
  const r1 = await submit(c, "northside-neighbors", "request-help", {
    first_name: "Maria",
    last_name: "Member",
    email: "maria.member@northside.example.org",
    need: "Food",
    details: "Our pantry box didn't arrive this week and we're running low before payday.",
    email_ok: true,
    texts_ok: false,
  });
  const r1Item = await id(c, "SELECT id FROM items WHERE org_id = $1 AND number = $2", [
    org,
    r1.itemNumber,
  ]);
  await c.query("UPDATE items SET assigned_to = $2 WHERE id = $1", [r1Item, sam]);
  await moveStage(c, org, r1Item, "reviewing", marcus);
  await note(c, org, r1Item, "We've added you to Thursday's delivery route.", sam, {
    shared: true,
  });
  await note(c, org, r1Item, "Household income dropped after a job loss in October.", sam, {
    sensitive: true,
  });
  await note(c, org, r1Item, "Check whether she qualifies for the weekly senior box too.", marcus);

  const r2 = await item(c, org, {
    stage: "in_progress",
    title: "Rent or utilities",
    description: "Behind one month on electric after a hospital stay.",
    contact: james,
    assignedTo: sam,
    priority: "high",
    dueInDays: 3,
  });
  await note(c, org, r2, "Called CenterPoint; payment plan pending.", sam);
  await item(c, org, {
    stage: "submitted",
    title: "Transportation",
    description: "Needs rides to dialysis on Tuesdays and Fridays.",
    contact: linh,
    source: "form",
  });
  const r4 = await item(c, org, {
    stage: "reviewing",
    title: "Home repair",
    description: "Porch step is broken; worried about falls.",
    contact: dev,
    assignedTo: val,
    dueInDays: 6,
  });
  await note(c, org, r4, "Measured the step: 36 inches wide.", val);
  const r5 = await item(c, org, {
    stage: "resolved",
    title: "Something else",
    description: "Help filling in a library card application.",
    contact: mariaC,
  });
  await note(c, org, r5, "All done. Enjoy the library!", marcus, { shared: true });
  await item(c, org, {
    stage: "submitted",
    title: "Food",
    description: "Asking about the Saturday pantry hours.",
    contact: rosa,
    source: "manual",
  });

  await c.query(
    `INSERT INTO saved_segments (org_id, owner_user_id, name, filters, shared)
     VALUES ($1, $2, 'Seniors who speak Spanish', $3, true)`,
    [org, olivia, JSON.stringify({ tags: [tags["Seniors"], tags["Spanish speaker"]] })],
  );

  // Studio work, through the real functions as a studio admin.
  await c.query("SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true)", [
    olivia,
    org,
  ]);
  const banner = await id(
    c,
    `INSERT INTO service_requests (org_id, title, details, requested_by)
     VALUES ($1, 'Update the holiday hours banner', 'Closed Dec 24 to Jan 1; pantry open Dec 30.', $2) RETURNING id`,
    [org, olivia],
  );
  const signup = await id(
    c,
    `INSERT INTO service_requests (org_id, title, details, requested_by)
     VALUES ($1, 'Add a volunteer sign-up page', 'A page where people pick shifts for the January food drive.', $2)
     RETURNING id`,
    [org, marcus],
  );
  await c.query("SELECT set_config('app.user_id', $1, true), set_config('app.org_id', '', true)", [
    avery,
  ]);
  await c.query(
    "SELECT app.scope_service_request($1, 45, 'Banner text and dates on the home page.')",
    [banner],
  );
  await c.query(
    "SELECT app.log_studio_time($1, $2, 45, (now() AT TIME ZONE 'America/Chicago')::date, 'Updated holiday banner')",
    [org, banner],
  );
  await c.query("SELECT app.set_service_request_status($1, 'done', NULL)", [banner]);
  await c.query(
    "SELECT app.scope_service_request($1, 240, 'New page, shift picker form, and confirmation emails.')",
    [signup],
  );
  await c.query("SELECT set_config('app.user_id', '', true), set_config('app.org_id', '', true)");
}

async function seedBayou(c: Q) {
  const org = await orgId(c, "bayou-youth");
  const pat = await userId(c, "pat.parent@bayouyouth.example.org");
  const sid = await userId(c, "sid.staff@bayouyouth.example.org");
  const patC = await contact(c, org, {
    first: "Pat",
    last: "Parent",
    email: "pat.parent@bayouyouth.example.org",
    portalUser: pat,
    type: "guardian",
  });
  // Minors: minimum fields only, no contact details, no account.
  const jamie = await contact(c, org, {
    first: "Jamie",
    last: "Parent",
    isMinor: true,
    type: "youth",
  });
  const other = await contact(c, org, {
    first: "Avery",
    last: "Lopez",
    isMinor: true,
    type: "youth",
  });
  await c.query(
    "INSERT INTO contact_relationships (org_id, contact_id, related_contact_id, kind) VALUES ($1,$2,$3,'guardian')",
    [org, patC, jamie],
  );
  const reg = await item(c, org, {
    stage: "reviewing",
    title: "Summer camp registration",
    contact: jamie,
    assignedTo: sid,
  });
  await note(c, org, reg, "Camp starts June 8. Bring a water bottle!", sid, { shared: true });
  await item(c, org, { stage: "submitted", title: "Tutoring sign-up", contact: other });
}

async function seedCrumb(c: Q) {
  const org = await orgId(c, "crumb-and-copper");
  const cam = await userId(c, "cam.customer@crumbandcopper.example.com");
  const sky = await userId(c, "sky.staff@crumbandcopper.example.com");
  const camC = await contact(c, org, {
    first: "Cam",
    last: "Customer",
    email: "cam.customer@crumbandcopper.example.com",
    portalUser: cam,
    type: "customer",
  });
  const priya = await contact(c, org, {
    first: "Priya",
    last: "Shah",
    email: "priya@example.com",
    type: "lead",
    assignedTo: sky,
  });
  const wedding = await item(c, org, {
    stage: "proposal",
    title: "Wedding cake, 120 guests",
    contact: camC,
    valueCents: 85_000,
  });
  await note(c, org, wedding, "Tasting booked for the 14th.", sky, { shared: true });
  await item(c, org, {
    stage: "contacted",
    title: "Office breakfast catering",
    contact: priya,
    assignedTo: sky,
    valueCents: 32_000,
  });
  await form(
    c,
    org,
    {
      slug: "order-inquiry",
      title: "Ask about an order",
      intro: "Tell us about your event and we'll reply within a day.",
      submitLabel: "Ask about my order",
      contactType: "lead",
    },
    [
      { key: "name", label: "Your name", type: "text", mapsTo: "first_name", required: true },
      { key: "email", label: "Email", type: "email", mapsTo: "email", required: true },
      {
        key: "event",
        label: "What's the occasion?",
        type: "text",
        mapsTo: "item_title",
        required: true,
      },
      { key: "date", label: "Event date", type: "date" },
      { key: "notes", label: "Anything else?", type: "long_text", mapsTo: "item_description" },
      {
        key: "email_ok",
        label: "Send me Crumb & Copper news and offers by email.",
        type: "consent",
        consent: "email",
      },
    ],
  );
}

async function seedMagnolia(c: Q) {
  const org = await orgId(c, "magnolia-notary");
  const nia = await userId(c, "nia.owner@magnolianotary.example.com");
  await c.query(
    `INSERT INTO operating_profiles (org_id, answers, current_step, updated_by) VALUES ($1, $2, 'audience', $3)`,
    [org, JSON.stringify({ mission: "Mobile notary and loan signing across Harris County." }), nia],
  );
}

export async function seedPhase1(c: Q): Promise<void> {
  const steps: [string, (c: Q) => Promise<void>][] = [
    ["northside-neighbors", seedNorthside],
    ["bayou-youth", seedBayou],
    ["crumb-and-copper", seedCrumb],
    ["magnolia-notary", seedMagnolia],
  ];
  for (const [slug, fn] of steps) {
    const done = await c.query(
      `SELECT 1 FROM organizations o WHERE o.slug = $1 AND (
         EXISTS (SELECT 1 FROM contacts WHERE org_id = o.id) OR
         EXISTS (SELECT 1 FROM operating_profiles WHERE org_id = o.id))`,
      [slug],
    );
    if (done.rowCount) continue;
    await fn(c);
  }
}
