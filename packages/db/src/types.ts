import type { ColumnType, Generated } from "kysely";

/** Kysely table types for the schema. Keep in step with migrations/. */

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type Json<T> = ColumnType<T, T | string | undefined, T | string>;

export type OrgType = "nonprofit" | "business" | "studio";
export type MemberRole = "owner" | "manager" | "staff" | "volunteer" | "member";
export type MembershipStatus = "invited" | "active" | "removed";
export type OrgStatus = "onboarding" | "active" | "paused" | "archived";

export const MEMBER_ROLES: readonly MemberRole[] = [
  "owner",
  "manager",
  "staff",
  "volunteer",
  "member",
];
export const WORKSPACE_ROLES: readonly MemberRole[] = ["owner", "manager", "staff", "volunteer"];

export interface PlansTable {
  code: string;
  name: string;
  monthly_price_cents: number;
  price_is_minimum: Generated<boolean>;
  studio_minutes: number;
  website_pages: Generated<number>;
  includes_platform: Generated<boolean>;
  modules: ColumnType<string[], string[] | undefined, string[]>;
  limits: Json<Record<string, number>>;
  sort_order: Generated<number>;
  active: Generated<boolean>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface OrganizationsTable {
  id: Generated<string>;
  slug: string;
  name: string;
  type: OrgType;
  timezone: Generated<string>;
  plan_code: string | null;
  module_overrides: Json<Record<string, boolean>>;
  limit_overrides: Json<Record<string, number>>;
  branding: Json<Record<string, unknown>>;
  labels: Json<Record<string, string>>;
  settings: Json<Record<string, unknown>>;
  status: Generated<OrgStatus>;
  launched_at: Date | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface UsersTable {
  id: Generated<string>;
  email: string;
  name: Generated<string>;
  email_verified: Generated<boolean>;
  image: string | null;
  platform_role: "studio_admin" | null;
  two_factor_enabled: Generated<boolean>;
  disabled_at: Date | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface MembershipsTable {
  id: Generated<string>;
  org_id: string;
  user_id: string;
  role: MemberRole;
  status: Generated<MembershipStatus>;
  invited_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface SupportSessionsTable {
  id: Generated<string>;
  org_id: string;
  admin_user_id: string;
  reason: string;
  started_at: Timestamp;
  expires_at: Timestamp;
  ended_at: Date | null;
}

export interface AuditLogTable {
  id: Generated<string>;
  org_id: string | null;
  actor_user_id: string | null;
  actor_kind: "user" | "studio_admin" | "system" | "automation";
  action: string;
  target_table: string | null;
  target_id: string | null;
  reason: string | null;
  support_session_id: string | null;
  metadata: Json<Record<string, unknown>>;
  ip: string | null;
  user_agent: string | null;
  created_at: Timestamp;
}

// ---------------------------------------------------------------- Phase 1

type G<T> = Generated<T>;
type JsonObj = Json<Record<string, unknown>>;

export interface OperatingProfilesTable {
  org_id: string;
  answers: JsonObj;
  current_step: string | null;
  completed_at: Date | null;
  applied_at: Date | null;
  updated_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ContactsTable {
  id: G<string>;
  org_id: string;
  kind: G<"person" | "organization">;
  contact_type: G<string>;
  first_name: G<string>;
  last_name: G<string>;
  organization_name: G<string>;
  email: string | null;
  phone: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  region: string | null;
  postal_code: string | null;
  preferred_language: string | null;
  is_minor: G<boolean>;
  custom_fields: JsonObj;
  assigned_to: string | null;
  portal_user_id: ColumnType<string | null, never, never>;
  source: G<"manual" | "form" | "import" | "portal">;
  merged_into: ColumnType<string | null, never, never>;
  archived_at: Date | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ContactRelationshipsTable {
  id: G<string>;
  org_id: string;
  contact_id: string;
  related_contact_id: string;
  kind: "guardian" | "household" | "emergency_contact" | "other";
  note: string | null;
  created_by: string | null;
  created_at: Timestamp;
}

export interface TagsTable {
  id: G<string>;
  org_id: string;
  name: string;
  created_at: Timestamp;
}

export interface ContactTagsTable {
  org_id: string;
  contact_id: string;
  tag_id: string;
  created_at: Timestamp;
}

export interface CustomFieldsTable {
  id: G<string>;
  org_id: string;
  entity: "contact" | "item";
  key: string;
  label: string;
  field_type: "text" | "long_text" | "number" | "date" | "select" | "checkbox";
  options: ColumnType<string[], string[] | undefined, string[]>;
  sort_order: G<number>;
  archived_at: Date | null;
  created_at: Timestamp;
}

export interface SavedSegmentsTable {
  id: G<string>;
  org_id: string;
  owner_user_id: string;
  entity: G<"contact" | "item">;
  name: string;
  filters: JsonObj;
  shared: G<boolean>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface PipelinesTable {
  id: G<string>;
  org_id: string;
  key: string;
  name: string;
  kind: "case" | "sales" | "job";
  is_default: G<boolean>;
  archived_at: Date | null;
  created_at: Timestamp;
}

export interface StagesTable {
  id: G<string>;
  org_id: string;
  pipeline_id: string;
  key: string;
  name: string;
  portal_label: string;
  category: G<"open" | "won" | "lost" | "closed">;
  notify_contact: G<boolean>;
  sort_order: G<number>;
  created_at: Timestamp;
}

export interface ItemsTable {
  id: G<string>;
  org_id: string;
  number: ColumnType<number, never, never>;
  pipeline_id: string;
  stage_id: string;
  title: string;
  description: string | null;
  contact_id: string | null;
  assigned_to: string | null;
  priority: G<"low" | "normal" | "high" | "urgent">;
  value_cents: number | null;
  due_on: ColumnType<string | null, string | null | undefined, string | null>;
  custom_fields: JsonObj;
  source: G<"manual" | "form" | "import" | "portal">;
  stage_changed_at: ColumnType<Date, never, never>;
  closed_at: ColumnType<Date | null, never, never>;
  archived_at: Date | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export type ActivityKind =
  "note" | "status_change" | "email" | "submission" | "system" | "merge" | "file";

export interface ActivitiesTable {
  id: G<string>;
  org_id: string;
  contact_id: string | null;
  item_id: string | null;
  kind: ActivityKind;
  visibility: G<"internal" | "shared">;
  sensitive: G<boolean>;
  body: G<string>;
  metadata: JsonObj;
  created_by: string | null;
  created_at: Timestamp;
}

export interface FormsTable {
  id: G<string>;
  org_id: string;
  slug: string;
  title: string;
  intro: G<string>;
  submit_label: G<string>;
  success_message: G<string>;
  status: G<"draft" | "published" | "archived">;
  creates_item: G<boolean>;
  pipeline_id: string | null;
  contact_type: G<string>;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export type FormFieldType =
  | "text"
  | "long_text"
  | "email"
  | "phone"
  | "number"
  | "date"
  | "select"
  | "multi_select"
  | "checkbox"
  | "consent";

export interface FormFieldsTable {
  id: G<string>;
  org_id: string;
  form_id: string;
  key: string;
  label: string;
  help: G<string>;
  field_type: FormFieldType;
  maps_to: string | null;
  consent_channel: "email" | "sms" | null;
  required: G<boolean>;
  options: ColumnType<string[], string[] | undefined, string[]>;
  show_if: Json<{ field: string; equals: unknown } | null>;
  sort_order: G<number>;
}

export interface SubmissionsTable {
  id: G<string>;
  org_id: string;
  form_id: string;
  contact_id: string | null;
  item_id: string | null;
  answers: JsonObj;
  consents: Json<
    { channel: "email" | "sms"; wording: string; granted: boolean; at: string; field: string }[]
  >;
  submitted_by_user_id: string | null;
  created_at: Timestamp;
}

export interface FilesTable {
  id: string;
  org_id: string;
  storage_key: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  contact_id: string | null;
  item_id: string | null;
  visibility: G<"internal" | "shared">;
  uploaded_by: string | null;
  deleted_at: Date | null;
  created_at: Timestamp;
}

export type ServiceRequestStatus =
  | "requested"
  | "awaiting_approval"
  | "approved"
  | "in_progress"
  | "done"
  | "declined"
  | "cancelled";

export interface ServiceRequestsTable {
  id: G<string>;
  org_id: string;
  title: string;
  details: G<string>;
  status: ColumnType<ServiceRequestStatus, never, never>;
  requested_by: string | null;
  estimate_minutes: ColumnType<number | null, never, never>;
  scope_note: ColumnType<string | null, never, never>;
  estimated_overage_minutes: ColumnType<number, never, never>;
  overage_rate_cents_per_hour: ColumnType<number | null, never, never>;
  approved_overage_minutes: ColumnType<number, never, never>;
  approval_kind: ColumnType<string | null, never, never>;
  approval_text: ColumnType<string | null, never, never>;
  approved_by: ColumnType<string | null, never, never>;
  approved_at: ColumnType<Date | null, never, never>;
  closed_reason: ColumnType<string | null, never, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface StudioTimeEntriesTable {
  id: G<string>;
  org_id: string;
  service_request_id: string | null;
  work_date: ColumnType<string, never, never>;
  minutes: number;
  category: "onboarding" | "plan";
  allowance_minutes: number;
  overage_minutes: number;
  period_start: string | null;
  description: string;
  created_by: string | null;
  voided_at: Date | null;
  void_reason: string | null;
  created_at: Timestamp;
}

export interface Database {
  plans: PlansTable;
  organizations: OrganizationsTable;
  users: UsersTable;
  memberships: MembershipsTable;
  support_sessions: SupportSessionsTable;
  audit_log: AuditLogTable;
  operating_profiles: OperatingProfilesTable;
  contacts: ContactsTable;
  contact_relationships: ContactRelationshipsTable;
  tags: TagsTable;
  contact_tags: ContactTagsTable;
  custom_fields: CustomFieldsTable;
  saved_segments: SavedSegmentsTable;
  pipelines: PipelinesTable;
  stages: StagesTable;
  items: ItemsTable;
  activities: ActivitiesTable;
  forms: FormsTable;
  form_fields: FormFieldsTable;
  submissions: SubmissionsTable;
  files: FilesTable;
  service_requests: ServiceRequestsTable;
  studio_time_entries: StudioTimeEntriesTable;
}
