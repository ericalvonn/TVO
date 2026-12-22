import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Tx } from "@pb/db";
import { SmsWebhookError, type SmsWebhook } from "@pb/providers";
import { inOrgContext, requireStudioAdmin, type Identity, type OrgRef } from "../context.js";
import { monthName, reportHeadline, reportSections, type ReportData } from "../domain/texting.js";
import { ApiError } from "../lib/http.js";
import { workspace, type Deps } from "./ws.js";

/**
 * Texting (carrier registration, the log, the provider's webhook), the
 * built-in automation recipes, the owner's monthly report and the studio
 * dashboard. Studio admins record registration and switch recipes; owners and
 * managers see them. Nobody texts until both carrier steps are approved.
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31.");
const status = z.enum(["not_started", "submitted", "approved", "rejected"]);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 21:00.");
const registrationBody = z
  .object({
    brandStatus: status,
    brandRef: z.string().trim().max(100).nullable(),
    brandSubmittedOn: date.nullable(),
    brandDecidedOn: date.nullable(),
    campaignStatus: status,
    campaignRef: z.string().trim().max(100).nullable(),
    campaignSubmittedOn: date.nullable(),
    campaignDecidedOn: date.nullable(),
    useCase: z.string().trim().max(500).nullable(),
    sendingNumber: z.string().trim().max(30).nullable(),
    messagingServiceRef: z.string().trim().max(100).nullable(),
    helpContact: z.string().trim().max(200).nullable(),
    quietStart: time,
    quietEnd: time,
    rejectionNote: z.string().trim().max(1000).nullable(),
    notes: z.string().trim().max(2000).nullable(),
  })
  .partial()
  .strict();

const recipeKey = z.enum([
  "inquiry_follow_up",
  "booking_reminders",
  "registration_confirmation",
  "case_feedback",
]);
const recipeBody = z
  .object({
    enabled: z.boolean().nullable().default(null),
    settings: z
      .object({
        delayHours: z.number().int(),
        subject: z.string(),
        message: z.string(),
        text: z.boolean(),
        note: z.string(),
      })
      .partial()
      .strict()
      .default({}),
  })
  .strict();

const month = z.string().regex(/^\d{4}-\d{2}$/, "Use a month like 2027-01.");

export function textingRoutes(app: FastifyInstance, s: Deps) {
  const one = async <T>(tx: Tx, q: ReturnType<typeof sql<{ r: T }>>) =>
    (await q.execute(tx)).rows[0]!.r;
  const studio = async <T>(
    req: FastifyRequest,
    slug: string,
    fn: (tx: Tx, org: OrgRef, id: Identity) => Promise<T>,
  ) => {
    const id = await requireStudioAdmin(s, req);
    return inOrgContext(s, req, id, slug, (tx, org) => fn(tx, org, id));
  };
  const system = <T>(fn: (tx: Tx) => Promise<T>) =>
    withContext(s.db, { userId: null }, async (tx) => {
      await sql`SELECT set_config('app.job_worker', 'on', true)`.execute(tx);
      return fn(tx);
    });

  // ===========================================================================
  // Studio: carrier registration and recipes for one organization
  // ===========================================================================

  app.get<{ Params: { slug: string } }>("/api/studio/orgs/:slug/texting", async (req) =>
    studio(req, req.params.slug, async (tx, org) => ({
      status: await one(tx, sql`SELECT app.sms_status(${org.id}::uuid) AS r`),
      recipes: await one(tx, sql`SELECT app.recipes(${org.id}::uuid) AS r`),
      provider: s.sms.name,
    })),
  );

  app.put<{ Params: { slug: string } }>("/api/studio/orgs/:slug/texting", async (req) => {
    const b = registrationBody.parse(req.body);
    return studio(req, req.params.slug, (tx, org) =>
      one(
        tx,
        sql`SELECT app.set_sms_registration(${org.id}::uuid, ${JSON.stringify(b)}::jsonb) AS r`,
      ),
    );
  });

  app.put<{ Params: { slug: string; key: string } }>(
    "/api/studio/orgs/:slug/recipes/:key",
    async (req) => {
      const key = recipeKey.parse(req.params.key);
      const b = recipeBody.parse(req.body);
      return studio(req, req.params.slug, (tx, org) =>
        one(
          tx,
          sql`SELECT app.set_recipe(${org.id}::uuid, ${key}, ${b.enabled}, ${JSON.stringify(b.settings)}::jsonb) AS r`,
        ),
      );
    },
  );

  // ===========================================================================
  // Studio dashboard: every client at a glance
  // ===========================================================================

  app.get("/api/studio/dashboard", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return withContext(s.db, { userId: id.userId }, (tx) =>
      one(tx, sql`SELECT app.studio_dashboard() AS r`),
    );
  });

  // ===========================================================================
  // The organization's own view
  // ===========================================================================

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/texting", async (req) =>
    workspace(
      s,
      req,
      req.params.slug,
      async ({ tx, org }) => ({
        status: await one(tx, sql`SELECT app.sms_status(${org.id}::uuid) AS r`),
        log: await one(tx, sql`SELECT app.sms_log(${org.id}::uuid, 100) AS r`),
      }),
      { manage: true },
    ),
  );

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/automations", async (req) =>
    workspace(
      s,
      req,
      req.params.slug,
      async ({ tx, org }) => ({
        recipes: await one(tx, sql`SELECT app.recipes(${org.id}::uuid) AS r`),
      }),
      { manage: true },
    ),
  );

  const present = (data: ReportData) => ({
    month: data.month,
    title: monthName(data.month),
    headline: reportHeadline(data),
    sections: reportSections(data),
    complete: data.complete,
  });

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/reports", async (req) =>
    workspace(
      s,
      req,
      req.params.slug,
      async ({ tx, org }) => {
        const current = await one<ReportData>(
          tx,
          sql`SELECT app.report_preview(${org.id}::uuid) AS r`,
        );
        const past = await tx
          .selectFrom("report_snapshots")
          .select(["month", "data", "emailed_at"])
          .where("org_id", "=", org.id)
          .orderBy("month", "desc")
          .limit(24)
          .execute();
        return {
          current: present(current),
          past: past.map((p) => {
            const d = p.data as unknown as ReportData;
            return {
              month: d.month,
              title: monthName(d.month),
              headline: reportHeadline(d),
              emailedAt: p.emailed_at,
            };
          }),
        };
      },
      { manage: true },
    ),
  );

  app.get<{ Params: { slug: string; month: string } }>(
    "/api/ws/:slug/reports/:month",
    async (req) => {
      const m = month.parse(req.params.month);
      return workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org }) => {
          const current = await one<ReportData>(
            tx,
            sql`SELECT app.report_preview(${org.id}::uuid) AS r`,
          );
          if (current.month.startsWith(m)) return present(current);
          const snap = await tx
            .selectFrom("report_snapshots")
            .select("data")
            .where("org_id", "=", org.id)
            .where("month", "=", `${m}-01`)
            .executeTakeFirst();
          if (!snap) throw new ApiError(404, "not_found");
          return present(snap.data as unknown as ReportData);
        },
        { manage: true },
      );
    },
  );

  // ===========================================================================
  // The texting provider's webhook: replies, STOP/START/HELP, delivery reports
  // ===========================================================================

  app.register(async (scope) => {
    scope.addContentTypeParser(
      ["application/x-www-form-urlencoded", "application/json"],
      { parseAs: "string", bodyLimit: 64 * 1024 },
      (_req, body, done) => done(null, body),
    );
    scope.post("/api/webhooks/sms", async (req, reply) => {
      const raw = typeof req.body === "string" ? req.body : "";
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers))
        if (typeof v === "string") headers[k.toLowerCase()] = v;
      // The provider signs the address it called: ours, as the public sees it.
      const base = (s.config.API_PUBLIC_URL ?? `${req.protocol}://${req.host}`).replace(/\/$/, "");
      let ev: SmsWebhook;
      try {
        ev = await s.sms.parseWebhook(raw, headers, `${base}${req.url}`);
      } catch (e) {
        if (e instanceof SmsWebhookError) throw new ApiError(401, "bad_signature");
        throw e;
      }
      const result = await system(async (tx) =>
        ev.kind === "inbound"
          ? one(
              tx,
              sql`SELECT app.receive_sms(${ev.id}, ${ev.to}, ${ev.from}, ${ev.body}, ${!s.sms.answersKeywords}) AS r`,
            )
          : one(tx, sql`SELECT app.apply_sms_status(${ev.id}, ${ev.status}, ${ev.error}) AS r`),
      );
      s.kickJobs?.();
      // Twilio reads the reply as TwiML: an empty response sends nothing back.
      reply.header("content-type", "text/xml");
      void result;
      return '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
    });
  });
}
