import { createHmac, timingSafeEqual } from "node:crypto";
import type { FetchLike } from "./calendar.js";

export interface SmsMessage {
  /** E.164, e.g. +17135550123. */
  to: string;
  body: string;
  /** The organization's registered sending number. */
  from: string;
  /** The provider's messaging service for the organization, when it has one. */
  messagingServiceRef?: string | null;
  /** Where the provider reports delivery. */
  statusCallback?: string;
}

export interface SentSms {
  id: string;
  segments: number;
}

export interface InboundSms {
  kind: "inbound";
  id: string;
  from: string;
  to: string;
  body: string;
}

export interface SmsStatusReport {
  kind: "status";
  id: string;
  /** Normalized: sent, delivered, failed or undelivered. Others are reported as "other". */
  status: "sent" | "delivered" | "failed" | "undelivered" | "other";
  error: string | null;
}

export type SmsWebhook = InboundSms | SmsStatusReport;

export class SmsError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** A webhook whose signature doesn't check out. */
export class SmsWebhookError extends Error {}

export interface SmsProvider {
  readonly name: string;
  /**
   * True when the provider answers STOP, START and HELP itself, as Twilio does
   * on long codes. Then the app records the consent change and sends no reply.
   */
  readonly answersKeywords: boolean;
  send(message: SmsMessage): Promise<SentSms>;
  /** Verifies and parses a webhook: an inbound text or a delivery report. */
  parseWebhook(rawBody: string, headers: Record<string, string>, url: string): Promise<SmsWebhook>;
  /** What the provider charged, in cents, once it says; null until then. */
  price(id: string): Promise<number | null>;
}

const GSM =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€";

/** How many parts a text is billed as: 160/153 GSM-7 characters, or 70/67 otherwise. */
export function smsSegments(body: string): number {
  let units = 0;
  let gsm = true;
  for (const ch of body) {
    if (GSM.includes(ch)) units += 1;
    else if (GSM_EXT.includes(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return units <= 160 ? 1 : Math.ceil(units / 153);
  const len = [...body].reduce((n, ch) => n + (ch.codePointAt(0)! > 0xffff ? 2 : 1), 0);
  return len <= 70 ? 1 : Math.ceil(len / 67);
}

const E164 = /^\+[1-9]\d{6,14}$/;

/** Tests and development: keeps texts in an outbox. Webhooks are JSON with a fixed header. */
export class MemorySmsProvider implements SmsProvider {
  readonly name = "memory";
  readonly answersKeywords = false;
  readonly outbox: (SmsMessage & SentSms)[] = [];
  /** Cents per part, as a carrier might charge. */
  centsPerSegment = 0.83;
  private n = 0;
  async send(message: SmsMessage) {
    if (!E164.test(message.to)) throw new SmsError(400, "SMS recipient must be in E.164 format.");
    const sent = { id: `SMmem${++this.n}`, segments: smsSegments(message.body) };
    this.outbox.push({ ...message, ...sent });
    return sent;
  }
  async parseWebhook(rawBody: string, headers: Record<string, string>): Promise<SmsWebhook> {
    if (headers["x-memory-signature"] !== "valid") throw new SmsWebhookError("Bad signature.");
    return JSON.parse(rawBody) as SmsWebhook;
  }
  async price(id: string) {
    const m = this.outbox.find((x) => x.id === id);
    return m ? m.segments * this.centsPerSegment : this.centsPerSegment;
  }
}

/** Production without a texting provider: every send fails, so nothing is lost silently. */
export class DisabledSmsProvider implements SmsProvider {
  readonly name = "none";
  readonly answersKeywords = false;
  async send(): Promise<SentSms> {
    throw new SmsError(503, "Texting is not configured. Set SMS_PROVIDER=twilio.");
  }
  async parseWebhook(): Promise<SmsWebhook> {
    throw new SmsWebhookError("Texting is not configured.");
  }
  async price() {
    return null;
  }
}

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  baseUrl?: string;
}

/**
 * Twilio's signature: base64 HMAC-SHA1, keyed with the auth token, of the full
 * URL Twilio called followed by each POST parameter's name and value, sorted by name.
 */
export function twilioSignature(authToken: string, url: string, params: URLSearchParams): string {
  const keys = [...new Set(params.keys())].sort();
  let data = url;
  for (const k of keys) for (const v of params.getAll(k)) data += k + v;
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

/**
 * Twilio Programmable Messaging, called with fetch (no SDK). Each organization
 * texts from its own registered number, through its own Messaging Service
 * when one is set. Twilio answers STOP, START and HELP on long codes itself
 * (the studio sets the HELP wording in Advanced Opt-Out); its inbound webhook
 * still reaches us, so consent is recorded.
 */
export class TwilioSmsProvider implements SmsProvider {
  readonly name = "twilio";
  readonly answersKeywords = true;
  private readonly base: string;

  constructor(
    private readonly config: TwilioConfig,
    private readonly fetcher: FetchLike = fetch,
  ) {
    this.base = `${(config.baseUrl ?? "https://api.twilio.com").replace(/\/$/, "")}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}`;
  }

  private auth() {
    return `Basic ${Buffer.from(`${this.config.accountSid}:${this.config.authToken}`).toString("base64")}`;
  }

  private async call(path: string, init: RequestInit = {}) {
    const res = await this.fetcher(`${this.base}${path}`, {
      ...init,
      headers: { authorization: this.auth(), accept: "application/json", ...(init.headers ?? {}) },
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      const msg =
        typeof data.message === "string" ? data.message : `Twilio answered ${res.status}.`;
      throw new SmsError(res.status, data.code ? `${msg} (Twilio ${String(data.code)})` : msg);
    }
    return data;
  }

  async send(message: SmsMessage): Promise<SentSms> {
    if (!E164.test(message.to)) throw new SmsError(400, "SMS recipient must be in E.164 format.");
    const form = new URLSearchParams({ To: message.to, Body: message.body });
    if (message.messagingServiceRef) form.set("MessagingServiceSid", message.messagingServiceRef);
    else form.set("From", message.from);
    if (message.statusCallback) form.set("StatusCallback", message.statusCallback);
    const data = await this.call("/Messages.json", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const segments = Number(data.num_segments);
    return {
      id: String(data.sid),
      segments: Number.isFinite(segments) && segments > 0 ? segments : smsSegments(message.body),
    };
  }

  async parseWebhook(
    rawBody: string,
    headers: Record<string, string>,
    url: string,
  ): Promise<SmsWebhook> {
    const params = new URLSearchParams(rawBody);
    const given = headers["x-twilio-signature"] ?? "";
    const want = twilioSignature(this.config.authToken, url, params);
    const a = Buffer.from(given);
    const b = Buffer.from(want);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      throw new SmsWebhookError("Bad signature.");
    const id = params.get("MessageSid") ?? params.get("SmsSid") ?? "";
    if (!id) throw new SmsWebhookError("No message id.");
    const status = params.get("MessageStatus") ?? params.get("SmsStatus");
    if (params.has("Body") && (!status || status === "received")) {
      return {
        kind: "inbound",
        id,
        from: params.get("From") ?? "",
        to: params.get("To") ?? "",
        body: params.get("Body") ?? "",
      };
    }
    const known = ["sent", "delivered", "failed", "undelivered"] as const;
    const code = params.get("ErrorCode");
    return {
      kind: "status",
      id,
      status: (known as readonly string[]).includes(status ?? "")
        ? (status as (typeof known)[number])
        : "other",
      error: code ? `Twilio error ${code}` : null,
    };
  }

  async price(id: string) {
    const data = await this.call(`/Messages/${encodeURIComponent(id)}.json`);
    if (data.price === null || data.price === undefined || data.price === "") return null;
    const usd = Math.abs(Number(data.price));
    if (!Number.isFinite(usd)) return null;
    if (data.price_unit && data.price_unit !== "USD") return null;
    return Math.round(usd * 100 * 10_000) / 10_000;
  }
}
