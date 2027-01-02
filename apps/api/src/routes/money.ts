import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Tx } from "@pb/db";
import type { PaymentEvent, PaymentsProvider } from "@pb/providers";
import {
  inOrgContext,
  inUserContext,
  requestMeta,
  requireStudioAdmin,
  requireVerified,
  type Identity,
  type OrgRef,
} from "../context.js";
import { invoiceEmail, invoiceToken, invoiceUrl, openInvoiceToken } from "../domain/money.js";
import { ApiError } from "../lib/http.js";
import { widgetCors } from "../lib/widget-cors.js";
import { requireModule, throttle } from "./booking.js";
import { audit, displayName, uuid, workspace, type Deps, type Workspace } from "./ws.js";

/**
 * Money. Proof & Batter's own billing (studio admins change it; owners see and
 * pay it), each organization's payment account, its invoices, estimates and
 * deposits, and gifts. Client money goes to the organization's own processor
 * account. Only the processor's signed webhook marks anything paid.
 */

const cents = z.coerce.number().int();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31.");
const lineBody = z.object({
  description: z.string().trim().min(1, "Describe the line.").max(300),
  quantity: z.coerce.number().positive().max(100_000).default(1),
  unitCents: cents.min(-100_000_000).max(100_000_000),
});
const invoiceBody = z.object({
  kind: z.enum(["invoice", "estimate"]).default("invoice"),
  contactId: z.string().uuid("Choose who this is for."),
  title: z.string().trim().max(200).default(""),
  memo: z.string().trim().max(2000).default(""),
  discountPercent: z.coerce.number().int().min(0).max(100).default(0),
  dueOn: date.nullable().default(null),
  lines: z.array(lineBody).max(100).default([]),
});
const invoicePatch = z
  .object({
    contactId: z.string().uuid(),
    title: z.string().trim().max(200),
    memo: z.string().trim().max(2000),
    discountPercent: z.coerce.number().int().min(0).max(100),
    dueOn: date.nullable(),
    lines: z.array(lineBody).max(100),
  })
  .partial()
  .strict();

const subscriptionBody = z
  .object({
    planCode: z.string().min(1),
    term: z.enum(["12_month", "6_month", "month_to_month", "3_month_min"]),
    billing: z.enum(["monthly", "annual"]),
    startsOn: date,
    listPriceCents: cents.min(0),
    foundingPriceCents: cents.min(0).nullable(),
    foundingUntil: date.nullable(),
    couponCode: z.string().max(40).nullable(),
    setupFeeCents: cents.min(0),
    websiteValueCents: cents.min(0),
    websitePaidUpfront: z.boolean(),
    extraUsers: z.coerce.number().int().min(0).max(500),
  })
  .partial()
  .strict();

const giftBody = z.object({
  amountCents: cents.min(100, "Gifts start at $1.").max(10_000_000),
  name: z.string().trim().min(1, "Tell us your name.").max(200),
  email: z.string().trim().max(254).email("Enter an email address, like name@example.com."),
  fund: z.string().trim().max(120).default(""),
  monthly: z.boolean().default(false),
  anonymous: z.boolean().default(false),
  website: z.string().optional(),
});

interface InvoiceRow {
  id: string;
  kind: string;
  number: string | null;
  status: string;
  title: string;
  memo: string;
  contact_id: string;
  discount_percent: number;
  subtotal_cents: number;
  discount_cents: number;
  total_cents: number;
  amount_paid_cents: number;
  refunded_cents: number;
  disputed: boolean;
  returned: boolean;
  issued_on: string | null;
  due_on: string | null;
  from_estimate_id: string | null;
  sent_at: Date | null;
  paid_at: Date | null;
  created_at: Date;
  first_name: string;
  last_name: string;
  organization_name: string;
  email: string | null;
}

function invoiceJson(i: InvoiceRow) {
  return {
    id: i.id,
    kind: i.kind,
    number: i.number,
    status: i.status,
    title: i.title,
    memo: i.memo,
    contact: {
      id: i.contact_id,
      name: displayName(i),
      email: i.email,
    },
    discountPercent: i.discount_percent,
    subtotalCents: i.subtotal_cents,
    discountCents: i.discount_cents,
    totalCents: i.total_cents,
    amountPaidCents: i.amount_paid_cents,
    refundedCents: i.refunded_cents,
    disputed: i.disputed,
    // Paid once, then refunded in full: due again.
    refunded: i.status === "sent" && i.returned,
    issuedOn: i.issued_on,
    dueOn: i.due_on,
    fromEstimateId: i.from_estimate_id,
    sentAt: i.sent_at,
    paidAt: i.paid_at,
    createdAt: i.created_at,
    overdue:
      i.status === "sent" &&
      i.kind !== "estimate" &&
      !!i.due_on &&
      i.due_on < new Date().toISOString().slice(0, 10),
  };
}

/** Whether a payment for this row is disputed, or came back in full. Only for people who can see payments. */
const disputed = (col: "invoice_id" | "donation_id" | "billing_invoice_id", row: string) =>
  sql<boolean>`EXISTS (SELECT 1 FROM payments p WHERE p.${sql.ref(col)} = ${sql.ref(row)}
    AND p.dispute_status = 'open')`;
const returned = (col: "invoice_id" | "billing_invoice_id", row: string) =>
  sql<boolean>`EXISTS (SELECT 1 FROM payments p WHERE p.${sql.ref(col)} = ${sql.ref(row)}
    AND p.status = 'refunded')`;

const selectInvoices = (tx: Tx) =>
  tx
    .selectFrom("invoices as i")
    .innerJoin("contacts as c", "c.id", "i.contact_id")
    .select([
      "i.id",
      "i.kind",
      "i.number",
      "i.status",
      "i.title",
      "i.memo",
      "i.contact_id",
      "i.discount_percent",
      "i.subtotal_cents",
      "i.discount_cents",
      "i.total_cents",
      "i.amount_paid_cents",
      "i.refunded_cents",
      disputed("invoice_id", "i.id").as("disputed"),
      returned("invoice_id", "i.id").as("returned"),
      sql<string | null>`to_char(i.issued_on, 'YYYY-MM-DD')`.as("issued_on"),
      sql<string | null>`to_char(i.due_on, 'YYYY-MM-DD')`.as("due_on"),
      "i.from_estimate_id",
      "i.sent_at",
      "i.paid_at",
      "i.created_at",
      "c.first_name",
      "c.last_name",
      "c.organization_name",
      "c.email",
    ]);

const lines = (tx: Tx, invoiceId: string) =>
  tx
    .selectFrom("invoice_lines")
    .select(["id", "position", "description", "quantity", "unit_cents", "amount_cents"])
    .where("invoice_id", "=", invoiceId)
    .orderBy("position")
    .execute()
    .then((rows) =>
      rows.map((l) => ({
        id: l.id,
        description: l.description,
        quantity: Number(l.quantity),
        unitCents: l.unit_cents,
        amountCents: l.amount_cents,
      })),
    );

export function moneyRoutes(app: FastifyInstance, s: Deps) {
  const payments: PaymentsProvider = s.payments;
  const anon = <T>(req: FastifyRequest, fn: (tx: Tx) => Promise<T>) =>
    withContext(s.db, { userId: null, ...requestMeta(req) }, fn);
  /** The worker flag: for the verified webhook and the customer's signed link. */
  const system = <T>(fn: (tx: Tx) => Promise<T>) =>
    withContext(s.db, { userId: null }, async (tx) => {
      await sql`SELECT set_config('app.job_worker', 'on', true)`.execute(tx);
      return fn(tx);
    });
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
  const managed = <T>(
    req: FastifyRequest,
    slug: string,
    key: "invoices" | "donations",
    fn: (w: Workspace) => Promise<T>,
  ) =>
    workspace(
      s,
      req,
      slug,
      async (w) => {
        await requireModule(w.tx, w.org.id, key);
        if (key === "donations" && w.org.type !== "nonprofit")
          throw new ApiError(403, "module_off");
        return fn(w);
      },
      { manage: true },
    );

  // ===========================================================================
  // Proof & Batter billing: the studio's side
  // ===========================================================================

  /** What the organization has bought or been offered. Prices it agreed to; never wages. */
  const orgProducts = async (tx: Tx, orgId: string) =>
    (
      await tx
        .selectFrom("organization_products as op")
        .innerJoin("products as p", "p.code", "op.product_code")
        .select([
          "op.id",
          "op.product_code",
          "p.name",
          "p.kind",
          "p.billing",
          "op.source",
          "op.status",
          "op.price_cents",
          "op.setup_cents",
          "op.quantity",
          "op.minutes",
          "op.hourly_rate_cents",
          "op.allowances",
          "op.note",
          "op.approval_kind",
          "op.approved_at",
          "op.invoice_id",
          sql<string | null>`to_char(op.starts_on, 'YYYY-MM-DD')`.as("starts_on"),
          sql<string | null>`to_char(op.ends_on, 'YYYY-MM-DD')`.as("ends_on"),
          "op.proposed_at",
        ])
        .where("op.org_id", "=", orgId)
        .orderBy(sql`op.status = 'proposed'`, "desc")
        .orderBy("op.proposed_at", "desc")
        .limit(200)
        .execute()
    ).map((r) => ({
      id: r.id,
      productCode: r.product_code,
      name: r.name,
      kind: r.kind,
      billing: r.billing,
      source: r.source,
      status: r.status,
      priceCents: r.price_cents,
      setupCents: r.setup_cents,
      quantity: r.quantity,
      hours: r.minutes === null ? null : r.minutes / 60,
      hourlyRateCents: r.hourly_rate_cents,
      allowances: r.allowances,
      note: r.note,
      approvalKind: r.approval_kind,
      approvedAt: r.approved_at,
      invoiceId: r.invoice_id,
      startsOn: r.starts_on,
      endsOn: r.ends_on,
      proposedAt: r.proposed_at,
    }));

  const billingSummary = async (tx: Tx, orgId: string) => {
    const sub = await tx
      .selectFrom("subscriptions as x")
      .innerJoin("plans as p", "p.code", "x.plan_code")
      .select([
        "x.id",
        "x.plan_code",
        "p.name as plan_name",
        "p.website_pages",
        "x.status",
        "x.term",
        "x.billing",
        sql<string>`to_char(x.starts_on, 'YYYY-MM-DD')`.as("starts_on"),
        sql<string | null>`to_char(x.term_ends_on, 'YYYY-MM-DD')`.as("term_ends_on"),
        "x.list_price_cents",
        "x.founding_price_cents",
        sql<string | null>`to_char(x.founding_until, 'YYYY-MM-DD')`.as("founding_until"),
        "x.coupon_code",
        "x.setup_fee_cents",
        "x.website_value_cents",
        "x.website_paid_upfront",
        "x.extra_users",
        "x.extra_user_price_cents",
        sql<string | null>`to_char(x.cancel_effective_on, 'YYYY-MM-DD')`.as("cancel_effective_on"),
        "x.cancel_reason",
        "x.cancellation_balance_cents",
        "x.annual_discount_percent",
      ])
      .where("x.org_id", "=", orgId)
      .orderBy(sql`x.status IN ('active', 'cancelled')`, "desc")
      .orderBy("x.created_at", "desc")
      .executeTakeFirst();
    let price: Record<string, unknown> | null = null;
    let balance = 0;
    if (sub && sub.status !== "ended") {
      price = await one<Record<string, unknown>>(
        tx,
        sql`SELECT app.subscription_price(${sub.id}::uuid, app.today()) AS r`,
      );
      balance = await one<number>(tx, sql`SELECT app.cancellation_balance(${sub.id}::uuid) AS r`);
    }
    const invoices = await tx
      .selectFrom("billing_invoices as b")
      .leftJoin("payment_records as pr", "pr.billing_invoice_id", "b.id")
      .select([
        "b.id",
        "b.number",
        "b.kind",
        sql<string | null>`to_char(b.period_start, 'YYYY-MM-DD')`.as("period_start"),
        sql<string | null>`to_char(b.period_end, 'YYYY-MM-DD')`.as("period_end"),
        "b.months",
        sql<string>`to_char(b.issued_on, 'YYYY-MM-DD')`.as("issued_on"),
        sql<string>`to_char(b.due_on, 'YYYY-MM-DD')`.as("due_on"),
        "b.status",
        "b.total_cents",
        "b.refunded_cents",
        disputed("billing_invoice_id", "b.id").as("disputed"),
        returned("billing_invoice_id", "b.id").as("returned"),
        sql<string | null>`to_char(b.paid_on, 'YYYY-MM-DD')`.as("paid_on"),
        "b.void_reason",
        "pr.days_late",
      ])
      .where("b.org_id", "=", orgId)
      .orderBy("b.issued_on", "desc")
      .orderBy("b.number", "desc")
      .execute();
    const allLines = invoices.length
      ? await tx
          .selectFrom("billing_invoice_lines")
          .select(["invoice_id", "description", "quantity", "unit_cents", "amount_cents"])
          .where(
            "invoice_id",
            "in",
            invoices.map((i) => i.id),
          )
          .orderBy("position")
          .execute()
      : [];
    const today = new Date().toISOString().slice(0, 10);
    const paid = invoices.filter((i) => i.status === "paid" && i.days_late !== null);
    const products = await orgProducts(tx, orgId);
    const hours = await one<unknown[]>(
      tx,
      sql`SELECT app.product_hours(${orgId}::uuid, app.today()) AS r`,
    );
    return {
      subscription: sub
        ? {
            id: sub.id,
            planCode: sub.plan_code,
            planName: sub.plan_name,
            status: sub.status,
            term: sub.term,
            billing: sub.billing,
            startsOn: sub.starts_on,
            termEndsOn: sub.term_ends_on,
            listPriceCents: sub.list_price_cents,
            foundingPriceCents: sub.founding_price_cents,
            foundingUntil: sub.founding_until,
            couponCode: sub.coupon_code,
            setupFeeCents: sub.setup_fee_cents,
            websiteValueCents: sub.website_value_cents,
            websitePaidUpfront: sub.website_paid_upfront,
            extraUsers: sub.extra_users,
            extraUserPriceCents: sub.extra_user_price_cents,
            cancelEffectiveOn: sub.cancel_effective_on,
            cancelReason: sub.cancel_reason,
            cancellationBalanceCents: sub.cancellation_balance_cents,
            // null on an annual subscription from before 2026-12-27: 12 months for the price of 10.
            annualDiscountPercent:
              sub.annual_discount_percent === null ? null : Number(sub.annual_discount_percent),
            price,
            balanceIfCancelledCents: balance,
          }
        : null,
      invoices: invoices.map((i) => ({
        id: i.id,
        number: i.number,
        kind: i.kind,
        periodStart: i.period_start,
        periodEnd: i.period_end,
        months: i.months,
        issuedOn: i.issued_on,
        dueOn: i.due_on,
        status: i.status,
        totalCents: i.total_cents,
        refundedCents: i.refunded_cents,
        disputed: i.disputed,
        refunded: i.status === "open" && i.returned,
        paidOn: i.paid_on,
        daysLate: i.days_late,
        voidReason: i.void_reason,
        overdue: i.status === "open" && i.due_on < today,
        lines: allLines
          .filter((l) => l.invoice_id === i.id)
          .map((l) => ({
            description: l.description,
            quantity: l.quantity,
            unitCents: l.unit_cents,
            amountCents: l.amount_cents,
          })),
      })),
      products,
      hours,
      record: {
        paid: paid.length,
        onTime: paid.filter((i) => (i.days_late ?? 0) <= 0).length,
        open: invoices.filter((i) => i.status === "open").length,
        overdue: invoices.filter((i) => i.status === "open" && i.due_on < today).length,
        openCents: invoices
          .filter((i) => i.status === "open")
          .reduce((n, i) => n + i.total_cents, 0),
      },
    };
  };

  app.get<{ Params: { slug: string } }>("/api/studio/orgs/:slug/billing", async (req) =>
    studio(req, req.params.slug, async (tx, org) => {
      const [summary, coupons, plans, catalog, planProducts, floors] = await Promise.all([
        billingSummary(tx, org.id),
        // Only coupons a new subscription may use. A retired one stays on the subscriptions that have it.
        tx
          .selectFrom("coupons")
          .selectAll()
          .where("active", "=", true)
          .where("available_for_new", "=", true)
          .orderBy("code")
          .execute(),
        tx
          .selectFrom("plans")
          .select([
            "code",
            "name",
            "monthly_price_cents",
            "website_pages",
            "price_is_minimum",
            "price_is_quote",
            "studio_minutes",
            "allowed_terms",
            "website_value_cents",
            "setup_fee_cents",
            "overage_cents_per_hour",
            "annual_discount_percent",
          ])
          .where("active", "=", true)
          .orderBy("sort_order")
          .execute(),
        tx
          .selectFrom("products")
          .select([
            "code",
            "name",
            "kind",
            "billing",
            "description",
            "price_cents",
            "price_min_cents",
            "price_max_cents",
            "price_is_quote",
            "setup_min_cents",
            "hourly_rate_cents",
            "block_hours",
            "included_minutes",
            "allowances",
            "usage_quantity",
          ])
          .where("available", "=", true)
          .orderBy("sort_order")
          .execute(),
        tx.selectFrom("plan_products").selectAll().execute(),
        // Studio-only: the lowest monthly price the studio quotes.
        tx
          .selectFrom("studio_internal_rates")
          .select(["plan_code", "cents"])
          .where("kind", "=", "quote_floor")
          .execute(),
      ]);
      const floor = new Map(floors.map((f) => [f.plan_code, f.cents]));
      return {
        ...summary,
        coupons: coupons.map((c) => ({
          code: c.code,
          name: c.name,
          percentOff: c.percent_off,
          appliesTo: c.applies_to,
        })),
        plans: plans.map((p) => ({
          code: p.code,
          name: p.name,
          monthlyPriceCents: p.monthly_price_cents,
          websitePages: p.website_pages,
          priceIsMinimum: p.price_is_minimum,
          priceIsQuote: p.price_is_quote,
          quoteFloorCents: floor.get(p.code) ?? null,
          studioMinutes: p.studio_minutes,
          allowedTerms: p.allowed_terms,
          websiteValueCents: p.website_value_cents,
          setupFeeCents: p.setup_fee_cents,
          overageCentsPerHour: p.overage_cents_per_hour,
          annualDiscountPercent: Number(p.annual_discount_percent),
          includes: planProducts
            .filter((x) => x.plan_code === p.code)
            .map((x) => ({ productCode: x.product_code, rule: x.rule, priceCents: x.price_cents })),
        })),
        catalog: catalog.map((p) => ({
          code: p.code,
          name: p.name,
          kind: p.kind,
          billing: p.billing,
          description: p.description,
          priceCents: p.price_cents,
          priceMinCents: p.price_min_cents,
          priceMaxCents: p.price_max_cents,
          priceIsQuote: p.price_is_quote,
          setupMinCents: p.setup_min_cents,
          hourlyRateCents: p.hourly_rate_cents,
          blockHours: p.block_hours,
          includedMinutes: p.included_minutes,
          allowances: p.allowances,
          usageQuantity: p.usage_quantity,
        })),
      };
    }),
  );

  app.post<{ Params: { slug: string } }>(
    "/api/studio/orgs/:slug/subscription",
    async (req, reply) => {
      const body = subscriptionBody.required({ planCode: true }).parse(req.body);
      const id = await studio(req, req.params.slug, async (tx, org) =>
        one<string>(
          tx,
          sql`SELECT app.start_subscription(${org.id}::uuid, ${JSON.stringify(body)}::jsonb) AS r`,
        ),
      );
      s.kickJobs?.();
      return reply.status(201).send({ id });
    },
  );

  app.patch<{ Params: { slug: string } }>("/api/studio/orgs/:slug/subscription", async (req) => {
    const body = subscriptionBody
      .pick({
        planCode: true,
        listPriceCents: true,
        couponCode: true,
        foundingPriceCents: true,
        foundingUntil: true,
        extraUsers: true,
      })
      .parse(req.body);
    return studio(req, req.params.slug, async (tx, org) => {
      const sub = await liveSubscription(tx, org.id);
      if ((body.foundingPriceCents === null) !== (body.foundingUntil === null))
        throw new ApiError(422, "invalid_founding_rate");
      await sql`SELECT app.update_subscription(${sub}::uuid, ${JSON.stringify(body)}::jsonb)`.execute(
        tx,
      );
      return billingSummary(tx, org.id);
    });
  });

  app.post<{ Params: { slug: string } }>(
    "/api/studio/orgs/:slug/subscription/cancel",
    async (req) => {
      const body = z
        .object({ effectiveOn: date, reason: z.string().trim().max(1000).default("") })
        .parse(req.body);
      const r = await studio(req, req.params.slug, async (tx, org) => {
        const sub = await liveSubscription(tx, org.id);
        return one<{ balanceCents: number; invoiceId: string | null }>(
          tx,
          sql`SELECT app.cancel_subscription(${sub}::uuid, ${body.effectiveOn}::date, ${body.reason}) AS r`,
        );
      });
      s.kickJobs?.();
      return r;
    },
  );

  // ---- Products: the studio proposes, the client's owner approves.
  const productBody = z
    .object({
      productCode: z.string().min(1).max(60),
      hours: z.coerce.number().int().min(1).max(200).optional(),
      quantity: z.coerce.number().int().min(1).max(100).optional(),
      priceCents: cents.min(0).optional(),
      setupCents: cents.min(0).optional(),
      allowances: z.record(z.string(), z.number().int().min(0).max(1_000_000)).optional(),
      note: z.string().trim().max(1000).default(""),
      // The client's own words, when they approved outside the app (a signed agreement).
      writtenApproval: z.string().trim().max(2000).optional(),
    })
    .strict();

  app.post<{ Params: { slug: string } }>("/api/studio/orgs/:slug/products", async (req, reply) => {
    const body = productBody.parse(req.body);
    const id = await studio(req, req.params.slug, (tx, org) =>
      one<string>(
        tx,
        sql`SELECT app.propose_product(${org.id}::uuid, ${JSON.stringify(body)}::jsonb) AS r`,
      ),
    );
    s.kickJobs?.();
    return reply.status(201).send({ id });
  });

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/products/:id/end",
    async (req) => {
      const productId = uuid(req.params.id);
      const body = z
        .object({ endsOn: date, reason: z.string().trim().max(1000).default("") })
        .parse(req.body);
      return studio(req, req.params.slug, async (tx) => {
        await sql`SELECT app.end_product(${productId}::uuid, ${body.endsOn}::date, ${body.reason})`.execute(
          tx,
        );
        return { ended: true };
      });
    },
  );

  // Time on prepaid hours or a retainer: apart from the plan's studio hours.
  app.post<{ Params: { slug: string } }>(
    "/api/studio/orgs/:slug/product-time",
    async (req, reply) => {
      const body = z
        .object({
          productCode: z.string().min(1).max(60),
          requestId: z.string().uuid().nullable().default(null),
          minutes: z.number().int().min(1).max(1440),
          workDate: date,
          description: z.string().trim().min(1, "Say what the time was for.").max(1000),
        })
        .parse(req.body);
      const r = await studio(req, req.params.slug, (tx, org) =>
        one<unknown>(
          tx,
          sql`SELECT app.log_product_time(${org.id}::uuid, ${body.productCode}, ${body.requestId}::uuid,
            ${body.minutes}::int, ${body.workDate}::date, ${body.description}) AS r`,
        ),
      );
      s.kickJobs?.();
      return reply.status(201).send(r);
    },
  );

  // Scopes a client request against a retainer's month instead of the plan.
  app.post<{ Params: { id: string } }>("/api/studio/work/:id/scope-product", async (req) => {
    const requestId = uuid(req.params.id);
    const body = z
      .object({
        productCode: z.string().min(1).max(60),
        estimateMinutes: z.number().int().min(1).max(100000),
        note: z.string().trim().max(2000).default(""),
      })
      .parse(req.body);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, (tx) =>
      one<unknown>(
        tx,
        sql`SELECT app.scope_product_request(${requestId}::uuid, ${body.productCode},
          ${body.estimateMinutes}::int, ${body.note}) AS r`,
      ),
    );
  });

  const liveSubscription = async (tx: Tx, orgId: string) => {
    const row = await tx
      .selectFrom("subscriptions")
      .select("id")
      .where("org_id", "=", orgId)
      .where("status", "in", ["active", "cancelled"])
      .executeTakeFirst();
    if (!row) throw new ApiError(404, "no_subscription");
    return row.id;
  };

  // Overage (studio time beyond the plan, at the plan's rate, approved in writing) and other charges.
  app.post<{ Params: { slug: string } }>(
    "/api/studio/orgs/:slug/billing-invoices",
    async (req, reply) => {
      const body = z
        .object({
          kind: z.enum(["overage", "setup", "other"]),
          dueOn: date,
          lines: z
            .array(
              lineBody.extend({ quantity: z.coerce.number().int().min(1).max(10_000).default(1) }),
            )
            .min(1)
            .max(50),
          approvedInWriting: z.boolean().default(false),
        })
        .parse(req.body);
      if (body.kind === "overage" && !body.approvedInWriting)
        throw new ApiError(422, "overage_needs_approval");
      const id = await studio(req, req.params.slug, async (tx, org) => {
        const sub = await tx
          .selectFrom("subscriptions")
          .select("id")
          .where("org_id", "=", org.id)
          .where("status", "in", ["active", "cancelled"])
          .executeTakeFirst();
        const inv = await one<string>(
          tx,
          sql`SELECT app.create_billing_invoice(${org.id}::uuid, ${sub?.id ?? null}::uuid, ${body.kind},
              NULL, NULL, 0, ${body.dueOn}::date, ${JSON.stringify(body.lines)}::jsonb) AS r`,
        );
        await audit(tx, org.id, "billing_invoice.created", "billing_invoices", inv, {
          kind: body.kind,
          approvedInWriting: body.approvedInWriting,
        });
        return inv;
      });
      s.kickJobs?.();
      return reply.status(201).send({ id });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/billing-invoices/:id/void",
    async (req) => {
      const body = z
        .object({ reason: z.string().trim().min(1, "Say why.").max(500) })
        .parse(req.body);
      return studio(req, req.params.slug, async (tx) => {
        await sql`SELECT app.void_billing_invoice(${uuid(req.params.id)}::uuid, ${body.reason})`.execute(
          tx,
        );
        return { ok: true };
      });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/studio/orgs/:slug/billing-invoices/:id/mark-paid",
    async (req) => {
      const body = z
        .object({ paidOn: date, note: z.string().trim().min(1, "Say how it was paid.").max(500) })
        .parse(req.body);
      return studio(req, req.params.slug, async (tx) => {
        await sql`SELECT app.mark_billing_invoice_paid(${uuid(req.params.id)}::uuid, ${body.paidOn}::date, ${body.note})`.execute(
          tx,
        );
        return { ok: true };
      });
    },
  );

  // Runs the billing run now (it also runs once a day on its own).
  app.post("/api/studio/billing/run", async (req) => {
    await requireStudioAdmin(s, req);
    const r = await system((tx) => one(tx, sql`SELECT app.run_billing() AS r`));
    // Last month's texting, at cost plus 20%, once an organization's reaches $1.
    await system((tx) => sql`SELECT app.bill_texting()`.execute(tx));
    s.kickJobs?.();
    return r;
  });

  // ===========================================================================
  // Proof & Batter billing: the owner's side
  // ===========================================================================

  const owner = async <T>(
    req: FastifyRequest,
    slug: string,
    fn: (tx: Tx, org: OrgRef, id: Identity) => Promise<T>,
  ) => {
    const id = await requireVerified(s, req);
    return inOrgContext(s, req, id, slug, async (tx, org) => {
      if (org.role !== "owner" && !id.isStudioAdmin) throw new ApiError(403, "owners_only");
      return fn(tx, org, id);
    });
  };

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/billing", async (req) =>
    owner(req, req.params.slug, (tx, org) => billingSummary(tx, org.id)),
  );

  // The owner's decision on a studio proposal. Approving a prepaid or one-time item issues its invoice.
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/billing/products/:id/answer",
    async (req) => {
      const productId = uuid(req.params.id);
      const body = z
        .object({ approve: z.boolean(), reason: z.string().trim().max(1000).default("") })
        .parse(req.body);
      const r = await owner(req, req.params.slug, (tx) =>
        one<{ status: string; invoiceId: string | null }>(
          tx,
          sql`SELECT app.answer_product(${productId}::uuid, ${body.approve}, ${body.reason}) AS r`,
        ),
      );
      s.kickJobs?.();
      return r;
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/billing/invoices/:id/pay",
    async (req) => {
      const invoiceId = uuid(req.params.id);
      const ctx = await owner(req, req.params.slug, async (tx, org) => {
        const reuse = await one<{ url: string } | null>(
          tx,
          sql`SELECT app.open_payment('billing', ${invoiceId}::uuid) AS r`,
        );
        const inv = await tx
          .selectFrom("billing_invoices")
          .select(["number", "total_cents", "status"])
          .where("id", "=", invoiceId)
          .executeTakeFirst();
        if (!inv) throw new ApiError(404, "not_found");
        if (inv.status !== "open") throw new ApiError(409, "invoice_closed");
        return { reuse, inv, org };
      });
      if (ctx.reuse) return { url: ctx.reuse.url };
      const back = `${s.config.DASHBOARD_URL}/w/${ctx.org.slug}/billing`;
      const link = await payments.createPaymentLink({
        amountCents: ctx.inv.total_cents,
        currency: "usd",
        description: `Proof & Batter invoice ${ctx.inv.number}`,
        metadata: { purpose: "billing", invoiceId, orgId: ctx.org.id },
        successUrl: `${back}?paid=${invoiceId}`,
        cancelUrl: back,
      });
      await owner(req, req.params.slug, (tx) =>
        sql`SELECT app.add_payment('billing', ${invoiceId}::uuid, ${payments.name}, ${link.id},
            ${ctx.inv.total_cents}, ${link.url})`.execute(tx),
      );
      return { url: link.url };
    },
  );

  // ===========================================================================
  // The organization's payment account
  // ===========================================================================

  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/money", async (req) => {
    const id = await requireVerified(s, req);
    return inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      const status = await one<Record<string, unknown> | null>(
        tx,
        sql`SELECT app.money_status(${org.id}::uuid) AS r`,
      );
      if (!status) throw new ApiError(404, "not_found");
      // Studio admins only with support access the owner granted (the same rule as the database's).
      const support =
        org.role !== "owner" && id.isStudioAdmin
          ? await one<boolean>(tx, sql`SELECT app.has_support_access(${org.id}::uuid) AS r`)
          : false;
      return { ...status, canConnect: org.role === "owner" || support, processor: payments.name };
    });
  });

  app.post<{ Params: { slug: string } }>(
    "/api/orgs/:slug/payments-account/connect",
    async (req) => {
      const ctx = await owner(req, req.params.slug, async (tx, org, id) => {
        const existing = await tx
          .selectFrom("processor_accounts")
          .select(["account_ref", "provider", "status", "disconnect_reason"])
          .where("org_id", "=", org.id)
          .executeTakeFirst();
        return { existing, org, id };
      });
      // Cut off at the processor, we can't reach the old account any more: start a new one.
      let account =
        ctx.existing?.provider === payments.name && ctx.existing.disconnect_reason !== "processor"
          ? ctx.existing.account_ref
          : null;
      if (ctx.existing?.status === "active") throw new ApiError(409, "already_connected");
      if (!account) {
        account = (
          await payments.createAccount({
            orgName: ctx.org.name,
            email: ctx.id.email,
            orgId: ctx.org.id,
          })
        ).account;
      }
      await owner(req, req.params.slug, async (tx, org, id) => {
        if (ctx.existing)
          await tx
            .updateTable("processor_accounts")
            .set({ provider: payments.name, account_ref: account, status: "pending" })
            .where("org_id", "=", org.id)
            .execute();
        else
          await tx
            .insertInto("processor_accounts")
            .values({
              org_id: org.id,
              provider: payments.name,
              account_ref: account,
              connected_by: id.userId,
            })
            .execute();
        await audit(tx, org.id, "payments_account.connect_started", "processor_accounts", org.id, {
          provider: payments.name,
        });
      });
      const back = `${s.config.DASHBOARD_URL}/w/${ctx.org.slug}/money`;
      const link = await payments.onboardingLink({
        account,
        returnUrl: `${back}?connected=1`,
        refreshUrl: `${back}?connect=again`,
      });
      return { url: link.url };
    },
  );

  // Asks the processor where the account stands (the webhook also says, later).
  app.post<{ Params: { slug: string } }>(
    "/api/orgs/:slug/payments-account/refresh",
    async (req) => {
      const row = await owner(req, req.params.slug, (tx, org) =>
        tx
          .selectFrom("processor_accounts")
          .select(["account_ref", "provider"])
          .where("org_id", "=", org.id)
          .where("status", "<>", "disconnected")
          .executeTakeFirst(),
      );
      if (!row || row.provider !== payments.name) throw new ApiError(404, "not_found");
      const a = await payments.getAccount(row.account_ref);
      await system((tx) =>
        sql`SELECT app.update_processor_account(${payments.name}, ${row.account_ref}, ${a.chargesEnabled}, ${a.detailsSubmitted})`.execute(
          tx,
        ),
      );
      return { chargesEnabled: a.chargesEnabled, detailsSubmitted: a.detailsSubmitted };
    },
  );

  app.post<{ Params: { slug: string } }>(
    "/api/orgs/:slug/payments-account/disconnect",
    async (req) => {
      const out = await owner(req, req.params.slug, async (tx, org) => {
        // The database also queues closing the payment pages customers have open.
        const r = await tx
          .updateTable("processor_accounts")
          .set({ status: "disconnected" })
          .where("org_id", "=", org.id)
          .returning("org_id")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        await audit(tx, org.id, "payments_account.disconnected", "processor_accounts", org.id);
        return { ok: true };
      });
      s.kickJobs?.();
      return out;
    },
  );

  // ===========================================================================
  // Invoices, estimates and deposits
  // ===========================================================================

  /** Money received from customers and donors, by month (six) or year (four). */
  app.get<{ Params: { slug: string }; Querystring: { by?: string } }>(
    "/api/orgs/:slug/received",
    async (req) => {
      const by = z.enum(["month", "year"]).default("month").parse(req.query.by);
      return workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org }) => {
          const on = (
            await sql<{ on: boolean }>`
              SELECT app.has_module(${org.id}::uuid, 'invoices') OR app.has_module(${org.id}::uuid, 'donations') AS on`.execute(
              tx,
            )
          ).rows[0]!.on;
          if (!on) throw new ApiError(403, "module_off");
          const rows = await sql<{ d: string; cents: string }>`
            SELECT to_char(starts_on, 'YYYY-MM-DD') AS d, cents FROM app.money_received(${org.id}::uuid, ${by})`.execute(
            tx,
          );
          return { periods: rows.rows.map((r) => ({ startsOn: r.d, cents: Number(r.cents) })) };
        },
        { manage: true },
      );
    },
  );

  app.get<{ Params: { slug: string }; Querystring: { status?: string; kind?: string } }>(
    "/api/ws/:slug/invoices",
    async (req) =>
      managed(req, req.params.slug, "invoices", async (w) => {
        let q = selectInvoices(w.tx).orderBy("i.created_at", "desc").limit(500);
        if (req.query.kind && ["invoice", "estimate", "deposit"].includes(req.query.kind))
          q = q.where("i.kind", "=", req.query.kind as "invoice");
        if (req.query.status === "open") q = q.where("i.status", "=", "sent");
        else if (req.query.status) q = q.where("i.status", "=", req.query.status as "sent");
        const rows = (await q.execute()).map((r) => invoiceJson(r as InvoiceRow));
        const open = rows.filter((r) => r.status === "sent" && r.kind !== "estimate");
        const account = await one<unknown>(
          w.tx,
          sql`SELECT app.pay_account(${w.org.id}::uuid) AS r`,
        );
        return {
          invoices: rows,
          totals: {
            openCents: open.reduce((n, r) => n + r.totalCents - r.amountPaidCents, 0),
            overdue: open.filter((r) => r.overdue).length,
            paidThisMonthCents: rows
              .filter(
                (r) =>
                  r.status === "paid" &&
                  r.paidAt &&
                  new Date(r.paidAt).toISOString().slice(0, 7) ===
                    new Date().toISOString().slice(0, 7),
              )
              .reduce((n, r) => n + r.totalCents - r.refundedCents, 0),
          },
          canTakePayments: account !== null,
        };
      }),
  );

  const loadInvoice = async (w: Workspace, id: string) => {
    const row = await selectInvoices(w.tx).where("i.id", "=", uuid(id)).executeTakeFirst();
    if (!row) throw new ApiError(404, "not_found");
    return row as InvoiceRow;
  };

  const invoiceDetail = async (w: Workspace, id: string) => {
    const i = await loadInvoice(w, id);
    const [ls, pays, related] = await Promise.all([
      lines(w.tx, i.id),
      w.tx
        .selectFrom("payments")
        .select([
          "id",
          "amount_cents",
          "status",
          "created_at",
          "succeeded_at",
          "refunded_cents",
          "dispute_status",
          "dispute_cents",
          "disputed_at",
          "dispute_respond_by",
        ])
        .where("invoice_id", "=", i.id)
        .orderBy("created_at", "desc")
        .execute(),
      w.tx
        .selectFrom("invoices")
        .select(["id", "kind", "number", "status", "total_cents"])
        .where((eb) =>
          eb.or([
            eb("from_estimate_id", "=", i.id),
            ...(i.from_estimate_id ? [eb("id", "=", i.from_estimate_id)] : []),
          ]),
        )
        .execute(),
    ]);
    return {
      ...invoiceJson(i),
      lines: ls,
      payments: pays.map((p) => ({
        id: p.id,
        amountCents: p.amount_cents,
        status: p.status,
        createdAt: p.created_at,
        succeededAt: p.succeeded_at,
        refundedCents: p.refunded_cents,
        dispute: p.dispute_status && {
          status: p.dispute_status,
          amountCents: p.dispute_cents,
          openedAt: p.disputed_at,
          respondBy: p.dispute_respond_by,
        },
      })),
      related: related.map((r) => ({
        id: r.id,
        kind: r.kind,
        number: r.number,
        status: r.status,
        totalCents: r.total_cents,
      })),
      customerLink:
        i.status === "draft"
          ? null
          : invoiceUrl(
              s.domains.base(w.org.slug),
              w.org.slug,
              invoiceToken(s.config.AUTH_SECRET, i.id),
            ),
    };
  };

  const writeLines = async (w: Workspace, invoiceId: string, ls: z.infer<typeof lineBody>[]) => {
    await w.tx.deleteFrom("invoice_lines").where("invoice_id", "=", invoiceId).execute();
    if (ls.length)
      await w.tx
        .insertInto("invoice_lines")
        .values(
          ls.map((l, n) => ({
            org_id: w.org.id,
            invoice_id: invoiceId,
            position: n + 1,
            description: l.description,
            quantity: l.quantity,
            unit_cents: l.unitCents,
          })),
        )
        .execute();
  };

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/invoices", async (req, reply) => {
    const body = invoiceBody.parse(req.body);
    const out = await managed(req, req.params.slug, "invoices", async (w) => {
      const contact = await w.tx
        .selectFrom("contacts")
        .select(["id", "is_minor"])
        .where("id", "=", body.contactId)
        .where("merged_into", "is", null)
        .executeTakeFirst();
      if (!contact) throw new ApiError(404, "not_found");
      if (contact.is_minor) throw new ApiError(422, "minor_contact");
      const { id } = await w.tx
        .insertInto("invoices")
        .values({
          org_id: w.org.id,
          kind: body.kind,
          contact_id: body.contactId,
          title: body.title,
          memo: body.memo,
          discount_percent: body.discountPercent,
          due_on: body.dueOn,
          created_by: w.id.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await writeLines(w, id, body.lines);
      return invoiceDetail(w, id);
    });
    return reply.status(201).send(out);
  });

  app.get<{ Params: { slug: string; id: string } }>("/api/ws/:slug/invoices/:id", async (req) =>
    managed(req, req.params.slug, "invoices", (w) => invoiceDetail(w, req.params.id)),
  );

  app.patch<{ Params: { slug: string; id: string } }>("/api/ws/:slug/invoices/:id", async (req) => {
    const body = invoicePatch.parse(req.body);
    return managed(req, req.params.slug, "invoices", async (w) => {
      const i = await loadInvoice(w, req.params.id);
      if (i.status !== "draft") throw new ApiError(409, "invoice_not_draft");
      const set: Record<string, unknown> = {};
      if (body.contactId !== undefined) set.contact_id = body.contactId;
      if (body.title !== undefined) set.title = body.title;
      if (body.memo !== undefined) set.memo = body.memo;
      if (body.discountPercent !== undefined) set.discount_percent = body.discountPercent;
      if (body.dueOn !== undefined) set.due_on = body.dueOn;
      if (Object.keys(set).length)
        await w.tx.updateTable("invoices").set(set).where("id", "=", i.id).execute();
      if (body.lines) await writeLines(w, i.id, body.lines);
      return invoiceDetail(w, i.id);
    });
  });

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/invoices/:id",
    async (req, reply) => {
      await managed(req, req.params.slug, "invoices", async (w) => {
        const r = await w.tx
          .deleteFrom("invoices")
          .where("id", "=", uuid(req.params.id))
          .where("status", "=", "draft")
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(409, "invoice_not_draft");
      });
      return reply.status(204).send();
    },
  );

  /** Sends a draft: numbers it and emails the customer their link. */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/invoices/:id/send",
    async (req) => {
      const out = await managed(req, req.params.slug, "invoices", async (w) => {
        const r = await one<{ number: string }>(
          w.tx,
          sql`SELECT app.send_invoice(${uuid(req.params.id)}::uuid) AS r`,
        );
        const i = await loadInvoice(w, req.params.id);
        const account = await one<unknown>(
          w.tx,
          sql`SELECT app.pay_account(${w.org.id}::uuid) AS r`,
        );
        return {
          number: r.number,
          i,
          canPay: account !== null && i.kind !== "estimate",
          org: w.org,
        };
      });
      const link = invoiceUrl(
        s.domains.base(out.org.slug),
        out.org.slug,
        invoiceToken(s.config.AUTH_SECRET, out.i.id),
      );
      await s.email.send(
        invoiceEmail(
          {
            to: out.i.email!,
            name: displayName({ ...out.i, email: null }),
            orgName: out.org.name,
            kind: out.i.kind as "invoice",
            number: out.number,
            title: out.i.title,
            totalCents: out.i.total_cents,
            dueOn: out.i.due_on,
            memo: out.i.memo,
            link,
            canPayOnline: out.canPay,
          },
          s.config.EMAIL_FROM,
        ),
      );
      return { number: out.number, customerLink: link };
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/invoices/:id/void",
    async (req) =>
      managed(req, req.params.slug, "invoices", async (w) => {
        await sql`SELECT app.void_invoice(${uuid(req.params.id)}::uuid)`.execute(w.tx);
        return invoiceDetail(w, req.params.id);
      }),
  );

  /** The business records the customer's answer (a phone call, an email). */
  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/invoices/:id/answer",
    async (req) => {
      const body = z.object({ accept: z.boolean() }).parse(req.body);
      return managed(req, req.params.slug, "invoices", async (w) => {
        await sql`SELECT app.answer_estimate(${uuid(req.params.id)}::uuid, ${body.accept})`.execute(
          w.tx,
        );
        return invoiceDetail(w, req.params.id);
      });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/invoices/:id/convert",
    async (req) => {
      const body = z
        .object({ depositPercent: z.coerce.number().int().min(0).max(90).default(0) })
        .parse(req.body ?? {});
      return managed(req, req.params.slug, "invoices", async (w) =>
        one<{ invoiceId: string; depositId: string | null }>(
          w.tx,
          sql`SELECT app.invoice_from_estimate(${uuid(req.params.id)}::uuid, ${body.depositPercent}) AS r`,
        ),
      );
    },
  );

  // ===========================================================================
  // The customer's signed link: see the invoice, pay it, or answer an estimate
  // ===========================================================================

  const publicInvoice = async (token: string) => {
    const id = openInvoiceToken(s.config.AUTH_SECRET, token);
    if (!id) throw new ApiError(404, "not_found");
    const v = await system((tx) =>
      one<Record<string, unknown> | null>(tx, sql`SELECT app.invoice_public(${id}::uuid) AS r`),
    );
    if (!v) throw new ApiError(404, "not_found");
    return v as Record<string, unknown> & {
      id: string;
      orgId: string;
      orgSlug: string;
      orgName: string;
      number: string;
      title: string;
      kind: string;
      status: string;
      totalCents: number;
      amountPaidCents: number;
      customerEmail: string | null;
      canPay: boolean;
    };
  };

  app.get<{ Params: { token: string } }>("/api/public/invoices/:token", async (req) => {
    const v = await publicInvoice(req.params.token);
    // What the customer sees: no internal ids, and no email address for whoever holds the link.
    const shown: Record<string, unknown> = { ...v };
    for (const k of ["orgId", "id", "customerEmail"]) delete shown[k];
    return shown;
  });

  app.post<{ Params: { token: string } }>("/api/public/invoices/:token/pay", async (req) => {
    const v = await publicInvoice(req.params.token);
    await anon(req, (tx) => throttle(tx, s, requestMeta(req).ip, "invoice-pay", 30));
    if (!v.canPay) throw new ApiError(409, "cannot_pay_online");
    const due = v.totalCents - v.amountPaidCents;
    const ctx = await system(async (tx) => {
      const reuse = await one<{ url: string; amountCents: number } | null>(
        tx,
        sql`SELECT app.open_payment('invoice', ${v.id}::uuid) AS r`,
      );
      const account = await one<{ provider: string; account: string } | null>(
        tx,
        sql`SELECT app.pay_account(${v.orgId}::uuid) AS r`,
      );
      return { reuse, account };
    });
    if (ctx.reuse && ctx.reuse.amountCents === due) return { url: ctx.reuse.url };
    if (!ctx.account || ctx.account.provider !== payments.name)
      throw new ApiError(409, "payments_not_set_up");
    const back = invoiceUrl(s.domains.base(v.orgSlug), v.orgSlug, req.params.token);
    const link = await payments.createPaymentLink({
      amountCents: due,
      currency: "usd",
      description: `${v.orgName} ${v.number}${v.title ? `: ${v.title}` : ""}`,
      metadata: { purpose: "invoice", invoiceId: v.id, orgId: v.orgId },
      successUrl: `${back}?paid=1`,
      cancelUrl: back,
      account: ctx.account.account,
      customerEmail: v.customerEmail ?? undefined,
    });
    await system((tx) =>
      sql`SELECT app.add_payment('invoice', ${v.id}::uuid, ${payments.name}, ${link.id}, ${due}, ${link.url})`.execute(
        tx,
      ),
    );
    return { url: link.url };
  });

  app.post<{ Params: { token: string } }>("/api/public/invoices/:token/answer", async (req) => {
    const body = z.object({ accept: z.boolean() }).parse(req.body);
    const v = await publicInvoice(req.params.token);
    await anon(req, (tx) => throttle(tx, s, requestMeta(req).ip, "estimate-answer", 30));
    await system((tx) =>
      sql`SELECT app.answer_estimate(${v.id}::uuid, ${body.accept})`.execute(tx),
    );
    return { status: body.accept ? "accepted" : "declined" };
  });

  // ===========================================================================
  // Donations
  // ===========================================================================

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/donations", async (req) =>
    managed(req, req.params.slug, "donations", async (w) => {
      const [gifts, monthly, account] = await Promise.all([
        w.tx
          .selectFrom("donations")
          .select([
            "id",
            "contact_id",
            "donor_name",
            "donor_email",
            "amount_cents",
            "refunded_cents",
            disputed("donation_id", "donations.id").as("disputed"),
            "fund",
            "note",
            "method",
            "source",
            "status",
            "anonymous",
            sql<string | null>`to_char(received_on, 'YYYY-MM-DD')`.as("received_on"),
            "receipt_number",
            "receipt_sent_at",
            "recurring_id",
            "created_at",
          ])
          .where("status", "in", ["succeeded", "refunded"])
          .orderBy("received_on", "desc")
          .orderBy("created_at", "desc")
          .limit(1000)
          .execute(),
        w.tx
          .selectFrom("recurring_donations")
          .select([
            "id",
            "donor_name",
            "donor_email",
            "amount_cents",
            "fund",
            "status",
            "started_at",
            "cancelled_at",
          ])
          .where("status", "<>", "pending")
          .orderBy("created_at", "desc")
          .execute(),
        one<unknown>(w.tx, sql`SELECT app.pay_account(${w.org.id}::uuid) AS r`),
      ]);
      const year = new Date().toISOString().slice(0, 4);
      const month = new Date().toISOString().slice(0, 7);
      const ok = gifts.filter((g) => g.status === "succeeded");
      return {
        gifts: gifts.map((g) => ({
          id: g.id,
          contactId: g.contact_id,
          donorName: g.donor_name,
          donorEmail: g.donor_email,
          amountCents: g.amount_cents,
          refundedCents: g.refunded_cents,
          disputed: g.disputed,
          fund: g.fund,
          note: g.note,
          method: g.method,
          source: g.source,
          status: g.status,
          anonymous: g.anonymous,
          receivedOn: g.received_on,
          receiptNumber: g.receipt_number,
          receiptSent: !!g.receipt_sent_at,
          monthly: !!g.recurring_id,
        })),
        monthly: monthly.map((m) => ({
          id: m.id,
          donorName: m.donor_name,
          donorEmail: m.donor_email,
          amountCents: m.amount_cents,
          fund: m.fund,
          status: m.status,
          startedAt: m.started_at,
          cancelledAt: m.cancelled_at,
        })),
        totals: {
          thisYearCents: ok
            .filter((g) => g.received_on?.startsWith(year))
            .reduce((n, g) => n + g.amount_cents - g.refunded_cents, 0),
          thisMonthCents: ok
            .filter((g) => g.received_on?.startsWith(month))
            .reduce((n, g) => n + g.amount_cents - g.refunded_cents, 0),
          donorsThisYear: new Set(
            ok
              .filter((g) => g.received_on?.startsWith(year))
              .map((g) => g.contact_id ?? g.donor_name),
          ).size,
          monthlyCents: monthly
            .filter((m) => m.status === "active")
            .reduce((n, m) => n + m.amount_cents, 0),
        },
        canTakeGiftsOnline: account !== null,
        widgetUrl: `/api/public/orgs/${w.org.slug}/donate`,
      };
    }),
  );

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/donations", async (req, reply) => {
    const body = z
      .object({
        name: z.string().trim().min(1, "Who gave it?").max(200),
        email: z.union([z.literal(""), z.string().trim().max(254).email()]).default(""),
        amountCents: cents.min(100, "Gifts start at $1.").max(10_000_000),
        method: z.enum(["check", "cash", "other"]).default("check"),
        fund: z.string().trim().max(120).default(""),
        note: z.string().trim().max(1000).default(""),
        receivedOn: date.optional(),
        contactId: z.string().uuid().optional(),
      })
      .parse(req.body);
    const id = await managed(req, req.params.slug, "donations", (w) =>
      one<string>(
        w.tx,
        sql`SELECT app.record_offline_gift(${w.org.id}::uuid, ${JSON.stringify(body)}::jsonb) AS r`,
      ),
    );
    s.kickJobs?.();
    return reply.status(201).send({ id });
  });

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/recurring-donations/:id/stop",
    async (req) => {
      const r = await managed(req, req.params.slug, "donations", (w) =>
        w.tx
          .selectFrom("recurring_donations")
          .select(["id", "provider", "provider_ref", "status"])
          .where("id", "=", uuid(req.params.id))
          .executeTakeFirst(),
      );
      if (!r) throw new ApiError(404, "not_found");
      if (r.status !== "active") throw new ApiError(409, "already_stopped");
      if (r.provider_ref && r.provider === payments.name) {
        const acct = await managed(req, req.params.slug, "donations", (w) =>
          one<{ account: string; reachable: boolean } | null>(
            w.tx,
            sql`SELECT app.recurring_gift_account(${r.id}::uuid) AS r`,
          ),
        );
        if (!acct?.reachable) throw new ApiError(409, "stop_at_processor");
        await payments.cancelRecurring(r.provider_ref, acct.account);
      }
      return managed(req, req.params.slug, "donations", async (w) => {
        await w.tx
          .updateTable("recurring_donations")
          .set({ status: "cancelled", cancelled_at: new Date() })
          .where("id", "=", r.id)
          .execute();
        await audit(w.tx, w.org.id, "recurring_donation.stopped", "recurring_donations", r.id);
        return { ok: true };
      });
    },
  );

  // --- Public: the donation widget -----------------------------------------

  const cors = (req: FastifyRequest, reply: FastifyReply, slug: string) =>
    widgetCors(s, req, reply, slug);
  app.options<{ Params: { slug: string } }>("/api/public/orgs/:slug/donate", async (req, reply) => {
    await cors(req, reply, req.params.slug);
    return reply.status(204).send();
  });

  app.get<{ Params: { slug: string } }>("/api/public/orgs/:slug/donate", async (req, reply) => {
    await cors(req, reply, req.params.slug);
    const profile = await anon(req, (tx) =>
      one<Record<string, unknown> | null>(
        tx,
        sql`SELECT app.public_donate_profile(${req.params.slug}) AS r`,
      ),
    );
    if (!profile) throw new ApiError(404, "not_found");
    reply.header("cache-control", "public, max-age=60");
    return profile;
  });

  app.post<{ Params: { slug: string } }>("/api/public/orgs/:slug/donate", async (req, reply) => {
    await cors(req, reply, req.params.slug);
    const body = giftBody.parse(req.body);
    if (body.website) return { url: null }; // a bot filled the hidden field
    const g = await anon(req, async (tx) => {
      await throttle(tx, s, requestMeta(req).ip, `donate:${req.params.slug}`, 20);
      return one<{
        orgId: string;
        orgName: string;
        donationId?: string;
        recurringId?: string;
        accountRef: string;
        provider: string;
        amountCents: number;
      }>(
        tx,
        sql`SELECT app.start_donation(${req.params.slug}, ${JSON.stringify(body)}::jsonb) AS r`,
      );
    });
    if (g.provider !== payments.name) throw new ApiError(409, "payments_not_set_up");
    const page = `${s.domains.base(req.params.slug)}/${req.params.slug}/give`;
    const link = await payments.createPaymentLink({
      amountCents: g.amountCents,
      currency: "usd",
      description: `${body.monthly ? "Monthly gift" : "Gift"} to ${g.orgName}${body.fund ? ` for ${body.fund}` : ""}`,
      metadata: {
        purpose: "donation",
        orgId: g.orgId,
        ...(g.donationId ? { donationId: g.donationId } : { recurringId: g.recurringId! }),
      },
      successUrl: `${page}?thanks=1`,
      cancelUrl: page,
      account: g.accountRef,
      customerEmail: body.email,
      ...(body.monthly ? { recurring: "month" as const } : {}),
    });
    await anon(req, (tx) =>
      g.donationId
        ? sql`SELECT app.add_payment('donation', ${g.donationId}::uuid, ${payments.name}, ${link.id}, ${g.amountCents}, ${link.url})`.execute(
            tx,
          )
        : sql`SELECT app.attach_recurring_ref(${g.recurringId!}::uuid, ${payments.name}, ${link.id})`.execute(
            tx,
          ),
    );
    return { url: link.url };
  });

  // ===========================================================================
  // The portal: a member's own invoices and gifts
  // ===========================================================================

  app.get<{ Params: { slug: string } }>("/api/portal/:slug/money", async (req) => {
    const id = await requireVerified(s, req);
    return inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      if (org.role !== "member") throw new ApiError(404, "not_found");
      const [invoices, gifts, monthly] = await Promise.all([
        selectInvoices(tx).orderBy("i.issued_on", "desc").execute(),
        tx
          .selectFrom("donations")
          .select([
            "id",
            "amount_cents",
            "refunded_cents",
            "fund",
            sql<string | null>`to_char(received_on, 'YYYY-MM-DD')`.as("received_on"),
            "receipt_number",
            "status",
            "recurring_id",
          ])
          .orderBy("received_on", "desc")
          .execute(),
        tx
          .selectFrom("recurring_donations")
          .select(["id", "amount_cents", "fund", "status", "started_at"])
          .where("status", "=", "active")
          .execute(),
      ]);
      return {
        invoices: invoices.map((i) => ({
          ...invoiceJson(i as InvoiceRow),
          link: invoiceUrl(
            s.domains.base(org.slug),
            org.slug,
            invoiceToken(s.config.AUTH_SECRET, i.id),
          ),
        })),
        gifts: gifts.map((g) => ({
          id: g.id,
          amountCents: g.amount_cents,
          refundedCents: g.refunded_cents,
          fund: g.fund,
          receivedOn: g.received_on,
          receiptNumber: g.receipt_number,
          status: g.status,
          monthly: !!g.recurring_id,
        })),
        monthly: monthly.map((m) => ({
          id: m.id,
          amountCents: m.amount_cents,
          fund: m.fund,
          startedAt: m.started_at,
        })),
      };
    });
  });

  // ===========================================================================
  // The processor's webhook
  // ===========================================================================

  app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "string", bodyLimit: 512 * 1024 },
      (_req, body, done) => done(null, body),
    );
    scope.post("/api/webhooks/payments", async (req, reply) => {
      const raw = typeof req.body === "string" ? req.body : "";
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers))
        if (typeof v === "string") headers[k.toLowerCase()] = v;
      let ev: PaymentEvent;
      try {
        ev = await payments.parseWebhook(raw, headers);
      } catch {
        throw new ApiError(401, "bad_signature");
      }
      const result = await handlePaymentEvent(ev);
      s.kickJobs?.();
      // A month's charge can arrive before the checkout that started it: ask the processor to retry.
      if (result === "retry_later") return reply.status(409).send({ result });
      return { result };
    });
  });

  async function handlePaymentEvent(ev: PaymentEvent): Promise<string> {
    const p = payments.name;
    const r = await system(async (tx) => {
      switch (ev.type) {
        case "payment.succeeded":
        case "payment.failed":
        case "payment.refunded": {
          const status = ev.type.slice("payment.".length);
          return one<{ result: string }>(
            tx,
            sql`SELECT app.record_payment(${p}, ${ev.paymentId}, ${status}, ${ev.amountCents}) AS r`,
          );
        }
        case "payment.disputed":
          return one<{ result: string }>(
            tx,
            sql`SELECT app.record_dispute(${p}, ${ev.paymentId}, ${ev.disputeRef}, ${ev.status}, ${ev.amountCents}, ${ev.respondBy}) AS r`,
          );
        case "account.disconnected":
          await sql`SELECT app.processor_disconnected(${p}, ${ev.account})`.execute(tx);
          return { result: "recorded" };
        case "recurring.started":
          return one<{ result: string }>(
            tx,
            sql`SELECT app.confirm_recurring_ref(${p}, ${ev.paymentId}, ${ev.recurringRef}) AS r`,
          );
        case "recurring.charged": {
          const out = await one<{ result: string }>(
            tx,
            sql`SELECT app.record_recurring_gift(${p}, ${ev.recurringRef}, ${ev.chargeRef}, ${ev.amountCents}) AS r`,
          );
          return out.result === "unknown_payment" ? { result: "retry_later" } : out;
        }
        case "recurring.ended":
          await sql`SELECT app.end_recurring_gift(${p}, ${ev.recurringRef})`.execute(tx);
          return { result: "recorded" };
        case "account.updated":
          await sql`SELECT app.update_processor_account(${p}, ${ev.account}, ${ev.chargesEnabled}, ${ev.detailsSubmitted})`.execute(
            tx,
          );
          return { result: "recorded" };
        default:
          return { result: "ignored" };
      }
    });
    return r.result;
  }

  // ===========================================================================
  // Development only: a stand-in checkout page for the in-memory processor
  // ===========================================================================

  if (s.config.NODE_ENV !== "production" && payments.name === "memory") {
    const mem = payments as unknown as {
      links: Map<
        string,
        { amountCents: number; description: string; successUrl: string; cancelUrl: string }
      >;
      complete(id: string): string;
    };
    app.get<{ Params: { id: string } }>("/api/dev/pay/:id", async (req, reply) => {
      const link = mem.links.get(req.params.id);
      if (!link) throw new ApiError(404, "not_found");
      const esc = (t: string) =>
        t.replace(
          /[&<>"]/g,
          (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
        );
      reply.header("content-type", "text/html; charset=utf-8");
      reply.header(
        "content-security-policy",
        // The form redirects back to the dashboard or portal once paid, so those may follow it.
        `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(s.config.DASHBOARD_URL).origin} ${new URL(s.config.PORTAL_URL).origin}`,
      );
      return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Test checkout</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#FBFAF7;color:#16130F;max-width:28rem;margin:2rem auto;padding:0 1rem}
.card{background:#fff;border:1px solid #E5DED3;border-radius:12px;padding:1.25rem}button{font:inherit;min-height:44px;padding:0 1.25rem;border-radius:999px;border:0;background:#B4470C;color:#fff;cursor:pointer}
button:focus-visible,a:focus-visible{outline:3px solid #16130F;outline-offset:2px}a{color:#B4470C}.note{font-size:.875rem;color:#5A524A}</style></head>
<body><main class="card"><p class="note">Test payment page (development only). No card is charged.</p>
<h1 style="font-size:1.25rem">${esc(link.description)}</h1><p style="font-size:1.5rem;margin:.5rem 0 1rem"><strong>$${(link.amountCents / 100).toFixed(2)}</strong></p>
<form method="post" action="/api/dev/pay/${esc(req.params.id)}/complete"><button type="submit">Pay $${(link.amountCents / 100).toFixed(2)} (test)</button></form>
<p><a href="${esc(link.cancelUrl)}">Go back without paying</a></p></main></body></html>`;
    });
    app.register(async (scope) => {
      scope.addContentTypeParser(
        "application/x-www-form-urlencoded",
        { parseAs: "string", bodyLimit: 1024 },
        (_req, _body, done) => done(null, {}),
      );
      scope.post<{ Params: { id: string } }>("/api/dev/pay/:id/complete", async (req, reply) => {
        const link = mem.links.get(req.params.id);
        if (!link) throw new ApiError(404, "not_found");
        const sign = { "x-memory-signature": "valid" };
        const ev = await payments.parseWebhook(mem.complete(req.params.id), sign);
        await handlePaymentEvent(ev);
        // A real processor follows a new monthly gift with its first month's charge.
        if (ev.type === "recurring.started")
          await handlePaymentEvent(
            await payments.parseWebhook(
              JSON.stringify({
                type: "recurring.charged",
                recurringRef: ev.recurringRef,
                chargeRef: `${ev.recurringRef}_1`,
                amountCents: link.amountCents,
              }),
              sign,
            ),
          );
        s.kickJobs?.();
        return reply.redirect(link.successUrl, 303);
      });
    });
  }
}
