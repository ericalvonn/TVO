import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import pg from "pg";
import { createPool } from "@pb/db";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  LocalDiskStorageProvider,
  MemoryCalendarProvider,
  MemoryPaymentsProvider,
  MemorySmsProvider,
  MemoryEmailProvider,
  createProviders,
} from "@pb/providers";
import { buildApp, type App, type AppDeps } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { base32Decode, totp } from "../src/lib/totp.js";
import { ADMIN_URL, APP_URL, AUTH_URL } from "./env.js";

export const DASHBOARD = "http://dashboard.test";
export const PORTAL = "http://portal.test";
export const WEBHOOK_SECRET = `whsec_${Buffer.from("test-webhook-signing-secret-0123456789").toString("base64")}`;

export const config = loadConfig({
  NODE_ENV: "test",
  APP_DATABASE_URL: APP_URL,
  AUTH_DATABASE_URL: AUTH_URL,
  AUTH_SECRET: "test-secret-that-is-at-least-32-characters-long",
  DASHBOARD_URL: DASHBOARD,
  PORTAL_URL: PORTAL,
  ENCRYPTION_KEYS: `k1:${randomBytes(32).toString("base64")}`,
  TRUST_PROXY: "true",
  REPLY_DOMAIN: "in.example.test",
  RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET,
});

export interface Harness {
  app: App;
  email: MemoryEmailProvider;
  /** The test calendar people connect in tests. */
  calendar: MemoryCalendarProvider;
  /** The in-memory payment processor; its helpers stand in for the customer paying. */
  payments: MemoryPaymentsProvider;
  /** The in-memory texting provider: texts land in its outbox. */
  sms: MemorySmsProvider;
  admin: pg.Pool;
  clock: { now: number };
  close(): Promise<void>;
}

export async function harness(
  opts: Partial<Pick<AppDeps, "rateLimit" | "report" | "domainLookup">> & {
    /** Adds test-only routes before the server is ready. */
    routes?: (server: App["server"]) => void;
  } = {},
): Promise<Harness> {
  const appPool = createPool(APP_URL, 5);
  const authPool = new pg.Pool({
    connectionString: AUTH_URL,
    max: 5,
    options: "-c search_path=auth,public",
  });
  const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
  // Resetting the database right after closing can cut a connection that is already saying goodbye.
  admin.on("error", () => undefined);
  // Sign-in limits are kept per IP in the database, and every test file reuses
  // the same fake IPs: start each harness with a clean count.
  await admin.query("DELETE FROM auth.rate_limits");
  const providers = {
    ...createProviders({ NODE_ENV: "test" }),
    storage: new LocalDiskStorageProvider(
      mkdtempSync(path.join(tmpdir(), "pb-api-files-")),
      "test-storage-signing-secret",
    ),
  };
  const clock = { now: Date.now() };
  const app = buildApp({
    config,
    appPool,
    authPool,
    providers,
    now: () => clock.now,
    rateLimit: opts.rateLimit ?? { window: 60, max: 10_000, tries: 10_000 },
    report: opts.report,
    // No test asks real DNS.
    domainLookup: opts.domainLookup ?? { txt: async () => null, reaches: async () => false },
  });
  opts.routes?.(app.server);
  await app.server.ready();
  return {
    app,
    admin,
    clock,
    email: providers.email as MemoryEmailProvider,
    calendar: providers.calendars.find((c) => c.name === "memory") as MemoryCalendarProvider,
    payments: providers.payments as MemoryPaymentsProvider,
    sms: providers.sms as MemorySmsProvider,
    async close() {
      await app.server.close();
      await Promise.all([appPool.end(), authPool.end(), admin.end()]);
    },
  };
}

/** Everyone's own password in tests. */
export const PASSWORD = "copper kettle harbor moss";
let ownHash: Promise<string> | undefined;

let ipCounter = 0;

/** A browser: keeps cookies, sends the Origin header the way a real page would. */
export class Browser {
  cookies = new Map<string, string>();
  readonly ip = `10.0.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;
  constructor(
    private readonly h: Harness,
    readonly origin = DASHBOARD,
  ) {}

  get cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async request(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" | "OPTIONS",
    url: string,
    body?: unknown,
    raw?: { body: Buffer | string; contentType: string },
    extra: Record<string, string> = {},
  ) {
    const res = await this.h.app.server.inject({
      method,
      url,
      headers: {
        origin: this.origin,
        "x-forwarded-for": this.ip,
        ...(this.cookies.size ? { cookie: this.cookieHeader } : {}),
        ...(raw
          ? { "content-type": raw.contentType }
          : body !== undefined
            ? { "content-type": "application/json" }
            : {}),
        ...extra,
      },
      payload: raw ? raw.body : body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers["set-cookie"];
    for (const c of Array.isArray(set) ? set : set ? [set] : []) {
      const [pair] = c.split(";");
      const [k, ...v] = pair!.split("=");
      const value = v.join("=");
      if (/max-age=0/i.test(c) || value === "") this.cookies.delete(k!.trim());
      else this.cookies.set(k!.trim(), value);
    }
    let json: any = null;
    try {
      json = res.json();
    } catch {
      /* not json */
    }
    return { status: res.statusCode, json, headers: res.headers, body: res.rawPayload };
  }

  get = (url: string) => this.request("GET", url);
  post = (url: string, body: unknown = {}) => this.request("POST", url, body);
  patch = (url: string, body: unknown) => this.request("PATCH", url, body);
  del = (url: string) => this.request("DELETE", url);
  put = (url: string, body: unknown) => this.request("PUT", url, body);
  upload = (url: string, body: Buffer | string, contentType: string) =>
    this.request("POST", url, undefined, { body, contentType });

  /** Signs in with a password of their own, giving them one first if they have none. */
  async signIn(email: string) {
    await this.h.admin.query(
      `INSERT INTO auth.accounts (user_id, account_id, provider_id, password)
       SELECT id, id::text, 'credential', $2 FROM users WHERE email = $1
       ON CONFLICT (user_id) WHERE provider_id = 'credential' DO UPDATE SET password = excluded.password`,
      [email, await (ownHash ??= hashPassword(PASSWORD))],
    );
    await this.h.admin.query(
      "DELETE FROM auth.temp_passwords WHERE user_id = (SELECT id FROM users WHERE email = $1)",
      [email],
    );
    const r = await this.post("/api/auth/sign-in/email", { email, password: PASSWORD });
    if (r.status !== 200) throw new Error(`sign-in failed: ${r.status} ${JSON.stringify(r.json)}`);
    return r;
  }
}

/** Codes from an authenticator app, at the harness clock. Each call moves the clock one step on. */
export function authenticator(h: Harness, secret: string) {
  return () => {
    h.clock.now += 30_000;
    return totp(base32Decode(secret), h.clock.now);
  };
}

/** Signs in and, for roles that need it, sets up two-factor. */
export async function signedIn(h: Harness, email: string, origin = DASHBOARD) {
  const b = new Browser(h, origin);
  await b.signIn(email);
  const me = await b.get("/api/me");
  let code: (() => string) | null = null;
  if (me.json?.twoFactor?.required) {
    const { rows } = await h.admin.query(
      "SELECT 1 FROM auth.totp_factors WHERE user_id = $1 AND confirmed_at IS NOT NULL",
      [me.json.user.id],
    );
    if (rows.length)
      await h.admin.query("DELETE FROM auth.totp_factors WHERE user_id = $1", [me.json.user.id]);
    const setup = await b.post("/api/two-factor/setup");
    code = authenticator(h, setup.json.secret);
    const confirm = await b.post("/api/two-factor/confirm", { code: code() });
    if (confirm.status !== 200)
      throw new Error(`2FA confirm failed: ${JSON.stringify(confirm.json)}`);
  }
  return Object.assign(b, { me: me.json, code });
}
