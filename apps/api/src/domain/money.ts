import { createHmac, timingSafeEqual } from "node:crypto";
import type { EmailMessage } from "@pb/providers";
import { render } from "./scheduling.js";

/** $1,234.56 */
export function money(cents: number): string {
  const sign = cents < 0 ? "−" : "";
  return `${sign}$${(Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** "December 21, 2026" from a YYYY-MM-DD date. */
export function day(d: string | null | undefined): string {
  if (!d) return "";
  const [y, m, dd] = d.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, dd!)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * The customer's link to an invoice or estimate: the id and a signature, so it
 * can't be guessed. It opens the invoice page, which makes a fresh payment page
 * each time (the processor's pages expire within a day).
 */
export function invoiceToken(secret: string, invoiceId: string): string {
  const sig = createHmac("sha256", secret).update(`invoice:${invoiceId}`).digest("base64url");
  return `${invoiceId}.${sig.slice(0, 32)}`;
}

export function openInvoiceToken(secret: string, token: string): string | null {
  const [id, sig] = token.split(".");
  if (!id || !sig || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const want = invoiceToken(secret, id).split(".")[1]!;
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

export const invoiceUrl = (portalUrl: string, slug: string, token: string) =>
  `${portalUrl.replace(/\/$/, "")}/${slug}/invoice/${token}`;

export interface InvoiceMail {
  to: string;
  name: string;
  orgName: string;
  kind: "invoice" | "estimate" | "deposit";
  number: string;
  title: string;
  totalCents: number;
  dueOn: string | null;
  memo: string;
  link: string;
  canPayOnline: boolean;
}

export function invoiceEmail(m: InvoiceMail, from: string): EmailMessage {
  const what =
    m.kind === "estimate" ? "estimate" : m.kind === "deposit" ? "deposit invoice" : "invoice";
  const head = m.title ? `${m.number}: ${m.title}` : m.number;
  const paragraphs =
    m.kind === "estimate"
      ? [
          `${m.orgName} sent you an estimate for ${money(m.totalCents)}.`,
          ...(m.dueOn ? [`It's good until ${day(m.dueOn)}.`] : []),
          "Open it to see the details, then accept or decline.",
        ]
      : [
          `${m.orgName} sent you an ${what} for ${money(m.totalCents)}${m.dueOn ? `, due ${day(m.dueOn)}` : ""}.`,
          m.canPayOnline
            ? "You can pay it online by card. Your card details go straight to the payment processor."
            : `${m.orgName} will tell you how to pay.`,
        ];
  if (m.memo) paragraphs.push(m.memo);
  return {
    ...render({
      to: m.to,
      subject: `${m.kind === "estimate" ? "Estimate" : "Invoice"} ${head} from ${m.orgName}`,
      hello: m.name ? `Hi ${m.name.split(" ")[0]},` : "Hi,",
      paragraphs,
      links: [
        {
          label:
            m.kind === "estimate"
              ? "Review the estimate"
              : m.canPayOnline
                ? `Pay ${money(m.totalCents)}`
                : "See the invoice",
          href: m.link,
        },
      ],
      signoff: m.orgName,
      kind: `${m.kind}_sent`,
    }),
    from,
  };
}

export interface DonationReceipt {
  email: string;
  name: string;
  amountCents: number;
  receiptNumber: string;
  receivedOn: string;
  fund: string;
  monthly: boolean;
  orgName: string;
  receiptNote: string;
}

/**
 * A gift receipt. It states the gift and that no goods or services were given
 * in return; the organization adds its own wording (and EIN) in its receipt note.
 * This is not tax advice.
 */
export function donationReceipt(d: DonationReceipt, from: string): EmailMessage {
  return {
    ...render({
      to: d.email,
      subject: `Thank you for your gift to ${d.orgName}`,
      hello: d.name ? `Dear ${d.name},` : "Hello,",
      paragraphs: [
        `Thank you for your ${d.monthly ? "monthly " : ""}gift of ${money(d.amountCents)} to ${d.orgName}${d.fund ? ` for ${d.fund}` : ""}, received ${day(d.receivedOn)}.`,
        `Receipt number: ${d.receiptNumber}.`,
        "No goods or services were provided in exchange for this gift.",
        ...(d.receiptNote ? [d.receiptNote] : []),
        ...(d.monthly
          ? [
              "You'll get a receipt each month. To change or stop your monthly gift, reply to this email.",
            ]
          : []),
      ],
      links: [],
      signoff: d.orgName,
      kind: "donation_receipt",
    }),
    from,
  };
}

export function invoicePaidReceipt(
  r: {
    email: string;
    name: string;
    number: string;
    title: string;
    totalCents: number;
    orgName: string;
  },
  link: string,
  from: string,
): EmailMessage {
  return {
    ...render({
      to: r.email,
      subject: `Paid: ${r.number} from ${r.orgName}`,
      hello: r.name ? `Hi ${r.name.split(" ")[0]},` : "Hi,",
      paragraphs: [
        `Thank you. We received your payment of ${money(r.totalCents)} for ${r.number}${r.title ? ` (${r.title})` : ""}. It's paid in full.`,
      ],
      links: [{ label: "See the invoice", href: link }],
      signoff: r.orgName,
      kind: "invoice_paid",
    }),
    from,
  };
}

export function billingEmail(
  kind: "issued" | "paid",
  b: { to: string; number: string; totalCents: number; dueOn: string; orgName: string },
  link: string,
  from: string,
): EmailMessage {
  return {
    ...render({
      to: b.to,
      subject:
        kind === "issued"
          ? `Proof & Batter invoice ${b.number}: ${money(b.totalCents)} due ${day(b.dueOn)}`
          : `Paid: Proof & Batter invoice ${b.number}`,
      hello: "Hi,",
      paragraphs:
        kind === "issued"
          ? [
              `Your Proof & Batter invoice ${b.number} for ${b.orgName} is ready: ${money(b.totalCents)}, due ${day(b.dueOn)}.`,
              "You can see what it covers and pay it by card from your billing page.",
            ]
          : [`Thank you. We received ${money(b.totalCents)} for invoice ${b.number}.`],
      links: [
        { label: kind === "issued" ? "See and pay the invoice" : "See your billing", href: link },
      ],
      signoff: "Proof & Batter",
      kind: `billing_${kind}`,
    }),
    from,
  };
}

export interface OrderDetails {
  title: string;
  status: string;
  priceCents: number | null;
  priceNote: string;
  neededOn: string | null;
  orgName: string;
  orgSlug: string;
  owners: string[];
  studio: string[];
}

/** An order from Proof & Batter: asked for (to the studio), or priced (to the owners). */
export function orderEmail(
  kind: "requested" | "priced",
  o: OrderDetails,
  to: string,
  link: string,
  from: string,
): EmailMessage {
  const price = money(o.priceCents ?? 0);
  return {
    ...render({
      to,
      subject:
        kind === "requested" ? `New order from ${o.orgName}` : `Your price is ready: ${price}`,
      hello: "Hi,",
      paragraphs:
        kind === "requested"
          ? [
              `${o.orgName} asked for a price. ${o.title}.`,
              ...(o.neededOn ? [`They need it by ${day(o.neededOn)}.`] : []),
            ]
          : [
              `We priced your order for ${o.orgName} at ${price}. ${o.title}.`,
              ...(o.priceNote ? [o.priceNote] : []),
              "Nothing is charged until you approve it. Then we send the invoice, and start once it's paid.",
            ],
      links: [{ label: kind === "requested" ? "Send a price" : "See it and decide", href: link }],
      signoff: "Proof & Batter",
      kind: `order_${kind}`,
    }),
    from,
  };
}

export interface NewsletterDetails {
  issue: string;
  status: string;
  delivered: boolean;
  campaignId: string | null;
  campaignStatus: string | null;
  note: string | null;
  orgName: string;
  orgSlug: string;
  owners: string[];
  studio: string[];
}

/** A newsletter moved: sent in or sent back (to the studio), or ready (to the owners). */
export function newsletterEmail(
  stage: "sent_in" | "ready" | "changes",
  n: NewsletterDetails,
  to: string,
  link: string,
  from: string,
): EmailMessage {
  const words = {
    sent_in: {
      subject: `Newsletter information from ${n.orgName}`,
      paragraphs: [`${n.orgName} sent in their information for ${n.issue}. It's yours to design.`],
      label: "Open what they sent",
    },
    ready: {
      subject: `Your ${n.issue} newsletter is ready to read`,
      paragraphs: [
        `We designed the ${n.issue} newsletter for ${n.orgName}.`,
        "Read it, then approve it or ask for a change. Nobody on your list gets it until you approve.",
      ],
      label: "Read it",
    },
    changes: {
      subject: `${n.orgName} asked for a newsletter change`,
      paragraphs: [`About ${n.issue}: ${n.note ?? ""}`],
      label: "Open the newsletter",
    },
  }[stage];
  return {
    ...render({
      to,
      subject: words.subject,
      hello: "Hi,",
      paragraphs: words.paragraphs,
      links: [{ label: words.label, href: link }],
      signoff: "Proof & Batter",
      kind: `newsletter_${stage}`,
    }),
    from,
  };
}

export interface WebsiteChangeDetails {
  status: string;
  what: string;
  by: string;
  orgName: string;
  orgSlug: string;
  to: string[];
}

/** A staff member's website change is waiting for an owner or manager. */
export function websiteWaitingEmail(
  c: WebsiteChangeDetails,
  to: string,
  link: string,
  from: string,
): EmailMessage {
  return {
    ...render({
      to,
      subject: "A website change is waiting for your OK",
      hello: "Hi,",
      paragraphs: [
        `${c.by} changed something on the ${c.orgName} website: ${c.what}.`,
        "Nothing shows on the website until you publish it.",
      ],
      links: [{ label: "Look at the change", href: link }],
      signoff: "Proof & Batter",
      kind: "website_waiting",
    }),
    from,
  };
}

/** Hours of a prepaid block or a retainer's month: 75%, 90% and 100% used. */
export function hoursAlertEmail(
  a: {
    to: string;
    name: string;
    percent: number;
    usedMinutes: number;
    totalMinutes: number;
    orgName: string;
  },
  link: string,
  from: string,
): EmailMessage {
  const hours = (m: number) => `${Math.round((m / 60) * 10) / 10} hours`;
  const left = Math.max(a.totalMinutes - a.usedMinutes, 0);
  return {
    ...render({
      to: a.to,
      subject:
        a.percent >= 100
          ? `${a.name}: all hours used`
          : `${a.name}: ${a.percent}% of your hours used`,
      hello: "Hi,",
      paragraphs: [
        `${a.orgName} has used ${hours(a.usedMinutes)} of ${hours(a.totalMinutes)} of ${a.name}${
          left > 0 ? `, with ${hours(left)} left` : ""
        }.`,
        a.percent >= 100
          ? "Nothing more is done or charged until you approve more hours."
          : "Nothing more is charged unless you approve it.",
      ],
      links: [{ label: "See your hours", href: link }],
      signoff: "Proof & Batter",
      kind: "hours_alert",
    }),
    from,
  };
}

export interface DisputeDetails {
  purpose: "invoice" | "donation" | "billing";
  status: "open" | "won" | "lost";
  disputeCents: number;
  /** The whole payment went back. */
  full: boolean;
  respondBy: string | null;
  orgName: string;
  orgSlug: string;
  number: string | null;
  targetId: string;
  owners: string[];
  studio: string[];
}

/** A customer disputed a payment, or the bank decided. Never names the customer: the studio gets it too. */
export function disputeEmail(
  d: DisputeDetails,
  to: string,
  link: string,
  from: string,
): EmailMessage {
  const what =
    d.purpose === "donation"
      ? `a gift${d.number ? ` (receipt ${d.number})` : ""} to ${d.orgName}`
      : d.purpose === "billing"
        ? `${d.orgName}'s payment of Proof & Batter invoice ${d.number}`
        : `a payment on ${d.orgName}'s invoice ${d.number}`;
  const amount = money(d.disputeCents);
  const by = d.respondBy ? day(d.respondBy) : "";
  const text = {
    open: {
      subject: `Payment disputed: ${amount}`,
      paragraphs: [
        `${amount} of ${what} was disputed with the customer's bank.`,
        `Answer it in the Stripe account the payment was made to${by ? `, by ${by}` : ""}. The bank may decide for the customer if nobody answers in time.`,
        "The payment shows as disputed until the bank decides.",
      ],
    },
    won: {
      subject: `Dispute closed: you keep ${amount}`,
      paragraphs: [
        `The dispute over ${what} is closed. The ${amount} is kept. Nothing else to do.`,
      ],
    },
    lost: {
      subject: `Dispute lost: ${amount} returned`,
      paragraphs: [
        `The bank decided for the customer, so ${amount} of ${what} was returned to them.`,
        d.full && d.purpose !== "donation"
          ? "The invoice is open again. If it shouldn't be paid, void it."
          : "It now shows as refunded.",
      ],
    },
  }[d.status];
  return {
    ...render({
      to,
      subject: text.subject,
      hello: "Hi,",
      paragraphs: text.paragraphs,
      links: [{ label: "See the payment", href: link }],
      signoff: "Proof & Batter",
      kind: "payment_dispute",
    }),
    from,
  };
}
