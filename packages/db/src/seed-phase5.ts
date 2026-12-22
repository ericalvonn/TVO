import type pg from "pg";

/**
 * Phase 5 seed: Northside Neighbors' evidence vault and an open grant
 * application with its checklist and questions, ready to answer from the
 * vault; Crumb & Copper's small vault and a bid, and its business credit tracker. Fictional throughout:
 * no real funders, suppliers or D-U-N-S numbers. Skipped once any evidence exists.
 */

type Q = pg.Client;

const one = async <T>(c: Q, text: string, params: unknown[] = []) =>
  (await c.query(text, params)).rows[0] as T;
const id = async (c: Q, text: string, params: unknown[] = []) =>
  (await one<{ id: string }>(c, text, params)).id;

/** A date this many days from today (America/Chicago), as YYYY-MM-DD. */
async function daysFromToday(c: Q, days: number): Promise<string> {
  return (
    await one<{ d: string }>(
      c,
      "SELECT to_char((now() AT TIME ZONE 'America/Chicago')::date + $1::int, 'YYYY-MM-DD') AS d",
      [days],
    )
  ).d;
}

interface SeedEvidence {
  key: string;
  kind: string;
  title: string;
  description?: string;
  value?: number;
  unit?: string;
  occurredOn?: string;
  periodStart?: string;
  periodEnd?: string;
  source?: string;
  program?: string;
  verified?: boolean;
  expiresOn?: string;
  autoMetric?: string;
}

export async function seedPhase5(c: Q): Promise<void> {
  const existing = await one<{ n: string }>(c, "SELECT count(*) AS n FROM evidence_items");
  if (Number(existing.n) > 0) return;

  const today = await daysFromToday(c, 0);
  const year = today.slice(0, 4);

  // Northside Neighbors: the vault.
  const ns = await id(c, "SELECT id FROM organizations WHERE slug = 'northside-neighbors'");
  const olivia = await id(
    c,
    "SELECT id FROM users WHERE email = 'olivia.owner@northside.example.org'",
  );
  const requests = await id(c, "SELECT id FROM pipelines WHERE org_id = $1 AND key = 'requests'", [
    ns,
  ]);

  const vault: SeedEvidence[] = [
    {
      key: "served",
      kind: "metric",
      title: "People served this year",
      unit: "people",
      periodStart: `${year}-01-01`,
      periodEnd: today,
      autoMetric: "people_served",
      program: "Housing help",
    },
    {
      key: "resolved",
      kind: "metric",
      title: "Requests resolved this year",
      unit: "requests",
      periodStart: `${year}-01-01`,
      periodEnd: today,
      autoMetric: "cases_resolved",
      program: "Housing help",
    },
    {
      key: "housed",
      kind: "outcome",
      title: "Families still housed six months after help",
      description:
        "Six months after we helped with rent or utilities, we called each family to ask whether they were still in their home.",
      value: 87,
      unit: "percent",
      periodStart: "2025-01-01",
      periodEnd: "2025-12-31",
      source: "Six-month follow-up calls, 2025 (62 of 71 families reached)",
      program: "Housing help",
      verified: true,
    },
    {
      key: "families",
      kind: "metric",
      title: "Families helped with rent or utilities",
      description: "One-time payments made straight to landlords and utility companies.",
      value: 214,
      unit: "families",
      periodStart: "2025-01-01",
      periodEnd: "2025-12-31",
      source: "2025 annual report",
      program: "Housing help",
      verified: true,
    },
    {
      key: "hours",
      kind: "metric",
      title: "Volunteer hours given",
      value: 3150,
      unit: "hours",
      periodStart: "2025-01-01",
      periodEnd: "2025-12-31",
      source: "Volunteer sign-in sheets, 2025",
      program: "Food pantry",
    },
    {
      key: "irs",
      kind: "certification",
      title: "IRS 501(c)(3) determination letter",
      description: "Tax-exempt public charity status, effective since founding.",
      occurredOn: "2014-05-12",
      source: "Letter on file in the office binder",
      verified: true,
    },
    {
      key: "insurance",
      kind: "insurance",
      title: "General liability insurance",
      description:
        "$1,000,000 per occurrence, covering the office, the pantry and volunteer events.",
      source: "Certificate of insurance from our agent",
      verified: true,
      expiresOn: await daysFromToday(c, 20),
    },
    {
      key: "permit",
      kind: "license",
      title: "Food establishment permit for the pantry",
      source: "City permit posted at the pantry",
      verified: true,
      expiresOn: await daysFromToday(c, 200),
      program: "Food pantry",
    },
    {
      key: "quote",
      kind: "testimonial",
      title: "A parent in the Housing help program",
      description:
        '"When I lost my job, Northside kept the lights on for my kids. Two months later I was working again and caught up on rent."',
      occurredOn: "2025-09-18",
      source: "Shared with permission on a follow-up call",
      program: "Housing help",
      verified: true,
    },
    {
      key: "story",
      kind: "case_study",
      title: "From an eviction notice to a signed lease",
      description:
        "A family of four came to us with a five-day eviction notice. We paid one month's rent to the landlord, connected them with a job-training program, and checked in monthly. A year later they had renewed their lease on their own.",
      occurredOn: "2025-03-02",
      source: "Case notes summary, written for sharing with no names",
      program: "Housing help",
    },
  ];

  const ids: Record<string, string> = {};
  for (const e of vault) {
    ids[e.key] = await id(
      c,
      `INSERT INTO evidence_items (org_id, kind, title, description, value, unit, occurred_on, period_start,
         period_end, source, program, verified, expires_on, auto_metric, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [
        ns,
        e.kind,
        e.title,
        e.description ?? "",
        e.value ?? null,
        e.unit ?? "",
        e.occurredOn ?? null,
        e.periodStart ?? null,
        e.periodEnd ?? null,
        e.source ?? "",
        e.program ?? "",
        e.verified ?? false,
        e.expiresOn ?? null,
        e.autoMetric ?? null,
        olivia,
      ],
    );
  }
  await c.query(
    `INSERT INTO evidence_links (org_id, evidence_id, target_type, target_id, created_by)
     VALUES ($1, $2, 'pipeline', $3, $4)`,
    [ns, ids.resolved, requests, olivia],
  );
  // Count the figures now, as the worker does each night.
  await c.query("SELECT set_config('app.job_worker', 'on', false)");
  await c.query("SELECT app.refresh_evidence($1, NULL)", [ns]);
  await c.query("SELECT set_config('app.job_worker', '', false)");

  // An open grant application: its checklist and its questions.
  const grant = await id(
    c,
    `INSERT INTO applications (org_id, title, funder, kind, due_on, notes, created_by)
     VALUES ($1, 'Neighborhood Stability Grant 2027', 'Bayou City Community Fund', 'grant', $2,
             'Up to $25,000 for programs that keep families in their homes.', $3) RETURNING id`,
    [ns, await daysFromToday(c, 30), olivia],
  );
  const checklist: [string, string[]][] = [
    ["IRS letter showing 501(c)(3) status", [ids.irs!]],
    ["Proof of general liability insurance", [ids.insurance!]],
    ["Outcome data from the last 12 months", [ids.housed!]],
    ["Most recent audited financial statements", []],
  ];
  for (const [i, [text, ev]] of checklist.entries()) {
    await c.query(
      `INSERT INTO requirements (org_id, application_id, position, text, evidence_ids) VALUES ($1,$2,$3,$4,$5)`,
      [ns, grant, i + 1, text, ev],
    );
  }
  const questions: [string, number][] = [
    ["Describe the need your program addresses and who it serves.", 250],
    ["What results did your program achieve in the last year? Use numbers where you can.", 250],
    ["How will you measure success with this grant?", 200],
  ];
  for (const [i, [q, limit]] of questions.entries()) {
    await c.query(
      `INSERT INTO responses (org_id, application_id, position, question, word_limit, created_by)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [ns, grant, i + 1, q, limit, olivia],
    );
  }

  // Crumb & Copper: a little proof of its own, and a wholesale bid under way.
  const ccVault = [
    [
      "testimonial",
      "A wholesale customer",
      '"Their sourdough sells out by ten every Saturday."',
      "Email from a cafe owner, shared with permission",
    ],
    [
      "metric",
      "Wholesale accounts",
      "Cafes and grocers we deliver to every week.",
      "Delivery schedule",
    ],
  ];
  const ccIds: string[] = [];
  for (const [kind, title, description, source] of ccVault) {
    ccIds.push(
      await id(
        c,
        `INSERT INTO evidence_items (org_id, kind, title, description, source, value, unit)
         SELECT o.id, $1, $2, $3, $4, CASE WHEN $1 = 'metric' THEN 9 END, CASE WHEN $1 = 'metric' THEN 'accounts' ELSE '' END
         FROM organizations o WHERE o.slug = 'crumb-and-copper' RETURNING id`,
        [kind, title, description, source],
      ),
    );
  }
  const bid = await id(
    c,
    `INSERT INTO applications (org_id, title, funder, kind, due_on)
     SELECT id, 'School district bakery bid', 'Harris County schools (sample)', 'bid', $1
     FROM organizations WHERE slug = 'crumb-and-copper' RETURNING id`,
    [await daysFromToday(c, 60)],
  );
  await c.query(
    `INSERT INTO requirements (org_id, application_id, position, text, evidence_ids)
     SELECT org_id, id, 1, 'Two references from current wholesale customers', $2 FROM applications WHERE id = $1`,
    [bid, [ccIds[0]]],
  );
  await c.query(
    `INSERT INTO responses (org_id, application_id, position, question, word_limit)
     SELECT org_id, id, 1, 'Describe your capacity to deliver weekly.', 150 FROM applications WHERE id = $1`,
    [bid],
  );

  // Crumb & Copper: building business credit. Scores come later, typed in by Bea.
  const cc = await id(c, "SELECT id FROM organizations WHERE slug = 'crumb-and-copper'");
  const bea = await id(
    c,
    "SELECT id FROM users WHERE email = 'bea.owner@crumbandcopper.example.com'",
  );
  await c.query(
    `INSERT INTO credit_profiles (org_id, duns_status, dnb_file, experian_file, equifax_file, next_review_on,
       notes, updated_by)
     VALUES ($1, 'applied', 'unknown', 'open', 'unknown', $2, 'Applied for a D-U-N-S number online.', $3)`,
    [cc, await daysFromToday(c, 45), bea],
  );
  const lines: [string, string, string[], number, string][] = [
    ["Gulf Coast Restaurant Supply", "net_terms", ["dnb", "experian"], 8, "2025-11-03"],
    ["Bayou Packaging Co.", "net_terms", ["dnb"], 4, "2026-06-15"],
  ];
  for (const [vendor, kind, reportsTo, onTime, opened] of lines) {
    await c.query(
      `INSERT INTO tradelines (org_id, vendor, kind, reports_to, terms, opened_on, payments_on_time, created_by)
       VALUES ($1,$2,$3,$4,'Net 30',$5,$6,$7)`,
      [cc, vendor, kind, reportsTo, opened, onTime, bea],
    );
  }
}
