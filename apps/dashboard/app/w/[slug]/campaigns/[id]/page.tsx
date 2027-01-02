"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { BlockEditor, EmailPreview } from "@/components/Messaging";
import { WorkspacePage, useWs } from "@/components/Workspace";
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
} from "@/components/ui";
import { api } from "@/lib/api";
import {
  STATUS_LABEL,
  people,
  quotaText,
  type Audience,
  type AudienceSummary,
  type Campaign,
  type Quota,
  type Results,
} from "@/lib/campaigns";
import { fromLocalInput, toLocalInput } from "@/lib/scheduling";

interface Detail {
  campaign: Campaign;
  audienceSummary: AudienceSummary | null;
  results: Results;
  unknownMergeFields: string[];
  settingsReady: boolean;
  quota: Quota;
  canApprove: boolean;
}

function AudiencePicker({
  value,
  onChange,
  disabled,
}: {
  value: Audience;
  onChange: (a: Audience) => void;
  disabled: boolean;
}) {
  const ws = useWs();
  const tags = useApi<{ id: string; name: string }[]>(`/api/orgs/${ws.slug}/tags`);
  const segments = useApi<{ id: string; name: string; entity: string }[]>(
    `/api/orgs/${ws.slug}/segments`,
  );
  const contactSegments = (segments.data ?? []).filter((s) => s.entity === "contact");
  return (
    <fieldset
      className="pb-stack"
      disabled={disabled}
      style={{ border: 0, padding: 0, margin: "16px 0 0" }}
    >
      <legend style={{ fontWeight: 700, marginBottom: 8 }}>Who gets it</legend>
      <Select
        label="Send to"
        value={value.kind}
        onChange={(e) => {
          const k = e.target.value as Audience["kind"];
          onChange(
            k === "all"
              ? { kind: "all" }
              : k === "tags"
                ? { kind: "tags", tagIds: [] }
                : { kind: "segment", segmentId: contactSegments[0]?.id ?? "" },
          );
        }}
      >
        <option value="all">Everyone on your list</option>
        <option value="tags">People with certain tags</option>
        {contactSegments.length > 0 && <option value="segment">A saved list</option>}
      </Select>
      {value.kind === "tags" && (
        <div role="group" aria-label="Tags" className="pb-stack" style={{ gap: 4 }}>
          {(tags.data ?? []).map((t) => (
            <Checkbox
              key={t.id}
              label={t.name}
              checked={value.tagIds.includes(t.id)}
              onChange={(e) =>
                onChange({
                  kind: "tags",
                  tagIds: e.target.checked
                    ? [...value.tagIds, t.id]
                    : value.tagIds.filter((x) => x !== t.id),
                })
              }
            />
          ))}
          {tags.data && !tags.data.length && <p className="pb-muted">No tags yet.</p>}
        </div>
      )}
      {value.kind === "segment" && (
        <Select
          label="Saved list"
          value={value.segmentId}
          onChange={(e) => onChange({ kind: "segment", segmentId: e.target.value })}
        >
          {contactSegments.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      )}
      <p className="pb-hint pb-muted" style={{ margin: 0 }}>
        Only people who agreed to news and offers by email get it. We check again right before
        sending.
      </p>
    </fieldset>
  );
}

function Reach({ s }: { s: AudienceSummary }) {
  const left = [
    s.noConsent && `${people(s.noConsent)} haven't agreed to marketing email`,
    s.suppressed && `${people(s.suppressed)} bounced or reported spam before`,
    s.noEmail && `${people(s.noEmail)} have no email address`,
  ].filter(Boolean);
  return (
    <p style={{ margin: 0 }} role="status">
      <strong>Reaches {people(s.reachable)}</strong> of {s.total} in this audience.
      {left.length > 0 && <span className="pb-muted"> Left out: {left.join("; ")}.</span>}
    </p>
  );
}

function Editor({ id }: { id: string }) {
  const ws = useWs();
  const { data, error, reload } = useApi<Detail>(`/api/ws/${ws.slug}/campaigns/${id}`);
  if (error)
    return (
      <Alert kind="error">
        {error.status === 404 ? "We couldn't find that campaign." : error.message}
      </Alert>
    );
  if (!data) return <p role="status">Loading…</p>;
  return <CampaignForm key={id} id={id} data={data} reload={reload} />;
}

function CampaignForm({
  id,
  data,
  reload,
}: {
  id: string;
  data: Detail;
  reload: () => Promise<void>;
}) {
  const ws = useWs();
  const tz = ws.info.org.timezone;
  const [c, setC] = useState<Campaign>(data.campaign);
  const [dirty, setDirty] = useState(false);
  const [reach, setReach] = useState<AudienceSummary | null>(data.audienceSummary);
  const [preview, setPreview] = useState<{ html: string; subject: string; from: string } | null>(
    null,
  );
  const [schedule, setSchedule] = useState(Boolean(data.campaign.scheduledFor));
  const [note, setNote] = useState("");
  const act = useAction();
  // When fresh data arrives (after a save or a step), start the form from it.
  const [seen, setSeen] = useState(data);
  if (seen !== data) {
    setSeen(data);
    setC(data.campaign);
    setReach(data.audienceSummary);
    setSchedule(Boolean(data.campaign.scheduledFor));
    setDirty(false);
  }

  const status = data.campaign.status;
  const news = data.campaign.newsletter;
  // While the studio works on a change there's nothing to show.
  const working = news && status === "draft";
  const look = news && !working;
  useEffect(() => {
    if (!look) return setPreview(null);
    api<{ html: string; subject: string; from: string }>(
      `/api/ws/${ws.slug}/campaigns/${id}/preview`,
      { body: {} },
    ).then(setPreview, () => setPreview(null));
  }, [look, ws.slug, id]);
  const editable = ["draft", "pending_approval", "scheduled"].includes(status);
  const up = (p: Partial<Campaign>) => {
    setC({ ...c, ...p });
    setDirty(true);
  };
  const body = {
    name: c.name,
    subject: c.subject,
    preheader: c.preheader,
    blocks: c.blocks,
    audience: c.audience,
    scheduledFor: schedule ? c.scheduledFor : null,
  };
  const save = async () => {
    const r = await api<{ campaign: Campaign; backToDraft: boolean }>(
      `/api/ws/${ws.slug}/campaigns/${id}`,
      {
        method: "PUT",
        body,
      },
    );
    await reload();
    return r.backToDraft
      ? "Saved. Because it changed, it needs the owner's approval again."
      : "Saved.";
  };
  const step = (path: string, msg: string, extra?: object) =>
    act.run(async () => {
      if (dirty) await save();
      await api(`/api/ws/${ws.slug}/campaigns/${id}/${path}`, { body: extra ?? {} });
      await reload();
      return msg;
    });

  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/campaigns`}>← Email</Link>
      </p>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ margin: 0 }}>{data.campaign.name}</h1>
        <span className={`pb-badge${status === "pending_approval" ? " pb-badge--warn" : ""}`}>
          {STATUS_LABEL[status]}
        </span>
      </div>
      {working && (
        <Alert kind="info">
          We&apos;re making the change you asked for
          {data.campaign.reviewNote && `: “${data.campaign.reviewNote}”`}. We&apos;ll email you when
          it&apos;s ready to read again.
        </Alert>
      )}
      {data.campaign.reviewNote && status === "draft" && !news && (
        <Alert kind="info">Note from the owner: {data.campaign.reviewNote}</Alert>
      )}
      {!data.settingsReady && editable && (
        <Alert kind="info">
          Add your mailing address before this can be approved.{" "}
          <Link href={`${ws.base}/campaigns/settings`}>Add your sender details</Link>
        </Alert>
      )}
      {data.unknownMergeFields.length > 0 && (
        <Alert kind="error">
          We don&apos;t know {data.unknownMergeFields.map((f) => `{{${f}}}`).join(", ")}. You can
          use
          {" {{first_name}}"}, {"{{last_name}}"} and {"{{org_name}}"}.
        </Alert>
      )}
      <Messages error={act.error} done={act.done} />

      {status === "sent" || status === "sending" || status === "cancelled" ? (
        <ResultsPanel d={data} />
      ) : null}

      <div className="pb-split">
        <form
          className="pb-card pb-stack"
          aria-label="Campaign details"
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(save);
          }}
        >
          {news && preview && (
            <EmailPreview html={preview.html} subject={preview.subject} from={preview.from} />
          )}
          <fieldset
            className="pb-stack"
            disabled={!editable}
            hidden={news}
            style={{ border: 0, padding: 0, margin: 0 }}
          >
            <Field
              label="Name (only your team sees it)"
              required
              maxLength={120}
              value={c.name}
              onChange={(e) => up({ name: e.target.value })}
            />
            <Field
              label="Subject line"
              required
              maxLength={200}
              value={c.subject}
              onChange={(e) => up({ subject: e.target.value })}
            />
            <Field
              label="Preview text (optional)"
              hint="Shown after the subject in most inboxes."
              maxLength={200}
              value={c.preheader}
              onChange={(e) => up({ preheader: e.target.value })}
            />
          </fieldset>
          <AudiencePicker
            value={c.audience}
            disabled={!editable}
            onChange={(a) => {
              up({ audience: a });
              if (a.kind === "tags" && !a.tagIds.length) return setReach(null);
              void api<AudienceSummary>(`/api/ws/${ws.slug}/email/audience`, { body: a }).then(
                setReach,
                () => setReach(null),
              );
            }}
          />
          {reach && <Reach s={reach} />}
          <fieldset
            className="pb-stack"
            disabled={!editable}
            style={{ border: 0, padding: 0, margin: 0 }}
          >
            <legend style={{ fontWeight: 700, marginBottom: 8 }}>When</legend>
            <Checkbox
              label="Send at a set time (otherwise it goes out when the owner approves)"
              checked={schedule}
              onChange={(e) => {
                setSchedule(e.target.checked);
                setDirty(true);
                if (e.target.checked && !c.scheduledFor)
                  up({ scheduledFor: new Date(Date.now() + 2 * 86_400_000).toISOString() });
              }}
            />
            {schedule && c.scheduledFor && (
              <Field
                label="Send on"
                type="datetime-local"
                value={toLocalInput(c.scheduledFor, tz)}
                onChange={(e) =>
                  e.target.value && up({ scheduledFor: fromLocalInput(e.target.value, tz) })
                }
              />
            )}
          </fieldset>
          {!news && (
            <BlockEditor
              blocks={c.blocks}
              onChange={(b) => up({ blocks: b })}
              disabled={!editable}
            />
          )}
          {editable && (
            <div className="pb-row">
              <button type="submit" className="pb-button" disabled={act.busy || !dirty}>
                Save changes
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                hidden={news}
                onClick={() =>
                  void act.run(async () => {
                    if (dirty) await save();
                    setPreview(
                      await api(`/api/ws/${ws.slug}/campaigns/${id}/preview`, { body: {} }),
                    );
                  })
                }
              >
                Preview the email
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                hidden={working}
                onClick={() =>
                  void act.run(async () => {
                    if (dirty) await save();
                    const r = await api<{ sentTo: string }>(
                      `/api/ws/${ws.slug}/campaigns/${id}/test`,
                      { body: {} },
                    );
                    return `A test copy is on its way to ${r.sentTo}.`;
                  })
                }
              >
                Send me a test
              </button>
            </div>
          )}
        </form>

        <div className="pb-stack">
          <section className="pb-card pb-stack" aria-labelledby="h-approval">
            <h2 id="h-approval" style={{ margin: 0 }}>
              Approval
            </h2>
            <p className="pb-muted" style={{ margin: 0 }}>
              {quotaText(data.quota)}.
            </p>
            {status === "draft" && !news && (
              <>
                <p style={{ margin: 0 }}>
                  When it reads right, send it to the owner. Nothing goes out until they approve.
                </p>
                <div>
                  <button
                    type="button"
                    className="pb-button pb-button--accent"
                    disabled={act.busy}
                    onClick={() =>
                      void step(
                        "submit",
                        "Sent to the owner for approval. It's in their Decisions needed.",
                      )
                    }
                  >
                    Ask the owner to approve
                  </button>
                </div>
              </>
            )}
            {status === "pending_approval" && (
              <p style={{ margin: 0 }}>
                {news
                  ? "Proof & Batter sent this"
                  : `${data.campaign.submittedBy ?? "Someone"} asked for approval`}{" "}
                {data.campaign.submittedAt && formatDate(data.campaign.submittedAt)}.
              </p>
            )}
            {status === "pending_approval" && data.canApprove && (
              <div className="pb-stack">
                <p style={{ margin: 0 }}>
                  {reach ? (
                    <>It goes to {people(reach.reachable)}</>
                  ) : (
                    "It goes to the people who agreed"
                  )}
                  {data.campaign.scheduledFor
                    ? ` on ${formatDate(data.campaign.scheduledFor)}.`
                    : " as soon as you approve."}{" "}
                  {news ? "Read it first." : "Read the preview first."}
                </p>
                <div className="pb-row">
                  <button
                    type="button"
                    className="pb-button pb-button--accent"
                    disabled={act.busy || dirty}
                    onClick={() =>
                      void step(
                        "approve",
                        data.campaign.scheduledFor
                          ? "Approved. It will go out at the time set."
                          : "Approved. It's going out now.",
                      )
                    }
                  >
                    Approve and send
                  </button>
                </div>
                <TextArea
                  label={news ? "Or ask for a change" : "Or send it back with a note"}
                  hint={news ? "Say what to change. We'll fix it and bring it back." : undefined}
                  rows={2}
                  maxLength={1000}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                <div>
                  <button
                    type="button"
                    className="pb-button pb-button--quiet"
                    disabled={act.busy}
                    onClick={() =>
                      void step(
                        "return",
                        news ? "Sent. We'll make the change." : "Sent back with your note.",
                        { note },
                      )
                    }
                  >
                    {news ? "Ask for the change" : "Send it back"}
                  </button>
                </div>
              </div>
            )}
            {status === "scheduled" && data.campaign.sendAt && (
              <p style={{ margin: 0 }}>
                Approved by {data.campaign.approvedBy ?? "the owner"}. It goes out{" "}
                {formatDate(data.campaign.sendAt)}. Any change sends it back for approval.
              </p>
            )}
            {editable && (
              <div>
                <button
                  type="button"
                  className="pb-button pb-button--danger"
                  disabled={act.busy}
                  onClick={() => {
                    if (window.confirm(`Cancel "${data.campaign.name}"? It won't be sent.`))
                      void step("cancel", "Cancelled. It won't be sent.");
                  }}
                >
                  {news ? "Don't send this newsletter" : "Cancel this campaign"}
                </button>
              </div>
            )}
          </section>
          {preview && !news && (
            <section className="pb-card" aria-labelledby="h-preview">
              <h2 id="h-preview">Preview</h2>
              <p className="pb-muted">Shown with sample values, as Sam Sample would see it.</p>
              <EmailPreview html={preview.html} subject={preview.subject} from={preview.from} />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function ResultsPanel({ d }: { d: Detail }) {
  const r = d.results;
  const pct = (n: number) => (r.sent ? `${Math.round((n / r.sent) * 100)}%` : "—");
  const skipped =
    r.skipped.noConsent + r.skipped.suppressed + r.skipped.noEmail + r.skipped.duplicateEmail;
  return (
    <section className="pb-card pb-stack" aria-labelledby="h-results">
      <h2 id="h-results" style={{ margin: 0 }}>
        {d.campaign.status === "sending"
          ? "Sending now"
          : d.campaign.status === "cancelled"
            ? "Cancelled"
            : "Results"}
      </h2>
      {d.campaign.status !== "cancelled" && (
        <dl
          style={{
            margin: 0,
            display: "grid",
            gap: 16,
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
          }}
        >
          {[
            ["Sent", String(r.sent)],
            ["Delivered", String(r.delivered)],
            ["Opened", `${r.opened} (${pct(r.opened)})`],
            ["Clicked", `${r.clicked} (${pct(r.clicked)})`],
            ["Unsubscribed", String(r.unsubscribed)],
            ["Bounced or reported spam", String(r.bounced + r.complained)],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="pb-muted">{k}</dt>
              <dd style={{ margin: 0, fontWeight: 700, fontSize: "1.25rem" }}>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {r.waiting > 0 && <p style={{ margin: 0 }}>{people(r.waiting)} still to go.</p>}
      {skipped > 0 && (
        <p className="pb-muted" style={{ margin: 0 }}>
          Not sent to {people(skipped)}: {r.skipped.noConsent} without consent,{" "}
          {r.skipped.suppressed} bounced or reported spam before, {r.skipped.noEmail} without an
          address
          {r.skipped.duplicateEmail ? `, ${r.skipped.duplicateEmail} duplicate addresses` : ""}.
        </p>
      )}
      <p className="pb-muted" style={{ margin: 0 }}>
        Opens are estimates: some mail apps hide them.
      </p>
    </section>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Editor id={id} />
    </WorkspacePage>
  );
}
