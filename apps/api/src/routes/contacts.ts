import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql, type Tx } from "@pb/db";
import { ApiError } from "../lib/http.js";
import { sendInvitation, sendTempPassword } from "./orgs.js";
import { audit, displayName, itemRef, uuid, workspace, type Deps } from "./ws.js";
import * as S from "./schemas.js";

const opt = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const contactBody = z
  .object({
    kind: z.enum(["person", "organization"]),
    contactType: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    firstName: z.string().trim().max(100),
    lastName: z.string().trim().max(100),
    organizationName: z.string().trim().max(200),
    email: z
      .union([S.email, z.literal("")])
      .transform((v) => v || null)
      .nullable(),
    phone: z
      .string()
      .trim()
      .regex(/^(\+?[0-9 ().-]{7,25})?$/, "That phone number doesn't look right.")
      .transform((v) => v || null)
      .nullable(),
    addressLine1: opt(200),
    addressLine2: opt(200),
    city: opt(100),
    region: opt(100),
    postalCode: opt(20),
    preferredLanguage: opt(40),
    isMinor: z.boolean(),
    customFields: z.record(
      z.string(),
      z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]),
    ),
    assignedTo: z.string().uuid().nullable(),
    archived: z.boolean(),
  })
  .partial()
  .strict();

const COLUMNS: Record<string, string> = {
  kind: "kind",
  contactType: "contact_type",
  firstName: "first_name",
  lastName: "last_name",
  organizationName: "organization_name",
  email: "email",
  phone: "phone",
  addressLine1: "address_line1",
  addressLine2: "address_line2",
  city: "city",
  region: "region",
  postalCode: "postal_code",
  preferredLanguage: "preferred_language",
  isMinor: "is_minor",
  assignedTo: "assigned_to",
};

function toColumns(body: z.infer<typeof contactBody>) {
  const set: Record<string, unknown> = {};
  for (const [k, col] of Object.entries(COLUMNS)) {
    const v = (body as Record<string, unknown>)[k];
    if (v !== undefined) set[col] = v;
  }
  if (body.customFields) set.custom_fields = JSON.stringify(body.customFields);
  if (body.archived !== undefined) set.archived_at = body.archived ? new Date() : null;
  return set;
}

export function contactOut(
  c: Record<string, unknown> & {
    id: string;
    first_name: string;
    last_name: string;
    organization_name: string;
    email: string | null;
  },
) {
  return {
    id: c.id,
    name: displayName(c),
    kind: c.kind,
    contactType: c.contact_type,
    firstName: c.first_name,
    lastName: c.last_name,
    organizationName: c.organization_name,
    email: c.email,
    phone: c.phone,
    addressLine1: c.address_line1,
    addressLine2: c.address_line2,
    city: c.city,
    region: c.region,
    postalCode: c.postal_code,
    preferredLanguage: c.preferred_language,
    isMinor: c.is_minor,
    customFields: c.custom_fields,
    assignedTo: c.assigned_to,
    hasPortalAccess: c.portal_user_id !== null,
    source: c.source,
    archived: c.archived_at !== null,
    mergedInto: c.merged_into,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  };
}

export interface ContactFilters {
  q?: string;
  tags?: string[];
  type?: string;
  assigned?: string;
  archived?: boolean;
}

/** Contacts the caller can see, filtered. Row-level security does the narrowing. */
export function contactQuery(tx: Tx, orgId: string, meId: string, f: ContactFilters) {
  let q = tx
    .selectFrom("contacts as c")
    .selectAll("c")
    .where("c.org_id", "=", orgId)
    .where("c.merged_into", "is", null);
  q = f.archived ? q.where("c.archived_at", "is not", null) : q.where("c.archived_at", "is", null);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const digits = f.q.replace(/\D/g, "");
    q = q.where((eb) =>
      eb.or([
        eb(sql`c.first_name || ' ' || c.last_name`, "ilike", like),
        eb("c.organization_name", "ilike", like),
        eb(sql`c.email::text`, "ilike", like),
        ...(digits.length >= 4
          ? [eb(sql`regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g')`, "like", `%${digits}%`)]
          : []),
      ]),
    );
  }
  if (f.type) q = q.where("c.contact_type", "=", f.type);
  if (f.assigned === "me") q = q.where("c.assigned_to", "=", meId);
  else if (f.assigned === "none") q = q.where("c.assigned_to", "is", null);
  else if (f.assigned) q = q.where("c.assigned_to", "=", f.assigned);
  for (const tag of f.tags ?? []) {
    q = q.where((eb) =>
      eb.exists(
        eb
          .selectFrom("contact_tags as ct")
          .select("ct.tag_id")
          .whereRef("ct.contact_id", "=", "c.id")
          .where("ct.tag_id", "=", tag),
      ),
    );
  }
  return q;
}

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  tag: z.union([z.string().uuid(), z.array(z.string().uuid())]).optional(),
  type: z.string().max(40).optional(),
  assigned: z.string().max(40).optional(),
  segment: z.string().uuid().optional(),
  archived: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

async function tagsFor(tx: Tx, ids: string[]) {
  if (!ids.length) return new Map<string, { id: string; name: string }[]>();
  const rows = await tx
    .selectFrom("contact_tags as ct")
    .innerJoin("tags as t", "t.id", "ct.tag_id")
    .select(["ct.contact_id", "t.id", "t.name"])
    .where("ct.contact_id", "in", ids)
    .orderBy("t.name")
    .execute();
  const map = new Map<string, { id: string; name: string }[]>();
  for (const r of rows)
    map.set(r.contact_id, [...(map.get(r.contact_id) ?? []), { id: r.id, name: r.name }]);
  return map;
}

/** Latest consent answer per channel, from form submissions (until the Phase 3 consents table). */
async function consentFor(tx: Tx, contactId: string) {
  const subs = await tx
    .selectFrom("submissions")
    .select(["consents", "created_at"])
    .where("contact_id", "=", contactId)
    .orderBy("created_at", "desc")
    .execute();
  const out: Record<string, { granted: boolean; wording: string; at: string } | null> = {
    email: null,
    sms: null,
  };
  for (const s of subs)
    for (const c of s.consents)
      if (out[c.channel] === null)
        out[c.channel] = { granted: c.granted, wording: c.wording, at: c.at };
  return out;
}

/**
 * Possible duplicates: the same email, phone (7+ digits) or full name. Three
 * equality joins rather than one join on "any of these", so it stays fast for
 * organizations with thousands of contacts (each is a single hash join).
 */
export async function findDuplicates(tx: Tx, orgId: string, contactId?: string) {
  const rows = await sql<{ a: string; b: string; reason: string }>`
    WITH c AS (
      SELECT id, is_minor, email,
             regexp_replace(coalesce(phone, ''), '\\D', '', 'g') AS digits,
             lower(coalesce(first_name, '')) AS fn, lower(coalesce(last_name, '')) AS ln
      FROM contacts
      WHERE org_id = ${orgId}::uuid AND merged_into IS NULL AND archived_at IS NULL
    ), pairs AS (
      SELECT a.id AS a, b.id AS b, 'same email' AS reason, 1 AS rank
      FROM c a JOIN c b ON b.email = a.email AND a.id < b.id AND a.is_minor = b.is_minor
      WHERE a.email IS NOT NULL
      UNION ALL
      SELECT a.id, b.id, 'same phone', 2
      FROM c a JOIN c b ON b.digits = a.digits AND a.id < b.id AND a.is_minor = b.is_minor
      WHERE length(a.digits) >= 7
      UNION ALL
      SELECT a.id, b.id, 'same name', 3
      FROM c a JOIN c b ON b.fn = a.fn AND b.ln = a.ln AND a.id < b.id AND a.is_minor = b.is_minor
      WHERE a.fn <> '' AND a.ln <> ''
    )
    SELECT DISTINCT ON (a, b) a, b, reason FROM pairs
    WHERE ${contactId ?? null}::uuid IS NULL OR ${contactId ?? null}::uuid IN (a, b)
    ORDER BY a, b, rank
    LIMIT 100`.execute(tx);
  return rows.rows;
}

export function contactRoutes(app: FastifyInstance, s: Deps) {
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/contacts", async (req) => {
    const p = listQuery.parse(req.query);
    return workspace(s, req, req.params.slug, async ({ tx, org, id }) => {
      const filters: ContactFilters = {
        q: p.q,
        tags: p.tag ? (Array.isArray(p.tag) ? p.tag : [p.tag]) : [],
        type: p.type,
        assigned: p.assigned,
        archived: p.archived === "true",
      };
      if (p.segment) {
        const seg = await tx
          .selectFrom("saved_segments")
          .select("filters")
          .where("id", "=", p.segment)
          .executeTakeFirst();
        if (!seg) throw new ApiError(404, "not_found");
        const f = seg.filters as ContactFilters;
        Object.assign(filters, {
          q: filters.q || f.q,
          tags: [...(filters.tags ?? []), ...(f.tags ?? [])],
          type: filters.type || f.type,
          assigned: filters.assigned || f.assigned,
        });
      }
      const base = contactQuery(tx, org.id, id.userId, filters);
      const [rows, count] = await Promise.all([
        base
          .orderBy("c.last_name")
          .orderBy("c.first_name")
          .orderBy("c.id")
          .limit(p.limit)
          .offset(p.offset)
          .execute(),
        base
          .clearSelect()
          .select((eb) => eb.fn.countAll<string>().as("n"))
          .executeTakeFirstOrThrow(),
      ]);
      const tags = await tagsFor(
        tx,
        rows.map((r) => r.id),
      );
      return {
        total: Number(count.n),
        contacts: rows.map((c) => ({ ...contactOut(c), tags: tags.get(c.id) ?? [] })),
      };
    });
  });

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/contacts", async (req, reply) => {
    const body = contactBody.parse(req.body);
    const created = await workspace(s, req, req.params.slug, async ({ tx, org, id, manage }) => {
      const set = toColumns(body);
      // Staff add people to their own list.
      if (!manage) set.assigned_to = id.userId;
      const row = await tx
        .insertInto("contacts")
        .values({ ...set, org_id: org.id, created_by: id.userId, source: "manual" } as never)
        .returningAll()
        .executeTakeFirstOrThrow();
      return contactOut(row);
    });
    return reply.status(201).send(created);
  });

  app.get<{ Params: { slug: string; id: string } }>("/api/orgs/:slug/contacts/:id", async (req) => {
    const contactId = uuid(req.params.id);
    return workspace(s, req, req.params.slug, async ({ tx, org, manage }) => {
      const c = await tx
        .selectFrom("contacts")
        .selectAll()
        .where("id", "=", contactId)
        .executeTakeFirst();
      if (!c) throw new ApiError(404, "not_found");
      const [tags, rels, items, activities, files, consent, dupes] = await Promise.all([
        tagsFor(tx, [c.id]),
        tx
          .selectFrom("contact_relationships as r")
          .leftJoin("contacts as a", "a.id", "r.contact_id")
          .leftJoin("contacts as b", "b.id", "r.related_contact_id")
          .select([
            "r.id",
            "r.kind",
            "r.note",
            "r.contact_id",
            "r.related_contact_id",
            "a.first_name as a_first",
            "a.last_name as a_last",
            "a.organization_name as a_org",
            "b.first_name as b_first",
            "b.last_name as b_last",
            "b.organization_name as b_org",
          ])
          .where((eb) =>
            eb.or([eb("r.contact_id", "=", c.id), eb("r.related_contact_id", "=", c.id)]),
          )
          .execute(),
        tx
          .selectFrom("items as i")
          .innerJoin("stages as st", "st.id", "i.stage_id")
          .select([
            "i.id",
            "i.number",
            "i.title",
            "st.name as stage",
            "st.category",
            "i.updated_at",
          ])
          .where("i.contact_id", "=", c.id)
          .where("i.archived_at", "is", null)
          .orderBy("i.number", "desc")
          .execute(),
        tx
          .selectFrom("activities as a")
          .leftJoin("users as u", "u.id", "a.created_by")
          .leftJoin("items as i", "i.id", "a.item_id")
          .select([
            "a.id",
            "a.kind",
            "a.visibility",
            "a.sensitive",
            "a.body",
            "a.metadata",
            "a.created_at",
            "u.name as author",
            "i.number as item_number",
          ])
          .where("a.contact_id", "=", c.id)
          .orderBy("a.created_at", "desc")
          .limit(100)
          .execute(),
        tx
          .selectFrom("files")
          .select([
            "id",
            "filename",
            "content_type",
            "size_bytes",
            "visibility",
            "item_id",
            "created_at",
          ])
          .where("contact_id", "=", c.id)
          .where("deleted_at", "is", null)
          .orderBy("created_at", "desc")
          .execute(),
        consentFor(tx, c.id),
        manage ? findDuplicates(tx, org.id, c.id) : Promise.resolve([]),
      ]);
      if (activities.some((a) => a.sensitive))
        await audit(tx, org.id, "contact.sensitive_viewed", "contacts", c.id);
      const other = (r: (typeof rels)[number]) =>
        r.contact_id === c.id
          ? {
              id: r.related_contact_id,
              name: displayName({
                first_name: r.b_first ?? "",
                last_name: r.b_last ?? "",
                organization_name: r.b_org ?? "",
              }),
            }
          : {
              id: r.contact_id,
              name: displayName({
                first_name: r.a_first ?? "",
                last_name: r.a_last ?? "",
                organization_name: r.a_org ?? "",
              }),
            };
      return {
        contact: { ...contactOut(c), tags: tags.get(c.id) ?? [] },
        relationships: rels.map((r) => ({
          id: r.id,
          kind: r.kind,
          note: r.note,
          // "guardian_of" when this contact is the guardian; "has_guardian" when the other one is.
          direction: r.contact_id === c.id ? "of" : "has",
          other: other(r),
        })),
        items: items.map((i) => ({ ...i, ref: itemRef(i.number), updatedAt: i.updated_at })),
        timeline: activities.map((a) => ({
          id: a.id,
          kind: a.kind,
          visibility: a.visibility,
          sensitive: a.sensitive,
          body: a.body,
          metadata: a.metadata,
          author: a.author,
          itemRef: a.item_number ? itemRef(a.item_number) : null,
          at: a.created_at,
        })),
        files: files.map((f) => ({
          id: f.id,
          filename: f.filename,
          contentType: f.content_type,
          size: f.size_bytes,
          visibility: f.visibility,
          at: f.created_at,
        })),
        consent,
        duplicates: dupes.map((d) => ({ id: d.a === c.id ? d.b : d.a, reason: d.reason })),
        can: { manage, invite: manage && !c.is_minor && !!c.email && c.portal_user_id === null },
      };
    });
  });

  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/contacts/:id",
    async (req) => {
      const contactId = uuid(req.params.id);
      const body = contactBody.parse(req.body);
      return workspace(s, req, req.params.slug, async ({ tx }) => {
        const set = toColumns(body);
        if (!Object.keys(set).length) return { updated: false };
        if (body.customFields) {
          const before = await tx
            .selectFrom("contacts")
            .select("custom_fields")
            .where("id", "=", contactId)
            .executeTakeFirst();
          if (!before) throw new ApiError(404, "not_found");
          set.custom_fields = JSON.stringify({ ...before.custom_fields, ...body.customFields });
        }
        const row = await tx
          .updateTable("contacts")
          .set(set as never)
          .where("id", "=", contactId)
          .returningAll()
          .executeTakeFirst();
        if (!row) throw new ApiError(404, "not_found");
        return contactOut(row);
      });
    },
  );

  // Tags on a contact (creating the tag if an owner or manager names a new one).
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/contacts/:id/tags",
    async (req) => {
      const contactId = uuid(req.params.id);
      const body = z
        .object({
          tagId: z.string().uuid().optional(),
          name: z.string().trim().min(1).max(50).optional(),
        })
        .refine((b) => b.tagId || b.name, "Choose or name a tag.")
        .parse(req.body);
      return workspace(s, req, req.params.slug, async ({ tx, org, manage }) => {
        let tagId = body.tagId;
        if (!tagId && body.name) {
          const existing = await tx
            .selectFrom("tags")
            .select("id")
            .where("name", "=", body.name)
            .executeTakeFirst();
          if (existing) tagId = existing.id;
          else {
            if (!manage) throw new ApiError(403, "not_allowed");
            tagId = (
              await tx
                .insertInto("tags")
                .values({ org_id: org.id, name: body.name })
                .returning("id")
                .executeTakeFirstOrThrow()
            ).id;
          }
        }
        await tx
          .insertInto("contact_tags")
          .values({ org_id: org.id, contact_id: contactId, tag_id: tagId! })
          .onConflict((oc) => oc.doNothing())
          .execute();
        return { tagId };
      });
    },
  );

  app.delete<{ Params: { slug: string; id: string; tagId: string } }>(
    "/api/orgs/:slug/contacts/:id/tags/:tagId",
    async (req) => {
      const contactId = uuid(req.params.id);
      const tagId = uuid(req.params.tagId);
      return workspace(s, req, req.params.slug, async ({ tx }) => {
        await tx
          .deleteFrom("contact_tags")
          .where("contact_id", "=", contactId)
          .where("tag_id", "=", tagId)
          .execute();
        return { removed: true };
      });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/contacts/:id/relationships",
    async (req, reply) => {
      const contactId = uuid(req.params.id);
      const body = z
        .object({
          otherId: z.string().uuid(),
          kind: z.enum(["guardian", "household", "emergency_contact", "other"]),
          /** "of": this contact is the guardian of the other; "has": the other is this contact's guardian. */
          direction: z.enum(["of", "has"]).default("of"),
          note: z.string().trim().max(200).optional(),
        })
        .parse(req.body);
      const created = await workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org, id }) => {
          const [from, to] =
            body.direction === "of" ? [contactId, body.otherId] : [body.otherId, contactId];
          return tx
            .insertInto("contact_relationships")
            .values({
              org_id: org.id,
              contact_id: from,
              related_contact_id: to,
              kind: body.kind,
              note: body.note ?? null,
              created_by: id.userId,
            })
            .returning("id")
            .executeTakeFirstOrThrow();
        },
        { manage: true },
      );
      return reply.status(201).send(created);
    },
  );

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/relationships/:id",
    async (req) => {
      const relId = uuid(req.params.id);
      return workspace(
        s,
        req,
        req.params.slug,
        async ({ tx }) => {
          const r = await tx
            .deleteFrom("contact_relationships")
            .where("id", "=", relId)
            .returning("id")
            .executeTakeFirst();
          if (!r) throw new ApiError(404, "not_found");
          return { removed: true };
        },
        { manage: true },
      );
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/contacts/:id/notes",
    async (req, reply) => {
      const contactId = uuid(req.params.id);
      const body = noteBody.parse(req.body);
      const row = await workspace(s, req, req.params.slug, async ({ tx, org, id }) =>
        tx
          .insertInto("activities")
          .values({
            org_id: org.id,
            contact_id: contactId,
            kind: "note",
            visibility: body.sensitive ? "internal" : body.visibility,
            sensitive: body.sensitive,
            body: body.body,
            created_by: id.userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow(),
      );
      return reply.status(201).send(row);
    },
  );

  /** Owners and managers invite a contact to the portal. Never automatic. */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/contacts/:id/portal-invite",
    async (req) => {
      const contactId = uuid(req.params.id);
      const result = await workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org, id }) => {
          const r = (
            await sql<{
              r: { email: string };
            }>`SELECT app.invite_contact_to_portal(${contactId}::uuid) AS r`.execute(tx)
          ).rows[0]!.r;
          return { email: r.email, org, inviter: id.name };
        },
        { manage: true },
      );
      await sendInvitation(s, {
        to: result.email,
        orgName: result.org.name,
        orgSlug: result.org.slug,
        inviterName: result.inviter,
        role: "member",
      });
      return { invited: true };
    },
  );

  /** A customer who can't get in asks the business, which sends a temporary password. */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/contacts/:id/temp-password",
    async (req) => {
      const contactId = uuid(req.params.id);
      const send = await workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org }) => {
          const m = await tx
            .selectFrom("contacts as c")
            .innerJoin("memberships as m", "m.user_id", "c.portal_user_id")
            .select("m.id")
            .where("c.id", "=", contactId)
            .where("m.org_id", "=", org.id)
            .where("m.status", "<>", "removed")
            .executeTakeFirst();
          if (!m) throw new ApiError(404, "not_found");
          return sendTempPassword(s, tx, org.slug, m.id);
        },
        { manage: true },
      );
      return send();
    },
  );

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/duplicates", async (req) =>
    workspace(
      s,
      req,
      req.params.slug,
      async ({ tx, org }) => {
        const pairs = await findDuplicates(tx, org.id);
        const ids = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
        const rows = ids.length
          ? await tx.selectFrom("contacts").selectAll().where("id", "in", ids).execute()
          : [];
        const byId = new Map(rows.map((r) => [r.id, contactOut(r)]));
        return pairs.map((p) => ({ reason: p.reason, a: byId.get(p.a), b: byId.get(p.b) }));
      },
      { manage: true },
    ),
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/contacts/:id/merge",
    async (req) => {
      const keep = uuid(req.params.id);
      const { mergeId } = z.object({ mergeId: z.string().uuid() }).parse(req.body);
      return workspace(
        s,
        req,
        req.params.slug,
        async ({ tx }) => {
          await sql`SELECT app.merge_contacts(${keep}::uuid, ${mergeId}::uuid)`.execute(tx);
          return { merged: true };
        },
        { manage: true },
      );
    },
  );

  // Tags, custom fields and saved segments.
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/tags", async (req) =>
    workspace(s, req, req.params.slug, ({ tx }) =>
      tx.selectFrom("tags").select(["id", "name"]).orderBy("name").execute(),
    ),
  );
  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/tags", async (req, reply) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(50) }).parse(req.body);
    const row = await workspace(
      s,
      req,
      req.params.slug,
      ({ tx, org }) =>
        tx
          .insertInto("tags")
          .values({ org_id: org.id, name })
          .returning(["id", "name"])
          .executeTakeFirstOrThrow(),
      { manage: true },
    );
    return reply.status(201).send(row);
  });
  app.delete<{ Params: { slug: string; id: string } }>("/api/orgs/:slug/tags/:id", async (req) => {
    const tagId = uuid(req.params.id);
    return workspace(
      s,
      req,
      req.params.slug,
      async ({ tx }) => {
        await tx.deleteFrom("tags").where("id", "=", tagId).execute();
        return { removed: true };
      },
      { manage: true },
    );
  });

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/custom-fields", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx }) =>
      (
        await tx
          .selectFrom("custom_fields")
          .selectAll()
          .where("archived_at", "is", null)
          .orderBy("sort_order")
          .orderBy("label")
          .execute()
      ).map((f) => ({
        id: f.id,
        entity: f.entity,
        key: f.key,
        label: f.label,
        type: f.field_type,
        options: f.options,
      })),
    ),
  );
  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/custom-fields", async (req, reply) => {
    const body = z
      .object({
        entity: z.enum(["contact", "item"]),
        label: z.string().trim().min(1).max(80),
        type: z.enum(["text", "long_text", "number", "date", "select", "checkbox"]),
        options: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
      })
      .parse(req.body);
    const key =
      body.label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .replace(/^(\d)/, "f_$1")
        .slice(0, 40) || "field";
    const row = await workspace(
      s,
      req,
      req.params.slug,
      ({ tx, org }) =>
        tx
          .insertInto("custom_fields")
          .values({
            org_id: org.id,
            entity: body.entity,
            key,
            label: body.label,
            field_type: body.type,
            options: body.options,
          })
          .returning(["id", "key"])
          .executeTakeFirstOrThrow(),
      { manage: true },
    );
    return reply.status(201).send(row);
  });

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/segments", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx, id }) =>
      (await tx.selectFrom("saved_segments").selectAll().orderBy("name").execute()).map((g) => ({
        id: g.id,
        name: g.name,
        entity: g.entity,
        filters: g.filters,
        shared: g.shared,
        mine: g.owner_user_id === id.userId,
      })),
    ),
  );
  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/segments", async (req, reply) => {
    const body = z
      .object({
        name: z.string().trim().min(1).max(80),
        shared: z.boolean().default(false),
        filters: z
          .object({
            q: z.string().max(100).optional(),
            tags: z.array(z.string().uuid()).max(10).optional(),
            type: z.string().max(40).optional(),
            assigned: z.string().max(40).optional(),
          })
          .strict(),
      })
      .parse(req.body);
    const row = await workspace(s, req, req.params.slug, ({ tx, org, id }) =>
      tx
        .insertInto("saved_segments")
        .values({
          org_id: org.id,
          owner_user_id: id.userId,
          name: body.name,
          shared: body.shared,
          filters: JSON.stringify(body.filters),
        })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    return reply.status(201).send(row);
  });
  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/segments/:id",
    async (req) => {
      const segId = uuid(req.params.id);
      return workspace(s, req, req.params.slug, async ({ tx }) => {
        const r = await tx
          .deleteFrom("saved_segments")
          .where("id", "=", segId)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        return { removed: true };
      });
    },
  );

  /** People who can be assigned work (owners and managers see the full list). */
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/assignees", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx, org }) =>
      tx
        .selectFrom("memberships as m")
        .innerJoin("users as u", "u.id", "m.user_id")
        .select(["u.id", "u.name", "u.email", "m.role"])
        .where("m.org_id", "=", org.id)
        .where("m.status", "<>", "removed")
        .where("m.role", "in", ["owner", "manager", "staff", "volunteer"])
        .orderBy("u.name")
        .execute(),
    ),
  );
}

export const noteBody = z.object({
  body: z.string().trim().min(1, "Please write a note.").max(10000),
  visibility: z.enum(["internal", "shared"]).default("internal"),
  sensitive: z.boolean().default(false),
});
