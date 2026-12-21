import type pg from "pg";
import { DIAGNOSTIC_QUESTIONS, KNOWLEDGE_ITEMS } from "./seed-phase4-content.js";

/**
 * Phase 4 seed: the diagnostic questions and guidance (always kept current),
 * plus sample results: a public lead waiting for review with machine drafts,
 * and Crumb & Copper with an approved roadmap. Fictional people only. The
 * samples are skipped once any lead exists.
 */

type Q = pg.Client;

const one = async <T>(c: Q, text: string, params: unknown[] = []) =>
  (await c.query(text, params)).rows[0] as T;
const id = async (c: Q, text: string, params: unknown[] = []) =>
  (await one<{ id: string }>(c, text, params)).id;

export const TEST_DRAFT_MODEL = "test-drafter";

/** Answers by position, as the option values to pick. */
async function answerMap(c: Q, values: string[]): Promise<Record<string, string>> {
  const { rows } = await c.query<{ id: string; position: number }>(
    "SELECT id, position FROM diagnostic_questions WHERE active ORDER BY position",
  );
  return Object.fromEntries(rows.map((r, i) => [r.id, values[i]!]));
}

export async function seedPhase4(c: Q): Promise<void> {
  const avery = await id(
    c,
    "SELECT id FROM users WHERE email = 'avery.admin@proofandbatter.example'",
  );

  const existing = await one<{ n: string }>(c, "SELECT count(*) AS n FROM diagnostic_questions");
  if (Number(existing.n) === 0) {
    for (const q of DIAGNOSTIC_QUESTIONS) {
      await c.query(
        `INSERT INTO diagnostic_questions (position, area, barrier, prompt, prompt_nonprofit, help, options, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          q.position,
          q.area,
          q.barrier,
          q.prompt,
          q.promptNonprofit ?? null,
          q.help,
          JSON.stringify(q.options),
          avery,
        ],
      );
    }
  }
  for (const k of KNOWLEDGE_ITEMS) {
    await c.query(
      `INSERT INTO knowledge_items (slug, title, summary, body, area, lifecycle_stage, minutes, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title, summary = EXCLUDED.summary, body = EXCLUDED.body,
         area = EXCLUDED.area, lifecycle_stage = EXCLUDED.lifecycle_stage, minutes = EXCLUDED.minutes`,
      [k.slug, k.title, k.summary, k.body, k.area, k.stage, k.minutes, avery],
    );
  }

  const leads = await one<{ n: string }>(c, "SELECT count(*) AS n FROM leads");
  if (Number(leads.n) > 0) return;

  // A public lead from yesterday, with machine drafts waiting for the studio.
  const rosaAnswers = await answerMap(c, [
    "mostly",
    "hunch",
    "no",
    "unclear",
    "no",
    "5to10",
    "scattered",
    "barely",
    "sometimes",
    "guess",
    "some",
    "scramble",
  ]);
  const rosaScore = await one<{ s: Record<string, unknown> }>(
    c,
    "SELECT app.score_diagnostic('business', $1) AS s",
    [JSON.stringify(rosaAnswers)],
  );
  const rosa = await id(
    c,
    `INSERT INTO leads (name, email, business_name, org_type, consent_wording, consented_at, roadmap_due_on, created_at)
     VALUES ('Rosa Delgado', 'rosa@thirdwardtamales.example.com', 'Third Ward Tamales', 'business',
             'Yes, Proof & Batter may email me my results and my personal roadmap.',
             now() - interval '1 day', app.add_business_days((now() - interval '1 day')::date, 7),
             now() - interval '1 day')
     RETURNING id`,
  );
  const rosaDiag = await id(
    c,
    `INSERT INTO diagnostics (lead_id, source, org_type, answers, area_scores, barrier_scores, overall, created_at)
     VALUES ($1, 'public', 'business', $2, $3, $4, $5, now() - interval '1 day') RETURNING id`,
    [
      rosa,
      JSON.stringify(rosaScore.s.answers),
      JSON.stringify(rosaScore.s.areaScores),
      JSON.stringify(rosaScore.s.barrierScores),
      rosaScore.s.overall,
    ],
  );
  const rosaItems = [
    {
      title: "Put your customers in one list",
      why: "You keep track of customers across texts, email and paper, and admin takes 5 to 10 hours a week. One list is the first step to getting those hours back.",
      evidence: [
        {
          label: "Where customers are tracked",
          value: "Texts, email and paper",
          source: "Diagnostic",
        },
        { label: "Admin hours a week", value: "5 to 10", source: "Diagnostic" },
      ],
      area: "systems",
      barrier: "capability",
      stage: "start",
      mode: "assist",
      knowledge: "one-place-for-contacts",
      href: "contacts",
    },
    {
      title: "Make your website's next step obvious",
      why: "Visitors can't easily tell what you do and how to order. A clear description and one button at the top fixes the biggest leak.",
      evidence: [{ label: "Website clarity", value: "Not really", source: "Diagnostic" }],
      area: "brand",
      barrier: "capability",
      stage: "start",
      mode: "handle",
      knowledge: "website-five-second-test",
      href: null,
    },
    {
      title: "Ask every new customer how they found you",
      why: "You believe most customers come by word of mouth but haven't checked. One question on your order form will show what's working.",
      evidence: [
        {
          label: "Where new customers come from",
          value: "I'd guess word of mouth",
          source: "Diagnostic",
        },
      ],
      area: "marketing",
      barrier: "knowledge",
      stage: "start",
      mode: "guide",
      knowledge: "ask-where-they-heard",
      href: null,
    },
  ];
  let pos = 0;
  for (const it of rosaItems) {
    await c.query(
      `INSERT INTO roadmap_items (lead_id, diagnostic_id, title, why, evidence, area, barrier, lifecycle_stage,
                                  suggested_mode, knowledge_slug, assist_href, position, drafted_by, model)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'ai',$13)`,
      [
        rosa,
        rosaDiag,
        it.title,
        it.why,
        JSON.stringify(it.evidence),
        it.area,
        it.barrier,
        it.stage,
        it.mode,
        it.knowledge,
        it.href,
        ++pos,
        TEST_DRAFT_MODEL,
      ],
    );
  }

  // Crumb & Copper took the diagnostic in the app; the studio approved two items.
  const crumb = await id(c, "SELECT id FROM organizations WHERE slug = 'crumb-and-copper'");
  const bea = await id(
    c,
    "SELECT id FROM users WHERE email = 'bea.owner@crumbandcopper.example.com'",
  );
  const crumbAnswers = await answerMap(c, [
    "mostly",
    "rough",
    "written",
    "mostly",
    "most",
    "2to5",
    "system",
    "mostly",
    "monthly",
    "guess",
    "some",
    "scramble",
  ]);
  const crumbScore = await one<{ s: Record<string, unknown> }>(
    c,
    "SELECT app.score_diagnostic('business', $1) AS s",
    [JSON.stringify(crumbAnswers)],
  );
  const crumbDiag = await id(
    c,
    `INSERT INTO diagnostics (org_id, source, org_type, taken_by, answers, area_scores, barrier_scores, overall, created_at)
     VALUES ($1, 'in_app', 'business', $2, $3, $4, $5, $6, now() - interval '10 days') RETURNING id`,
    [
      crumb,
      bea,
      JSON.stringify(crumbScore.s.answers),
      JSON.stringify(crumbScore.s.areaScores),
      JSON.stringify(crumbScore.s.barrierScores),
      crumbScore.s.overall,
    ],
  );
  const crumbItems = [
    {
      title: "Ask every new customer how they found you",
      why: "You send a monthly email, but you're guessing where new customers come from. Knowing would tell you where to spend your marketing time.",
      evidence: [
        {
          label: "Where new customers come from",
          value: "I'd guess word of mouth",
          source: "Diagnostic",
        },
        {
          label: "Reaching out to past customers",
          value: "About once a month",
          source: "Diagnostic",
        },
      ],
      area: "marketing",
      barrier: "knowledge",
      mode: "handle",
      knowledge: "ask-where-they-heard",
      href: null,
      status: "approved",
    },
    {
      title: "Keep a business basics packet ready",
      why: "You'd scramble if a lender or big catering client asked for your basics. A ready packet makes those conversations easy.",
      evidence: [
        {
          label: "Ready for a lender or big client",
          value: "I'd scramble to pull it together",
          source: "Diagnostic",
        },
      ],
      area: "proof",
      barrier: "clarity",
      mode: "handle",
      knowledge: "business-basics-packet",
      href: null,
      status: "approved",
    },
    {
      title: "Ask for reviews at pickup",
      why: "You have some recent reviews. Asking at pickup, with a direct link, would keep them coming.",
      evidence: [{ label: "Recent reviews", value: "Some recent ones", source: "Diagnostic" }],
      area: "proof",
      barrier: "resources",
      mode: "guide",
      knowledge: "collect-reviews",
      href: null,
      status: "draft",
    },
  ];
  pos = 0;
  for (const it of crumbItems) {
    const approved = it.status === "approved";
    const item = await id(
      c,
      `INSERT INTO roadmap_items (org_id, diagnostic_id, title, why, evidence, area, barrier, lifecycle_stage,
                                  suggested_mode, knowledge_slug, assist_href, position, status, drafted_by, model,
                                  approved_by, approved_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'steady',$8,$9,$10,$11,$12,'ai',$13,$14,$15, now() - interval '9 days')
       RETURNING id`,
      [
        crumb,
        crumbDiag,
        it.title,
        it.why,
        JSON.stringify(it.evidence),
        it.area,
        it.barrier,
        it.mode,
        it.knowledge,
        it.href,
        ++pos,
        it.status,
        TEST_DRAFT_MODEL,
        approved ? avery : null,
        approved ? new Date(Date.now() - 8 * 86400_000) : null,
      ],
    );
    if (approved) await c.query("SELECT app.task_for_roadmap_item($1)", [item]);
  }
}
