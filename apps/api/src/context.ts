import type { FastifyRequest } from "fastify";
import { sql, withContext, type Db, type MemberRole, type Tx } from "@pb/db";
import type { Auth } from "./auth/better-auth.js";
import type { PasswordService } from "./auth/passwords.js";
import type { TwoFactorService, TwoFactorStatus } from "./auth/two-factor.js";
import { ApiError } from "./lib/http.js";
import type { PortalDomains } from "./lib/portal-domains.js";

export interface Identity {
  userId: string;
  sessionId: string;
  email: string;
  name: string;
  isStudioAdmin: boolean;
  twoFactor: TwoFactorStatus;
  /** Still on a temporary password: nothing else works until they create their own. */
  mustCreatePassword: boolean;
}

export interface OrgRef {
  id: string;
  slug: string;
  name: string;
  type: "nonprofit" | "business" | "studio";
  /** The caller's own role here, or null (studio admins acting from outside). */
  role: MemberRole | null;
}

export interface Services {
  db: Db;
  auth: Auth;
  twoFactor: TwoFactorService;
  passwords: PasswordService;
  /** Which address each organization's portal is on. */
  domains: PortalDomains;
}

function webHeaders(req: FastifyRequest): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    h.set(k, Array.isArray(v) ? v.join(", ") : v);
  }
  return h;
}

/** Signed in, whatever is still to do before they can use anything. */
export async function requireUser(s: Services, req: FastifyRequest): Promise<Identity> {
  const session = await s.auth.api.getSession({ headers: webHeaders(req) });
  if (!session) throw new ApiError(401, "not_signed_in");
  const user = await withContext(s.db, { userId: session.user.id }, (tx) =>
    tx
      .selectFrom("users")
      .select(["id", "email", "name", "platform_role", "disabled_at"])
      .where("id", "=", session.user.id)
      .executeTakeFirst(),
  );
  if (!user || user.disabled_at) throw new ApiError(401, "not_signed_in");
  const [twoFactor, mustCreatePassword] = await Promise.all([
    s.twoFactor.status(user.id, session.session.id),
    s.passwords.mustCreate(user.id),
  ]);
  return {
    userId: user.id,
    sessionId: session.session.id,
    email: user.email,
    name: user.name,
    isStudioAdmin: user.platform_role === "studio_admin",
    twoFactor,
    mustCreatePassword,
  };
}

/** Signed in with a password of their own, and two-factor verified if this person's roles require it. */
export async function requireVerified(s: Services, req: FastifyRequest): Promise<Identity> {
  const id = await requireUser(s, req);
  if (id.mustCreatePassword) throw new ApiError(403, "password_needed");
  if (id.twoFactor.required && !id.twoFactor.verified) {
    throw new ApiError(
      403,
      id.twoFactor.enrolled ? "two_factor_required" : "two_factor_setup_required",
    );
  }
  return id;
}

export async function requireStudioAdmin(s: Services, req: FastifyRequest): Promise<Identity> {
  const id = await requireVerified(s, req);
  if (!id.isStudioAdmin) throw new ApiError(403, "not_allowed");
  return id;
}

export function requestMeta(req: FastifyRequest) {
  return {
    ip: req.ip ?? null,
    userAgent: (req.headers["user-agent"] as string | undefined) ?? null,
  };
}

/** Runs `fn` with no organization in context (my orgs, studio lists). */
export function inUserContext<T>(
  s: Services,
  req: FastifyRequest,
  id: Identity,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return withContext(s.db, { userId: id.userId, ...requestMeta(req) }, fn);
}

/**
 * Resolves the organization by slug (visible only to its members and studio
 * admins) and runs `fn` with it in context, in one transaction.
 */
export function inOrgContext<T>(
  s: Services,
  req: FastifyRequest,
  id: Identity,
  slug: string,
  fn: (tx: Tx, org: OrgRef) => Promise<T>,
): Promise<T> {
  return withContext(s.db, { userId: id.userId, ...requestMeta(req) }, async (tx) => {
    const org = await tx
      .selectFrom("organizations as o")
      .leftJoin("memberships as m", (j) =>
        j
          .onRef("m.org_id", "=", "o.id")
          .on("m.user_id", "=", id.userId)
          .on("m.status", "<>", "removed"),
      )
      .select(["o.id", "o.slug", "o.name", "o.type", "m.role"])
      .where("o.slug", "=", slug)
      .executeTakeFirst();
    if (!org) throw new ApiError(404, "not_found");
    await sql`SELECT set_config('app.org_id', ${org.id}, true)`.execute(tx);
    return fn(tx, {
      id: org.id,
      slug: org.slug,
      name: org.name,
      type: org.type,
      role: org.role ?? null,
    });
  });
}
