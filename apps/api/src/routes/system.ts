import type { FastifyInstance } from "fastify";
import { sql, withContext } from "@pb/db";
import { inUserContext, requireStudioAdmin } from "../context.js";
import { THRESHOLDS, problems, type Health } from "../jobs/monitor.js";
import type { Deps } from "./ws.js";

/**
 * Readiness for an outside uptime checker, the studio's System health page,
 * and the legal links every app shows. /api/health stays a plain liveness
 * check, so Railway doesn't restart the API when only the worker is behind.
 */
export function systemRoutes(
  app: FastifyInstance,
  s: Deps & { expectWorker: boolean; startedAt: number },
) {
  app.get("/api/health/ready", async (_req, reply) => {
    const r = await withContext(
      s.db,
      { userId: null },
      async (tx) =>
        (
          await sql<{
            r: { workerBeatAt: string | null; jobsStuck: boolean };
          }>`SELECT app.readiness() AS r`.execute(tx)
        ).rows[0]!.r,
    );
    const failing: string[] = [];
    const grace = Date.now() - s.startedAt < THRESHOLDS.workerStaleMinutes * 60_000;
    if (
      s.expectWorker &&
      !grace &&
      (!r.workerBeatAt ||
        Date.now() - Date.parse(r.workerBeatAt) > THRESHOLDS.workerStaleMinutes * 60_000)
    )
      failing.push("worker");
    if (r.jobsStuck) failing.push("jobs");
    // Names of the failing parts only; System health in the studio has the detail.
    return reply.status(failing.length ? 503 : 200).send({ ok: !failing.length, failing });
  });

  app.get("/api/public/legal", async () => ({
    privacyUrl: s.config.PRIVACY_URL ?? null,
    termsUrl: s.config.TERMS_URL ?? null,
  }));

  app.get("/api/studio/system", async (req) => {
    const id = await requireStudioAdmin(s, req);
    const h = await inUserContext(
      s,
      req,
      id,
      async (tx) =>
        (await sql<{ h: Health }>`SELECT app.system_health() AS h`.execute(tx)).rows[0]!.h,
    );
    const now = Date.now();
    return {
      ...h,
      problems: problems(h, {
        now,
        startedAt: s.startedAt,
        expectWorker: s.expectWorker,
        production: s.config.NODE_ENV === "production",
        config: s.config,
      }).map(({ key, title, detail }) => ({ key, title, detail })),
      providers: {
        email: s.email.name,
        sms: s.sms.name,
        payments: s.payments.name,
        storage: s.storage.name,
      },
      legal: { privacyUrl: s.config.PRIVACY_URL ?? null, termsUrl: s.config.TERMS_URL ?? null },
      alertTo: s.config.ALERT_EMAILS.length ? s.config.ALERT_EMAILS : h.alertTo,
      thresholds: THRESHOLDS,
    };
  });
}
