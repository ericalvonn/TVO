/**
 * Resend adapter contract, against recorded responses shaped from Resend's
 * documented replies, through an injected fetch. Also the Svix-style webhook
 * signature check and event parsing.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EmailError,
  ResendEmailProvider,
  createProviders,
  htmlToText,
  parseResendEvent,
  signResendWebhook,
  verifyResendWebhook,
  type FetchLike,
} from "../src/index.js";

function recorder(status: number, body: unknown) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: string }[] =
    [];
  const fetcher: FetchLike = async (url, init = {}) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      headers: (init.headers as Record<string, string>) ?? {},
      body: String(init.body ?? ""),
    });
    return new Response(JSON.stringify(body), { status });
  };
  return { fetcher, calls };
}

const config = { apiKey: "re_test_key", from: "Proof & Batter <notify@mail.example.test>" };

describe("Resend: sending", () => {
  it("posts the message with reply-to, headers, tags, attachments and an idempotency key", async () => {
    const r = recorder(200, { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
    const p = new ResendEmailProvider(config, r.fetcher);
    const out = await p.send({
      to: "dana@example.com",
      from: '"Crumb & Copper" <notify@mail.example.test>',
      subject: "Citrus season",
      text: "Hello",
      html: "<p>Hello</p>",
      replyTo: "hello@crumb.example.com",
      headers: { "List-Unsubscribe": "<https://x.test/u?t=1>" },
      tags: { kind: "campaign", campaign: "abc-123.x" },
      attachments: [
        { filename: "invite.ics", contentType: "text/calendar", content: "BEGIN:VCALENDAR" },
      ],
      idempotencyKey: "send-1",
    });
    expect(out.id).toBe("49a3999c-0ce1-4ea6-ab68-afcd6dc2e794");
    const call = r.calls[0]!;
    expect(call.url).toBe("https://api.resend.com/emails");
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe("Bearer re_test_key");
    expect(call.headers["idempotency-key"]).toBe("send-1");
    expect(JSON.parse(call.body)).toEqual({
      from: '"Crumb & Copper" <notify@mail.example.test>',
      to: ["dana@example.com"],
      subject: "Citrus season",
      text: "Hello",
      html: "<p>Hello</p>",
      reply_to: "hello@crumb.example.com",
      headers: { "List-Unsubscribe": "<https://x.test/u?t=1>" },
      tags: [
        { name: "kind", value: "campaign" },
        { name: "campaign", value: "abc-123_x" },
      ],
      attachments: [
        { filename: "invite.ics", content: Buffer.from("BEGIN:VCALENDAR").toString("base64") },
      ],
    });
  });

  it("uses the default From and reports refusals with Resend's message", async () => {
    const ok = recorder(200, { id: "x" });
    await new ResendEmailProvider(config, ok.fetcher).send({
      to: "a@b.co",
      subject: "s",
      text: "t",
    });
    expect(JSON.parse(ok.calls[0]!.body).from).toBe(config.from);

    const bad = recorder(422, {
      statusCode: 422,
      name: "validation_error",
      message: "The `from` domain is not verified.",
    });
    const err = await new ResendEmailProvider(config, bad.fetcher)
      .send({ to: "a@b.co", subject: "s", text: "t" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailError);
    expect((err as EmailError).status).toBe(422);
    expect((err as EmailError).message).toContain(
      "validation_error: The `from` domain is not verified.",
    );
  });

  it("network failures are status 0", async () => {
    const p = new ResendEmailProvider(config, async () => {
      throw new Error("ECONNRESET");
    });
    const err = (await p
      .send({ to: "a@b.co", subject: "s", text: "t" })
      .catch((e: unknown) => e)) as EmailError;
    expect(err.status).toBe(0);
  });
});

describe("Resend: inbound replies", () => {
  it("fetches the body of a received email", async () => {
    const r = recorder(200, {
      object: "email",
      id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
      to: ["reply+abc@in.example.test"],
      from: "Cam <cam@example.com>",
      subject: "Re: your order",
      html: "<p>Sounds great</p>",
      text: "Sounds great",
      headers: {},
    });
    const got = await new ResendEmailProvider(config, r.fetcher).fetchReceived(
      "4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
    );
    expect(r.calls[0]!.url).toBe(
      "https://api.resend.com/emails/receiving/4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
    );
    expect(got).toEqual({
      id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
      from: "Cam <cam@example.com>",
      to: ["reply+abc@in.example.test"],
      subject: "Re: your order",
      text: "Sounds great",
    });
  });

  it("falls back to text from HTML, and returns null when the email is gone", async () => {
    const r = recorder(200, {
      id: "x",
      from: "a@b.co",
      to: "c@d.co",
      subject: "",
      html: "<p>One &amp; two</p><p>Three</p>",
      text: null,
    });
    expect((await new ResendEmailProvider(config, r.fetcher).fetchReceived("x"))?.text).toBe(
      "One & two\nThree",
    );
    const gone = recorder(404, { name: "not_found", message: "Email not found" });
    expect(await new ResendEmailProvider(config, gone.fetcher).fetchReceived("x")).toBeNull();
    expect(htmlToText("<style>p{}</style>Hi<br>there")).toBe("Hi\nthere");
  });
});

describe("Resend: webhook signatures", () => {
  const secret = `whsec_${randomBytes(24).toString("base64")}`;
  const body = JSON.stringify({ type: "email.delivered", data: { email_id: "m1" } });
  const now = new Date("2027-01-12T16:00:00Z");
  const ts = Math.floor(now.getTime() / 1000);

  it("accepts a valid signature, also among several", () => {
    const sig = signResendWebhook(secret, "msg_1", ts, body);
    const h = { "svix-id": "msg_1", "svix-timestamp": String(ts), "svix-signature": sig };
    expect(verifyResendWebhook(secret, h, body, now)).toBe(true);
    expect(
      verifyResendWebhook(secret, { ...h, "svix-signature": `v1,bm9wZQ== ${sig}` }, body, now),
    ).toBe(true);
  });

  it("rejects a changed body, id, timestamp, secret, or an old message", () => {
    const sig = signResendWebhook(secret, "msg_1", ts, body);
    const h = { "svix-id": "msg_1", "svix-timestamp": String(ts), "svix-signature": sig };
    expect(verifyResendWebhook(secret, h, body + " ", now)).toBe(false);
    expect(verifyResendWebhook(secret, { ...h, "svix-id": "msg_2" }, body, now)).toBe(false);
    expect(verifyResendWebhook(secret, { ...h, "svix-timestamp": String(ts + 1) }, body, now)).toBe(
      false,
    );
    expect(verifyResendWebhook(`whsec_${randomBytes(24).toString("base64")}`, h, body, now)).toBe(
      false,
    );
    expect(verifyResendWebhook(secret, h, body, new Date(now.getTime() + 6 * 60_000))).toBe(false);
    expect(verifyResendWebhook(secret, { "svix-id": "msg_1" }, body, now)).toBe(false);
    expect(
      verifyResendWebhook(secret, { ...h, "svix-signature": sig.replace("v1,", "v2,") }, body, now),
    ).toBe(false);
  });
});

describe("Resend: events", () => {
  it("reads the documented event types", () => {
    expect(
      parseResendEvent({
        type: "email.delivered",
        created_at: "2027-01-12T16:00:00.000Z",
        data: { email_id: "m1", to: ["a@b.co"], from: "x@y.co", subject: "Hi" },
      }),
    ).toMatchObject({ type: "delivered", messageId: "m1", to: ["a@b.co"], permanent: null });
    expect(parseResendEvent({ type: "email.complained", data: { email_id: "m2" } })?.type).toBe(
      "complained",
    );
    expect(
      parseResendEvent({
        type: "email.received",
        data: { email_id: "r1", to: ["reply+k@in.test"] },
      }),
    ).toMatchObject({
      type: "received",
      messageId: "r1",
    });
    expect(parseResendEvent({ type: "contact.created", data: {} })?.type).toBe("other");
    expect(parseResendEvent("nope")).toBeNull();
  });

  it("tells hard bounces from soft ones, and treats an unknown kind as hard", () => {
    const b = (bounce: object) =>
      parseResendEvent({ type: "email.bounced", data: { email_id: "m", bounce } });
    expect(b({ type: "Permanent", subType: "General", message: "No such user" })).toMatchObject({
      permanent: true,
      detail: "Permanent: General: No such user",
    });
    expect(b({ type: "Transient", subType: "MailboxFull" })?.permanent).toBe(false);
    expect(b({})?.permanent).toBeNull();
  });
});

describe("registry", () => {
  it("builds Resend from its settings and refuses half a configuration", () => {
    const env = {
      NODE_ENV: "development",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_x",
      EMAIL_FROM: "a@b.co",
    };
    expect(createProviders(env).email.name).toBe("resend");
    expect(() => createProviders({ ...env, EMAIL_FROM: undefined })).toThrow(/EMAIL_FROM/);
    expect(() => createProviders({ ...env, RESEND_API_KEY: undefined })).toThrow(/RESEND_API_KEY/);
  });
});
