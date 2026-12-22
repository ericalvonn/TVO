export interface Score {
  key: string;
  name: string;
  score: number;
}
export interface Results {
  overall: number;
  areas: Score[];
  barriers: Score[];
  focus: Score;
  strongest: Score;
  holdingBack: Score;
}
export interface Evidence {
  label: string;
  value: string;
  source: string;
}
export interface RoadmapItem {
  id: string;
  title: string;
  why: string;
  evidence: Evidence[];
  area: string | null;
  areaName: string | null;
  barrier: string | null;
  lifecycleStage: string | null;
  suggestedMode: "guide" | "assist" | "handle";
  knowledgeSlug: string | null;
  assistHref: string | null;
  position: number;
  status: "draft" | "approved" | "in_progress" | "done" | "dismissed";
  approvedAt: string | null;
  completedAt: string | null;
  draftedBy?: "ai" | "studio";
  model?: string | null;
  createdAt?: string;
}
export interface Task {
  id: string;
  roadmapItemId: string | null;
  title: string;
  detail: string;
  kind: string;
  mode: string | null;
  suggestedMode: string;
  performer: string;
  status: "open" | "done" | "dismissed";
  knowledgeSlug: string | null;
  assistHref: string | null;
  serviceRequest: { id: string; status: string | null } | null;
  dueOn: string | null;
}
export interface Knowledge {
  slug: string;
  title: string;
  summary: string;
  body: string;
  minutes: number;
}
export interface Question {
  id: string;
  position: number;
  area: string;
  prompt: string;
  help: string;
  options: { value: string; label: string }[];
}
export interface DiagnosticAnswer {
  prompt: string;
  answer: string;
  area: string;
  barrier: string;
  score: number;
  max: number;
}
export interface Diagnostic {
  id: string;
  source: string;
  takenAt: string;
  answers: DiagnosticAnswer[];
  results: Results;
}
export interface DraftState {
  available: boolean;
  by: string | null;
  pending: boolean;
  lastError: string | null;
  lastDraftedAt: string | null;
}

export const AREA_NAMES: Record<string, string> = {
  strategy: "Strategy & clarity",
  brand: "Brand & website",
  systems: "Systems & time",
  marketing: "Marketing & customers",
  proof: "Proof & credit",
};
export const BARRIER_NAMES: Record<string, string> = {
  knowledge: "Knowing what to do",
  time: "Time",
  capability: "Skills and tools",
  resources: "Money and materials",
  clarity: "A clear direction",
};
export const MODE_NAMES: Record<string, string> = {
  guide: "Guide me",
  assist: "Assist me",
  handle: "Handle it for me",
};
export const STATUS_NAMES: Record<string, string> = {
  draft: "Draft",
  approved: "To do",
  in_progress: "In progress",
  done: "Done",
  dismissed: "Set aside",
};
