import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Audience, type EmailBlock, type Tx } from "@pb/db";
import { parseResendEvent, verifyResendWebhook, type EmailEvent } from "@pb/providers";
import { inOrgContext, requestMeta, requireVerified } from "../context.js";
import { renderNewsletter } from "../domain/newsletter.js";
import {
  bareAddress,
  blocksSchema,
  fromFor,
  newConfirmToken,
  renderEmail,
  replyKeyFrom,
  unknownMergeFields,
  type EmailSettings,
} from "../domain/messaging.js";
import { hashToken } from "../domain/scheduling.js";
import { ApiError } from "../lib/http.js";
import { widgetCors } from "../lib/widget-cors.js";
import { requireModule, throttle } from "./booking.js";
import { displayName, uuid, workspace, type Deps, type Workspace } from "./ws.js";

const audienceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("tags"), tagIds: z.array(z.string().uuid()).min(1).max(20) }),
  z.object({ kind: z.literal("segment"), segmentId: z.string().uuid() }),
]);

const templateBody = z.object({
  name: z.string().trim().min(1, "Give the template a name.").max(120),
  subject: z.string().trim().max(200).default(""),
  preheader: z.string().trim().max(200).default(""),
  blocks: blocksSchema.default([]),
});

const campaignBody = z.object({
  name: z.string().trim().min(1, "Give the campaign a name.").max(120),
  subject: z.string().trim().max(200).default(""),
  preheader: z.string().trim().max(200).default(""),
  blocks: blocksSchema.default([]),
  audience: audienceSchema.default({ kind: "all" }),
  scheduledFor: z.string().datetime({ offset: true }).nullable().default(null),
});

const settingsBody = z.object({
  fromName: z.string().trim().min(1, "Enter the name people will see.").max(80),
  replyTo: z
    .string()
    .trim()
    .max(254)
    .email("Enter an email address.")
    .nullable()
    .or(z.literal("").transform(() => null))
    .default(null),
  mailingAddress: z
    .string()
    .trim()
    .min(10, "Enter your full mailing address. The law requires it in marketing email.")
    .max(300),
});

const tokenSchema = z.string().min(20).max(200);

type CampaignRow = {
  id: string;
  name: string;
  template_id: string | null;
  subject: string;
  preheader: string;
  blocks: EmailBlock[];
  audience: Audience;
  scheduled_for: Date | null;
  status: string;
  submitted_at: Date | null;
  approved_at: Date | null;
  review_note: string | null;
  newsletter_id: string | null;
  send_at: Date | null;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
  updated_at: Date;
  submitted_by_name?: string | null;
  approved_by_name?: string | null;
};

const campaignJson = (c: CampaignRow) => ({
  id: c.id,
  name: c.name,
  templateId: c.template_id,
  subject: c.subject,
  preheader: c.preheader,
  blocks: c.blocks,
  audience: c.audience,
  scheduledFor: c.scheduled_for,
  status: c.status,
  submittedAt: c.submitted_at,
  submittedBy: c.submitted_by_name ?? null,
  approvedAt: c.approved_at,
  approvedBy: c.approved_by_name ?? null,
  reviewNote: c.review_note,
  /** Designed by the studio: its words live in the design, not in blocks. */
  newsletter: c.newsletter_id !== null,
  sendAt: c.send_at,
  startedAt: c.started_at,
  finishedAt: c.finished_at,
  createdAt: c.created_at,
  updatedAt: c.updated_at,
});

async function emailSettings(tx: Tx, orgId: string): Promise<EmailSettings> {
  const o = await tx
    .selectFrom("organizations")
    .select("settings")
    .where("id", "=", orgId)
    .executeTakeFirstOrThrow();
  return ((o.settings as Record<string, unknown>).email ?? {}) as EmailSettings;
}

async function audienceSummary(tx: Tx, orgId: string, audience: Audience) {
  return (
    await sql<{
      r: {
        total: number;
        reachable: number;
        noConsent: number;
        suppressed: number;
        noEmail: number;
      };
    }>`SELECT app.audience_summary(${orgId}::uuid, ${JSON.stringify(audience)}::jsonb) AS r`.execute(
      tx,
    )
  ).rows[0]!.r;
}

/** This month's approved campaigns against the plan's limit (null: no limit). */
export async function campaignQuota(tx: Tx, orgId: string) {
  const o = await tx
    .selectFrom("organizations as o")
    .leftJoin("plans as p", "p.code", "o.plan_code")
    .select(["o.limit_overrides", "p.limits"])
    .where("o.id", "=", orgId)
    .executeTakeFirstOrThrow();
  const pick = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
  const limit =
    pick((o.limit_overrides as Record<string, unknown>).email_campaigns_per_month) ??
    pick((o.limits as Record<string, unknown> | null)?.email_campaigns_per_month);
  const used = Number(
    (
      await sql<{ n: string }>`
        SELECT count(*) AS n FROM campaigns c JOIN organizations o ON o.id = c.org_id
        WHERE c.org_id = ${orgId}::uuid AND c.status IN ('scheduled', 'sending', 'sent')
          AND date_trunc('month', c.send_at AT TIME ZONE o.timezone)
            = date_trunc('month', now() AT TIME ZONE o.timezone)`.execute(tx)
    ).rows[0]!.n,
  );
  return { limit, used };
}

/** Segments and tags in an audience must be ones this person can see. */
async function checkAudience(tx: Tx, orgId: string, a: Audience) {
  if (a.kind === "segment") {
    const seg = await tx
      .selectFrom("saved_segments")
      .select("id")
      .where("id", "=", a.segmentId)
      .where("org_id", "=", orgId)
      .where("entity", "=", "contact")
      .executeTakeFirst();
    if (!seg) throw new ApiError(422, "unknown_segment");
  } else if (a.kind === "tags") {
    const found = await tx
      .selectFrom("tags")
      .select("id")
      .where("org_id", "=", orgId)
      .where("id", "in", a.tagIds)
      .execute();
    if (found.length !== new Set(a.tagIds).size) throw new ApiError(422, "unknown_tag");
  }
}

/** Strips the quoted history most mail apps add below a reply. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (/^On .{4,200}wrote:\s*$/.test(line.trim())) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(line.trim())) break;
    if (/^From: .+/.test(line) && out.length) break;
    if (line.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").trim() || text.trim();
}

/** A newsletter's design, once the studio has delivered it. Null for an ordinary group email. */
async function newsletterDesign(tx: Tx, c: CampaignRow) {
  if (!c.newsletter_id) return null;
  const n = await tx
    .selectFrom("newsletters")
    .select(["html", "plain", "delivered_at"])
    .where("id", "=", c.newsletter_id)
    .executeTakeFirst();
  // A design the studio is still changing isn't theirs to read yet.
  if (!n?.html || !n.delivered_at) throw new ApiError(409, "newsletter_not_ready");
  return { html: n.html, plain: n.plain };
}

export function communicationRoutes(app: FastifyInstance, s: Deps) {
  const anon = <T>(req: FastifyRequest, fn: (tx: Tx) => Promise<T>) =>
    withContext(s.db, { userId: null, ...requestMeta(req) }, fn);
  /** The background-worker flag, for the verified webhook's writes. */
  const system = <T>(fn: (tx: Tx) => Promise<T>) =>
    withContext(s.db, { userId: null }, async (tx) => {
      await sql`SELECT set_config('app.job_worker', 'on', true)`.execute(tx);
      return fn(tx);
    });
  const campaigns = <T>(req: FastifyRequest, slug: string, fn: (w: Workspace) => Promise<T>) =>
    workspace(
      s,
      req,
      slug,
      async (w) => {
        await requireModule(w.tx, w.org.id, "email_campaigns");
        return fn(w);
      },
      { manage: true },
    );
  const loadCampaign = async (w: Workspace, id: string) => {
    const c = await w.tx
      .selectFrom("campaigns as c")
      .leftJoin("users as su", "su.id", "c.submitted_by")
      .leftJoin("users as au", "au.id", "c.approved_by")
      .selectAll("c")
      .select(["su.name as submitted_by_name", "au.name as approved_by_name"])
      .where("c.id", "=", uuid(id))
      .where("c.org_id", "=", w.org.id)
      .executeTakeFirst();
    if (!c) throw new ApiError(404, "not_found");
    return c as unknown as CampaignRow;
  };

  // --- Email settings --------------------------------------------------------

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/email/settings", async (req) =>
    campaigns(req, req.params.slug, async ({ tx, org, role }) => {
      const e = await emailSettings(tx, org.id);
      return {
        fromName: e.from_name ?? org.name,
        replyTo: e.reply_to ?? null,
        mailingAddress: e.mailing_address ?? "",
        ready: Boolean(e.mailing_address),
        quota: await campaignQuota(tx, org.id),
        canApprove: role === "owner",
        inboundReplies: Boolean(s.config.REPLY_DOMAIN),
      };
    }),
  );

  app.put<{ Params: { slug: string } }>("/api/ws/:slug/email/settings", async (req) => {
    const b = settingsBody.parse(req.body);
    return campaigns(req, req.params.slug, async ({ tx, org }) => {
      await sql`SELECT app.set_email_settings(${org.id}::uuid, ${b.fromName}, ${b.replyTo}, ${b.mailingAddress})`.execute(
        tx,
      );
      return { saved: true };
    });
  });

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/email/audience", async (req) => {
    const a = audienceSchema.parse(req.body);
    return campaigns(req, req.params.slug, async ({ tx, org }) => {
      await checkAudience(tx, org.id, a);
      return audienceSummary(tx, org.id, a);
    });
  });

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/email/suppressions", async (req) =>
    campaigns(req, req.params.slug, async ({ tx }) => ({
      suppressions: (
        await tx
          .selectFrom("email_suppressions")
          .select(["id", "email", "reason", "detail", "created_at"])
          .orderBy("created_at", "desc")
          .limit(500)
          .execute()
      ).map((r) => ({
        id: r.id,
        email: r.email,
        reason: r.reason,
        detail: r.detail,
        createdAt: r.created_at,
      })),
    })),
  );

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/email/suppressions/:id",
    async (req) =>
      campaigns(req, req.params.slug, async ({ tx, org }) => {
        const r = await tx
          .deleteFrom("email_suppressions")
          .where("id", "=", uuid(req.params.id))
          .where("org_id", "=", org.id)
          .returning(["id", "email"])
          .executeTakeFirst();
        if (!r) throw new ApiError(409, "cannot_lift_complaint");
        await sql`SELECT app.write_audit(${org.id}::uuid, 'email.suppression_lifted', 'email_suppressions', ${r.id}, NULL, ${JSON.stringify({ email: r.email })}::jsonb)`.execute(
          tx,
        );
        return { lifted: true };
      }),
  );

  // --- Templates -------------------------------------------------------------

  const templateJson = (t: {
    id: string;
    name: string;
    subject: string;
    preheader: string;
    blocks: EmailBlock[];
    updated_at: Date;
  }) => ({
    id: t.id,
    name: t.name,
    subject: t.subject,
    preheader: t.preheader,
    blocks: t.blocks,
    updatedAt: t.updated_at,
  });

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/templates", async (req) =>
    campaigns(req, req.params.slug, async ({ tx }) => ({
      templates: (
        await tx
          .selectFrom("templates")
          .selectAll()
          .where("channel", "=", "email")
          .where("archived_at", "is", null)
          .orderBy("name")
          .execute()
      ).map(templateJson),
    })),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/templates", async (req, reply) => {
    const b = templateBody.parse(req.body);
    const t = await campaigns(req, req.params.slug, ({ tx, org, id }) =>
      tx
        .insertInto("templates")
        .values({ org_id: org.id, ...b, blocks: JSON.stringify(b.blocks), created_by: id.userId })
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
    return reply.status(201).send({ template: templateJson(t) });
  });

  app.put<{ Params: { slug: string; id: string } }>("/api/ws/:slug/templates/:id", async (req) => {
    const b = templateBody.parse(req.body);
    return campaigns(req, req.params.slug, async ({ tx }) => {
      const t = await tx
        .updateTable("templates")
        .set({ ...b, blocks: JSON.stringify(b.blocks) })
        .where("id", "=", uuid(req.params.id))
        .returningAll()
        .executeTakeFirst();
      if (!t) throw new ApiError(404, "not_found");
      return { template: templateJson(t) };
    });
  });

  app.delete<{ Params: { slug: string; id: string } }>("/api/ws/:slug/templates/:id", async (req) =>
    campaigns(req, req.params.slug, async ({ tx }) => {
      const t = await tx
        .updateTable("templates")
        .set({ archived_at: new Date() })
        .where("id", "=", uuid(req.params.id))
        .returning("id")
        .executeTakeFirst();
      if (!t) throw new ApiError(404, "not_found");
      return { archived: true };
    }),
  );

  // --- Campaigns -------------------------------------------------------------

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/campaigns", async (req) =>
    campaigns(req, req.params.slug, async ({ tx, org, role }) => {
      const list = await tx
        .selectFrom("campaigns as c")
        .leftJoin("users as su", "su.id", "c.submitted_by")
        .leftJoin("users as au", "au.id", "c.approved_by")
        .selectAll("c")
        .select(["su.name as submitted_by_name", "au.name as approved_by_name"])
        .where("c.org_id", "=", org.id)
        .orderBy("c.created_at", "desc")
        .limit(200)
        .execute();
      const counts = list.length
        ? await sql<{ campaign_id: string; sent: string; opened: string; unsubscribed: string }>`
            SELECT campaign_id,
              count(*) FILTER (WHERE status IN ('sent', 'delivered', 'bounced', 'complained')) AS sent,
              count(*) FILTER (WHERE opened_at IS NOT NULL) AS opened,
              count(*) FILTER (WHERE unsubscribed_at IS NOT NULL) AS unsubscribed
            FROM campaign_sends WHERE org_id = ${org.id}::uuid GROUP BY campaign_id`.execute(tx)
        : { rows: [] };
      const by = new Map(counts.rows.map((r) => [r.campaign_id, r]));
      return {
        campaigns: list.map((c) => {
          const n = by.get(c.id);
          return {
            ...campaignJson(c as unknown as CampaignRow),
            sent: Number(n?.sent ?? 0),
            opened: Number(n?.opened ?? 0),
            unsubscribed: Number(n?.unsubscribed ?? 0),
          };
        }),
        quota: await campaignQuota(tx, org.id),
        canApprove: role === "owner",
      };
    }),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/campaigns", async (req, reply) => {
    const b = z
      .object({ name: z.string().trim().min(1).max(120), templateId: z.string().uuid().optional() })
      .parse(req.body);
    const c = await campaigns(req, req.params.slug, async ({ tx, org, id }) => {
      const t = b.templateId
        ? await tx
            .selectFrom("templates")
            .selectAll()
            .where("id", "=", b.templateId)
            .where("archived_at", "is", null)
            .executeTakeFirst()
        : null;
      if (b.templateId && !t) throw new ApiError(422, "unknown_template");
      return tx
        .insertInto("campaigns")
        .values({
          org_id: org.id,
          name: b.name,
          template_id: t?.id ?? null,
          subject: t?.subject ?? "",
          preheader: t?.preheader ?? "",
          blocks: JSON.stringify(t?.blocks ?? []),
          created_by: id.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    });
    return reply.status(201).send({ id: c.id });
  });

  app.get<{ Params: { slug: string; id: string } }>("/api/ws/:slug/campaigns/:id", async (req) =>
    campaigns(req, req.params.slug, async (w) => {
      const c = await loadCampaign(w, req.params.id);
      const results = (
        await sql<{ r: unknown }>`SELECT app.campaign_results(${c.id}::uuid) AS r`.execute(w.tx)
      ).rows[0]!.r;
      const settings = await emailSettings(w.tx, w.org.id);
      return {
        campaign: campaignJson(c),
        audienceSummary: ["draft", "pending_approval", "scheduled"].includes(c.status)
          ? await audienceSummary(w.tx, w.org.id, c.audience)
          : null,
        results,
        unknownMergeFields: unknownMergeFields([
          c.subject,
          c.preheader,
          ...c.blocks.map((b) => ("text" in b ? b.text : "")),
        ]),
        settingsReady: Boolean(settings.mailing_address),
        quota: await campaignQuota(w.tx, w.org.id),
        canApprove: w.role === "owner",
      };
    }),
  );

  app.put<{ Params: { slug: string; id: string } }>("/api/ws/:slug/campaigns/:id", async (req) => {
    const b = campaignBody.parse(req.body);
    return campaigns(req, req.params.slug, async (w) => {
      await checkAudience(w.tx, w.org.id, b.audience);
      const before = await loadCampaign(w, req.params.id);
      if (["sending", "sent", "cancelled"].includes(before.status))
        throw new ApiError(409, "campaign_locked");
      await w.tx
        .updateTable("campaigns")
        .set({
          name: b.name,
          subject: b.subject,
          preheader: b.preheader,
          blocks: JSON.stringify(b.blocks),
          audience: JSON.stringify(b.audience),
          scheduled_for: b.scheduledFor,
        })
        .where("id", "=", before.id)
        .execute();
      const after = await loadCampaign(w, before.id);
      return {
        campaign: campaignJson(after),
        // Edits after submitting or approving need a fresh approval.
        backToDraft: before.status !== "draft" && after.status === "draft",
      };
    });
  });

  /** The email as one recipient would see it (a real contact, or sample values). */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/campaigns/:id/preview",
    async (req) => {
      const { contactId } = z
        .object({ contactId: z.string().uuid().optional() })
        .parse(req.body ?? {});
      return campaigns(req, req.params.slug, async (w) => {
        const c = await loadCampaign(w, req.params.id);
        const settings = await emailSettings(w.tx, w.org.id);
        let vars: { first_name?: string; last_name?: string } = {
          first_name: "Sam",
          last_name: "Sample",
        };
        if (contactId) {
          const ct = await w.tx
            .selectFrom("contacts")
            .select(["first_name", "last_name"])
            .where("id", "=", contactId)
            .executeTakeFirst();
          if (!ct) throw new ApiError(404, "not_found");
          vars = ct;
        }
        const common = {
          subject: c.subject,
          preheader: c.preheader,
          vars,
          orgName: w.org.name,
          mailingAddress: settings.mailing_address || "Your mailing address goes here",
          unsubscribeUrl: `${s.domains.base(w.org.slug)}/${w.org.slug}/unsubscribe`,
        };
        const design = await newsletterDesign(w.tx, c);
        const out = design
          ? renderNewsletter({ ...common, ...design })
          : renderEmail({
              ...common,
              blocks: c.blocks,
              reason: `You're getting this because you joined the ${w.org.name} email list.`,
            });
        return {
          ...out,
          from: fromFor(s.config.EMAIL_FROM, settings.from_name || w.org.name),
          replyTo: settings.reply_to ?? null,
        };
      });
    },
  );

  /** Sends one copy to the person asking, marked as a test. Never to anyone else. */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/campaigns/:id/test",
    async (req) => {
      const msg = await campaigns(req, req.params.slug, async (w) => {
        await throttle(w.tx, s, requestMeta(req).ip, `campaign-test:${w.id.userId}`, 10);
        const c = await loadCampaign(w, req.params.id);
        const design = await newsletterDesign(w.tx, c);
        if (!c.subject || (!design && !c.blocks.length))
          throw new ApiError(422, "missing_required:content");
        const settings = await emailSettings(w.tx, w.org.id);
        const common = {
          subject: c.subject,
          preheader: c.preheader,
          vars: { first_name: w.id.name.split(" ")[0] ?? "" },
          orgName: w.org.name,
          unsubscribeUrl: `${s.domains.base(w.org.slug)}/${w.org.slug}/unsubscribe`,
        };
        const out = design
          ? renderNewsletter({
              ...common,
              ...design,
              mailingAddress: settings.mailing_address ?? "",
            })
          : renderEmail({
              ...common,
              blocks: c.blocks,
              mailingAddress: settings.mailing_address,
              reason: "This is a test. Unsubscribe links in tests do nothing.",
            });
        return {
          to: w.id.email,
          from: fromFor(s.config.EMAIL_FROM, settings.from_name || w.org.name),
          replyTo: settings.reply_to ?? undefined,
          subject: `[Test] ${out.subject}`,
          text: out.text,
          html: out.html,
          tags: { kind: "campaign_test" },
        };
      });
      await s.email.send(msg);
      return { sentTo: msg.to };
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/campaigns/:id/submit",
    async (req) =>
      campaigns(req, req.params.slug, async (w) => {
        const c = await loadCampaign(w, req.params.id);
        if (
          unknownMergeFields([
            c.subject,
            c.preheader,
            ...c.blocks.map((b) => ("text" in b ? b.text : "")),
          ]).length
        )
          throw new ApiError(422, "unknown_merge_field");
        await sql`SELECT app.submit_campaign(${c.id}::uuid)`.execute(w.tx);
        return { campaign: campaignJson(await loadCampaign(w, c.id)) };
      }),
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/campaigns/:id/approve",
    async (req) => {
      const r = await campaigns(req, req.params.slug, async (w) => {
        const c = await loadCampaign(w, req.params.id);
        await sql`SELECT app.approve_campaign(${c.id}::uuid)`.execute(w.tx);
        return { campaign: campaignJson(await loadCampaign(w, c.id)) };
      });
      s.kickJobs?.();
      return r;
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/campaigns/:id/return",
    async (req) => {
      const { note } = z
        .object({ note: z.string().trim().max(1000).default("") })
        .parse(req.body ?? {});
      return campaigns(req, req.params.slug, async (w) => {
        const c = await loadCampaign(w, req.params.id);
        // The studio changes it by hand, so they need to know what.
        if (c.newsletter_id && note.length < 3) throw new ApiError(422, "say_what");
        await sql`SELECT app.return_campaign(${c.id}::uuid, ${note})`.execute(w.tx);
        return { campaign: campaignJson(await loadCampaign(w, c.id)) };
      });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/campaigns/:id/cancel",
    async (req) =>
      campaigns(req, req.params.slug, async (w) => {
        const c = await loadCampaign(w, req.params.id);
        await sql`SELECT app.cancel_campaign(${c.id}::uuid)`.execute(w.tx);
        return { campaign: campaignJson(await loadCampaign(w, c.id)) };
      }),
  );

  // --- Consents on a contact -------------------------------------------------

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/contacts/:id/consents",
    async (req) =>
      workspace(s, req, req.params.slug, async ({ tx, manage }) => {
        const contact = await tx
          .selectFrom("contacts")
          .select(["id", "email", "is_minor"])
          .where("id", "=", uuid(req.params.id))
          .executeTakeFirst();
        if (!contact) throw new ApiError(404, "not_found");
        const log = await tx
          .selectFrom("consents as k")
          .leftJoin("users as u", "u.id", "k.recorded_by")
          .select([
            "k.id",
            "k.channel",
            "k.purpose",
            "k.status",
            "k.wording",
            "k.source",
            "k.address",
            "k.created_at",
            "u.name as recorded_by",
          ])
          .where("k.contact_id", "=", contact.id)
          .orderBy("k.created_at", "desc")
          .execute();
        const current = (channel: string, purpose: string) =>
          log.find((l) => l.channel === channel && l.purpose === purpose)?.status ?? null;
        const suppressed =
          manage && contact.email
            ? await tx
                .selectFrom("email_suppressions")
                .select(["reason"])
                .where("email", "=", contact.email)
                .executeTakeFirst()
            : undefined;
        return {
          current: {
            emailMarketing: current("email", "marketing"),
            emailService: current("email", "service"),
          },
          suppressed: suppressed?.reason ?? null,
          canRecord: manage && !contact.is_minor,
          history: log.map((l) => ({
            id: l.id,
            channel: l.channel,
            purpose: l.purpose,
            status: l.status,
            wording: l.wording,
            source: l.source,
            address: l.address,
            recordedBy: l.recorded_by,
            at: l.created_at,
          })),
        };
      }),
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/contacts/:id/consents",
    async (req, reply) => {
      const b = z
        .object({
          channel: z.enum(["email", "sms"]).default("email"),
          purpose: z.enum(["service", "marketing"]),
          status: z.enum(["granted", "revoked"]),
          wording: z.string().trim().max(1000).default(""),
        })
        .parse(req.body);
      const r = await workspace(
        s,
        req,
        req.params.slug,
        async ({ tx }) =>
          (
            await sql<{
              r: unknown;
            }>`SELECT app.record_consent(${uuid(req.params.id)}::uuid, ${b.channel}, ${b.purpose}, ${b.status}, ${b.wording}) AS r`.execute(
              tx,
            )
          ).rows[0]!.r,
        { manage: true },
      );
      return reply.status(201).send(r);
    },
  );

  // --- Messages (workspace) --------------------------------------------------

  const messaging = <T>(req: FastifyRequest, slug: string, fn: (w: Workspace) => Promise<T>) =>
    workspace(s, req, slug, async (w) => {
      await requireModule(w.tx, w.org.id, "messaging");
      if (w.role === "volunteer") throw new ApiError(403, "not_allowed");
      return fn(w);
    });

  const messageRows = (tx: Tx, threadId: string) =>
    tx
      .selectFrom("messages as m")
      .leftJoin("users as u", "u.id", "m.author_user_id")
      .select([
        "m.id",
        "m.direction",
        "m.channel",
        "m.subject",
        "m.body_text",
        "m.status",
        "m.error",
        "m.from_email",
        "m.sender_verified",
        "m.read_at",
        "m.created_at",
        "u.name as author",
      ])
      .where("m.thread_id", "=", threadId)
      .orderBy("m.created_at")
      .limit(500)
      .execute();

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/inbox", async (req) =>
    messaging(req, req.params.slug, async ({ tx, org }) => {
      const threads = await sql<{
        id: string;
        contact_id: string;
        first_name: string;
        last_name: string;
        organization_name: string;
        email: string | null;
        last_message_at: Date | null;
        last_body: string | null;
        last_direction: string | null;
        unread: string;
      }>`
        SELECT t.id, t.contact_id, c.first_name, c.last_name, c.organization_name, c.email, t.last_message_at,
          lm.body_text AS last_body, lm.direction AS last_direction,
          (SELECT count(*) FROM messages u WHERE u.thread_id = t.id AND u.direction = 'inbound' AND u.read_at IS NULL) AS unread
        FROM message_threads t JOIN contacts c ON c.id = t.contact_id
        LEFT JOIN LATERAL (SELECT body_text, direction FROM messages m WHERE m.thread_id = t.id
                           ORDER BY m.created_at DESC LIMIT 1) lm ON true
        WHERE t.org_id = ${org.id}::uuid
        ORDER BY t.last_message_at DESC NULLS LAST LIMIT 200`.execute(tx);
      return {
        threads: threads.rows.map((t) => ({
          id: t.id,
          contactId: t.contact_id,
          contactName: displayName(t),
          lastMessageAt: t.last_message_at,
          preview: (t.last_body ?? "").slice(0, 140),
          lastDirection: t.last_direction,
          unread: Number(t.unread),
        })),
      };
    }),
  );

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/contacts/:id/messages",
    async (req) =>
      messaging(req, req.params.slug, async ({ tx, org }) => {
        const contact = await tx
          .selectFrom("contacts")
          .selectAll()
          .where("id", "=", uuid(req.params.id))
          .executeTakeFirst();
        if (!contact) throw new ApiError(404, "not_found");
        const can = (
          await sql<{
            ok: boolean;
          }>`SELECT app.can_message_contact(${contact.id}::uuid) AS ok`.execute(tx)
        ).rows[0]!.ok;
        if (!can) throw new ApiError(404, "not_found");
        const thread = await tx
          .selectFrom("message_threads")
          .select(["id"])
          .where("contact_id", "=", contact.id)
          .executeTakeFirst();
        const msgs = thread ? await messageRows(tx, thread.id) : [];
        if (thread && msgs.some((m) => m.direction === "inbound" && !m.read_at))
          await sql`SELECT app.mark_thread_read(${thread.id}::uuid)`.execute(tx);
        const suppressed = contact.email
          ? await tx
              .selectFrom("email_suppressions")
              .select("reason")
              .where("email", "=", contact.email)
              .where("org_id", "=", org.id)
              .executeTakeFirst()
          : undefined;
        return {
          contact: {
            id: contact.id,
            name: displayName(contact),
            email: contact.email,
            isMinor: contact.is_minor,
            hasPortal: Boolean(contact.portal_user_id),
          },
          channels: {
            email: Boolean(contact.email) && !contact.is_minor && !suppressed,
            portal: Boolean(contact.portal_user_id),
            sms: await textTarget(tx, org.id, contact.id),
          },
          suppressed: suppressed?.reason ?? null,
          messages: msgs.map((m) => ({
            id: m.id,
            direction: m.direction,
            channel: m.channel,
            subject: m.subject,
            body: m.body_text,
            status: m.status,
            error: m.error,
            fromEmail: m.from_email,
            senderVerified: m.sender_verified,
            author: m.author,
            createdAt: m.created_at,
          })),
        };
      }),
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/contacts/:id/messages",
    async (req, reply) => {
      const b = z
        .object({
          channel: z.enum(["email", "portal", "sms"]),
          subject: z.string().trim().max(200).default(""),
          body: z.string().trim().min(1, "Write a message.").max(20000),
        })
        .parse(req.body);
      const m = await messaging(req, req.params.slug, async ({ tx }) => {
        await throttle(tx, s, requestMeta(req).ip, `message:${req.params.slug}`, 120);
        return (
          await sql<{
            r: unknown;
          }>`SELECT app.send_message(${uuid(req.params.id)}::uuid, ${b.channel}, ${b.subject}, ${b.body}) AS r`.execute(
            tx,
          )
        ).rows[0]!.r;
      });
      if (b.channel !== "portal") s.kickJobs?.();
      return reply.status(201).send({ message: m });
    },
  );

  /**
   * Whether this person can get a text: texting is ready for the organization
   * and they agreed to texts at a number. The number is the one they agreed at.
   */
  async function textTarget(tx: Tx, orgId: string, contactId: string) {
    const r = (
      await sql<{
        r: { ready: boolean; quietStart: string; quietEnd: string; module: boolean };
        to: string | null;
      }>`SELECT app.sms_status(${orgId}::uuid) AS r,
           (SELECT CASE WHEN k.status = 'granted' THEN app.e164(k.address::text) END
              FROM consents k
             WHERE k.contact_id = ${contactId}::uuid AND k.channel = 'sms' AND k.purpose = 'service'
             ORDER BY k.created_at DESC, k.id DESC LIMIT 1) AS to`.execute(tx)
    ).rows[0]!;
    if (!r.r.module) return null;
    return {
      ready: r.r.ready,
      to: r.r.ready ? r.to : null,
      quietStart: r.r.quietStart,
      quietEnd: r.r.quietEnd,
    };
  }

  // --- Saved texts ---------------------------------------------------------------
  // Short texts owners and managers reuse in the inbox. Stored as templates with
  // the sms channel.

  const savedTexts = <T>(req: FastifyRequest, slug: string, fn: (w: Workspace) => Promise<T>) =>
    workspace(
      s,
      req,
      slug,
      async (w) => {
        await requireModule(w.tx, w.org.id, "messaging");
        await requireModule(w.tx, w.org.id, "sms");
        return fn(w);
      },
      { manage: true },
    );
  const savedTextBody = z.object({
    name: z.string().trim().min(1, "Name it.").max(100),
    body: z.string().trim().min(1, "Write the text.").max(640, "Keep texts to 640 characters."),
  });
  const savedTextJson = (t: {
    id: string;
    name: string;
    sms_body: string | null;
    updated_at: Date;
  }) => ({
    id: t.id,
    name: t.name,
    body: t.sms_body ?? "",
    updatedAt: t.updated_at,
  });

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/saved-texts", async (req) =>
    savedTexts(req, req.params.slug, async ({ tx }) => ({
      texts: (
        await tx
          .selectFrom("templates")
          .select(["id", "name", "sms_body", "updated_at"])
          .where("channel", "=", "sms")
          .where("archived_at", "is", null)
          .orderBy("name")
          .execute()
      ).map(savedTextJson),
    })),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/saved-texts", async (req, reply) => {
    const b = savedTextBody.parse(req.body);
    const t = await savedTexts(req, req.params.slug, ({ tx, org, id }) =>
      tx
        .insertInto("templates")
        .values({
          org_id: org.id,
          channel: "sms",
          name: b.name,
          sms_body: b.body,
          created_by: id.userId,
        })
        .returning(["id", "name", "sms_body", "updated_at"])
        .executeTakeFirstOrThrow(),
    );
    return reply.status(201).send({ text: savedTextJson(t) });
  });

  app.put<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/saved-texts/:id",
    async (req) => {
      const b = savedTextBody.parse(req.body);
      return savedTexts(req, req.params.slug, async ({ tx }) => {
        const t = await tx
          .updateTable("templates")
          .set({ name: b.name, sms_body: b.body })
          .where("id", "=", uuid(req.params.id))
          .where("channel", "=", "sms")
          .returning(["id", "name", "sms_body", "updated_at"])
          .executeTakeFirst();
        if (!t) throw new ApiError(404, "not_found");
        return { text: savedTextJson(t) };
      });
    },
  );

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/saved-texts/:id",
    async (req) =>
      savedTexts(req, req.params.slug, async ({ tx }) => {
        const t = await tx
          .updateTable("templates")
          .set({ archived_at: new Date() })
          .where("id", "=", uuid(req.params.id))
          .where("channel", "=", "sms")
          .returning("id")
          .executeTakeFirst();
        if (!t) throw new ApiError(404, "not_found");
        return { archived: true };
      }),
  );

  // --- Portal ----------------------------------------------------------------

  const member = <T>(req: FastifyRequest, org: string, fn: (tx: Tx, orgId: string) => Promise<T>) =>
    requireVerified(s, req).then((id) =>
      inOrgContext(s, req, id, org, async (tx, ref) => {
        if (ref.role !== "member") throw new ApiError(404, "not_found");
        return fn(tx, ref.id);
      }),
    );

  app.get<{ Params: { slug: string } }>("/api/portal/:slug/messages", async (req) =>
    member(req, req.params.slug, async (tx, orgId) => {
      await requireModule(tx, orgId, "messaging");
      const thread = await tx.selectFrom("message_threads").select("id").executeTakeFirst();
      const msgs = thread ? await messageRows(tx, thread.id) : [];
      return {
        messages: msgs.map((m) => ({
          id: m.id,
          fromMe: m.direction === "inbound",
          channel: m.channel,
          subject: m.subject,
          body: m.body_text,
          author: m.direction === "outbound" ? m.author : null,
          createdAt: m.created_at,
        })),
      };
    }),
  );

  app.post<{ Params: { slug: string } }>("/api/portal/:slug/messages", async (req, reply) => {
    const { body } = z
      .object({ body: z.string().trim().min(1, "Write a message.").max(5000) })
      .parse(req.body);
    const m = await member(
      req,
      req.params.slug,
      async (tx) =>
        (await sql<{ r: unknown }>`SELECT app.portal_send_message(${body}) AS r`.execute(tx))
          .rows[0]!.r,
    );
    return reply.status(201).send({ message: m });
  });

  app.get<{ Params: { slug: string } }>("/api/portal/:slug/email-preferences", async (req) =>
    member(req, req.params.slug, async (tx, orgId) => {
      const c = await tx
        .selectFrom("contacts")
        .select(["id", "email"])
        .where("org_id", "=", orgId)
        .where("portal_user_id", "=", sql<string>`app.me()`)
        .where("merged_into", "is", null)
        .executeTakeFirst();
      if (!c) throw new ApiError(404, "not_found");
      const last = await tx
        .selectFrom("consents")
        .select(["status", "created_at"])
        .where("contact_id", "=", c.id)
        .where("channel", "=", "email")
        .where("purpose", "=", "marketing")
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .executeTakeFirst();
      const on = (
        await sql<{
          on: boolean;
        }>`SELECT app.has_module(${orgId}::uuid, 'email_campaigns') AS on`.execute(tx)
      ).rows[0]!.on;
      return {
        available: on,
        email: c.email,
        marketing: last?.status === "granted",
        wording: on
          ? (
              await sql<{
                r: { wording: string };
              }>`SELECT app.public_newsletter(${req.params.slug}) AS r`.execute(tx)
            ).rows[0]!.r.wording
          : null,
      };
    }),
  );

  app.put<{ Params: { slug: string } }>("/api/portal/:slug/email-preferences", async (req) => {
    const { marketing } = z.object({ marketing: z.boolean() }).parse(req.body);
    return member(req, req.params.slug, async (tx, orgId) => {
      await requireModule(tx, orgId, "email_campaigns");
      const c = await tx
        .selectFrom("contacts")
        .select("id")
        .where("org_id", "=", orgId)
        .where("portal_user_id", "=", sql<string>`app.me()`)
        .where("merged_into", "is", null)
        .executeTakeFirstOrThrow();
      const wording = (
        await sql<{
          r: { wording: string };
        }>`SELECT app.public_newsletter(${req.params.slug}) AS r`.execute(tx)
      ).rows[0]!.r.wording;
      await sql`SELECT app.record_consent(${c.id}::uuid, 'email', 'marketing', ${marketing ? "granted" : "revoked"}, ${marketing ? wording : ""})`.execute(
        tx,
      );
      return { marketing };
    });
  });

  // --- Public: newsletter widget ---------------------------------------------

  const cors = (req: FastifyRequest, reply: FastifyReply, org: string) =>
    widgetCors(s, req, reply, org);

  for (const url of ["/api/public/orgs/:slug/newsletter"])
    app.options<{ Params: { slug: string } }>(url, async (req, reply) => {
      await cors(req, reply, req.params.slug);
      return reply.status(204).send();
    });

  app.get<{ Params: { slug: string } }>("/api/public/orgs/:slug/newsletter", async (req, reply) => {
    await cors(req, reply, req.params.slug);
    const r = await anon(req, (tx) =>
      sql<{ r: unknown }>`SELECT app.public_newsletter(${req.params.slug}) AS r`.execute(tx),
    );
    reply.header("cache-control", "public, max-age=60");
    return r.rows[0]!.r;
  });

  const CHECK_EMAIL = "Check your email. We sent a link to confirm your subscription.";

  app.post<{ Params: { slug: string } }>(
    "/api/public/orgs/:slug/newsletter",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      const b = z
        .object({
          email: z.string().trim().max(254).email("Enter an email address, like name@example.com."),
          firstName: z.string().trim().max(100).default(""),
          website: z.string().optional(),
        })
        .parse(req.body);
      const t = newConfirmToken();
      const r = await anon(req, async (tx) => {
        await throttle(tx, s, requestMeta(req).ip, `newsletter:${req.params.slug}`, 10);
        if (b.website) return null; // a bot filled the hidden field
        return (
          await sql<{
            r: {
              send: boolean;
              orgName: string;
              orgSlug?: string;
              email?: string;
              firstName?: string | null;
              replyTo?: string | null;
              fromName?: string;
            };
          }>`SELECT app.newsletter_signup(${req.params.slug}, ${b.email}, ${b.firstName}, ${t.hash}) AS r`.execute(
            tx,
          )
        ).rows[0]!.r;
      });
      if (r?.send && r.email && r.orgSlug) {
        const link = `${s.domains.base(r.orgSlug)}/${r.orgSlug}/confirm#token=${t.token}`;
        const out = renderEmail({
          subject: `Confirm your subscription to ${r.orgName}`,
          blocks: [
            { type: "paragraph", text: `Hi ${r.firstName || "there"},` },
            {
              type: "paragraph",
              text: `Please confirm you'd like email from ${r.orgName}. Until you do, we won't send you anything else.`,
            },
            { type: "button", text: "Yes, subscribe me", url: link },
            {
              type: "paragraph",
              text: "If you didn't ask for this, ignore this email and you won't hear from us. The link works for seven days.",
            },
          ],
          vars: {},
          orgName: r.orgName,
        });
        await s.email.send({
          to: r.email,
          from: fromFor(s.config.EMAIL_FROM, r.fromName || r.orgName),
          replyTo: r.replyTo ?? undefined,
          subject: out.subject,
          text: out.text,
          html: out.html,
          tags: { kind: "newsletter_confirm" },
        });
      }
      // The same answer whatever happened, so nobody can learn who is on the list.
      return reply.status(202).send({ ok: true, message: CHECK_EMAIL });
    },
  );

  app.post("/api/public/newsletter/confirm", async (req) => {
    const { token } = z.object({ token: tokenSchema }).parse(req.body);
    return anon(req, async (tx) => {
      await throttle(tx, s, requestMeta(req).ip, "newsletter-confirm", 30);
      return (
        await sql<{ r: unknown }>`SELECT app.newsletter_confirm(${hashToken(token)}) AS r`.execute(
          tx,
        )
      ).rows[0]!.r;
    });
  });

  // --- Public: unsubscribe ---------------------------------------------------

  app.post("/api/public/email/unsubscribe/info", async (req) => {
    const { token } = z.object({ token: tokenSchema }).parse(req.body);
    const r = await anon(req, async (tx) => {
      await throttle(tx, s, requestMeta(req).ip, "unsubscribe", 60);
      return (
        await sql<{ r: unknown }>`SELECT app.unsubscribe_info(${hashToken(token)}) AS r`.execute(tx)
      ).rows[0]?.r;
    });
    if (!r) throw new ApiError(404, "not_found");
    return r;
  });

  // Mail apps post here (RFC 8058) with a form body; the unsubscribe page posts JSON.
  app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string", bodyLimit: 4096 },
      (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))),
    );
    scope.post<{ Querystring: { t?: string } }>("/api/public/email/unsubscribe", async (req) => {
      const fromBody = (req.body as { token?: unknown } | undefined)?.token;
      const token = tokenSchema.parse(req.query.t ?? fromBody);
      return anon(req, async (tx) => {
        await throttle(tx, s, requestMeta(req).ip, "unsubscribe", 60);
        return (
          await sql<{ r: unknown }>`SELECT app.unsubscribe(${hashToken(token)}) AS r`.execute(tx)
        ).rows[0]!.r;
      });
    });
  });

  // --- Provider webhook ------------------------------------------------------

  app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "string", bodyLimit: 512 * 1024 },
      (_req, body, done) => done(null, body),
    );
    scope.post("/api/webhooks/resend", async (req, reply) => {
      const secret = s.config.RESEND_WEBHOOK_SECRET;
      if (!secret) throw new ApiError(503, "webhooks_not_configured");
      const raw = typeof req.body === "string" ? req.body : "";
      if (!verifyResendWebhook(secret, req.headers, raw)) throw new ApiError(401, "bad_signature");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new ApiError(400, "invalid_json");
      }
      const ev = parseResendEvent(parsed);
      const eventId = String(req.headers["svix-id"]);
      if (!ev) return reply.status(200).send({ ignored: true });
      return { result: await handleEvent(eventId, ev) };
    });
  });

  async function handleEvent(eventId: string, ev: EmailEvent): Promise<string> {
    if (ev.type === "received") {
      const key = replyKeyFrom(ev.to, s.config.REPLY_DOMAIN);
      if (!key || !ev.messageId) return "not_a_thread_reply";
      const full = s.email.fetchReceived ? await s.email.fetchReceived(ev.messageId) : null;
      if (!full) return "content_unavailable";
      const r = await system(
        async (tx) =>
          (
            await sql<{
              r: { stored: boolean; reason?: string };
            }>`SELECT app.receive_email(${key}, ${bareAddress(full.from)}, ${full.subject}, ${stripQuoted(full.text)}, ${`resend:${ev.messageId}`}) AS r`.execute(
              tx,
            )
          ).rows[0]!.r,
      );
      return r.stored ? "stored" : (r.reason ?? "ignored");
    }
    return system(
      async (tx) =>
        (
          await sql<{
            r: string;
          }>`SELECT app.apply_email_event('resend', ${eventId}, ${ev.type}, ${ev.messageId},
            ${ev.occurredAt.toISOString()}::timestamptz, ${ev.detail}, ${ev.permanent}) AS r`.execute(
            tx,
          )
        ).rows[0]!.r,
    );
  }
}
