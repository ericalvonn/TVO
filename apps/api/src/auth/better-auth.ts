import { betterAuth } from "better-auth";
import { magicLink } from "better-auth/plugins/magic-link";
import type pg from "pg";
import type { EmailProvider } from "@pb/providers";
import { trustedOrigins, type Config } from "../config.js";
import { signInLink, type PortalDomains } from "../lib/portal-domains.js";
import { magicLinkEmail } from "./emails.js";

export interface AuthDeps {
  config: Config;
  authPool: pg.Pool;
  email: EmailProvider;
  /** Clients' own portal addresses, once verified. */
  domains: PortalDomains;
  /** Sign-in request limits; tests lower them to prove they work. */
  rateLimit?: { window: number; max: number; magicLinkMax: number };
}

/**
 * Better Auth handles magic links, sessions and sign-in rate limits. Sign-up
 * is off: people get accounts only by invitation. Two-factor step-up is ours
 * (see two-factor.ts) because Better Auth's plugin only challenges password
 * sign-ins.
 */
export function createAuth({ config, authPool, email, domains, rateLimit }: AuthDeps) {
  const origins = trustedOrigins(config);
  const limits = rateLimit ?? { window: 60, max: 100, magicLinkMax: 5 };

  return betterAuth({
    appName: "Proof & Batter",
    baseURL: new URL(config.DASHBOARD_URL).origin,
    basePath: "/api/auth",
    secret: config.AUTH_SECRET,
    database: authPool,
    trustedOrigins: () => [...origins, ...domains.origins()],
    emailAndPassword: { enabled: false },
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
      customRules: { "/sign-in/magic-link": { window: 60, max: limits.magicLinkMax } },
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
    plugins: [
      magicLink({
        disableSignUp: true,
        expiresIn: 15 * 60,
        storeToken: "hashed",
        async sendMagicLink({ email: to, url }, ctx) {
          // Send only to active accounts. The response is the same either
          // way, so the form never reveals who has an account.
          const { rows } = await authPool.query<{ name: string; disabled_at: Date | null }>(
            "SELECT name, disabled_at FROM users WHERE email = $1",
            [to],
          );
          if (!rows[0] || rows[0].disabled_at) return;

          // Send people back to the app they asked from (dashboard or portal).
          const origin = ctx?.request?.headers.get("origin");
          const slug = origin ? domains.slugOf(origin) : null;
          const ownAllowed =
            !!slug &&
            (
              await authPool.query<{ ok: boolean }>(
                "SELECT app.portal_sign_in_allowed($1, $2) AS ok",
                [slug, to],
              )
            ).rows[0]!.ok;
          const link = signInLink(url, origin ?? null, {
            ours: origins,
            portalUrl: config.PORTAL_URL,
            slugOf: (o) => domains.slugOf(o),
            ownAllowed,
          });
          await email.send({
            ...magicLinkEmail({ to, name: rows[0].name, url: link }),
            from: config.EMAIL_FROM,
          });
        },
      }),
    ],
    databaseHooks: {
      session: {
        create: {
          async after(session) {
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
