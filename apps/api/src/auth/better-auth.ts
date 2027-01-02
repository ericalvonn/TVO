import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type pg from "pg";
import { trustedOrigins, type Config } from "../config.js";
import type { PortalDomains } from "../lib/portal-domains.js";
import { MAX_PASSWORD, MIN_PASSWORD, type PasswordService } from "./passwords.js";

export interface AuthDeps {
  config: Config;
  authPool: pg.Pool;
  /** Clients' own portal addresses, once verified. */
  domains: PortalDomains;
  passwords: PasswordService;
  /** Sign-in request limits; tests lower them to prove they work. */
  rateLimit?: { window: number; max: number; tries: number };
}

/**
 * Better Auth handles passwords, sessions and sign-in rate limits.
 * Sign-up is off: people get accounts only by invitation, with a temporary
 * password (see passwords.ts). Two-factor step-up is ours (see two-factor.ts)
 * because Better Auth's plugin only challenges password sign-ins.
 */
export function createAuth({ config, authPool, domains, passwords, rateLimit }: AuthDeps) {
  const origins = trustedOrigins(config);
  const limits = rateLimit ?? { window: 60, max: 100, tries: 10 };

  const ownAllowed = async (slug: string | null, to: string) =>
    !!slug &&
    (
      await authPool.query<{ ok: boolean }>("SELECT app.portal_sign_in_allowed($1, $2) AS ok", [
        slug,
        to,
      ])
    ).rows[0]!.ok;
  const active = async (to: string) =>
    (
      await authPool.query<{ name: string }>(
        "SELECT name FROM users WHERE email = $1 AND disabled_at IS NULL",
        [to],
      )
    ).rows[0];
  const wrong = () =>
    new APIError("UNAUTHORIZED", {
      code: "INVALID_EMAIL_OR_PASSWORD",
      message: "Invalid email or password",
    });

  return betterAuth({
    appName: "Proof & Batter",
    baseURL: new URL(config.DASHBOARD_URL).origin,
    basePath: "/api/auth",
    secret: config.AUTH_SECRET,
    database: authPool,
    trustedOrigins: () => [...origins, ...domains.origins()],
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD,
      maxPasswordLength: MAX_PASSWORD,
    },
    // Nobody signs up. A password changes only by creating your own after a temporary one.
    disabledPaths: [
      "/sign-up/email",
      "/change-password",
      "/verify-password",
      "/set-password",
      "/request-password-reset",
      "/reset-password",
      "/reset-password/:token",
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/email" || typeof ctx.body?.email !== "string") return;
        const to = ctx.body.email.trim().toLowerCase();
        if ((await passwords.beforeTry(to)) === "too_many")
          throw new APIError("TOO_MANY_REQUESTS", {
            code: "TOO_MANY_TRIES",
            message: "Too many tries",
          });
        if (!(await active(to))) throw wrong();
        // At a client's own address, only people who belong to that client alone.
        const origin = ctx.headers?.get("origin");
        const slug = origin ? domains.slugOf(origin) : null;
        if (slug && !(await ownAllowed(slug, to))) throw wrong();
      }),
    },
    user: {
      modelName: "users",
      fields: { emailVerified: "email_verified", createdAt: "created_at", updatedAt: "updated_at" },
      changeEmail: { enabled: false },
      deleteUser: { enabled: false },
    },
    session: {
      modelName: "sessions",
      fields: {
        expiresAt: "expires_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
        userId: "user_id",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      // Every request reads the session from the database, so signing out,
      // disabling a user or a two-factor step-up takes effect at once.
      cookieCache: { enabled: false },
    },
    account: {
      modelName: "accounts",
      fields: {
        accountId: "account_id",
        providerId: "provider_id",
        userId: "user_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    verification: {
      modelName: "verifications",
      fields: { expiresAt: "expires_at", createdAt: "created_at", updatedAt: "updated_at" },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "rate_limits",
      fields: { lastRequest: "last_request" },
      window: limits.window,
      max: limits.max,
      customRules: {
        "/sign-in/email": { window: 60, max: limits.tries },
      },
    },
    advanced: {
      // Better Auth skips origin checks when it detects a test runner. Keep
      // them on everywhere so tests exercise production behaviour.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      cookiePrefix: "pb",
      useSecureCookies: config.NODE_ENV === "production",
      database: { generateId: "uuid" },
      ipAddress: { ipAddressHeaders: config.TRUST_PROXY ? ["x-forwarded-for"] : [] },
    },
    databaseHooks: {
      session: {
        create: {
          async after(session) {
            await passwords.signedIn(session.userId);
            await authPool.query("SELECT app.activate_memberships($1)", [session.userId]);
            await authPool.query(
              "SELECT app.write_auth_audit($1, 'auth.signed_in', '{}', $2, $3)",
              [session.userId, session.ipAddress ?? null, session.userAgent ?? null],
            );
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
