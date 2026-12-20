import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Tx } from "@pb/db";
import { trustedOrigins } from "../config.js";
import { inOrgContext, requestMeta, requireVerified } from "../context.js";
import { ApiError } from "../lib/http.js";
import { FORBIDDEN_NUMBER_MESSAGE, looksLikeForbiddenNumber } from "../lib/least-data.js";
import { confirmationEmail } from "../auth/emails.js";
import { itemRef, workspace, type Deps } from "./ws.js";

export interface PublicField {
  key: string;
  label: string;
  help: string;
  type: string;
  required: boolean;
  options: string[];
  showIf: { field: string; equals: unknown } | null;
  consentChannel: "email" | "sms" | null;
}
export interface PublicForm {
  slug: string;
  title: string;
  intro: string;
  submitLabel: string;
  fields: PublicField[];
}

async function publicForm(tx: Tx, org: string, form: string): Promise<PublicForm | null> {
  const r = await sql<{
    f: PublicForm | null;
  }>`SELECT app.public_form(${org}, ${form}) AS f`.execute(tx);
  return r.rows[0]?.f ?? null;
}

const LIMITS: Record<string, number> = { text: 500, long_text: 5000 };

/** Checks answers against the form's own fields: types, choices and least data. */
export function validateAnswers(form: PublicForm, input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ApiError(422, "invalid_input");
  const answers = input as Record<string, unknown>;
  const issues: { path: string; message: string }[] = [];
  const out: Record<string, unknown> = {};
  const keys = new Set(form.fields.map((f) => f.key));
  for (const k of Object.keys(answers))
    if (!keys.has(k)) issues.push({ path: k, message: "This question isn't on the form." });
  for (const f of form.fields) {
    const raw = answers[f.key];
    if (f.showIf && JSON.stringify(answers[f.showIf.field]) !== JSON.stringify(f.showIf.equals))
      continue;
    const empty =
      raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0);
    if (f.type === "consent" || f.type === "checkbox") {
      if (raw !== undefined && typeof raw !== "boolean")
        issues.push({ path: f.key, message: "Please tick the box or leave it." });
      else if (f.required && raw !== true)
        issues.push({ path: f.key, message: "Please tick this box to continue." });
      else if (raw !== undefined) out[f.key] = raw;
      continue;
    }
    if (empty) {
      if (f.required) issues.push({ path: f.key, message: `Please answer "${f.label}".` });
      continue;
    }
    const bad = (message: string) => issues.push({ path: f.key, message });
    switch (f.type) {
      case "text":
      case "long_text": {
        if (typeof raw !== "string") {
          bad("Please type an answer.");
          break;
        }
        const v = raw.trim();
        if (v.length > LIMITS[f.type]!) {
          bad(`Please keep it under ${LIMITS[f.type]} characters.`);
          break;
        }
        if (looksLikeForbiddenNumber(v)) {
          bad(FORBIDDEN_NUMBER_MESSAGE);
          break;
        }
        out[f.key] = v;
        break;
      }
      case "email": {
        const r = z.string().trim().toLowerCase().email().max(254).safeParse(raw);
        if (r.success) out[f.key] = r.data;
        else bad("That email address doesn't look right.");
        break;
      }
      case "phone": {
        if (typeof raw === "string" && /^\+?[0-9 ().-]{7,25}$/.test(raw.trim()))
          out[f.key] = raw.trim();
        else bad("That phone number doesn't look right.");
        break;
      }
      case "number": {
        const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
        if (Number.isFinite(n) && Math.abs(n) < 1e9) out[f.key] = n;
        else bad("Please enter a number.");
        break;
      }
      case "date": {
        if (
          typeof raw === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(raw) &&
          !Number.isNaN(Date.parse(raw))
        )
          out[f.key] = raw;
        else bad("Please enter a date.");
        break;
      }
      case "select": {
        if (typeof raw === "string" && f.options.includes(raw)) out[f.key] = raw;
        else bad("Please choose one of the options.");
        break;
      }
      case "multi_select": {
        if (Array.isArray(raw) && raw.every((x) => typeof x === "string" && f.options.includes(x)))
          out[f.key] = [...new Set(raw)];
        else bad("Please choose from the options.");
        break;
      }
    }
  }
  if (issues.length) throw Object.assign(new ApiError(422, "invalid_input"), { issues });
  return out;
}

const submitBody = z.object({
  answers: z.record(z.string(), z.unknown()),
  /** Honeypot: hidden from people, filled in by bots. */
  website: z.string().max(500).optional(),
});

interface SubmitResult {
  itemNumber: number | null;
  email: string | null;
  firstName: string | null;
  orgName: string;
  successMessage: string;
}

async function sendConfirmation(s: Deps, r: SubmitResult) {
  if (!r.email) return;
  await s.email.send({
    ...confirmationEmail({
      to: r.email,
      firstName: r.firstName ?? "",
      orgName: r.orgName,
      ref: r.itemNumber ? itemRef(r.itemNumber) : null,
      message: r.successMessage,
    }),
    from: s.config.EMAIL_FROM,
  });
}

const fieldDef = z.object({
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, numbers and underscores."),
  label: z.string().trim().min(1).max(500),
  help: z.string().trim().max(500).default(""),
  type: z.enum([
    "text",
    "long_text",
    "email",
    "phone",
    "number",
    "date",
    "select",
    "multi_select",
    "checkbox",
    "consent",
  ]),
  mapsTo: z
    .enum([
      "first_name",
      "last_name",
      "organization_name",
      "email",
      "phone",
      "address_line1",
      "city",
      "region",
      "postal_code",
      "preferred_language",
      "item_title",
      "item_description",
    ])
    .nullable()
    .default(null),
  consentChannel: z.enum(["email", "sms"]).nullable().default(null),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  showIf: z.object({ field: z.string(), equals: z.unknown() }).nullable().default(null),
});

const formDef = z.object({
  title: z.string().trim().min(1).max(120),
  intro: z.string().trim().max(2000).default(""),
  submitLabel: z.string().trim().min(1).max(40),
  successMessage: z.string().trim().min(1).max(1000),
  status: z.enum(["draft", "published", "archived"]),
  contactType: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .default("client"),
  createsItem: z.boolean().default(true),
  fields: z.array(fieldDef).min(1).max(40),
});

const FORBIDDEN_FIELD =
  /(social security|\bssn|\bitin\b|tax return|bank account|routing number|card number|credit card|debit card|\bcvv|\bcvc\b|card security code)/i;

export function formRoutes(app: FastifyInstance, s: Deps) {
  /** Cross-site embedding is allowed only from the organization's own websites. */
  async function cors(req: FastifyRequest, reply: FastifyReply, slug: string) {
    const origin = req.headers.origin;
    if (!origin) return;
    const allowed = new Set(trustedOrigins(s.config));
    const r = await withContext(s.db, { userId: null }, (tx) =>
      sql<{ o: string[] | null }>`SELECT app.widget_origins(${slug}) AS o`.execute(tx),
    );
    for (const o of r.rows[0]?.o ?? []) allowed.add(o);
    if (!allowed.has(origin)) return;
    reply.header("access-control-allow-origin", origin);
    reply.header("vary", "Origin");
    reply.header("access-control-allow-methods", "GET, POST");
    reply.header("access-control-allow-headers", "content-type");
    reply.header("access-control-max-age", "600");
  }

  app.options<{ Params: { slug: string; form: string } }>(
    "/api/public/orgs/:slug/forms/:form",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      return reply.status(204).send();
    },
  );
  app.options<{ Params: { slug: string; form: string } }>(
    "/api/public/orgs/:slug/forms/:form/submissions",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      return reply.status(204).send();
    },
  );

  app.get<{ Params: { slug: string } }>("/api/public/orgs/:slug/forms", async (req) =>
    withContext(
      s.db,
      { userId: null },
      async (tx) =>
        (await sql<{ f: unknown }>`SELECT app.public_forms(${req.params.slug}) AS f`.execute(tx))
          .rows[0]!.f,
    ),
  );

  app.get<{ Params: { slug: string; form: string } }>(
    "/api/public/orgs/:slug/forms/:form",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      const result = await withContext(s.db, { userId: null }, async (tx) => {
        const form = await publicForm(tx, req.params.slug, req.params.form);
        if (!form) throw new ApiError(404, "not_found");
        const org = (
          await sql<{
            name: string;
            branding: Record<string, string>;
          }>`SELECT name, branding FROM app.public_org_profile(${req.params.slug})`.execute(tx)
        ).rows[0]!;
        return { org: { name: org.name, branding: org.branding }, form };
      });
      reply.header("cache-control", "public, max-age=60");
      return result;
    },
  );

  app.post<{ Params: { slug: string; form: string } }>(
    "/api/public/orgs/:slug/forms/:form/submissions",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      const body = submitBody.parse(req.body);
      const meta = requestMeta(req);
      const result = await withContext(s.db, { userId: null, ...meta }, async (tx) => {
        const form = await publicForm(tx, req.params.slug, req.params.form);
        if (!form) throw new ApiError(404, "not_found");
        const key = `form:${createHash("sha256").update(`${s.config.AUTH_SECRET}|${meta.ip}|${req.params.slug}`).digest("hex")}`;
        const ok = (
          await sql<{ ok: boolean }>`SELECT app.hit_rate_limit(${key}, 10, 3600) AS ok`.execute(tx)
        ).rows[0]!.ok;
        if (!ok) throw new ApiError(429, "too_many_requests");
        if (body.website) return null; // a bot: say thanks, keep nothing
        const answers = validateAnswers(form, body.answers);
        return (
          await sql<{
            r: SubmitResult;
          }>`SELECT app.submit_form(${req.params.slug}, ${req.params.form}, ${JSON.stringify(answers)}::jsonb) AS r`.execute(
            tx,
          )
        ).rows[0]!.r;
      });
      if (result) await sendConfirmation(s, result);
      return reply.status(201).send({
        received: true,
        reference: result?.itemNumber ? itemRef(result.itemNumber) : null,
        message: result?.successMessage ?? "Thanks. We have your request.",
      });
    },
  );

  /** A signed-in portal member sends a form; it goes on their own record. */
  app.post<{ Params: { slug: string; form: string } }>(
    "/api/portal/:slug/forms/:form",
    async (req, reply) => {
      const id = await requireVerified(s, req);
      const body = submitBody.parse(req.body);
      const result = await inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
        if (org.role !== "member") throw new ApiError(404, "not_found");
        const form = await publicForm(tx, req.params.slug, req.params.form);
        if (!form) throw new ApiError(404, "not_found");
        const answers = validateAnswers(form, body.answers);
        return (
          await sql<{
            r: SubmitResult;
          }>`SELECT app.submit_form(${req.params.slug}, ${req.params.form}, ${JSON.stringify(answers)}::jsonb) AS r`.execute(
            tx,
          )
        ).rows[0]!.r;
      });
      await sendConfirmation(s, { ...result, email: result.email ?? id.email });
      return reply.status(201).send({
        received: true,
        reference: result.itemNumber ? itemRef(result.itemNumber) : null,
        message: result.successMessage,
      });
    },
  );

  // The studio builds forms, under support access. The workspace can read them.
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/forms", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx }) => {
      const forms = await tx.selectFrom("forms").selectAll().orderBy("title").execute();
      const counts = await tx
        .selectFrom("submissions")
        .select(["form_id", (eb) => eb.fn.countAll<string>().as("n")])
        .groupBy("form_id")
        .execute();
      return forms.map((f) => ({
        slug: f.slug,
        title: f.title,
        status: f.status,
        submissions: Number(counts.find((c) => c.form_id === f.id)?.n ?? 0),
        updatedAt: f.updated_at,
      }));
    }),
  );

  app.get<{ Params: { slug: string; form: string } }>("/api/orgs/:slug/forms/:form", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx, support }) => {
      const f = await tx
        .selectFrom("forms")
        .selectAll()
        .where("slug", "=", req.params.form)
        .executeTakeFirst();
      if (!f) throw new ApiError(404, "not_found");
      const fields = await tx
        .selectFrom("form_fields")
        .selectAll()
        .where("form_id", "=", f.id)
        .orderBy("sort_order")
        .execute();
      return {
        slug: f.slug,
        title: f.title,
        intro: f.intro,
        submitLabel: f.submit_label,
        successMessage: f.success_message,
        status: f.status,
        contactType: f.contact_type,
        createsItem: f.creates_item,
        canEdit: support,
        fields: fields.map((x) => ({
          key: x.key,
          label: x.label,
          help: x.help,
          type: x.field_type,
          mapsTo: x.maps_to,
          consentChannel: x.consent_channel,
          required: x.required,
          options: x.options,
          showIf: x.show_if,
        })),
      };
    }),
  );

  app.put<{ Params: { slug: string; form: string } }>(
    "/api/orgs/:slug/forms/:form",
    async (req) => {
      const formSlug = z
        .string()
        .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
        .max(63)
        .parse(req.params.form);
      const def = formDef.parse(req.body);
      const issues: { path: string; message: string }[] = [];
      if (def.submitLabel.toLowerCase() === "submit")
        issues.push({ path: "submitLabel", message: 'Say what happens, like "Send my request".' });
      const keys = new Set<string>();
      def.fields.forEach((f, i) => {
        if (keys.has(f.key))
          issues.push({ path: `fields.${i}.key`, message: "Each question needs its own key." });
        keys.add(f.key);
        if (
          FORBIDDEN_FIELD.test(f.label.replace(/_/g, " ")) ||
          FORBIDDEN_FIELD.test(f.key.replace(/_/g, " "))
        )
          issues.push({
            path: `fields.${i}.label`,
            message: "We don't collect Social Security, bank or card numbers.",
          });
        if ((f.type === "consent") !== (f.consentChannel !== null))
          issues.push({
            path: `fields.${i}.consentChannel`,
            message: "Consent questions need a channel (email or text).",
          });
        if (["select", "multi_select"].includes(f.type) && f.options.length === 0)
          issues.push({ path: `fields.${i}.options`, message: "Add at least one choice." });
      });
      def.fields.forEach((f, i) => {
        if (f.showIf && !keys.has(f.showIf.field))
          issues.push({
            path: `fields.${i}.showIf`,
            message: "That condition points at a question that isn't on the form.",
          });
      });
      if (issues.length) throw Object.assign(new ApiError(422, "invalid_input"), { issues });
      return workspace(s, req, req.params.slug, async ({ tx, org, id, support }) => {
        if (!support) throw new ApiError(403, "studio_builds_forms");
        const values = {
          title: def.title,
          intro: def.intro,
          submit_label: def.submitLabel,
          success_message: def.successMessage,
          status: def.status,
          contact_type: def.contactType,
          creates_item: def.createsItem,
        };
        const form = await tx
          .insertInto("forms")
          .values({ ...values, org_id: org.id, slug: formSlug, created_by: id.userId })
          .onConflict((oc) => oc.columns(["org_id", "slug"]).doUpdateSet(values))
          .returning("id")
          .executeTakeFirstOrThrow();
        await tx.deleteFrom("form_fields").where("form_id", "=", form.id).execute();
        await tx
          .insertInto("form_fields")
          .values(
            def.fields.map((f, i) => ({
              org_id: org.id,
              form_id: form.id,
              key: f.key,
              label: f.label,
              help: f.help,
              field_type: f.type,
              maps_to: f.type === "consent" ? null : f.mapsTo,
              consent_channel: f.consentChannel,
              required: f.required,
              options: f.options,
              show_if: f.showIf ? JSON.stringify(f.showIf) : null,
              sort_order: i + 1,
            })),
          )
          .execute();
        await sql`SELECT app.write_audit(${org.id}::uuid, 'form.saved', 'forms', ${form.id}, NULL,
        ${JSON.stringify({ slug: formSlug, status: def.status, fields: def.fields.length })}::jsonb)`.execute(
          tx,
        );
        return { saved: true, slug: formSlug };
      });
    },
  );

  // The embeddable request widget.
  let widget: Promise<string | null> | null = null;
  app.get("/widgets/request.js", async (_req, reply) => {
    widget ??= (async () => {
      try {
        const require = createRequire(import.meta.url);
        return await readFile(require.resolve("@pb/widgets/request.js"), "utf8");
      } catch {
        return null;
      }
    })();
    const js = await widget;
    if (!js) throw new ApiError(404, "not_found");
    reply.header("content-type", "application/javascript; charset=utf-8");
    reply.header("cache-control", "public, max-age=300");
    reply.header("access-control-allow-origin", "*");
    reply.header("cross-origin-resource-policy", "cross-origin");
    return reply.send(js);
  });
}
