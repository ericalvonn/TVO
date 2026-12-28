import { resolveEntitlements, sql, type Tx } from "@pb/db";

/** What the organization's plan and active tool add-ons switch on. Never studio-only rates. */
export async function orgEntitlements(
  tx: Tx,
  org: {
    id: string;
    plan_code: string | null;
    module_overrides: Record<string, boolean>;
    limit_overrides: Record<string, number>;
  },
) {
  const plan = org.plan_code
    ? await tx
        .selectFrom("plans")
        .select([
          "code",
          "name",
          "modules",
          "limits",
          "studio_minutes",
          "monthly_price_cents",
          "price_is_minimum",
          "price_is_quote",
        ])
        .where("code", "=", org.plan_code)
        .executeTakeFirst()
    : undefined;
  const addons = (
    await sql<{ m: string[] }>`SELECT app.product_modules(${org.id}::uuid) AS m`.execute(tx)
  ).rows[0]!.m;
  return {
    plan: plan
      ? {
          code: plan.code,
          name: plan.name,
          studioMinutes: plan.studio_minutes,
          monthlyPriceCents: plan.monthly_price_cents,
          priceIsMinimum: plan.price_is_minimum,
          priceIsQuote: plan.price_is_quote,
        }
      : null,
    entitlements: resolveEntitlements(
      plan ?? null,
      org.module_overrides,
      org.limit_overrides,
      addons,
    ),
  };
}

export function auditRow(r: {
  id: string;
  action: string;
  actor_kind: string;
  actor_email?: string | null;
  target_table: string | null;
  target_id: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  org_slug?: string | null;
}) {
  return {
    id: r.id,
    action: r.action,
    actorKind: r.actor_kind,
    actorEmail: r.actor_email ?? null,
    orgSlug: r.org_slug ?? null,
    target: r.target_table ? { table: r.target_table, id: r.target_id } : null,
    reason: r.reason,
    metadata: r.metadata,
    at: r.created_at,
  };
}
