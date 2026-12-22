"use client";

import { useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  Select,
  TextArea,
  formatDay,
  useAction,
  useApi,
} from "./ui";

export type Stage =
  | "not_started"
  | "rejected"
  | "brand_review"
  | "campaign_needed"
  | "campaign_review"
  | "number_needed"
  | "approved";
export type Step = "not_started" | "submitted" | "approved" | "rejected";

export interface SmsStatus {
  module: boolean;
  ready: boolean;
  stage: Stage;
  sendingNumber: string | null;
  quietStart: string;
  quietEnd: string;
  registration: {
    provider: string;
    brandStatus: Step;
    brandRef: string | null;
    brandSubmittedOn: string | null;
    brandDecidedOn: string | null;
    campaignStatus: Step;
    campaignRef: string | null;
    campaignSubmittedOn: string | null;
    campaignDecidedOn: string | null;
    useCase: string | null;
    messagingServiceRef: string | null;
    helpContact: string | null;
    rejectionNote: string | null;
    notes: string | null;
    updatedAt: string;
  } | null;
}

export type RecipeKey =
  "inquiry_follow_up" | "booking_reminders" | "registration_confirmation" | "case_feedback";
export interface Recipe {
  key: RecipeKey;
  available: boolean;
  enabled: boolean;
  switchedOn: boolean;
  module: string;
  settings: {
    delayHours?: number;
    subject?: string;
    message?: string;
    text?: boolean;
    note?: string;
  };
  updatedAt: string | null;
  sentLast30Days: number;
}

/** Plain words for each step, for owners and the studio alike. */
export const STAGE: Record<Stage, { label: string; detail: string }> = {
  not_started: {
    label: "Not started",
    detail: "The studio hasn't registered this organization with the carriers yet.",
  },
  rejected: {
    label: "Needs changes",
    detail: "A carrier turned the registration down. The studio will fix it and resubmit.",
  },
  brand_review: {
    label: "Business under review",
    detail: "Carriers are checking the business details. This usually takes a few days.",
  },
  campaign_needed: {
    label: "Business approved",
    detail: "Next the studio describes what you'll text people about.",
  },
  campaign_review: {
    label: "Texts under review",
    detail: "Carriers are checking what you'll text about. This can take one to three weeks.",
  },
  number_needed: {
    label: "Approved, choosing a number",
    detail: "The studio is setting up the number your texts come from.",
  },
  approved: { label: "Ready", detail: "Texting is on." },
};

export const RECIPE: Record<RecipeKey, { name: string; what: string }> = {
  inquiry_follow_up: {
    name: "Follow up on new inquiries",
    what: "Emails people who sent a form and haven't heard back yet.",
  },
  booking_reminders: {
    name: "Appointment reminders by text",
    what: "Texts appointment reminders, beside the email, to people who said yes to texts.",
  },
  registration_confirmation: {
    name: "Event registration confirmation",
    what: "Adds your note to the confirmation email and texts people who said yes to texts.",
  },
  case_feedback: {
    name: "Ask for feedback when a request is resolved",
    what: "Emails a short thank-you and asks how it went.",
  },
};

/** "21:00" as "9 PM", "08:30" as "8:30 AM". */
export function clock(t: string) {
  const [h, m] = t.split(":").map(Number) as [number, number];
  const suffix = h < 12 ? "AM" : "PM";
  const hour = h % 12 || 12;
  return m ? `${hour}:${String(m).padStart(2, "0")} ${suffix}` : `${hour} ${suffix}`;
}

export function phone(n: string | null | undefined) {
  if (!n) return "";
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(n);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : n;
}

const STEP_LABEL: Record<Step, string> = {
  not_started: "Not started",
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
};

/** Studio: record each carrier registration step, and set the built-in recipes. */
export function StudioTexting({ slug }: { slug: string }) {
  const r = useApi<{ status: SmsStatus; recipes: Recipe[]; provider: string }>(
    `/api/studio/orgs/${slug}/texting`,
  );
  if (r.error) return <Alert kind="error">{r.error.message}</Alert>;
  if (!r.data) return null;
  return (
    <>
      <RegistrationForm
        key={r.data.status.registration?.updatedAt ?? "new"}
        slug={slug}
        status={r.data.status}
        provider={r.data.provider}
        onSaved={r.reload}
      />
      <RecipesEditor slug={slug} recipes={r.data.recipes} onSaved={r.reload} />
    </>
  );
}

function RegistrationForm({
  slug,
  status,
  provider,
  onSaved,
}: {
  slug: string;
  status: SmsStatus;
  provider: string;
  onSaved: () => Promise<void>;
}) {
  const reg = status.registration;
  const [f, setF] = useState({
    brandStatus: reg?.brandStatus ?? "not_started",
    brandRef: reg?.brandRef ?? "",
    campaignStatus: reg?.campaignStatus ?? "not_started",
    campaignRef: reg?.campaignRef ?? "",
    useCase: reg?.useCase ?? "",
    sendingNumber: status.sendingNumber ?? "",
    messagingServiceRef: reg?.messagingServiceRef ?? "",
    helpContact: reg?.helpContact ?? "",
    quietStart: status.quietStart,
    quietEnd: status.quietEnd,
    rejectionNote: reg?.rejectionNote ?? "",
    notes: reg?.notes ?? "",
  });
  const act = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const blank = (v: string) => (v.trim() ? v.trim() : null);
  async function save(e: FormEvent) {
    e.preventDefault();
    const ok = await act.run(
      () =>
        api(`/api/studio/orgs/${slug}/texting`, {
          method: "PUT",
          body: {
            brandStatus: f.brandStatus,
            brandRef: blank(f.brandRef),
            campaignStatus: f.campaignStatus,
            campaignRef: blank(f.campaignRef),
            useCase: blank(f.useCase),
            sendingNumber: blank(f.sendingNumber),
            messagingServiceRef: blank(f.messagingServiceRef),
            helpContact: blank(f.helpContact),
            quietStart: f.quietStart,
            quietEnd: f.quietEnd,
            rejectionNote: blank(f.rejectionNote),
            notes: blank(f.notes),
          },
        }),
      "Registration saved.",
    );
    if (ok) await onSaved();
  }
  const steps = (Object.keys(STEP_LABEL) as Step[]).map((s) => (
    <option key={s} value={s}>
      {STEP_LABEL[s]}
    </option>
  ));
  return (
    <section className="pb-card pb-stack" aria-labelledby="texting-h" style={{ marginTop: 32 }}>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h2 id="texting-h" style={{ margin: 0 }}>
          Texting registration
        </h2>
        <span className={`pb-badge${status.ready ? "" : " pb-badge--warn"}`}>
          {STAGE[status.stage].label}
        </span>
      </div>
      <p className="pb-muted" style={{ margin: 0 }}>
        Carriers must approve the business (brand) and what it texts about (campaign) before any
        text goes out. Record each step here as it happens in{" "}
        {provider === "twilio" ? "Twilio" : "the provider"}. Texting turns on only when both are
        approved and a number is set.
      </p>
      {!status.module && (
        <Alert kind="info">Texting isn&apos;t part of this organization&apos;s plan.</Alert>
      )}
      <form className="pb-stack" onSubmit={save}>
        <div className="pb-grid">
          <Select label="Business (brand)" value={f.brandStatus} onChange={set("brandStatus")}>
            {steps}
          </Select>
          <Field label="Brand reference" value={f.brandRef} onChange={set("brandRef")} />
          <Select
            label="What it texts about (campaign)"
            value={f.campaignStatus}
            onChange={set("campaignStatus")}
          >
            {steps}
          </Select>
          <Field label="Campaign reference" value={f.campaignRef} onChange={set("campaignRef")} />
        </div>
        {reg && (
          <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
            {reg.brandSubmittedOn && `Brand submitted ${formatDay(reg.brandSubmittedOn)}. `}
            {reg.brandDecidedOn && `Brand decided ${formatDay(reg.brandDecidedOn)}. `}
            {reg.campaignSubmittedOn &&
              `Campaign submitted ${formatDay(reg.campaignSubmittedOn)}. `}
            {reg.campaignDecidedOn && `Campaign decided ${formatDay(reg.campaignDecidedOn)}.`}
          </p>
        )}
        <TextArea
          label="Use case"
          hint="What this organization texts people about, as told to the carriers."
          value={f.useCase}
          onChange={set("useCase")}
          rows={2}
        />
        <div className="pb-grid">
          <Field
            label="Sending number"
            hint="A US number, like (713) 555-0100."
            value={f.sendingNumber}
            onChange={set("sendingNumber")}
            inputMode="tel"
          />
          <Field
            label="Messaging service reference"
            value={f.messagingServiceRef}
            onChange={set("messagingServiceRef")}
          />
        </div>
        <Field
          label="How people get help"
          hint="Sent when someone texts HELP. Required once the campaign is approved."
          value={f.helpContact}
          onChange={set("helpContact")}
        />
        <div className="pb-grid">
          <Field
            label="Quiet hours start"
            type="time"
            value={f.quietStart}
            onChange={set("quietStart")}
          />
          <Field
            label="Quiet hours end"
            type="time"
            value={f.quietEnd}
            onChange={set("quietEnd")}
          />
        </div>
        <p className="pb-hint pb-muted" style={{ margin: 0 }}>
          No texts go out in quiet hours, in the organization&apos;s time zone. They wait until
          quiet hours end; reminders that would arrive too late are skipped.
        </p>
        {(f.brandStatus === "rejected" || f.campaignStatus === "rejected") && (
          <TextArea
            label="What the carrier said"
            value={f.rejectionNote}
            onChange={set("rejectionNote")}
            rows={2}
          />
        )}
        <TextArea label="Studio notes" value={f.notes} onChange={set("notes")} rows={2} />
        <Messages error={act.error} done={act.done} />
        <div>
          <button className="pb-button pb-button--accent" type="submit" disabled={act.busy}>
            Save registration
          </button>
        </div>
      </form>
    </section>
  );
}

function RecipesEditor({
  slug,
  recipes,
  onSaved,
}: {
  slug: string;
  recipes: Recipe[];
  onSaved: () => Promise<void>;
}) {
  return (
    <section className="pb-stack" aria-labelledby="recipes-h" style={{ marginTop: 32 }}>
      <h2 id="recipes-h" style={{ margin: 0 }}>
        Automations
      </h2>
      <p className="pb-muted" style={{ margin: 0 }}>
        Built-in recipes the studio switches on for this organization. Owners see what each one does
        and how often it ran.
      </p>
      {recipes.map((rc) => (
        <RecipeCard key={`${rc.key}-${rc.updatedAt}`} slug={slug} recipe={rc} onSaved={onSaved} />
      ))}
    </section>
  );
}

function RecipeCard({
  slug,
  recipe,
  onSaved,
}: {
  slug: string;
  recipe: Recipe;
  onSaved: () => Promise<void>;
}) {
  const [on, setOn] = useState(recipe.switchedOn);
  const [s, setS] = useState(recipe.settings);
  const act = useAction();
  const email = recipe.key === "inquiry_follow_up" || recipe.key === "case_feedback";
  async function save(e: FormEvent) {
    e.preventDefault();
    const settings: Recipe["settings"] = email
      ? { delayHours: Number(s.delayHours), subject: s.subject, message: s.message }
      : recipe.key === "registration_confirmation"
        ? { text: Boolean(s.text), note: s.note ?? "" }
        : { text: Boolean(s.text) };
    const ok = await act.run(
      () =>
        api(`/api/studio/orgs/${slug}/recipes/${recipe.key}`, {
          method: "PUT",
          body: { enabled: on, settings },
        }),
      "Saved.",
    );
    if (ok) await onSaved();
  }
  const id = `recipe-${recipe.key}`;
  return (
    <form className="pb-card pb-stack" onSubmit={save} aria-labelledby={id}>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h3 id={id} style={{ margin: 0 }}>
          {RECIPE[recipe.key].name}
        </h3>
        <span className={`pb-badge${recipe.enabled ? "" : " pb-badge--warn"}`}>
          {recipe.enabled ? "On" : recipe.available ? "Off" : "Not in plan"}
        </span>
      </div>
      <p className="pb-muted" style={{ margin: 0 }}>
        {RECIPE[recipe.key].what} Ran {recipe.sentLast30Days}{" "}
        {recipe.sentLast30Days === 1 ? "time" : "times"} in the last 30 days.
      </p>
      {!recipe.available && (
        <Alert kind="info">
          The organization&apos;s plan doesn&apos;t include this. You can set it up now; it runs
          once the plan does.
        </Alert>
      )}
      <Checkbox label="Switched on" checked={on} onChange={(e) => setOn(e.currentTarget.checked)} />
      {email ? (
        <>
          <Field
            label="Wait before sending (hours)"
            type="number"
            min={1}
            max={336}
            value={String(s.delayHours ?? 24)}
            onChange={(e) => setS({ ...s, delayHours: Number(e.currentTarget.value) })}
          />
          <Field
            label="Subject"
            value={s.subject ?? ""}
            onChange={(e) => setS({ ...s, subject: e.currentTarget.value })}
          />
          <TextArea
            label="Message"
            hint="{first_name} and {org_name} are filled in for each person."
            value={s.message ?? ""}
            onChange={(e) => setS({ ...s, message: e.currentTarget.value })}
            rows={4}
          />
        </>
      ) : (
        <>
          <Checkbox
            label="Also send by text, to people who said yes to texts"
            checked={Boolean(s.text)}
            onChange={(e) => setS({ ...s, text: e.currentTarget.checked })}
          />
          {recipe.key === "registration_confirmation" && (
            <TextArea
              label="Note in the confirmation email"
              hint="Optional, up to 500 characters. For example, what to bring."
              value={s.note ?? ""}
              onChange={(e) => setS({ ...s, note: e.currentTarget.value })}
              rows={2}
            />
          )}
        </>
      )}
      <Messages error={act.error} done={act.done} />
      <div>
        <button className="pb-button" type="submit" disabled={act.busy}>
          Save this automation
        </button>
      </div>
    </form>
  );
}
