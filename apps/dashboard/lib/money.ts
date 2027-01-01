/** Shapes the money API returns (Phase 6). */

export interface Price {
  founding: boolean;
  baseCents: number;
  couponPercent: number;
  discountCents: number;
  extraUsersCents: number;
  monthlyCents: number;
  /** ten_for_twelve: annual subscriptions from before 2026-12-27. percent: a discount off 12 months. */
  annualRule: "ten_for_twelve" | "percent" | null;
  annualDiscountPercent: number | null;
  annualDiscountCents: number;
  periodCents: number;
  periodMonths: number;
}

export interface Subscription {
  id: string;
  planCode: string;
  planName: string;
  status: "active" | "cancelled" | "ended";
  term: "12_month" | "6_month" | "month_to_month" | "3_month_min";
  billing: "monthly" | "annual";
  startsOn: string;
  termEndsOn: string | null;
  listPriceCents: number;
  foundingPriceCents: number | null;
  foundingUntil: string | null;
  couponCode: string | null;
  setupFeeCents: number;
  websiteValueCents: number;
  websitePaidUpfront: boolean;
  extraUsers: number;
  extraUserPriceCents: number;
  cancelEffectiveOn: string | null;
  cancelReason: string | null;
  cancellationBalanceCents: number | null;
  annualDiscountPercent: number | null;
  price: Price | null;
  balanceIfCancelledCents: number;
}

export interface BillingInvoice {
  id: string;
  number: string;
  kind: "subscription" | "setup" | "cancellation" | "overage" | "usage" | "addon" | "other";
  periodStart: string | null;
  periodEnd: string | null;
  months: number | null;
  issuedOn: string;
  dueOn: string;
  status: "open" | "paid" | "void";
  totalCents: number;
  /** Of a paid invoice, how much was refunded. */
  refundedCents: number;
  disputed: boolean;
  /** Paid once, refunded in full, and open again. */
  refunded: boolean;
  paidOn: string | null;
  daysLate: number | null;
  voidReason: string | null;
  overdue: boolean;
  lines: { description: string; quantity: number; unitCents: number; amountCents: number }[];
}

export type ProductKind =
  | "digital_assistant"
  | "hour_block"
  | "retainer"
  | "creative_extra"
  | "tool_addon"
  | "usage_package";

/** Something an organization bought, or was offered, besides its plan. */
export interface OrgProduct {
  id: string;
  productCode: string;
  name: string;
  kind: ProductKind;
  billing: "monthly" | "one_time" | "prepaid";
  source: "purchase" | "upgrade" | "included_custom";
  status: "proposed" | "approved" | "active" | "ended" | "declined";
  priceCents: number;
  setupCents: number;
  quantity: number;
  hours: number | null;
  hourlyRateCents: number | null;
  allowances: Record<string, number>;
  note: string;
  approvalKind: "in_app" | "written" | null;
  approvedAt: string | null;
  invoiceId: string | null;
  startsOn: string | null;
  endsOn: string | null;
  proposedAt: string;
}

export type ProductHours =
  | {
      kind: "block";
      productCode: string;
      name: string;
      purchasedMinutes: number;
      usedMinutes: number;
      pendingMinutes: number;
    }
  | {
      kind: "retainer";
      productCode: string;
      name: string;
      id: string;
      periodStart: string;
      includedMinutes: number | null;
      usedMinutes: number;
      overageMinutes: number;
    };

export interface Billing {
  subscription: Subscription | null;
  invoices: BillingInvoice[];
  products: OrgProduct[];
  hours: ProductHours[];
  record: { paid: number; onTime: number; open: number; overdue: number; openCents: number };
}

export interface CatalogProduct {
  code: string;
  name: string;
  kind: ProductKind;
  billing: "monthly" | "one_time" | "prepaid";
  description: string;
  priceCents: number | null;
  priceMinCents: number | null;
  priceMaxCents: number | null;
  priceIsQuote: boolean;
  setupMinCents: number | null;
  hourlyRateCents: number | null;
  blockHours: number[];
  includedMinutes: number | null;
  allowances: Record<string, number>;
  usageQuantity: number | null;
}

export interface Plan {
  code: string;
  name: string;
  monthlyPriceCents: number;
  websitePages: number | null;
  priceIsMinimum: boolean;
  /** No public price: the studio quotes it. */
  priceIsQuote: boolean;
  /** Studio-only. */
  quoteFloorCents: number | null;
  studioMinutes: number;
  allowedTerms: Subscription["term"][];
  websiteValueCents: number;
  setupFeeCents: number;
  overageCentsPerHour: number;
  annualDiscountPercent: number;
  includes: { productCode: string; rule: "included" | "upgrade"; priceCents: number }[];
}

export interface StudioBilling extends Billing {
  coupons: { code: string; name: string; percentOff: number; appliesTo: string }[];
  plans: Plan[];
  catalog: CatalogProduct[];
}

/** How a plan's price reads in a list. */
export const planPrice = (
  p: Pick<Plan, "priceIsQuote" | "priceIsMinimum" | "monthlyPriceCents">,
) =>
  p.priceIsQuote
    ? "custom quote"
    : `${p.priceIsMinimum ? "from " : ""}$${(p.monthlyPriceCents / 100).toLocaleString("en-US")}/mo`;

/** How an annual subscription is priced. */
export const annualText = (s: Pick<Subscription, "billing" | "annualDiscountPercent">) =>
  s.billing !== "annual"
    ? "Monthly"
    : s.annualDiscountPercent === null
      ? "Annual (12 months for the price of 10)"
      : `Annual (${s.annualDiscountPercent}% off 12 months, paid upfront)`;

export const PRODUCT_KINDS: Record<ProductKind, string> = {
  digital_assistant: "Digital assistants",
  hour_block: "Assistant hours",
  retainer: "Creative retainers",
  creative_extra: "Creative and marketing extras",
  tool_addon: "Tool add-ons",
  usage_package: "Extra digital usage",
};

export const PRODUCT_STATUS: Record<OrgProduct["status"], string> = {
  proposed: "Waiting for approval",
  approved: "Approved, waiting for payment",
  active: "Active",
  ended: "Ended",
  declined: "Declined",
};

export const ALLOWANCES: Record<string, string> = {
  ai_requests: "AI requests",
  document_generations: "Document generations",
  document_analyses: "Document analyses",
  meeting_summaries: "Meeting summaries",
  workflow_executions: "Workflow executions",
  transcription_minutes: "Transcription minutes",
  max_meeting_minutes: "Longest meeting (minutes)",
  max_generated_pages: "Longest generated document (pages)",
  max_analyzed_pages: "Longest document analyzed (pages)",
};

export const TERMS: Record<Subscription["term"], string> = {
  "12_month": "12 months, no setup fee",
  "6_month": "6 months, $500 setup fee",
  month_to_month: "Month to month, website paid upfront",
  "3_month_min": "3-month minimum (their own site)",
};

export const BILLING_KINDS: Record<BillingInvoice["kind"], string> = {
  subscription: "Plan",
  setup: "Setup fee",
  cancellation: "Early cancellation balance",
  overage: "Extra studio time",
  usage: "Texting",
  addon: "Add-ons and extras",
  other: "Other",
};

export interface MoneyStatus {
  invoices: boolean;
  donations: boolean;
  account: {
    provider: string;
    status: "pending" | "active" | "disconnected";
    chargesEnabled: boolean;
    detailsSubmitted: boolean;
    disconnectedAt: string | null;
    disconnectReason: "owner" | "processor" | "offboarded" | null;
    /** Monthly gifts still being charged in the organization's own account. */
    monthlyGifts: number;
  } | null;
  canConnect: boolean;
  processor: string;
}

export interface InvoiceSummary {
  id: string;
  kind: "invoice" | "estimate" | "deposit";
  number: string | null;
  status: "draft" | "sent" | "paid" | "void" | "accepted" | "declined";
  title: string;
  memo: string;
  contact: { id: string; name: string; email: string | null };
  discountPercent: number;
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  amountPaidCents: number;
  /** Of what's paid, how much was refunded. */
  refundedCents: number;
  disputed: boolean;
  /** Paid once, refunded in full, and due again. */
  refunded: boolean;
  issuedOn: string | null;
  dueOn: string | null;
  fromEstimateId: string | null;
  sentAt: string | null;
  paidAt: string | null;
  createdAt: string;
  overdue: boolean;
}

export interface InvoiceLine {
  id?: string;
  description: string;
  quantity: number;
  unitCents: number;
  amountCents?: number;
}

export interface InvoiceDetail extends InvoiceSummary {
  lines: InvoiceLine[];
  payments: {
    id: string;
    amountCents: number;
    status: string;
    createdAt: string;
    succeededAt: string | null;
    refundedCents: number;
    dispute: {
      status: "open" | "won" | "lost";
      amountCents: number;
      openedAt: string;
      respondBy: string | null;
    } | null;
  }[];
  related: {
    id: string;
    kind: string;
    number: string | null;
    status: string;
    totalCents: number;
  }[];
  customerLink: string | null;
}

export interface InvoiceList {
  invoices: InvoiceSummary[];
  totals: { openCents: number; overdue: number; paidThisMonthCents: number };
  canTakePayments: boolean;
}

export const INVOICE_STATUS: Record<InvoiceSummary["status"], string> = {
  draft: "Draft",
  sent: "Sent",
  paid: "Paid",
  void: "Void",
  accepted: "Accepted",
  declined: "Declined",
};

export const KIND_LABEL: Record<InvoiceSummary["kind"], string> = {
  invoice: "Invoice",
  estimate: "Estimate",
  deposit: "Deposit",
};

export interface Gift {
  id: string;
  contactId: string | null;
  donorName: string;
  donorEmail: string | null;
  amountCents: number;
  refundedCents: number;
  disputed: boolean;
  fund: string;
  note: string;
  method: string;
  source: string;
  status: "succeeded" | "refunded";
  anonymous: boolean;
  receivedOn: string | null;
  receiptNumber: string | null;
  receiptSent: boolean;
  monthly: boolean;
}

export interface Donations {
  gifts: Gift[];
  monthly: {
    id: string;
    donorName: string;
    donorEmail: string | null;
    amountCents: number;
    fund: string;
    status: "active" | "cancelled" | "ended";
    startedAt: string | null;
    cancelledAt: string | null;
  }[];
  totals: {
    thisYearCents: number;
    thisMonthCents: number;
    donorsThisYear: number;
    monthlyCents: number;
  };
  canTakeGiftsOnline: boolean;
  widgetUrl: string;
}

/** "12.50" or "$1,200" → cents; null when it isn't a number. */
export function toCents(s: string): number | null {
  const v = Number(s.replace(/[$,\s]/g, ""));
  return s.trim() !== "" && Number.isFinite(v) ? Math.round(v * 100) : null;
}

export const dollars = (cents: number) => (cents / 100).toFixed(2);

export function today() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
}
