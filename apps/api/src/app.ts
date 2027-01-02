import Fastify, { type FastifyInstance } from "fastify";
import type pg from "pg";
import { createDb, sql, withContext, type Db } from "@pb/db";
import type { EmailProvider, Providers } from "@pb/providers";
import { createAuth, type Auth, type AuthDeps } from "./auth/better-auth.js";
import { PasswordService } from "./auth/passwords.js";
import { TwoFactorService } from "./auth/two-factor.js";
import { trustedOrigins, type Config } from "./config.js";
import { Encryptor } from "./lib/crypto.js";
import { ApiError, errorHandler } from "./lib/http.js";
import {
  PortalDomains,
  checkDomain,
  networkLookup,
  type DomainLookup,
} from "./lib/portal-domains.js";
import type { Report } from "./lib/reporting.js";
import { FORBIDDEN_NUMBER_MESSAGE, looksLikeForbiddenNumber } from "./lib/least-data.js";
import { meRoutes } from "./routes/me.js";
import { orgRoutes } from "./routes/orgs.js";
import { publicRoutes } from "./routes/public.js";
import { calendarRoutes } from "./routes/calendar.js";
import { websiteRoutes } from "./routes/website.js";
import { newsletterRoutes } from "./routes/newsletters.js";
import { expenseRoutes } from "./routes/expenses.js";
import { orderRoutes } from "./routes/orders.js";
import { portalDomainRoutes } from "./routes/portal-domains.js";
import { studioRoutes } from "./routes/studio.js";
import { contactRoutes } from "./routes/contacts.js";
import { formRoutes } from "./routes/forms.js";
import { itemRoutes } from "./routes/items.js";
import { portalRoutes } from "./routes/portal.js";
import { studioWorkRoutes } from "./routes/studio-work.js";
import { transferRoutes } from "./routes/transfer.js";
import { workspaceRoutes } from "./routes/workspace.js";
import { bookingRoutes } from "./routes/booking.js";
import { eventRoutes } from "./routes/events.js";
import { communicationRoutes } from "./routes/communication.js";
import { roadmapRoutes } from "./routes/roadmap.js";
import { proofRoutes } from "./routes/proof.js";
import { moneyRoutes } from "./routes/money.js";
import { textingRoutes } from "./routes/texting.js";
import { JobWorker } from "./jobs/worker.js";
import { Monitor } from "./jobs/monitor.js";
import { systemRoutes } from "./routes/system.js";

/**
 * Routes anyone may call, and why. Everything else needs a signed-in session;
 * a request without a session cookie is refused before its body is read.
 */
export const PUBLIC_ROUTES: [RegExp, string][] = [
  [/^\/api\/health(\/|$)/, "uptime checks"],
  [/^\/api\/auth\//, "sign-in itself"],
  [
    /^\/api\/public\//,
    "widgets, portals and signed customer links; throttled and scoped to one organization",
  ],
  [/^\/api\/webhooks\//, "providers; each request's signature is checked"],
  [/^\/api\/storage\/object$/, "signed, expiring file links"],
  [/^\/api\/dev\//, "development only; never registered in production"],
  [/^\/widgets\//, "widget scripts"],
];
/** Where people type: every text they send is checked for numbers we never keep. */
const TYPED_INPUT = /^\/api\/(orgs|ws|portal|public|studio|me)\//;
/** Fields that are identifiers, not something a person typed about themselves. */
const ID_FIELD = /(^id$|Ids?$|Sid$|Ref$|Token$|^token$|^code$|^dunsNumber$|Url$|^url$|^key$)/;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Paths of string values in a request body that look like an SSN, bank or card number. */
export function forbiddenNumberPaths(body: unknown, path = ""): string[] {
  if (typeof body === "string")
    // One of our own record ids can hold enough digits in a row to look like a card.
    return !UUID.test(body) && looksLikeForbiddenNumber(body) ? [path] : [];
  if (Array.isArray(body))
    return body.flatMap((v, i) => forbiddenNumberPaths(v, path ? `${path}.${i}` : String(i)));
  if (body && typeof body === "object")
    return Object.entries(body).flatMap(([k, v]) =>
      ID_FIELD.test(k) ? [] : forbiddenNumberPaths(v, path ? `${path}.${k}` : k),
    );
  return [];
}

const SESSION_COOKIE = /(^|;\s*)(__Secure-)?pb\.session_token=/;

export interface AppDeps {
  config: Config;
  appPool: pg.Pool;
  authPool: pg.Pool;
  providers: Providers;
  now?: () => number;
  rateLimit?: AuthDeps["rateLimit"];
  logger?: boolean;
  /** Sends an unexpected error to error tracking. */
  report?: Report;
  /** Run background jobs in this process (the server does; tests call worker.runOnce()). */
  runWorker?: boolean;
  kickJobs?: () => void;
  /** DNS and web checks of clients' portal addresses; tests replace them. */
  domainLookup?: DomainLookup;
}

export interface App {
  services: { config: Config; email: EmailProvider; passwords: PasswordService };
  server: FastifyInstance;
  db: Db;
  auth: Auth;
  twoFactor: TwoFactorService;
  worker: JobWorker;
  domains: PortalDomains;
  monitor: Monitor;
  /** Every route the API serves, for the security tests. */
  routes: { method: string; url: string }[];
}

export function buildApp(deps: AppDeps): App {
  const { config } = deps;
  const server = Fastify({
    logger: deps.logger ? { redact: ["req.headers.cookie", "req.headers.authorization"] } : false,
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 256 * 1024,
  });
  const routes: { method: string; url: string }[] = [];
  server.addHook("onRoute", (r) => {
    for (const m of [r.method].flat()) if (m !== "HEAD") routes.push({ method: m, url: r.url });
  });
  const db = createDb(deps.appPool);
  const domains = new PortalDomains(db, config, (msg, extra) => server.log.warn(extra ?? {}, msg));
  const lookup = deps.domainLookup ?? networkLookup;
  const allowedOrigins = new Set(trustedOrigins(config));
  server.addHook("onRequest", async (req) => {
    if (req.method === "OPTIONS") return;
    await domains.fresh();
    const path = req.url.split("?")[0]!;
    if (PUBLIC_ROUTES.some(([re]) => re.test(path))) return;
    if (!SESSION_COOKIE.test(req.headers.cookie ?? "")) throw new ApiError(401, "not_signed_in");
    // A signed-in change must come from the dashboard or portal themselves, not
    // from another site borrowing the session cookie (cross-site request forgery).
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = req.headers.origin;
      if (!origin) throw new ApiError(403, "cross_site_request");
      // A client's own portal address may act only on that client's portal.
      const own = domains.slugOf(origin);
      if (
        !allowedOrigins.has(origin) &&
        !(own && (path.startsWith(`/api/portal/${own}/`) || path === "/api/password"))
      )
        throw new ApiError(403, "cross_site_request");
    }
  });
  // Least data, everywhere people type: notes, messages, texts, answers, the
  // Proof Room, invoices. The answer is refused and the person told why.
  server.addHook("preValidation", async (req) => {
    if (req.method !== "POST" && req.method !== "PUT" && req.method !== "PATCH") return;
    if (!TYPED_INPUT.test(req.url) || !req.body || typeof req.body !== "object") return;
    const paths = forbiddenNumberPaths(req.body);
    if (paths.length)
      throw Object.assign(new ApiError(422, "invalid_input"), {
        // Form answers are reported by question, the way the form shows them.
        issues: paths
          .slice(0, 10)
          .map((p) => ({ path: p.replace(/^answers\./, ""), message: FORBIDDEN_NUMBER_MESSAGE })),
      });
  });
  const passwords = new PasswordService(deps.authPool);
  const auth = createAuth({
    passwords,
    domains,
    config,
    authPool: deps.authPool,
    rateLimit: deps.rateLimit,
  });
  const encryptor = new Encryptor(config.ENCRYPTION_KEYS);
  const twoFactor = new TwoFactorService(deps.authPool, encryptor, deps.now);
  const worker = new JobWorker({
    db,
    domains,
    domainLookup: lookup,
    email: deps.providers.email,
    sms: deps.providers.sms,
    calendars: deps.providers.calendars,
    payments: deps.providers.payments,
    encryptor,
    config,
    roadmap: deps.providers.roadmap,
    responses: deps.providers.responses,
    storage: deps.providers.storage,
    receipts: deps.providers.receipts,
    log: (msg, extra) => server.log.warn(extra ?? {}, msg),
    report: deps.report,
  });
  let kick: NodeJS.Timeout | null = null;
  const services = {
    db,
    domains,
    checkDomain: (d: Parameters<typeof checkDomain>[2]) => checkDomain(db, lookup, d),
    auth,
    twoFactor,
    passwords,
    email: deps.providers.email,
    payments: deps.providers.payments,
    sms: deps.providers.sms,
    storage: deps.providers.storage,
    config,
    encryptor,
    calendars: deps.providers.calendars,
    roadmap: deps.providers.roadmap,
    responses: deps.providers.responses,
    receipts: deps.providers.receipts,
    // Run the worker shortly after a change queues work, without waiting for its next tick.
    kickJobs: deps.kickJobs
      ? deps.kickJobs
      : () => {
          if (kick || !deps.runWorker) return;
          kick = setTimeout(() => {
            kick = null;
            void worker
              .runOnce()
              .catch((e) => server.log.warn({ error: String(e) }, "job run failed"));
          }, 250);
          kick.unref();
        },
  };

  server.setErrorHandler((err, req, reply) => {
    errorHandler(err, req, reply);
    // Ours to fix only: refusals (4xx) are normal. Route patterns, never the address.
    if (reply.statusCode >= 500)
      deps.report?.(err, { method: req.method, route: req.routeOptions.url ?? "unknown" });
    return reply;
  });

  server.addHook("onSend", async (_req, reply) => {
    // Nothing is kept in between, except a picture that says it may be.
    if (!reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "same-origin");
    if (config.NODE_ENV === "production")
      reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
  });

  // Better Auth speaks Web Requests; hand it the original request.
  server.route({
    method: ["GET", "POST"],
    url: "/api/auth/*",
    async handler(req, reply) {
      const url = new URL(req.url, new URL(config.DASHBOARD_URL).origin);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers))
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      if (!headers.has("x-forwarded-for") && req.ip) headers.set("x-forwarded-for", req.ip);
      const body =
        req.method === "POST" && req.body !== undefined ? JSON.stringify(req.body) : undefined;
      const res = await auth.handler(new Request(url, { method: req.method, headers, body }));
      reply.status(res.status);
      res.headers.forEach((value, key) => {
        if (key !== "set-cookie") reply.header(key, value);
      });
      const cookies = res.headers.getSetCookie();
      if (cookies.length) reply.header("set-cookie", cookies);
      // The session travels in its cookie only, never where a page's scripts could read it.
      if (url.pathname === "/api/auth/sign-in/email" && res.ok) return reply.send({ ok: true });
      // On a client's own address, people who also belong elsewhere sign in on ours. Said to
      // everyone it refuses, so it gives nothing away.
      const own = domains.slugOf(req.headers.origin ?? "");
      if (url.pathname === "/api/auth/sign-in/email" && res.status === 401 && own)
        return reply.send({
          code: "INVALID_EMAIL_OR_PASSWORD",
          elsewhere: `${config.PORTAL_URL.replace(/\/$/, "")}/${own}/sign-in`,
        });
      return reply.send(res.body ? Buffer.from(await res.arrayBuffer()) : null);
    },
  });

  publicRoutes(server, services);
  meRoutes(server, services);
  studioRoutes(server, services);
  portalDomainRoutes(server, services);
  orgRoutes(server, services);
  workspaceRoutes(server, services);
  contactRoutes(server, services);
  itemRoutes(server, services);
  formRoutes(server, services);
  portalRoutes(server, services);
  studioWorkRoutes(server, services);
  transferRoutes(server, services);
  bookingRoutes(server, services);
  eventRoutes(server, services);
  communicationRoutes(server, services);
  roadmapRoutes(server, services);
  proofRoutes(server, services);
  moneyRoutes(server, services);
  orderRoutes(server, services);
  calendarRoutes(server, services);
  newsletterRoutes(server, services);
  websiteRoutes(server, services);
  expenseRoutes(server, services);
  textingRoutes(server, services);
  const startedAt = Date.now();
  systemRoutes(server, { ...services, expectWorker: !!deps.runWorker, startedAt });

  // Server errors and rejected webhooks are counted for the monitor. Route
  // patterns and sources only, never the request itself.
  server.addHook("onResponse", async (req, reply) => {
    const route = req.routeOptions.url ?? "unknown";
    let event: [string, string] | null = null;
    if (reply.statusCode >= 500) event = ["server_error", `${req.method} ${route}`];
    else if (reply.statusCode === 401 && route.startsWith("/api/webhooks/"))
      event = ["webhook_rejected", route.slice("/api/webhooks/".length) || "unknown"];
    if (!event) return;
    const [kind, source] = event;
    void withContext(db, { userId: null }, (tx) =>
      sql`SELECT app.record_system_event(${kind}, ${source}, ${JSON.stringify({ status: reply.statusCode })}::jsonb)`.execute(
        tx,
      ),
    ).catch((e) => server.log.warn({ error: String(e) }, "recording a system event failed"));
  });

  const monitor = new Monitor({
    db,
    email: deps.providers.email,
    config,
    expectWorker: !!deps.runWorker,
    startedAt,
    log: (msg, extra) => server.log.warn(extra ?? {}, msg),
  });

  if (deps.runWorker) {
    server.addHook("onReady", async () => {
      worker.start();
      monitor.start();
    });
    server.addHook("onClose", async () => {
      await monitor.stop();
      await worker.stop();
    });
  }

  return { server, services, db, auth, twoFactor, worker, domains, monitor, routes };
}
