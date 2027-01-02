"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { clock } from "./Texting";
import { useWs } from "./Workspace";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  Select,
  TextArea,
  formatDate,
  useAction,
  useApi,
} from "./ui";

export type Block =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "button"; text: string; url: string }
  | { type: "divider" };

const BLOCK_NAMES: Record<Block["type"], string> = {
  heading: "Heading",
  paragraph: "Paragraph",
  button: "Button link",
  divider: "Divider line",
};

const fresh = (type: Block["type"]): Block =>
  type === "button"
    ? { type, text: "", url: "https://" }
    : type === "divider"
      ? { type }
      : { type, text: "" };

/** Edits an email as a list of simple blocks. The server builds the HTML. */
export function BlockEditor({
  blocks,
  onChange,
  disabled,
}: {
  blocks: Block[];
  onChange: (b: Block[]) => void;
  disabled?: boolean;
}) {
  const [adding, setAdding] = useState<Block["type"]>("paragraph");
  const set = (i: number, b: Block) => onChange(blocks.map((x, j) => (j === i ? b : x)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...blocks];
    const [b] = next.splice(i, 1);
    next.splice(i + d, 0, b!);
    onChange(next);
  };
  return (
    <fieldset
      className="pb-stack"
      disabled={disabled}
      style={{ border: 0, padding: 0, margin: "16px 0 0" }}
    >
      <legend style={{ fontWeight: 700, marginBottom: 8 }}>What the email says</legend>
      <p className="pb-hint pb-muted" style={{ margin: 0 }}>
        Use {"{{first_name|there}}"} to greet each person by name, with &ldquo;there&rdquo; when we
        don&apos;t know it.
      </p>
      {blocks.length === 0 && (
        <p className="pb-muted">Nothing yet. Add a heading or a paragraph.</p>
      )}
      <ol className="pb-stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {blocks.map((b, i) => (
          <li key={i} className="pb-card pb-card--cream pb-stack" style={{ padding: 16 }}>
            <p className="pb-eyebrow" style={{ margin: 0 }}>
              {i + 1}. {BLOCK_NAMES[b.type]}
            </p>
            {b.type === "heading" && (
              <Field
                label="Heading text"
                value={b.text}
                maxLength={200}
                onChange={(e) => set(i, { ...b, text: e.target.value })}
              />
            )}
            {b.type === "paragraph" && (
              <TextArea
                label="Paragraph text"
                hint="A blank line starts a new paragraph."
                rows={4}
                value={b.text}
                maxLength={5000}
                onChange={(e) => set(i, { ...b, text: e.target.value })}
              />
            )}
            {b.type === "button" && (
              <div className="pb-grid">
                <Field
                  label="Button words"
                  hint='Say what happens, like "See the menu".'
                  value={b.text}
                  maxLength={80}
                  onChange={(e) => set(i, { ...b, text: e.target.value })}
                />
                <Field
                  label="Link"
                  type="url"
                  inputMode="url"
                  value={b.url}
                  onChange={(e) => set(i, { ...b, url: e.target.value })}
                />
              </div>
            )}
            <div className="pb-row">
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={i === 0}
                onClick={() => move(i, -1)}
                aria-label={`Move up: block ${i + 1}`}
              >
                Move up
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={i === blocks.length - 1}
                onClick={() => move(i, 1)}
                aria-label={`Move down: block ${i + 1}`}
              >
                Move down
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                onClick={() => onChange(blocks.filter((_, j) => j !== i))}
                aria-label={`Remove: block ${i + 1}`}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ol>
      <div className="pb-row" style={{ alignItems: "flex-end" }}>
        <Select
          label="Add a block"
          value={adding}
          onChange={(e) => setAdding(e.target.value as Block["type"])}
        >
          {(Object.keys(BLOCK_NAMES) as Block["type"][]).map((t) => (
            <option key={t} value={t}>
              {BLOCK_NAMES[t]}
            </option>
          ))}
        </Select>
        <button
          type="button"
          className="pb-button"
          onClick={() => onChange([...blocks, fresh(adding)])}
        >
          Add {BLOCK_NAMES[adding].toLowerCase()}
        </button>
      </div>
    </fieldset>
  );
}

/** The rendered email, shown in a sandboxed frame (no scripts, no forms). */
export function EmailPreview({
  html,
  subject,
  from,
}: {
  html: string;
  subject: string;
  from?: string;
}) {
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <strong>Subject:</strong> {subject || "(no subject yet)"}
        {from && (
          <>
            <br />
            <strong>From:</strong> {from}
          </>
        )}
      </p>
      <iframe
        title={`Preview of the email: ${subject}`}
        sandbox=""
        srcDoc={html}
        style={{
          width: "100%",
          minHeight: 520,
          border: "1px solid var(--pb-line, #d9d2c7)",

          background: "#fff",
          // An email keeps its own white page, in the dark too.
          colorScheme: "light",
        }}
      />
    </div>
  );
}

interface Thread {
  contact: { id: string; name: string; email: string | null; isMinor: boolean; hasPortal: boolean };
  channels: {
    email: boolean;
    portal: boolean;
    /** Null without texting in the plan; `to` is null until they agree to texts. */
    sms: { ready: boolean; to: string | null; quietStart: string; quietEnd: string } | null;
  };
  suppressed: string | null;
  messages: {
    id: string;
    direction: "inbound" | "outbound";
    channel: "email" | "portal" | "sms";
    subject: string | null;
    body: string;
    status: string;
    error: string | null;
    fromEmail: string | null;
    senderVerified: boolean;
    author: string | null;
    createdAt: string;
  }[];
}

const STATUS_WORDS: Record<string, string> = {
  queued: "Sending…",
  sent: "Sent",
  delivered: "Delivered",
  bounced: "Bounced: the address didn't accept it",
  failed: "Couldn't send",
  received: "",
};

/** One conversation with a contact, by email and in the portal. */
export function ContactMessages({
  contactId,
  onChanged,
  prefer = "",
}: {
  contactId: string;
  /** What to write by, when they can get it. */
  prefer?: "email" | "sms" | "";
  onChanged?: () => void;
}) {
  const ws = useWs();
  const { data, error, reload } = useApi<Thread>(
    `/api/ws/${ws.slug}/contacts/${contactId}/messages`,
  );
  const act = useAction();
  const [channel, setChannel] = useState<"email" | "portal" | "sms" | "">("");
  const saved = useApi<{ texts: { id: string; name: string; body: string }[] }>(
    ws.manage && ws.info.entitlements.modules.includes("sms")
      ? `/api/ws/${ws.slug}/saved-texts`
      : null,
  );
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  if (error)
    return (
      <Alert kind={error.status === 403 || error.status === 404 ? "info" : "error"}>
        {error.status === 403 || error.status === 404
          ? "Messages with this person aren't available to you."
          : error.message}
      </Alert>
    );
  if (!data) return <p role="status">Loading messages…</p>;
  const canText = Boolean(data.channels.sms?.ready && data.channels.sms.to);
  const wanted =
    prefer === "sms" && canText ? "sms" : prefer === "email" && data.channels.email ? "email" : "";
  const choice =
    channel ||
    wanted ||
    (data.channels.email ? "email" : data.channels.portal ? "portal" : canText ? "sms" : "");
  const options = [data.channels.email, data.channels.portal, canText].filter(Boolean).length;
  const first = data.contact.name.split(" ")[0];
  return (
    <div className="pb-stack">
      {data.messages.length === 0 ? (
        <p className="pb-muted" style={{ margin: 0 }}>
          No messages yet.
        </p>
      ) : (
        <ol
          className="pb-stack"
          style={{ listStyle: "none", padding: 0, margin: 0 }}
          aria-label="Messages"
        >
          {data.messages.map((m) => (
            <li
              key={m.id}
              className="pb-card"
              style={{
                padding: 14,
                background: m.direction === "inbound" ? "var(--pb-cream)" : undefined,
                marginLeft: m.direction === "outbound" ? "min(10%, 48px)" : 0,
                marginRight: m.direction === "inbound" ? "min(10%, 48px)" : 0,
              }}
            >
              <p className="pb-muted" style={{ margin: "0 0 6px", fontSize: "0.875rem" }}>
                {m.direction === "inbound" ? data.contact.name : (m.author ?? "Your team")} ·{" "}
                {m.channel === "email" ? "Email" : m.channel === "sms" ? "Text" : "Portal"} ·{" "}
                {formatDate(m.createdAt)}
                {m.direction === "outbound" &&
                  STATUS_WORDS[m.status] &&
                  ` · ${STATUS_WORDS[m.status]}`}
              </p>
              {!m.senderVerified && (
                <p className="pb-badge pb-badge--warn" style={{ marginBottom: 6 }}>
                  Sent from {m.fromEmail ?? "an unknown address"}, not the address on file
                </p>
              )}
              {m.subject && <p style={{ margin: "0 0 6px", fontWeight: 700 }}>{m.subject}</p>}
              <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{m.body}</p>
              {m.error && (
                <p className="pb-hint" style={{ color: "var(--pb-danger)", margin: "6px 0 0" }}>
                  {m.error}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
      {data.contact.isMinor ? (
        <Alert kind="info">
          We don&apos;t message young people directly. Write to their guardian.
        </Alert>
      ) : !choice ? (
        <Alert kind="info">
          {data.suppressed
            ? "Email to this address stopped after a bounce or complaint, and they have no portal account."
            : "Add an email address, or invite them to the portal, to send a message."}
        </Alert>
      ) : (
        <form
          className="pb-stack"
          aria-label={`Write to ${data.contact.name}`}
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(
              async () => {
                await api(`/api/ws/${ws.slug}/contacts/${contactId}/messages`, {
                  body: { channel: choice, subject, body },
                });
                setBody("");
                setSubject("");
                await reload();
                onChanged?.();
              },
              choice === "email"
                ? "Sent. Their reply will show up here."
                : choice === "sms"
                  ? "Text on its way. Their reply will show up here."
                  : "Posted to their portal.",
            );
          }}
        >
          {options > 1 && (
            <Select
              label="Send by"
              value={choice}
              onChange={(e) => setChannel(e.target.value as "email" | "portal" | "sms")}
            >
              {data.channels.email && <option value="email">Email to {data.contact.email}</option>}
              {canText && <option value="sms">Text to {data.channels.sms!.to}</option>}
              {data.channels.portal && <option value="portal">Their portal only</option>}
            </Select>
          )}
          {data.channels.sms && !canText && (
            <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              {data.channels.sms.ready
                ? `${first} hasn't said yes to texts, so texting isn't offered.`
                : "Texting turns on once carrier registration is approved."}
            </p>
          )}
          {choice === "sms" && (
            <>
              <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                Texts written during quiet hours ({clock(data.channels.sms!.quietStart)} to{" "}
                {clock(data.channels.sms!.quietEnd)}) wait until quiet hours end. Up to 640
                characters.
              </p>
              {saved.data && saved.data.texts.length > 0 && (
                <Select
                  label="Start from a saved text (optional)"
                  value=""
                  onChange={(e) => {
                    const t = saved.data!.texts.find((x) => x.id === e.target.value);
                    if (t) setBody(t.body);
                  }}
                >
                  <option value="">Choose a saved text</option>
                  {saved.data.texts.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              )}
            </>
          )}
          {choice === "email" && (
            <Field
              label="Subject (optional)"
              value={subject}
              maxLength={200}
              onChange={(e) => setSubject(e.target.value)}
            />
          )}
          <TextArea
            label={`Message to ${first}`}
            rows={4}
            required
            value={body}
            maxLength={choice === "sms" ? 640 : 20000}
            onChange={(e) => setBody(e.target.value)}
          />
          <Messages error={act.error} done={act.done} />
          <div>
            <button
              type="submit"
              className="pb-button pb-button--accent"
              disabled={act.busy || !body.trim()}
            >
              {choice === "email"
                ? `Email ${first}`
                : choice === "sms"
                  ? `Text ${first}`
                  : `Post to ${first}'s portal`}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

interface ConsentLog {
  current: { emailMarketing: string | null; emailService: string | null };
  suppressed: string | null;
  canRecord: boolean;
  history: {
    id: string;
    channel: string;
    purpose: "service" | "marketing";
    status: "granted" | "revoked" | "pending";
    wording: string;
    source: string;
    address: string | null;
    recordedBy: string | null;
    at: string;
  }[];
}

const SOURCE: Record<string, string> = {
  form: "a form",
  booking: "booking",
  event: "event registration",
  newsletter: "the newsletter signup",
  portal: "their portal",
  manual: "recorded by staff",
  import: "an import",
  unsubscribe: "an unsubscribe link",
  complaint: "a spam report",
  backfill: "an earlier form or booking",
};

const STATE = (s: string | null) =>
  s === "granted"
    ? "Yes"
    : s === "revoked"
      ? "No, they opted out"
      : s === "pending"
        ? "Waiting for them to confirm"
        : "Not asked";

/** The consent log for one contact: what they agreed to, when, and the words they saw. */
export function ContactConsents({ contactId }: { contactId: string }) {
  const ws = useWs();
  const { data, error, reload } = useApi<ConsentLog>(
    `/api/ws/${ws.slug}/contacts/${contactId}/consents`,
  );
  const act = useAction();
  const [recording, setRecording] = useState(false);
  const [granted, setGranted] = useState(true);
  const [wording, setWording] = useState("");
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!data) return <p role="status">Loading…</p>;
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <strong>News and offers by email:</strong> {STATE(data.current.emailMarketing)}
        <br />
        <strong>Emails about their requests:</strong>{" "}
        {data.current.emailService === "revoked"
          ? "No"
          : data.current.emailService
            ? "Yes"
            : "Not asked"}
      </p>
      {data.suppressed && (
        <Alert kind="info">
          Email to this address is stopped because of a{" "}
          {data.suppressed === "complaint" ? "spam report" : "bounce"}.
        </Alert>
      )}
      {data.history.length > 0 && (
        <details>
          <summary>History ({data.history.length})</summary>
          <ul className="pb-list" style={{ marginTop: 8 }}>
            {data.history.map((h) => (
              <li key={h.id} style={{ fontSize: "0.875rem" }}>
                <strong>
                  {h.purpose === "marketing" ? "News and offers" : "Service email"}:{" "}
                  {h.status === "granted"
                    ? "agreed"
                    : h.status === "revoked"
                      ? "opted out"
                      : "asked to confirm"}
                </strong>{" "}
                via {SOURCE[h.source] ?? h.source}
                {h.recordedBy ? ` (${h.recordedBy})` : ""} · {formatDate(h.at)}
                <span className="pb-muted" style={{ display: "block" }}>
                  &ldquo;{h.wording}&rdquo;
                  {h.address ? ` · ${h.address}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {data.canRecord && !recording && (
        <div>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            onClick={() => setRecording(true)}
          >
            Record their answer about news and offers
          </button>
        </div>
      )}
      {recording && (
        <form
          className="pb-stack"
          aria-label="Record consent"
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(async () => {
              await api(`/api/ws/${ws.slug}/contacts/${contactId}/consents`, {
                body: { purpose: "marketing", status: granted ? "granted" : "revoked", wording },
              });
              setRecording(false);
              setWording("");
              await reload();
            }, "Saved to their consent history.");
          }}
        >
          <Checkbox
            label="They agreed to get news and offers by email"
            checked={granted}
            onChange={(e) => setGranted(e.target.checked)}
          />
          <Field
            label={granted ? "How they agreed (required)" : "What they said (optional)"}
            hint={
              granted ? 'For example: "Signed the paper list at the counter on Jan 4."' : undefined
            }
            required={granted}
            minLength={granted ? 5 : undefined}
            value={wording}
            onChange={(e) => setWording(e.target.value)}
          />
          <div className="pb-row">
            <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
              Save their answer
            </button>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => setRecording(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      <Messages error={act.error} done={act.done} />
    </div>
  );
}
