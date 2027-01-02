import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, type Tx } from "@pb/db";
import { orgKey } from "@pb/providers";
import { inOrgContext, inUserContext, requireStudioAdmin, requireVerified } from "../context.js";
import { ApiError } from "../lib/http.js";
import { uuid, workspace, type Deps } from "./ws.js";

/**
 * Orders from Proof & Batter: one-time upgrades and merchandise. Asking charges
 * nothing. The studio sends a price, the owner approves it, and the invoice goes
 * out; work starts once it's paid.
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const details = z.string().trim().max(5000).default("");
const orderBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("full_upgrade"), details }).strict(),
  z
    .object({
      kind: z.literal("partial_upgrade"),
      productCodes: z.array(z.string().max(60)).min(1, "Pick at least one piece.").max(30),
      details,
    })
    .strict(),
  z
    .object({
      kind: z.literal("merchandise"),
      merchType: z.enum(["shirts", "drinkware", "stickers", "banners", "cards", "other"]),
      quantity: z
        .number("How many do you need?")
        .int("Use a whole number.")
        .min(1, "How many do you need?")
        .max(100_000, "For more than 100,000, call us."),
      neededOn: date.nullable().default(null),
      details,
    })
    .strict(),
]);

const ordersQuery = (tx: Tx) =>
  tx
    .selectFrom("studio_orders as r")
    .innerJoin("organizations as o", "o.id", "r.org_id")
    .leftJoin("users as u", "u.id", "r.requested_by")
    .select([
      "r.id",
      "r.kind",
      "r.title",
      "r.quantity",
      sql<string | null>`to_char(r.needed_on, 'YYYY-MM-DD')`.as("needed_on"),
      "r.details",
      "r.artwork_name",
      "r.status",
      "r.price_cents",
      "r.price_note",
      "r.closed_reason",
      "r.created_at",
      "u.name as requester",
      "o.slug",
      "o.name as org_name",
      "r.paid_at",
    ]);
type Row = Awaited<ReturnType<ReturnType<typeof ordersQuery>["execute"]>>[number];

const orderOut = (r: Row) => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  quantity: r.quantity,
  neededOn: r.needed_on,
  details: r.details,
  artworkName: r.artwork_name,
  status: r.status,
  priceCents: r.price_cents,
  priceNote: r.price_note,
  /** Whether its invoice is paid, which is when work can start. */
  paid: r.paid_at !== null,
  closedReason: r.closed_reason,
  requestedBy: r.requester,
  createdAt: r.created_at,
  org: { slug: r.slug, name: r.org_name },
});

export function orderRoutes(app: FastifyInstance, s: Deps) {
  const artworkLink = async (tx: Tx, orderId: string) => {
    const f = await tx
      .selectFrom("studio_orders")
      .select(["artwork_key", "artwork_name"])
      .where("id", "=", orderId)
      .executeTakeFirst();
    if (!f?.artwork_key) throw new ApiError(404, "not_found");
    const { url } = await s.storage.createDownloadUrl({
      key: f.artwork_key,
      expiresInSeconds: 300,
      downloadName: f.artwork_name ?? "artwork",
    });
    return { url };
  };

  // ---- The client's side: owners and managers ask, owners approve.
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/orders", async (req) =>
    workspace(
      s,
      req,
      req.params.slug,
      async ({ tx, org, role }) => {
        const next = (
          await sql<{ name: string; studio_minutes: number; current: string }>`
            SELECT n.name, n.studio_minutes, c.name AS current FROM organizations o
            JOIN plans c ON c.code = o.plan_code
            JOIN plans n ON n.code = app.next_plan(o.id) WHERE o.id = ${org.id}::uuid`.execute(tx)
        ).rows[0];
        const pieces = await sql<{
          code: string;
          name: string;
          kind: string;
          price_cents: number | null;
          price_min_cents: number | null;
          price_max_cents: number | null;
          hourly_rate_cents: number | null;
          hours: number | null;
        }>`
          SELECT p.code, p.name, p.kind, p.price_cents, p.price_min_cents, p.price_max_cents,
                 p.hourly_rate_cents, p.block_hours[1] AS hours
          FROM products p WHERE app.order_piece(p) ORDER BY p.sort_order`.execute(tx);
        return {
          canApprove: role === "owner",
          fullUpgrade: next
            ? {
                planName: next.name,
                currentPlan: next.current,
                studioHours: next.studio_minutes / 60,
              }
            : null,
          pieces: pieces.rows.map((p) => {
            // Assistant hours start with the smallest block.
            const block = p.hours && p.hourly_rate_cents ? p.hours * p.hourly_rate_cents : null;
            const fixed = p.price_cents ?? block;
            return {
              code: p.code,
              name: block ? `${p.hours} ${p.name.toLowerCase()}` : p.name,
              lowCents: fixed ?? p.price_min_cents ?? 0,
              // null: "from" the low price.
              highCents: fixed ?? p.price_max_cents,
            };
          }),
          orders: (
            await ordersQuery(tx)
              .where("r.org_id", "=", org.id)
              .orderBy("r.created_at", "desc")
              .limit(200)
              .execute()
          ).map(orderOut),
        };
      },
      { manage: true },
    ),
  );

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/orders", async (req, reply) => {
    const body = orderBody.parse(req.body);
    const id = await workspace(
      s,
      req,
      req.params.slug,
      async ({ tx, org }) =>
        (
          await sql<{
            id: string;
          }>`SELECT app.place_order(${org.id}::uuid, ${JSON.stringify(body)}::jsonb) AS id`.execute(
            tx,
          )
        ).rows[0]!.id,
      { manage: true },
    );
    s.kickJobs?.();
    return reply.status(201).send({ id });
  });

  app.post<{ Params: { slug: string; id: string }; Querystring: { name?: string } }>(
    "/api/orgs/:slug/orders/:id/artwork",
    async (req, reply) => {
      const orderId = uuid(req.params.id);
      const name = z.string().trim().min(1).max(255).parse(req.query.name);
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) throw new ApiError(422, "invalid_input");
      const type = (req.headers["content-type"] ?? "application/octet-stream")
        .split(";")[0]!
        .trim();
      await workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org }) => {
          const key = orgKey(org.id, "orders", randomUUID());
          await sql`SELECT app.set_order_artwork(${orderId}::uuid, ${key}, ${name.replace(/[\\/\r\n]/g, "_")}, ${type})`.execute(
            tx,
          );
          // Inside the transaction: if storage fails, the order keeps what it had.
          await s.storage.putObject(key, body, type);
        },
        { manage: true },
      );
      return reply.status(201).send({ saved: true });
    },
  );

  app.get<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/orders/:id/artwork",
    async (req) => {
      const orderId = uuid(req.params.id);
      return workspace(s, req, req.params.slug, ({ tx }) => artworkLink(tx, orderId), {
        manage: true,
      });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/orders/:id/answer",
    async (req) => {
      const orderId = uuid(req.params.id);
      const body = z
        .object({
          approve: z.boolean(),
          // The price they saw. If the studio changed it since, they look again.
          priceCents: z.number().int().nullable().default(null),
          reason: z.string().trim().max(1000).default(""),
        })
        .strict()
        .parse(req.body);
      const id = await requireVerified(s, req);
      const r = await inOrgContext(
        s,
        req,
        id,
        req.params.slug,
        async (tx) =>
          (
            await sql<{ r: { status: string; invoiceId: string | null } }>`
              SELECT app.answer_order(${orderId}::uuid, ${body.approve}, ${body.priceCents}::int, ${body.reason}) AS r`.execute(
              tx,
            )
          ).rows[0]!.r,
      );
      s.kickJobs?.();
      return r;
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/orders/:id/cancel",
    async (req) => {
      const orderId = uuid(req.params.id);
      await workspace(
        s,
        req,
        req.params.slug,
        ({ tx }) => sql`SELECT app.set_order_status(${orderId}::uuid, 'cancelled', '')`.execute(tx),
        { manage: true },
      );
      return { cancelled: true };
    },
  );

  // ---- The studio's side.
  /** Runs a studio change in the order's own organization, so the record lands there. */
  const onOrder = async (
    req: FastifyRequest,
    orderId: string,
    fn: (tx: Tx) => Promise<unknown>,
  ) => {
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) => {
      const o = await tx
        .selectFrom("studio_orders")
        .select("org_id")
        .where("id", "=", orderId)
        .executeTakeFirst();
      if (!o) throw new ApiError(404, "not_found");
      await sql`SELECT set_config('app.org_id', ${o.org_id}, true)`.execute(tx);
      return fn(tx);
    });
  };

  app.get("/api/studio/orders", async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, async (tx) =>
      (await ordersQuery(tx).orderBy("r.updated_at", "desc").limit(300).execute()).map(orderOut),
    );
  });

  app.get<{ Params: { id: string } }>("/api/studio/orders/:id/artwork", async (req) => {
    const orderId = uuid(req.params.id);
    const id = await requireStudioAdmin(s, req);
    return inUserContext(s, req, id, (tx) => artworkLink(tx, orderId));
  });

  app.post<{ Params: { id: string } }>("/api/studio/orders/:id/price", async (req) => {
    const orderId = uuid(req.params.id);
    const body = z
      .object({
        priceCents: z.number("Enter a price.").int().min(1, "Enter a price.").max(100_000_000),
        note: z.string().trim().max(1000).default(""),
      })
      .strict()
      .parse(req.body);
    await onOrder(req, orderId, (tx) =>
      sql`SELECT app.price_order(${orderId}::uuid, ${body.priceCents}::int, ${body.note})`.execute(
        tx,
      ),
    );
    s.kickJobs?.();
    return { priced: true };
  });

  app.post<{ Params: { id: string } }>("/api/studio/orders/:id/status", async (req) => {
    const orderId = uuid(req.params.id);
    const body = z
      .object({
        status: z.enum(["in_progress", "done", "declined"]),
        reason: z.string().trim().max(1000).default(""),
      })
      .strict()
      .parse(req.body);
    await onOrder(req, orderId, (tx) =>
      sql`SELECT app.set_order_status(${orderId}::uuid, ${body.status}, ${body.reason})`.execute(
        tx,
      ),
    );
    return { updated: true };
  });
}
