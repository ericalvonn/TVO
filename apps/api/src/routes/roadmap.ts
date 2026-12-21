import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { BUSINESS_LABELS, NONPROFIT_LABELS, sql, withContext, type Tx } from "@pb/db";
import { AREAS, BARRIERS, MODES, STAGES } from "@pb/providers";
import {
  inOrgContext,
  inUserContext,
  requestMeta,
  requireStudioAdmin,
  requireVerified,
} from "../context.js";
import { ApiError } from "../lib/http.js";
import { widgetCors } from "../lib/widget-cors.js";
import { AREA_NAMES, assistPaths, dueText } from "../domain/roadmap.js";
import { sendInvitation } from "./orgs.js";
import * as S from "./schemas.js";
import { uuid, workspace, type Deps } from "./ws.js";

/** What a person agrees to when they ask for their roadmap. Stored with the lead. */
export const LEAD_CONSENT =
  "Yes, Proof & Batter may email me my results and my personal roadmap. I can ask them to stop at any time.";

const BARRIER_NAMES: Record<string, string> = {
  knowledge: "Knowing what to do",
  time: "Time",
  capability: "Skills and tools",
  resources: "Money and materials",
  clarity: "A clear direction",
};

const orgType = z.enum(["business", "nonprofit"]);
const answersSchema = z
  .record(z.string().uuid(), z.string().max(40))
  .refine((a) => Object.keys(a).length <= 100);
const pathSchema = z
  .string()
  .regex(/^[a-z0-9-]+(\/[a-z0-9-]+){0,3}$/, "Use a workspace page like booking or contacts.");

interface Scored {
  overall: number;
  areaScores: Record<string, number>;
  barrierScores: Record<string, number>;
}

/** Scores in the order the client reads them, with the area to start on. */
export function resultsOut(r: Scored) {
  const areas = AREAS.map((k) => ({ key: k, name: AREA_NAMES[k]!, score: r.areaScores[k] ?? 0 }));
  const barriers = BARRIERS.map((k) => ({
    key: k,
    name: BARRIER_NAMES[k]!,
    score: r.barrierScores[k] ?? 0,
  }));
  const sorted = [...areas].sort((a, b) => a.score - b.score);
  return {
    overall: r.overall,
    areas,
    barriers,
    focus: sorted[0]!,
    strongest: sorted[sorted.length - 1]!,
    holdingBack: [...barriers].sort((a, b) => a.score - b.score)[0]!,
  };
}

function resultsEmail(o: {
  to: string;
  name: string;
  results: ReturnType<typeof resultsOut>;
  dueOn: string;
}) {
  const lines = o.results.areas.map((a) => `  ${a.name}: ${a.score}%`).join("\n");
  return {
    to: o.to,
    subject: "Your business diagnostic results",
    text: `Hi ${o.name},

Thanks for taking the Proof & Batter diagnostic. Here's where you stand:

Overall: ${o.results.overall}%
${lines}

The best place to start: ${o.results.focus.name}.

We're putting together your personal roadmap now. A person on our team reviews every step, and you'll have it by ${dueText(o.dueOn)}.

Proof & Batter
Houston, Texas

You're getting this because you asked for your results and roadmap. Reply "stop" and we won't email you again.`,
    tags: { kind: "diagnostic_results" },
  };
}

interface ItemRow {
  id: string;
  org_id: string | null;
  lead_id: string | null;
  title: string;
  why: string;
  evidence: { label: string; value: string; source: string }[];
  area: string | null;
  barrier: string | null;
  lifecycle_stage: string | null;
  suggested_mode: string;
  knowledge_slug: string | null;
  assist_href: string | null;
  position: number;
  status: string;
  drafted_by: string;
  model: string | null;
  approved_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
}

export function itemOut(r: ItemRow, studio = false) {
  return {
    id: r.id,
    title: r.title,
    why: r.why,
    evidence: r.evidence,
    area: r.area,
    areaName: r.area ? AREA_NAMES[r.area] : null,
    barrier: r.barrier,
    lifecycleStage: r.lifecycle_stage,
    suggestedMode: r.suggested_mode,
    knowledgeSlug: r.knowledge_slug,
    assistHref: r.assist_href,
    position: r.position,
    status: r.status,
    approvedAt: r.approved_at,
    completedAt: r.completed_at,
    ...(studio ? { draftedBy: r.drafted_by, model: r.model, createdAt: r.created_at } : {}),
  };
}

function roadmapEmail(o: { to: string; name: string; items: ItemRow[] }) {
  const steps = o.items
    .map((it, i) => {
      const basis = it.evidence.map((e) => `${e.label}: ${e.value}`).join("; ");
      return `${i + 1}. ${it.title}\n   ${it.why}${basis ? `\n   Based on: ${basis}` : ""}`;
    })
    .join("\n\n");
  return {
    to: o.to,
    subject: "Your personal roadmap from Proof & Batter",
    text: `Hi ${o.name},

Here's your personal roadmap, reviewed by our team. Start at the top; each step says why it matters and what it's based on.

${steps}

Want help with any of it? Reply to this email and we'll set up a time to talk it through.

Proof & Batter
Houston, Texas

You're getting this because you asked for your roadmap. Reply "stop" and we won't email you again.`,
    tags: { kind: "roadmap" },
  };
}

const itemBody = z.object({
  title: z.string().trim().min(1, "Give the step a short title.").max(160),
  why: z.string().trim().min(1, "Say why it matters.").max(1200),
  evidence: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(200),
        value: z.string().trim().max(500),
        source: z.string().trim().min(1).max(200).default("Studio review"),
      }),
    )
    .max(12)
    .default([]),
  area: z.enum(AREAS).nullable().default(null),
  barrier: z.enum(BARRIERS).nullable().default(null),
  lifecycleStage: z.enum(STAGES).nullable().default(null),
  suggestedMode: z.enum(MODES).default("guide"),
  knowledgeSlug: z.string().trim().max(80).nullable().default(null),
  assistHref: pathSchema.nullable().default(null),
  position: z.number().int().min(0).max(1000).optional(),
});

const itemColumns = (b: z.infer<typeof itemBody>) => ({
  title: b.title,
  why: b.why,
  evidence: JSON.stringify(b.evidence),
  area: b.area,
  barrier: b.barrier,
  lifecycle_stage: b.lifecycleStage,
  suggested_mode: b.suggestedMode,
  knowledge_slug: b.knowledgeSlug || null,
  assist_href: b.assistHref || null,
  ...(b.position !== undefined ? { position: b.position } : {}),
});

async function draftState(tx: Tx, leadId: string | null, orgId: string | null) {
  return (
    await sql<{ r: { pending: boolean; lastError: string | null; lastDraftedAt: string | null } }>`
      SELECT app.roadmap_draft_state(${leadId}::uuid, ${orgId}::uuid) AS r`.execute(tx)
  ).rows[0]!.r;
}

async function latestDiagnostic(tx: Tx, where: { leadId?: string; orgId?: string }) {
  let q = tx.selectFrom("diagnostics").selectAll();
  q = where.leadId ? q.where("lead_id", "=", where.leadId) : q.where("org_id", "=", where.orgId!);
  const d = await q.orderBy("created_at", "desc").executeTakeFirst();
  if (!d) return null;
  return {
    id: d.id,
    source: d.source,
    takenAt: d.created_at,
    answers: d.answers.map((a) => ({
      prompt: a.prompt,
      answer: a.label,
      area: a.area,
      barrier: a.barrier,
      score: a.score,
      max: a.max,
    })),
    results: resultsOut({
      overall: d.overall,
      areaScores: d.area_scores,
      barrierScores: d.barrier_scores,
    }),
  };
}

const itemsQuery = (tx: Tx) =>
  tx.selectFrom("roadmap_items").selectAll().orderBy("position").orderBy("created_at");

/** Loads an item for the studio, with its organization (if any) in context. */
async function studioItem(tx: Tx, id: string): Promise<ItemRow> {
  const r = (await tx
    .selectFrom("roadmap_items")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst()) as ItemRow | undefined;
  if (!r) throw new ApiError(404, "not_found");
  if (r.org_id) await sql`SELECT set_config('app.org_id', ${r.org_id}, true)`.execute(tx);
  return r;
}

export function roadmapRoutes(app: FastifyInstance, s: Deps) {
  const studioSlug = s.config.STUDIO_SLUG;
  const cors = (req: FastifyRequest, reply: FastifyReply) => widgetCors(s, req, reply, studioSlug);
  const ipKey = (req: FastifyRequest, what: string) =>
    `${what}:${createHash("sha256")
      .update(`${s.config.AUTH_SECRET}|${requestMeta(req).ip}`)
      .digest("hex")}`;
  const limit = async (tx: Tx, key: string, max: number) => {
    const ok = (
      await sql<{ ok: boolean }>`SELECT app.hit_rate_limit(${key}, ${max}, 3600) AS ok`.execute(tx)
    ).rows[0]!.ok;
    if (!ok) throw new ApiError(429, "too_many_requests");
  };
  const questions = async (tx: Tx, type: string) =>
    (await sql<{ q: unknown[] }>`SELECT app.diagnostic_questions_for(${type}) AS q`.execute(tx))
      .rows[0]!.q;
  const score = async (tx: Tx, type: string, answers: Record<string, string>) =>
    (
      await sql<{
        r: Scored;
      }>`SELECT app.score_diagnostic(${type}, ${JSON.stringify(answers)}::jsonb) AS r`.execute(tx)
    ).rows[0]!.r;

  // ---- Public: the diagnostic widget on the studio's website.
  for (const path of ["/api/public/diagnostic", "/api/public/diagnostic/score"])
    app.options(path, async (req, reply) => {
      await cors(req, reply);
      return reply.status(204).send();
    });

  app.get<{ Querystring: { type?: string } }>("/api/public/diagnostic", async (req, reply) => {
    await cors(req, reply);
    const type = orgType.catch("business").parse(req.query.type);
    const qs = await withContext(s.db, { userId: null }, (tx) => questions(tx, type));
    reply.header("cache-control", "public, max-age=300");
    return { type, questions: qs, consent: LEAD_CONSENT, promiseBusinessDays: 7 };
  });

  /** Instant results. Nothing is stored. */
  app.post("/api/public/diagnostic/score", async (req, reply) => {
    await cors(req, reply);
    const body = z.object({ type: orgType, answers: answersSchema }).parse(req.body);
    return withContext(s.db, { userId: null, ...requestMeta(req) }, async (tx) => {
      await limit(tx, ipKey(req, "diagnostic-score"), 60);
      return resultsOut(await score(tx, body.type, body.answers));
    });
  });

  /** Asks for the personal roadmap: stores the lead with their consent. */
  app.post("/api/public/diagnostic", async (req, reply) => {
    await cors(req, reply);
    const body = z
      .object({
        type: orgType,
        answers: answersSchema,
        name: z.string().trim().min(1, "Tell us your name.").max(200),
        email: S.email,
        businessName: z.string().trim().max(200).default(""),
        consent: z.literal(true, { message: "Check the box so we can email you your roadmap." }),
        website: z.string().max(200).optional(),
      })
      .parse(req.body);
    const result = await withContext(s.db, { userId: null, ...requestMeta(req) }, async (tx) => {
      await limit(tx, ipKey(req, "diagnostic"), 10);
      if (body.website)
        return { bot: true as const, scored: await score(tx, body.type, body.answers) };
      const r = (
        await sql<{ r: Scored & { roadmapDueOn: string; name: string; email: string } }>`
          SELECT app.submit_public_diagnostic(${body.type}, ${JSON.stringify(body.answers)}::jsonb, ${body.name},
            ${body.email}, ${body.businessName}, ${LEAD_CONSENT}) AS r`.execute(tx)
      ).rows[0]!.r;
      return { bot: false as const, scored: r };
    });
    const results = resultsOut(result.scored);
    // A bot gets the same answer and nothing is kept or sent.
    const dueOn = result.bot
      ? new Date(Date.now() + 9 * 86400_000).toISOString().slice(0, 10)
      : (result.scored as { roadmapDueOn: string }).roadmapDueOn;
    if (!result.bot) {
      await s.email.send({
        ...resultsEmail({ to: body.email, name: body.name, results, dueOn }),
        from: s.config.EMAIL_FROM,
      });
      s.kickJobs?.();
    }
    return reply.status(201).send({ results, roadmapDueOn: dueOn, roadmapDueText: dueText(dueOn) });
  });

  // ---- The workspace: owners and managers.
  const manager = <T>(req: FastifyRequest, slug: string, fn: Parameters<typeof workspace<T>>[3]) =>
    workspace(s, req, slug, fn, { manage: true });

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/diagnostic", async (req) =>
    manager(req, req.params.slug, async ({ tx, org }) => ({
      questions: await questions(tx, org.type),
      latest: await latestDiagnostic(tx, { orgId: org.id }),
      history: (
        await tx
          .selectFrom("diagnostics")
          .select(["id", "created_at", "overall", "source"])
          .where("org_id", "=", org.id)
          .orderBy("created_at", "desc")
          .limit(10)
          .execute()
      ).map((d) => ({ id: d.id, takenAt: d.created_at, overall: d.overall, source: d.source })),
    })),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/diagnostic", async (req, reply) => {
    const { answers } = z.object({ answers: answersSchema }).parse(req.body);
    const r = await manager(
      req,
      req.params.slug,
      async ({ tx, org }) =>
        (
          await sql<{
            r: Scored & { id: string };
          }>`SELECT app.submit_org_diagnostic(${org.id}::uuid, ${JSON.stringify(answers)}::jsonb) AS r`.execute(
            tx,
          )
        ).rows[0]!.r,
    );
    s.kickJobs?.();
    return reply.status(201).send({ id: r.id, results: resultsOut(r) });
  });

  async function knowledgeFor(tx: Tx, slugs: (string | null)[]) {
    const want = [...new Set(slugs.filter((x): x is string => !!x))];
    if (!want.length) return {};
    const rows = await tx
      .selectFrom("knowledge_items")
      .select(["slug", "title", "summary", "body", "minutes"])
      .where("slug", "in", want)
      .where("active", "=", true)
      .execute();
    return Object.fromEntries(rows.map((k) => [k.slug, k]));
  }

  function taskOut(t: {
    id: string;
    roadmap_item_id: string | null;
    title: string;
    detail: string;
    kind: string;
    mode: string | null;
    suggested_mode: string;
    performer: string;
    status: string;
    knowledge_slug: string | null;
    assist_href: string | null;
    service_request_id: string | null;
    due_on: string | null;
    completed_at: Date | null;
    created_at: Date;
    sr_status?: string | null;
  }) {
    return {
      id: t.id,
      roadmapItemId: t.roadmap_item_id,
      title: t.title,
      detail: t.detail,
      kind: t.kind,
      mode: t.mode,
      suggestedMode: t.suggested_mode,
      performer: t.performer,
      status: t.status,
      knowledgeSlug: t.knowledge_slug,
      assistHref: t.assist_href,
      serviceRequest: t.service_request_id
        ? { id: t.service_request_id, status: t.sr_status ?? null }
        : null,
      dueOn: t.due_on,
      completedAt: t.completed_at,
      createdAt: t.created_at,
    };
  }

  const tasksQuery = (tx: Tx, orgId: string) =>
    tx
      .selectFrom("tasks as t")
      .leftJoin("service_requests as sr", "sr.id", "t.service_request_id")
      .selectAll("t")
      .select("sr.status as sr_status")
      .where("t.org_id", "=", orgId);

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/roadmap", async (req) =>
    manager(req, req.params.slug, async ({ tx, org }) => {
      const items = (await itemsQuery(tx)
        .where("org_id", "=", org.id)
        .where("status", "<>", "draft")
        .execute()) as ItemRow[];
      const tasks = await tasksQuery(tx, org.id).orderBy("t.created_at").execute();
      const diag = await latestDiagnostic(tx, { orgId: org.id });
      return {
        items: items.map((i) => itemOut(i)),
        tasks: tasks.map(taskOut),
        knowledge: await knowledgeFor(tx, [
          ...items.map((i) => i.knowledge_slug),
          ...tasks.map((t) => t.knowledge_slug),
        ]),
        diagnostic: diag ? { takenAt: diag.takenAt, results: diag.results } : null,
      };
    }),
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/roadmap/:id/status",
    async (req) => {
      const itemId = uuid(req.params.id);
      const { status } = z
        .object({ status: z.enum(["approved", "in_progress", "done", "dismissed"]) })
        .parse(req.body);
      return manager(req, req.params.slug, async ({ tx }) => {
        await sql`SELECT app.set_roadmap_status(${itemId}::uuid, ${status})`.execute(tx);
        return { status };
      });
    },
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/tasks", async (req, reply) => {
    const body = z
      .object({
        title: z.string().trim().min(1, "Give the step a short title.").max(160),
        detail: z.string().trim().max(2000).default(""),
        dueOn: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable()
          .default(null),
      })
      .parse(req.body);
    const row = await manager(req, req.params.slug, async ({ tx, org, id }) =>
      tx
        .insertInto("tasks")
        .values({
          org_id: org.id,
          title: body.title,
          detail: body.detail,
          kind: "next_step",
          due_on: body.dueOn,
          created_by: id.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    return reply.status(201).send(row);
  });

  /** Guide me / Assist me / Handle it for me. */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/tasks/:id/start",
    async (req) => {
      const taskId = uuid(req.params.id);
      const { mode } = z.object({ mode: z.enum(MODES) }).parse(req.body);
      return manager(req, req.params.slug, async ({ tx, org }) => {
        const r = (
          await sql<{
            r: {
              mode: string;
              knowledgeSlug?: string | null;
              assistHref?: string | null;
              serviceRequestId?: string;
            };
          }>`
          SELECT app.start_task(${taskId}::uuid, ${mode}) AS r`.execute(tx)
        ).rows[0]!.r;
        const guide = r.knowledgeSlug
          ? ((await knowledgeFor(tx, [r.knowledgeSlug]))[r.knowledgeSlug] ?? null)
          : null;
        return {
          mode: r.mode,
          guide,
          href: r.assistHref ? `/w/${org.slug}/${r.assistHref}` : null,
          serviceRequestId: r.serviceRequestId ?? null,
        };
      });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/tasks/:id/close",
    async (req) => {
      const taskId = uuid(req.params.id);
      const { status } = z
        .object({ status: z.enum(["open", "done", "dismissed"]) })
        .parse(req.body);
      return manager(req, req.params.slug, async ({ tx }) => {
        await sql`SELECT app.close_task(${taskId}::uuid, ${status})`.execute(tx);
        return { status };
      });
    },
  );

  /** A guidance piece, for anyone signed in. */
  app.get<{ Params: { slug: string } }>("/api/knowledge/:slug", async (req) => {
    const id = await requireVerified(s, req);
    const k = await inUserContext(s, req, id, (tx) =>
      tx
        .selectFrom("knowledge_items")
        .select(["slug", "title", "summary", "body", "minutes", "area", "lifecycle_stage"])
        .where("slug", "=", req.params.slug)
        .where("active", "=", true)
        .executeTakeFirst(),
    );
    if (!k) throw new ApiError(404, "not_found");
    return k;
  });

  // ---- The studio: leads, review and approval.
  app.get<{ Querystring: { status?: string } }>("/api/studio/leads", async (req) => {
    const id = await requireStudioAdmin(s, req);
    const status = z
      .enum(["open", "converted", "closed", "all"])
      .catch("open")
      .parse(req.query.status);
    return inUserContext(s, req, id, async (tx) => {
      let q = tx
        .selectFrom("leads as l")
        .select([
          "l.id",
          "l.name",
          "l.email",
          "l.business_name",
          "l.org_type",
          "l.status",
          "l.roadmap_due_on",
          "l.roadmap_sent_at",
          "l.created_at",
          sql<number>`(SELECT count(*)::int FROM roadmap_items r WHERE r.lead_id = l.id AND r.status = 'draft')`.as(
            "drafts",
          ),
          sql<number>`(SELECT count(*)::int FROM roadmap_items r WHERE r.lead_id = l.id AND r.status <> 'draft')`.as(
            "approved",
          ),
          sql<
            number | null
          >`(SELECT d.overall FROM diagnostics d WHERE d.lead_id = l.id ORDER BY d.created_at DESC LIMIT 1)`.as(
            "overall",
          ),
        ]);
      if (status === "open") q = q.where("l.status", "in", ["new", "contacted"]);
      else if (status !== "all") q = q.where("l.status", "=", status);
      const today = new Date().toISOString().slice(0, 10);
      const rows = await q.orderBy("l.roadmap_due_on").orderBy("l.created_at").limit(200).execute();
      return {
        leads: rows.map((l) => ({
          id: l.id,
          name: l.name,
          email: l.email,
          businessName: l.business_name,
          type: l.org_type,
          status: l.status,
          roadmapDueOn: l.roadmap_due_on,
          roadmapSentAt: l.roadmap_sent_at,
          overdue:
            !l.roadmap_sent_at &&
            ["new", "contacted"].includes(l.status) &&
            String(l.roadmap_due_on) < today,
          drafts: l.drafts,
          approved: l.approved,
          overall: l.overall,
          createdAt: l.created_at,
        })),
      };
    });
  });

  app.get<{ Params: { id: string } }>("/api/studio/leads/:id", async (req) => {
    const leadId = uuid(req.params.id);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const l = await tx
        .selectFrom("leads")
        .selectAll()
        .where("id", "=", leadId)
        .executeTakeFirst();
      if (!l) throw new ApiError(404, "not_found");
      const items = (await itemsQuery(tx).where("lead_id", "=", leadId).execute()) as ItemRow[];
      const org = l.converted_org_id
        ? await tx
            .selectFrom("organizations")
            .select(["slug", "name"])
            .where("id", "=", l.converted_org_id)
            .executeTakeFirst()
        : null;
      await sql`SELECT app.write_audit(NULL, 'lead.viewed', 'leads', ${leadId}, NULL, '{}')`.execute(
        tx,
      );
      return {
        lead: {
          id: l.id,
          name: l.name,
          email: l.email,
          businessName: l.business_name,
          type: l.org_type,
          status: l.status,
          consentWording: l.consent_wording,
          consentedAt: l.consented_at,
          roadmapDueOn: l.roadmap_due_on,
          roadmapSentAt: l.roadmap_sent_at,
          studioNote: l.studio_note,
          closedReason: l.closed_reason,
          convertedOrg: org ?? null,
          createdAt: l.created_at,
        },
        diagnostic: await latestDiagnostic(tx, { leadId }),
        items: items.map((i) => itemOut(i, true)),
        drafting: {
          available: !!s.roadmap,
          by: s.roadmap?.name ?? null,
          ...(await draftState(tx, leadId, null)),
        },
      };
    });
  });

  app.patch<{ Params: { id: string } }>("/api/studio/leads/:id", async (req) => {
    const leadId = uuid(req.params.id);
    const body = z
      .object({
        studioNote: z.string().max(4000).optional(),
        status: z.enum(["new", "contacted", "closed"]).optional(),
        closedReason: z.string().trim().min(1, "Say why you're closing it.").max(1000).optional(),
      })
      .refine((b) => b.status !== "closed" || b.closedReason, {
        message: "Say why you're closing it.",
        path: ["closedReason"],
      })
      .parse(req.body);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const r = await tx
        .updateTable("leads")
        .set({
          ...(body.studioNote !== undefined ? { studio_note: body.studioNote } : {}),
          ...(body.status ? { status: body.status } : {}),
          ...(body.status === "closed"
            ? { closed_reason: body.closedReason ?? null }
            : body.status
              ? { closed_reason: null }
              : {}),
        })
        .where("id", "=", leadId)
        .returning("id")
        .executeTakeFirst();
      if (!r) throw new ApiError(404, "not_found");
      if (body.status)
        await sql`SELECT app.write_audit(NULL, 'lead.status_changed', 'leads', ${leadId}, NULL, ${JSON.stringify({ status: body.status })}::jsonb)`.execute(
          tx,
        );
      return { saved: true };
    });
  });

  app.post<{ Params: { id: string } }>("/api/studio/leads/:id/draft", async (req, reply) => {
    const leadId = uuid(req.params.id);
    const id = await requireStudioAdmin(s, req);
    if (!s.roadmap) throw new ApiError(409, "drafting_off");
    await inUserContext(s, req, id, (tx) =>
      sql`SELECT app.request_roadmap_draft(${leadId}::uuid, NULL)`.execute(tx),
    );
    s.kickJobs?.();
    return reply.status(202).send({ queued: true });
  });

  /** Emails the approved roadmap to the lead. */
  app.post<{ Params: { id: string } }>("/api/studio/leads/:id/send", async (req) => {
    const leadId = uuid(req.params.id);
    const id = await requireStudioAdmin(s, req);
    const { lead, items } = await inUserContext(s, req, id, async (tx) => {
      const lead = await tx
        .selectFrom("leads")
        .select(["name", "email", "status"])
        .where("id", "=", leadId)
        .executeTakeFirst();
      if (!lead || lead.status === "converted") throw new ApiError(404, "not_found");
      if (lead.status === "closed") throw new ApiError(409, "lead_closed");
      const items = (await itemsQuery(tx)
        .where("lead_id", "=", leadId)
        .where("status", "in", ["approved", "in_progress", "done"])
        .execute()) as ItemRow[];
      if (!items.length) throw new ApiError(409, "nothing_approved");
      await sql`SELECT app.mark_roadmap_sent(${leadId}::uuid)`.execute(tx);
      return { lead, items };
    });
    await s.email.send({
      ...roadmapEmail({ to: lead.email, name: lead.name, items }),
      from: s.config.EMAIL_FROM,
    });
    return { sent: true, steps: items.length };
  });

  /** The lead becomes an organization: the studio picks the plan; the lead is invited as owner. */
  app.post<{ Params: { id: string } }>("/api/studio/leads/:id/convert", async (req, reply) => {
    const leadId = uuid(req.params.id);
    const body = z
      .object({
        name: z.string().trim().min(1).max(200),
        slug: S.slug,
        planCode: z.string().min(1).nullable().default(null),
      })
      .parse(req.body);
    const id = await requireStudioAdmin(s, req);
    const result = await inUserContext(s, req, id, async (tx) => {
      const lead = await tx
        .selectFrom("leads")
        .selectAll()
        .where("id", "=", leadId)
        .executeTakeFirst();
      if (!lead) throw new ApiError(404, "not_found");
      if (lead.status === "converted") throw new ApiError(409, "already_converted");
      const org = await tx
        .insertInto("organizations")
        .values({
          name: body.name,
          slug: body.slug,
          type: lead.org_type,
          plan_code: body.planCode,
          labels: JSON.stringify(
            lead.org_type === "nonprofit" ? NONPROFIT_LABELS : BUSINESS_LABELS,
          ),
          branding: "{}",
          module_overrides: "{}",
          limit_overrides: "{}",
          settings: "{}",
        })
        .returning(["id", "slug", "name"])
        .executeTakeFirstOrThrow();
      await sql`SELECT set_config('app.org_id', ${org.id}, true)`.execute(tx);
      await sql`SELECT app.write_audit(${org.id}::uuid, 'organization.created', 'organizations', ${org.id}, NULL,
        ${JSON.stringify({ name: body.name, type: lead.org_type, plan: body.planCode, from_lead: leadId })}::jsonb)`.execute(
        tx,
      );
      await sql`SELECT app.invite_member(${org.id}::uuid, ${lead.email}, ${lead.name}, 'owner')`.execute(
        tx,
      );
      await sql`SELECT app.convert_lead(${leadId}::uuid, ${org.id}::uuid)`.execute(tx);
      return { org, lead };
    });
    await sendInvitation(s, {
      to: result.lead.email,
      orgName: result.org.name,
      orgSlug: result.org.slug,
      inviterName: id.name,
      role: "owner",
    });
    return reply.status(201).send({ slug: result.org.slug, name: result.org.name });
  });

  // Roadmap items, for a lead or an organization.
  app.post("/api/studio/roadmap", async (req, reply) => {
    const body = itemBody
      .and(z.object({ leadId: z.string().uuid().optional(), orgSlug: S.slug.optional() }))
      .parse(req.body);
    if (!body.leadId === !body.orgSlug) throw new ApiError(422, "invalid_input");
    const id = await requireStudioAdmin(s, req);
    const row = await inUserContext(s, req, id, async (tx) => {
      let orgId: string | null = null;
      if (body.orgSlug) {
        const o = await tx
          .selectFrom("organizations")
          .select("id")
          .where("slug", "=", body.orgSlug)
          .executeTakeFirst();
        if (!o) throw new ApiError(404, "not_found");
        orgId = o.id;
        await sql`SELECT set_config('app.org_id', ${orgId}, true)`.execute(tx);
      }
      // New items go to the end unless placed.
      const last = await tx
        .selectFrom("roadmap_items")
        .select(sql<number>`coalesce(max(position), 0)`.as("p"))
        .where(orgId ? "org_id" : "lead_id", "=", (orgId ?? body.leadId)!)
        .executeTakeFirst();
      const r = await tx
        .insertInto("roadmap_items")
        .values({
          position: Math.min((last?.p ?? 0) + 1, 1000),
          ...itemColumns(body),
          org_id: orgId,
          lead_id: body.leadId ?? null,
          drafted_by: "studio",
          created_by: id.userId,
        })
        .returning("id")
        .executeTakeFirst();
      if (!r) throw new ApiError(403, "not_allowed");
      return r;
    });
    return reply.status(201).send(row);
  });

  app.put<{ Params: { id: string } }>("/api/studio/roadmap/:id", async (req) => {
    const itemId = uuid(req.params.id);
    const body = itemBody.parse(req.body);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const before = await studioItem(tx, itemId);
      await tx
        .updateTable("roadmap_items")
        .set(itemColumns(body))
        .where("id", "=", itemId)
        .execute();
      // Changing what a client already sees is recorded.
      if (before.status !== "draft")
        await sql`SELECT app.write_audit(${before.org_id}::uuid, 'roadmap.edited', 'roadmap_items', ${itemId}, NULL,
          ${JSON.stringify({ from: before.title, to: body.title })}::jsonb)`.execute(tx);
      return { saved: true };
    });
  });

  app.delete<{ Params: { id: string } }>("/api/studio/roadmap/:id", async (req) => {
    const itemId = uuid(req.params.id);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const before = await studioItem(tx, itemId);
      if (before.status !== "draft") throw new ApiError(409, "already_approved");
      await tx.deleteFrom("roadmap_items").where("id", "=", itemId).execute();
      return { deleted: true };
    });
  });

  app.post("/api/studio/roadmap/approve", async (req) => {
    const { ids } = z.object({ ids: z.array(z.string().uuid()).min(1).max(50) }).parse(req.body);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const rows = await tx
        .selectFrom("roadmap_items")
        .select(["id", "org_id"])
        .where("id", "in", ids)
        .execute();
      let approved = 0;
      // Approve per organization, each with its own context.
      const groups = new Map<string | null, string[]>();
      for (const r of rows) groups.set(r.org_id, [...(groups.get(r.org_id) ?? []), r.id]);
      for (const [orgId, group] of groups) {
        await sql`SELECT set_config('app.org_id', ${orgId ?? ""}, true)`.execute(tx);
        approved += (
          await sql<{ n: number }>`SELECT app.approve_roadmap_items(${group}::uuid[]) AS n`.execute(
            tx,
          )
        ).rows[0]!.n;
      }
      return { approved };
    });
  });

  // An organization's roadmap, from the studio's side.
  app.get<{ Params: { slug: string } }>("/api/studio/orgs/:slug/roadmap", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      const items = (await itemsQuery(tx).where("org_id", "=", org.id).execute()) as ItemRow[];
      return {
        org: { slug: org.slug, name: org.name, type: org.type },
        diagnostic: await latestDiagnostic(tx, { orgId: org.id }),
        items: items.map((i) => itemOut(i, true)),
        drafting: {
          available: !!s.roadmap,
          by: s.roadmap?.name ?? null,
          ...(await draftState(tx, null, org.id)),
        },
      };
    });
  });

  app.post<{ Params: { slug: string } }>(
    "/api/studio/orgs/:slug/roadmap/draft",
    async (req, reply) => {
      const id = await requireStudioAdmin(s, req);
      if (!s.roadmap) throw new ApiError(409, "drafting_off");
      await inOrgContext(s, req, id, req.params.slug, (tx, org) =>
        sql`SELECT app.request_roadmap_draft(NULL, ${org.id}::uuid)`.execute(tx),
      );
      s.kickJobs?.();
      return reply.status(202).send({ queued: true });
    },
  );

  /** Every organization's drafts waiting for review, and leads near their promise date. */
  app.get("/api/studio/roadmap/review", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const orgs = await tx
        .selectFrom("roadmap_items as r")
        .innerJoin("organizations as o", "o.id", "r.org_id")
        .select(["o.slug", "o.name", sql<number>`count(*)::int`.as("drafts")])
        .where("r.status", "=", "draft")
        .groupBy(["o.slug", "o.name"])
        .orderBy("o.name")
        .execute();
      return { orgs };
    });
  });

  /** Guidance pieces and workspace pages a step can link to. */
  app.get("/api/studio/knowledge", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => ({
      knowledge: await tx
        .selectFrom("knowledge_items")
        .select(["slug", "title", "summary", "area", "minutes", "active"])
        .orderBy("title")
        .execute(),
      pages: assistPaths(null),
    }));
  });

  // The diagnostic's questions, edited by the studio.
  app.get("/api/studio/diagnostic/questions", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => ({
      questions: (
        await tx.selectFrom("diagnostic_questions").selectAll().orderBy("position").execute()
      ).map((q) => ({
        id: q.id,
        position: q.position,
        area: q.area,
        barrier: q.barrier,
        prompt: q.prompt,
        promptNonprofit: q.prompt_nonprofit,
        help: q.help,
        options: q.options,
        active: q.active,
        version: q.version,
      })),
    }));
  });

  app.put<{ Params: { id: string } }>("/api/studio/diagnostic/questions/:id", async (req) => {
    const qId = uuid(req.params.id);
    const body = z
      .object({
        prompt: z.string().trim().min(1).max(300),
        promptNonprofit: z.string().trim().max(300).nullable().default(null),
        help: z.string().trim().max(500).default(""),
        options: z
          .array(
            z.object({
              value: z.string().regex(/^[a-z0-9_]{1,40}$/),
              label: z.string().trim().min(1).max(200),
              labelNonprofit: z.string().trim().min(1).max(200).optional(),
              score: z.number().int().min(0).max(3),
            }),
          )
          .min(2)
          .max(6),
      })
      .parse(req.body);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const r = await tx
        .updateTable("diagnostic_questions")
        .set({
          prompt: body.prompt,
          prompt_nonprofit: body.promptNonprofit || null,
          help: body.help,
          options: JSON.stringify(body.options),
          updated_by: id.userId,
        })
        .where("id", "=", qId)
        .returning("version")
        .executeTakeFirst();
      if (!r) throw new ApiError(404, "not_found");
      await sql`SELECT app.write_audit(NULL, 'diagnostic.question_edited', 'diagnostic_questions', ${qId}, NULL,
        ${JSON.stringify({ version: r.version })}::jsonb)`.execute(tx);
      return { version: r.version };
    });
  });
}
