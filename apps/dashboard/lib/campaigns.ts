import type { Block } from "@/components/Messaging";

export type Audience =
  { kind: "all" } | { kind: "tags"; tagIds: string[] } | { kind: "segment"; segmentId: string };

export type CampaignStatus =
  "draft" | "pending_approval" | "scheduled" | "sending" | "sent" | "cancelled";

export interface Campaign {
  id: string;
  name: string;
  templateId: string | null;
  subject: string;
  preheader: string;
  blocks: Block[];
  audience: Audience;
  scheduledFor: string | null;
  /** A custom newsletter the studio designed: its words and look are the uploaded design. */
  newsletter: boolean;
  status: CampaignStatus;
  submittedAt: string | null;
  submittedBy: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  reviewNote: string | null;
  sendAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Quota {
  limit: number | null;
  used: number;
}

export interface AudienceSummary {
  total: number;
  reachable: number;
  noConsent: number;
  suppressed: number;
  noEmail: number;
}

export interface Results {
  audience: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
  failed: number;
  unsubscribed: number;
  waiting: number;
  skipped: { noConsent: number; suppressed: number; noEmail: number; duplicateEmail: number };
}

export const STATUS_LABEL: Record<CampaignStatus, string> = {
  draft: "Draft",
  pending_approval: "Waiting for the owner",
  scheduled: "Approved, scheduled",
  sending: "Sending",
  sent: "Sent",
  cancelled: "Cancelled",
};

export const quotaText = (q: Quota) =>
  q.limit === null
    ? `${q.used} sent or scheduled this month`
    : `${q.used} of ${q.limit} campaign${q.limit === 1 ? "" : "s"} used this month`;

export const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
