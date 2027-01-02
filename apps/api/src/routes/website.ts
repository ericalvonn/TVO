import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Tx } from "@pb/db";
import { orgKey } from "@pb/providers";
import { inOrgContext, requestMeta, requireStudioAdmin, type OrgRef } from "../context.js";
import {
  NoticeValue,
  VALUES,
  markPage,
  newKey,
  pagePath,
  scanPage,
  type Kind,
} from "../domain/website.js";
import { ApiError } from "../lib/http.js";
import { audit, uuid, workspace, type Deps, type Workspace } from "./ws.js";

/**
 * A client changing their website's words and photos. The studio sets up which
 * spots can change; owners and managers publish; staff changes wait for one of them.
 */

type Value = Record<string, unknown>;
const bad = (path: string, message: string) =>
  Object.assign(new ApiError(422, "invalid_input"), { issues: [{ path, message }] });

export function websiteRoutes(app: FastifyInstance, s: Deps) {
  const api = (s.config.API_PUBLIC_URL ?? s.config.DASHBOARD_URL).replace(/\/$/, "");
  const photoUrl = (id: string) => `${api}/api/public/site-photos/${id}`;
  const snippet = (slug: string) =>
    `<script src="${api}/widgets/site.js" data-org="${slug}" async></script>`;

  const editor = <T>(req: FastifyRequest, slug: string, fn: (w: Workspace) => Promise<T>) =>
    workspace(s, req, slug, async (w) => {
      if (!w.manage && w.role !== "staff") throw new ApiError(403, "not_allowed");
      return fn(w);
    });
  const site = (tx: Tx, orgId: string) =>
    tx.selectFrom("sites").selectAll().where("org_id", "=", orgId).executeTakeFirst();
  const fieldsOf = (tx: Tx, orgId: string, page: string) =>
    tx
      .selectFrom("site_fields")
      .selectAll()
      .where("org_id", "=", orgId)
      .where("page_id", "=", page)
      .orderBy("position")
      .execute();

  /** Addresses for every photo of ours in these values, for people signed in. */
  const photoLinks = async (tx: Tx, orgId: string, values: unknown) => {
    const ids = [
      ...new Set(
        [...JSON.stringify(values ?? null).matchAll(/"photo":"([0-9a-f-]{36})"/g)].map(
          (m) => m[1]!,
        ),
      ),
    ];
    if (!ids.length) return {};
    const rows = await tx
      .selectFrom("site_photos")
      .select(["id", "storage_key", "name"])
      .where("org_id", "=", orgId)
      .where("id", "in", ids)
      .execute();
    const out: Record<string, string> = {};
    for (const r of rows)
      out[r.id] = (
        await s.storage.createDownloadUrl({
          key: r.storage_key,
          expiresInSeconds: 3600,
          downloadName: r.name,
        })
      ).url;
    return out;
  };
  const changeOut = (c: {
    id: string;
    what: string;
    status: string;
    edits: unknown[];
    note: string;
    undid: string | null;
    created_at: Date;
    decided_at: Date | null;
    by: string | null;
  }) => ({
    id: c.id,
    what: c.what,
    status: c.status,
    edits: c.edits,
    note: c.note,
    undo: c.undid !== null,
    at: c.decided_at ?? c.created_at,
    by: c.by,
  });

  // ---- The client's side.
  app.get<{ Params: { slug: string } }>("/api/ws/:slug/website", async (req) =>
    editor(req, req.params.slug, async ({ tx, org, manage }) => {
      const w = await site(tx, org.id);
      if (!w?.is_on) return { on: false };
      const pages = await tx
        .selectFrom("site_pages as p")
        .select((e) => [
          "p.id",
          "p.title",
          "p.path",
          e
            .selectFrom("site_fields as f")
            .select(sql<number>`count(*)::int`.as("n"))
            .whereRef("f.page_id", "=", "p.id")
            .as("spots"),
        ])
        .where("p.org_id", "=", org.id)
        .orderBy(sql`p.path <> '/'`)
        .orderBy("p.title")
        .execute();
      const list = (status: "waiting" | "published" | "declined", limit: number) =>
        tx
          .selectFrom("site_changes as c")
          .leftJoin("users as u", "u.id", "c.created_by")
          .select([
            "c.id",
            "c.what",
            "c.status",
            "c.edits",
            "c.note",
            "c.undid",
            "c.created_at",
            "c.decided_at",
            "u.name as by",
          ])
          .where("c.org_id", "=", org.id)
          .where("c.status", "=", status)
          .orderBy("c.created_at", "desc")
          .limit(limit)
          .execute();
      const waiting = await list("waiting", 50);
      const recent = [...(await list("published", 15)), ...(await list("declined", 5))].sort(
        (a, b) => +(b.decided_at ?? b.created_at) - +(a.decided_at ?? a.created_at),
      );
      return {
        on: true,
        url: w.url,
        canPublish: manage,
        canChange: manage || w.staff_can_suggest,
        staffCanSuggest: w.staff_can_suggest,
        notice: w.notice,
        pages: pages.filter((p) => p.spots),
        waiting: waiting.map(changeOut),
        recent: recent.map(changeOut),
        photos: await photoLinks(
          tx,
          org.id,
          waiting.map((c) => c.edits),
        ),
      };
    }),
  );

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/website/pages/:id",
    async (req) =>
      editor(req, req.params.slug, async ({ tx, org }) => {
        const w = await site(tx, org.id);
        const p = await tx
          .selectFrom("site_pages")
          .select(["id", "title", "path"])
          .where("id", "=", uuid(req.params.id))
          .where("org_id", "=", org.id)
          .executeTakeFirst();
        if (!w?.is_on || !p) throw new ApiError(404, "not_found");
        const fields = (await fieldsOf(tx, org.id, p.id)).map((f) => ({
          id: f.id,
          kind: f.kind,
          label: f.label,
          value: f.live ?? f.original,
          original: f.original,
          changed: f.live !== null,
        }));
        return { ...p, url: w.url, fields, photos: await photoLinks(tx, org.id, fields) };
      }),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/website/changes", async (req, reply) => {
    const b = z
      .union([
        z
          .object({
            page: z.string().uuid(),
            edits: z
              .array(z.object({ field: z.string().uuid(), value: z.unknown() }).strict())
              .min(1)
              .max(200),
          })
          .strict(),
        z.object({ notice: NoticeValue }).strict(),
      ])
      .parse(req.body);
    const out = await editor(req, req.params.slug, async ({ tx, org }) => {
      let page: string | null = null;
      let edits: { field?: string; to: unknown }[];
      if ("notice" in b) edits = [{ to: b.notice }];
      else {
        page = b.page;
        const fields = new Map((await fieldsOf(tx, org.id, page)).map((f) => [f.id, f]));
        edits = b.edits.map((e) => {
          const f = fields.get(e.field);
          if (!f) throw new ApiError(404, "not_found");
          const v = VALUES[f.kind].safeParse(e.value);
          if (!v.success)
            throw bad(f.id, `${f.label}: ${v.error.issues[0]?.message ?? "Check this."}`);
          return { field: f.id, to: v.data };
        });
        // Photos from the site can only be ones that were already in that spot.
        for (const e of edits) {
          const f = fields.get(e.field!)!;
          const known = JSON.stringify([f.original, f.live]);
          for (const m of JSON.stringify(e.to).matchAll(/"src":("(?:[^"\\]|\\.)*")/g))
            if (f.kind !== "words" && f.kind !== "button" && !known.includes(`"src":${m[1]}`))
              throw bad(f.id, `${f.label}: Choose a photo.`);
        }
        const ids = [...JSON.stringify(edits).matchAll(/"photo":"([0-9a-f-]{36})"/g)].map(
          (m) => m[1]!,
        );
        if (ids.length) {
          const { n } = await tx
            .selectFrom("site_photos")
            .select(sql<number>`count(*)::int`.as("n"))
            .where("org_id", "=", org.id)
            .where("id", "in", ids)
            .executeTakeFirstOrThrow();
          if (n !== new Set(ids).size) throw new ApiError(404, "not_found");
        }
      }
      return (
        await sql<{
          r: { id: string; published: boolean };
        }>`SELECT app.save_site_change(${page}::uuid, ${JSON.stringify(edits)}::jsonb) AS r`.execute(
          tx,
        )
      ).rows[0]!.r;
    });
    s.kickJobs?.();
    return reply.status(201).send(out);
  });

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/website/changes/:id/decide",
    async (req) => {
      const b = z
        .object({ ok: z.boolean(), note: z.string().trim().max(1000).default("") })
        .strict()
        .parse(req.body);
      await editor(req, req.params.slug, async ({ tx }) =>
        sql`SELECT app.decide_site_change(${uuid(req.params.id)}::uuid, ${b.ok}, ${b.note})`.execute(
          tx,
        ),
      );
      return { done: true };
    },
  );
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/website/changes/:id/undo",
    async (req) => {
      await editor(req, req.params.slug, async ({ tx }) =>
        sql`SELECT app.undo_site_change(${uuid(req.params.id)}::uuid)`.execute(tx),
      );
      return { done: true };
    },
  );
  app.put<{ Params: { slug: string } }>("/api/ws/:slug/website/staff", async (req) => {
    const b = z.object({ on: z.boolean() }).strict().parse(req.body);
    await editor(req, req.params.slug, async ({ tx }) =>
      sql`SELECT app.set_site_staff(${b.on})`.execute(tx),
    );
    return { saved: true };
  });

  app.post<{ Params: { slug: string }; Querystring: { name?: string } }>(
    "/api/ws/:slug/website/photos",
    async (req, reply) => {
      const name = z.string().trim().min(1).max(255).parse(req.query.name);
      const body = req.body;
      if (!Buffer.isBuffer(body) || !body.length) throw new ApiError(422, "invalid_input");
      const type =
        body[0] === 0xff && body[1] === 0xd8
          ? "image/jpeg"
          : body.length > 12 && body.readUInt32BE(0) === 0x89504e47
            ? "image/png"
            : body.subarray(0, 4).toString("latin1") === "RIFF" &&
                body.subarray(8, 12).toString("latin1") === "WEBP"
              ? "image/webp"
              : null;
      if (!type) throw new ApiError(422, "photo_type");
      const id = randomUUID();
      const url = await editor(req, req.params.slug, async ({ tx, org, id: me }) => {
        const w = await site(tx, org.id);
        if (!w?.is_on) throw new ApiError(409, "website_off");
        const recent = await tx
          .selectFrom("site_photos")
          .select(sql<number>`count(*)::int`.as("n"))
          .where("org_id", "=", org.id)
          .where("created_at", ">", sql<Date>`now() - interval '1 day'`)
          .executeTakeFirstOrThrow();
        if (recent.n >= 300) throw new ApiError(422, "too_many_files");
        const key = orgKey(org.id, "website", id);
        await tx
          .insertInto("site_photos")
          .values({
            id,
            org_id: org.id,
            name: name.replace(/[\\/\r\n]/g, "_"),
            content_type: type,
            bytes: body.length,
            storage_key: key,
            created_by: me.userId,
          })
          .execute();
        await s.storage.putObject(key, body, type);
        return (await photoLinks(tx, org.id, [{ photo: id }]))[id]!;
      });
      return reply.status(201).send({ id, url });
    },
  );

  // ---- The studio sets it up.
  const studio = async <T>(
    req: FastifyRequest,
    slug: string,
    fn: (tx: Tx, org: OrgRef, me: string) => Promise<T>,
  ) => {
    const id = await requireStudioAdmin(s, req);
    return inOrgContext(s, req, id, slug, (tx, org) => fn(tx, org, id.userId));
  };
  const pageDetail = async (tx: Tx, org: OrgRef, id: string) => {
    const p = await tx
      .selectFrom("site_pages")
      .selectAll()
      .where("id", "=", uuid(id))
      .where("org_id", "=", org.id)
      .executeTakeFirst();
    if (!p) throw new ApiError(404, "not_found");
    const fields = await fieldsOf(tx, org.id, p.id);
    const scan = p.source ? scanPage(p.source) : null;
    return { p, fields, scan };
  };
  const pageOut = async (tx: Tx, org: OrgRef, id: string) => {
    const { p, fields, scan } = await pageDetail(tx, org, id);
    return {
      id: p.id,
      path: p.path,
      title: p.title,
      uploaded: p.source !== null,
      found: scan?.found ?? [],
      fields: fields.map((f) => ({
        id: f.id,
        key: f.key,
        kind: f.kind,
        label: f.label,
        spot: f.spot,
        changed: f.live !== null,
      })),
    };
  };

  app.get<{ Params: { slug: string } }>("/api/studio/orgs/:slug/website", async (req) =>
    studio(req, req.params.slug, async (tx, org) => {
      const w = await site(tx, org.id);
      const pages = await tx
        .selectFrom("site_pages as p")
        .select((e) => [
          "p.id",
          "p.title",
          "p.path",
          e
            .selectFrom("site_fields as f")
            .select(sql<number>`count(*)::int`.as("n"))
            .whereRef("f.page_id", "=", "p.id")
            .as("spots"),
        ])
        .where("p.org_id", "=", org.id)
        .orderBy(sql`p.path <> '/'`)
        .orderBy("p.title")
        .execute();
      return {
        name: org.name,
        url: w?.url ?? null,
        on: w?.is_on ?? false,
        snippet: snippet(org.slug),
        pages,
      };
    }),
  );

  app.put<{ Params: { slug: string } }>("/api/studio/orgs/:slug/website", async (req) => {
    const b = z
      .object({
        url: z
          .string()
          .trim()
          .max(300)
          .transform((u, ctx) => {
            try {
              const x = new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`);
              if (!/^https?:$/.test(x.protocol) || !x.hostname.includes(".")) throw new Error();
              return x.origin;
            } catch {
              ctx.addIssue({ code: "custom", message: "Enter the website's address." });
              return z.NEVER;
            }
          }),
        on: z.boolean(),
      })
      .strict()
      .parse(req.body);
    return studio(req, req.params.slug, async (tx, org, me) => {
      await tx
        .insertInto("sites")
        .values({ org_id: org.id, url: b.url, is_on: b.on, created_by: me })
        .onConflict((c) => c.column("org_id").doUpdateSet({ url: b.url, is_on: b.on }))
        .execute();
      await audit(tx, org.id, "website.set_up", "sites", org.id, { url: b.url, on: b.on });
      return { saved: true };
    });
  });

  /** A page's file, to pick spots from. Sending the same page again keeps its spots by their marks. */
  app.post<{ Params: { slug: string }; Querystring: { path?: string; title?: string } }>(
    "/api/studio/orgs/:slug/website/pages",
    async (req, reply) => {
      const q = z
        .object({
          path: z.string().trim().min(1, "Enter the page's address, like /about.").max(300),
          title: z.string().trim().max(120).default(""),
        })
        .parse(req.query);
      const html = Buffer.isBuffer(req.body)
        ? req.body.toString("utf8").replace(/^\ufeff/, "")
        : "";
      if (html && (!/<(html|body|div|section|main|h1|p)\b/i.test(html) || html.includes("\0")))
        throw bad("file", "That isn't an HTML page.");
      if (html.length > 2_000_000) throw bad("file", "That page is too big. Keep it under 2 MB.");
      const path = pagePath(q.path);
      const scan = html ? scanPage(html) : null;
      const out = await studio(req, req.params.slug, async (tx, org) => {
        if (!(await site(tx, org.id))) throw new ApiError(409, "website_off");
        const title = q.title || scan?.title || (path === "/" ? "Home" : path);
        const p = await tx
          .insertInto("site_pages")
          .values({ org_id: org.id, path, title, source: html || null })
          .onConflict((c) =>
            c.columns(["org_id", "path"]).doUpdateSet(html ? { title, source: html } : { title }),
          )
          .returning("id")
          .executeTakeFirstOrThrow();
        if (scan) {
          const used = new Set<number>();
          const byKey = new Map(scan.found.filter((f) => f.key).map((f) => [f.key!, f]));
          for (const f of await fieldsOf(tx, org.id, p.id)) {
            // An unmarked copy: the same kind of thing saying the same thing is the same spot.
            const same = JSON.stringify(f.original, Object.keys(f.original).sort());
            const at =
              byKey.get(f.key) ??
              scan.found.find(
                (x) =>
                  !x.key &&
                  !used.has(x.spot) &&
                  x.kind === f.kind &&
                  JSON.stringify(x.value, Object.keys(x.value).sort()) === same,
              );
            if (at) used.add(at.spot);
            await tx
              .updateTable("site_fields")
              .set(
                at && at.kind === f.kind && !f.live
                  ? { spot: at.spot, original: JSON.stringify(at.value) }
                  : { spot: at?.spot ?? null },
              )
              .where("id", "=", f.id)
              .execute();
          }
        }
        return pageOut(tx, org, p.id);
      });
      return reply.status(201).send(out);
    },
  );

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/website/pages/:id",
    async (req) => studio(req, req.params.slug, async (tx, org) => pageOut(tx, org, req.params.id)),
  );
  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/website/pages/:id",
    async (req) =>
      studio(req, req.params.slug, async (tx, org) => {
        const r = await tx
          .deleteFrom("site_pages")
          .where("id", "=", uuid(req.params.id))
          .where("org_id", "=", org.id)
          .returning("title")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        await audit(tx, org.id, "website.page_removed", "site_pages", req.params.id, {
          title: r.title,
        });
        return { removed: true };
      }),
  );

  /** The whole list of spots on a page. Ones left out are taken away. */
  app.put<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/website/pages/:id/spots",
    async (req) => {
      const { spots } = z
        .object({
          spots: z
            .array(
              z
                .object({
                  id: z.string().uuid().optional(),
                  spot: z.number().int().min(0).nullable().default(null),
                  kind: z.enum(["words", "button", "photo", "gallery"]),
                  label: z.string().trim().min(1, "Name every spot you picked.").max(120),
                })
                .strict(),
            )
            .max(200),
        })
        .strict()
        .parse(req.body);
      return studio(req, req.params.slug, async (tx, org) => {
        const { p, fields, scan } = await pageDetail(tx, org, req.params.id);
        const found = new Map((scan?.found ?? []).map((f) => [f.spot, f]));
        const mine = new Map(fields.map((f) => [f.id, f]));
        const taken = new Set(
          (
            await tx.selectFrom("site_fields").select("key").where("org_id", "=", org.id).execute()
          ).map((k) => k.key),
        );
        const picked = new Set(spots.map((x) => x.spot));
        const keep: string[] = [];
        for (const [position, x] of spots.entries()) {
          const at = x.spot === null ? null : found.get(x.spot);
          if (x.spot !== null && (!at || at.kind !== x.kind))
            throw new ApiError(422, "invalid_input");
          if (at && at.inside !== null && picked.has(at.inside))
            throw bad("spots", `"${x.label}" is part of a photo group you also picked. Keep one.`);
          const old = x.id
            ? mine.get(x.id)
            : fields.find((f) => x.spot !== null && f.spot === x.spot);
          if (x.id && !old) throw new ApiError(404, "not_found");
          if (old) {
            await tx
              .updateTable("site_fields")
              .set({ label: x.label, position, spot: x.spot })
              .where("id", "=", old.id)
              .execute();
            keep.push(old.id);
          } else {
            const key = at?.key && !taken.has(at.key) ? at.key : newKey(p.path, x.label, taken);
            taken.add(key);
            const r = await tx
              .insertInto("site_fields")
              .values({
                org_id: org.id,
                page_id: p.id,
                key,
                kind: x.kind as Kind,
                label: x.label,
                spot: x.spot,
                position,
                original: JSON.stringify(at?.value ?? {}),
              })
              .returning("id")
              .executeTakeFirstOrThrow();
            keep.push(r.id);
          }
        }
        let gone = tx
          .deleteFrom("site_fields")
          .where("org_id", "=", org.id)
          .where("page_id", "=", p.id);
        if (keep.length) gone = gone.where("id", "not in", keep);
        await gone.execute();
        await audit(tx, org.id, "website.spots_changed", "site_pages", p.id, {
          title: p.title,
          spots: keep.length,
        });
        return pageOut(tx, org, p.id);
      });
    },
  );

  /** The page's file with its spots marked, to put back on the website. */
  app.get<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/website/pages/:id/file",
    async (req, reply) => {
      const { html, name } = await studio(req, req.params.slug, async (tx, org) => {
        const { p, fields } = await pageDetail(tx, org, req.params.id);
        if (!p.source) throw new ApiError(404, "not_found");
        return {
          html: markPage(
            p.source,
            fields.flatMap((f) =>
              f.spot === null
                ? []
                : [{ spot: f.spot, key: f.key, kind: f.kind, live: f.live as Value | null }],
            ),
            { script: snippet(org.slug), photoUrl },
          ),
          name:
            p.path === "/"
              ? "index"
              : p.path
                  .split("/")
                  .pop()!
                  .replace(/\.html?$/i, ""),
        };
      });
      reply.header("content-type", "application/octet-stream");
      reply.header(
        "content-disposition",
        `attachment; filename="${name.replace(/[^\w.-]+/g, "-") || "page"}.html"`,
      );
      return reply.send(Buffer.from(html));
    },
  );

  // ---- The website itself asks for what's published. Nothing private, so any page may.
  const anon = <T>(req: FastifyRequest, fn: (tx: Tx) => Promise<T>) =>
    withContext(s.db, { userId: null, ...requestMeta(req) }, fn);

  app.get<{ Params: { slug: string }; Querystring: { path?: string } }>(
    "/api/public/orgs/:slug/website",
    async (req, reply) => {
      const path = pagePath(z.string().max(300).default("/").parse(req.query.path));
      const r = await anon(
        req,
        async (tx) =>
          (
            await sql<{
              r: { notice: Value | null; fields: Record<string, Value> } | null;
            }>`SELECT app.public_site(${req.params.slug}, ${path}) AS r`.execute(tx)
          ).rows[0]!.r,
      );
      reply.header("access-control-allow-origin", "*");
      reply.header("cross-origin-resource-policy", "cross-origin");
      reply.header("cache-control", "public, max-age=30");
      if (!r) return { notice: null, fields: {} };
      const shown = (v: Value): Value =>
        Array.isArray(v.photos)
          ? { ...v, photos: (v.photos as Value[]).map(shown) }
          : typeof v.photo === "string"
            ? { ...v, photo: undefined, src: photoUrl(v.photo) }
            : v;
      return {
        notice: r.notice,
        fields: Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [k, shown(v)])),
      };
    },
  );

  app.get<{ Params: { id: string } }>("/api/public/site-photos/:id", async (req, reply) => {
    const f = await anon(
      req,
      async (tx) =>
        (
          await sql<{
            storage_key: string;
            content_type: string;
          }>`SELECT * FROM app.public_site_photo(${uuid(req.params.id)}::uuid)`.execute(tx)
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
