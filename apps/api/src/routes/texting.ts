import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Tx } from "@pb/db";
import { SmsWebhookError, type SmsWebhook } from "@pb/providers";
import { inOrgContext, requireStudioAdmin, type Identity, type OrgRef } from "../context.js";
import { monthName, reportHeadline, reportSections, type ReportData } from "../domain/texting.js";
import { ApiError } from "../lib/http.js";
import { audit, workspace, type Deps } from "./ws.js";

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

  /**
   * People to text together about something they signed up for: one event, or one
   * day's appointments. Their yes to texts covers reminders and updates about what
   * they booked, so there's no "text everyone": news and offers go by email.
   */
  const groupQuery = (tx: Tx, org: { id: string; timezone: string }, only?: string) =>
    sql<{
      key: string;
      kind: "event" | "day";
      label: string;
      starts_at: Date;
      people: string[];
      reachable: string[];
    }>`
    WITH mine AS (
      SELECT 'event:' || v.id AS key, 'event' AS kind, v.title AS label, v.starts_at, r.registrant_contact_id AS contact_id
      FROM events v JOIN registrations r ON r.event_id = v.id AND r.status = 'confirmed'
      WHERE v.org_id = ${org.id}::uuid AND v.status = 'published' AND v.ends_at > now()
        AND v.starts_at < now() + interval '90 days'
      UNION ALL
      SELECT 'day:' || to_char(a.starts_at AT TIME ZONE ${org.timezone}, 'YYYY-MM-DD'), 'day', '',
             min(a.starts_at) OVER (PARTITION BY (a.starts_at AT TIME ZONE ${org.timezone})::date), a.contact_id
      FROM appointments a
      WHERE a.org_id = ${org.id}::uuid AND a.status = 'booked' AND a.ends_at > now()
        AND a.starts_at < now() + interval '14 days')
    SELECT m.key, m.kind, m.label, min(m.starts_at) AS starts_at,
           array_agg(DISTINCT c.id::text) AS people,
           coalesce(array_agg(DISTINCT c.id::text) FILTER (WHERE NOT c.is_minor AND (
             SELECT k.status = 'granted' AND app.e164(k.address::text) IS NOT NULL FROM consents k
             WHERE k.contact_id = c.id AND k.channel = 'sms' AND k.purpose = 'service'
             ORDER BY k.created_at DESC, k.id DESC LIMIT 1)), '{}') AS reachable
    FROM mine m JOIN contacts c ON c.id = m.contact_id AND c.merged_into IS NULL
    WHERE ${only ?? null}::text IS NULL OR m.key = ${only ?? null}
    GROUP BY m.key, m.kind, m.label ORDER BY min(m.starts_at), m.key LIMIT 60`.execute(tx);

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/texting/groups", async (req) =>
    workspace(
      s,
      req,
      req.params.slug,
      async ({ tx, org }) => ({
        timezone: org.timezone,
        groups: (await groupQuery(tx, org)).rows.map((g) => ({
          key: g.key,
          kind: g.kind,
          label: g.label,
          startsAt: g.starts_at,
          people: g.people.length,
          reachable: g.reachable.length,
        })),
      }),
      { manage: true },
    ),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/texting/groups", async (req, reply) => {
    const b = z
      .object({
        group: z.string().regex(/^(event:[0-9a-f-]{36}|day:\d{4}-\d{2}-\d{2})$/, "Choose a group."),
        body: z.string().trim().min(1, "Write a message.").max(640, "Keep it to 640 characters."),
        // How many people the sender was shown. If that changed, they look again.
        people: z.number().int().min(1, "Nobody in this group said yes to texts."),
      })
      .strict()
      .parse(req.body);
    const sent = await workspace(
      s,
      req,
      req.params.slug,
      async ({ tx, org }) => {
        // One group text at a time here, so a second click finds the first one's texts.
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`group-text:${org.id}`}, 0))`.execute(
          tx,
        );
        const g = (await groupQuery(tx, org, b.group)).rows[0];
        if (!g) throw new ApiError(404, "not_found");
        if (g.reachable.length !== b.people) throw new ApiError(409, "group_changed");
        if (g.reachable.length > 500) throw new ApiError(422, "group_too_big");
        const again = new Set(
          (
            await sql<{ contact_id: string }>`
              SELECT DISTINCT t.contact_id FROM messages m JOIN message_threads t ON t.id = m.thread_id
              WHERE m.org_id = ${org.id}::uuid AND m.channel = 'sms' AND m.direction = 'outbound'
                AND m.body_text = ${b.body} AND m.created_at > now() - interval '10 minutes'
                AND t.contact_id = ANY(${g.reachable}::uuid[])`.execute(tx)
          ).rows.map((r) => r.contact_id),
        );
        const to = g.reachable.filter((c) => !again.has(c));
        if (!to.length) throw new ApiError(409, "group_already_texted");
        for (const c of to)
          await sql`SELECT app.send_message(${c}::uuid, 'sms', '', ${b.body})`.execute(tx);
        await audit(tx, org.id, "texting.group", "messages", null, {
          group: b.group,
          people: to.length,
        });
        return to.length;
      },
      { manage: true },
    );
    s.kickJobs?.();
    return reply.status(201).send({ sent });
  });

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
