import type { FastifyInstance, FastifyRequest } from "fastify";
import { sql, type Tx } from "@pb/db";
import { inOrgContext, requireVerified, type OrgRef } from "../context.js";
import { ApiError } from "../lib/http.js";
import { fileLink } from "./items.js";
import { displayName, itemRef, uuid, type Deps } from "./ws.js";

/**
 * The member portal. Members see their own records (and their dependents'),
 * the status of their requests, and only updates and files shared with them.
 * Every query selects portal-safe columns only; row-level security does the rest.
 */
function portal<T>(
  s: Deps,
  req: FastifyRequest,
  slug: string,
  fn: (tx: Tx, org: OrgRef) => Promise<T>,
) {
  return requireVerified(s, req).then((id) =>
    inOrgContext(s, req, id, slug, async (tx, org) => {
      if (org.role !== "member") throw new ApiError(404, "not_found");
      return fn(tx, org);
    }),
  );
}

function portalItems(tx: Tx) {
  return tx
    .selectFrom("items as i")
    .innerJoin("stages as st", "st.id", "i.stage_id")
    .innerJoin("contacts as c", "c.id", "i.contact_id")
    .select([
      "i.id",
      "i.number",
      "i.title",
      "st.portal_label as status",
      "st.category",
      "i.created_at",
      "i.stage_changed_at",
      "c.first_name",
      "c.last_name",
      "c.organization_name",
    ])
    .where("i.archived_at", "is", null);
}

export function portalRoutes(app: FastifyInstance, s: Deps) {
  app.get<{ Params: { slug: string } }>("/api/portal/:slug/home", async (req) =>
    portal(s, req, req.params.slug, async (tx, org) => {
      const [people, items, forms, modules] = await Promise.all([
        tx
          .selectFrom("contacts")
          .select(["id", "first_name", "last_name", "organization_name", "is_minor"])
          .where("merged_into", "is", null)
          .orderBy("is_minor")
          .orderBy("first_name")
          .execute(),
        portalItems(tx).orderBy("i.stage_changed_at", "desc").execute(),
        sql<{
          f: { slug: string; title: string; intro: string }[];
        }>`SELECT app.public_forms(${req.params.slug}) AS f`.execute(tx),
        sql<{
          messaging: boolean;
          email: boolean;
          booking: boolean;
          events: boolean;
          invoices: boolean;
          donations: boolean;
        }>`SELECT app.has_module(${org.id}::uuid, 'booking') AS booking,
                  app.has_module(${org.id}::uuid, 'events') AS events,
                  app.has_module(${org.id}::uuid, 'invoices') AS invoices,
                  app.has_module(${org.id}::uuid, 'donations') AS donations,
                  app.has_module(${org.id}::uuid, 'messaging') AS messaging,
                  app.has_module(${org.id}::uuid, 'email_campaigns') AS email`.execute(tx),
      ]);
      const on = modules.rows[0]!;
      return {
        people: people.map((p) => ({ id: p.id, name: displayName(p), isMinor: p.is_minor })),
        requests: items.map((i) => ({
          ref: itemRef(i.number),
          number: i.number,
          title: i.title,
          status: i.status,
          open: i.category === "open",
          for: displayName(i),
          submittedAt: i.created_at,
          updatedAt: i.stage_changed_at,
        })),
        forms: forms.rows[0]?.f ?? [],
        messaging: on.messaging || on.email,
        /** What this organization's plan includes, for the portal's menu. */
        areas: {
          booking: on.booking,
          events: on.events,
          invoices: on.invoices,
          donations: on.donations,
        },
      };
    }),
  );

  app.get<{ Params: { slug: string; number: string } }>(
    "/api/portal/:slug/requests/:number",
    async (req) =>
      portal(s, req, req.params.slug, async (tx) => {
        const n = Number(req.params.number.replace(/^R-/i, ""));
        if (!Number.isInteger(n) || n < 1) throw new ApiError(404, "not_found");
        const item = await portalItems(tx).where("i.number", "=", n).executeTakeFirst();
        if (!item) throw new ApiError(404, "not_found");
        const [updates, files] = await Promise.all([
          tx
            .selectFrom("activities")
            .select(["id", "kind", "body", "created_at"])
            .where("item_id", "=", item.id)
            .where("visibility", "=", "shared")
            .where("sensitive", "=", false)
            .orderBy("created_at", "desc")
            .execute(),
          tx
            .selectFrom("files")
            .select(["id", "filename", "size_bytes", "created_at"])
            .where("item_id", "=", item.id)
            .where("visibility", "=", "shared")
            .where("deleted_at", "is", null)
            .execute(),
        ]);
        return {
          request: {
            ref: itemRef(item.number),
            title: item.title,
            status: item.status,
            open: item.category === "open",
            for: displayName(item),
            submittedAt: item.created_at,
            updatedAt: item.stage_changed_at,
          },
          updates: updates.map((u) => ({
            id: u.id,
            kind: u.kind === "status_change" ? "status" : "message",
            body: u.body,
            at: u.created_at,
          })),
          files: files.map((f) => ({
            id: f.id,
            filename: f.filename,
            size: f.size_bytes,
            at: f.created_at,
          })),
        };
      }),
  );

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/portal/:slug/files/:id/link",
    async (req) => {
      const fileId = uuid(req.params.id);
      return portal(s, req, req.params.slug, async (tx) => ({
        url: (await fileLink(s, tx, fileId)).url,
      }));
    },
  );
}
