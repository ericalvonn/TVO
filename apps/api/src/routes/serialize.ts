import { resolveEntitlements, type Tx } from "@pb/db";

export async function orgEntitlements(
  tx: Tx,
  org: {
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
        ])
        .where("code", "=", org.plan_code)
        .executeTakeFirst()
    : undefined;
  return {
    plan: plan
      ? {
          code: plan.code,
          name: plan.name,
          studioMinutes: plan.studio_minutes,
          monthlyPriceCents: plan.monthly_price_cents,
          priceIsMinimum: plan.price_is_minimum,
        }
      : null,
    entitlements: resolveEntitlements(plan ?? null, org.module_overrides, org.limit_overrides),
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
