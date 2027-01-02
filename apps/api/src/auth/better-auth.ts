import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { magicLink } from "better-auth/plugins/magic-link";
import type pg from "pg";
import type { EmailProvider } from "@pb/providers";
import { trustedOrigins, type Config } from "../config.js";
import { signInLink, type PortalDomains } from "../lib/portal-domains.js";
import { magicLinkEmail, resetPasswordEmail } from "./emails.js";
import { MAX_PASSWORD, MIN_PASSWORD, passwordProblem, type PasswordService } from "./passwords.js";

export interface AuthDeps {
  config: Config;
  authPool: pg.Pool;
  email: EmailProvider;
  /** Clients' own portal addresses, once verified. */
  domains: PortalDomains;
  passwords: PasswordService;
  /** Sign-in request limits; tests lower them to prove they work. */
  rateLimit?: { window: number; max: number; magicLinkMax: number };
}

/**
 * Better Auth handles passwords, magic links, sessions and sign-in rate limits.
 * Sign-up is off: people get accounts only by invitation, with a temporary
 * password (see passwords.ts). Two-factor step-up is ours (see two-factor.ts)
 * because Better Auth's plugin only challenges password sign-ins.
 */
export function createAuth({ config, authPool, email, domains, passwords, rateLimit }: AuthDeps) {
  const origins = trustedOrigins(config);
  const limits = rateLimit ?? { window: 60, max: 100, magicLinkMax: 5 };

  const ownAllowed = async (slug: string | null, to: string) =>
    !!slug &&
    (
      await authPool.query<{ ok: boolean }>("SELECT app.portal_sign_in_allowed($1, $2) AS ok", [
        slug,
        to,
      ])
    ).rows[0]!.ok;
  const moved = async (url: string, origin: string | null, to: string) => {
    const slug = origin ? domains.slugOf(origin) : null;
    return signInLink(url, origin, {
      ours: origins,
      portalUrl: config.PORTAL_URL,
      slugOf: (o) => domains.slugOf(o),
      ownAllowed: await ownAllowed(slug, to),
    });
  };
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
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, url, token }, request) {
        const who = await active(user.email);
        if (!who) return;
        // The link opens our page in the app they asked from. The code sits after
        // the #, so it never reaches a server log.
        const link = new URL(
          await moved(url, request?.headers.get("origin") ?? null, user.email),
        ).searchParams.get("callbackURL");
        const page = new URL(link || "/reset-password", config.DASHBOARD_URL);
        page.hash = `token=${token}`;
        await email.send({
          ...resetPasswordEmail({ to: user.email, name: who.name, url: page.toString() }),
          from: config.EMAIL_FROM,
        });
      },
      async onPasswordReset({ user }) {
        await passwords.settled(user.id);
        await authPool.query(
          "SELECT app.write_auth_audit($1, 'auth.password_reset', '{}', NULL, NULL)",
          [user.id],
        );
      },
    },
    // Nobody signs up, and a password changes only by creating the first one or by an emailed link.
    disabledPaths: ["/sign-up/email", "/change-password", "/verify-password", "/set-password"],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/reset-password" && typeof ctx.body?.newPassword === "string") {
          const problem = passwordProblem(ctx.body.newPassword);
          if (problem)
            throw new APIError("BAD_REQUEST", { code: "WEAK_PASSWORD", message: problem });
        }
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
      // Codes in emailed links are stored as fingerprints, so reading the table gives nobody a way in.
      storeIdentifier: { default: "plain", overrides: { "reset-password": "hashed" } },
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
        "/sign-in/magic-link": { window: 60, max: limits.magicLinkMax },
        "/request-password-reset": { window: 60, max: limits.magicLinkMax },
        "/sign-in/email": { window: 60, max: limits.magicLinkMax * 2 },
        "/reset-password": { window: 60, max: limits.magicLinkMax * 2 },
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
    plugins: [
      magicLink({
        disableSignUp: true,
        expiresIn: 15 * 60,
        storeToken: "hashed",
        async sendMagicLink({ email: to, url }, ctx) {
          // Send only to active accounts. The response is the same either
          // way, so the form never reveals who has an account.
          const who = await active(to);
          if (!who) return;
          // Send people back to the app they asked from (dashboard or portal).
          const link = await moved(url, ctx?.request?.headers.get("origin") ?? null, to);
          await email.send({
            ...magicLinkEmail({ to, name: who.name, url: link }),
            from: config.EMAIL_FROM,
          });
        },
      }),
    ],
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
