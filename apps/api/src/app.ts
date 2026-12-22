import Fastify, { type FastifyInstance } from "fastify";
import type pg from "pg";
import { createDb, type Db } from "@pb/db";
import type { Providers } from "@pb/providers";
import { createAuth, type Auth, type AuthDeps } from "./auth/better-auth.js";
import { TwoFactorService } from "./auth/two-factor.js";
import type { Config } from "./config.js";
import { Encryptor } from "./lib/crypto.js";
import { errorHandler } from "./lib/http.js";
import { meRoutes } from "./routes/me.js";
import { orgRoutes } from "./routes/orgs.js";
import { publicRoutes } from "./routes/public.js";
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

export interface AppDeps {
  config: Config;
  appPool: pg.Pool;
  authPool: pg.Pool;
  providers: Providers;
  now?: () => number;
  rateLimit?: AuthDeps["rateLimit"];
  logger?: boolean;
  /** Run background jobs in this process (the server does; tests call worker.runOnce()). */
  runWorker?: boolean;
  kickJobs?: () => void;
}

export interface App {
  server: FastifyInstance;
  db: Db;
  auth: Auth;
  twoFactor: TwoFactorService;
  worker: JobWorker;
}

export function buildApp(deps: AppDeps): App {
  const { config } = deps;
  const server = Fastify({
    logger: deps.logger ? { redact: ["req.headers.cookie", "req.headers.authorization"] } : false,
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 256 * 1024,
  });
  const db = createDb(deps.appPool);
  const auth = createAuth({
    config,
    authPool: deps.authPool,
    email: deps.providers.email,
    rateLimit: deps.rateLimit,
  });
  const encryptor = new Encryptor(config.ENCRYPTION_KEYS);
  const twoFactor = new TwoFactorService(deps.authPool, encryptor, deps.now);
  const worker = new JobWorker({
    db,
    email: deps.providers.email,
    sms: deps.providers.sms,
    calendars: deps.providers.calendars,
    encryptor,
    config,
    roadmap: deps.providers.roadmap,
    responses: deps.providers.responses,
    log: (msg, extra) => server.log.warn(extra ?? {}, msg),
  });
  let kick: NodeJS.Timeout | null = null;
  const services = {
    db,
    auth,
    twoFactor,
    email: deps.providers.email,
    payments: deps.providers.payments,
    sms: deps.providers.sms,
    storage: deps.providers.storage,
    config,
    encryptor,
    calendars: deps.providers.calendars,
    roadmap: deps.providers.roadmap,
    responses: deps.providers.responses,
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

  server.setErrorHandler(errorHandler);

  server.addHook("onSend", async (_req, reply) => {
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "same-origin");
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
      return reply.send(res.body ? Buffer.from(await res.arrayBuffer()) : null);
    },
  });

  publicRoutes(server, services);
  meRoutes(server, services);
  studioRoutes(server, services);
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
  textingRoutes(server, services);

  if (deps.runWorker) {
    server.addHook("onReady", async () => worker.start());
    server.addHook("onClose", async () => worker.stop());
  }

  return { server, db, auth, twoFactor, worker };
}
