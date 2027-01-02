import { z } from "zod";

const list = z
  .string()
  .optional()
  .transform((v) =>
    v
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  );

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_DATABASE_URL: z.string().url(),
  AUTH_DATABASE_URL: z.string().url(),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters."),
  /** Where people sign in to the workspace. Magic links default to this origin. */
  DASHBOARD_URL: z.string().url(),
  PORTAL_URL: z.string().url(),
  /** Extra origins allowed to use sign-in (client portal subdomains). */
  TRUSTED_ORIGINS: list,
  /** "keyId:base64key,..." — the first key encrypts; all keys decrypt. */
  ENCRYPTION_KEYS: z.string().min(1),
  EMAIL_FROM: z.string().default("Proof & Batter <hello@proofandbatter.example>"),
  /**
   * Inbound replies: each thread's Reply-To is reply+<key>@REPLY_DOMAIN, a domain
   * whose mail the provider receives. Unset: replies go to the org's own address.
   */
  REPLY_DOMAIN: z
    .string()
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i)
    .optional(),
  /** The email provider's webhook signing secret (Resend: "whsec_..."). Unset: webhooks are refused. */
  RESEND_WEBHOOK_SECRET: z.string().min(10).optional(),
  /** Pause between campaign emails, to stay under the provider's rate limit. */
  EMAIL_SEND_INTERVAL_MS: z.coerce.number().int().min(0).max(10_000).default(0),
  /** The studio's own organization: its widget origins may embed the public diagnostic. */
  STUDIO_SLUG: z.string().default("proof-and-batter"),
  // The API's own public address, e.g. https://api.example.com: texting delivery
  // reports go to ${API_PUBLIC_URL}/api/webhooks/sms, and Twilio signs that URL.
  API_PUBLIC_URL: z.string().url().optional(),
  /** Who gets alert emails when something breaks. Unset: every studio admin. */
  ALERT_EMAILS: list,
  /** Proof & Batter's privacy policy and terms, hosted on its own site. Linked in every app's footer. */
  PRIVACY_URL: z.string().url().optional(),
  TERMS_URL: z.string().url().optional(),
  /** Most roadmap drafts a day; past it the studio drafts by hand. Caps the AI bill. */
  ROADMAP_DAILY_LIMIT: z.coerce.number().int().min(0).max(10_000).default(50),
  /** Most receipts read automatically for one organization in a day; past it, people type them in. */
  RECEIPT_DAILY_LIMIT: z.coerce.number().int().min(0).max(10_000).default(100),
  /** Trust X-Forwarded-For from Railway's proxy. */
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`The API is not configured correctly:\n${lines.join("\n")}`);
  }
  return parsed.data;
}

export function trustedOrigins(config: Config): string[] {
  const origins = [config.DASHBOARD_URL, config.PORTAL_URL, ...config.TRUSTED_ORIGINS].map(
    (u) => new URL(u).origin,
  );
  return [...new Set(origins)];
}
