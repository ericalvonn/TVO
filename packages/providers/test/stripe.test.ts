import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { PaymentsError, StripePaymentsProvider } from "../src/payments.js";
import { paymentsFrom } from "../src/registry.js";

/**
 * The Stripe adapter against a fake client: no network. Webhook signatures are
 * real, made with the SDK's own test helper, so verification is exercised.
 */
const SECRET = "whsec_test_platform";
const CONNECT = "whsec_test_connect";
const real = new Stripe("sk_test_fake");

function signed(event: Record<string, unknown>, secret = SECRET) {
  const payload = JSON.stringify({
    id: "evt_1",
    object: "event",
    created: 1_766_000_000,
    ...event,
  });
  const header = real.webhooks.generateTestHeaderString({ payload, secret });
  return { payload, headers: { "stripe-signature": header } };
}

function fake() {
  const calls: { method: string; args: unknown[] }[] = [];
  const rec =
    (method: string, result: unknown) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return result;
    };
  const client = {
    webhooks: real.webhooks,
    checkout: {
      sessions: {
        create: rec("sessions.create", { id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" }),
        retrieve: rec("sessions.retrieve", {
          id: "cs_1",
          payment_status: "paid",
          status: "complete",
        }),
        // pi_gift_*: one month of a recurring gift, which has no checkout page of its own.
        list: async (...args: unknown[]) => {
          calls.push({ method: "sessions.list", args });
          const pi = (args[0] as { payment_intent: string }).payment_intent;
          return { data: /^pi_(gift|other)/.test(pi) ? [] : [{ id: "cs_9", mode: "payment" }] };
        },
        expire: rec("sessions.expire", {}),
      },
    },
    invoicePayments: {
      list: async (...args: unknown[]) => {
        calls.push({ method: "invoicePayments.list", args });
        const q = args[0] as { payment: { payment_intent: string } };
        return { data: q.payment.payment_intent === "pi_gift" ? [{ invoice: "in_7" }] : [] };
      },
    },
    v2: {
      core: {
        accounts: { create: rec("v2.accounts.create", { id: "acct_123" }) },
        accountLinks: {
          create: rec("v2.accountLinks.create", { url: "https://connect.stripe.com/setup/x" }),
        },
      },
    },
    accounts: {
      retrieve: rec("accounts.retrieve", {
        id: "acct_123",
        charges_enabled: true,
        details_submitted: true,
      }),
    },
    subscriptions: { cancel: rec("subscriptions.cancel", {}) },
  };
  const p = new StripePaymentsProvider(
    { secretKey: "sk_test_fake", webhookSecrets: [SECRET, CONNECT] },
    client as unknown as Stripe,
  );
  return { p, calls };
}

describe("StripePaymentsProvider", () => {
  it("makes a Checkout page on the organization's own account", async () => {
    const { p, calls } = fake();
    const link = await p.createPaymentLink({
      amountCents: 21_000,
      currency: "usd",
      description: "INV-0002 Office breakfast tray",
      metadata: { invoiceId: "i1" },
      successUrl: "https://app.example/ok",
      cancelUrl: "https://app.example/no",
      account: "acct_org",
      customerEmail: "cam@example.com",
    });
    expect(link).toEqual({ id: "cs_1", url: "https://checkout.stripe.com/c/cs_1" });
    const [params, opts] = calls[0]!.args as [Record<string, unknown>, unknown];
    expect(opts).toEqual({ stripeAccount: "acct_org" });
    expect(params).toMatchObject({
      mode: "payment",
      customer_email: "cam@example.com",
      payment_intent_data: { metadata: { invoiceId: "i1" } },
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 21_000 } }],
    });
  });

  it("makes monthly gifts a subscription checkout, and plan invoices go to the platform", async () => {
    const { p, calls } = fake();
    await p.createPaymentLink({
      amountCents: 2_000,
      currency: "usd",
      description: "Monthly gift",
      metadata: { recurringId: "r1" },
      successUrl: "https://a.example",
      cancelUrl: "https://a.example",
      account: "acct_org",
      recurring: "month",
    });
    expect(calls[0]!.args[0]).toMatchObject({
      mode: "subscription",
      subscription_data: { metadata: { recurringId: "r1" } },
      line_items: [{ price_data: { recurring: { interval: "month" } } }],
    });
    await p.createPaymentLink({
      amountCents: 53_730,
      currency: "usd",
      description: "PB-2026-0003",
      metadata: {},
      successUrl: "https://a.example",
      cancelUrl: "https://a.example",
    });
    expect(calls[1]!.args[1]).toBeUndefined();
    await expect(
      p.createPaymentLink({
        amountCents: 0,
        currency: "usd",
        description: "x",
        metadata: {},
        successUrl: "https://a.example",
        cancelUrl: "https://a.example",
      }),
    ).rejects.toThrow(/positive/);
  });

  it("rejects unsigned and wrongly signed webhooks; accepts either endpoint's secret", async () => {
    const { p } = fake();
    await expect(p.parseWebhook("{}", {})).rejects.toThrow(/signature/);
    const bad = signed({ type: "account.updated", data: { object: {} } }, "whsec_wrong");
    await expect(p.parseWebhook(bad.payload, bad.headers)).rejects.toThrow();
    const good = signed(
      {
        type: "account.updated",
        account: "acct_123",
        data: { object: { id: "acct_123", charges_enabled: true, details_submitted: true } },
      },
      CONNECT,
    );
    expect(await p.parseWebhook(good.payload, good.headers)).toMatchObject({
      type: "account.updated",
      account: "acct_123",
      chargesEnabled: true,
      detailsSubmitted: true,
    });
  });

  it("turns Checkout, refund and subscription events into our events", async () => {
    const { p } = fake();
    const parse = (e: Record<string, unknown>) => {
      const s = signed(e);
      return p.parseWebhook(s.payload, s.headers);
    };
    expect(
      await parse({
        type: "checkout.session.completed",
        account: "acct_org",
        data: {
          object: {
            id: "cs_1",
            mode: "payment",
            payment_status: "paid",
            amount_total: 21_000,
            metadata: { invoiceId: "i1" },
          },
        },
      }),
    ).toMatchObject({
      type: "payment.succeeded",
      paymentId: "cs_1",
      amountCents: 21_000,
      account: "acct_org",
    });
    // Still waiting on a bank transfer: nothing yet.
    expect(
      await parse({
        type: "checkout.session.completed",
        data: {
          object: { id: "cs_2", mode: "payment", payment_status: "unpaid", amount_total: 5 },
        },
      }),
    ).toMatchObject({ type: "ignored" });
    expect(
      await parse({
        type: "checkout.session.expired",
        data: {
          object: { id: "cs_3", mode: "payment", payment_status: "unpaid", amount_total: 5 },
        },
      }),
    ).toMatchObject({ type: "payment.failed", paymentId: "cs_3" });
    expect(
      await parse({
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_4",
            mode: "subscription",
            subscription: "sub_1",
            metadata: { recurringId: "r1" },
          },
        },
      }),
    ).toMatchObject({ type: "recurring.started", paymentId: "cs_4", recurringRef: "sub_1" });
    expect(
      await parse({
        type: "invoice.paid",
        data: {
          object: {
            id: "in_1",
            amount_paid: 2_000,
            parent: { subscription_details: { subscription: "sub_1" } },
          },
        },
      }),
    ).toMatchObject({
      type: "recurring.charged",
      recurringRef: "sub_1",
      chargeRef: "in_1",
      amountCents: 2_000,
    });
    expect(
      await parse({ type: "customer.subscription.deleted", data: { object: { id: "sub_1" } } }),
    ).toMatchObject({ type: "recurring.ended", recurringRef: "sub_1" });
    expect(
      await parse({
        type: "charge.refunded",
        data: { object: { refunded: true, payment_intent: "pi_1", amount_refunded: 21_000 } },
      }),
    ).toMatchObject({ type: "payment.refunded", paymentId: "cs_9" });
    // A part refund says how much went back so far.
    expect(
      await parse({
        type: "charge.refunded",
        account: "acct_org",
        data: { object: { refunded: false, payment_intent: "pi_1", amount_refunded: 100 } },
      }),
    ).toMatchObject({
      type: "payment.refunded",
      paymentId: "cs_9",
      amountCents: 100,
      account: "acct_org",
    });
    // One month of a recurring gift is known by Stripe's invoice.
    expect(
      await parse({
        type: "charge.refunded",
        data: { object: { payment_intent: "pi_gift", amount_refunded: 1500 } },
      }),
    ).toMatchObject({ type: "payment.refunded", paymentId: "in_7" });
    // Something the organization sold elsewhere.
    expect(
      await parse({
        type: "charge.refunded",
        data: { object: { payment_intent: "pi_other", amount_refunded: 1500 } },
      }),
    ).toMatchObject({ type: "ignored" });
    expect(await parse({ type: "customer.created", data: { object: {} } })).toMatchObject({
      type: "ignored",
    });
  });

  it("turns disputes and a cut connection into our events", async () => {
    const { p } = fake();
    const parse = (e: Record<string, unknown>) => {
      const s = signed(e);
      return p.parseWebhook(s.payload, s.headers);
    };
    const about = (type: string, status: string) =>
      parse({
        type,
        account: "acct_org",
        data: {
          object: {
            id: "du_1",
            amount: 900,
            payment_intent: "pi_1",
            status,
            evidence_details: { due_by: 1_800_000_000 },
          },
        },
      });
    expect(await about("charge.dispute.created", "needs_response")).toMatchObject({
      type: "payment.disputed",
      paymentId: "cs_9",
      disputeRef: "du_1",
      status: "open",
      amountCents: 900,
      respondBy: new Date(1_800_000_000_000),
      account: "acct_org",
    });
    for (const [said, means] of [
      ["won", "won"],
      ["lost", "lost"],
      ["warning_closed", "won"],
    ] as const)
      expect(await about("charge.dispute.closed", said)).toMatchObject({
        status: means,
        respondBy: null,
      });
    expect(
      await parse({
        type: "account.application.deauthorized",
        account: "acct_org",
        data: { object: { id: "ca_1" } },
      }),
    ).toMatchObject({ type: "account.disconnected", account: "acct_org" });
  });

  it("closes an open payment page, leaves a paid one, and says when it has no access", async () => {
    const make = (retrieve: () => Promise<unknown>) => {
      const expired: unknown[][] = [];
      const client = {
        checkout: {
          sessions: {
            retrieve,
            expire: async (...args: unknown[]) => void expired.push(args),
          },
        },
      };
      const p = new StripePaymentsProvider(
        { secretKey: "sk_test_fake", webhookSecrets: [SECRET] },
        client as unknown as Stripe,
      );
      return { p, expired };
    };
    const open = make(async () => ({ status: "open" }));
    expect(await open.p.closePaymentLink("cs_1", "acct_org")).toBe("closed");
    expect(open.expired).toEqual([["cs_1", undefined, { stripeAccount: "acct_org" }]]);
    for (const [status, out] of [
      ["complete", "finished"],
      ["expired", "closed"],
    ]) {
      const x = make(async () => ({ status }));
      expect(await x.p.closePaymentLink("cs_1")).toBe(out);
      expect(x.expired).toEqual([]);
    }
    const started = make(async () => ({ status: "open" }));
    expect(await started.p.closePaymentLink("sub_1", "acct_org")).toBe("finished");
    expect(started.expired).toEqual([]);
    const refused = (statusCode: number) =>
      make(async () => {
        throw new Stripe.errors.StripePermissionError({
          type: "invalid_request_error",
          message: "no",
          statusCode,
        } as never);
      });
    expect(await refused(403).p.closePaymentLink("cs_1", "acct_gone")).toBe("no_access");
    await expect(refused(500).p.closePaymentLink("cs_1")).rejects.toThrow("no");
  });

  it("creates accounts the organization runs itself, and onboarding links", async () => {
    const { p, calls } = fake();
    expect(
      await p.createAccount({ orgName: "Northside", email: "o@example.org", orgId: "o1" }),
    ).toEqual({
      account: "acct_123",
    });
    expect(calls[0]).toMatchObject({
      method: "v2.accounts.create",
      args: [
        {
          contact_email: "o@example.org",
          display_name: "Northside",
          dashboard: "full",
          defaults: {
            responsibilities: { fees_collector: "stripe", losses_collector: "stripe" },
          },
          configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
          metadata: { orgId: "o1" },
        },
      ],
    });
    expect(
      await p.onboardingLink({
        account: "acct_123",
        returnUrl: "https://a/r",
        refreshUrl: "https://a/f",
      }),
    ).toEqual({ url: "https://connect.stripe.com/setup/x" });
    expect(calls[1]).toMatchObject({
      method: "v2.accountLinks.create",
      args: [
        {
          account: "acct_123",
          use_case: {
            type: "account_onboarding",
            account_onboarding: { return_url: "https://a/r", refresh_url: "https://a/f" },
          },
        },
      ],
    });
    expect(await p.getAccount("acct_123")).toEqual({
      account: "acct_123",
      chargesEnabled: true,
      detailsSubmitted: true,
    });
  });
});

describe("when Stripe refuses", () => {
  it("says why, without a status the API would pass on as its own", async () => {
    const refused = new Stripe.errors.StripeInvalidRequestError({
      message: "Stripe no longer recommends Accounts v1.",
      statusCode: 400,
      requestId: "req_1",
    } as never);
    const client = {
      v2: {
        core: {
          accounts: {
            create: async () => {
              throw refused;
            },
          },
        },
      },
    };
    const p = new StripePaymentsProvider(
      { secretKey: "sk_test_fake", webhookSecrets: [SECRET] },
      client as unknown as Stripe,
    );
    const err = await p
      .createAccount({ orgName: "N", email: "o@example.org", orgId: "o1" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentsError);
    expect(err).toMatchObject({ message: refused.message, processorStatus: 400 });
    expect(err).not.toHaveProperty("statusCode");
  });
});

describe("choosing the payment processor", () => {
  it("is the memory processor outside production and Stripe in it", () => {
    expect(paymentsFrom({ NODE_ENV: "test" }).name).toBe("memory");
    expect(() => paymentsFrom({ NODE_ENV: "production" })).toThrow(/STRIPE_SECRET_KEY/);
    expect(() => paymentsFrom({ NODE_ENV: "production", PAYMENTS_PROVIDER: "memory" })).toThrow(
      /cannot be used in production/,
    );
    expect(() =>
      paymentsFrom({ PAYMENTS_PROVIDER: "stripe", STRIPE_SECRET_KEY: "sk_test_x" }),
    ).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(
      paymentsFrom({
        PAYMENTS_PROVIDER: "stripe",
        STRIPE_SECRET_KEY: "sk_test_x",
        STRIPE_WEBHOOK_SECRET: "whsec_a, whsec_b",
      }).name,
    ).toBe("stripe");
  });
});
