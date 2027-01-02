import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, type Tx } from "@pb/db";
import { MAX_READABLE_BYTES, READABLE_RECEIPTS, orgKey } from "@pb/providers";
import { donorLetterPdf, invoicePdf } from "../domain/pdf.js";
import {
  currentPeriod,
  estimate,
  nextDates,
  periodFor,
  periods,
  type Period,
  type Rates,
} from "../domain/taxes.js";
import { toCsv } from "../lib/csv.js";
import { ApiError } from "../lib/http.js";
import { zipStream, type ZipFile } from "../lib/zip.js";
import { audit, uuid, workspace, type Deps, type Workspace } from "./ws.js";

/**
 * Expenses and receipts, planning for taxes, and one folder a year for the tax
 * consultant. Owners and managers only.
 */

const CATEGORIES = {
  supplies: "Supplies",
  rent: "Rent",
  utilities: "Utilities and phone",
  insurance: "Insurance",
  advertising: "Advertising",
  software: "Software and websites",
  equipment: "Equipment",
  contractors: "Contractors",
  payroll: "Payroll",
  travel: "Travel",
  vehicle: "Car and mileage",
  meals: "Meals",
  fees: "Bank and card fees",
  repairs: "Repairs",
  other: "Other",
} as const;
const INCOME = {
  sales: "Sales",
  services: "Services",
  grants: "Grants",
  other: "Other",
} as const;

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.")
  .refine((d) => !Number.isNaN(Date.parse(d)), "Choose a date.");
const amount = z.number("Enter an amount.").int().min(1, "Enter an amount.").max(1_000_000_000);
const entryBody = z
  .object({
    kind: z.enum(["expense", "income"]),
    what: z.string().trim().min(1, "Say what it was for.").max(160),
    amountCents: amount,
    on: date,
    category: z.string().max(40),
    note: z.string().trim().max(500).default(""),
  })
  .strict()
  .refine((b) => b.category in (b.kind === "expense" ? CATEGORIES : INCOME), {
    path: ["category"],
    message: "Choose a type.",
  });
const year = z.coerce.number().int().min(2000).max(2100);

const entryOut = (e: {
  id: string;
  kind: string;
  status: string;
  what: string;
  amount_cents: number | null;
  on_date: string | null;
  category: string;
  note: string;
  receipt_name: string | null;
  reading: string;
}) => ({
  id: e.id,
  kind: e.kind,
  status: e.status,
  what: e.what,
  amountCents: e.amount_cents,
  on: e.on_date,
  category: e.category,
  note: e.note,
  receipt: e.receipt_name,
  reading: e.reading,
});

const plain = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[^\w.\- ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60);

export function expenseRoutes(app: FastifyInstance, s: Deps) {
  /** The Money page's tools come with invoices or donations. */
  const money = <T>(
    req: FastifyRequest,
    slug: string,
    fn: (w: Workspace & { today: string; business: boolean }) => Promise<T>,
  ) =>
    workspace(
      s,
      req,
      slug,
      async (w) => {
        const r = (
          await sql<{ on: boolean; today: string }>`
            SELECT app.has_module(${w.org.id}::uuid, 'invoices') OR app.has_module(${w.org.id}::uuid, 'donations') AS on,
                   to_char(now() AT TIME ZONE ${w.org.timezone}, 'YYYY-MM-DD') AS today`.execute(
            w.tx,
          )
        ).rows[0]!;
        if (!r.on) throw new ApiError(403, "module_off");
        return fn({ ...w, today: r.today, business: w.org.type !== "nonprofit" });
      },
      { manage: true },
    );
  const entries = (tx: Tx, orgId: string) =>
    tx
      .selectFrom("money_entries")
      .select([
        "id",
        "kind",
        "status",
        "what",
        "amount_cents",
        sql<string | null>`to_char(on_date, 'YYYY-MM-DD')`.as("on_date"),
        "category",
        "note",
        "receipt_name",
        "reading",
      ])
      .where("org_id", "=", orgId);

  // ---- Expenses, receipts, and money received elsewhere.
  app.get<{ Params: { slug: string }; Querystring: { year?: string } }>(
    "/api/orgs/:slug/expenses",
    async (req) =>
      money(req, req.params.slug, async ({ tx, org, today }) => {
        const y = year.default(Number(today.slice(0, 4))).parse(req.query.year);
        const saved = await entries(tx, org.id)
          .where("status", "=", "saved")
          .where("on_date", ">=", `${y}-01-01`)
          .where("on_date", "<=", `${y}-12-31`)
          .orderBy("on_date", "desc")
          .orderBy("created_at", "desc")
          .limit(2000)
          .execute();
        const drafts = await entries(tx, org.id)
          .where("status", "=", "draft")
          .orderBy("created_at")
          .limit(200)
          .execute();
        const first = (
          await sql<{ y: number | null }>`
            SELECT extract(year FROM least(
              (SELECT min(on_date) FROM money_entries WHERE org_id = ${org.id}::uuid AND status = 'saved'),
              (SELECT min(succeeded_at)::date FROM payments WHERE org_id = ${org.id}::uuid AND purpose = 'invoice'),
              (SELECT min(received_on) FROM donations WHERE org_id = ${org.id}::uuid)))::int AS y`.execute(
            tx,
          )
        ).rows[0]!.y;
        const now = Number(today.slice(0, 4));
        const years: number[] = [];
        for (let n = now; n >= Math.max(first ?? now - 1, now - 9); n--) years.push(n);
        if (!years.includes(y)) years.push(y);
        return {
          today,
          year: y,
          years,
          reads: s.receipts !== null,
          categories: CATEGORIES,
          incomeTypes: INCOME,
          drafts: drafts.map(entryOut),
          entries: saved.map(entryOut),
        };
      }),
  );

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/expenses", async (req, reply) => {
    const b = entryBody.parse(req.body);
    const id = await money(req, req.params.slug, async ({ tx, org, id: me }) => {
      const r = await tx
        .insertInto("money_entries")
        .values({
          org_id: org.id,
          kind: b.kind,
          what: b.what,
          amount_cents: b.amountCents,
          on_date: b.on,
          category: b.category,
          note: b.note,
          created_by: me.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await audit(tx, org.id, `${b.kind}.added`, "money_entries", r.id);
      return r.id;
    });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { slug: string; id: string } }>("/api/orgs/:slug/expenses/:id", async (req) => {
    const b = entryBody.parse(req.body);
    return money(req, req.params.slug, async ({ tx, org }) => {
      const r = await tx
        .updateTable("money_entries")
        .set({
          status: "saved",
          what: b.what,
          amount_cents: b.amountCents,
          on_date: b.on,
          category: b.category,
          note: b.note,
        })
        .where("id", "=", uuid(req.params.id))
        .where("org_id", "=", org.id)
        .where("kind", "=", b.kind)
        .returning("id")
        .executeTakeFirst();
      if (!r) throw new ApiError(404, "not_found");
      await audit(tx, org.id, `${b.kind}.saved`, "money_entries", r.id);
      return { saved: true };
    });
  });

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/expenses/:id",
    async (req) => {
      const key = await money(req, req.params.slug, async ({ tx, org }) => {
        const r = await tx
          .deleteFrom("money_entries")
          .where("id", "=", uuid(req.params.id))
          .where("org_id", "=", org.id)
          .returning(["id", "kind", "receipt_key"])
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        await audit(tx, org.id, `${r.kind}.removed`, "money_entries", r.id);
        return r.receipt_key;
      });
      if (key) await s.storage.delete(key).catch(() => undefined);
      return { removed: true };
    },
  );

  /** A receipt: for a new expense to check, or added to one that's already there. */
  app.post<{ Params: { slug: string }; Querystring: { name?: string; id?: string } }>(
    "/api/orgs/:slug/receipts",
    async (req, reply) => {
      const q = z
        .object({
          name: z.string().trim().min(1).max(255),
          id: z.string().uuid().optional(),
        })
        .parse(req.query);
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ApiError(422, "invalid_input");
      const body = req.body;
      const type =
        body[0] === 0xff && body[1] === 0xd8
          ? "image/jpeg"
          : body.length > 8 && body.readUInt32BE(0) === 0x89504e47
            ? "image/png"
            : body.subarray(0, 5).toString("latin1") === "%PDF-"
              ? "application/pdf"
              : null;
      if (!type) throw new ApiError(422, "receipt_type");
      const out = await money(req, req.params.slug, async ({ tx, org, id: me }) => {
        const key = orgKey(org.id, "receipts", randomUUID());
        const file = {
          receipt_key: key,
          receipt_name: q.name.replace(/[\\/\r\n]/g, "_"),
          receipt_type: type,
        };
        let old: string | null = null;
        let id = q.id;
        let reading = false;
        if (id) {
          const was = await tx
            .selectFrom("money_entries")
            .select("receipt_key")
            .where("id", "=", id)
            .where("org_id", "=", org.id)
            .executeTakeFirst();
          if (!was) throw new ApiError(404, "not_found");
          old = was.receipt_key;
          await tx.updateTable("money_entries").set(file).where("id", "=", id).execute();
        } else {
          const recent = (
            await sql<{ n: number; drafts: number }>`
              SELECT count(*) FILTER (WHERE reading <> 'off' AND created_at > now() - interval '1 day')::int AS n,
                     count(*) FILTER (WHERE status = 'draft')::int AS drafts
              FROM money_entries WHERE org_id = ${org.id}::uuid`.execute(tx)
          ).rows[0]!;
          if (recent.drafts >= 200) throw new ApiError(422, "receipts_waiting");
          reading =
            s.receipts !== null &&
            READABLE_RECEIPTS.includes(type) &&
            body.length <= MAX_READABLE_BYTES &&
            recent.n < s.config.RECEIPT_DAILY_LIMIT;
          id = (
            await tx
              .insertInto("money_entries")
              .values({
                org_id: org.id,
                kind: "expense",
                status: "draft",
                reading: reading ? "waiting" : "off",
                created_by: me.userId,
                ...file,
              })
              .returning("id")
              .executeTakeFirstOrThrow()
          ).id;
        }
        await s.storage.putObject(key, body, type);
        return { id, old, reading };
      });
      if (out.old) await s.storage.delete(out.old).catch(() => undefined);
      if (out.reading) s.kickJobs?.();
      return reply.status(201).send({ id: out.id, reading: out.reading });
    },
  );

  app.get<{ Params: { slug: string; id: string } }>("/api/orgs/:slug/receipts/:id", async (req) =>
    money(req, req.params.slug, async ({ tx, org }) => {
      const r = await tx
        .selectFrom("money_entries")
        .select(["receipt_key", "receipt_name"])
        .where("id", "=", uuid(req.params.id))
        .where("org_id", "=", org.id)
        .executeTakeFirst();
      if (!r?.receipt_key) throw new ApiError(404, "not_found");
      return s.storage.createDownloadUrl({
        key: r.receipt_key,
        expiresInSeconds: 300,
        downloadName: r.receipt_name ?? "receipt",
      });
    }),
  );

  // ---- Planning for taxes.
  const totals = async (tx: Tx, orgId: string, from: string, to: string) =>
    (
      await sql<{ received: string; spent: string }>`
        SELECT (SELECT coalesce(sum(cents), 0) FROM app.receipts_between(${orgId}::uuid, ${from}::date, ${to}::date)) AS received,
               (SELECT coalesce(sum(amount_cents), 0) FROM money_entries
                WHERE org_id = ${orgId}::uuid AND kind = 'expense' AND status = 'saved'
                  AND on_date BETWEEN ${from}::date AND ${to}::date) AS spent`.execute(tx)
    ).rows.map((r) => ({ received: Number(r.received), spent: Number(r.spent) }))[0]!;
  const rates = async (tx: Tx, orgId: string): Promise<Rates> => {
    const r = await tx
      .selectFrom("tax_settings")
      .selectAll()
      .where("org_id", "=", orgId)
      .executeTakeFirst();
    return {
      federal: Number(r?.federal_rate ?? 25),
      state: Number(r?.state_rate ?? 0),
      sales: Number(r?.sales_rate ?? 0),
      taxableShare: r?.taxable_share ?? 100,
    };
  };
  const periodOut = (p: Period) => ({ key: p.key, name: p.name, year: p.year, due: p.due });
  const business = (w: { business: boolean }) => {
    if (!w.business) throw new ApiError(403, "not_allowed");
  };

  app.get<{ Params: { slug: string }; Querystring: { period?: string } }>(
    "/api/orgs/:slug/taxes",
    async (req) =>
      money(req, req.params.slug, async (w) => {
        business(w);
        const now = currentPeriod(w.today);
        const p = req.query.period ? periodFor(req.query.period) : now;
        if (!p) throw new ApiError(422, "invalid_input");
        const t = await totals(w.tx, w.org.id, p.from, p.to);
        const r = await rates(w.tx, w.org.id);
        const list = await w.tx
          .selectFrom("tax_entries")
          .select([
            "id",
            "kind",
            "tax",
            "amount_cents",
            sql<string>`to_char(on_date, 'YYYY-MM-DD')`.as("on_date"),
            "note",
          ])
          .where("org_id", "=", w.org.id)
          .where("period", "=", p.key)
          .orderBy("on_date")
          .execute();
        const sum = (k: string) =>
          list.filter((e) => e.kind === k).reduce((n, e) => n + e.amount_cents, 0);
        return {
          period: { ...periodOut(p), from: p.from, to: p.to, soFar: p.to > w.today },
          periods: nextDates(w.today, 1)
            .concat(
              [...periods(now.year - 1), ...periods(now.year)].filter((x) => x.from <= w.today),
            )
            .filter((x, i, all) => all.findIndex((y) => y.key === x.key) === i)
            .sort((a, b) => b.key.localeCompare(a.key))
            .map(periodOut),
          dates: nextDates(w.today, 4).map(periodOut),
          rates: r,
          ...t,
          ...estimate(t.received, t.spent, r),
          setAside: sum("set_aside"),
          paid: sum("paid"),
          entries: list.map((e) => ({
            id: e.id,
            kind: e.kind,
            tax: e.tax,
            amountCents: e.amount_cents,
            on: e.on_date,
            note: e.note,
          })),
        };
      }),
  );

  app.put<{ Params: { slug: string } }>("/api/orgs/:slug/taxes/rates", async (req) => {
    const b = z
      .object({
        federal: z.number().min(0).max(60, "That's more than any federal rate."),
        state: z.number().min(0).max(20, "That's more than any state rate."),
        sales: z.number().min(0).max(20, "That's more than any sales tax."),
        taxableShare: z.number().int().min(0).max(100),
      })
      .strict()
      .parse(req.body);
    return money(req, req.params.slug, async (w) => {
      business(w);
      const v = {
        federal_rate: b.federal,
        state_rate: b.state,
        sales_rate: b.sales,
        taxable_share: b.taxableShare,
      };
      await w.tx
        .insertInto("tax_settings")
        .values({ org_id: w.org.id, ...v })
        .onConflict((c) => c.column("org_id").doUpdateSet(v))
        .execute();
      return { saved: true };
    });
  });

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/taxes/entries", async (req, reply) => {
    const b = z
      .object({
        kind: z.enum(["set_aside", "paid"]),
        tax: z.enum(["federal", "state", "sales"]).default("federal"),
        period: z.string().refine((p) => periodFor(p) !== undefined, "Choose a period."),
        amountCents: amount,
        on: date,
        note: z.string().trim().max(300).default(""),
      })
      .strict()
      .parse(req.body);
    const id = await money(req, req.params.slug, async (w) => {
      business(w);
      const r = await w.tx
        .insertInto("tax_entries")
        .values({
          org_id: w.org.id,
          kind: b.kind,
          tax: b.tax,
          period: b.period,
          amount_cents: b.amountCents,
          on_date: b.on,
          note: b.note,
          created_by: w.id.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await audit(w.tx, w.org.id, `tax.${b.kind}`, "tax_entries", r.id);
      return r.id;
    });
    return reply.status(201).send({ id });
  });

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/taxes/entries/:id",
    async (req) =>
      money(req, req.params.slug, async (w) => {
        const r = await w.tx
          .deleteFrom("tax_entries")
          .where("id", "=", uuid(req.params.id))
          .where("org_id", "=", w.org.id)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        await audit(w.tx, w.org.id, "tax.removed", "tax_entries", r.id);
        return { removed: true };
      }),
  );

  // ---- The year's folder.
  const paidInvoices = (tx: Tx, orgId: string, tz: string, y: number) =>
    sql<{
      id: string;
      number: string;
      title: string;
      issued_on: string | null;
      paid_on: string;
      subtotal_cents: number;
      discount_cents: number;
      total_cents: number;
      paid: string;
      returned: string;
      who: string;
      lines: { description: string; quantity: number; unitCents: number; amountCents: number }[];
    }>`
      SELECT v.id, v.number, v.title, to_char(v.issued_on, 'YYYY-MM-DD') AS issued_on,
             to_char(max(p.succeeded_at AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS paid_on,
             v.subtotal_cents, v.discount_cents, v.total_cents,
             sum(p.amount_cents) AS paid, sum(p.returned_cents) AS returned,
             coalesce(nullif(btrim(c.first_name || ' ' || c.last_name), ''), nullif(c.organization_name, ''), c.email::text, '') AS who,
             coalesce((SELECT jsonb_agg(jsonb_build_object('description', l.description, 'quantity', l.quantity,
                'unitCents', l.unit_cents, 'amountCents', l.amount_cents) ORDER BY l.position)
                FROM invoice_lines l WHERE l.invoice_id = v.id), '[]') AS lines
      FROM invoices v JOIN payments p ON p.invoice_id = v.id AND p.status IN ('succeeded', 'refunded')
      JOIN contacts c ON c.id = v.contact_id
      WHERE v.org_id = ${orgId}::uuid
        AND p.succeeded_at >= make_date(${y}, 1, 1)::timestamp AT TIME ZONE ${tz}
        AND p.succeeded_at < make_date(${y + 1}, 1, 1)::timestamp AT TIME ZONE ${tz}
      GROUP BY v.id, c.id ORDER BY paid_on, v.number LIMIT 5000`.execute(tx);
  const spending = (tx: Tx, orgId: string, y: number) =>
    tx
      .selectFrom("money_entries")
      .select([
        "id",
        "what",
        "amount_cents",
        sql<string>`to_char(on_date, 'YYYY-MM-DD')`.as("on_date"),
        "category",
        "note",
        "receipt_key",
        "receipt_name",
        "receipt_type",
      ])
      .where("org_id", "=", orgId)
      .where("kind", "=", "expense")
      .where("status", "=", "saved")
      .where("on_date", ">=", `${y}-01-01`)
      .where("on_date", "<=", `${y}-12-31`)
      .orderBy("on_date")
      .execute();
  const gifts = (tx: Tx, orgId: string, y: number) =>
    sql<{
      donor: string;
      name: string;
      on: string;
      cents: number;
      receipt: string;
      fund: string;
    }>`
      SELECT coalesce(g.contact_id::text, lower(g.donor_email::text), lower(g.donor_name)) AS donor, g.donor_name AS name,
             to_char(g.received_on, 'YYYY-MM-DD') AS "on", g.amount_cents - g.refunded_cents AS cents,
             coalesce(g.receipt_number, '') AS receipt, g.fund
      FROM donations g WHERE g.org_id = ${orgId}::uuid AND g.status = 'succeeded'
        AND g.received_on BETWEEN make_date(${y}, 1, 1) AND make_date(${y}, 12, 31)
        AND g.amount_cents > g.refunded_cents
      ORDER BY g.received_on, g.created_at`.execute(tx);

  app.get<{ Params: { slug: string }; Querystring: { year?: string } }>(
    "/api/orgs/:slug/tax-folder",
    async (req) =>
      money(req, req.params.slug, async (w) => {
        const y = year.default(Number(w.today.slice(0, 4))).parse(req.query.year);
        const t = await totals(w.tx, w.org.id, `${y}-01-01`, `${y}-12-31`);
        const spent = await spending(w.tx, w.org.id, y);
        const donors = w.business
          ? 0
          : new Set((await gifts(w.tx, w.org.id, y)).rows.map((g) => g.donor)).size;
        const waiting = await w.tx
          .selectFrom("money_entries")
          .select(sql<number>`count(*)::int`.as("n"))
          .where("org_id", "=", w.org.id)
          .where("status", "=", "draft")
          .executeTakeFirstOrThrow();
        return {
          year: y,
          ...t,
          expenses: spent.length,
          receipts: spent.filter((e) => e.receipt_key).length,
          noReceipt: spent
            .filter((e) => !e.receipt_key)
            .map((e) => ({ id: e.id, what: e.what, on: e.on_date, amountCents: e.amount_cents })),
          invoices: (await paidInvoices(w.tx, w.org.id, w.org.timezone, y)).rows.length,
          donors,
          waiting: waiting.n,
        };
      }),
  );

  app.get<{ Params: { slug: string }; Querystring: { year?: string } }>(
    "/api/orgs/:slug/tax-folder/download",
    async (req, reply) => {
      const d = await money(req, req.params.slug, async (w) => {
        const y = year.default(Number(w.today.slice(0, 4))).parse(req.query.year);
        const o = await w.tx
          .selectFrom("organizations")
          .select(["branding", "settings"])
          .where("id", "=", w.org.id)
          .executeTakeFirstOrThrow();
        const income = (
          await sql<{ on: string; source: string; who: string; ref: string; cents: string }>`
            SELECT to_char(on_date, 'YYYY-MM-DD') AS "on", source, who, ref, cents
            FROM app.receipts_between(${w.org.id}::uuid, make_date(${y}, 1, 1), make_date(${y}, 12, 31))
            WHERE cents <> 0 ORDER BY 1`.execute(w.tx)
        ).rows.map((r) => ({ ...r, cents: Number(r.cents) }));
        const taxes = await w.tx
          .selectFrom("tax_entries")
          .select([
            "tax",
            "period",
            "amount_cents",
            sql<string>`to_char(on_date, 'YYYY-MM-DD')`.as("on_date"),
            "note",
          ])
          .where("org_id", "=", w.org.id)
          .where("kind", "=", "paid")
          .where("period", "like", `${y}-%`)
          .orderBy("on_date")
          .execute();
        await audit(w.tx, w.org.id, "tax_folder.downloaded", "organizations", w.org.id, {
          year: y,
        });
        return {
          y,
          today: w.today,
          slug: w.org.slug,
          business: w.business,
          org: { name: w.org.name, branding: o.branding as Record<string, unknown> },
          note: String((o.settings as Record<string, unknown>).donation_receipt_note ?? ""),
          income,
          taxes,
          spent: await spending(w.tx, w.org.id, y),
          invoices: (await paidInvoices(w.tx, w.org.id, w.org.timezone, y)).rows,
          gifts: w.business ? [] : (await gifts(w.tx, w.org.id, y)).rows,
        };
      });
      const root = `${d.slug}-${d.y}-tax-folder`;
      reply.header("content-type", "application/zip");
      reply.header("content-disposition", `attachment; filename="${root}.zip"`);
      return reply.send(Readable.from(zipStream(folder(root, d))));
    },
  );

  const usd = (c: number) => (c / 100).toFixed(2);
  type Folder = {
    y: number;
    today: string;
    business: boolean;
    org: { name: string; branding: Record<string, unknown> };
    note: string;
    income: { on: string; source: string; who: string; ref: string; cents: number }[];
    taxes: {
      tax: string;
      period: string;
      amount_cents: number;
      on_date: string;
      note: string;
    }[];
    spent: Awaited<ReturnType<typeof spending>>;
    invoices: Awaited<ReturnType<typeof paidInvoices>>["rows"];
    gifts: Awaited<ReturnType<typeof gifts>>["rows"];
  };
  async function* folder(root: string, d: Folder): AsyncGenerator<ZipFile> {
    const file = (name: string, data: ZipFile["data"]) => ({ name: `${root}/${name}`, data });
    const months = Array.from({ length: 12 }, (_, i) => `${d.y}-${String(i + 1).padStart(2, "0")}`);
    const sum = (rows: { cents: number }[]) => rows.reduce((n, r) => n + r.cents, 0);
    const spent = d.spent.map((e) => ({ ...e, cents: e.amount_cents! }));
    const received = sum(d.income);
    const out = sum(spent);
    const label = (c: string) => CATEGORIES[c as keyof typeof CATEGORIES] ?? "Other";
    yield file(
      "Start here.txt",
      [
        `${d.org.name}: ${d.y} records for your tax consultant`,
        `Made ${d.today} with Proof & Batter.`,
        "",
        `Money received: $${usd(received)}`,
        `Expenses: $${usd(out)}`,
        `Difference: $${usd(received - out)}`,
        "",
        "These are the records kept in Proof & Batter, counted on the day money came in or went out.",
        "They aren't a tax return or tax advice, and money handled somewhere else may be missing.",
        ...(d.spent.some((e) => !e.receipt_key)
          ? [
              `${d.spent.filter((e) => !e.receipt_key).length} expenses have no receipt here. They say so in the expense list.`,
            ]
          : []),
        "",
      ].join("\r\n"),
    );
    yield file(
      "Income by month.csv",
      toCsv(
        months.map((m) => {
          const rows = d.income.filter((r) => r.on.startsWith(m));
          const of = (s: string) => usd(sum(rows.filter((r) => r.source === s)));
          return {
            month: m,
            ...(d.business ? {} : { gifts: of("gift") }),
            invoices: of("invoice"),
            recorded_from_elsewhere: of("recorded"),
            total: usd(sum(rows)),
          };
        }),
      ),
    );
    yield file(
      "Income, every payment.csv",
      toCsv(
        d.income.map((r) => ({
          date: r.on,
          from: r.who,
          kind: { invoice: "Invoice", gift: "Gift", recorded: "Recorded by hand" }[r.source] ?? "",
          number: r.ref,
          amount: usd(r.cents),
        })),
      ),
    );
    const kinds = [...new Set(spent.map((e) => e.category))].sort((a, b) =>
      label(a).localeCompare(label(b)),
    );
    yield file(
      "Expenses by type.csv",
      toCsv([
        ...kinds.map((k) => {
          const rows = spent.filter((e) => e.category === k);
          return { type: label(k), count: rows.length, total: usd(sum(rows)) };
        }),
        { type: "Total", count: spent.length, total: usd(out) },
      ]),
    );
    const names = new Map<string, string>();
    const used = new Set<string>();
    for (const e of spent) {
      if (!e.receipt_key) continue;
      const ext = { "image/jpeg": "jpg", "image/png": "png" }[e.receipt_type ?? ""] ?? "pdf";
      const base = `${e.on_date} ${plain(e.what) || "receipt"} ${usd(e.cents)}`;
      let name = `${base}.${ext}`;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n}).${ext}`;
      used.add(name.toLowerCase());
      names.set(e.id, name);
    }
    yield file(
      "Expenses, every one.csv",
      toCsv(
        spent.map((e) => ({
          date: e.on_date,
          what: e.what,
          type: label(e.category),
          amount: usd(e.cents),
          receipt: names.get(e.id) ?? "No receipt",
          note: e.note,
        })),
      ),
    );
    if (d.business)
      yield file(
        "Tax payments made.csv",
        toCsv(
          d.taxes.map((t) => ({
            date: t.on_date,
            tax: { federal: "Federal", state: "State", sales: "Sales tax" }[t.tax] ?? t.tax,
            for: `${periodFor(t.period)?.name ?? ""} ${d.y}`,
            amount: usd(t.amount_cents),
            note: t.note,
          })),
        ),
      );
    for (const e of spent) {
      const o = e.receipt_key && (await s.storage.getObject(e.receipt_key));
      if (o) yield file(`Receipts/${names.get(e.id)!}`, o.body);
    }
    for (const v of d.invoices)
      yield file(
        `Paid invoices/${v.number}.pdf`,
        await invoicePdf({
          org: d.org,
          number: v.number,
          title: v.title,
          to: v.who,
          issuedOn: v.issued_on,
          paidOn: v.paid_on,
          lines: v.lines.map((l) => ({ ...l, quantity: Number(l.quantity) })),
          subtotalCents: v.subtotal_cents,
          discountCents: v.discount_cents,
          totalCents: v.total_cents,
          paidCents: Number(v.paid),
          returnedCents: Number(v.returned),
        }),
      );
    if (!d.business) {
      const donors = new Map<string, Folder["gifts"]>();
      for (const g of d.gifts) donors.set(g.donor, [...(donors.get(g.donor) ?? []), g]);
      yield file(
        "Gifts by donor.csv",
        toCsv(
          [...donors.values()].map((g) => ({
            donor: g[0]!.name,
            gifts: g.length,
            total: usd(sum(g)),
          })),
        ),
      );
      const taken = new Set<string>();
      for (const g of donors.values()) {
        const base = plain(g.at(-1)!.name) || "donor";
        let name = base;
        for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}`;
        taken.add(name.toLowerCase());
        yield file(
          `Donor letters to check and send/${name}.pdf`,
          await donorLetterPdf({
            org: d.org,
            year: d.y,
            donor: g.at(-1)!.name,
            gifts: g,
            totalCents: sum(g),
            note: d.note,
            today: d.today,
          }),
        );
      }
    }
  }
}
