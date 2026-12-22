import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql, type Tx } from "@pb/db";
import { LocalDiskStorageProvider, MAX_UPLOAD_BYTES, orgKey } from "@pb/providers";
import { ApiError } from "../lib/http.js";
import { statusUpdateEmail } from "../auth/emails.js";
import { noteBody } from "./contacts.js";
import { audit, displayName, itemRef, uuid, workspace, type Deps } from "./ws.js";

const itemPatch = z
  .object({
    stageId: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(10000).nullable(),
    contactId: z.string().uuid().nullable(),
    assignedTo: z.string().uuid().nullable(),
    priority: z.enum(["low", "normal", "high", "urgent"]),
    valueCents: z.number().int().min(0).max(1_000_000_000).nullable(),
    dueOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    customFields: z.record(
      z.string(),
      z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]),
    ),
    archived: z.boolean(),
  })
  .partial()
  .strict();

const PATCH_COLUMNS: Record<string, string> = {
  stageId: "stage_id",
  title: "title",
  description: "description",
  contactId: "contact_id",
  assignedTo: "assigned_to",
  priority: "priority",
  valueCents: "value_cents",
  dueOn: "due_on",
};

export async function pipelinesWithStages(tx: Tx) {
  const [pipelines, stages] = await Promise.all([
    tx
      .selectFrom("pipelines")
      .selectAll()
      .where("archived_at", "is", null)
      .orderBy("is_default", "desc")
      .orderBy("name")
      .execute(),
    tx.selectFrom("stages").selectAll().orderBy("sort_order").execute(),
  ]);
  return pipelines.map((p) => ({
    id: p.id,
    key: p.key,
    name: p.name,
    kind: p.kind,
    isDefault: p.is_default,
    stages: stages
      .filter((st) => st.pipeline_id === p.id)
      .map((st) => ({
        id: st.id,
        key: st.key,
        name: st.name,
        portalLabel: st.portal_label,
        category: st.category,
        notifyContact: st.notify_contact,
      })),
  }));
}

function itemsQuery(tx: Tx, orgId: string) {
  return tx
    .selectFrom("items as i")
    .innerJoin("stages as st", "st.id", "i.stage_id")
    .leftJoin("contacts as c", "c.id", "i.contact_id")
    .leftJoin("users as u", "u.id", "i.assigned_to")
    .select([
      "i.id",
      "i.number",
      "i.title",
      "i.description",
      "i.pipeline_id",
      "i.stage_id",
      "st.name as stage_name",
      "st.category",
      "i.priority",
      "i.value_cents",
      "i.due_on",
      "i.assigned_to",
      "u.name as assignee_name",
      "i.contact_id",
      "c.first_name",
      "c.last_name",
      "c.organization_name",
      "c.email as contact_email",
      "i.source",
      "i.custom_fields",
      "i.stage_changed_at",
      "i.closed_at",
      "i.archived_at",
      "i.created_at",
      "i.updated_at",
    ])
    .where("i.org_id", "=", orgId);
}

type ItemRow = Awaited<ReturnType<ReturnType<typeof itemsQuery>["executeTakeFirstOrThrow"]>>;

function itemOut(i: ItemRow) {
  return {
    id: i.id,
    number: i.number,
    ref: itemRef(i.number),
    title: i.title,
    description: i.description,
    pipelineId: i.pipeline_id,
    stageId: i.stage_id,
    stageName: i.stage_name,
    category: i.category,
    priority: i.priority,
    valueCents: i.value_cents,
    dueOn: i.due_on,
    assignedTo: i.assigned_to,
    assigneeName: i.assignee_name,
    contact: i.contact_id
      ? {
          id: i.contact_id,
          name: displayName({
            first_name: i.first_name ?? "",
            last_name: i.last_name ?? "",
            organization_name: i.organization_name ?? "",
            email: i.contact_email,
          }),
        }
      : null,
    source: i.source,
    customFields: i.custom_fields,
    stageChangedAt: i.stage_changed_at,
    closedAt: i.closed_at,
    archived: i.archived_at !== null,
    createdAt: i.created_at,
    updatedAt: i.updated_at,
  };
}

async function findItem(tx: Tx, orgId: string, numberParam: string) {
  const n = Number(numberParam.replace(/^R-/i, ""));
  if (!Number.isInteger(n) || n < 1) throw new ApiError(404, "not_found");
  const row = await itemsQuery(tx, orgId).where("i.number", "=", n).executeTakeFirst();
  if (!row) throw new ApiError(404, "not_found");
  return row;
}

/** Signed download link, after row-level security has let the caller see the file row. */
async function fileLink(s: Deps, tx: Tx, fileId: string) {
  const f = await tx
    .selectFrom("files")
    .select(["storage_key", "filename", "org_id"])
    .where("id", "=", fileId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!f) throw new ApiError(404, "not_found");
  const { url } = await s.storage.createDownloadUrl({
    key: f.storage_key,
    expiresInSeconds: 300,
    downloadName: f.filename,
  });
  return { url, orgId: f.org_id };
}

export function itemRoutes(app: FastifyInstance, s: Deps) {
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/pipelines", async (req) =>
    workspace(s, req, req.params.slug, ({ tx }) => pipelinesWithStages(tx)),
  );

  app.patch<{ Params: { slug: string; id: string } }>("/api/orgs/:slug/stages/:id", async (req) => {
    const stageId = uuid(req.params.id);
    const body = z
      .object({
        name: z.string().trim().min(1).max(60),
        portalLabel: z.string().trim().min(1).max(60),
        notifyContact: z.boolean(),
      })
      .partial()
      .strict()
      .parse(req.body);
    return workspace(
      s,
      req,
      req.params.slug,
      async ({ tx }) => {
        const set: Record<string, unknown> = {};
        if (body.name !== undefined) set.name = body.name;
        if (body.portalLabel !== undefined) set.portal_label = body.portalLabel;
        if (body.notifyContact !== undefined) set.notify_contact = body.notifyContact;
        const r = await tx
          .updateTable("stages")
          .set(set)
          .where("id", "=", stageId)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        return { updated: true };
      },
      { manage: true },
    );
  });

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/items", async (req) => {
    const p = z
      .object({
        pipeline: z.string().uuid().optional(),
        stage: z.string().uuid().optional(),
        assigned: z.string().max(40).optional(),
        contact: z.string().uuid().optional(),
        q: z.string().trim().max(100).optional(),
        status: z.enum(["open", "closed", "all"]).default("open"),
        limit: z.coerce.number().int().min(1).max(500).default(200),
      })
      .parse(req.query);
    return workspace(s, req, req.params.slug, async ({ tx, org, id }) => {
      let q = itemsQuery(tx, org.id).where("i.archived_at", "is", null);
      if (p.pipeline) q = q.where("i.pipeline_id", "=", p.pipeline);
      if (p.stage) q = q.where("i.stage_id", "=", p.stage);
      if (p.contact) q = q.where("i.contact_id", "=", p.contact);
      if (p.assigned === "me") q = q.where("i.assigned_to", "=", id.userId);
      else if (p.assigned === "none") q = q.where("i.assigned_to", "is", null);
      else if (p.assigned) q = q.where("i.assigned_to", "=", p.assigned);
      if (p.status === "open") q = q.where("st.category", "=", "open");
      if (p.status === "closed") q = q.where("st.category", "<>", "open");
      if (p.q) {
        const like = `%${p.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
        const n = Number(p.q.replace(/^R-/i, ""));
        q = q.where((eb) =>
          eb.or([
            eb("i.title", "ilike", like),
            eb(sql`c.first_name || ' ' || c.last_name`, "ilike", like),
            ...(Number.isInteger(n) && n > 0 ? [eb("i.number", "=", n)] : []),
          ]),
        );
      }
      const rows = await q.orderBy("i.stage_changed_at", "desc").limit(p.limit).execute();
      return rows.map(itemOut);
    });
  });

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/items", async (req, reply) => {
    const body = itemPatch
      .omit({ archived: true })
      .extend({
        title: z.string().trim().min(1).max(200),
        pipelineId: z.string().uuid().optional(),
      })
      .parse(req.body);
    const created = await workspace(s, req, req.params.slug, async ({ tx, org, id, manage }) => {
      const pipeline = body.pipelineId
        ? await tx
            .selectFrom("pipelines")
            .select("id")
            .where("id", "=", body.pipelineId)
            .executeTakeFirst()
        : await tx
            .selectFrom("pipelines")
            .select("id")
            .where("is_default", "=", true)
            .executeTakeFirst();
      if (!pipeline) throw new ApiError(404, "not_found");
      const stage = body.stageId
        ? body.stageId
        : (
            await tx
              .selectFrom("stages")
              .select("id")
              .where("pipeline_id", "=", pipeline.id)
              .orderBy("sort_order")
              .executeTakeFirstOrThrow()
          ).id;
      const row = await tx
        .insertInto("items")
        .values({
          org_id: org.id,
          pipeline_id: pipeline.id,
          stage_id: stage,
          title: body.title,
          description: body.description ?? null,
          contact_id: body.contactId ?? null,
          assigned_to: manage ? (body.assignedTo ?? null) : id.userId,
          priority: body.priority ?? "normal",
          value_cents: body.valueCents ?? null,
          due_on: body.dueOn ?? null,
          custom_fields: JSON.stringify(body.customFields ?? {}),
          source: "manual",
          created_by: id.userId,
        })
        .returning(["number"])
        .executeTakeFirstOrThrow();
      return { number: row.number, ref: itemRef(row.number) };
    });
    return reply.status(201).send(created);
  });

  app.get<{ Params: { slug: string; number: string } }>(
    "/api/orgs/:slug/items/:number",
    async (req) =>
      workspace(s, req, req.params.slug, async ({ tx, org, manage, role }) => {
        const item = await findItem(tx, org.id, req.params.number);
        const [timeline, submissions, files, pipelines] = await Promise.all([
          tx
            .selectFrom("activities as a")
            .leftJoin("users as u", "u.id", "a.created_by")
            .select([
              "a.id",
              "a.kind",
              "a.visibility",
              "a.sensitive",
              "a.body",
              "a.metadata",
              "a.created_at",
              "u.name as author",
            ])
            .where("a.item_id", "=", item.id)
            .orderBy("a.created_at", "desc")
            .execute(),
          tx
            .selectFrom("submissions as sb")
            .innerJoin("forms as f", "f.id", "sb.form_id")
            .select([
              "sb.id",
              "sb.answers",
              "sb.consents",
              "sb.created_at",
              "f.title",
              "f.id as form_id",
            ])
            .where("sb.item_id", "=", item.id)
            .orderBy("sb.created_at")
            .execute(),
          tx
            .selectFrom("files")
            .select(["id", "filename", "content_type", "size_bytes", "visibility", "created_at"])
            .where("item_id", "=", item.id)
            .where("deleted_at", "is", null)
            .orderBy("created_at", "desc")
            .execute(),
          pipelinesWithStages(tx),
        ]);
        // Field labels for submission answers (forms are readable by the workspace; RLS hides them from members).
        const formIds = [...new Set(submissions.map((x) => x.form_id))];
        const fields = formIds.length
          ? await tx
              .selectFrom("form_fields")
              .select(["form_id", "key", "label", "sort_order"])
              .where("form_id", "in", formIds)
              .orderBy("sort_order")
              .execute()
          : [];
        if (timeline.some((a) => a.sensitive))
          await audit(tx, org.id, "item.sensitive_viewed", "items", item.id);
        return {
          item: itemOut(item),
          pipeline: pipelines.find((p) => p.id === item.pipeline_id) ?? null,
          timeline: timeline.map((a) => ({
            id: a.id,
            kind: a.kind,
            visibility: a.visibility,
            sensitive: a.sensitive,
            body: a.body,
            metadata: a.metadata,
            author: a.author,
            at: a.created_at,
          })),
          submissions: submissions.map((x) => ({
            id: x.id,
            form: x.title,
            at: x.created_at,
            consents: x.consents,
            answers: fields
              .filter((f) => f.form_id === x.form_id && x.answers[f.key] !== undefined)
              .map((f) => ({ key: f.key, label: f.label, value: x.answers[f.key] })),
          })),
          files: files.map((f) => ({
            id: f.id,
            filename: f.filename,
            contentType: f.content_type,
            size: f.size_bytes,
            visibility: f.visibility,
            at: f.created_at,
          })),
          can: {
            manage,
            edit: manage || role === "staff",
            shareNotes: manage || role === "staff",
          },
        };
      }),
  );

  app.patch<{ Params: { slug: string; number: string } }>(
    "/api/orgs/:slug/items/:number",
    async (req) => {
      const body = itemPatch.parse(req.body);
      const result = await workspace(s, req, req.params.slug, async ({ tx, org }) => {
        const before = await findItem(tx, org.id, req.params.number);
        const set: Record<string, unknown> = {};
        for (const [k, col] of Object.entries(PATCH_COLUMNS)) {
          const v = (body as Record<string, unknown>)[k];
          if (v !== undefined) set[col] = v;
        }
        if (body.stageId) {
          const stage = await tx
            .selectFrom("stages")
            .select("pipeline_id")
            .where("id", "=", body.stageId)
            .executeTakeFirst();
          if (!stage) throw new ApiError(422, "invalid_input");
          set.pipeline_id = stage.pipeline_id;
        }
        if (body.customFields)
          set.custom_fields = JSON.stringify({ ...before.custom_fields, ...body.customFields });
        if (body.archived !== undefined) set.archived_at = body.archived ? new Date() : null;
        if (!Object.keys(set).length) return { updated: false as const };
        const r = await tx
          .updateTable("items")
          .set(set as never)
          .where("id", "=", before.id)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(403, "not_allowed");
        if (!body.stageId || body.stageId === before.stage_id) return { updated: true as const };

        // Status email, when the stage asks for one and the person can receive it.
        const notice = await sql<{
          notify_contact: boolean;
          portal_label: string;
          email: string | null;
          first_name: string;
          is_minor: boolean;
          has_portal: boolean;
        }>`
        SELECT st.notify_contact, st.portal_label, c.email::text AS email, c.first_name, c.is_minor,
               c.portal_user_id IS NOT NULL AS has_portal
        FROM items i JOIN stages st ON st.id = i.stage_id LEFT JOIN contacts c ON c.id = i.contact_id
        WHERE i.id = ${before.id}::uuid`.execute(tx);
        const n = notice.rows[0];
        if (!n?.notify_contact || !n.email || n.is_minor) return { updated: true as const };
        return {
          updated: true as const,
          email: {
            to: n.email,
            firstName: n.first_name,
            label: n.portal_label,
            title: before.title,
            ref: itemRef(before.number),
            portal: n.has_portal,
            org,
          },
        };
      });
      if ("email" in result && result.email) {
        const e = result.email;
        await s.email.send({
          ...statusUpdateEmail({
            to: e.to,
            firstName: e.firstName,
            orgName: e.org.name,
            ref: e.ref,
            title: e.title,
            status: e.label,
            portalUrl: e.portal ? `${s.config.PORTAL_URL.replace(/\/$/, "")}/${e.org.slug}` : null,
          }),
          from: s.config.EMAIL_FROM,
        });
        return { updated: true, emailed: true };
      }
      return { updated: result.updated };
    },
  );

  app.post<{ Params: { slug: string; number: string } }>(
    "/api/orgs/:slug/items/:number/notes",
    async (req, reply) => {
      const body = noteBody.parse(req.body);
      const row = await workspace(s, req, req.params.slug, async ({ tx, org, id }) => {
        const item = await findItem(tx, org.id, req.params.number);
        return tx
          .insertInto("activities")
          .values({
            org_id: org.id,
            item_id: item.id,
            kind: "note",
            visibility: body.sensitive ? "internal" : body.visibility,
            sensitive: body.sensitive,
            body: body.body,
            created_by: id.userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
      });
      return reply.status(201).send(row);
    },
  );

  /** Owners and managers change who can see a note (sensitive notes stay internal). */
  app.patch<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/activities/:id",
    async (req) => {
      const activityId = uuid(req.params.id);
      const body = z
        .object({ visibility: z.enum(["internal", "shared"]), sensitive: z.boolean() })
        .partial()
        .strict()
        .parse(req.body);
      return workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org }) => {
          const r = await tx
            .updateTable("activities")
            .set(body)
            .where("id", "=", activityId)
            .returning(["id", "visibility"])
            .executeTakeFirst();
          if (!r) throw new ApiError(404, "not_found");
          if (body.visibility === "shared")
            await audit(tx, org.id, "activity.shared", "activities", activityId);
          return { updated: true };
        },
        { manage: true },
      );
    },
  );

  // Files: the API receives the bytes, checks the caller may attach them, then stores them.
  app.addContentTypeParser(
    [
      "application/octet-stream",
      "application/pdf",
      "image/png",
      "image/jpeg",
      "text/plain",
      "text/csv",
    ],
    { parseAs: "buffer", bodyLimit: MAX_UPLOAD_BYTES },
    (_req, body, done) => done(null, body),
  );

  app.post<{ Params: { slug: string }; Querystring: Record<string, string> }>(
    "/api/orgs/:slug/files",
    async (req, reply) => {
      const p = z
        .object({
          name: z.string().trim().min(1).max(255),
          item: z.string().optional(),
          contact: z.string().uuid().optional(),
          visibility: z.enum(["internal", "shared"]).default("internal"),
        })
        .refine((v) => v.item || v.contact, "Attach the file to a record.")
        .parse(req.query);
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) throw new ApiError(422, "invalid_input");
      const contentType = (req.headers["content-type"] ?? "application/octet-stream")
        .split(";")[0]!
        .trim();
      const result = await workspace(s, req, req.params.slug, async ({ tx, org, id }) => {
        const item = p.item ? await findItem(tx, org.id, p.item) : null;
        const fileId = randomUUID();
        const key = orgKey(org.id, "files", fileId);
        await tx
          .insertInto("files")
          .values({
            id: fileId,
            org_id: org.id,
            storage_key: key,
            filename: p.name.replace(/[\\/\r\n]/g, "_"),
            content_type: contentType,
            size_bytes: body.length,
            contact_id: item ? null : (p.contact ?? null),
            item_id: item?.id ?? null,
            visibility: p.visibility,
            uploaded_by: id.userId,
          })
          .execute();
        // Store inside the transaction: if storage fails, the row is rolled back too.
        await s.storage.putObject(key, body, contentType);
        return { id: fileId };
      });
      return reply.status(201).send(result);
    },
  );

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/files/:id/link",
    async (req) => {
      const fileId = uuid(req.params.id);
      return workspace(s, req, req.params.slug, async ({ tx }) => ({
        url: (await fileLink(s, tx, fileId)).url,
      }));
    },
  );

  app.patch<{ Params: { slug: string; id: string } }>("/api/orgs/:slug/files/:id", async (req) => {
    const fileId = uuid(req.params.id);
    const body = z
      .object({
        visibility: z.enum(["internal", "shared"]).optional(),
        deleted: z.boolean().optional(),
      })
      .strict()
      .parse(req.body);
    return workspace(
      s,
      req,
      req.params.slug,
      async ({ tx }) => {
        const set: Record<string, unknown> = {};
        if (body.visibility) set.visibility = body.visibility;
        if (body.deleted) set.deleted_at = new Date();
        const r = await tx
          .updateTable("files")
          .set(set)
          .where("id", "=", fileId)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        return { updated: true };
      },
      { manage: true },
    );
  });

  /** Serves local-disk storage links (development and tests). Real storage serves its own. */
  app.get<{ Querystring: Record<string, string> }>("/api/storage/object", async (req, reply) => {
    const store = s.storage;
    if (!(store instanceof LocalDiskStorageProvider)) throw new ApiError(404, "not_found");
    const params = new URLSearchParams(req.query);
    const key = store.verify(params, "GET");
    if (!key) throw new ApiError(403, "link_expired");
    const obj = await store.getObject(key);
    if (!obj) throw new ApiError(404, "not_found");
    const name = (params.get("name") ?? "download").replace(/[^\w.\- ]+/g, "_");
    reply.header("content-type", obj.contentType);
    reply.header("content-disposition", `attachment; filename="${name}"`);
    reply.header("content-security-policy", "default-src 'none'; sandbox");
    return reply.send(Buffer.from(obj.body));
  });
}

export { fileLink, findItem, itemOut, itemsQuery };
