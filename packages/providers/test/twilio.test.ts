/**
 * Twilio texting adapter contract, against responses shaped like Twilio's
 * documented replies, through an injected fetch. Also the webhook signature
 * (Twilio's own worked example), webhook parsing, prices and part counts.
 */
import { describe, expect, it } from "vitest";
import {
  MemorySmsProvider,
  SmsError,
  SmsWebhookError,
  TwilioSmsProvider,
  smsFrom,
  smsSegments,
  twilioSignature,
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

const config = { accountSid: "ACtest00000000000000000000000000", authToken: "test-auth-token" };

describe("Twilio: sending", () => {
  it("posts through the organization's messaging service, with a status callback", async () => {
    const r = recorder(201, { sid: "SM1234", num_segments: "2", status: "accepted" });
    const p = new TwilioSmsProvider(config, r.fetcher);
    const out = await p.send({
      to: "+17135550123",
      from: "+17135550100",
      body: "Reminder: your appointment is tomorrow at 10:00 AM.",
      messagingServiceRef: "MGtest",
      statusCallback: "https://api.example.test/api/webhooks/sms",
    });
    expect(out).toEqual({ id: "SM1234", segments: 2 });
    const call = r.calls[0]!;
    expect(call.url).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages.json`,
    );
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe(
      `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
    );
    const form = new URLSearchParams(call.body);
    expect(form.get("To")).toBe("+17135550123");
    expect(form.get("MessagingServiceSid")).toBe("MGtest");
    expect(form.has("From")).toBe(false);
    expect(form.get("StatusCallback")).toBe("https://api.example.test/api/webhooks/sms");
  });

  it("sends from the number when there is no messaging service", async () => {
    const r = recorder(201, { sid: "SM1", num_segments: null });
    const out = await new TwilioSmsProvider(config, r.fetcher).send({
      to: "+17135550123",
      from: "+17135550100",
      body: "Hi",
    });
    expect(new URLSearchParams(r.calls[0]!.body).get("From")).toBe("+17135550100");
    expect(out.segments).toBe(1);
  });

  it("reports Twilio's error with its code", async () => {
    const r = recorder(400, { code: 21610, message: "Attempt to send to unsubscribed recipient" });
    const err = await new TwilioSmsProvider(config, r.fetcher)
      .send({ to: "+17135550123", from: "+17135550100", body: "x" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SmsError);
    expect((err as SmsError).status).toBe(400);
    expect((err as Error).message).toContain("21610");
  });

  it("refuses numbers that aren't E.164 before calling", async () => {
    const r = recorder(201, {});
    await expect(
      new TwilioSmsProvider(config, r.fetcher).send({
        to: "713-555-0123",
        from: "+17135550100",
        body: "x",
      }),
    ).rejects.toBeInstanceOf(SmsError);
    expect(r.calls.length).toBe(0);
  });
});

describe("Twilio: prices", () => {
  it("reads the price once Twilio has it, in cents", async () => {
    const r = recorder(200, { sid: "SM1", price: "-0.00830", price_unit: "USD" });
    expect(await new TwilioSmsProvider(config, r.fetcher).price("SM1")).toBe(0.83);
    expect(r.calls[0]!.url).toMatch(/\/Messages\/SM1\.json$/);
    const none = recorder(200, { sid: "SM1", price: null, price_unit: "USD" });
    expect(await new TwilioSmsProvider(config, none.fetcher).price("SM1")).toBeNull();
  });
});

describe("Twilio: webhooks", () => {
  it("signs the way Twilio's documentation shows", () => {
    const params = new URLSearchParams({
      CallSid: "CA1234567890ABCDE",
      Caller: "+12349013030",
      Digits: "1234",
      From: "+12349013030",
      To: "+18005551212",
    });
    expect(twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", params)).toBe(
      "0/KCTR6DLpKmkAf8muzZqo1nDgQ=",
    );
  });

  const url = "https://api.example.test/api/webhooks/sms";
  const signed = (params: Record<string, string>) => {
    const body = new URLSearchParams(params);
    return {
      raw: body.toString(),
      headers: { "x-twilio-signature": twilioSignature(config.authToken, url, body) },
    };
  };

  it("parses an inbound text", async () => {
    const p = new TwilioSmsProvider(config, recorder(200, {}).fetcher);
    const w = signed({
      MessageSid: "SMin1",
      From: "+17135550123",
      To: "+17135550100",
      Body: "STOP",
      SmsStatus: "received",
    });
    expect(await p.parseWebhook(w.raw, w.headers, url)).toEqual({
      kind: "inbound",
      id: "SMin1",
      from: "+17135550123",
      to: "+17135550100",
      body: "STOP",
    });
  });

  it("parses a delivery report", async () => {
    const p = new TwilioSmsProvider(config, recorder(200, {}).fetcher);
    const w = signed({ MessageSid: "SM1", MessageStatus: "undelivered", ErrorCode: "30007" });
    expect(await p.parseWebhook(w.raw, w.headers, url)).toEqual({
      kind: "status",
      id: "SM1",
      status: "undelivered",
      error: "Twilio error 30007",
    });
  });

  it("rejects a bad signature, a changed body or another URL", async () => {
    const p = new TwilioSmsProvider(config, recorder(200, {}).fetcher);
    const w = signed({ MessageSid: "SM1", MessageStatus: "delivered" });
    await expect(
      p.parseWebhook(w.raw, { "x-twilio-signature": "nope" }, url),
    ).rejects.toBeInstanceOf(SmsWebhookError);
    await expect(p.parseWebhook(w.raw + "&x=1", w.headers, url)).rejects.toBeInstanceOf(
      SmsWebhookError,
    );
    await expect(p.parseWebhook(w.raw, w.headers, `${url}?x=1`)).rejects.toBeInstanceOf(
      SmsWebhookError,
    );
    await expect(p.parseWebhook(w.raw, {}, url)).rejects.toBeInstanceOf(SmsWebhookError);
  });
});

describe("parts", () => {
  it("count GSM-7 and Unicode texts the way carriers bill them", () => {
    expect(smsSegments("x".repeat(160))).toBe(1);
    expect(smsSegments("x".repeat(161))).toBe(2);
    expect(smsSegments("x".repeat(306))).toBe(2);
    expect(smsSegments("x".repeat(307))).toBe(3);
    expect(smsSegments("[".repeat(80))).toBe(1);
    expect(smsSegments("[".repeat(81))).toBe(2);
    expect(smsSegments("Café ☕")).toBe(1);
    expect(smsSegments("☕".repeat(71))).toBe(2);
  });
});

describe("choosing a texting provider", () => {
  it("uses memory in tests and development, nothing silently in production", async () => {
    expect(smsFrom({ NODE_ENV: "test" })).toBeInstanceOf(MemorySmsProvider);
    const prod = smsFrom({ NODE_ENV: "production" });
    expect(prod.name).toBe("none");
    await expect(
      prod.send({ to: "+17135550123", from: "+17135550100", body: "x" }),
    ).rejects.toThrow(/not configured/);
    expect(() => smsFrom({ NODE_ENV: "production", SMS_PROVIDER: "memory" })).toThrow();
    expect(() => smsFrom({ SMS_PROVIDER: "twilio" })).toThrow(/TWILIO_ACCOUNT_SID/);
    expect(
      smsFrom({ SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t" }).name,
    ).toBe("twilio");
  });
});
