/** Shapes the API returns, shared across dashboard pages. */

export interface ContactRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  contactType: string;
  isMinor: boolean;
  assignedTo: string | null;
  hasPortalAccess: boolean;
  tags?: { id: string; name: string }[];
}
export interface Assignee {
  id: string;
  name: string;
  role: string;
}

export interface Stage {
  id: string;
  key: string;
  name: string;
  portalLabel: string;
  category: "open" | "won" | "lost" | "closed";
  notifyContact: boolean;
}

export interface Pipeline {
  id: string;
  key: string;
  name: string;
  kind: string;
  isDefault: boolean;
  stages: Stage[];
}

export interface Item {
  id: string;
  number: number;
  ref: string;
  title: string;
  description: string | null;
  pipelineId: string;
  stageId: string;
  stageName: string;
  category: string;
  priority: "low" | "normal" | "high" | "urgent";
  valueCents: number | null;
  dueOn: string | null;
  assignedTo: string | null;
  assigneeName: string | null;
  contact: { id: string; name: string } | null;
  source: string;
  customFields: Record<string, unknown>;
  closedAt: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}
