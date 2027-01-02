"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState, type FormEvent } from "react";
import { DiagnosticAnswers, RoadmapReview } from "@/components/RoadmapReview";
import { Shell } from "@/components/Shell";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  Select,
  TextArea,
  formatDate,
  formatDay,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import type { Diagnostic, DraftState, RoadmapItem } from "@/lib/roadmap";
import { SessionGate } from "@/lib/session";

interface Detail {
  lead: {
    id: string;
    name: string;
    email: string;
    businessName: string;
    type: string;
    status: string;
    consentWording: string;
    consentedAt: string;
    roadmapDueOn: string;
    roadmapSentAt: string | null;
    studioNote: string;
    closedReason: string | null;
    convertedOrg: { slug: string; name: string } | null;
    createdAt: string;
  };
  diagnostic: Diagnostic | null;
  items: RoadmapItem[];
  drafting: DraftState;
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);

function Convert({ d, onDone }: { d: Detail; onDone: () => void }) {
  const router = useRouter();
  const { data: plans } = useApi<{ code: string; name: string }[]>("/api/studio/plans");
  const [name, setName] = useState(d.lead.businessName || d.lead.name);
  const [slug, setSlug] = useState(slugify(d.lead.businessName || d.lead.name));
  const [plan, setPlan] = useState("");
  const [cleared, setCleared] = useState(false);
  const act = useAction();
  return (
    <form
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void act
          .run(async () => {
            const r = await api<{ slug: string }>(`/api/studio/leads/${d.lead.id}/convert`, {
              body: { name, slug, planCode: plan || null },
            });
            onDone();
            router.push(`/studio/orgs/${r.slug}`);
          })
          .then(() => undefined);
      }}
    >
      <p className="pb-muted">
        Creates the {d.lead.type === "nonprofit" ? "nonprofit" : "business"}, invites {d.lead.name}{" "}
        ({d.lead.email}) as its owner, and moves their diagnostic and roadmap over. Approved steps
        appear on their home page.
      </p>
      <Field
        label="Organization name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
        maxLength={200}
      />
      <Field
        label="Web address"
        hint="Lowercase letters, numbers and dashes."
        value={slug}
        onChange={(e) => setSlug(e.target.value)}
        required
        maxLength={63}
      />
      <Select label="Plan" value={plan} onChange={(e) => setPlan(e.target.value)}>
        <option value="">Choose later</option>
        {plans?.map((p) => (
          <option key={p.code} value={p.code}>
            {p.name}
          </option>
        ))}
      </Select>
      <Checkbox
        label="This client is approved and has paid"
        checked={cleared}
        onChange={(e) => setCleared(e.target.checked)}
      />
      <button type="submit" className="pb-button pb-button--accent" disabled={act.busy || !cleared}>
        Create the organization and invite {d.lead.name.split(" ")[0]}
      </button>
      <Messages error={act.error} done={act.done} />
    </form>
  );
}

function Lead({ id }: { id: string }) {
  const { data: d, error, reload } = useApi<Detail>(`/api/studio/leads/${id}`);
  const act = useAction();
  const [note, setNote] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  if (error)
    return (
      <Shell>
        <Alert kind="error">{error.message}</Alert>
      </Shell>
    );
  if (!d) return <Shell>{null}</Shell>;
  const l = d.lead;
  const open = l.status === "new" || l.status === "contacted";
  const approved = d.items.filter((i) => i.status !== "draft").length;
  const overdue =
    open && !l.roadmapSentAt && l.roadmapDueOn < new Date().toISOString().slice(0, 10);

  return (
    <Shell>
      <p>
        <Link href="/studio/leads">← All leads</Link>
      </p>
      <p className="pb-eyebrow">Diagnostic lead</p>
      <h1>{l.businessName || l.name}</h1>
      <p>
        {l.name} · <a href={`mailto:${l.email}`}>{l.email}</a> ·{" "}
        {l.type === "nonprofit" ? "Nonprofit" : "Business"} · took it {formatDate(l.createdAt)}
      </p>
      {l.convertedOrg ? (
        <Alert kind="success">
          Now a client:{" "}
          <Link href={`/studio/orgs/${l.convertedOrg.slug}`}>{l.convertedOrg.name}</Link>.
        </Alert>
      ) : l.roadmapSentAt ? (
        <Alert kind="info">Roadmap sent {formatDate(l.roadmapSentAt)}.</Alert>
      ) : open ? (
        <Alert kind={overdue ? "error" : "info"}>
          Roadmap promised by {formatDay(l.roadmapDueOn)}
          {overdue ? ". That date has passed." : "."}
        </Alert>
      ) : (
        <Alert kind="info">Closed: {l.closedReason}</Alert>
      )}

      <div className="pb-split" style={{ marginTop: 24 }}>
        <div>
          <section aria-labelledby="h-road">
            <h2 id="h-road">Roadmap</h2>
            <RoadmapReview
              items={d.items}
              drafting={d.drafting}
              target={{ leadId: l.id }}
              onChanged={() => void reload()}
            />
            {open && (
              <div className="pb-card" style={{ marginTop: 24 }}>
                <h3>Send it</h3>
                <p className="pb-muted">
                  Emails the {approved} approved {approved === 1 ? "step" : "steps"} to {l.email},
                  with what each is based on.
                </p>
                <button
                  type="button"
                  className="pb-button pb-button--accent"
                  disabled={act.busy || !approved}
                  onClick={() =>
                    void act.run(async () => {
                      await api(`/api/studio/leads/${l.id}/send`, { body: {} });
                      void reload();
                      return `Sent to ${l.email}.`;
                    })
                  }
                >
                  {l.roadmapSentAt ? "Send the roadmap again" : "Email the roadmap"}
                </button>
                <Messages error={act.error} done={act.done} />
              </div>
            )}
          </section>
          <section aria-labelledby="h-diag" style={{ marginTop: 32 }}>
            <h2 id="h-diag">Their answers</h2>
            {d.diagnostic ? (
              <DiagnosticAnswers d={d.diagnostic} />
            ) : (
              <p className="pb-muted">No answers on file.</p>
            )}
          </section>
        </div>
        <aside className="pb-stack">
          {open && (
            <section aria-labelledby="h-convert" className="pb-card">
              <h2 id="h-convert">They signed up</h2>
              <Convert d={d} onDone={() => void reload()} />
            </section>
          )}
          <section aria-labelledby="h-notes" className="pb-card">
            <h2 id="h-notes">Notes</h2>
            <TextArea
              label="Studio notes"
              hint="Only the studio sees these."
              value={note ?? l.studioNote}
              onChange={(e) => setNote(e.target.value)}
              rows={4}
              maxLength={4000}
              disabled={!open}
            />
            {open && (
              <div className="pb-row">
                <button
                  type="button"
                  className="pb-button"
                  disabled={act.busy || note === null}
                  onClick={() =>
                    void act.run(async () => {
                      await api(`/api/studio/leads/${l.id}`, {
                        method: "PATCH",
                        body: { studioNote: note },
                      });
                      setNote(null);
                      void reload();
                      return "Notes saved.";
                    })
                  }
                >
                  Save notes
                </button>
                {l.status === "new" && (
                  <button
                    type="button"
                    className="pb-button pb-button--quiet"
                    onClick={() =>
                      void act.run(async () => {
                        await api(`/api/studio/leads/${l.id}`, {
                          method: "PATCH",
                          body: { status: "contacted" },
                        });
                        void reload();
                        return "Marked as contacted.";
                      })
                    }
                  >
                    Mark as contacted
                  </button>
                )}
              </div>
            )}
          </section>
          {open && (
            <section aria-labelledby="h-close" className="pb-card">
              <h2 id="h-close">Close this lead</h2>
              <Field
                label="Why"
                hint="For example: not a fit, or asked us to stop."
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={1000}
              />
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy || !reason.trim()}
                onClick={() =>
                  void act.run(async () => {
                    await api(`/api/studio/leads/${l.id}`, {
                      method: "PATCH",
                      body: { status: "closed", closedReason: reason },
                    });
                    void reload();
                    return "Lead closed.";
                  })
                }
              >
                Close the lead
              </button>
            </section>
          )}
          {!open && l.status === "closed" && (
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() =>
                void act.run(async () => {
                  await api(`/api/studio/leads/${l.id}`, {
                    method: "PATCH",
                    body: { status: "contacted" },
                  });
                  void reload();
                  return "Reopened.";
                })
              }
            >
              Reopen the lead
            </button>
          )}
          <section aria-labelledby="h-consent" className="pb-card pb-card--cream">
            <h2 id="h-consent">Consent on file</h2>
            <p style={{ margin: "0 0 4px" }}>&ldquo;{l.consentWording}&rdquo;</p>
            <p className="pb-muted" style={{ margin: 0 }}>
              Agreed {formatDate(l.consentedAt)}
            </p>
          </section>
        </aside>
      </div>
    </Shell>
  );
}

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <SessionGate>
      <Lead id={id} />
    </SessionGate>
  );
}
