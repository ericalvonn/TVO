import type pg from "pg";

/**
 * Phase 6 seed: each client organization's subscription (Northside on a
 * founding rate with the nonprofit coupon), a payment account on the in-memory
 * processor for Northside and Crumb & Copper, Proof & Batter invoices issued by
 * the billing run, Crumb & Copper's own invoices and an estimate, and
 * Northside's gifts. Fictional throughout. Skipped once any subscription exists.
 */

type Q = pg.Client;

const one = async <T>(c: Q, text: string, params: unknown[] = []) =>
  (await c.query(text, params)).rows[0] as T;
const id = async (c: Q, text: string, params: unknown[] = []) =>
  (await one<{ id: string }>(c, text, params)).id;

const orgId = (c: Q, slug: string) => id(c, "SELECT id FROM organizations WHERE slug = $1", [slug]);

interface SubSeed {
  slug: string;
  plan: string;
  term: string;
  startsDaysAgo: number;
  billing?: string;
  listPriceCents: number;
  foundingPriceCents?: number;
  couponCode?: string;
  setupFeeCents?: number;
  websiteValueCents: number;
  websitePaidUpfront?: boolean;
  extraUsers?: number;
}

const SUBSCRIPTIONS: SubSeed[] = [
  {
    slug: "northside-neighbors",
    plan: "growth",
    term: "12_month",
    startsDaysAgo: 75,
    listPriceCents: 69_700,
    foundingPriceCents: 59_700,
    couponCode: "NONPROFIT10",
    websiteValueCents: 300_000,
  },
  {
    slug: "crumb-and-copper",
    plan: "growth",
    term: "6_month",
    startsDaysAgo: 40,
    listPriceCents: 69_700,
    setupFeeCents: 50_000,
    websiteValueCents: 300_000,
    extraUsers: 2,
  },
  {
    slug: "bayou-youth",
    plan: "foundation",
    term: "month_to_month",
    startsDaysAgo: 10,
    listPriceCents: 39_700,
    couponCode: "NONPROFIT10",
    websiteValueCents: 300_000,
    websitePaidUpfront: true,
  },
  {
    slug: "magnolia-notary",
    plan: "foundation",
    term: "3_month_min",
    startsDaysAgo: 0,
    listPriceCents: 39_700,
    websiteValueCents: 0,
  },
];

async function invoice(
  c: Q,
  org: string,
  contact: string,
  s: {
    kind?: string;
    title: string;
    memo?: string;
    lines: [string, number, number][];
    status?: "draft" | "sent" | "accepted" | "paid";
    number?: string;
    issuedDaysAgo?: number;
    dueInDays?: number;
    by: string;
  },
): Promise<string> {
  const inv = await id(
    c,
    `INSERT INTO invoices (org_id, kind, contact_id, title, memo, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [org, s.kind ?? "invoice", contact, s.title, s.memo ?? "", s.by],
  );
  let pos = 0;
  for (const [description, quantity, unit] of s.lines) {
    pos += 1;
    await c.query(
      `INSERT INTO invoice_lines (org_id, invoice_id, position, description, quantity, unit_cents)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [org, inv, pos, description, quantity, unit],
    );
  }
  if (s.status && s.status !== "draft") {
    await c.query(
      `UPDATE invoices SET status = $2, number = $3,
         issued_on = app.today() - $4::int, due_on = app.today() - $4::int + $5::int,
         sent_at = now() - make_interval(days => $4::int),
         accepted_at = CASE WHEN $2 = 'accepted' THEN now() END
       WHERE id = $1`,
      [
        inv,
        s.status === "paid" ? "sent" : s.status,
        s.number,
        s.issuedDaysAgo ?? 0,
        s.dueInDays ?? 14,
      ],
    );
    if (s.status === "paid") {
      const total = await one<{ total_cents: number }>(
        c,
        "SELECT total_cents FROM invoices WHERE id = $1",
        [inv],
      );
      await c.query(
        `INSERT INTO payments (org_id, purpose, invoice_id, provider, provider_ref, amount_cents, status, succeeded_at)
         VALUES ($1, 'invoice', $2, 'memory', $3, $4, 'succeeded', now() - interval '2 days')`,
        [org, inv, `pay_seed_${s.number}`, total.total_cents],
      );
      await c.query(
        `UPDATE invoices SET amount_paid_cents = total_cents, status = 'paid', paid_at = now() - interval '2 days'
         WHERE id = $1`,
        [inv],
      );
    }
  }
  return inv;
}

export async function seedPhase6(c: Q): Promise<void> {
  const existing = await one<{ n: string }>(c, "SELECT count(*) AS n FROM subscriptions");
  if (Number(existing.n) > 0) return;

  const avery = await id(
    c,
    "SELECT id FROM users WHERE email = 'avery.admin@proofandbatter.example'",
  );

  // Subscriptions: the live one sets each organization's plan.
  for (const s of SUBSCRIPTIONS) {
    const org = await orgId(c, s.slug);
    await c.query(
      `INSERT INTO subscriptions (org_id, plan_code, term, billing, starts_on, list_price_cents,
         founding_price_cents, founding_until, coupon_code, setup_fee_cents, website_value_cents,
         website_paid_upfront, extra_users, created_by)
       VALUES ($1,$2,$3,$4, app.today() - $5::int, $6, $7,
         CASE WHEN $7::int IS NULL THEN NULL ELSE app.today() - $5::int + 365 END,
         $8,$9,$10,$11,$12,$13)`,
      [
        org,
        s.plan,
        s.term,
        s.billing ?? "monthly",
        s.startsDaysAgo,
        s.listPriceCents,
        s.foundingPriceCents ?? null,
        s.couponCode ?? null,
        s.setupFeeCents ?? 0,
        s.websiteValueCents,
        s.websitePaidUpfront ?? false,
        s.extraUsers ?? 0,
        avery,
      ],
    );
  }

  // The billing run, as the worker would: an invoice for every period that has started.
  await c.query("SELECT set_config('app.job_worker', 'on', true)");
  await c.query("SELECT app.run_billing()");
  await c.query("SELECT set_config('app.job_worker', '', true)");
  // Seeded orgs get no emails for the seed's own invoices.
  await c.query("DELETE FROM jobs WHERE kind = 'billing.issued' AND done_at IS NULL");
  // The run caught up on past months today; date them as if each was issued on time.
  await c.query(
    `UPDATE billing_invoices SET issued_on = period_start, due_on = period_start + 7
     WHERE kind = 'subscription' AND period_start < app.today()`,
  );

  // Northside paid its first two months (one early, one a few days late);
  // Crumb & Copper paid its first.
  const ns = await orgId(c, "northside-neighbors");
  const cc = await orgId(c, "crumb-and-copper");
  await c.query(
    `WITH ordered AS (
       SELECT id, due_on, row_number() OVER (ORDER BY period_start) AS n FROM billing_invoices
       WHERE org_id = $1 AND kind = 'subscription')
     UPDATE billing_invoices b SET status = 'paid', paid_at = now(),
       paid_on = LEAST(app.today(), CASE WHEN o.n = 1 THEN o.due_on - 2 ELSE o.due_on + 3 END),
       payment_ref = 'pay_seed_pb_' || o.n
     FROM ordered o WHERE b.id = o.id AND o.n <= 2`,
    [ns],
  );
  await c.query(
    `UPDATE billing_invoices SET status = 'paid', paid_on = LEAST(app.today(), due_on), paid_at = now(),
       payment_ref = 'pay_seed_cc_1'
     WHERE id = (SELECT id FROM billing_invoices WHERE org_id = $1 ORDER BY period_start LIMIT 1)`,
    [cc],
  );

  // Payment accounts on the in-memory processor: money goes to the org's own account.
  const olivia = await id(
    c,
    "SELECT id FROM users WHERE email = 'olivia.owner@northside.example.org'",
  );
  const bea = await id(
    c,
    "SELECT id FROM users WHERE email = 'bea.owner@crumbandcopper.example.com'",
  );
  for (const [org, ref, by] of [
    [ns, "acct_memory_northside", olivia],
    [cc, "acct_memory_crumb", bea],
  ] as const) {
    await c.query(
      `INSERT INTO processor_accounts (org_id, provider, account_ref, status, charges_enabled, details_submitted, connected_by)
       VALUES ($1, 'memory', $2, 'active', true, true, $3)`,
      [org, ref, by],
    );
  }
  // Northside's donation page offers these funds.
  await c.query(`UPDATE organizations SET settings = settings || $2::jsonb WHERE id = $1`, [
    ns,
    JSON.stringify({ donation_funds: ["Where it's needed most", "Food pantry", "Youth programs"] }),
  ]);

  // Crumb & Copper's own invoices to Cam: one paid, one open, and an estimate awaiting an answer.
  const camC = await id(
    c,
    "SELECT id FROM contacts WHERE org_id = $1 AND email = 'cam.customer@crumbandcopper.example.com'",
    [cc],
  );
  await invoice(c, cc, camC, {
    title: "Birthday cake and cupcakes",
    lines: [
      ["Two-tier birthday cake", 1, 18_500],
      ["Cupcakes, dozen", 2, 3_600],
    ],
    status: "paid",
    number: "INV-0001",
    issuedDaysAgo: 20,
    by: bea,
  });
  await invoice(c, cc, camC, {
    title: "Office breakfast tray",
    memo: "Thank you for your order!",
    lines: [
      ["Pastry tray for 20", 1, 14_000],
      ["Coffee service", 20, 350],
    ],
    status: "sent",
    number: "INV-0002",
    issuedDaysAgo: 3,
    by: bea,
  });
  await invoice(c, cc, camC, {
    kind: "estimate",
    title: "Wedding cake, 120 guests",
    memo: "Includes delivery and setup. A 50% deposit holds the date.",
    lines: [
      ["Four-tier wedding cake, 120 servings", 120, 650],
      ["Delivery and setup", 1, 7_500],
    ],
    status: "sent",
    number: "EST-0001",
    issuedDaysAgo: 2,
    dueInDays: 30,
    by: bea,
  });

  // Northside's gifts: online gifts with receipts, a check, and a monthly donor.
  const mariaC = await id(
    c,
    "SELECT id FROM contacts WHERE org_id = $1 AND email = 'maria.member@northside.example.org'",
    [ns],
  );
  const gifts: [string, string, number, string, string | null, number][] = [
    ["Maria Member", "maria.member@northside.example.org", 5_000, "Food pantry", mariaC, 30],
    ["Dana Rivers", "dana.rivers@example.com", 2_500, "", null, 12],
    ["Lee Okafor", "lee.okafor@example.com", 10_000, "Back-to-school drive", null, 4],
  ];
  for (const [name, email, amount, fund, contact, daysAgo] of gifts) {
    const gift = await id(
      c,
      `INSERT INTO donations (org_id, contact_id, donor_name, donor_email, amount_cents, fund, source, status,
                              received_on, receipt_sent_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,'widget', 'succeeded', app.today() - $7::int, now() - make_interval(days => $7::int),
               now() - make_interval(days => $7::int))
       RETURNING id`,
      [ns, contact, name, email, amount, fund, daysAgo],
    );
    await c.query(
      `INSERT INTO payments (org_id, purpose, donation_id, provider, provider_ref, amount_cents, status, succeeded_at)
       VALUES ($1, 'donation', $2, 'memory', 'pay_seed_gift_' || $3, $4, 'succeeded', now())`,
      [ns, gift, gift, amount],
    );
    await c.query("SELECT app.complete_donation($1)", [gift]);
  }
  await c.query(
    `INSERT INTO donations (org_id, donor_name, donor_email, amount_cents, fund, note, method, source, status,
                            received_on, created_by)
     VALUES ($1, 'Grace Fellowship Church', 'office@gracefellowship.example.org', 50000, 'Food pantry',
             'Check from the fall collection', 'check', 'manual', 'succeeded', app.today() - 8, $2)
     RETURNING id`,
    [ns, olivia],
  );
  await c.query(
    `SELECT app.complete_donation(id) FROM donations WHERE org_id = $1 AND method = 'check'`,
    [ns],
  );
  const monthly = await id(
    c,
    `INSERT INTO recurring_donations (org_id, donor_name, donor_email, amount_cents, fund, status, provider,
                                      provider_ref, started_at)
     VALUES ($1, 'Sam Patel', 'sam.patel@example.com', 2000, '', 'active', 'memory', 'sub_seed_patel',
             now() - interval '40 days')
     RETURNING id`,
    [ns],
  );
  for (const daysAgo of [40, 10]) {
    const gift = await id(
      c,
      `INSERT INTO donations (org_id, recurring_id, donor_name, donor_email, amount_cents, source, status,
                              received_on, receipt_sent_at)
       VALUES ($1, $2, 'Sam Patel', 'sam.patel@example.com', 2000, 'widget', 'succeeded', app.today() - $3::int, now())
       RETURNING id`,
      [ns, monthly, daysAgo],
    );
    await c.query("SELECT app.complete_donation($1)", [gift]);
  }
  await c.query(
    `UPDATE recurring_donations r SET contact_id = d.contact_id
     FROM donations d WHERE d.recurring_id = r.id AND r.id = $1`,
    [monthly],
  );
}
