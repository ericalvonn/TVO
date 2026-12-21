/** Shapes returned by the Proof Room API (apps/api/src/routes/proof.ts). */

export interface EvidenceLink {
  id: string;
  targetType: "pipeline" | "event" | "service" | "form";
  targetId: string;
  name: string;
}

export interface Evidence {
  id: string;
  kind: string;
  kindName: string;
  title: string;
  description: string;
  value: number | null;
  unit: string;
  figure: string | null;
  occurredOn: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  when: string | null;
  source: string;
  enteredSource: string;
  autoMetric: string | null;
  autoMetricName: string | null;
  autoValue: number | null;
  howCounted: string | null;
  valueEdited: boolean;
  refreshedAt: string | null;
  program: string;
  verified: boolean;
  verifiedAt: string | null;
  expiresOn: string | null;
  expiry: "soon" | "expired" | null;
  file: { id: string; filename: string } | null;
  links: EvidenceLink[];
  archived: boolean;
  updatedAt: string;
}

export interface Overview {
  modules: { vault: boolean; credit: boolean; portfolios: boolean; handle: boolean };
  canEdit: boolean;
  canApprove: boolean;
  support: boolean;
  drafting: boolean;
  counts: { evidence: number; verified: number; counted: number };
  expiring: { id: string; title: string; expiresOn: string; expiry: "soon" | "expired" }[];
  applications: {
    id: string;
    title: string;
    funder: string;
    kind: string;
    dueOn: string | null;
    status: string;
    questions: number;
    approved: number;
    overdue: boolean;
  }[];
}

export interface Statement {
  text: string;
  evidenceIds: string[];
}

export interface Requirement {
  id: string;
  position: number;
  text: string;
  note: string;
  notApplicable: boolean;
  evidenceIds: string[];
  status: "ready" | "expiring" | "expired" | "missing" | "not_applicable";
  suggestions: string[];
}

export interface Answer {
  id: string;
  position: number;
  question: string;
  wordLimit: number | null;
  statements: Statement[];
  words: number;
  overLimit: boolean;
  uncited: number;
  status: "draft" | "approved";
  mode: "guide" | "assist" | "handle" | null;
  draftedBy: "ai" | "person" | "studio" | null;
  model: string | null;
  draftNote: string;
  approvedAt: string | null;
  approvedBy: string | null;
  drafting: { pending: boolean; lastError: string | null } | null;
  suggestions: string[];
}

export interface ApplicationDetail {
  application: {
    id: string;
    title: string;
    funder: string;
    kind: string;
    dueOn: string | null;
    status: string;
    notes: string;
    handled: { serviceRequestId: string; status: string | null } | null;
  };
  requirements: Requirement[];
  responses: Answer[];
  evidence: Evidence[];
  summary: { ready: number; total: number; approved: number; questions: number };
  canEdit: boolean;
  canApprove: boolean;
  canHandle: boolean;
  drafting: boolean;
}

export interface PortfolioSummary {
  id: string;
  title: string;
  purpose: string;
  purposeName: string;
  audience: string;
  items: number;
  updatedAt: string;
}

export interface Portfolio {
  id: string;
  title: string;
  purpose: string;
  purposeName: string;
  audience: string;
  summary: string;
  archived: boolean;
  updatedAt: string;
  items: { id: string; position: number; note: string; evidence: Evidence }[];
}

export interface Tradeline {
  id: string;
  vendor: string;
  kind: string;
  reportsTo: ("dnb" | "experian" | "equifax")[];
  terms: string;
  creditLimitCents: number | null;
  openedOn: string | null;
  status: "applied" | "open" | "closed";
  paymentsOnTime: number;
  paymentsLate: number;
  lastReportedOn: string | null;
  notes: string;
}

export interface CreditProfile {
  dunsNumber: string | null;
  dunsStatus: "none" | "applied" | "assigned";
  dnbFile: "unknown" | "none" | "open";
  experianFile: "unknown" | "none" | "open";
  equifaxFile: "unknown" | "none" | "open";
  paydex: number | null;
  paydexOn: string | null;
  intelliscore: number | null;
  intelliscoreOn: string | null;
  equifaxScore: number | null;
  equifaxScoreOn: string | null;
  lastReviewedOn: string | null;
  nextReviewOn: string | null;
  notes: string;
  updatedAt: string | null;
}

export interface Credit {
  profile: CreditProfile;
  tradelines: Tradeline[];
  progress: {
    dnbTradelines: number;
    dnbSuppliers: number;
    goalTradelines: number;
    goalSuppliers: number;
    ready: boolean;
    nextSteps: string[];
  };
  canEdit: boolean;
}

export const KIND_NAMES: Record<string, string> = {
  outcome: "Outcome",
  metric: "Figure",
  document: "Document",
  certification: "Certification",
  license: "License or permit",
  insurance: "Insurance",
  testimonial: "Testimonial",
  case_study: "Case study",
  photo: "Photo",
};

export const METRIC_NAMES: Record<string, string> = {
  cases_resolved: "Cases resolved",
  people_served: "People served",
  event_attendance: "Event attendance",
  appointments_kept: "Appointments kept",
};

export const REQUIREMENT_STATUS: Record<Requirement["status"], { label: string; cls: string }> = {
  ready: { label: "Ready", cls: "pb-badge pb-badge--shared" },
  expiring: { label: "Expires before it's due", cls: "pb-badge pb-badge--warn" },
  expired: { label: "Expired", cls: "pb-badge pb-badge--sensitive" },
  missing: { label: "Missing", cls: "pb-badge pb-badge--sensitive" },
  not_applicable: { label: "Not needed", cls: "pb-badge" },
};

export const APPLICATION_STATUS: Record<string, string> = {
  open: "Open",
  submitted: "Submitted",
  awarded: "Awarded",
  declined: "Declined",
  withdrawn: "Withdrawn",
};

export const PURPOSES: Record<string, string> = {
  funding: "Funding portfolio",
  capability: "Capability statement",
  bid: "Bid package",
  other: "Something else",
};
