import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Tx } from "@pb/db";
import { orgKey } from "@pb/providers";
import {
  inOrgContext,
  inUserContext,
  requestMeta,
  requireStudioAdmin,
  type Identity,
  type OrgRef,
} from "../context.js";
import {
  BadDesign,
  prepareDesign,
  renderNewsletter,
  type Check,
  type Picture,
} from "../domain/newsletter.js";
import { fromFor, type EmailSettings } from "../domain/messaging.js";
import { ApiError } from "../lib/http.js";
import { requireModule } from "./booking.js";
import { uuid, workspace, type Deps, type Workspace } from "./ws.js";

/**
 * Custom newsletters. The client fills in what it should say; the studio designs
 * it, uploads it and sends it for approval; the owner approves it on the same
 * page as any group email.
 */

const line = (max: number) => z.string().trim().max(max).default("");
const link = z
  .string()
  .trim()
  .max(500)
  .refine((u) => !u || /^https?:\/\/\S+$/i.test(u), "Paste a full link, starting with https://")
  .default("");
const briefBody = z
  .object({
    issue: z.string().trim().min(1, "Give this issue a name, like February.").max(120),
    brief: z
      .object({
        title: line(200),
        opening: line(3000),
        numbers: z
          .array(z.object({ number: line(40), what: line(120) }).strict())
          .max(12)
          .default([]),
        stories: z
          .array(z.object({ headline: line(200), words: line(6000), link }).strict())
          .max(10)
          .default([]),
        news: line(4000),
        dates: line(4000),
        button: line(80),
        buttonLink: link,
        video: link,
        brand: line(2000),
        sendBy: z
          .string()
          .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Choose a date.")
          .default(""),
      })
      .strict(),
  })
  .strict();

const fileOut = (f: { id: string; name: string; content_type: string; bytes: number }) => ({
  id: f.id,
  name: f.name,
  type: f.content_type,
  bytes: f.bytes,
});

const uploadedFile = (req: FastifyRequest<{ Querystring: { name?: string } }>) => {
  const name = z
    .string()
    .trim()
    .min(1)
    .max(255)
    .parse(req.query.name)
    .replace(/[\\/\r\n]/g, "_");
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new ApiError(422, "invalid_input");
  const type = (req.headers["content-type"] ?? "application/octet-stream").split(";")[0]!.trim();
  return { name, type, body: req.body };
};

export function newsletterRoutes(app: FastifyInstance, s: Deps) {
  const client = <T>(req: FastifyRequest, slug: string, fn: (w: Workspace) => Promise<T>) =>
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
  const studio = async <T>(
    req: FastifyRequest,
    slug: string,
    fn: (tx: Tx, org: OrgRef, id: Identity) => Promise<T>,
  ) => {
    const id = await requireStudioAdmin(s, req);
    return inOrgContext(s, req, id, slug, (tx, org) => fn(tx, org, id));
  };
  const load = async (tx: Tx, orgId: string, id: string) => {
    const n = await tx
      .selectFrom("newsletters")
      .selectAll()
      .where("id", "=", uuid(id))
      .where("org_id", "=", orgId)
      .executeTakeFirst();
    if (!n) throw new ApiError(404, "not_found");
    return n;
  };
  const files = async (tx: Tx, id: string) =>
    (
      await tx
        .selectFrom("newsletter_files")
        .select(["id", "name", "content_type", "bytes"])
        .where("newsletter_id", "=", id)
        .where("role", "=", "brief")
        .orderBy("created_at")
        .execute()
    ).map(fileOut);
  const pictureBase = `${(s.config.API_PUBLIC_URL ?? s.config.DASHBOARD_URL).replace(/\/$/, "")}/api/public/newsletter-pictures`;

  // ---- The client's side.
  app.get<{ Params: { slug: string } }>("/api/ws/:slug/newsletters", async (req) =>
    client(req, req.params.slug, async ({ tx, org }) => {
      const rows = await sql<{
        id: string;
        issue: string;
        status: string;
        sent_in_at: Date | null;
        updated_at: Date;
        campaign_id: string | null;
        campaign_status: string | null;
      }>`
        SELECT n.id, n.issue, n.status, n.sent_in_at, n.updated_at, c.id AS campaign_id, c.status AS campaign_status
        FROM newsletters n LEFT JOIN campaigns c ON c.newsletter_id = n.id AND c.status <> 'cancelled'
        WHERE n.org_id = ${org.id}::uuid ORDER BY n.created_at DESC LIMIT 100`.execute(tx);
      return {
        newsletters: rows.rows.map((n) => ({
          id: n.id,
          issue: n.issue,
          status: n.status,
          sentInAt: n.sent_in_at,
          updatedAt: n.updated_at,
          campaignId: n.campaign_id,
          campaignStatus: n.campaign_status,
        })),
      };
    }),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/newsletters", async (req, reply) => {
    const { issue } = z.object({ issue: briefBody.shape.issue }).strict().parse(req.body);
    const id = await client(req, req.params.slug, async ({ tx, org, id: me }) => {
      // What they told us about their brand last time carries over.
      const last = await tx
        .selectFrom("newsletters")
        .select("brief")
        .where("org_id", "=", org.id)
        .orderBy("created_at", "desc")
        .limit(1)
        .executeTakeFirst();
      const brand = typeof last?.brief.brand === "string" ? last.brief.brand : "";
      return (
        await tx
          .insertInto("newsletters")
          .values({
            org_id: org.id,
            issue,
            brief: JSON.stringify(brand ? { brand } : {}),
            created_by: me.userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    });
    return reply.status(201).send({ id });
  });

  app.get<{ Params: { slug: string; id: string } }>("/api/ws/:slug/newsletters/:id", async (req) =>
    client(req, req.params.slug, async ({ tx, org }) => {
      const n = await load(tx, org.id, req.params.id);
      return {
        id: n.id,
        issue: n.issue,
        status: n.status,
        brief: n.brief,
        sentInAt: n.sent_in_at,
        canChange: n.status !== "ready",
        files: await files(tx, n.id),
      };
    }),
  );

  app.put<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/newsletters/:id",
    async (req) => {
      const b = briefBody.parse(req.body);
      return client(req, req.params.slug, async ({ tx, org }) => {
        const n = await load(tx, org.id, req.params.id);
        const r = await tx
          .updateTable("newsletters")
          .set({ issue: b.issue, brief: JSON.stringify(b.brief) })
          .where("id", "=", n.id)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(409, "newsletter_sent_in");
        return { saved: true };
      });
    },
  );

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/newsletters/:id",
    async (req) => {
      const keys = await client(req, req.params.slug, async ({ tx, org }) => {
        const n = await load(tx, org.id, req.params.id);
        const k = await tx
          .selectFrom("newsletter_files")
          .select("storage_key")
          .where("newsletter_id", "=", n.id)
          .execute();
        const r = await tx
          .deleteFrom("newsletters")
          .where("id", "=", n.id)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(409, "newsletter_sent_in");
        return k.map((x) => x.storage_key);
      });
      await Promise.allSettled(keys.map((k) => s.storage.delete(k)));
      return { removed: true };
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/newsletters/:id/send-in",
    async (req) => {
      await client(req, req.params.slug, async ({ tx, org }) => {
        const n = await load(tx, org.id, req.params.id);
        const b = n.brief as Record<string, unknown>;
        const said = ["title", "opening", "news", "dates"].some((k) => b[k]);
        const lists = ["numbers", "stories"].some((k) => Array.isArray(b[k]) && b[k].length);
        if (!said && !lists && !(await files(tx, n.id)).length)
          throw new ApiError(422, "newsletter_empty");
        await sql`SELECT app.send_newsletter_brief(${n.id}::uuid)`.execute(tx);
      });
      s.kickJobs?.();
      return { sent: true };
    },
  );

  app.post<{ Params: { slug: string; id: string }; Querystring: { name?: string } }>(
    "/api/ws/:slug/newsletters/:id/files",
    async (req, reply) => {
      const f = uploadedFile(req);
      await client(req, req.params.slug, async ({ tx, org, id }) => {
        const n = await load(tx, org.id, req.params.id);
        if (n.status === "ready") throw new ApiError(409, "newsletter_sent_in");
        if ((await files(tx, n.id)).length >= 40) throw new ApiError(422, "too_many_files");
        const key = orgKey(org.id, "newsletters", randomUUID());
        await tx
          .insertInto("newsletter_files")
          .values({
            org_id: org.id,
            newsletter_id: n.id,
            role: "brief",
            name: f.name,
            content_type: f.type,
            bytes: f.body.length,
            storage_key: key,
            created_by: id.userId,
          })
          .execute();
        await s.storage.putObject(key, f.body, f.type);
      });
      return reply.status(201).send({ saved: true });
    },
  );

  app.delete<{ Params: { slug: string; id: string; file: string } }>(
    "/api/ws/:slug/newsletters/:id/files/:file",
    async (req) => {
      const key = await client(req, req.params.slug, async ({ tx, org }) => {
        const n = await load(tx, org.id, req.params.id);
        const r = await tx
          .deleteFrom("newsletter_files")
          .where("id", "=", uuid(req.params.file))
          .where("newsletter_id", "=", n.id)
          .returning("storage_key")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        return r.storage_key;
      });
      await s.storage.delete(key).catch(() => undefined);
      return { removed: true };
    },
  );

  // ---- The studio's side.
  app.get("/api/studio/newsletters", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const rows = await sql<{
        id: string;
        slug: string;
        org_name: string;
        issue: string;
        status: string;
        title: string;
        campaign_status: string | null;
        review_note: string | null;
        sent_in_at: Date | null;
        uploaded_at: Date | null;
        delivered_at: Date | null;
        send_at: Date | null;
        sent: number;
      }>`SELECT * FROM app.studio_newsletters()`.execute(tx);
      const orgs = await sql<{ slug: string; name: string }>`
        SELECT slug::text AS slug, name FROM organizations
        WHERE type <> 'studio' AND status <> 'archived' AND app.has_module(id, 'email_campaigns')
        ORDER BY name`.execute(tx);
      return {
        clients: orgs.rows,
        newsletters: rows.rows.map((n) => ({
          id: n.id,
          org: { slug: n.slug, name: n.org_name },
          issue: n.issue,
          title: n.title,
          campaignStatus: n.campaign_status,
          reviewNote: n.review_note,
          sentInAt: n.sent_in_at,
          uploadedAt: n.uploaded_at,
          deliveredAt: n.delivered_at,
          sendAt: n.send_at,
          sent: n.sent,
        })),
      };
    });
  });

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/newsletters/:id",
    async (req) =>
      studio(req, req.params.slug, async (tx, org) => {
        const n = await load(tx, org.id, req.params.id);
        return {
          id: n.id,
          issue: n.issue,
          brief: n.brief,
          sentInAt: n.sent_in_at,
          subject: n.subject,
          preheader: n.preheader,
          checks: n.checks,
          uploadedAt: n.uploaded_at,
          deliveredAt: n.delivered_at,
          files: await files(tx, n.id),
        };
      }),
  );

  /** A file the client sent in, for either side. */
  const download = async (tx: Tx, id: string, file: string) => {
    const f = await tx
      .selectFrom("newsletter_files")
      .select(["storage_key", "name"])
      .where("id", "=", uuid(file))
      .where("newsletter_id", "=", id)
      .where("role", "=", "brief")
      .executeTakeFirst();
    if (!f) throw new ApiError(404, "not_found");
    return s.storage.createDownloadUrl({
      key: f.storage_key,
      expiresInSeconds: 300,
      downloadName: f.name,
    });
  };
  app.get<{ Params: { slug: string; id: string; file: string } }>(
    "/api/ws/:slug/newsletters/:id/files/:file",
    async (req) =>
      client(req, req.params.slug, async ({ tx, org }) =>
        download(tx, (await load(tx, org.id, req.params.id)).id, req.params.file),
      ),
  );
  app.get<{ Params: { slug: string; id: string; file: string } }>(
    "/api/studio/orgs/:slug/newsletters/:id/files/:file",
    async (req) =>
      studio(req, req.params.slug, async (tx, org) =>
        download(tx, (await load(tx, org.id, req.params.id)).id, req.params.file),
      ),
  );

  /** Saves a design: an HTML file, or a ZIP with its pictures. Nobody at the client sees it yet. */
  app.post<{
    Params: { slug: string };
    Querystring: { id?: string; issue?: string; subject?: string; preheader?: string };
  }>("/api/studio/orgs/:slug/newsletters/design", async (req, reply) => {
    const q = z
      .object({
        id: z.string().uuid().optional(),
        issue: z.string().trim().min(1, "Name the issue, like February.").max(120),
        subject: z.string().trim().min(1, "Write the subject line.").max(200),
        preheader: z.string().trim().max(200).default(""),
      })
      .parse(req.query);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ApiError(422, "invalid_input");
    const body = req.body;
    const out = await studio(req, req.params.slug, async (tx, org) => {
      const made = new Map<Picture, { id: string; key: string }>();
      const host = (p: Picture) => {
        let m = made.get(p);
        if (!m) {
          const id = randomUUID();
          m = { id, key: orgKey(org.id, "newsletters", id) };
          made.set(p, m);
        }
        return `${pictureBase}/${m.id}`;
      };
      let d;
      try {
        d = prepareDesign(body, host);
      } catch (e) {
        if (e instanceof BadDesign)
          throw Object.assign(new ApiError(422, "invalid_input"), {
            issues: [{ path: "file", message: e.message }],
          });
        throw e;
      }
      const r = (
        await sql<{ r: { id: string; replaced: string[] } }>`
          SELECT app.save_newsletter_design(${org.id}::uuid, ${q.id ?? null}::uuid, ${q.issue}, ${q.subject},
            ${q.preheader}, ${d.html}, ${d.plain}, ${JSON.stringify(d.checks)}::jsonb,
            ${JSON.stringify(
              d.pictures.map((p) => ({
                ...made.get(p)!,
                name: p.name,
                type: p.type,
                bytes: p.data.length,
              })),
            )}::jsonb) AS r`.execute(tx)
      ).rows[0]!.r;
      // Inside the transaction: if storage fails, the last design stays.
      for (const p of d.pictures) await s.storage.putObject(made.get(p)!.key, p.data, p.type);
      return { ...r, checks: d.checks };
    });
    await Promise.allSettled(out.replaced.map((k) => s.storage.delete(k)));
    return reply.status(201).send({ id: out.id, checks: out.checks });
  });

  const preview = async (tx: Tx, org: OrgRef, id: string, me: Identity) => {
    const n = await load(tx, org.id, id);
    if (!n.html) throw new ApiError(409, "newsletter_not_ready");
    const o = await tx
      .selectFrom("organizations")
      .select("settings")
      .where("id", "=", org.id)
      .executeTakeFirstOrThrow();
    const e = ((o.settings as Record<string, unknown>).email ?? {}) as EmailSettings;
    const out = renderNewsletter({
      html: n.html,
      plain: n.plain,
      subject: n.subject,
      preheader: n.preheader,
      vars: { first_name: me.name.split(" ")[0] ?? "", last_name: "" },
      orgName: org.name,
      mailingAddress: e.mailing_address || "Their mailing address goes here",
      unsubscribeUrl: `${s.domains.base(org.slug)}/${org.slug}/unsubscribe`,
    });
    return {
      ...out,
      from: fromFor(s.config.EMAIL_FROM, e.from_name || org.name),
      checks: n.checks,
    };
  };
  app.get<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/newsletters/:id/preview",
    async (req) =>
      studio(req, req.params.slug, async (tx, org, me) => {
        const p = await preview(tx, org, req.params.id, me);
        return { subject: p.subject, html: p.html, from: p.from };
      }),
  );

  /** One copy to the person asking, marked as a test. */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/newsletters/:id/test",
    async (req) => {
      const { to, p } = await studio(req, req.params.slug, async (tx, org, me) => ({
        to: me.email,
        p: await preview(tx, org, req.params.id, me),
      }));
      await s.email.send({
        to,
        from: p.from,
        subject: `[Test] ${p.subject}`,
        html: p.html,
        text: p.text,
        tags: { kind: "campaign_test" },
      });
      return { sentTo: to };
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/newsletters/:id/deliver",
    async (req) => {
      await studio(req, req.params.slug, async (tx, org) => {
        const n = await load(tx, org.id, req.params.id);
        const bad = (n.checks as Check[]).filter((c) => c.must && !c.ok);
        if (bad.length)
          throw Object.assign(new ApiError(422, "invalid_input"), {
            issues: bad.map((c) => ({ path: "file", message: `${c.what}: ${c.detail}.` })),
          });
        await sql`SELECT app.deliver_newsletter(${n.id}::uuid)`.execute(tx);
      });
      s.kickJobs?.();
      return { delivered: true };
    },
  );

  // ---- Pictures inside an email people already have.
  app.get<{ Params: { id: string } }>("/api/public/newsletter-pictures/:id", async (req, reply) => {
    const id = uuid(req.params.id);
    const f = await withContext(
      s.db,
      { userId: null, ...requestMeta(req) },
      async (tx) =>
        (
          await sql<{
            storage_key: string;
            content_type: string;
          }>`SELECT * FROM app.newsletter_picture(${id}::uuid)`.execute(tx)
        ).rows[0],
    );
    const o = f && (await s.storage.getObject(f.storage_key));
    if (!f || !o) throw new ApiError(404, "not_found");
    reply.header("content-type", f.content_type);
    reply.header("cache-control", "public, max-age=31536000, immutable");
    reply.header("cross-origin-resource-policy", "cross-origin");
    return reply.send(Buffer.from(o.body));
  });
}
