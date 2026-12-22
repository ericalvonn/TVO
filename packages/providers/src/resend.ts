import { createHmac, timingSafeEqual } from "node:crypto";
import type { FetchLike } from "./calendar.js";
import type { EmailMessage, EmailProvider, ReceivedEmail } from "./email.js";

/**
 * Resend, called with fetch (no SDK). Sending: POST /emails. Inbound replies:
 * the email.received webhook carries only metadata, so the body is fetched from
 * GET /emails/receiving/{id} (the API key needs receiving access).
 * Webhooks are signed the Svix way; see verifyResendWebhook.
 */

export class EmailError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ResendConfig {
  apiKey: string;
  /** Default From, e.g. "Proof & Batter <notify@mail.example.com>". */
  from: string;
  baseUrl?: string;
}

/** Resend tag names and values allow ASCII letters, numbers, underscores and dashes. */
const tagSafe = (v: string) => v.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256);

export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";
  private readonly base: string;

  constructor(
    private readonly config: ResendConfig,
    private readonly fetcher: FetchLike = fetch,
  ) {
    this.base = (config.baseUrl ?? "https://api.resend.com").replace(/\/$/, "");
  }

  private async call<T>(path: string, init: RequestInit, what: string): Promise<T> {
    let res: Response;
    try {
      res = await this.fetcher(`${this.base}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          "content-type": "application/json",
          ...((init.headers as Record<string, string>) ?? {}),
        },
      });
    } catch (e) {
      throw new EmailError(0, `${what}: ${(e as Error).message}`);
    }
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const body = JSON.parse(text) as { message?: string; name?: string };
        detail = [body.name, body.message].filter(Boolean).join(": ") || detail;
      } catch {
        // keep the raw text
      }
      throw new EmailError(res.status, `${what} failed (${res.status}): ${detail}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  async send(m: EmailMessage) {
    const body = {
      from: m.from ?? this.config.from,
      to: [m.to],
      subject: m.subject,
      text: m.text,
      ...(m.html ? { html: m.html } : {}),
      ...(m.replyTo ? { reply_to: m.replyTo } : {}),
      ...(m.headers && Object.keys(m.headers).length ? { headers: m.headers } : {}),
      ...(m.tags
        ? {
            tags: Object.entries(m.tags).map(([name, value]) => ({
              name: tagSafe(name),
              value: tagSafe(value),
            })),
          }
        : {}),
      ...(m.attachments?.length
        ? {
            attachments: m.attachments.map((a) => ({
              filename: a.filename,
              content: Buffer.from(a.content, "utf8").toString("base64"),
            })),
          }
        : {}),
    };
    const r = await this.call<{ id?: string }>(
      "/emails",
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: m.idempotencyKey ? { "idempotency-key": m.idempotencyKey.slice(0, 256) } : {},
      },
      "Sending email",
    );
    if (!r.id) throw new EmailError(502, "Sending email: no id in the reply");
    return { id: r.id };
  }

  async fetchReceived(id: string): Promise<ReceivedEmail | null> {
    try {
      const r = await this.call<{
        id?: string;
        from?: string;
        to?: string[] | string;
        subject?: string;
        text?: string | null;
        html?: string | null;
      }>(
        `/emails/receiving/${encodeURIComponent(id)}`,
        { method: "GET" },
        "Reading a received email",
      );
      return {
        id: r.id ?? id,
        from: r.from ?? "",
        to: Array.isArray(r.to) ? r.to : r.to ? [r.to] : [],
        subject: r.subject ?? "",
        text: r.text ?? (r.html ? htmlToText(r.html) : ""),
      };
    } catch (e) {
      if (e instanceof EmailError && e.status === 404) return null;
      throw e;
    }
  }
}

/** A plain-text fallback for HTML-only replies. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Checks a Svix-style signature: base64 HMAC-SHA256, keyed with the base64
 * part of the "whsec_" secret, over "{svix-id}.{svix-timestamp}.{raw body}".
 * The header may carry several "v1,<sig>" values; any match passes. The
 * timestamp must be within five minutes.
 */
export function verifyResendWebhook(
  secret: string,
  headers: Record<string, string | string[] | undefined>,
  rawBody: string,
  now: Date = new Date(),
): boolean {
  const h = (k: string) => {
    const v = headers[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const id = h("svix-id");
  const ts = h("svix-timestamp");
  const sig = h("svix-signature");
  if (!id || !ts || !sig || !/^\d{1,12}$/.test(ts)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest();
  return sig.split(" ").some((part) => {
    const [version, value] = part.split(",", 2);
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** Signs a payload the way Resend does. For tests and local tools. */
export function signResendWebhook(secret: string, id: string, timestamp: number, rawBody: string) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64")}`;
}

export type EmailEventType =
  | "sent"
  | "delivered"
  | "delayed"
  | "bounced"
  | "complained"
  | "opened"
  | "clicked"
  | "received"
  | "other";

export interface EmailEvent {
  type: EmailEventType;
  messageId: string | null;
  occurredAt: Date;
  /** Bounces only: false for a temporary (soft) bounce. Unknown counts as permanent. */
  permanent: boolean | null;
  detail: string | null;
  from: string | null;
  to: string[];
  subject: string | null;
}

const TYPES: Record<string, EmailEventType> = {
  "email.sent": "sent",
  "email.delivered": "delivered",
  "email.delivery_delayed": "delayed",
  "email.bounced": "bounced",
  "email.complained": "complained",
  "email.opened": "opened",
  "email.clicked": "clicked",
  "email.received": "received",
};

/** Reads a Resend webhook body. Fields we do not rely on are read defensively. */
export function parseResendEvent(body: unknown): EmailEvent | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { type?: unknown; created_at?: unknown; data?: Record<string, unknown> };
  if (typeof b.type !== "string") return null;
  const d = b.data ?? {};
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const at = new Date(str(b.created_at) ?? str(d.created_at) ?? Date.now());
  const bounce = (d.bounce ?? {}) as Record<string, unknown>;
  const bounceType = str(bounce.type) ?? str(bounce.bounceType);
  const type = TYPES[b.type] ?? "other";
  const to = Array.isArray(d.to)
    ? d.to.filter((x): x is string => typeof x === "string")
    : str(d.to)
      ? [d.to as string]
      : [];
  return {
    type,
    messageId: str(d.email_id) ?? str(d.id),
    occurredAt: Number.isNaN(at.getTime()) ? new Date() : at,
    permanent:
      type === "bounced"
        ? bounceType
          ? !/transient|temporary|soft/i.test(bounceType)
          : null
        : null,
    detail:
      type === "bounced"
        ? [bounceType, str(bounce.subType), str(bounce.message)].filter(Boolean).join(": ") || null
        : type === "clicked"
          ? str((d.click as Record<string, unknown> | undefined)?.link)
          : null,
    from: str(d.from),
    to,
    subject: str(d.subject),
  };
}
