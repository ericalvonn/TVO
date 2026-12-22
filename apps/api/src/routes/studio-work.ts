import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql, type Tx } from "@pb/db";
import { inOrgContext, inUserContext, requireStudioAdmin, requireVerified } from "../context.js";
import { ApiError } from "../lib/http.js";
import { uuid, type Deps } from "./ws.js";

export interface StudioSummary {
  launched: boolean;
  beforeLaunch?: boolean;
  launchDate?: string;
  periodStart?: string;
  periodEnd?: string;
  allowanceMinutes: number;
  usedMinutes?: number;
  remainingMinutes?: number;
  overageMinutes?: number;
  overageCentsPerHour: number;
}

export async function studioSummary(tx: Tx, orgId: string) {
  return (
    await sql<{ r: StudioSummary }>`SELECT app.studio_time_summary(${orgId}::uuid) AS r`.execute(tx)
  ).rows[0]!.r;
}

export function requestOut(r: {
  id: string;
  title: string;
  details: string;
  status: string;
  estimate_minutes: number | null;
  scope_note: string | null;
  estimated_overage_minutes: number;
  overage_rate_cents_per_hour: number | null;
  approved_overage_minutes: number;
  approval_kind: string | null;
  approval_text: string | null;
  approved_at: Date | null;
  closed_reason: string | null;
  created_at: Date;
  updated_at: Date;
  requester_name?: string | null;
  org_slug?: string;
  org_name?: string;
}) {
  return {
    id: r.id,
    title: r.title,
    details: r.details,
    status: r.status,
    estimateMinutes: r.estimate_minutes,
    scopeNote: r.scope_note,
    overage: {
      estimatedMinutes: r.estimated_overage_minutes,
      approvedMinutes: r.approved_overage_minutes,
      rateCentsPerHour: r.overage_rate_cents_per_hour,
      estimatedCents: r.overage_rate_cents_per_hour
        ? Math.ceil((r.estimated_overage_minutes * r.overage_rate_cents_per_hour) / 60)
        : 0,
    },
    approval: r.approval_kind
      ? { kind: r.approval_kind, text: r.approval_text, at: r.approved_at }
      : null,
    closedReason: r.closed_reason,
    requestedBy: r.requester_name ?? null,
    org: r.org_slug ? { slug: r.org_slug, name: r.org_name } : undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function requestsQuery(tx: Tx) {
  return tx
    .selectFrom("service_requests as r")
    .innerJoin("organizations as o", "o.id", "r.org_id")
    .leftJoin("users as u", "u.id", "r.requested_by")
    .selectAll("r")
    .select(["u.name as requester_name", "o.slug as org_slug", "o.name as org_name"]);
}

async function entries(tx: Tx, orgId: string) {
  const rows = await tx
    .selectFrom("studio_time_entries as t")
    .leftJoin("service_requests as r", "r.id", "t.service_request_id")
    .select([
      "t.id",
      "t.work_date",
      "t.minutes",
      "t.category",
      "t.allowance_minutes",
      "t.overage_minutes",
      "t.description",
      "t.voided_at",
      "t.void_reason",
      "r.title as request_title",
    ])
    .where("t.org_id", "=", orgId)
    .orderBy("t.work_date", "desc")
    .orderBy("t.created_at", "desc")
    .limit(100)
    .execute();
  return rows.map((t) => ({
    id: t.id,
    workDate: t.work_date,
    minutes: t.minutes,
    category: t.category,
    allowanceMinutes: t.allowance_minutes,
    overageMinutes: t.overage_minutes,
    description: t.description,
    request: t.request_title,
    voided: t.voided_at !== null,
    voidReason: t.void_reason,
  }));
}

export function studioWorkRoutes(app: FastifyInstance, s: Deps) {
  // ---- The client's side: owners and managers request and approve work.
  const clientSide = <T>(
    req: Parameters<typeof requireVerified>[1],
    slug: string,
    fn: (tx: Tx, orgId: string) => Promise<T>,
  ) =>
    requireVerified(s, req).then((id) =>
      inOrgContext(s, req, id, slug, (tx, org) => {
        if (!id.isStudioAdmin && org.role !== "owner" && org.role !== "manager")
          throw new ApiError(403, "not_allowed");
        return fn(tx, org.id);
      }),
    );

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/studio-work", async (req) =>
    clientSide(req, req.params.slug, async (tx, orgId) => ({
      summary: await studioSummary(tx, orgId),
      requests: (
        await requestsQuery(tx)
          .where("r.org_id", "=", orgId)
          .orderBy("r.created_at", "desc")
          .execute()
      ).map(requestOut),
      entries: await entries(tx, orgId),
    })),
  );

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/studio-work", async (req, reply) => {
    const body = z
      .object({
        title: z.string().trim().min(1, "Give it a short title.").max(200),
        details: z.string().trim().max(5000).default(""),
      })
      .parse(req.body);
    const id = await requireVerified(s, req);
    const row = await inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      const r = await tx
        .insertInto("service_requests")
        .values({
          org_id: org.id,
          title: body.title,
          details: body.details,
          requested_by: id.userId,
        })
        .returning("id")
        .executeTakeFirst();
      if (!r) throw new ApiError(403, "not_allowed");
      await sql`SELECT app.write_audit(${org.id}::uuid, 'service_request.created', 'service_requests', ${r.id}, NULL, '{}')`.execute(
        tx,
      );
      return r;
    });
    return reply.status(201).send(row);
  });

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/studio-work/:id/approve",
    async (req) => {
      const requestId = uuid(req.params.id);
      const { signedName } = z
        .object({
          signedName: z.string().trim().min(2, "Type your full name to approve.").max(200),
        })
        .parse(req.body);
      return clientSide(req, req.params.slug, async (tx) => {
        await sql`SELECT app.approve_service_request(${requestId}::uuid, ${signedName})`.execute(
          tx,
        );
        return { approved: true };
      });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/studio-work/:id/cancel",
    async (req) => {
      const requestId = uuid(req.params.id);
      const { reason } = z
        .object({ reason: z.string().trim().max(1000).default("") })
        .parse(req.body ?? {});
      return clientSide(req, req.params.slug, async (tx) => {
        await sql`SELECT app.set_service_request_status(${requestId}::uuid, 'cancelled', ${reason})`.execute(
          tx,
        );
        return { cancelled: true };
      });
    },
  );

  // ---- The studio's side.
  app.get("/api/studio/work", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) =>
      (await requestsQuery(tx).orderBy("r.updated_at", "desc").limit(200).execute()).map(
        requestOut,
      ),
    );
  });

  app.get<{ Params: { slug: string } }>("/api/studio/orgs/:slug/work", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inOrgContext(s, req, id, req.params.slug, async (tx, org) => ({
      summary: await studioSummary(tx, org.id),
      requests: (
        await requestsQuery(tx)
          .where("r.org_id", "=", org.id)
          .orderBy("r.created_at", "desc")
          .execute()
      ).map(requestOut),
      entries: await entries(tx, org.id),
    }));
  });

  app.post<{ Params: { id: string } }>("/api/studio/work/:id/scope", async (req) => {
    const requestId = uuid(req.params.id);
    const body = z
      .object({
        estimateMinutes: z.number().int().min(1).max(100000),
        note: z.string().trim().max(2000).default(""),
      })
      .parse(req.body);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(
      s,
      req,
      id,
      async (tx) =>
        (
          await sql<{
            r: unknown;
          }>`SELECT app.scope_service_request(${requestId}::uuid, ${body.estimateMinutes}::int, ${body.note}) AS r`.execute(
            tx,
          )
        ).rows[0]!.r,
    );
  });

  app.post<{ Params: { id: string } }>("/api/studio/work/:id/status", async (req) => {
    const requestId = uuid(req.params.id);
    const body = z
      .object({
        status: z.enum(["in_progress", "done", "declined"]),
        reason: z.string().trim().max(1000).default(""),
      })
      .parse(req.body);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      await sql`SELECT app.set_service_request_status(${requestId}::uuid, ${body.status}, ${body.reason})`.execute(
        tx,
      );
      return { updated: true };
    });
  });

  app.post<{ Params: { slug: string } }>("/api/studio/orgs/:slug/time", async (req, reply) => {
    const body = z
      .object({
        requestId: z.string().uuid().nullable().default(null),
        minutes: z.number().int().min(1).max(1440),
        workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        description: z.string().trim().min(1, "Say what the time was for.").max(1000),
      })
      .parse(req.body);
    const id = await requireStudioAdmin(s, req);
    const r = await inOrgContext(
      s,
      req,
      id,
      req.params.slug,
      async (tx, org) =>
        (
          await sql<{
            r: unknown;
          }>`SELECT app.log_studio_time(${org.id}::uuid, ${body.requestId}::uuid, ${body.minutes}::int,
          ${body.workDate}::date, ${body.description}) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    return reply.status(201).send(r);
  });

  app.post<{ Params: { id: string } }>("/api/studio/time/:id/void", async (req) => {
    const entryId = uuid(req.params.id);
    const { reason } = z
      .object({ reason: z.string().trim().min(5, "Say why.").max(500) })
      .parse(req.body);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      await sql`SELECT app.void_studio_time(${entryId}::uuid, ${reason})`.execute(tx);
      return { voided: true };
    });
  });
}
