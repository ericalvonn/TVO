import type { DiagnosticAnswer } from "@pb/db";
import type { RoadmapDraftInput, RoadmapFact } from "@pb/providers";
import { QUESTIONS } from "./profile.js";

/** What app.roadmap_inputs returns: no names, contact details, notes or files. */
export interface RoadmapInputs {
  subject: {
    kind: "lead" | "organization";
    orgType: "business" | "nonprofit";
    plan: string | null;
    modules: string[] | null;
  };
  diagnostic: {
    id: string;
    takenAt: string;
    answers: DiagnosticAnswer[];
    areaScores: Record<string, number>;
    barrierScores: Record<string, number>;
    overall: number;
  } | null;
  profile: Record<string, unknown> | null;
  activity: Record<string, number | boolean> | null;
  existing: { title: string; status: string }[];
  knowledge: { slug: string; title: string; summary: string; area: string | null }[];
}

const ACTIVITY_LABELS: Record<string, string> = {
  contacts: "People in your contact list",
  contactsAddedLast90Days: "People added in the last 90 days",
  openItems: "Open requests",
  itemsResolvedLast90Days: "Requests closed in the last 90 days",
  publishedForms: "Published website forms",
  submissionsLast90Days: "Form submissions in the last 90 days",
  bookableServices: "Services people can book online",
  appointmentsLast90Days: "Appointments in the last 90 days",
  calendarConnected: "Calendar connected",
  eventsLast90Days: "Events in the last 90 days",
  portalMembers: "People using the member portal",
  emailListSize: "People who agreed to marketing email",
  campaignsSentLast90Days: "Email campaigns sent in the last 90 days",
  openStudioRequests: "Open requests to the studio",
};

/** Workspace pages an "Assist me" button may open, by the module that turns each on. */
const PAGES: { href: string; label: string; module?: string }[] = [
  { href: "contacts", label: "Contacts" },
  { href: "items", label: "Requests" },
  { href: "onboarding", label: "Operating Profile" },
  { href: "diagnostic", label: "Diagnostic" },
  { href: "people", label: "People and roles" },
  { href: "settings", label: "Settings" },
  { href: "booking", label: "Booking setup", module: "booking" },
  { href: "events", label: "Events", module: "events" },
  { href: "campaigns", label: "Email", module: "email_campaigns" },
  { href: "inbox", label: "Inbox", module: "messaging" },
];

export function assistPaths(modules: string[] | null) {
  // A lead has no workspace yet; pages are offered as if on the plan they'd likely join.
  const on = modules ? new Set(modules) : null;
  return PAGES.filter((p) => !p.module || !on || on.has(p.module)).map(({ href, label }) => ({
    href,
    label,
  }));
}

function profileFacts(profile: Record<string, unknown>): RoadmapFact[] {
  const out: RoadmapFact[] = [];
  for (const q of QUESTIONS) {
    const v = profile[q.id];
    if (v === undefined || v === null || v === "") continue;
    const label = (x: unknown) => q.options?.find((o) => o.value === x)?.label ?? String(x);
    const value = Array.isArray(v)
      ? v.map(label).join(", ")
      : q.type === "text"
        ? String(v)
        : label(v);
    if (!value.trim()) continue;
    out.push({
      id: `profile.${q.id}`,
      label: q.prompt,
      value: value.slice(0, 500),
      source: "Operating Profile",
      freeText: q.type === "text",
    });
  }
  return out;
}

/** Facts with stable ids the draft can cite. */
export function buildDraftInput(inputs: RoadmapInputs): RoadmapDraftInput {
  const facts: RoadmapFact[] = [];
  inputs.diagnostic?.answers.forEach((a, i) =>
    facts.push({
      id: `diagnostic.${i + 1}`,
      label: a.prompt,
      value: a.label,
      source: "Diagnostic",
      area: a.area,
      barrier: a.barrier,
      score: a.score,
      max: a.max,
    }),
  );
  if (inputs.profile) facts.push(...profileFacts(inputs.profile));
  for (const [key, v] of Object.entries(inputs.activity ?? {})) {
    const label = ACTIVITY_LABELS[key];
    if (!label) continue;
    facts.push({
      id: `activity.${key}`,
      label,
      value: typeof v === "boolean" ? (v ? "Yes" : "No") : String(v),
      source: "Your workspace",
    });
  }
  return {
    orgType: inputs.subject.orgType,
    subject: inputs.subject.kind,
    overall: inputs.diagnostic?.overall ?? null,
    areaScores: inputs.diagnostic?.areaScores ?? {},
    barrierScores: inputs.diagnostic?.barrierScores ?? {},
    facts,
    knowledge: inputs.knowledge,
    assistPaths: assistPaths(
      inputs.subject.kind === "lead" ? null : (inputs.subject.modules ?? []),
    ),
    existing: inputs.existing,
  };
}

/** The promised reply time for a public lead, in plain words. */
export function dueText(dueOn: string): string {
  const d = new Date(`${dueOn}T12:00:00Z`);
  return d.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export const AREA_NAMES: Record<string, string> = {
  strategy: "Strategy & clarity",
  brand: "Brand & website",
  systems: "Systems & time",
  marketing: "Marketing & customers",
  proof: "Proof & credit",
};
