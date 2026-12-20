/** Card details never touch our systems: payment pages are hosted by the processor. */
export interface PaymentLinkRequest {
  amountCents: number;
  currency: "usd";
  description: string;
  /** Our references (org id, invoice id); returned on webhooks. */
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
}

export type PaymentStatus = "pending" | "succeeded" | "failed" | "refunded";

export interface PaymentEvent {
  type: "payment.succeeded" | "payment.failed" | "payment.refunded";
  paymentId: string;
  amountCents: number;
  metadata: Record<string, string>;
  occurredAt: Date;
}

export interface PaymentsProvider {
  readonly name: string;
  createPaymentLink(req: PaymentLinkRequest): Promise<{ id: string; url: string }>;
  getPaymentStatus(id: string): Promise<PaymentStatus>;
  /** Verifies the webhook signature and returns the event, or throws. */
  parseWebhook(rawBody: string, headers: Record<string, string>): Promise<PaymentEvent>;
}

export class MemoryPaymentsProvider implements PaymentsProvider {
  readonly name = "memory";
  readonly links = new Map<string, PaymentLinkRequest & { status: PaymentStatus }>();
  private n = 0;
  async createPaymentLink(req: PaymentLinkRequest) {
    if (!Number.isInteger(req.amountCents) || req.amountCents <= 0)
      throw new Error("Amount must be a positive whole number of cents.");
    const id = `mem_pay_${++this.n}`;
    this.links.set(id, { ...req, status: "pending" });
    return { id, url: `https://payments.invalid/pay/${id}` };
  }
  async getPaymentStatus(id: string) {
    const link = this.links.get(id);
    if (!link) throw new Error("Unknown payment.");
    return link.status;
  }
  async parseWebhook(rawBody: string, headers: Record<string, string>) {
    if (headers["x-memory-signature"] !== "valid") throw new Error("Invalid webhook signature.");
    const e = JSON.parse(rawBody) as Omit<PaymentEvent, "occurredAt">;
    return { ...e, occurredAt: new Date() };
  }
  /** Test helper: simulate the processor completing a payment. */
  complete(id: string) {
    const link = this.links.get(id);
    if (link) link.status = "succeeded";
  }
}
