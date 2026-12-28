/**
 * Modules are features of the code; which plan switches them on is data
 * (plans.modules), and studio admins can override them per organization.
 */
export const MODULES = {
  site_care: "Website hosting and updates",
  crm: "Contacts",
  pipeline: "Cases, pipeline and jobs",
  forms: "Forms and requests",
  files: "Files",
  portal: "Member and customer portal",
  booking: "Booking",
  calendar_sync: "Calendar sync",
  events: "Events and registrations",
  reminders: "Reminders",
  messaging: "Messages",
  email_campaigns: "Email campaigns",
  monthly_report: "Monthly report",
  seo_check: "Monthly SEO check",
  proof_room_vault: "The Proof Room: evidence vault",
  credit_tracker: "Business credit tracker",
  roadmap_review: "Quarterly roadmap review",
  strategy_call: "Monthly strategy call",
  managed_automations: "Managed automations",
  proof_room_portfolios: "The Proof Room: portfolios",
  grant_responses: "Grant and bid responses",
  weekly_checkins: "Weekly check-ins",
  invoices: "Invoices and payments",
  donations: "Donations",
  sms: "Texting",
} as const;

export type ModuleKey = keyof typeof MODULES;

export function isModuleKey(key: string): key is ModuleKey {
  return Object.prototype.hasOwnProperty.call(MODULES, key);
}

export interface PlanEntitlementSource {
  modules: readonly string[];
  limits: Record<string, number>;
}

export interface Entitlements {
  modules: ModuleKey[];
  limits: Record<string, number>;
}

/**
 * Effective modules = the plan's modules and those of active tool add-ons,
 * plus overrides set to true, minus overrides set to false. Unknown keys are
 * ignored. Limits merge the same way. Mirrors app.has_module().
 */
export function resolveEntitlements(
  plan: PlanEntitlementSource | null,
  moduleOverrides: Record<string, boolean> = {},
  limitOverrides: Record<string, number> = {},
  addonModules: readonly string[] = [],
): Entitlements {
  const on = new Set<ModuleKey>([...(plan?.modules ?? []), ...addonModules].filter(isModuleKey));
  for (const [key, enabled] of Object.entries(moduleOverrides)) {
    if (!isModuleKey(key)) continue;
    if (enabled === true) on.add(key);
    else if (enabled === false) on.delete(key);
  }
  const limits: Record<string, number> = { ...(plan?.limits ?? {}) };
  for (const [key, value] of Object.entries(limitOverrides)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) limits[key] = value;
  }
  const order = Object.keys(MODULES) as ModuleKey[];
  return { modules: order.filter((k) => on.has(k)), limits };
}
