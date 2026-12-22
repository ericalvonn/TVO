import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, type Statement, type Tx } from "@pb/db";
import { ApiError } from "../lib/http.js";
import { answersPdf, longDate, portfolioPdf, type PdfEvidence } from "../domain/pdf.js";
import { requireModule } from "./booking.js";
import { audit, uuid, workspace, type Deps, type Workspace } from "./ws.js";

/**
 * The Proof Room: the evidence vault, applications (a funder's or buyer's
 * checklist and questions, answered from the vault with every statement
 * cited), portfolios with PDF export, and the business credit tracker.
 * Owners and managers (and the studio, with support access) edit; staff view.
 */

export const KIND_NAMES: Record<string, string> = {
  outcome: "Outcome",
  metric: "Figure",
  document: "Document",
  certification: "Certification",
  license: "License or permit",
  insurance: "Insurance",
  testimonial: "Testimonial",
  case_study: "Case study",
  photo: "Photo",
};
export const METRIC_NAMES: Record<string, string> = {
  cases_resolved: "Cases resolved",
  people_served: "People served",
  event_attendance: "Event attendance",
  appointments_kept: "Appointments kept",
};
const PURPOSE_NAMES: Record<string, string> = {
  funding: "Funding portfolio",
  capability: "Capability statement",
  bid: "Bid package",
  other: "Portfolio",
};

const KINDS = Object.keys(KIND_NAMES) as [string, ...string[]];
const METRICS = Object.keys(METRIC_NAMES) as [string, ...string[]];
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-03-31.")
  .nullable();
/** Card or account numbers: 13 or more digits in a row (spaces and dashes allowed). */
const ACCOUNT = /\d([ -]?\d){12,}/;
const safe = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !ACCOUNT.test(v), "Leave out card and account numbers. They don't belong here.");

/** A 422 that names the field to fix, like the form validation errors. */
/**
 * The same fields as a create body, all optional and without their defaults:
 * zod's .partial() still fills in defaults, which on an edit would clear
 * every field that wasn't sent.
 */
function patchOf<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(schema.shape) as [string, z.ZodType][])
    shape[k] = (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : v).optional();
  return z.object(shape) as unknown as z.ZodObject<{
    [K in keyof T]: z.ZodOptional<StripDefault<T[K]>>;
  }>;
}
type StripDefault<S> = S extends z.ZodDefault<infer I> ? I : S;

function fieldError(field: string, message: string): never {
  throw new z.ZodError([{ code: "custom", path: [field], message, input: undefined }]);
}

export function todayIn(tz = "America/Chicago"): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: tz });
}
const plusDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Paste a checklist or questions, one per line; bullets and numbering are stripped. */
export function splitLines(text: string, max = 50): string[] {
  return text
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^\s*(?:[-*•·▪◦]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s+/i, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((l) => l.length > 0)
    .slice(0, max);
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

interface EvidenceRow {
  id: string;
  org_id: string;
  kind: string;
  title: string;
  description: string;
  value: string | null;
  unit: string;
  occurred_on: string | null;
  period_start: string | null;
  period_end: string | null;
  source: string;
  program: string;
  verified: boolean;
  verified_at: Date | null;
  expires_on: string | null;
  file_id: string | null;
  auto_metric: string | null;
  auto_value: string | null;
  auto_source: string;
  value_edited: boolean;
  refreshed_at: Date | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
  filename?: string | null;
}

export function figureText(value: string | null, unit: string): string | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  const shown = Number.isFinite(n)
    ? n.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : String(value);
  if (unit === "percent" || unit === "%") return `${shown}%`;
  return unit ? `${shown} ${unit}` : shown;
}

function shortDate(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function whenText(e: {
  period_start: string | null;
  period_end: string | null;
  occurred_on: string | null;
}): string | null {
  if (e.period_start && e.period_end) {
    if (e.period_start.endsWith("-01-01") && e.period_end.endsWith("-12-31")) {
      const a = e.period_start.slice(0, 4);
      const b = e.period_end.slice(0, 4);
      return a === b ? a : `${a} to ${b}`;
    }
    return `${shortDate(e.period_start)} to ${shortDate(e.period_end)}`;
  }
  if (e.period_start) return `Since ${shortDate(e.period_start)}`;
  return e.occurred_on ? shortDate(e.occurred_on) : null;
}

function expiryOf(expiresOn: string | null, today: string): "expired" | "soon" | null {
  if (!expiresOn) return null;
  if (expiresOn < today) return "expired";
  if (expiresOn <= plusDays(today, 30)) return "soon";
  return null;
}

/** The source a reader sees: how it was counted, unless someone typed over the count. */
const shownSource = (e: EvidenceRow) =>
  e.auto_metric && !e.value_edited ? e.auto_source : e.source;

export function evidenceOut(
  e: EvidenceRow,
  links: { id: string; targetType: string; targetId: string; name: string }[] = [],
  today = todayIn(),
) {
  return {
    id: e.id,
    kind: e.kind,
    kindName: KIND_NAMES[e.kind] ?? e.kind,
    title: e.title,
    description: e.description,
    value: e.value === null ? null : Number(e.value),
    unit: e.unit,
    figure: figureText(e.value, e.unit),
    occurredOn: e.occurred_on,
    periodStart: e.period_start,
    periodEnd: e.period_end,
    when: whenText(e),
    source: shownSource(e),
    enteredSource: e.source,
    autoMetric: e.auto_metric,
    autoMetricName: e.auto_metric ? METRIC_NAMES[e.auto_metric] : null,
    autoValue: e.auto_value === null ? null : Number(e.auto_value),
    howCounted: e.auto_source || null,
    valueEdited: e.value_edited,
    refreshedAt: e.refreshed_at,
    program: e.program,
    verified: e.verified,
    verifiedAt: e.verified_at,
    expiresOn: e.expires_on,
    expiry: expiryOf(e.expires_on, today),
    file: e.file_id ? { id: e.file_id, filename: e.filename ?? "File" } : null,
    links,
    archived: !!e.archived_at,
    updatedAt: e.updated_at,
  };
}
export type EvidenceOut = ReturnType<typeof evidenceOut>;

function pdfEvidence(e: EvidenceOut, note?: string): PdfEvidence {
  return {
    kind: e.kind,
    kindName: e.kindName,
    title: e.title,
    description: e.description,
    figure: e.figure,
    when: e.when,
    source: e.source,
    verified: e.verified,
    expiresOn: e.expiresOn,
    program: e.program,
    ...(note ? { note } : {}),
  };
}

async function loadEvidence(
  tx: Tx,
  orgId: string,
  opts: { ids?: string[]; archived?: boolean } = {},
): Promise<EvidenceOut[]> {
  if (opts.ids && !opts.ids.length) return [];
  let q = tx
    .selectFrom("evidence_items as e")
    .leftJoin("files as f", "f.id", "e.file_id")
    .selectAll("e")
    .select("f.filename as filename")
    .where("e.org_id", "=", orgId);
  if (opts.ids) q = q.where("e.id", "in", opts.ids);
  else if (!opts.archived) q = q.where("e.archived_at", "is", null);
  const rows = (await q.orderBy("e.created_at").execute()) as EvidenceRow[];
  const links = rows.length
    ? await sql<{
        id: string;
        evidence_id: string;
        target_type: string;
        target_id: string;
        name: string | null;
      }>`
        SELECT l.id, l.evidence_id, l.target_type, l.target_id,
               coalesce(p.name, ev.title, sv.name, fm.title) AS name
        FROM evidence_links l
        LEFT JOIN pipelines p ON l.target_type = 'pipeline' AND p.id = l.target_id
        LEFT JOIN events ev ON l.target_type = 'event' AND ev.id = l.target_id
        LEFT JOIN services sv ON l.target_type = 'service' AND sv.id = l.target_id
        LEFT JOIN forms fm ON l.target_type = 'form' AND fm.id = l.target_id
        WHERE l.evidence_id = ANY(${rows.map((r) => r.id)}::uuid[])
        ORDER BY l.created_at`.execute(tx)
    : { rows: [] };
  const today = todayIn();
  return rows.map((r) =>
    evidenceOut(
      r,
      links.rows
        .filter((l) => l.evidence_id === r.id)
        .map((l) => ({
          id: l.id,
          targetType: l.target_type,
          targetId: l.target_id,
          name: l.name ?? "Removed",
        })),
      today,
    ),
  );
}

async function suggest(tx: Tx, orgId: string, text: string, limit = 3): Promise<string[]> {
  const r = await sql<{
    evidence_id: string;
  }>`SELECT evidence_id FROM app.match_evidence(${orgId}::uuid, ${text}, ${limit})`.execute(tx);
  return r.rows.map((x) => x.evidence_id);
}

const words = (st: Statement[]) =>
  st.reduce((n, s) => n + s.text.trim().split(/\s+/).filter(Boolean).length, 0);

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

type Area = "vault" | "credit" | "portfolios";
const MODULE: Record<Area, string> = {
  vault: "proof_room_vault",
  credit: "credit_tracker",
  portfolios: "proof_room_portfolios",
};

export function proofRoutes(app: FastifyInstance, s: Deps) {
  /** Owners, managers, staff (view) and the studio with support access. */
  const proof = <T>(
    req: FastifyRequest,
    slug: string,
    area: Area,
    fn: (w: Workspace) => Promise<T>,
    opts: { edit?: boolean } = {},
  ) =>
    workspace(s, req, slug, async (w) => {
      if (!w.manage && w.role !== "staff") throw new ApiError(404, "not_found");
      if (opts.edit && !w.manage) throw new ApiError(403, "not_allowed");
      await requireModule(w.tx, w.org.id, MODULE[area]);
      return fn(w);
    });

  const refresh = (tx: Tx, orgId: string, id: string | null) =>
    sql`SELECT app.refresh_evidence(${orgId}::uuid, ${id}::uuid)`.execute(tx);

  const modules = async (tx: Tx, orgId: string) => {
    const r = await sql<{ k: string; on: boolean }>`
      SELECT k, app.has_module(${orgId}::uuid, k) AS on
      FROM unnest(ARRAY['proof_room_vault','credit_tracker','proof_room_portfolios','grant_responses']) k`.execute(
      tx,
    );
    const on = Object.fromEntries(r.rows.map((x) => [x.k, x.on]));
    return {
      vault: !!on.proof_room_vault,
      credit: !!on.credit_tracker,
      portfolios: !!on.proof_room_portfolios,
      handle: !!on.grant_responses,
    };
  };

  // ---- Overview -----------------------------------------------------------

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/proof", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx, org, manage, role, support }) => {
      if (!manage && role !== "staff") throw new ApiError(404, "not_found");
      const m = await modules(tx, org.id);
      if (!m.vault && !m.credit) throw new ApiError(403, "module_off");
      const today = todayIn();
      const evidence = m.vault ? await loadEvidence(tx, org.id) : [];
      const apps = m.vault
        ? await tx
            .selectFrom("applications as a")
            .select([
              "a.id",
              "a.title",
              "a.funder",
              "a.kind",
              "a.due_on",
              "a.status",
              (eb) =>
                eb
                  .selectFrom("responses as r")
                  .select(eb.fn.countAll<string>().as("n"))
                  .whereRef("r.application_id", "=", "a.id")
                  .as("questions"),
              (eb) =>
                eb
                  .selectFrom("responses as r")
                  .select(eb.fn.countAll<string>().as("n"))
                  .whereRef("r.application_id", "=", "a.id")
                  .where("r.status", "=", "approved")
                  .as("approved"),
            ])
            .where("a.org_id", "=", org.id)
            .orderBy("a.status")
            .orderBy("a.due_on")
            .execute()
        : [];
      return {
        modules: m,
        canEdit: manage,
        canApprove: role === "owner" || role === "manager",
        support,
        drafting: !!s.responses,
        counts: {
          evidence: evidence.length,
          verified: evidence.filter((e) => e.verified).length,
          counted: evidence.filter((e) => e.autoMetric).length,
        },
        expiring: evidence
          .filter((e) => e.expiry)
          .map((e) => ({ id: e.id, title: e.title, expiresOn: e.expiresOn, expiry: e.expiry })),
        applications: apps.map((a) => ({
          id: a.id,
          title: a.title,
          funder: a.funder,
          kind: a.kind,
          dueOn: a.due_on,
          status: a.status,
          questions: Number(a.questions ?? 0),
          approved: Number(a.approved ?? 0),
          overdue: !!a.due_on && a.due_on < today && a.status === "open",
        })),
      };
    }),
  );

  // ---- Evidence -----------------------------------------------------------

  const evidenceBody = z.object({
    kind: z.enum(KINDS),
    title: safe(200).pipe(z.string().min(1, "Give it a title.")),
    description: safe(5000).default(""),
    value: z.number().finite().nullable().default(null),
    unit: z.string().trim().max(40).default(""),
    occurredOn: day.default(null),
    periodStart: day.default(null),
    periodEnd: day.default(null),
    source: safe(300).default(""),
    program: z.string().trim().max(120).default(""),
    verified: z.boolean().default(false),
    expiresOn: day.default(null),
    autoMetric: z.enum(METRICS).nullable().default(null),
  });
  const evidencePatch = patchOf(evidenceBody.omit({ autoMetric: true }))
    .extend({ archived: z.boolean().optional() })
    .strict();
  const checkPeriod = (b: { periodStart: string | null; periodEnd: string | null }) => {
    if (b.periodStart && b.periodEnd && b.periodEnd < b.periodStart)
      fieldError("periodEnd", "The end comes before the start.");
  };

  app.get<{ Params: { slug: string }; Querystring: { archived?: string } }>(
    "/api/ws/:slug/proof/evidence",
    async (req) =>
      proof(req, req.params.slug, "vault", async ({ tx, org, manage }) => ({
        evidence: await loadEvidence(tx, org.id, { archived: req.query.archived === "1" }),
        canEdit: manage,
        kinds: KIND_NAMES,
        metrics: METRIC_NAMES,
      })),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/proof/evidence", async (req, reply) => {
    const b = evidenceBody.parse(req.body);
    checkPeriod(b);
    if (b.autoMetric && !(b.periodStart && b.periodEnd))
      fieldError("periodStart", "A counted figure needs a start and end date.");
    const out = await proof(
      req,
      req.params.slug,
      "vault",
      async ({ tx, org, id }) => {
        const row = await tx
          .insertInto("evidence_items")
          .values({
            org_id: org.id,
            kind: b.kind as never,
            title: b.title,
            description: b.description,
            value: b.autoMetric ? null : b.value,
            unit: b.unit,
            occurred_on: b.occurredOn,
            period_start: b.periodStart,
            period_end: b.periodEnd,
            source: b.source,
            program: b.program,
            verified: b.verified,
            expires_on: b.expiresOn,
            auto_metric: b.autoMetric as never,
            created_by: id.userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        if (b.autoMetric) await refresh(tx, org.id, row.id);
        return (await loadEvidence(tx, org.id, { ids: [row.id] }))[0]!;
      },
      { edit: true },
    );
    return reply.status(201).send(out);
  });

  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/evidence/:id",
    async (req) => {
      const eid = uuid(req.params.id);
      const b = evidencePatch.parse(req.body);
      return proof(
        req,
        req.params.slug,
        "vault",
        async ({ tx, org }) => {
          const cur = await tx
            .selectFrom("evidence_items")
            .select(["period_start", "period_end", "auto_metric"])
            .where("id", "=", eid)
            .executeTakeFirst();
          if (!cur) throw new ApiError(404, "not_found");
          checkPeriod({
            periodStart: b.periodStart !== undefined ? b.periodStart : cur.period_start,
            periodEnd: b.periodEnd !== undefined ? b.periodEnd : cur.period_end,
          });
          const set: Record<string, unknown> = {};
          const map: Record<string, string> = {
            kind: "kind",
            title: "title",
            description: "description",
            value: "value",
            unit: "unit",
            occurredOn: "occurred_on",
            periodStart: "period_start",
            periodEnd: "period_end",
            source: "source",
            program: "program",
            verified: "verified",
            expiresOn: "expires_on",
          };
          for (const [k, col] of Object.entries(map)) {
            const v = (b as Record<string, unknown>)[k];
            if (v !== undefined) set[col] = v;
          }
          if (b.archived !== undefined) set.archived_at = b.archived ? new Date() : null;
          if (Object.keys(set).length) {
            const r = await tx
              .updateTable("evidence_items")
              .set(set as never)
              .where("id", "=", eid)
              .returning("id")
              .executeTakeFirst();
            if (!r) throw new ApiError(404, "not_found");
          }
          if (cur.auto_metric && (b.periodStart !== undefined || b.periodEnd !== undefined))
            await refresh(tx, org.id, eid);
          return (await loadEvidence(tx, org.id, { ids: [eid] }))[0]!;
        },
        { edit: true },
      );
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/evidence/:id/recount",
    async (req) => {
      const eid = uuid(req.params.id);
      const { reset } = z.object({ reset: z.boolean().default(false) }).parse(req.body ?? {});
      return proof(
        req,
        req.params.slug,
        "vault",
        async ({ tx, org }) => {
          if (reset) await sql`SELECT app.reset_evidence_value(${eid}::uuid)`.execute(tx);
          else await refresh(tx, org.id, eid);
          const e = (await loadEvidence(tx, org.id, { ids: [eid] }))[0];
          if (!e) throw new ApiError(404, "not_found");
          return e;
        },
        { edit: true },
      );
    },
  );

  /** What a figure can be tied to: pipelines, events, services and forms. */
  app.get<{ Params: { slug: string } }>("/api/ws/:slug/proof/link-targets", async (req) =>
    proof(req, req.params.slug, "vault", async ({ tx, org }) => {
      const r = await sql<{ type: string; id: string; name: string }>`
        SELECT 'pipeline' AS type, id, name FROM pipelines WHERE org_id = ${org.id}::uuid AND archived_at IS NULL
        UNION ALL SELECT 'event', id, title FROM events WHERE org_id = ${org.id}::uuid AND status <> 'cancelled'
        UNION ALL SELECT 'service', id, name FROM services WHERE org_id = ${org.id}::uuid AND status = 'active'
        UNION ALL SELECT 'form', id, title FROM forms WHERE org_id = ${org.id}::uuid
        ORDER BY 1, 3`.execute(tx);
      return { targets: r.rows };
    }),
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/evidence/:id/links",
    async (req, reply) => {
      const eid = uuid(req.params.id);
      const b = z
        .object({
          targetType: z.enum(["pipeline", "event", "service", "form"]),
          targetId: z.string().uuid(),
        })
        .parse(req.body);
      const out = await proof(
        req,
        req.params.slug,
        "vault",
        async ({ tx, org, id }) => {
          await tx
            .insertInto("evidence_links")
            .values({
              org_id: org.id,
              evidence_id: eid,
              target_type: b.targetType,
              target_id: b.targetId,
              created_by: id.userId,
            })
            .execute();
          await refresh(tx, org.id, eid);
          return (await loadEvidence(tx, org.id, { ids: [eid] }))[0]!;
        },
        { edit: true },
      );
      return reply.status(201).send(out);
    },
  );

  app.delete<{ Params: { slug: string; id: string; link: string } }>(
    "/api/ws/:slug/proof/evidence/:id/links/:link",
    async (req) => {
      const eid = uuid(req.params.id);
      const lid = uuid(req.params.link);
      return proof(
        req,
        req.params.slug,
        "vault",
        async ({ tx, org }) => {
          await tx
            .deleteFrom("evidence_links")
            .where("id", "=", lid)
            .where("evidence_id", "=", eid)
            .execute();
          await refresh(tx, org.id, eid);
          return (await loadEvidence(tx, org.id, { ids: [eid] }))[0]!;
        },
        { edit: true },
      );
    },
  );

  /** Attaches a document (a certificate, a letter, a photo) to an item. */
  app.post<{ Params: { slug: string; id: string }; Querystring: Record<string, string> }>(
    "/api/ws/:slug/proof/evidence/:id/file",
    async (req, reply) => {
      const eid = uuid(req.params.id);
      const { name } = z.object({ name: z.string().trim().min(1).max(255) }).parse(req.query);
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) throw new ApiError(422, "invalid_input");
      const contentType = (req.headers["content-type"] ?? "application/octet-stream")
        .split(";")[0]!
        .trim();
      const out = await proof(
        req,
        req.params.slug,
        "vault",
        async ({ tx, org, id }) => {
          const fileId = randomUUID();
          const key = `orgs/${org.id}/evidence/${fileId}`;
          await tx
            .insertInto("files")
            .values({
              id: fileId,
              org_id: org.id,
              storage_key: key,
              filename: name.replace(/[\\/\r\n]/g, "_"),
              content_type: contentType,
              size_bytes: body.length,
              visibility: "internal",
              uploaded_by: id.userId,
            })
            .execute();
          const r = await tx
            .updateTable("evidence_items")
            .set({ file_id: fileId })
            .where("id", "=", eid)
            .returning("id")
            .executeTakeFirst();
          if (!r) throw new ApiError(404, "not_found");
          await s.storage.putObject(key, body, contentType);
          return (await loadEvidence(tx, org.id, { ids: [eid] }))[0]!;
        },
        { edit: true },
      );
      return reply.status(201).send(out);
    },
  );

  // ---- Applications -------------------------------------------------------

  const appBody = z.object({
    title: z.string().trim().min(1, "Name the application.").max(200),
    funder: z.string().trim().max(200).default(""),
    kind: z.enum(["grant", "bid", "other"]).default("grant"),
    dueOn: day.default(null),
    notes: safe(5000).default(""),
  });

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/proof/applications", async (req, reply) => {
    const b = appBody
      .extend({
        requirements: z.string().max(20_000).default(""),
        questions: z.string().max(20_000).default(""),
      })
      .parse(req.body);
    const reqs = splitLines(b.requirements).map((l) => l.slice(0, 1000));
    const qs = splitLines(b.questions).map((l) => l.slice(0, 2000));
    const out = await proof(
      req,
      req.params.slug,
      "vault",
      async ({ tx, org, id }) => {
        const a = await tx
          .insertInto("applications")
          .values({
            org_id: org.id,
            title: b.title,
            funder: b.funder,
            kind: b.kind,
            due_on: b.dueOn,
            notes: b.notes,
            created_by: id.userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        if (reqs.length)
          await tx
            .insertInto("requirements")
            .values(
              reqs.map((text, i) => ({
                org_id: org.id,
                application_id: a.id,
                position: i + 1,
                text,
              })),
            )
            .execute();
        if (qs.length)
          await tx
            .insertInto("responses")
            .values(
              qs.map((question, i) => ({
                org_id: org.id,
                application_id: a.id,
                position: i + 1,
                question,
                created_by: id.userId,
              })),
            )
            .execute();
        return { id: a.id };
      },
      { edit: true },
    );
    return reply.status(201).send(out);
  });

  async function applicationOut(w: Workspace, appId: string) {
    const { tx, org } = w;
    const a = await tx
      .selectFrom("applications as a")
      .leftJoin("service_requests as sr", "sr.id", "a.service_request_id")
      .selectAll("a")
      .select(["sr.status as sr_status"])
      .where("a.id", "=", appId)
      .where("a.org_id", "=", org.id)
      .executeTakeFirst();
    if (!a) throw new ApiError(404, "not_found");
    const [reqs, resps] = await Promise.all([
      tx
        .selectFrom("requirements")
        .selectAll()
        .where("application_id", "=", appId)
        .orderBy("position")
        .orderBy("created_at")
        .execute(),
      tx
        .selectFrom("responses as r")
        .leftJoin("users as u", "u.id", "r.approved_by")
        .selectAll("r")
        .select(["u.name as approver"])
        .where("r.application_id", "=", appId)
        .orderBy("r.position")
        .orderBy("r.created_at")
        .execute(),
    ]);
    const today = todayIn();
    const needBy = a.due_on && a.due_on > today ? a.due_on : plusDays(today, 30);
    const vault = await loadEvidence(tx, org.id);
    const byId = new Map(vault.map((e) => [e.id, e]));
    const requirements = await Promise.all(
      reqs.map(async (r) => {
        const ev = r.evidence_ids.map((i) => byId.get(i)).filter((e) => !!e);
        const valid = ev.filter((e) => !e.expiresOn || e.expiresOn >= today);
        const status = r.not_applicable
          ? "not_applicable"
          : !ev.length
            ? "missing"
            : !valid.length
              ? "expired"
              : valid.every((e) => e.expiresOn && e.expiresOn < needBy)
                ? "expiring"
                : "ready";
        return {
          id: r.id,
          position: r.position,
          text: r.text,
          note: r.note,
          notApplicable: r.not_applicable,
          evidenceIds: r.evidence_ids,
          status,
          suggestions:
            status === "missing" && w.manage
              ? (await suggest(tx, org.id, r.text)).filter((x) => !r.evidence_ids.includes(x))
              : [],
        };
      }),
    );
    const states = resps.length
      ? await sql<{ id: string; r: { pending: boolean; lastError: string | null } | null }>`
          SELECT x.id, app.response_draft_state(x.id) AS r
          FROM unnest(${resps.map((r) => r.id)}::uuid[]) x(id)`.execute(tx)
      : { rows: [] };
    const responses = await Promise.all(
      resps.map(async (r) => {
        const st = r.statements;
        const n = words(st);
        return {
          id: r.id,
          position: r.position,
          question: r.question,
          wordLimit: r.word_limit,
          statements: st,
          words: n,
          overLimit: !!r.word_limit && n > r.word_limit,
          uncited: st.filter((x) => !x.evidenceIds.length).length,
          status: r.status,
          mode: r.mode,
          draftedBy: r.drafted_by,
          model: r.model,
          draftNote: r.draft_note,
          approvedAt: r.approved_at,
          approvedBy: r.approver,
          drafting: states.rows.find((x) => x.id === r.id)?.r ?? null,
          suggestions: r.status === "draft" ? await suggest(tx, org.id, r.question, 5) : [],
        };
      }),
    );
    const m = await modules(tx, org.id);
    return {
      application: {
        id: a.id,
        title: a.title,
        funder: a.funder,
        kind: a.kind,
        dueOn: a.due_on,
        status: a.status,
        notes: a.notes,
        handled: a.service_request_id
          ? { serviceRequestId: a.service_request_id, status: a.sr_status }
          : null,
      },
      requirements,
      responses,
      evidence: vault,
      summary: {
        ready: requirements.filter((r) => r.status === "ready" || r.status === "not_applicable")
          .length,
        total: requirements.length,
        approved: responses.filter((r) => r.status === "approved").length,
        questions: responses.length,
      },
      canEdit: w.manage,
      canApprove: w.role === "owner" || w.role === "manager",
      canHandle: m.handle && (w.role === "owner" || w.role === "manager"),
      drafting: !!s.responses,
    };
  }

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/applications/:id",
    async (req) => {
      const aid = uuid(req.params.id);
      return proof(req, req.params.slug, "vault", (w) => applicationOut(w, aid));
    },
  );

  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/applications/:id",
    async (req) => {
      const aid = uuid(req.params.id);
      const b = patchOf(appBody)
        .extend({
          status: z.enum(["open", "submitted", "awarded", "declined", "withdrawn"]).optional(),
        })
        .strict()
        .parse(req.body);
      return proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          const set: Record<string, unknown> = {};
          if (b.title !== undefined) set.title = b.title;
          if (b.funder !== undefined) set.funder = b.funder;
          if (b.kind !== undefined) set.kind = b.kind;
          if (b.dueOn !== undefined) set.due_on = b.dueOn;
          if (b.notes !== undefined) set.notes = b.notes;
          if (b.status !== undefined) set.status = b.status;
          if (Object.keys(set).length) {
            const r = await w.tx
              .updateTable("applications")
              .set(set as never)
              .where("id", "=", aid)
              .returning("id")
              .executeTakeFirst();
            if (!r) throw new ApiError(404, "not_found");
          }
          return applicationOut(w, aid);
        },
        { edit: true },
      );
    },
  );

  /** Handle it for me: the studio writes the answers (Managed plans). */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/applications/:id/handle",
    async (req) => {
      const aid = uuid(req.params.id);
      return proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          const r = (
            await sql<{
              r: { serviceRequestId: string; included: boolean };
            }>`SELECT app.handle_application(${aid}::uuid) AS r`.execute(w.tx)
          ).rows[0]!.r;
          return { ...r, ...(await applicationOut(w, aid)) };
        },
        { edit: true },
      );
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/applications/:id/requirements",
    async (req, reply) => {
      const aid = uuid(req.params.id);
      const { text } = z.object({ text: z.string().max(20_000) }).parse(req.body);
      const lines = splitLines(text).map((l) => l.slice(0, 1000));
      if (!lines.length) fieldError("text", "Add at least one line.");
      const out = await proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          const top = await w.tx
            .selectFrom("requirements")
            .select((eb) => eb.fn.max("position").as("p"))
            .where("application_id", "=", aid)
            .executeTakeFirst();
          const start = Number(top?.p ?? 0);
          await w.tx
            .insertInto("requirements")
            .values(
              lines.map((t, i) => ({
                org_id: w.org.id,
                application_id: aid,
                position: start + i + 1,
                text: t,
              })),
            )
            .execute();
          return applicationOut(w, aid);
        },
        { edit: true },
      );
      return reply.status(201).send(out);
    },
  );

  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/requirements/:id",
    async (req) => {
      const rid = uuid(req.params.id);
      const b = z
        .object({
          text: z.string().trim().min(1).max(1000).optional(),
          evidenceIds: z.array(z.string().uuid()).max(20).optional(),
          notApplicable: z.boolean().optional(),
          note: z.string().trim().max(1000).optional(),
        })
        .strict()
        .parse(req.body);
      return proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          const set: Record<string, unknown> = {};
          if (b.text !== undefined) set.text = b.text;
          if (b.evidenceIds !== undefined) set.evidence_ids = b.evidenceIds;
          if (b.notApplicable !== undefined) set.not_applicable = b.notApplicable;
          if (b.note !== undefined) set.note = b.note;
          const r = await w.tx
            .updateTable("requirements")
            .set(set as never)
            .where("id", "=", rid)
            .returning("application_id")
            .executeTakeFirst();
          if (!r) throw new ApiError(404, "not_found");
          return applicationOut(w, r.application_id);
        },
        { edit: true },
      );
    },
  );

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/requirements/:id",
    async (req) => {
      const rid = uuid(req.params.id);
      return proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          const r = await w.tx
            .deleteFrom("requirements")
            .where("id", "=", rid)
            .returning("application_id")
            .executeTakeFirst();
          if (!r) throw new ApiError(404, "not_found");
          return applicationOut(w, r.application_id);
        },
        { edit: true },
      );
    },
  );

  // ---- Answers ------------------------------------------------------------

  const statements = z
    .array(
      z.object({
        text: safe(2000).pipe(z.string().min(1, "A sentence can't be empty.")),
        evidenceIds: z.array(z.string().uuid()).max(8),
      }),
    )
    .max(40);

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/applications/:id/responses",
    async (req, reply) => {
      const aid = uuid(req.params.id);
      const b = z
        .object({
          question: z.string().max(20_000),
          wordLimit: z.number().int().min(10).max(5000).nullable().default(null),
        })
        .parse(req.body);
      const qs = splitLines(b.question).map((l) => l.slice(0, 2000));
      if (!qs.length) fieldError("question", "Type or paste the question.");
      const out = await proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          const top = await w.tx
            .selectFrom("responses")
            .select((eb) => eb.fn.max("position").as("p"))
            .where("application_id", "=", aid)
            .executeTakeFirst();
          const start = Number(top?.p ?? 0);
          await w.tx
            .insertInto("responses")
            .values(
              qs.map((q, i) => ({
                org_id: w.org.id,
                application_id: aid,
                position: start + i + 1,
                question: q,
                word_limit: b.wordLimit,
                created_by: w.id.userId,
              })),
            )
            .execute();
          return applicationOut(w, aid);
        },
        { edit: true },
      );
      return reply.status(201).send(out);
    },
  );

  const responseApp = async (tx: Tx, rid: string) => {
    const r = await tx
      .selectFrom("responses")
      .select(["application_id"])
      .where("id", "=", rid)
      .executeTakeFirst();
    if (!r) throw new ApiError(404, "not_found");
    return r.application_id;
  };

  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/responses/:id",
    async (req) => {
      const rid = uuid(req.params.id);
      const b = z
        .object({
          question: z.string().trim().min(1).max(2000).optional(),
          wordLimit: z.number().int().min(10).max(5000).nullable().optional(),
          statements: statements.optional(),
          mode: z.enum(["guide", "assist"]).optional(),
        })
        .strict()
        .parse(req.body);
      return proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          const set: Record<string, unknown> = {};
          if (b.question !== undefined) set.question = b.question;
          if (b.wordLimit !== undefined) set.word_limit = b.wordLimit;
          if (b.statements !== undefined) set.statements = JSON.stringify(b.statements);
          if (b.mode !== undefined) set.mode = b.mode;
          const r = await w.tx
            .updateTable("responses")
            .set(set as never)
            .where("id", "=", rid)
            .returning("application_id")
            .executeTakeFirst();
          if (!r) throw new ApiError(404, "not_found");
          return applicationOut(w, r.application_id);
        },
        { edit: true },
      );
    },
  );

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/responses/:id",
    async (req) => {
      const rid = uuid(req.params.id);
      return proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          const aid = await responseApp(w.tx, rid);
          const r = await w.tx
            .deleteFrom("responses")
            .where("id", "=", rid)
            .returning("id")
            .executeTakeFirst();
          if (!r) throw new ApiError(409, "answer_approved");
          return applicationOut(w, aid);
        },
        { edit: true },
      );
    },
  );

  /** Assist me: draft this answer from the vault. */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/responses/:id/draft",
    async (req) => {
      const rid = uuid(req.params.id);
      if (!s.responses) throw new ApiError(409, "drafting_off");
      const out = await proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          await sql`SELECT app.request_response_draft(${rid}::uuid)`.execute(w.tx);
          return applicationOut(w, await responseApp(w.tx, rid));
        },
        { edit: true },
      );
      s.kickJobs?.();
      return out;
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/responses/:id/approve",
    async (req) => {
      const rid = uuid(req.params.id);
      return proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          await sql`SELECT app.approve_response(${rid}::uuid)`.execute(w.tx);
          return applicationOut(w, await responseApp(w.tx, rid));
        },
        { edit: true },
      );
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/responses/:id/reopen",
    async (req) => {
      const rid = uuid(req.params.id);
      return proof(
        req,
        req.params.slug,
        "vault",
        async (w) => {
          await sql`SELECT app.reopen_response(${rid}::uuid)`.execute(w.tx);
          return applicationOut(w, await responseApp(w.tx, rid));
        },
        { edit: true },
      );
    },
  );

  /** The answers with numbered sources, as a PDF to paste from or attach. */
  app.get<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/applications/:id/pdf",
    async (req, reply) => {
      const aid = uuid(req.params.id);
      const { pdf, name } = await proof(req, req.params.slug, "vault", async (w) => {
        const d = await applicationOut(w, aid);
        const org = await w.tx
          .selectFrom("organizations")
          .select(["name", "branding"])
          .where("id", "=", w.org.id)
          .executeTakeFirstOrThrow();
        const byId = new Map(d.evidence.map((e) => [e.id, e]));
        const order: string[] = [];
        const num = (id: string) => {
          if (!order.includes(id)) order.push(id);
          return order.indexOf(id) + 1;
        };
        const questions = d.responses.map((r) => ({
          question: r.question,
          approved: r.status === "approved",
          statements: r.statements.map((st) => ({
            text: st.text,
            sources: st.evidenceIds.filter((i) => byId.has(i)).map(num),
          })),
        }));
        await audit(w.tx, w.org.id, "application.exported", "applications", aid);
        return {
          name: d.application.title,
          pdf: await answersPdf({
            org: { name: org.name, branding: (org.branding ?? {}) as Record<string, unknown> },
            title: d.application.title,
            funder: d.application.funder,
            dueOn: d.application.dueOn,
            questions,
            sources: order.map((i) => pdfEvidence(byId.get(i)!)),
            generatedOn: todayIn(),
          }),
        };
      });
      return reply
        .header("content-type", "application/pdf")
        .header("content-disposition", `attachment; filename="${fileName(name)}.pdf"`)
        .header("cache-control", "no-store")
        .send(pdf);
    },
  );

  // ---- Portfolios ---------------------------------------------------------

  const portfolioBody = z.object({
    title: z.string().trim().min(1, "Name the portfolio.").max(200),
    purpose: z.enum(["funding", "capability", "bid", "other"]).default("funding"),
    audience: z.string().trim().max(200).default(""),
    summary: safe(3000).default(""),
  });

  async function portfolioOut(tx: Tx, orgId: string, pid: string) {
    const p = await tx
      .selectFrom("portfolios")
      .selectAll()
      .where("id", "=", pid)
      .where("org_id", "=", orgId)
      .executeTakeFirst();
    if (!p) throw new ApiError(404, "not_found");
    const items = await tx
      .selectFrom("portfolio_items")
      .selectAll()
      .where("portfolio_id", "=", pid)
      .orderBy("position")
      .orderBy("created_at")
      .execute();
    const ev = await loadEvidence(tx, orgId, { ids: items.map((i) => i.evidence_id) });
    const byId = new Map(ev.map((e) => [e.id, e]));
    return {
      id: p.id,
      title: p.title,
      purpose: p.purpose,
      purposeName: PURPOSE_NAMES[p.purpose],
      audience: p.audience,
      summary: p.summary,
      archived: !!p.archived_at,
      updatedAt: p.updated_at,
      items: items
        .filter((i) => byId.has(i.evidence_id))
        .map((i) => ({
          id: i.id,
          position: i.position,
          note: i.note,
          evidence: byId.get(i.evidence_id)!,
        })),
    };
  }

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/proof/portfolios", async (req) =>
    proof(req, req.params.slug, "portfolios", async ({ tx, org, manage }) => {
      const rows = await tx
        .selectFrom("portfolios as p")
        .select([
          "p.id",
          "p.title",
          "p.purpose",
          "p.audience",
          "p.updated_at",
          (eb) =>
            eb
              .selectFrom("portfolio_items as i")
              .select(eb.fn.countAll<string>().as("n"))
              .whereRef("i.portfolio_id", "=", "p.id")
              .as("items"),
        ])
        .where("p.org_id", "=", org.id)
        .where("p.archived_at", "is", null)
        .orderBy("p.updated_at", "desc")
        .execute();
      return {
        portfolios: rows.map((p) => ({
          id: p.id,
          title: p.title,
          purpose: p.purpose,
          purposeName: PURPOSE_NAMES[p.purpose],
          audience: p.audience,
          items: Number(p.items ?? 0),
          updatedAt: p.updated_at,
        })),
        canEdit: manage,
      };
    }),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/proof/portfolios", async (req, reply) => {
    const b = portfolioBody.parse(req.body);
    const out = await proof(
      req,
      req.params.slug,
      "portfolios",
      async ({ tx, org, id }) =>
        tx
          .insertInto("portfolios")
          .values({ org_id: org.id, ...b, created_by: id.userId })
          .returning("id")
          .executeTakeFirstOrThrow(),
      { edit: true },
    );
    return reply.status(201).send(out);
  });

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/portfolios/:id",
    async (req) => {
      const pid = uuid(req.params.id);
      return proof(req, req.params.slug, "portfolios", async ({ tx, org, manage }) => ({
        portfolio: await portfolioOut(tx, org.id, pid),
        vault: await loadEvidence(tx, org.id),
        canEdit: manage,
      }));
    },
  );

  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/portfolios/:id",
    async (req) => {
      const pid = uuid(req.params.id);
      const b = patchOf(portfolioBody)
        .extend({
          archived: z.boolean().optional(),
          /** Evidence ids in the order to show them; replaces what's there. */
          evidenceIds: z.array(z.string().uuid()).max(100).optional(),
          notes: z.record(z.string().uuid(), z.string().trim().max(1000)).optional(),
        })
        .strict()
        .parse(req.body);
      return proof(
        req,
        req.params.slug,
        "portfolios",
        async ({ tx, org }) => {
          const set: Record<string, unknown> = {};
          for (const k of ["title", "purpose", "audience", "summary"] as const)
            if (b[k] !== undefined) set[k] = b[k];
          if (b.archived !== undefined) set.archived_at = b.archived ? new Date() : null;
          if (Object.keys(set).length) {
            const r = await tx
              .updateTable("portfolios")
              .set(set as never)
              .where("id", "=", pid)
              .returning("id")
              .executeTakeFirst();
            if (!r) throw new ApiError(404, "not_found");
          }
          if (b.evidenceIds) {
            const ids = [...new Set(b.evidenceIds)];
            const existing = await tx
              .selectFrom("portfolio_items")
              .select(["evidence_id", "note"])
              .where("portfolio_id", "=", pid)
              .execute();
            const notes = new Map(existing.map((e) => [e.evidence_id, e.note]));
            await tx.deleteFrom("portfolio_items").where("portfolio_id", "=", pid).execute();
            if (ids.length)
              await tx
                .insertInto("portfolio_items")
                .values(
                  ids.map((eid, i) => ({
                    org_id: org.id,
                    portfolio_id: pid,
                    evidence_id: eid,
                    position: i + 1,
                    note: b.notes?.[eid] ?? notes.get(eid) ?? "",
                  })),
                )
                .execute();
          } else if (b.notes) {
            for (const [eid, note] of Object.entries(b.notes))
              await tx
                .updateTable("portfolio_items")
                .set({ note })
                .where("portfolio_id", "=", pid)
                .where("evidence_id", "=", eid)
                .execute();
          }
          return { portfolio: await portfolioOut(tx, org.id, pid) };
        },
        { edit: true },
      );
    },
  );

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/portfolios/:id/pdf",
    async (req, reply) => {
      const pid = uuid(req.params.id);
      const { pdf, name } = await proof(req, req.params.slug, "portfolios", async ({ tx, org }) => {
        const p = await portfolioOut(tx, org.id, pid);
        const o = await tx
          .selectFrom("organizations")
          .select(["name", "branding"])
          .where("id", "=", org.id)
          .executeTakeFirstOrThrow();
        await sql`SELECT app.record_portfolio_export(${pid}::uuid)`.execute(tx);
        return {
          name: p.title,
          pdf: await portfolioPdf({
            org: { name: o.name, branding: (o.branding ?? {}) as Record<string, unknown> },
            title: p.title,
            purposeName: p.purposeName ?? "Portfolio",
            audience: p.audience,
            summary: p.summary,
            items: p.items.map((i) => pdfEvidence(i.evidence, i.note || undefined)),
            generatedOn: todayIn(),
          }),
        };
      });
      return reply
        .header("content-type", "application/pdf")
        .header("content-disposition", `attachment; filename="${fileName(name)}.pdf"`)
        .header("cache-control", "no-store")
        .send(pdf);
    },
  );

  // ---- Credit tracker -----------------------------------------------------

  async function creditOut(w: Workspace) {
    const { tx, org } = w;
    const profile = await tx
      .selectFrom("credit_profiles")
      .selectAll()
      .where("org_id", "=", org.id)
      .executeTakeFirst();
    const lines = await tx
      .selectFrom("tradelines")
      .selectAll()
      .where("org_id", "=", org.id)
      .orderBy("status")
      .orderBy("opened_on")
      .execute();
    const progress = (
      await sql<{
        r: Record<string, unknown>;
      }>`SELECT app.credit_progress(${org.id}::uuid) AS r`.execute(tx)
    ).rows[0]!.r;
    return {
      profile: {
        dunsNumber: profile?.duns_number ?? null,
        dunsStatus: profile?.duns_status ?? "none",
        dnbFile: profile?.dnb_file ?? "unknown",
        experianFile: profile?.experian_file ?? "unknown",
        equifaxFile: profile?.equifax_file ?? "unknown",
        paydex: profile?.paydex ?? null,
        paydexOn: profile?.paydex_on ?? null,
        intelliscore: profile?.intelliscore ?? null,
        intelliscoreOn: profile?.intelliscore_on ?? null,
        equifaxScore: profile?.equifax_score ?? null,
        equifaxScoreOn: profile?.equifax_score_on ?? null,
        lastReviewedOn: profile?.last_reviewed_on ?? null,
        nextReviewOn: profile?.next_review_on ?? null,
        notes: profile?.notes ?? "",
        updatedAt: profile?.updated_at ?? null,
      },
      tradelines: lines.map((t) => ({
        id: t.id,
        vendor: t.vendor,
        kind: t.kind,
        reportsTo: t.reports_to,
        terms: t.terms,
        creditLimitCents: t.credit_limit_cents === null ? null : Number(t.credit_limit_cents),
        openedOn: t.opened_on,
        status: t.status,
        paymentsOnTime: t.payments_on_time,
        paymentsLate: t.payments_late,
        lastReportedOn: t.last_reported_on,
        notes: t.notes,
      })),
      progress,
      canEdit: w.manage,
    };
  }

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/proof/credit", async (req) =>
    proof(req, req.params.slug, "credit", creditOut),
  );

  const score = (min: number, max: number) => z.number().int().min(min).max(max).nullable();
  app.put<{ Params: { slug: string } }>("/api/ws/:slug/proof/credit", async (req) => {
    const b = z
      .object({
        dunsNumber: z
          .string()
          .trim()
          .regex(/^\d{9}$/, "A D-U-N-S number is 9 digits.")
          .nullable()
          .default(null),
        dunsStatus: z.enum(["none", "applied", "assigned"]).default("none"),
        dnbFile: z.enum(["unknown", "none", "open"]).default("unknown"),
        experianFile: z.enum(["unknown", "none", "open"]).default("unknown"),
        equifaxFile: z.enum(["unknown", "none", "open"]).default("unknown"),
        paydex: score(0, 100).default(null),
        paydexOn: day.default(null),
        intelliscore: score(0, 100).default(null),
        intelliscoreOn: day.default(null),
        equifaxScore: score(101, 992).default(null),
        equifaxScoreOn: day.default(null),
        lastReviewedOn: day.default(null),
        nextReviewOn: day.default(null),
        notes: safe(3000).default(""),
      })
      .parse(req.body);
    const dunsStatus = b.dunsNumber ? "assigned" : b.dunsStatus;
    return proof(
      req,
      req.params.slug,
      "credit",
      async (w) => {
        const values = {
          duns_number: b.dunsNumber,
          duns_status: dunsStatus,
          dnb_file: b.dnbFile,
          experian_file: b.experianFile,
          equifax_file: b.equifaxFile,
          paydex: b.paydex,
          paydex_on: b.paydexOn,
          intelliscore: b.intelliscore,
          intelliscore_on: b.intelliscoreOn,
          equifax_score: b.equifaxScore,
          equifax_score_on: b.equifaxScoreOn,
          last_reviewed_on: b.lastReviewedOn,
          next_review_on: b.nextReviewOn,
          notes: b.notes,
          updated_by: w.id.userId,
        } as const;
        await w.tx
          .insertInto("credit_profiles")
          .values({ org_id: w.org.id, ...values })
          .onConflict((oc) => oc.column("org_id").doUpdateSet(values))
          .execute();
        return creditOut(w);
      },
      { edit: true },
    );
  });

  const tradelineBody = z.object({
    vendor: safe(120).pipe(z.string().min(1, "Name the supplier.")),
    kind: z
      .enum(["net_terms", "store_card", "fleet", "business_card", "loan", "lease", "other"])
      .default("net_terms"),
    reportsTo: z
      .array(z.enum(["dnb", "experian", "equifax"]))
      .max(3)
      .default([]),
    terms: safe(60).default(""),
    creditLimitCents: z.number().int().min(0).max(100_000_000_00).nullable().default(null),
    openedOn: day.default(null),
    status: z.enum(["applied", "open", "closed"]).default("open"),
    paymentsOnTime: z.number().int().min(0).max(10_000).default(0),
    paymentsLate: z.number().int().min(0).max(10_000).default(0),
    lastReportedOn: day.default(null),
    notes: safe(1000).default(""),
  });
  const tradelineCols = (b: Partial<z.infer<typeof tradelineBody>>) => {
    const map: Record<string, string> = {
      vendor: "vendor",
      kind: "kind",
      reportsTo: "reports_to",
      terms: "terms",
      creditLimitCents: "credit_limit_cents",
      openedOn: "opened_on",
      status: "status",
      paymentsOnTime: "payments_on_time",
      paymentsLate: "payments_late",
      lastReportedOn: "last_reported_on",
      notes: "notes",
    };
    const out: Record<string, unknown> = {};
    for (const [k, col] of Object.entries(map)) {
      const v = (b as Record<string, unknown>)[k];
      if (v !== undefined) out[col] = k === "reportsTo" ? [...new Set(v as string[])] : v;
    }
    return out;
  };

  app.post<{ Params: { slug: string } }>(
    "/api/ws/:slug/proof/credit/tradelines",
    async (req, reply) => {
      const b = tradelineBody.parse(req.body);
      const out = await proof(
        req,
        req.params.slug,
        "credit",
        async (w) => {
          await w.tx
            .insertInto("tradelines")
            .values({ org_id: w.org.id, created_by: w.id.userId, ...tradelineCols(b) } as never)
            .execute();
          return creditOut(w);
        },
        { edit: true },
      );
      return reply.status(201).send(out);
    },
  );

  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/credit/tradelines/:id",
    async (req) => {
      const tid = uuid(req.params.id);
      const b = patchOf(tradelineBody).strict().parse(req.body);
      return proof(
        req,
        req.params.slug,
        "credit",
        async (w) => {
          const r = await w.tx
            .updateTable("tradelines")
            .set(tradelineCols(b) as never)
            .where("id", "=", tid)
            .returning("id")
            .executeTakeFirst();
          if (!r) throw new ApiError(404, "not_found");
          return creditOut(w);
        },
        { edit: true },
      );
    },
  );

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/proof/credit/tradelines/:id",
    async (req) => {
      const tid = uuid(req.params.id);
      return proof(
        req,
        req.params.slug,
        "credit",
        async (w) => {
          await w.tx.deleteFrom("tradelines").where("id", "=", tid).execute();
          return creditOut(w);
        },
        { edit: true },
      );
    },
  );
}

function fileName(title: string): string {
  return (
    title
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80) || "export"
  );
}

export { longDate };
