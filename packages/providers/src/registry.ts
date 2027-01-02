import {
  ConsoleEmailProvider,
  MemoryEmailProvider,
  StagingEmailFilter,
  type EmailProvider,
} from "./email.js";
import { ResendEmailProvider } from "./resend.js";
import {
  DisabledSmsProvider,
  MemorySmsProvider,
  TwilioSmsProvider,
  type SmsProvider,
} from "./sms.js";
import {
  MemoryPaymentsProvider,
  StripePaymentsProvider,
  type PaymentsProvider,
} from "./payments.js";
import {
  LocalDiskStorageProvider,
  MemoryStorageProvider,
  type StorageProvider,
} from "./storage.js";
import { S3StorageProvider } from "./s3.js";
import {
  GoogleCalendarProvider,
  MemoryCalendarProvider,
  MicrosoftCalendarProvider,
  type CalendarProvider,
} from "./calendar.js";
import { ClaudeRoadmapDrafter, TestRoadmapDrafter, type RoadmapDrafter } from "./roadmap.js";
import { ClaudeReceiptReader, TestReceiptReader, type ReceiptReader } from "./receipts.js";
import { ClaudeResponseDrafter, TestResponseDrafter, type ResponseDrafter } from "./responses.js";

export interface Providers {
  email: EmailProvider;
  sms: SmsProvider;
  payments: PaymentsProvider;
  storage: StorageProvider;
  /** The calendars people can connect, in the order the connect buttons show. */
  calendars: CalendarProvider[];
  /** Drafts roadmap items for studio review; null when drafting is off (the studio writes them). */
  roadmap: RoadmapDrafter | null;
  /** Drafts grant and bid answers from the vault; null when drafting is off. */
  responses: ResponseDrafter | null;
  /** Reads receipts into draft expenses; null when people type them in. */
  receipts: ReceiptReader | null;
}

/**
 * Picks adapters from the environment. In production the email and storage
 * providers must be real ones; it refuses to start rather than use a fake.
 */
export function createProviders(env: Record<string, string | undefined> = process.env): Providers {
  const kind = env.EMAIL_PROVIDER ?? (env.NODE_ENV === "test" ? "memory" : "console");
  if (env.NODE_ENV === "production" && (kind === "memory" || kind === "console")) {
    throw new Error(
      "No production email provider is configured. Set EMAIL_PROVIDER=resend with RESEND_API_KEY and EMAIL_FROM.",
    );
  }
  const base =
    kind === "memory"
      ? new MemoryEmailProvider()
      : kind === "console"
        ? new ConsoleEmailProvider()
        : kind === "resend"
          ? resendFrom(env)
          : unknown("EMAIL_PROVIDER", kind);
  const email = stagingEmail(env, base);
  return {
    email,
    sms: smsFrom(env),
    payments: paymentsFrom(env),
    storage: storageFrom(env),
    calendars: createCalendars(env),
    roadmap: createRoadmapDrafter(env),
    responses: createResponseDrafter(env),
    receipts: createReceiptReader(env),
  };
}

/**
 * PB_ENVIRONMENT names a deployed copy: unset or "production" for the real one,
 * "staging" for the test copy, where email reaches only the domains in
 * STAGING_EMAIL_DOMAINS (default theproofandbatter.com).
 */
export function stagingEmail(
  env: Record<string, string | undefined>,
  email: EmailProvider,
): EmailProvider {
  const where = env.PB_ENVIRONMENT;
  if (!where || where === "production") return email;
  if (where !== "staging") return unknown("PB_ENVIRONMENT", where);
  const domains = (env.STAGING_EMAIL_DOMAINS ?? "theproofandbatter.com").split(",");
  return new StagingEmailFilter(email, domains);
}

function resendFrom(env: Record<string, string | undefined>) {
  if (!env.RESEND_API_KEY) throw new Error("EMAIL_PROVIDER=resend needs RESEND_API_KEY.");
  if (!env.EMAIL_FROM)
    throw new Error("EMAIL_PROVIDER=resend needs EMAIL_FROM (a verified sending address).");
  return new ResendEmailProvider({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM });
}

/**
 * Twilio when SMS_PROVIDER=twilio (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN). The
 * in-memory provider is for tests and development; production without one
 * fails each text rather than drop it.
 */
export function smsFrom(env: Record<string, string | undefined>): SmsProvider {
  const kind = env.SMS_PROVIDER ?? (env.NODE_ENV === "production" ? "none" : "memory");
  if (kind === "memory") {
    if (env.NODE_ENV === "production")
      throw new Error("The test texting provider cannot be used in production.");
    return new MemorySmsProvider();
  }
  if (kind === "none") return new DisabledSmsProvider();
  if (kind === "twilio") {
    if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN)
      throw new Error("SMS_PROVIDER=twilio needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN.");
    return new TwilioSmsProvider({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
    });
  }
  return unknown("SMS_PROVIDER", kind);
}

/**
 * Stripe when PAYMENTS_PROVIDER=stripe (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET:
 * one secret, or the platform and Connect endpoint secrets separated by a comma).
 * The in-memory processor is for tests and development only.
 */
export function paymentsFrom(env: Record<string, string | undefined>): PaymentsProvider {
  const kind = env.PAYMENTS_PROVIDER ?? (env.NODE_ENV === "production" ? "stripe" : "memory");
  if (kind === "memory") {
    if (env.NODE_ENV === "production")
      throw new Error("The test payment processor cannot be used in production.");
    // In development the API serves a stand-in checkout page, reached through the dashboard's /api proxy.
    return new MemoryPaymentsProvider(
      env.NODE_ENV === "development" && env.DASHBOARD_URL
        ? { pageBase: `${env.DASHBOARD_URL.replace(/\/$/, "")}/api/dev/pay` }
        : {},
    );
  }
  if (kind === "stripe") {
    if (!env.STRIPE_SECRET_KEY)
      throw new Error("PAYMENTS_PROVIDER=stripe needs STRIPE_SECRET_KEY.");
    const secrets = (env.STRIPE_WEBHOOK_SECRET ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!secrets.length) throw new Error("PAYMENTS_PROVIDER=stripe needs STRIPE_WEBHOOK_SECRET.");
    return new StripePaymentsProvider({
      secretKey: env.STRIPE_SECRET_KEY,
      webhookSecrets: secrets,
    });
  }
  return unknown("PAYMENTS_PROVIDER", kind);
}

export function storageFrom(env: Record<string, string | undefined>): StorageProvider {
  const kind = env.STORAGE_PROVIDER ?? (env.NODE_ENV === "test" ? "memory" : "local-disk");
  if (env.NODE_ENV === "production" && (kind === "memory" || kind === "local-disk")) {
    throw new Error(
      "No production file storage is configured. Set STORAGE_PROVIDER=s3 with S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY.",
    );
  }
  if (kind === "s3") {
    const need = ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
    const missing = need.filter((k) => !env[k]);
    if (missing.length) throw new Error(`STORAGE_PROVIDER=s3 needs ${missing.join(", ")}.`);
    return new S3StorageProvider({
      endpoint: env.S3_ENDPOINT!,
      region: env.S3_REGION || "auto",
      bucket: env.S3_BUCKET!,
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
      pathStyle: env.S3_PATH_STYLE !== "false",
    });
  }
  if (kind === "memory") return new MemoryStorageProvider(env.STORAGE_SIGNING_SECRET);
  if (kind === "local-disk")
    return new LocalDiskStorageProvider(
      env.STORAGE_DIR ?? ".storage",
      env.STORAGE_SIGNING_SECRET ?? "dev-storage-signing-secret",
    );
  return unknown("STORAGE_PROVIDER", kind);
}

/**
 * Google and Microsoft join when their app registrations are configured. The
 * test calendar is on outside production unless CALENDAR_TEST=off.
 */
export function createCalendars(env: Record<string, string | undefined>): CalendarProvider[] {
  const out: CalendarProvider[] = [];
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)
    out.push(
      new GoogleCalendarProvider({
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
      }),
    );
  if (env.MS_CLIENT_ID && env.MS_CLIENT_SECRET)
    out.push(
      new MicrosoftCalendarProvider({
        clientId: env.MS_CLIENT_ID,
        clientSecret: env.MS_CLIENT_SECRET,
      }),
    );
  const test = env.CALENDAR_TEST ?? (env.NODE_ENV === "production" ? "off" : "on");
  if (test === "on") {
    if (env.NODE_ENV === "production")
      throw new Error("The test calendar cannot be turned on in production.");
    out.push(new MemoryCalendarProvider());
  }
  return out;
}

/**
 * Claude when ANTHROPIC_API_KEY is set. Without a key, the test drafter
 * stands in outside production; in production drafting is simply off.
 */
export function createRoadmapDrafter(
  env: Record<string, string | undefined>,
): RoadmapDrafter | null {
  const kind =
    env.ROADMAP_DRAFTER ??
    (env.ANTHROPIC_API_KEY ? "claude" : env.NODE_ENV === "production" ? "off" : "test");
  if (kind === "off") return null;
  if (kind === "test") {
    if (env.NODE_ENV === "production")
      throw new Error("The test roadmap drafter cannot be used in production.");
    return new TestRoadmapDrafter();
  }
  if (kind === "claude") {
    if (!env.ANTHROPIC_API_KEY) throw new Error("ROADMAP_DRAFTER=claude needs ANTHROPIC_API_KEY.");
    return new ClaudeRoadmapDrafter({
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.ROADMAP_MODEL || undefined,
    });
  }
  return unknown("ROADMAP_DRAFTER", kind);
}

/** Same rules as the roadmap drafter: RESPONSE_DRAFTER, RESPONSE_MODEL. */
export function createResponseDrafter(
  env: Record<string, string | undefined>,
): ResponseDrafter | null {
  const kind =
    env.RESPONSE_DRAFTER ??
    (env.ANTHROPIC_API_KEY ? "claude" : env.NODE_ENV === "production" ? "off" : "test");
  if (kind === "off") return null;
  if (kind === "test") {
    if (env.NODE_ENV === "production")
      throw new Error("The test response drafter cannot be used in production.");
    return new TestResponseDrafter();
  }
  if (kind === "claude") {
    if (!env.ANTHROPIC_API_KEY) throw new Error("RESPONSE_DRAFTER=claude needs ANTHROPIC_API_KEY.");
    return new ClaudeResponseDrafter({
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.RESPONSE_MODEL || undefined,
    });
  }
  return unknown("RESPONSE_DRAFTER", kind);
}

/**
 * Receipt reading is off in production until RECEIPT_READER=claude, even with a
 * key: it costs per receipt and sends the picture to Claude.
 */
export function createReceiptReader(env: Record<string, string | undefined>): ReceiptReader | null {
  const kind = env.RECEIPT_READER ?? (env.NODE_ENV === "production" ? "off" : "test");
  if (kind === "off") return null;
  if (kind === "test") {
    if (env.NODE_ENV === "production")
      throw new Error("The test receipt reader cannot be used in production.");
    return new TestReceiptReader();
  }
  if (kind === "claude") {
    if (!env.ANTHROPIC_API_KEY) throw new Error("RECEIPT_READER=claude needs ANTHROPIC_API_KEY.");
    return new ClaudeReceiptReader({
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.RECEIPT_MODEL || undefined,
    });
  }
  return unknown("RECEIPT_READER", kind);
}

function unknown(name: string, value: string): never {
  throw new Error(`Unknown ${name}: ${value}`);
}
