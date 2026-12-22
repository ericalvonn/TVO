import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { EmailBlock } from "@pb/db";
import { escapeHtml } from "../auth/emails.js";

/**
 * Campaign and message email: content blocks, merge fields, rendering, and the
 * From / Reply-To / unsubscribe scheme. HTML is always built here from blocks;
 * nobody pastes HTML into a campaign.
 */

const safeUrl = z
  .string()
  .trim()
  .max(2000)
  .url("Enter a full link, starting with https://")
  .refine((u) => /^https?:\/\//i.test(u), "Links must start with https:// or http://");

export const blockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text: z.string().trim().min(1).max(200) }),
  z.object({ type: z.literal("paragraph"), text: z.string().trim().min(1).max(5000) }),
  z.object({
    type: z.literal("button"),
    text: z.string().trim().min(1).max(80),
    url: safeUrl,
  }),
  z.object({ type: z.literal("divider") }),
]);
export const blocksSchema = z.array(blockSchema).max(60);

/** The merge fields a campaign may use, e.g. {{first_name|there}}. */
export const MERGE_FIELDS = ["first_name", "last_name", "org_name"] as const;
export type MergeVars = Partial<Record<(typeof MERGE_FIELDS)[number], string>>;

export function merge(text: string, vars: MergeVars): string {
  return text.replace(
    /\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/g,
    (_m, key: string, fallback = "") => {
      const v = (MERGE_FIELDS as readonly string[]).includes(key)
        ? vars[key as (typeof MERGE_FIELDS)[number]]
        : undefined;
      return v && v.trim() ? v.trim() : fallback.trim();
    },
  );
}

/** Merge fields used that we do not know, so the editor can flag them. */
export function unknownMergeFields(texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts)
    for (const m of t.matchAll(/\{\{\s*([a-z_]+)/g))
      if (!(MERGE_FIELDS as readonly string[]).includes(m[1]!)) out.add(m[1]!);
  return [...out];
}

export interface EmailSettings {
  from_name?: string;
  reply_to?: string | null;
  mailing_address?: string;
}

/** `"Org Name" <the platform's sending address>`. The org's own reply-to receives replies. */
export function fromFor(platformFrom: string, displayName: string): string {
  const address = /<([^>]+)>/.exec(platformFrom)?.[1] ?? platformFrom.trim();
  const name =
    displayName
      .replace(/["\\\r\n]/g, "")
      .trim()
      .slice(0, 80) || "Notifications";
  return `"${name}" <${address}>`;
}

/** The private reply address for a thread, when inbound email is set up. */
export function replyAddress(replyDomain: string | undefined, replyKey: string): string | null {
  return replyDomain ? `reply+${replyKey}@${replyDomain}` : null;
}

/** Reads the thread key back out of a reply address (any of the recipients). */
export function replyKeyFrom(recipients: string[], replyDomain: string | undefined): string | null {
  if (!replyDomain) return null;
  for (const r of recipients) {
    const addr = (/<([^>]+)>/.exec(r)?.[1] ?? r).trim().toLowerCase();
    const m = /^reply\+([a-f0-9]{64})@(.+)$/.exec(addr);
    if (m && m[2] === replyDomain.toLowerCase()) return m[1]!;
  }
  return null;
}

/** Plain email address from "Name <a@b.co>". */
export const bareAddress = (v: string) => (/<([^>]+)>/.exec(v)?.[1] ?? v).trim().toLowerCase();

/** Newsletter confirmation tokens: the link holds the token, the database its hash. */
export function newConfirmToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: createHash("sha256").update(token).digest("hex") };
}

export const unsubscribeLinks = (portalUrl: string, orgSlug: string, token: string) => ({
  /** Mail apps call this directly (RFC 8058 one-click). */
  oneClick: `${portalUrl}/api/public/email/unsubscribe?t=${encodeURIComponent(token)}`,
  /** People land on a page with a button: link scanners must not unsubscribe anyone. */
  page: `${portalUrl}/${orgSlug}/unsubscribe#t=${encodeURIComponent(token)}`,
});

const INK = "#16130F";
const PAPER = "#FBFAF7";
const CREAM = "#F2EDE5";
const BUTTON = "#B4470C"; // dark orange: white text on it passes 4.5:1

const paragraphHtml = (t: string) =>
  escapeHtml(t)
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;">${p.replace(/\n/g, "<br>")}</p>`,
    )
    .join("");

export interface RenderInput {
  subject: string;
  preheader?: string;
  blocks: EmailBlock[];
  vars: MergeVars;
  orgName: string;
  /** Required for campaigns: the postal address in every marketing email. */
  mailingAddress?: string;
  /** Campaigns: where the footer link goes. */
  unsubscribeUrl?: string;
  /** Why they get this email, shown in the footer. */
  reason?: string;
}

/** Blocks to an accessible, single-column HTML email and a plain-text twin. */
export function renderEmail(o: RenderInput): { subject: string; html: string; text: string } {
  const vars = { ...o.vars, org_name: o.vars.org_name ?? o.orgName };
  const subject = merge(o.subject, vars)
    .replace(/[\r\n]+/g, " ")
    .slice(0, 200);
  const pre = o.preheader ? merge(o.preheader, vars) : "";
  const body: string[] = [];
  const text: string[] = [];
  for (const b of o.blocks) {
    if (b.type === "heading") {
      const t = merge(b.text, vars);
      body.push(
        `<h1 style="margin:0 0 16px;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.25;font-weight:600;">${escapeHtml(t)}</h1>`,
      );
      text.push(t.toUpperCase(), "");
    } else if (b.type === "paragraph") {
      const t = merge(b.text, vars);
      body.push(paragraphHtml(t));
      text.push(t, "");
    } else if (b.type === "button") {
      const t = merge(b.text, vars);
      body.push(
        `<p style="margin:8px 0 24px;"><a href="${escapeHtml(b.url)}" style="display:inline-block;background:${BUTTON};color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;line-height:1.2;padding:14px 22px;border-radius:8px;">${escapeHtml(t)}</a></p>`,
      );
      text.push(`${t}: ${b.url}`, "");
    } else {
      body.push(`<hr style="border:0;border-top:1px solid #d9d2c7;margin:24px 0;">`);
      text.push("—", "");
    }
  }
  const footer: string[] = [];
  const footerText: string[] = [];
  if (o.reason) {
    footer.push(escapeHtml(o.reason));
    footerText.push(o.reason);
  }
  if (o.mailingAddress) {
    footer.push(escapeHtml(o.mailingAddress));
    footerText.push(o.mailingAddress);
  }
  if (o.unsubscribeUrl) {
    footer.push(
      `<a href="${escapeHtml(o.unsubscribeUrl)}" style="color:${INK};text-decoration:underline;">Unsubscribe from these emails</a>`,
    );
    footerText.push(`Unsubscribe: ${o.unsubscribeUrl}`);
  }
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:${CREAM};color:${INK};font-family:Helvetica,Arial,sans-serif;">
${pre ? `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(pre)}</div>` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CREAM};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${PAPER};border-radius:12px;"><tr><td style="padding:32px 28px;">
<p style="margin:0 0 24px;font-size:14px;font-weight:700;letter-spacing:0.02em;">${escapeHtml(o.orgName)}</p>
${body.join("\n")}
</td></tr></table>
${footer.length ? `<p style="max-width:600px;margin:16px auto 0;font-size:13px;line-height:1.6;color:${INK};">${footer.join("<br>")}</p>` : ""}
</td></tr></table>
</body></html>`;
  const plain = [...text, ...(footerText.length ? ["", "—", ...footerText] : [])]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { subject, html, text: plain };
}

/** A staff message (or reply) as email: the text as written, signed by the organization. */
export function renderMessage(o: { body: string; orgName: string; authorName?: string | null }) {
  const sign = o.authorName ? `${o.authorName}, ${o.orgName}` : o.orgName;
  return renderEmail({
    subject: "",
    blocks: [
      { type: "paragraph", text: o.body },
      { type: "paragraph", text: `— ${sign}` },
    ],
    vars: {},
    orgName: o.orgName,
    reason: "Reply to this email to answer us directly.",
  });
}
