import type { MemberRole, OrgType } from "./types.js";

/**
 * The plan catalog, as approved on 2026-12-27. Migration
 * 0016_pricing_2026_12.sql writes the same rows (production is never seeded),
 * and a test checks the two agree. Prices live in the plans table so they can
 * change without a deploy.
 */
const FOUNDATION = [
  "crm",
  "pipeline",
  "forms",
  "files",
  "portal",
  "booking",
  "calendar_sync",
  "events",
  "reminders",
  "messaging",
  "email_campaigns",
  "monthly_report",
  "invoices",
  "donations",
  "sms",
];
const GROWTH = [...FOUNDATION, "seo_check", "proof_room_vault", "credit_tracker", "roadmap_review"];
const MANAGED = [
  ...GROWTH,
  "strategy_call",
  "managed_automations",
  "proof_room_portfolios",
  "grant_responses",
];
const PARTNER = [...MANAGED, "weekly_checkins"];

const ALL_TERMS = ["12_month", "6_month", "month_to_month", "3_month_min"];

export interface SeedPlan {
  code: string;
  name: string;
  monthly_price_cents: number;
  price_is_minimum: boolean;
  /** No public price: the studio quotes it (Partner). */
  price_is_quote: boolean;
  studio_minutes: number;
  website_pages: number;
  includes_platform: boolean;
  modules: string[];
  limits: Record<string, number>;
  sort_order: number;
  allowed_terms: string[];
  /** Owed in part on early cancellation, unless paid upfront. */
  website_value_cents: number;
}

export const SEED_PLANS: SeedPlan[] = [
  {
    code: "site_care",
    name: "Site Care + Hosting",
    monthly_price_cents: 20_000,
    price_is_minimum: false,
    price_is_quote: false,
    studio_minutes: 30,
    website_pages: 0,
    includes_platform: false,
    modules: ["site_care"],
    limits: {},
    sort_order: 0,
    allowed_terms: ALL_TERMS,
    website_value_cents: 0,
  },
  {
    code: "launch",
    name: "Launch",
    monthly_price_cents: 39_700,
    price_is_minimum: false,
    price_is_quote: false,
    studio_minutes: 0,
    website_pages: 3,
    includes_platform: true,
    modules: ["site_care", "crm", "forms"],
    limits: { staff_users_included: 5, social_graphics_per_month: 4 },
    sort_order: 1,
    allowed_terms: ["12_month"],
    website_value_cents: 150_000,
  },
  {
    code: "foundation",
    name: "Foundation",
    monthly_price_cents: 69_700,
    price_is_minimum: false,
    price_is_quote: false,
    studio_minutes: 120,
    website_pages: 5,
    includes_platform: true,
    modules: ["site_care", ...FOUNDATION],
    limits: { email_campaigns_per_month: 1, staff_users_included: 5 },
    sort_order: 2,
    allowed_terms: ALL_TERMS,
    website_value_cents: 300_000,
  },
  {
    code: "growth",
    name: "Growth",
    monthly_price_cents: 99_700,
    price_is_minimum: false,
    price_is_quote: false,
    studio_minutes: 240,
    website_pages: 5,
    includes_platform: true,
    modules: ["site_care", ...GROWTH],
    limits: { email_campaigns_per_month: 4, staff_users_included: 5 },
    sort_order: 3,
    allowed_terms: ALL_TERMS,
    website_value_cents: 300_000,
  },
  {
    code: "managed",
    name: "Managed",
    monthly_price_cents: 179_700,
    price_is_minimum: false,
    price_is_quote: false,
    studio_minutes: 480,
    website_pages: 10,
    includes_platform: true,
    modules: ["site_care", ...MANAGED],
    limits: {
      email_campaigns_per_month: 8,
      staff_users_included: 5,
      grant_responses_per_quarter: 1,
    },
    sort_order: 4,
    allowed_terms: ALL_TERMS,
    website_value_cents: 600_000,
  },
  {
    code: "partner",
    name: "Partner",
    monthly_price_cents: 0,
    price_is_minimum: false,
    price_is_quote: true,
    studio_minutes: 720,
    website_pages: 10,
    includes_platform: true,
    modules: ["site_care", ...PARTNER],
    limits: {
      email_campaigns_per_month: 12,
      staff_users_included: 5,
      grant_responses_per_quarter: 1,
    },
    sort_order: 5,
    allowed_terms: ALL_TERMS,
    website_value_cents: 600_000,
  },
];

/**
 * Coupons, also data. NONPROFIT10 (10% off monthly plans) was retired for new
 * subscriptions on 2026-12-27; subscriptions that already have it keep it.
 */
export const SEED_COUPONS = [
  {
    code: "NONPROFIT10",
    name: "Nonprofit discount",
    percent_off: 10,
    applies_to: "plans",
    available_for_new: false,
  },
] as const;

export const NONPROFIT_LABELS = {
  contact: "Member",
  contacts: "Members",
  item: "Case",
  items: "Cases & requests",
};
export const BUSINESS_LABELS = {
  contact: "Customer",
  contacts: "Customers",
  item: "Deal",
  items: "Pipeline",
};

export interface SeedOrg {
  slug: string;
  name: string;
  type: OrgType;
  plan_code: string | null;
  module_overrides?: Record<string, boolean>;
  labels: Record<string, string>;
  branding: Record<string, string>;
  status: "onboarding" | "active";
  people: { email: string; name: string; role: MemberRole }[];
}

/** All fictional. Emails use reserved example domains. */
export const SEED_STUDIO_ADMINS = [
  { email: "avery.admin@proofandbatter.example", name: "Avery Admin" },
  { email: "jordan.studio@proofandbatter.example", name: "Jordan Studio" },
];

export const SEED_ORGS: SeedOrg[] = [
  {
    slug: "proof-and-batter",
    name: "Proof & Batter",
    type: "studio",
    plan_code: null,
    module_overrides: {
      crm: true,
      pipeline: true,
      forms: true,
      booking: true,
      calendar_sync: true,
      reminders: true,
      messaging: true,
      email_campaigns: true,
      portal: true,
    },
    labels: { contact: "Client", contacts: "Clients", item: "Project", items: "Projects" },
    branding: {
      ink: "#16130F",
      paper: "#FBFAF7",
      surface: "#F2EDE5",
      accent: "#E0611A",
      link: "#B4470C",
      fontDisplay: "Fraunces",
      fontBody: "Manrope",
    },
    status: "active",
    people: [
      { email: "avery.admin@proofandbatter.example", name: "Avery Admin", role: "owner" },
      { email: "jordan.studio@proofandbatter.example", name: "Jordan Studio", role: "manager" },
    ],
  },
  {
    slug: "northside-neighbors",
    name: "Northside Neighbors Alliance",
    type: "nonprofit",
    plan_code: "growth",
    labels: NONPROFIT_LABELS,
    branding: {
      ink: "#1B1F24",
      paper: "#FFFFFF",
      surface: "#EEF4F1",
      accent: "#1F7A5A",
      link: "#17604A",
      fontDisplay: "Oswald",
      fontBody: "Libre Franklin",
    },
    status: "active",
    people: [
      { email: "olivia.owner@northside.example.org", name: "Olivia Owner", role: "owner" },
      { email: "marcus.manager@northside.example.org", name: "Marcus Manager", role: "manager" },
      { email: "sam.staff@northside.example.org", name: "Sam Staff", role: "staff" },
      { email: "val.volunteer@northside.example.org", name: "Val Volunteer", role: "volunteer" },
      { email: "maria.member@northside.example.org", name: "Maria Member", role: "member" },
    ],
  },
  {
    slug: "bayou-youth",
    name: "Bayou Youth Collective",
    type: "nonprofit",
    plan_code: "foundation",
    labels: { ...NONPROFIT_LABELS, contact: "Family", contacts: "Families" },
    branding: {
      ink: "#14213D",
      paper: "#FFFDF7",
      surface: "#FFF1D6",
      accent: "#B45309",
      link: "#1D4E89",
      fontDisplay: "Fraunces",
      fontBody: "Manrope",
    },
    status: "active",
    people: [
      { email: "olu.owner@bayouyouth.example.org", name: "Olu Owner", role: "owner" },
      { email: "mina.manager@bayouyouth.example.org", name: "Mina Manager", role: "manager" },
      { email: "sid.staff@bayouyouth.example.org", name: "Sid Staff", role: "staff" },
      { email: "vic.volunteer@bayouyouth.example.org", name: "Vic Volunteer", role: "volunteer" },
      { email: "pat.parent@bayouyouth.example.org", name: "Pat Parent", role: "member" },
    ],
  },
  {
    slug: "magnolia-notary",
    name: "Magnolia Mobile Notary",
    type: "business",
    plan_code: "foundation",
    labels: { ...BUSINESS_LABELS, item: "Job", items: "Jobs" },
    branding: {
      ink: "#22223B",
      paper: "#FFFFFF",
      surface: "#F2E9E4",
      accent: "#4A4E69",
      link: "#4A4E69",
      fontDisplay: "Fraunces",
      fontBody: "Manrope",
    },
    status: "onboarding",
    people: [
      { email: "nia.owner@magnolianotary.example.com", name: "Nia Owner", role: "owner" },
      {
        email: "chris.customer@magnolianotary.example.com",
        name: "Chris Customer",
        role: "member",
      },
    ],
  },
  {
    slug: "crumb-and-copper",
    name: "Crumb & Copper Bakery",
    type: "business",
    plan_code: "growth",
    labels: BUSINESS_LABELS,
    branding: {
      ink: "#2B1D14",
      paper: "#FFFBF5",
      surface: "#F6E7D7",
      accent: "#9C5418",
      link: "#8A4B12",
      fontDisplay: "Fraunces",
      fontBody: "Manrope",
    },
    status: "active",
    people: [
      { email: "bea.owner@crumbandcopper.example.com", name: "Bea Owner", role: "owner" },
      { email: "milo.manager@crumbandcopper.example.com", name: "Milo Manager", role: "manager" },
      { email: "sky.staff@crumbandcopper.example.com", name: "Sky Staff", role: "staff" },
      { email: "cam.customer@crumbandcopper.example.com", name: "Cam Customer", role: "member" },
    ],
  },
];
