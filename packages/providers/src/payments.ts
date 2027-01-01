import Stripe from "stripe";

/**
 * Payments. Card details never touch our systems: payment pages are hosted by
 * the processor. Client money goes to each organization's own connected
 * account (Stripe Connect Standard); only Proof & Batter's own plan invoices
 * are paid to the platform account.
 */
export interface PaymentLinkRequest {
  amountCents: number;
  currency: "usd";
  description: string;
  /** Our references (org id, invoice id); returned on webhooks. */
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
  /** The organization's connected account. Omit for Proof & Batter's own billing. */
  account?: string;
  /** A monthly gift: the processor charges it each month until it is cancelled. */
  recurring?: "month";
  customerEmail?: string;
}

export type PaymentStatus = "pending" | "succeeded" | "failed" | "refunded";

export type PaymentEvent =
  | {
      type: "payment.succeeded" | "payment.failed" | "payment.refunded";
      /** The id createPaymentLink returned, or the chargeRef of one month of a recurring gift. */
      paymentId: string;
      /** For a refund: everything refunded so far, which may be only part of the payment. */
      amountCents: number;
      metadata: Record<string, string>;
      account?: string;
      occurredAt: Date;
    }
  | {
      /** A monthly checkout finished: the processor's recurring reference is known. */
      type: "recurring.started";
      paymentId: string;
      recurringRef: string;
      metadata: Record<string, string>;
      account?: string;
      occurredAt: Date;
    }
  | {
      /** One month of a recurring gift was charged. */
      type: "recurring.charged";
      recurringRef: string;
      chargeRef: string;
      amountCents: number;
      account?: string;
      occurredAt: Date;
    }
  | { type: "recurring.ended"; recurringRef: string; account?: string; occurredAt: Date }
  | {
      /** A customer disputed a payment with their bank, or the bank decided. */
      type: "payment.disputed";
      paymentId: string;
      disputeRef: string;
      status: "open" | "won" | "lost";
      amountCents: number;
      /** When the organization must answer by, while it's open. */
      respondBy: Date | null;
      account?: string;
      occurredAt: Date;
    }
  /** The organization cut our connection to its account, at the processor. */
  | { type: "account.disconnected"; account: string; occurredAt: Date }
  | {
      type: "account.updated";
      account: string;
      chargesEnabled: boolean;
      detailsSubmitted: boolean;
      occurredAt: Date;
    }
  /** An event we don't act on; acknowledged so the processor stops resending it. */
  | { type: "ignored"; occurredAt: Date };

export interface ConnectedAccount {
  account: string;
  chargesEnabled: boolean;
  detailsSubmitted: boolean;
}

export interface PaymentsProvider {
  readonly name: string;
  createPaymentLink(req: PaymentLinkRequest): Promise<{ id: string; url: string }>;
  getPaymentStatus(id: string, account?: string): Promise<PaymentStatus>;
  /** Verifies the webhook signature and returns the event, or throws. */
  parseWebhook(rawBody: string, headers: Record<string, string>): Promise<PaymentEvent>;
  /** Creates the organization's own account on the processor. */
  createAccount(req: { orgName: string; email: string; orgId: string }): Promise<{
    account: string;
  }>;
  /** A one-time link to the processor's own onboarding, where the owner gives business and bank details. */
  onboardingLink(req: { account: string; returnUrl: string; refreshUrl: string }): Promise<{
    url: string;
  }>;
  getAccount(account: string): Promise<ConnectedAccount>;
  /** Stops a monthly gift on the processor. */
  cancelRecurring(recurringRef: string, account?: string): Promise<void>;
  /**
   * Closes a payment page so nobody can pay on it. "finished": it was already
   * paid or is being paid. "no_access": the account is no longer connected to us.
   */
  closePaymentLink(id: string, account?: string): Promise<"closed" | "finished" | "no_access">;
}

/** The payment processor refused a request or couldn't be reached. The message is for our logs. */
export class PaymentsError extends Error {
  constructor(
    message: string,
    public readonly type: string,
    /** The processor's own status. Not named statusCode, so it's never sent on as ours. */
    public readonly processorStatus?: number,
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = "PaymentsError";
  }
}

const positiveCents = (n: number) => {
  if (!Number.isInteger(n) || n <= 0)
    throw new Error("Amount must be a positive whole number of cents.");
};

/** For tests and development: no network. The `simulate*` helpers stand in for the processor. */
export class MemoryPaymentsProvider implements PaymentsProvider {
  readonly name = "memory";
  readonly links = new Map<string, PaymentLinkRequest & { status: PaymentStatus }>();
  readonly accounts = new Map<string, ConnectedAccount & { orgId: string }>();
  readonly cancelled = new Set<string>();
  private n = 0;
  /** Where payment pages live. In development the API serves a stand-in checkout page there. */
  constructor(private readonly opts: { pageBase?: string } = {}) {}

  async createPaymentLink(req: PaymentLinkRequest) {
    positiveCents(req.amountCents);
    if (req.account && !this.accounts.has(req.account) && !req.account.startsWith("acct_memory_"))
      throw new Error("Unknown connected account.");
    const id = `mem_${req.recurring ? "sub_checkout" : "pay"}_${++this.n}_${Date.now().toString(36)}`;
    this.links.set(id, { ...req, status: "pending" });
    const base = (this.opts.pageBase ?? "https://payments.invalid/pay").replace(/\/$/, "");
    return { id, url: `${base}/${id}` };
  }
  async getPaymentStatus(id: string) {
    const link = this.links.get(id);
    if (!link) throw new Error("Unknown payment.");
    return link.status;
  }
  async parseWebhook(rawBody: string, headers: Record<string, string>): Promise<PaymentEvent> {
    if (headers["x-memory-signature"] !== "valid") throw new Error("Invalid webhook signature.");
    const e = JSON.parse(rawBody) as PaymentEvent;
    if (e.type === "payment.disputed" && e.respondBy) e.respondBy = new Date(e.respondBy);
    return { ...e, occurredAt: new Date() } as PaymentEvent;
  }
  async createAccount(req: { orgName: string; email: string; orgId: string }) {
    const account = `acct_mem_${++this.n}`;
    this.accounts.set(account, {
      account,
      orgId: req.orgId,
      chargesEnabled: false,
      detailsSubmitted: false,
    });
    return { account };
  }
  async onboardingLink(req: { account: string; returnUrl: string; refreshUrl: string }) {
    return {
      url: `https://payments.invalid/onboard/${req.account}?return=${encodeURIComponent(req.returnUrl)}`,
    };
  }
  async getAccount(account: string) {
    const a = this.accounts.get(account);
    return {
      account,
      chargesEnabled: a?.chargesEnabled ?? account.startsWith("acct_memory_"),
      detailsSubmitted: a?.detailsSubmitted ?? account.startsWith("acct_memory_"),
    };
  }
  async cancelRecurring(recurringRef: string) {
    this.cancelled.add(recurringRef);
  }
  async closePaymentLink(id: string) {
    const link = this.links.get(id);
    if (link?.status === "succeeded") return "finished" as const;
    if (link) link.status = "failed";
    return "closed" as const;
  }

  /** Test helper: the processor finished a payment. Returns the webhook body to post. */
  complete(id: string): string {
    const link = this.links.get(id);
    if (!link) throw new Error("Unknown payment.");
    if (link.status === "failed") throw new Error("This payment page is closed.");
    link.status = "succeeded";
    if (link.recurring)
      return JSON.stringify({
        type: "recurring.started",
        paymentId: id,
        recurringRef: `mem_sub_${id}`,
        metadata: link.metadata,
        account: link.account,
      });
    return JSON.stringify({
      type: "payment.succeeded",
      paymentId: id,
      amountCents: link.amountCents,
      metadata: link.metadata,
      account: link.account,
    });
  }
  /** Test helper: the owner finished onboarding. Returns the webhook body. */
  finishOnboarding(account: string): string {
    const a = this.accounts.get(account);
    if (a) {
      a.chargesEnabled = true;
      a.detailsSubmitted = true;
    }
    return JSON.stringify({
      type: "account.updated",
      account,
      chargesEnabled: true,
      detailsSubmitted: true,
    });
  }
}

export interface StripeConfig {
  secretKey: string;
  /** One or more endpoint signing secrets (the platform endpoint and the Connect endpoint). */
  webhookSecrets: string[];
}

/**
 * Stripe through the official SDK. Payments are Checkout Sessions created
 * directly on the organization's connected account, so the money and the
 * customer relationship are the organization's. Webhooks come from two
 * endpoints: the platform's (plan invoices) and Connect (events on connected
 * accounts, which carry `account`).
 */
export class StripePaymentsProvider implements PaymentsProvider {
  readonly name = "stripe";
  private readonly stripe: Stripe;

  constructor(
    private readonly config: StripeConfig,
    client?: Stripe,
  ) {
    if (!config.webhookSecrets.length) throw new Error("Stripe needs a webhook signing secret.");
    this.stripe = client ?? new Stripe(config.secretKey, { maxNetworkRetries: 2, timeout: 20_000 });
  }

  /** Runs a Stripe call, turning a refusal into a PaymentsError that says why. */
  private async ask<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (err instanceof Stripe.errors.StripeError)
        throw new PaymentsError(err.message, err.type, err.statusCode, err.requestId);
      throw err;
    }
  }

  private opts(account?: string) {
    return account ? { stripeAccount: account } : undefined;
  }

  async createPaymentLink(req: PaymentLinkRequest) {
    positiveCents(req.amountCents);
    const session = await this.ask(() =>
      this.stripe.checkout.sessions.create(
        {
          mode: req.recurring ? "subscription" : "payment",
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: req.currency,
                unit_amount: req.amountCents,
                product_data: { name: req.description.slice(0, 250) },
                ...(req.recurring ? { recurring: { interval: req.recurring } } : {}),
              },
            },
          ],
          metadata: req.metadata,
          ...(req.recurring
            ? { subscription_data: { metadata: req.metadata } }
            : { payment_intent_data: { metadata: req.metadata } }),
          ...(req.customerEmail ? { customer_email: req.customerEmail } : {}),
          success_url: req.successUrl,
          cancel_url: req.cancelUrl,
        },
        this.opts(req.account),
      ),
    );
    if (!session.url) throw new Error("Stripe returned no payment page.");
    return { id: session.id, url: session.url };
  }

  async getPaymentStatus(id: string, account?: string): Promise<PaymentStatus> {
    const s = await this.stripe.checkout.sessions.retrieve(id, undefined, this.opts(account));
    if (s.payment_status === "paid" || s.payment_status === "no_payment_required")
      return "succeeded";
    return s.status === "expired" ? "failed" : "pending";
  }

  private async verify(rawBody: string, signature: string): Promise<Stripe.Event> {
    let last: unknown;
    for (const secret of this.config.webhookSecrets) {
      try {
        return await this.stripe.webhooks.constructEventAsync(rawBody, signature, secret);
      } catch (err) {
        last = err;
      }
    }
    throw last instanceof Error ? last : new Error("Invalid webhook signature.");
  }

  /**
   * What we recorded a charge under: its checkout page, or for one month of a
   * recurring gift, Stripe's own invoice. Null: not a payment made here.
   */
  private async paymentRef(
    intent: string | { id: string } | null | undefined,
    account?: string,
  ): Promise<{ id: string; metadata: Record<string, string> } | null> {
    if (!intent) return null;
    const pi = typeof intent === "string" ? intent : intent.id;
    const sessions = await this.ask(() =>
      this.stripe.checkout.sessions.list({ payment_intent: pi, limit: 1 }, this.opts(account)),
    );
    const s = sessions.data[0];
    if (s && s.mode !== "subscription")
      return { id: s.id, metadata: (s.metadata ?? {}) as Record<string, string> };
    const paid = await this.ask(() =>
      this.stripe.invoicePayments.list(
        { payment: { type: "payment_intent", payment_intent: pi }, limit: 1 },
        this.opts(account),
      ),
    );
    const invoice = paid.data[0]?.invoice;
    if (!invoice) return null;
    return { id: typeof invoice === "string" ? invoice : invoice.id, metadata: {} };
  }

  async parseWebhook(rawBody: string, headers: Record<string, string>): Promise<PaymentEvent> {
    const signature = headers["stripe-signature"];
    if (!signature) throw new Error("Missing webhook signature.");
    const event = await this.verify(rawBody, signature);
    const occurredAt = new Date(event.created * 1000);
    const account = event.account ?? undefined;
    const obj = event.data.object as unknown as Record<string, unknown>;
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
      case "checkout.session.async_payment_failed":
      case "checkout.session.expired": {
        const s = obj as unknown as Stripe.Checkout.Session;
        const metadata = (s.metadata ?? {}) as Record<string, string>;
        if (s.mode === "subscription") {
          if (event.type !== "checkout.session.completed" || !s.subscription)
            return { type: "ignored", occurredAt };
          const recurringRef =
            typeof s.subscription === "string" ? s.subscription : s.subscription.id;
          return {
            type: "recurring.started",
            paymentId: s.id,
            recurringRef,
            metadata,
            account,
            occurredAt,
          };
        }
        const failed =
          event.type === "checkout.session.async_payment_failed" ||
          event.type === "checkout.session.expired";
        // A completed session may still be waiting on a bank payment.
        if (!failed && s.payment_status !== "paid") return { type: "ignored", occurredAt };
        return {
          type: failed ? "payment.failed" : "payment.succeeded",
          paymentId: s.id,
          amountCents: s.amount_total ?? 0,
          metadata,
          account,
          occurredAt,
        };
      }
      case "charge.refunded": {
        const c = obj as unknown as Stripe.Charge;
        const ref = await this.paymentRef(c.payment_intent, account);
        if (!ref) return { type: "ignored", occurredAt };
        return {
          type: "payment.refunded",
          paymentId: ref.id,
          amountCents: c.amount_refunded,
          metadata: ref.metadata,
          account,
          occurredAt,
        };
      }
      case "charge.dispute.created":
      case "charge.dispute.closed": {
        const d = obj as unknown as Stripe.Dispute;
        const ref = await this.paymentRef(d.payment_intent, account);
        if (!ref) return { type: "ignored", occurredAt };
        // A bank's question that never became a dispute closes without taking money: won.
        const status =
          event.type === "charge.dispute.created" ? "open" : d.status === "lost" ? "lost" : "won";
        const due = d.evidence_details?.due_by;
        return {
          type: "payment.disputed",
          paymentId: ref.id,
          disputeRef: d.id,
          status,
          amountCents: d.amount,
          respondBy: status === "open" && due ? new Date(due * 1000) : null,
          account,
          occurredAt,
        };
      }
      case "account.application.deauthorized":
        return account
          ? { type: "account.disconnected", account, occurredAt }
          : { type: "ignored", occurredAt };
      case "invoice.paid": {
        const inv = obj as unknown as Stripe.Invoice;
        const sub = inv.parent?.subscription_details?.subscription;
        if (!sub || !inv.id) return { type: "ignored", occurredAt };
        return {
          type: "recurring.charged",
          recurringRef: typeof sub === "string" ? sub : sub.id,
          chargeRef: inv.id,
          amountCents: inv.amount_paid,
          account,
          occurredAt,
        };
      }
      case "customer.subscription.deleted": {
        const sub = obj as unknown as Stripe.Subscription;
        return { type: "recurring.ended", recurringRef: sub.id, account, occurredAt };
      }
      case "account.updated": {
        const a = obj as unknown as Stripe.Account;
        return {
          type: "account.updated",
          account: a.id,
          chargesEnabled: Boolean(a.charges_enabled),
          detailsSubmitted: Boolean(a.details_submitted),
          occurredAt,
        };
      }
      default:
        return { type: "ignored", occurredAt };
    }
  }

  /**
   * The organization's own Stripe account, made with Accounts v2 (Stripe turns
   * v1 account creation off for new platforms). The same terms as v1 "Standard":
   * their own full dashboard, and Stripe, not us, collects its fees from them
   * and covers a negative balance. Other v1 calls, and account.updated, work with it.
   */
  async createAccount(req: { orgName: string; email: string; orgId: string }) {
    const a = await this.ask(() =>
      this.stripe.v2.core.accounts.create({
        contact_email: req.email,
        display_name: req.orgName.slice(0, 100),
        dashboard: "full",
        // Every client is a United States organization.
        identity: { country: "us" },
        defaults: {
          currency: "usd",
          responsibilities: { fees_collector: "stripe", losses_collector: "stripe" },
        },
        configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
        metadata: { orgId: req.orgId },
      }),
    );
    return { account: a.id };
  }

  async onboardingLink(req: { account: string; returnUrl: string; refreshUrl: string }) {
    const link = await this.ask(() =>
      this.stripe.v2.core.accountLinks.create({
        account: req.account,
        use_case: {
          type: "account_onboarding",
          account_onboarding: { return_url: req.returnUrl, refresh_url: req.refreshUrl },
        },
      }),
    );
    return { url: link.url };
  }

  async getAccount(account: string) {
    const a = await this.ask(() => this.stripe.accounts.retrieve(account));
    return {
      account: a.id,
      chargesEnabled: Boolean(a.charges_enabled),
      detailsSubmitted: Boolean(a.details_submitted),
    };
  }

  async cancelRecurring(recurringRef: string, account?: string) {
    await this.ask(() =>
      this.stripe.subscriptions.cancel(recurringRef, undefined, this.opts(account)),
    );
  }

  async closePaymentLink(id: string, account?: string) {
    // A monthly gift that started is known by its subscription: its page is done.
    if (!id.startsWith("cs_")) return "finished" as const;
    try {
      const s = await this.ask(() =>
        this.stripe.checkout.sessions.retrieve(id, undefined, this.opts(account)),
      );
      if (s.status === "complete") return "finished" as const;
      if (s.status === "open")
        await this.ask(() =>
          this.stripe.checkout.sessions.expire(id, undefined, this.opts(account)),
        );
      return "closed" as const;
    } catch (err) {
      if (err instanceof PaymentsError && err.processorStatus === 403) return "no_access" as const;
      throw err;
    }
  }
}
