/** Shapes the money API returns (Phase 6). */

export interface Price {
  founding: boolean;
  baseCents: number;
  couponPercent: number;
  discountCents: number;
  extraUsersCents: number;
  monthlyCents: number;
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
  price: Price | null;
  balanceIfCancelledCents: number;
}

export interface BillingInvoice {
  id: string;
  number: string;
  kind: "subscription" | "setup" | "cancellation" | "overage" | "other";
  periodStart: string | null;
  periodEnd: string | null;
  months: number | null;
  issuedOn: string;
  dueOn: string;
  status: "open" | "paid" | "void";
  totalCents: number;
  paidOn: string | null;
  daysLate: number | null;
  voidReason: string | null;
  overdue: boolean;
  lines: { description: string; quantity: number; unitCents: number; amountCents: number }[];
}

export interface Billing {
  subscription: Subscription | null;
  invoices: BillingInvoice[];
  record: { paid: number; onTime: number; open: number; overdue: number; openCents: number };
}

export interface StudioBilling extends Billing {
  coupons: { code: string; name: string; percentOff: number; appliesTo: string }[];
  plans: {
    code: string;
    name: string;
    monthlyPriceCents: number;
    websitePages: number | null;
    priceIsMinimum: boolean;
  }[];
}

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
