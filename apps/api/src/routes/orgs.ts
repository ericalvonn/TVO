import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql, type MemberRole, type Tx } from "@pb/db";
import type { EmailProvider } from "@pb/providers";
import {
  inOrgContext,
  requireVerified,
  type Identity,
  type OrgRef,
  type Services,
} from "../context.js";
import { ApiError } from "../lib/http.js";
import { invitationEmail, tempPasswordEmail } from "../auth/emails.js";
import type { Config } from "../config.js";
import { TEMP_DAYS } from "../auth/passwords.js";
import { auditRow, orgEntitlements } from "./serialize.js";
import * as S from "./schemas.js";

type Deps = Services & { email: EmailProvider; config: Config };

const signInPage = (s: Deps, slug: string, role: MemberRole) =>
  role === "member"
    ? `${s.domains.base(slug)}/${slug}/sign-in`
    : `${s.config.DASHBOARD_URL.replace(/\/$/, "")}/sign-in`;

/** Emails one person a temporary password that replaces the one they had. The database decides who may. */
export async function sendTempPassword(s: Deps, tx: Tx, slug: string, membershipId: string) {
  const who = (
    await sql<{
      r: { userId: string; email: string; name: string; role: MemberRole };
    }>`SELECT app.temp_password_for(${membershipId}::uuid) AS r`.execute(tx)
  ).rows[0]!.r;
  return async () => {
    await s.email.send({
      ...tempPasswordEmail({
        to: who.email,
        name: who.name,
        signInUrl: signInPage(s, slug, who.role),
        tempPassword: await s.passwords.replaceWithTemp(who.userId),
        tempDays: TEMP_DAYS,
      }),
      from: s.config.EMAIL_FROM,
    });
    return { sentTo: who.email };
  };
}

export async function sendInvitation(
  s: Deps,
  o: { to: string; orgName: string; orgSlug: string; inviterName: string; role: MemberRole },
) {
  const portal = o.role === "member";
  const signInUrl = signInPage(s, o.orgSlug, o.role);
  await s.email.send({
    ...invitationEmail({
      to: o.to,
      orgName: o.orgName,
      inviterName: o.inviterName,
      signInUrl,
      portal,
      tempPassword: await s.passwords.issueTemp(o.to),
      tempDays: TEMP_DAYS,
    }),
    from: s.config.EMAIL_FROM,
  });
}

/** Owners and managers manage people; studio admins may too. */
function canManagePeople(id: Identity, org: OrgRef) {
  return id.isStudioAdmin || org.role === "owner" || org.role === "manager";
}

export function orgRoutes(app: FastifyInstance, s: Deps) {
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug", async (req) => {
    const id = await requireVerified(s, req);
    return inOrgContext(s, req, id, req.params.slug, async (tx, ref) => {
      if (!ref.role && !id.isStudioAdmin) throw new ApiError(404, "not_found");
      const org = await tx
        .selectFrom("organizations")
        .selectAll()
        .where("id", "=", ref.id)
        .executeTakeFirstOrThrow();
      const support = id.isStudioAdmin
        ? ((
            await sql<{
              id: string | null;
            }>`SELECT app.current_support_session_id(${ref.id}::uuid) AS id`.execute(tx)
          ).rows[0]?.id ?? null)
        : null;
      return {
        org: {
          slug: org.slug,
          name: org.name,
          type: org.type,
          status: org.status,
          timezone: org.timezone,
          labels: org.labels,
          branding: org.branding,
        },
        ...(await orgEntitlements(tx, org)),
        /** Whether its website can be changed from the dashboard. */
        website:
          (
            await tx
              .selectFrom("sites")
              .select("is_on")
              .where("org_id", "=", ref.id)
              .executeTakeFirst()
          )?.is_on ?? false,
        myRole: ref.role,
        supportSessionId: support,
      };
    });
  });

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/members", async (req) => {
    const id = await requireVerified(s, req);
    return inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      if (!canManagePeople(id, org)) throw new ApiError(403, "not_allowed");
      const rows = await tx
        .selectFrom("memberships as m")
        .innerJoin("users as u", "u.id", "m.user_id")
        .select([
          "m.id",
          "m.role",
          "m.status",
          "m.created_at",
          "u.email",
          "u.name",
          "u.two_factor_enabled",
        ])
        .where("m.org_id", "=", org.id)
        .where("m.status", "<>", "removed")
        .orderBy("u.name")
        .execute();
      return rows.map((m) => ({
        id: m.id,
        role: m.role,
        status: m.status,
        email: m.email,
        name: m.name,
        twoFactorEnabled: m.two_factor_enabled,
        addedAt: m.created_at,
      }));
    });
  });

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/members", async (req, reply) => {
    const id = await requireVerified(s, req);
    const body = z
      .object({ email: S.email, name: z.string().trim().max(200).default(""), role: S.role })
      .parse(req.body);
    const result = await inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      const row = (
        await sql<{
          id: string;
        }>`SELECT app.invite_member(${org.id}::uuid, ${body.email}, ${body.name}, ${body.role}::member_role) AS id`.execute(
          tx,
        )
      ).rows[0]!;
      return { id: row.id, org };
    });
    await sendInvitation(s, {
      to: body.email,
      orgName: result.org.name,
      orgSlug: result.org.slug,
      inviterName: id.name,
      role: body.role,
    });
    return reply.status(201).send({ id: result.id });
  });

  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/members/:id",
    async (req) => {
      const id = await requireVerified(s, req);
      const membershipId = z.string().uuid().parse(req.params.id);
      const { role } = z.object({ role: S.role }).parse(req.body);
      await inOrgContext(s, req, id, req.params.slug, (tx) =>
        sql`SELECT app.change_member_role(${membershipId}::uuid, ${role}::member_role)`.execute(tx),
      );
      return { updated: true };
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/members/:id/temp-password",
    async (req) => {
      const id = await requireVerified(s, req);
      const membershipId = z.string().uuid().parse(req.params.id);
      const send = await inOrgContext(s, req, id, req.params.slug, (tx) =>
        sendTempPassword(s, tx, req.params.slug, membershipId),
      );
      return send();
    },
  );

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/members/:id",
    async (req) => {
      const id = await requireVerified(s, req);
      const membershipId = z.string().uuid().parse(req.params.id);
      await inOrgContext(s, req, id, req.params.slug, (tx) =>
        sql`SELECT app.remove_member(${membershipId}::uuid)`.execute(tx),
      );
      return { removed: true };
    },
  );

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/audit", async (req) => {
    const id = await requireVerified(s, req);
    return inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      if (!id.isStudioAdmin && org.role !== "owner") throw new ApiError(403, "not_allowed");
      const rows = await tx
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
        .where("a.org_id", "=", org.id)
        .orderBy("a.id", "desc")
        .limit(100)
        .execute();
      return rows.map(auditRow);
    });
  });
}
