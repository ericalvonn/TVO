import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "@pb/db";
import type { EmailProvider } from "@pb/providers";
import { validateBrand } from "@pb/ui";
import { inOrgContext, inUserContext, requireStudioAdmin, type Services } from "../context.js";
import { ApiError } from "../lib/http.js";
import { auditRow, orgEntitlements } from "./serialize.js";
import * as S from "./schemas.js";
import { BUSINESS_LABELS, NONPROFIT_LABELS } from "@pb/db";
import { sendInvitation } from "./orgs.js";
import type { Config } from "../config.js";

function checkBrand(input: Record<string, string> | undefined) {
  if (!input) return undefined;
  const { brand, issues } = validateBrand(input);
  if (issues.length) {
    throw Object.assign(new ApiError(422, "invalid_input"), { issues });
  }
  return brand as unknown as Record<string, unknown>;
}

export function studioRoutes(
  app: FastifyInstance,
  s: Services & { email: EmailProvider; config: Config },
) {
  app.get("/api/studio/plans", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, (tx) =>
      tx.selectFrom("plans").selectAll().where("active", "=", true).orderBy("sort_order").execute(),
    );
  });

  app.get("/api/studio/orgs", async (req) => {
    const id = await requireStudioAdmin(s, req);
    const rows = await inUserContext(s, req, id, (tx) =>
      tx
        .selectFrom("organizations as o")
        .leftJoin("plans as p", "p.code", "o.plan_code")
        .select((eb) => [
          "o.slug",
          "o.name",
          "o.type",
          "o.status",
          "o.created_at",
          "p.name as plan_name",
          "p.studio_minutes",
          eb
            .selectFrom("memberships as m")
            .whereRef("m.org_id", "=", "o.id")
            .where("m.status", "<>", "removed")
            .where("m.role", "<>", "member")
            .select((e) => e.fn.countAll<string>().as("n"))
            .as("workspace_users"),
          eb
            .selectFrom("memberships as m")
            .whereRef("m.org_id", "=", "o.id")
            .where("m.status", "<>", "removed")
            .where("m.role", "=", "member")
            .select((e) => e.fn.countAll<string>().as("n"))
            .as("portal_users"),
        ])
        .orderBy("o.name")
        .execute(),
    );
    return rows.map((r) => ({
      slug: r.slug,
      name: r.name,
      type: r.type,
      status: r.status,
      createdAt: r.created_at,
      plan: r.plan_name ? { name: r.plan_name, studioMinutes: r.studio_minutes } : null,
      workspaceUsers: Number(r.workspace_users ?? 0),
      portalUsers: Number(r.portal_users ?? 0),
      // Studio hours used, overdue tasks, unpaid invoices and sync errors arrive with Phases 1, 2 and 6.
      health: {
        studioMinutesUsed: null,
        overdueTasks: null,
        unpaidInvoices: null,
        syncErrors: null,
      },
    }));
  });

  const createBody = z.object({
    name: z.string().trim().min(1).max(200),
    slug: S.slug,
    type: S.orgType,
    planCode: z.string().nullable().default(null),
    timezone: S.timezone.default("America/Chicago"),
    labels: S.labels.optional(),
    branding: S.branding.optional(),
    moduleOverrides: S.moduleOverrides.default({}),
    owner: z.object({ email: S.email, name: z.string().trim().max(200).default("") }).optional(),
  });

  app.post("/api/studio/orgs", async (req, reply) => {
    const id = await requireStudioAdmin(s, req);
    const body = createBody.parse(req.body);
    const brand = checkBrand(body.branding);
    const result = await inUserContext(s, req, id, async (tx) => {
      const org = await tx
        .insertInto("organizations")
        .values({
          name: body.name,
          slug: body.slug,
          type: body.type,
          plan_code: body.planCode,
          timezone: body.timezone,
          labels: JSON.stringify({
            ...(body.type === "nonprofit" ? NONPROFIT_LABELS : BUSINESS_LABELS),
            ...body.labels,
          }),
          branding: JSON.stringify(brand ?? {}),
          module_overrides: JSON.stringify(body.moduleOverrides),
          limit_overrides: "{}",
          settings: "{}",
        })
        .returning(["id", "slug", "name"])
        .executeTakeFirstOrThrow();
      await sql`SELECT set_config('app.org_id', ${org.id}, true)`.execute(tx);
      await sql`SELECT app.write_audit(${org.id}::uuid, 'organization.created', 'organizations', ${org.id}, NULL,
        ${JSON.stringify({ name: body.name, type: body.type, plan: body.planCode })}::jsonb)`.execute(
        tx,
      );
      if (body.owner) {
        await sql`SELECT app.invite_member(${org.id}::uuid, ${body.owner.email}, ${body.owner.name}, 'owner')`.execute(
          tx,
        );
      }
      return org;
    });
    if (body.owner)
      await sendInvitation(s, {
        to: body.owner.email,
        orgName: result.name,
        orgSlug: result.slug,
        inviterName: id.name,
        role: "owner",
      });
    return reply.status(201).send(result);
  });

  app.get<{ Params: { slug: string } }>("/api/studio/orgs/:slug", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inOrgContext(s, req, id, req.params.slug, async (tx, ref) => {
      const org = await tx
        .selectFrom("organizations")
        .selectAll()
        .where("id", "=", ref.id)
        .executeTakeFirstOrThrow();
      const members = await tx
        .selectFrom("memberships as m")
        .innerJoin("users as u", "u.id", "m.user_id")
        .select(["m.id", "m.role", "m.status", "u.email", "u.name", "u.two_factor_enabled"])
        .where("m.org_id", "=", ref.id)
        .where("m.status", "<>", "removed")
        .orderBy("m.role")
        .orderBy("u.name")
        .execute();
      const support = await tx
        .selectFrom("support_sessions")
        .select(["id", "reason", "started_at", "expires_at"])
        .where("org_id", "=", ref.id)
        .where("admin_user_id", "=", id.userId)
        .where("ended_at", "is", null)
        .where("expires_at", ">", new Date())
        .orderBy("started_at", "desc")
        .executeTakeFirst();
      const audit = await tx
        .selectFrom("audit_log as a")
        .leftJoin("users as u", "u.id", "a.actor_user_id")
        .select([
          "a.id",
          "a.action",
          "a.actor_kind",
          "u.email as actor_email",
          "a.target_table",
          "a.target_id",
          "a.reason",
          "a.metadata",
          "a.created_at",
        ])
        .where("a.org_id", "=", ref.id)
        .orderBy("a.id", "desc")
        .limit(25)
        .execute();
      return {
        org: {
          slug: org.slug,
          name: org.name,
          type: org.type,
          status: org.status,
          timezone: org.timezone,
          planCode: org.plan_code,
          labels: org.labels,
          branding: org.branding,
          moduleOverrides: org.module_overrides,
          limitOverrides: org.limit_overrides,
          launchedAt: org.launched_at,
          widgetOrigins: (org.settings.widget_origins as string[] | undefined) ?? [],
        },
        ...(await orgEntitlements(tx, org)),
        members: members.map((m) => ({
          id: m.id,
          role: m.role,
          status: m.status,
          email: m.email,
          name: m.name,
          twoFactorEnabled: m.two_factor_enabled,
        })),
        support: support
          ? {
              id: support.id,
              reason: support.reason,
              startedAt: support.started_at,
              expiresAt: support.expires_at,
            }
          : null,
        audit: audit.map(auditRow),
      };
    });
  });

  const patchBody = z
    .object({
      name: z.string().trim().min(1).max(200),
      planCode: z.string().nullable(),
      status: z.enum(["onboarding", "active", "paused", "archived"]),
      timezone: S.timezone,
      labels: S.labels,
      branding: S.branding,
      moduleOverrides: S.moduleOverrides,
      limitOverrides: S.limitOverrides,
      /** When the client goes live; the monthly studio allowance starts here. */
      launchedAt: z.coerce.date().nullable(),
      /** Websites allowed to embed this organization's widgets. */
      widgetOrigins: z
        .array(
          z
            .string()
            .url()
            .transform((u) => new URL(u).origin),
        )
        .max(10),
    })
    .partial()
    .strict();

  app.patch<{ Params: { slug: string } }>("/api/studio/orgs/:slug", async (req) => {
    const id = await requireStudioAdmin(s, req);
    const body = patchBody.parse(req.body);
    const brand = checkBrand(body.branding);
    return inOrgContext(s, req, id, req.params.slug, async (tx, ref) => {
      const before = await tx
        .selectFrom("organizations")
        .selectAll()
        .where("id", "=", ref.id)
        .executeTakeFirstOrThrow();
      const set: Record<string, unknown> = {};
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      const field = (key: string, col: keyof typeof before, value: unknown, json = false) => {
        if (value === undefined) return;
        set[col] = json ? JSON.stringify(value) : value;
        changes[key] = { from: before[col], to: value };
      };
      field("name", "name", body.name);
      // With a subscription, the plan follows it (and is billed); change it there.
      if (body.planCode !== undefined && body.planCode !== before.plan_code) {
        const live = await tx
          .selectFrom("subscriptions")
          .select("id")
          .where("org_id", "=", ref.id)
          .where("status", "in", ["active", "cancelled"])
          .executeTakeFirst();
        if (live) throw new ApiError(409, "plan_follows_subscription");
      }
      field("planCode", "plan_code", body.planCode);
      field("status", "status", body.status);
      field("timezone", "timezone", body.timezone);
      field("labels", "labels", body.labels && { ...before.labels, ...body.labels }, true);
      field("branding", "branding", brand, true);
      field("moduleOverrides", "module_overrides", body.moduleOverrides, true);
      field("limitOverrides", "limit_overrides", body.limitOverrides, true);
      field("launchedAt", "launched_at", body.launchedAt);
      if (body.widgetOrigins)
        field(
          "widgetOrigins",
          "settings",
          { ...before.settings, widget_origins: [...new Set(body.widgetOrigins)] },
          true,
        );
      if (!Object.keys(set).length) return { updated: false };
      await tx.updateTable("organizations").set(set).where("id", "=", ref.id).execute();
      await sql`SELECT app.write_audit(${ref.id}::uuid, 'organization.updated', 'organizations', ${ref.id}, NULL,
        ${JSON.stringify({ changes })}::jsonb)`.execute(tx);
      return { updated: true, changed: Object.keys(changes) };
    });
  });

  app.get<{ Querystring: { limit?: string; before?: string } }>(
    "/api/studio/audit",
    async (req) => {
      const id = await requireStudioAdmin(s, req);
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 200);
      const rows = await inUserContext(s, req, id, (tx) => {
        let q = tx
          .selectFrom("audit_log as a")
          .leftJoin("users as u", "u.id", "a.actor_user_id")
          .leftJoin("organizations as o", "o.id", "a.org_id")
          .select([
            "a.id",
            "a.action",
            "a.actor_kind",
            "u.email as actor_email",
            "o.slug as org_slug",
            "a.target_table",
            "a.target_id",
            "a.reason",
            "a.metadata",
            "a.created_at",
          ])
          .orderBy("a.id", "desc")
          .limit(limit);
        if (req.query.before && /^\d+$/.test(req.query.before))
          q = q.where("a.id", "<", req.query.before);
        return q.execute();
      });
      return rows.map(auditRow);
    },
  );

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/support-sessions", async (req, reply) => {
    const id = await requireStudioAdmin(s, req);
    const body = z
      .object({ reason: S.reason, minutes: z.number().int().min(5).max(480).default(60) })
      .parse(req.body);
    const sessionId = await inOrgContext(
      s,
      req,
      id,
      req.params.slug,
      async (tx, ref) =>
        (
          await sql<{
            id: string;
          }>`SELECT app.start_support_session(${ref.id}::uuid, ${body.reason}, ${body.minutes}::int) AS id`.execute(
            tx,
          )
        ).rows[0]!.id,
    );
    return reply.status(201).send({ id: sessionId });
  });

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/support-sessions/:id/end",
    async (req) => {
      const id = await requireStudioAdmin(s, req);
      const sessionId = z.string().uuid().parse(req.params.id);
      await inOrgContext(s, req, id, req.params.slug, (tx) =>
        sql`SELECT app.end_support_session(${sessionId}::uuid)`.execute(tx),
      );
      return { ended: true };
    },
  );
}
