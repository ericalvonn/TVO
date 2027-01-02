import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql, type Tx } from "@pb/db";
import { csvRecords, toCsv } from "../lib/csv.js";
import { ApiError } from "../lib/http.js";
import { FORBIDDEN_NUMBER_MESSAGE, looksLikeForbiddenNumber } from "../lib/least-data.js";
import { zip } from "../lib/zip.js";
import { audit, workspace, type Deps } from "./ws.js";

const MAX_ROWS = 5000;

const email = z.string().trim().toLowerCase().email().max(254);
const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ().-]{7,25}$/);

type RowIssue = { row: number; message: string };

function textBody(body: unknown): string {
  if (typeof body === "string") return body;
  if (Buffer.isBuffer(body)) return body.toString("utf8");
  throw new ApiError(422, "invalid_input");
}

function forbidden(record: Record<string, string>) {
  return Object.values(record).some((v) => looksLikeForbiddenNumber(v));
}

async function importContacts(
  tx: Tx,
  orgId: string,
  userId: string,
  text: string,
  dryRun: boolean,
) {
  const { headers, records } = csvRecords(text);
  if (!headers.length)
    throw Object.assign(new ApiError(422, "invalid_input"), {
      issues: [{ path: "file", message: "The file is empty." }],
    });
  if (records.length > MAX_ROWS)
    throw Object.assign(new ApiError(422, "invalid_input"), {
      issues: [{ path: "file", message: `Please import ${MAX_ROWS} rows or fewer at a time.` }],
    });
  const known = new Set(
    (
      await tx
        .selectFrom("contacts")
        .select("email")
        .where("email", "is not", null)
        .where("merged_into", "is", null)
        .execute()
    ).map((r) => r.email!.toLowerCase()),
  );
  const tagRows = await tx.selectFrom("tags").select(["id", "name"]).execute();
  const tags = new Map(tagRows.map((t) => [t.name.toLowerCase(), t.id]));
  const issues: RowIssue[] = [];
  let created = 0;
  let skipped = 0;
  for (const [i, r] of records.entries()) {
    const row = i + 2; // header is row 1
    const first = r.first_name ?? r.first ?? "";
    const last = r.last_name ?? r.last ?? "";
    const orgName = r.organization_name ?? r.organization ?? r.company ?? "";
    if (forbidden(r)) {
      issues.push({ row, message: FORBIDDEN_NUMBER_MESSAGE });
      continue;
    }
    const e = r.email ? email.safeParse(r.email) : null;
    if (e && !e.success) {
      issues.push({ row, message: "The email address doesn't look right." });
      continue;
    }
    const p = r.phone ? phone.safeParse(r.phone) : null;
    if (p && !p.success) {
      issues.push({ row, message: "The phone number doesn't look right." });
      continue;
    }
    if (!first && !last && !orgName && !e) {
      issues.push({ row, message: "Each row needs a name or an email address." });
      continue;
    }
    const addr = e?.success ? e.data : null;
    if (addr && known.has(addr)) {
      skipped++;
      continue;
    }
    if (addr) known.add(addr);
    if (dryRun) {
      created++;
      continue;
    }
    const c = await tx
      .insertInto("contacts")
      .values({
        org_id: orgId,
        first_name: first.slice(0, 100),
        last_name: last.slice(0, 100),
        organization_name: orgName.slice(0, 200),
        kind: !first && !last && orgName ? "organization" : "person",
        email: addr,
        phone: p?.success ? p.data : null,
        address_line1: r.address_line1 || r.address || null,
        city: r.city || null,
        region: r.region || r.state || null,
        postal_code: r.postal_code || r.zip || null,
        contact_type: /^[a-z][a-z0-9_]{0,39}$/.test(r.type ?? "") ? r.type! : "client",
        source: "import",
        created_by: userId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const name of (r.tags ?? "")
      .split(/[;|]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 10)) {
      let tagId = tags.get(name.toLowerCase());
      if (!tagId) {
        tagId = (
          await tx
            .insertInto("tags")
            .values({ org_id: orgId, name: name.slice(0, 50) })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
        tags.set(name.toLowerCase(), tagId);
      }
      await tx
        .insertInto("contact_tags")
        .values({ org_id: orgId, contact_id: c.id, tag_id: tagId })
        .execute();
    }
    created++;
  }
  return { created, skipped, issues: issues.slice(0, 200), problemRows: issues.length };
}

async function importItems(tx: Tx, orgId: string, userId: string, text: string, dryRun: boolean) {
  const { headers, records } = csvRecords(text);
  if (!headers.includes("title"))
    throw Object.assign(new ApiError(422, "invalid_input"), {
      issues: [{ path: "file", message: 'The file needs a "title" column.' }],
    });
  if (records.length > MAX_ROWS)
    throw Object.assign(new ApiError(422, "invalid_input"), {
      issues: [{ path: "file", message: `Please import ${MAX_ROWS} rows or fewer at a time.` }],
    });
  const pipeline = await tx
    .selectFrom("pipelines")
    .select("id")
    .where("is_default", "=", true)
    .executeTakeFirstOrThrow();
  const stages = await tx
    .selectFrom("stages")
    .select(["id", "key", "name"])
    .where("pipeline_id", "=", pipeline.id)
    .orderBy("sort_order")
    .execute();
  const contacts = new Map(
    (
      await tx
        .selectFrom("contacts")
        .select(["id", "email"])
        .where("email", "is not", null)
        .where("merged_into", "is", null)
        .execute()
    ).map((c) => [c.email!.toLowerCase(), c.id]),
  );
  const people = new Map(
    (
      await tx
        .selectFrom("memberships as m")
        .innerJoin("users as u", "u.id", "m.user_id")
        .select(["u.id", "u.email"])
        .where("m.org_id", "=", orgId)
        .where("m.role", "in", ["owner", "manager", "staff", "volunteer"])
        .where("m.status", "<>", "removed")
        .execute()
    ).map((u) => [u.email.toLowerCase(), u.id]),
  );
  const issues: RowIssue[] = [];
  let created = 0;
  for (const [i, r] of records.entries()) {
    const row = i + 2;
    if (!r.title) {
      issues.push({ row, message: "Each row needs a title." });
      continue;
    }
    if (forbidden(r)) {
      issues.push({ row, message: FORBIDDEN_NUMBER_MESSAGE });
      continue;
    }
    const stage = r.stage
      ? stages.find(
          (s) =>
            s.key === r.stage!.toLowerCase() || s.name.toLowerCase() === r.stage!.toLowerCase(),
        )
      : stages[0];
    if (!stage) {
      issues.push({ row, message: `We don't have a stage called "${r.stage}".` });
      continue;
    }
    const contactEmail = (r.contact_email ?? r.email ?? "").toLowerCase();
    let contactId = contactEmail ? contacts.get(contactEmail) : undefined;
    if (contactEmail && !contactId) {
      if (!email.safeParse(contactEmail).success) {
        issues.push({ row, message: "The contact email doesn't look right." });
        continue;
      }
      if (!dryRun) {
        contactId = (
          await tx
            .insertInto("contacts")
            .values({
              org_id: orgId,
              email: contactEmail,
              first_name: (r.first_name ?? "").slice(0, 100),
              last_name: (r.last_name ?? "").slice(0, 100),
              source: "import",
              created_by: userId,
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
        contacts.set(contactEmail, contactId);
      }
    }
    const assignee = r.assigned_to ? people.get(r.assigned_to.toLowerCase()) : undefined;
    if (r.assigned_to && !assignee) {
      issues.push({ row, message: `${r.assigned_to} doesn't work here.` });
      continue;
    }
    if (r.due_on && !/^\d{4}-\d{2}-\d{2}$/.test(r.due_on)) {
      issues.push({ row, message: "Dates need to look like 2026-01-31." });
      continue;
    }
    const priority = ["low", "normal", "high", "urgent"].includes(r.priority ?? "")
      ? (r.priority as "low")
      : "normal";
    if (!dryRun)
      await tx
        .insertInto("items")
        .values({
          org_id: orgId,
          pipeline_id: pipeline.id,
          stage_id: stage.id,
          title: r.title.slice(0, 200),
          description: r.description || null,
          contact_id: contactId ?? null,
          assigned_to: assignee ?? null,
          priority,
          due_on: r.due_on || null,
          source: "import",
          created_by: userId,
        })
        .execute();
    created++;
  }
  return { created, skipped: 0, issues: issues.slice(0, 200), problemRows: issues.length };
}

/** Every table that holds the organization's own data, read under row-level security. */
/**
 * Every table that holds an organization's records goes in its handover
 * export. A test checks this list against the database, so a new table can't
 * be left out by accident.
 */
export const EXPORT_TABLES = [
  // Profile, contacts and requests
  "operating_profiles",
  "contacts",
  "contact_relationships",
  "tags",
  "contact_tags",
  "custom_fields",
  "saved_segments",
  "pipelines",
  "stages",
  "items",
  "activities",
  "forms",
  "form_fields",
  "submissions",
  "files",
  "service_requests",
  "studio_time_entries",
  "tasks",
  "roadmap_items",
  "diagnostics",
  // Booking and events
  "services",
  "service_staff",
  "availability_rules",
  "blackout_dates",
  "calendar_entries",
  "appointments",
  "calendar_connections",
  "events",
  "registrations",
  "event_participants",
  // Communication
  "consents",
  "templates",
  // Website
  "sites",
  "site_pages",
  "site_fields",
  "site_changes",
  "site_photos",
  "newsletters",
  "newsletter_files",
  "campaigns",
  "campaign_sends",
  "message_threads",
  "messages",
  "email_events",
  "email_suppressions",
  "sms_registrations",
  "sms_messages",
  "automation_recipes",
  "report_snapshots",
  // The Proof Room
  "evidence_items",
  "evidence_links",
  "portfolios",
  "portfolio_items",
  "requirements",
  "applications",
  "responses",
  "credit_profiles",
  "tradelines",
  // Money
  "subscriptions",
  "billing_invoices",
  "billing_invoice_lines",
  "payment_records",
  "processor_accounts",
  "invoices",
  "invoice_lines",
  "payments",
  "donations",
  "recurring_donations",
  "organization_products",
  "studio_orders",
  "money_entries",
  "tax_settings",
  "tax_entries",
  // Access history
  "support_sessions",
  "audit_log",
] as const;

/** Tables with an org_id that stay out, and why. */
export const EXPORT_EXCLUDED: Record<string, string> = {
  memberships: "exported as people, with names and emails instead of user ids",
  org_domains: "how the studio set up their portal's address, with its proof key",
  jobs: "the platform's internal work queue",
  calendar_busy_blocks: "a cached copy of busy times from their own calendar",
};

/** Columns that are keys to something (links, inboxes, calendars), not records. */
const EXPORT_STRIP = new Set([
  "manage_token_enc",
  "manage_token_hash",
  "tokens_encrypted",
  "unsubscribe_token_hash",
  "confirm_token_hash",
  "reply_key",
  "dedupe_key",
]);

export function transferRoutes(app: FastifyInstance, s: Deps) {
  app.post<{ Params: { slug: string; kind: string }; Querystring: { dryRun?: string } }>(
    "/api/orgs/:slug/import/:kind",
    async (req) => {
      const kind = z.enum(["contacts", "items"]).parse(req.params.kind);
      const text = textBody(req.body);
      const dryRun = req.query.dryRun === "true";
      return workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org, id }) => {
          const result =
            kind === "contacts"
              ? await importContacts(tx, org.id, id.userId, text, dryRun)
              : await importItems(tx, org.id, id.userId, text, dryRun);
          if (!dryRun)
            await audit(tx, org.id, `import.${kind}`, kind, null, {
              created: result.created,
              skipped: result.skipped,
              problemRows: result.problemRows,
            });
          return { dryRun, ...result };
        },
        { manage: true },
      );
    },
  );

  /** Full handover export: JSON, CSV per table, and every file. Owners, or the studio under support access. */
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/export", async (req, reply) => {
    const out = await workspace(s, req, req.params.slug, async ({ tx, org, role, support }) => {
      if (role !== "owner" && !support) throw new ApiError(403, "not_allowed");
      const data: Record<string, Record<string, unknown>[]> = {};
      const orgRow = await tx
        .selectFrom("organizations")
        .selectAll()
        .where("id", "=", org.id)
        .executeTakeFirstOrThrow();
      data.organization = [orgRow as unknown as Record<string, unknown>];
      data.people = (await tx
        .selectFrom("memberships as m")
        .innerJoin("users as u", "u.id", "m.user_id")
        .select(["u.email", "u.name", "m.role", "m.status", "m.created_at"])
        .where("m.org_id", "=", org.id)
        .execute()) as Record<string, unknown>[];
      // Named columns: the keys in EXPORT_STRIP aren't readable by the API at all.
      const cols = new Map(
        (
          await sql<{ t: string; cols: string[] }>`
            SELECT table_name::text AS t, array_agg(column_name::text ORDER BY ordinal_position) AS cols
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = ANY(${[...EXPORT_TABLES]}::text[])
            GROUP BY table_name`.execute(tx)
        ).rows.map((r) => [r.t, r.cols.filter((c) => !EXPORT_STRIP.has(c))]),
      );
      for (const t of EXPORT_TABLES) {
        const list = cols.get(t) ?? [];
        data[t] = list.length
          ? (
              await sql<Record<string, unknown>>`SELECT ${sql.join(list.map((c) => sql.ref(c)))}
                FROM ${sql.table(t)} WHERE org_id = ${org.id}::uuid`.execute(tx)
            ).rows
          : [];
      }
      const files: { name: string; data: Uint8Array | string }[] = [];
      for (const f of data.files as {
        id: string;
        storage_key: string;
        filename: string;
        deleted_at: Date | null;
      }[]) {
        if (f.deleted_at) continue;
        const obj = await s.storage.getObject(f.storage_key);
        if (obj)
          files.push({
            name: `files/${f.id}-${f.filename.replace(/[^\w.\- ]+/g, "_")}`,
            data: obj.body,
          });
      }
      const counts = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length]));
      await audit(tx, org.id, "org.exported", "organizations", org.id, {
        counts,
        files: files.length,
      });
      return { slug: org.slug, data, files, counts };
    });
    const stamp = new Date().toISOString().slice(0, 10);
    const archive = zip([
      {
        name: "README.txt",
        data: `Export of ${out.slug}, ${stamp}.\r\nexport.json holds everything; csv/ has one file per table; files/ has every uploaded file.\r\n`,
      },
      {
        name: "export.json",
        data: JSON.stringify(
          { exportedAt: new Date().toISOString(), counts: out.counts, data: out.data },
          null,
          2,
        ),
      },
      ...Object.entries(out.data).map(([t, rows]) => ({ name: `csv/${t}.csv`, data: toCsv(rows) })),
      ...out.files,
    ]);
    reply.header("content-type", "application/zip");
    reply.header("content-disposition", `attachment; filename="${out.slug}-export-${stamp}.zip"`);
    return reply.send(archive);
  });
}
