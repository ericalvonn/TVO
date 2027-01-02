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
  /** No public price; the studio quotes it (Partner). */
  price_is_quote: Generated<boolean>;
  annual_discount_percent: ColumnType<string, string | undefined, string>;
  overage_cents_per_hour: Generated<number>;
  allowed_terms: ColumnType<string[], string[] | undefined, string[]>;
  website_value_cents: Generated<number>;
  setup_fee_cents: Generated<number>;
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
  source: G<"manual" | "form" | "import" | "portal" | "booking" | "event" | "newsletter">;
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
  consent_purpose: G<ConsentPurpose>;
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
  organization_product_id: ColumnType<string | null, never, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface StudioTimeEntriesTable {
  id: G<string>;
  org_id: string;
  service_request_id: string | null;
  work_date: ColumnType<string, never, never>;
  minutes: number;
  category: "onboarding" | "plan" | "product";
  allowance_minutes: number;
  overage_minutes: number;
  period_start: string | null;
  description: string;
  created_by: string | null;
  voided_at: Date | null;
  void_reason: string | null;
  organization_product_id: string | null;
  created_at: Timestamp;
}

export type LocationType = "in_person" | "video" | "phone" | "travel";
export type AppointmentStatus = "booked" | "cancelled" | "completed" | "no_show";
export type EventAudience = "youth" | "adults" | "all";
export type EventStatus = "draft" | "published" | "cancelled";
export type SeatStatus = "confirmed" | "waitlisted" | "cancelled";
/** Rows made only by permission-checked functions: never inserted or updated directly. */
type ReadOnly<T> = ColumnType<T, never, never>;

export interface ServicesTable {
  id: G<string>;
  org_id: string;
  slug: string;
  name: string;
  description: G<string>;
  duration_minutes: number;
  buffer_before_minutes: G<number>;
  buffer_after_minutes: G<number>;
  travel_minutes: G<number>;
  price_cents: number | null;
  location_type: G<LocationType>;
  location_details: G<string>;
  min_notice_minutes: G<number>;
  max_days_ahead: G<number>;
  slot_step_minutes: G<number>;
  is_public: G<boolean>;
  status: G<"active" | "archived">;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ServiceStaffTable {
  org_id: string;
  service_id: string;
  user_id: string;
  created_at: Timestamp;
}

export interface AvailabilityRulesTable {
  id: G<string>;
  org_id: string;
  user_id: string;
  weekday: number;
  start_time: string;
  end_time: string;
  created_at: Timestamp;
}

export interface SitesTable {
  org_id: string;
  url: string;
  is_on: G<boolean>;
  staff_can_suggest: ReadOnly<boolean>;
  notice: ReadOnly<Record<string, unknown> | null>;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface SitePagesTable {
  id: G<string>;
  org_id: string;
  path: string;
  title: string;
  source: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface SiteFieldsTable {
  id: G<string>;
  org_id: string;
  page_id: string;
  key: string;
  kind: "words" | "button" | "photo" | "gallery";
  label: string;
  spot: number | null;
  position: G<number>;
  original: ColumnType<Record<string, unknown>, string, string>;
  live: ReadOnly<Record<string, unknown> | null>;
  created_at: Timestamp;
}

export interface SiteChangesTable {
  id: ReadOnly<string>;
  org_id: ReadOnly<string>;
  page_id: ReadOnly<string | null>;
  what: ReadOnly<string>;
  status: ReadOnly<"waiting" | "published" | "declined">;
  edits: ReadOnly<unknown[]>;
  note: ReadOnly<string>;
  undid: ReadOnly<string | null>;
  created_by: ReadOnly<string | null>;
  created_at: ReadOnly<Date>;
  decided_by: ReadOnly<string | null>;
  decided_at: ReadOnly<Date | null>;
}

export interface SitePhotosTable {
  id: G<string>;
  org_id: string;
  name: string;
  content_type: string;
  bytes: number;
  storage_key: string;
  is_public: ReadOnly<boolean>;
  created_by: string | null;
  created_at: Timestamp;
}

export interface NewslettersTable {
  id: G<string>;
  org_id: string;
  issue: string;
  brief: ColumnType<Record<string, unknown>, string, string>;
  status: ReadOnly<"writing" | "requested" | "ready">;
  sent_in_by: ReadOnly<string | null>;
  sent_in_at: ReadOnly<Date | null>;
  subject: ReadOnly<string>;
  preheader: ReadOnly<string>;
  html: ReadOnly<string | null>;
  plain: ReadOnly<string>;
  checks: ReadOnly<unknown[]>;
  uploaded_by: ReadOnly<string | null>;
  uploaded_at: ReadOnly<Date | null>;
  delivered_at: ReadOnly<Date | null>;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface NewsletterFilesTable {
  id: G<string>;
  org_id: string;
  newsletter_id: string;
  role: "brief" | "picture";
  name: string;
  content_type: string;
  bytes: number;
  storage_key: string;
  created_by: string | null;
  created_at: Timestamp;
}

export interface MoneyEntriesTable {
  id: G<string>;
  org_id: string;
  kind: "expense" | "income";
  status: G<"draft" | "saved">;
  what: G<string>;
  amount_cents: number | null;
  on_date: ColumnType<string | null, string | null | undefined, string | null>;
  category: G<string>;
  note: G<string>;
  receipt_key: string | null;
  receipt_name: string | null;
  receipt_type: string | null;
  reading: G<"off" | "waiting" | "read" | "failed">;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TaxSettingsTable {
  org_id: string;
  federal_rate: ColumnType<string, number | undefined, number>;
  state_rate: ColumnType<string, number | undefined, number>;
  sales_rate: ColumnType<string, number | undefined, number>;
  taxable_share: G<number>;
  updated_at: Timestamp;
}

export interface TaxEntriesTable {
  id: G<string>;
  org_id: string;
  kind: "set_aside" | "paid";
  tax: G<"federal" | "state" | "sales">;
  period: string;
  amount_cents: number;
  on_date: ColumnType<string, string, string>;
  note: G<string>;
  created_by: string | null;
  created_at: Timestamp;
}

export interface CalendarEntriesTable {
  id: G<string>;
  org_id: string;
  kind: "bill" | "other";
  title: string;
  on_date: ColumnType<string, string, string>;
  start_time: string | null;
  end_time: string | null;
  note: G<string>;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface BlackoutDatesTable {
  id: G<string>;
  org_id: string;
  user_id: string | null;
  starts_on: ColumnType<string, string, string>;
  ends_on: ColumnType<string, string, string>;
  reason: G<string>;
  created_by: string | null;
  created_at: Timestamp;
}

/** tokens_encrypted and sync_cursor are not readable by the API role. */
export interface CalendarConnectionsTable {
  id: ReadOnly<string>;
  org_id: ReadOnly<string>;
  user_id: ReadOnly<string>;
  provider: ReadOnly<"google" | "microsoft" | "memory">;
  account_email: ReadOnly<string | null>;
  calendar_id: ReadOnly<string>;
  status: ReadOnly<"connected" | "error">;
  last_synced_at: ReadOnly<Date | null>;
  last_error: ReadOnly<string | null>;
  created_at: ReadOnly<Date>;
  updated_at: ReadOnly<Date>;
}

export interface CalendarBusyBlocksTable {
  id: ReadOnly<string>;
  org_id: ReadOnly<string>;
  user_id: ReadOnly<string>;
  connection_id: ReadOnly<string>;
  starts_at: ReadOnly<Date>;
  ends_at: ReadOnly<Date>;
}

/** The manage token's hash and ciphertext are not readable by the API role. */
export interface AppointmentsTable {
  id: ReadOnly<string>;
  org_id: ReadOnly<string>;
  service_id: ReadOnly<string>;
  staff_user_id: ReadOnly<string>;
  contact_id: ReadOnly<string>;
  starts_at: ReadOnly<Date>;
  ends_at: ReadOnly<Date>;
  timezone: ReadOnly<string>;
  status: ReadOnly<AppointmentStatus>;
  location: ReadOnly<string>;
  notes: ReadOnly<string>;
  source: ReadOnly<"widget" | "portal" | "staff">;
  reschedule_count: ReadOnly<number>;
  cancelled_at: ReadOnly<Date | null>;
  cancelled_by: ReadOnly<"client" | "staff" | null>;
  cancel_reason: ReadOnly<string | null>;
  calendar_event_id: ReadOnly<string | null>;
  created_by: ReadOnly<string | null>;
  created_at: ReadOnly<Date>;
  updated_at: ReadOnly<Date>;
}

export interface EventsTable {
  id: G<string>;
  org_id: string;
  slug: ColumnType<string, string, never>;
  title: string;
  description: G<string>;
  starts_at: Timestamp;
  ends_at: Timestamp;
  timezone: ColumnType<string, string, never>;
  location: G<string>;
  capacity: number | null;
  waitlist_enabled: G<boolean>;
  audience: G<EventAudience>;
  min_age: number | null;
  max_age: number | null;
  price_cents: number | null;
  collect_medical_notes: G<boolean>;
  collect_pickup: G<boolean>;
  status: G<EventStatus>;
  registration_closes_at: Date | string | null;
  created_by: string | null;
  created_at: ColumnType<Date, never, never>;
  updated_at: ColumnType<Date, never, never>;
}

export interface RegistrationsTable {
  id: ReadOnly<string>;
  org_id: ReadOnly<string>;
  event_id: ReadOnly<string>;
  registrant_contact_id: ReadOnly<string>;
  status: ReadOnly<SeatStatus>;
  pickup_name: ReadOnly<string | null>;
  pickup_phone: ReadOnly<string | null>;
  guardian_attested_at: ReadOnly<Date | null>;
  payment_status: ReadOnly<"not_required" | "due" | "paid" | "waived">;
  source: ReadOnly<"widget" | "portal" | "staff">;
  cancelled_at: ReadOnly<Date | null>;
  created_at: ReadOnly<Date>;
  updated_at: ReadOnly<Date>;
}

export interface EventParticipantsTable {
  id: ReadOnly<string>;
  org_id: ReadOnly<string>;
  event_id: ReadOnly<string>;
  registration_id: ReadOnly<string>;
  contact_id: ReadOnly<string>;
  age_or_grade: ReadOnly<string | null>;
  medical_notes: ReadOnly<string | null>;
  status: ReadOnly<SeatStatus>;
  checked_in_at: ReadOnly<Date | null>;
  checked_in_by: ReadOnly<string | null>;
  created_at: ReadOnly<Date>;
  updated_at: ReadOnly<Date>;
}

// Phase 3: communication.

export type ConsentPurpose = "service" | "marketing";
export type ConsentStatus = "granted" | "revoked" | "pending";
export type ConsentSource =
  | "form"
  | "booking"
  | "event"
  | "newsletter"
  | "portal"
  | "manual"
  | "import"
  | "unsubscribe"
  | "complaint"
  | "backfill";
export type CampaignStatus =
  "draft" | "pending_approval" | "scheduled" | "sending" | "sent" | "cancelled";
export type CampaignSendStatus =
  "queued" | "sending" | "sent" | "delivered" | "bounced" | "complained" | "failed" | "skipped";
export type SkipReason = "no_consent" | "suppressed" | "no_email" | "duplicate_email";
export type EmailBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "button"; text: string; url: string }
  | { type: "divider" };
export type Audience =
  { kind: "all" } | { kind: "tags"; tagIds: string[] } | { kind: "segment"; segmentId: string };

export interface ConsentsTable {
  id: G<string>;
  org_id: string;
  contact_id: string;
  channel: "email" | "sms";
  purpose: ConsentPurpose;
  status: ConsentStatus;
  wording: string;
  source: ConsentSource;
  source_ref: string | null;
  address: string | null;
  confirm_token_hash: string | null;
  recorded_by: string | null;
  created_at: Timestamp;
}

export interface EmailSuppressionsTable {
  id: G<string>;
  org_id: string;
  email: string;
  reason: "bounce" | "complaint";
  detail: string | null;
  created_at: Timestamp;
}

export interface EmailEventsTable {
  id: ColumnType<string, never, never>;
  org_id: string | null;
  provider: string;
  provider_event_id: string;
  provider_message_id: string | null;
  type: string;
  detail: string | null;
  campaign_send_id: string | null;
  message_id: string | null;
  occurred_at: Timestamp;
  created_at: Timestamp;
}

export interface TemplatesTable {
  id: G<string>;
  org_id: string;
  name: string;
  channel: G<"email" | "sms">;
  subject: G<string>;
  preheader: G<string>;
  blocks: Json<EmailBlock[]>;
  /** Saved texts only. */
  sms_body: string | null;
  archived_at: Date | string | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface CampaignsTable {
  newsletter_id: ReadOnly<string | null>;
  id: G<string>;
  org_id: string;
  name: string;
  template_id: string | null;
  subject: G<string>;
  preheader: G<string>;
  blocks: Json<EmailBlock[]>;
  audience: Json<Audience>;
  scheduled_for: Date | string | null;
  status: G<CampaignStatus>;
  submitted_by: string | null;
  submitted_at: Date | string | null;
  approved_by: string | null;
  approved_at: Date | string | null;
  review_note: string | null;
  send_at: Date | string | null;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  cancelled_at: Date | string | null;
  created_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface CampaignSendsTable {
  id: G<string>;
  org_id: string;
  campaign_id: string;
  contact_id: string;
  email: string | null;
  status: G<CampaignSendStatus>;
  skip_reason: SkipReason | null;
  provider_message_id: string | null;
  unsubscribe_token_hash: string | null;
  error: string | null;
  sent_at: Date | string | null;
  opened_at: Date | string | null;
  clicked_at: Date | string | null;
  unsubscribed_at: Date | string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface MessageThreadsTable {
  id: G<string>;
  org_id: string;
  contact_id: string;
  reply_key: G<string>;
  last_message_at: Date | string | null;
  created_at: Timestamp;
}

export interface MessagesTable {
  id: G<string>;
  org_id: string;
  thread_id: string;
  direction: "outbound" | "inbound";
  channel: "email" | "portal" | "sms";
  subject: string | null;
  body_text: string;
  author_user_id: string | null;
  from_email: string | null;
  sender_verified: G<boolean>;
  status: "queued" | "sent" | "delivered" | "bounced" | "failed" | "received";
  provider_message_id: string | null;
  error: string | null;
  read_at: Date | string | null;
  /** The built-in recipe that sent it, if one did. */
  automation: Ro<RecipeKey | null>;
  created_at: Timestamp;
}

// --- Phase 4: diagnostic, leads, roadmap, tasks, guidance ---

export type DiagnosticArea = "strategy" | "brand" | "systems" | "marketing" | "proof";
export type Barrier = "knowledge" | "time" | "capability" | "resources" | "clarity";
export type LifecycleStage = "start" | "steady" | "grow" | "scale";
export type TaskMode = "guide" | "assist" | "handle";
export type RoadmapStatus = "draft" | "approved" | "in_progress" | "done" | "dismissed";
export type LeadStatus = "new" | "contacted" | "converted" | "closed";

export const DIAGNOSTIC_AREAS: readonly DiagnosticArea[] = [
  "strategy",
  "brand",
  "systems",
  "marketing",
  "proof",
];
export const BARRIERS: readonly Barrier[] = [
  "knowledge",
  "time",
  "capability",
  "resources",
  "clarity",
];

export interface DiagnosticOption {
  value: string;
  label: string;
  labelNonprofit?: string;
  score: number;
}

export interface DiagnosticAnswer {
  questionId: string;
  version: number;
  area: DiagnosticArea;
  barrier: Barrier;
  prompt: string;
  value: string;
  label: string;
  score: number;
  max: number;
}

export interface Evidence {
  label: string;
  value: string;
  source: string;
}

export interface DiagnosticQuestionsTable {
  id: G<string>;
  position: number;
  area: DiagnosticArea;
  barrier: Barrier;
  prompt: string;
  prompt_nonprofit: string | null;
  help: G<string>;
  options: Json<DiagnosticOption[]>;
  active: G<boolean>;
  version: ColumnType<number, never, never>;
  updated_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface LeadsTable {
  id: G<string>;
  name: ColumnType<string, never, never>;
  email: ColumnType<string, never, never>;
  business_name: ColumnType<string, never, never>;
  org_type: ColumnType<"business" | "nonprofit", never, never>;
  consent_wording: ColumnType<string, never, never>;
  consented_at: ColumnType<Date, never, never>;
  status: ColumnType<LeadStatus, never, LeadStatus>;
  roadmap_due_on: ColumnType<string, never, never>;
  roadmap_sent_at: ColumnType<Date | null, never, never>;
  studio_note: ColumnType<string, never, string>;
  closed_reason: ColumnType<string | null, never, string | null>;
  converted_org_id: ColumnType<string | null, never, never>;
  converted_at: ColumnType<Date | null, never, never>;
  created_at: ColumnType<Date, never, never>;
  updated_at: ColumnType<Date, never, never>;
}

export interface DiagnosticsTable {
  id: ColumnType<string, never, never>;
  org_id: ColumnType<string | null, never, never>;
  lead_id: ColumnType<string | null, never, never>;
  source: ColumnType<"public" | "in_app", never, never>;
  org_type: ColumnType<"business" | "nonprofit", never, never>;
  taken_by: ColumnType<string | null, never, never>;
  answers: ColumnType<DiagnosticAnswer[], never, never>;
  area_scores: ColumnType<Record<string, number>, never, never>;
  barrier_scores: ColumnType<Record<string, number>, never, never>;
  overall: ColumnType<number, never, never>;
  created_at: ColumnType<Date, never, never>;
}

export interface KnowledgeItemsTable {
  id: G<string>;
  slug: string;
  title: string;
  summary: string;
  body: string;
  area: DiagnosticArea | null;
  lifecycle_stage: LifecycleStage | null;
  minutes: G<number>;
  active: G<boolean>;
  updated_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface RoadmapItemsTable {
  id: G<string>;
  org_id: string | null;
  lead_id: string | null;
  diagnostic_id: string | null;
  title: string;
  why: string;
  evidence: Json<Evidence[]>;
  area: DiagnosticArea | null;
  barrier: Barrier | null;
  lifecycle_stage: LifecycleStage | null;
  suggested_mode: G<TaskMode>;
  knowledge_slug: string | null;
  assist_href: string | null;
  position: G<number>;
  status: ColumnType<RoadmapStatus, never, never>;
  drafted_by: ColumnType<"ai" | "studio", "studio", never>;
  model: ColumnType<string | null, never, never>;
  approved_by: ColumnType<string | null, never, never>;
  approved_at: ColumnType<Date | null, never, never>;
  completed_at: ColumnType<Date | null, never, never>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TasksTable {
  id: G<string>;
  org_id: string;
  roadmap_item_id: ColumnType<string | null, never, never>;
  title: string;
  detail: G<string>;
  kind: ColumnType<
    "handled" | "decision" | "next_step",
    "handled" | "decision" | "next_step",
    never
  >;
  mode: ColumnType<TaskMode | null, never, never>;
  suggested_mode: ColumnType<TaskMode, TaskMode | undefined, never>;
  performer: ColumnType<
    "client" | "automation" | "studio",
    "client" | "automation" | "studio" | undefined,
    never
  >;
  status: ColumnType<"open" | "done" | "dismissed", never, never>;
  knowledge_slug: ColumnType<string | null, string | null | undefined, never>;
  assist_href: ColumnType<string | null, string | null | undefined, never>;
  service_request_id: ColumnType<string | null, never, never>;
  due_on: string | null;
  completed_at: ColumnType<Date | null, never, never>;
  completed_by: ColumnType<string | null, never, never>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

// Phase 5: The Proof Room

export type EvidenceKind =
  | "outcome"
  | "metric"
  | "document"
  | "certification"
  | "license"
  | "insurance"
  | "testimonial"
  | "case_study"
  | "photo";
export type AutoMetric =
  "cases_resolved" | "people_served" | "event_attendance" | "appointments_kept";
/** Postgres numeric comes back as a string. */
type Num = ColumnType<string | null, number | string | null | undefined, number | string | null>;
type Never<T> = ColumnType<T, never, never>;

export interface EvidenceItemsTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  kind: EvidenceKind;
  title: string;
  description: G<string>;
  value: Num;
  unit: G<string>;
  occurred_on: string | null;
  period_start: string | null;
  period_end: string | null;
  source: G<string>;
  program: G<string>;
  verified: G<boolean>;
  verified_by: Never<string | null>;
  verified_at: Never<Date | null>;
  expires_on: string | null;
  file_id: string | null;
  auto_metric: ColumnType<AutoMetric | null, AutoMetric | null | undefined, never>;
  auto_value: Never<string | null>;
  auto_source: Never<string>;
  value_edited: Never<boolean>;
  refreshed_at: Never<Date | null>;
  expiry_warned_on: Never<string | null>;
  expired_noted_on: Never<string | null>;
  archived_at: ColumnType<Date | null, never, Date | string | null>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export type EvidenceTarget = "pipeline" | "event" | "service" | "form";

export interface EvidenceLinksTable {
  id: G<string>;
  org_id: string;
  evidence_id: string;
  target_type: EvidenceTarget;
  target_id: string;
  created_by: ColumnType<string | null, string, never>;
  created_at: Timestamp;
}

export type ApplicationStatus = "open" | "submitted" | "awarded" | "declined" | "withdrawn";

export interface ApplicationsTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  title: string;
  funder: G<string>;
  kind: G<"grant" | "bid" | "other">;
  due_on: string | null;
  status: G<ApplicationStatus>;
  notes: G<string>;
  service_request_id: Never<string | null>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface RequirementsTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  application_id: ColumnType<string, string, never>;
  position: G<number>;
  text: string;
  evidence_ids: ColumnType<string[], string[] | undefined, string[]>;
  not_applicable: G<boolean>;
  note: G<string>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface Statement {
  text: string;
  evidenceIds: string[];
}

export interface ResponsesTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  application_id: ColumnType<string, string, never>;
  position: G<number>;
  question: string;
  word_limit: number | null;
  statements: Json<Statement[]>;
  status: Never<"draft" | "approved">;
  mode: ColumnType<
    "guide" | "assist" | "handle" | null,
    never,
    "guide" | "assist" | "handle" | null
  >;
  drafted_by: Never<"ai" | "person" | "studio" | null>;
  model: Never<string | null>;
  draft_note: Never<string>;
  approved_by: Never<string | null>;
  approved_at: Never<Date | null>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface PortfoliosTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  title: string;
  purpose: G<"funding" | "capability" | "bid" | "other">;
  audience: G<string>;
  summary: G<string>;
  archived_at: ColumnType<Date | null, never, Date | string | null>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface PortfolioItemsTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  portfolio_id: ColumnType<string, string, never>;
  evidence_id: ColumnType<string, string, never>;
  position: G<number>;
  note: G<string>;
  created_at: Timestamp;
}

export type BureauFile = "unknown" | "none" | "open";
export type Bureau = "dnb" | "experian" | "equifax";

export interface CreditProfilesTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  duns_number: string | null;
  duns_status: G<"none" | "applied" | "assigned">;
  dnb_file: G<BureauFile>;
  experian_file: G<BureauFile>;
  equifax_file: G<BureauFile>;
  paydex: number | null;
  paydex_on: string | null;
  intelliscore: number | null;
  intelliscore_on: string | null;
  equifax_score: number | null;
  equifax_score_on: string | null;
  last_reviewed_on: string | null;
  next_review_on: string | null;
  notes: G<string>;
  updated_by: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TradelinesTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  vendor: string;
  kind: G<"net_terms" | "store_card" | "fleet" | "business_card" | "loan" | "lease" | "other">;
  reports_to: ColumnType<Bureau[], Bureau[] | undefined, Bureau[]>;
  terms: G<string>;
  credit_limit_cents: ColumnType<string | null, number | null | undefined, number | null>;
  opened_on: string | null;
  status: G<"applied" | "open" | "closed">;
  payments_on_time: G<number>;
  payments_late: G<number>;
  last_reported_on: string | null;
  notes: G<string>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

// Phase 6: money. Plan billing lives in our own ledger; client money goes to
// each organization's own processor account.

type Ro<T> = ColumnType<T, never, never>;

export type SubscriptionTerm = "12_month" | "6_month" | "month_to_month" | "3_month_min";
export type SubscriptionStatus = "active" | "cancelled" | "ended";
export type BillingInvoiceKind =
  "subscription" | "setup" | "cancellation" | "overage" | "usage" | "addon" | "other";
export type InvoiceKind = "invoice" | "estimate" | "deposit";
export type InvoiceStatus = "draft" | "sent" | "accepted" | "declined" | "paid" | "void";
export type PaymentStatus = "pending" | "succeeded" | "failed" | "refunded";
export type DonationMethod = "online" | "cash" | "check" | "other";

export interface CouponsTable {
  code: string;
  name: string;
  percent_off: number;
  applies_to: G<"plans" | "projects">;
  active: G<boolean>;
  /** False once retired: existing subscriptions keep it, new ones can't use it. */
  available_for_new: G<boolean>;
  created_at: Timestamp;
}

export interface SubscriptionsTable {
  id: Ro<string>;
  org_id: Ro<string>;
  plan_code: Ro<string>;
  status: Ro<SubscriptionStatus>;
  term: Ro<SubscriptionTerm>;
  billing: Ro<"monthly" | "annual">;
  starts_on: Ro<string>;
  term_ends_on: Ro<string | null>;
  list_price_cents: Ro<number>;
  founding_price_cents: Ro<number | null>;
  founding_until: Ro<string | null>;
  coupon_code: Ro<string | null>;
  setup_fee_cents: Ro<number>;
  website_value_cents: Ro<number>;
  website_paid_upfront: Ro<boolean>;
  extra_users: Ro<number>;
  extra_user_price_cents: Ro<number>;
  cancel_effective_on: Ro<string | null>;
  cancelled_at: Ro<Date | null>;
  cancel_reason: Ro<string>;
  cancellation_balance_cents: Ro<number | null>;
  ended_at: Ro<Date | null>;
  created_by: Ro<string | null>;
  /** NULL: an annual year costs 10 months (subscriptions before 2026-12-27). */
  annual_discount_percent: Ro<string | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export type ProductKind =
  | "digital_assistant"
  | "hour_block"
  | "retainer"
  | "creative_extra"
  | "tool_addon"
  | "usage_package";
export type OrganizationProductStatus = "proposed" | "approved" | "active" | "ended" | "declined";

export interface ProductsTable {
  code: Ro<string>;
  name: string;
  kind: Ro<ProductKind>;
  billing: Ro<"monthly" | "one_time" | "prepaid">;
  description: string;
  price_cents: number | null;
  price_min_cents: number | null;
  price_max_cents: number | null;
  price_is_quote: Ro<boolean>;
  setup_min_cents: number | null;
  hourly_rate_cents: number | null;
  block_hours: ColumnType<number[], never, number[]>;
  included_minutes: number | null;
  overage_cents_per_hour: number | null;
  allowances: Json<Record<string, number>>;
  usage_category: Ro<string | null>;
  usage_quantity: Ro<number | null>;
  modules: Ro<string[]>;
  annual_discount: Ro<boolean>;
  available: boolean;
  sort_order: number;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export interface PlanProductsTable {
  plan_code: Ro<string>;
  product_code: Ro<string>;
  rule: Ro<"included" | "upgrade">;
  price_cents: Ro<number>;
}

/** Changed only through app.propose_product, answer_product and end_product. */
export interface OrganizationProductsTable {
  id: Ro<string>;
  org_id: Ro<string>;
  product_code: Ro<string>;
  source: Ro<"purchase" | "upgrade" | "included_custom">;
  status: Ro<OrganizationProductStatus>;
  price_cents: Ro<number>;
  setup_cents: Ro<number>;
  quantity: Ro<number>;
  minutes: Ro<number | null>;
  hourly_rate_cents: Ro<number | null>;
  overage_cents_per_hour: Ro<number | null>;
  allowances: Ro<Record<string, number>>;
  note: Ro<string>;
  proposed_by: Ro<string | null>;
  proposed_at: Ro<Date>;
  approval_kind: Ro<"in_app" | "written" | null>;
  approval_text: Ro<string | null>;
  approved_by: Ro<string | null>;
  approved_at: Ro<Date | null>;
  invoice_id: Ro<string | null>;
  setup_invoice_id: Ro<string | null>;
  starts_on: Ro<string | null>;
  billed_through: Ro<string | null>;
  ends_on: Ro<string | null>;
  ended_reason: Ro<string | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

/** Studio admins only: wages and the Partner quote floor. Never sent to a client. */
export interface StudioInternalRatesTable {
  code: Ro<string>;
  kind: Ro<"wage" | "quote_floor">;
  product_code: Ro<string | null>;
  plan_code: Ro<string | null>;
  cents: number;
  overhead_percent: ColumnType<string, never, string>;
  note: string;
  updated_at: Ro<Date>;
}

export interface BillingInvoicesTable {
  id: Ro<string>;
  org_id: Ro<string>;
  subscription_id: Ro<string | null>;
  number: Ro<string>;
  kind: Ro<BillingInvoiceKind>;
  period_start: Ro<string | null>;
  period_end: Ro<string | null>;
  months: Ro<number>;
  issued_on: Ro<string>;
  due_on: Ro<string>;
  status: Ro<"open" | "paid" | "void">;
  total_cents: Ro<number>;
  refunded_cents: Ro<number>;
  paid_on: Ro<string | null>;
  paid_at: Ro<Date | null>;
  payment_ref: Ro<string | null>;
  voided_at: Ro<Date | null>;
  void_reason: Ro<string>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export interface BillingInvoiceLinesTable {
  id: Ro<string>;
  org_id: Ro<string>;
  invoice_id: Ro<string>;
  position: Ro<number>;
  description: Ro<string>;
  quantity: Ro<number>;
  unit_cents: Ro<number>;
  amount_cents: Ro<number>;
}

export interface PaymentRecordsTable {
  id: Ro<string>;
  org_id: Ro<string>;
  billing_invoice_id: Ro<string>;
  amount_cents: Ro<number>;
  due_on: Ro<string>;
  paid_on: Ro<string | null>;
  days_late: Ro<number | null>;
  status: Ro<"open" | "paid" | "void">;
  updated_at: Ro<Date>;
}

export interface ProcessorAccountsTable {
  org_id: ColumnType<string, string, never>;
  provider: string;
  account_ref: string;
  status: G<"pending" | "active" | "restricted" | "disconnected">;
  charges_enabled: ColumnType<boolean, never, never>;
  details_submitted: ColumnType<boolean, never, never>;
  connected_by: ColumnType<string | null, string | null | undefined, never>;
  /** Kept by a trigger when the status changes. */
  disconnected_at: Ro<Date | null>;
  disconnect_reason: Ro<"owner" | "processor" | "offboarded" | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export interface InvoicesTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  kind: ColumnType<InvoiceKind, InvoiceKind | undefined, never>;
  number: Ro<string | null>;
  contact_id: string;
  title: G<string>;
  memo: G<string>;
  status: Ro<InvoiceStatus>;
  discount_percent: G<number>;
  subtotal_cents: Ro<number>;
  discount_cents: Ro<number>;
  total_cents: Ro<number>;
  amount_paid_cents: Ro<number>;
  /** Of what is paid, how much went back. */
  refunded_cents: Ro<number>;
  issued_on: Ro<string | null>;
  due_on: string | null;
  from_estimate_id: Ro<string | null>;
  sent_at: Ro<Date | null>;
  accepted_at: Ro<Date | null>;
  paid_at: Ro<Date | null>;
  voided_at: Ro<Date | null>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export interface InvoiceLinesTable {
  id: G<string>;
  org_id: ColumnType<string, string, never>;
  invoice_id: ColumnType<string, string, never>;
  position: G<number>;
  description: string;
  /** numeric(10,2): read back as a string. */
  quantity: ColumnType<string, number | string | undefined, number | string>;
  unit_cents: number;
  amount_cents: Ro<number>;
}

export interface RecurringDonationsTable {
  id: Ro<string>;
  org_id: Ro<string>;
  contact_id: Ro<string | null>;
  donor_name: Ro<string>;
  donor_email: Ro<string>;
  amount_cents: Ro<number>;
  fund: Ro<string>;
  status: ColumnType<"pending" | "active" | "cancelled", never, "cancelled">;
  provider: Ro<string | null>;
  provider_ref: Ro<string | null>;
  started_at: Ro<Date | null>;
  cancelled_at: ColumnType<Date | null, never, Date | string>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export interface DonationsTable {
  id: Ro<string>;
  org_id: Ro<string>;
  contact_id: Ro<string | null>;
  recurring_id: Ro<string | null>;
  donor_name: Ro<string>;
  donor_email: Ro<string | null>;
  amount_cents: Ro<number>;
  refunded_cents: Ro<number>;
  fund: ColumnType<string, never, string>;
  note: ColumnType<string, never, string>;
  method: Ro<DonationMethod>;
  source: Ro<"widget" | "portal" | "manual">;
  status: Ro<PaymentStatus>;
  anonymous: ColumnType<boolean, never, boolean>;
  received_on: Ro<string | null>;
  receipt_number: Ro<string | null>;
  receipt_sent_at: Ro<Date | null>;
  created_by: Ro<string | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export interface PaymentsTable {
  id: Ro<string>;
  org_id: Ro<string>;
  purpose: Ro<"invoice" | "donation" | "billing">;
  invoice_id: Ro<string | null>;
  donation_id: Ro<string | null>;
  billing_invoice_id: Ro<string | null>;
  provider: Ro<string>;
  provider_ref: Ro<string>;
  amount_cents: Ro<number>;
  status: Ro<PaymentStatus>;
  pay_url: Ro<string | null>;
  succeeded_at: Ro<Date | null>;
  refunded_cents: Ro<number>;
  dispute_status: Ro<"open" | "won" | "lost" | null>;
  dispute_ref: Ro<string | null>;
  dispute_cents: Ro<number>;
  disputed_at: Ro<Date | null>;
  dispute_respond_by: Ro<Date | null>;
  /** Refunds plus a lost dispute, never more than the payment. */
  returned_cents: Ro<number>;
  created_by: Ro<string | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

// --- Phase 7: texting, automations, reports ---

export type RecipeKey =
  "inquiry_follow_up" | "booking_reminders" | "registration_confirmation" | "case_feedback";
export type RegistrationStatus = "not_started" | "submitted" | "approved" | "rejected";

/** Changed only through app.set_sms_registration. */
export interface SmsRegistrationsTable {
  org_id: Ro<string>;
  provider: Ro<string>;
  brand_status: Ro<RegistrationStatus>;
  brand_ref: Ro<string | null>;
  brand_submitted_on: Ro<string | null>;
  brand_decided_on: Ro<string | null>;
  campaign_status: Ro<RegistrationStatus>;
  campaign_ref: Ro<string | null>;
  campaign_submitted_on: Ro<string | null>;
  campaign_decided_on: Ro<string | null>;
  use_case: Ro<string>;
  sending_number: Ro<string | null>;
  messaging_service_ref: Ro<string | null>;
  help_contact: Ro<string | null>;
  quiet_start: Ro<string>;
  quiet_end: Ro<string>;
  rejection_note: Ro<string | null>;
  notes: Ro<string | null>;
  updated_by: Ro<string | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

/** Written by the system only. */
export interface SmsMessagesTable {
  id: Ro<string>;
  org_id: Ro<string>;
  contact_id: Ro<string | null>;
  message_id: Ro<string | null>;
  direction: Ro<"outbound" | "inbound">;
  purpose: Ro<"reminder" | "confirmation" | "message" | "keyword_reply" | "reply">;
  to_number: Ro<string>;
  from_number: Ro<string>;
  body: Ro<string>;
  status: Ro<"queued" | "sent" | "delivered" | "failed" | "received" | "skipped">;
  skip_reason: Ro<"quiet_hours" | "opted_out" | "expired" | "not_ready" | null>;
  keyword: Ro<"stop" | "start" | "help" | null>;
  send_after: Ro<Date | null>;
  send_before: Ro<Date | null>;
  segments: Ro<number | null>;
  provider_ref: Ro<string | null>;
  /** numeric(10,4): read back as a string. */
  cost_cents: Ro<string | null>;
  priced_at: Ro<Date | null>;
  billing_invoice_id: Ro<string | null>;
  error: Ro<string | null>;
  dedupe_key: Ro<string | null>;
  sent_at: Ro<Date | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

/** Changed only through app.set_recipe. */
export interface AutomationRecipesTable {
  org_id: Ro<string>;
  recipe: Ro<RecipeKey>;
  enabled: Ro<boolean>;
  settings: Ro<Record<string, unknown>>;
  updated_by: Ro<string | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export interface ReportSnapshotsTable {
  id: Ro<string>;
  org_id: Ro<string>;
  month: Ro<string>;
  data: Ro<Record<string, unknown>>;
  emailed_at: Ro<Date | null>;
  created_at: Ro<Date>;
}

/** An organization's own portal address. Its status is changed only by app.record_domain_check. */
export interface OrgDomainsTable {
  id: Ro<string>;
  org_id: ColumnType<string, string, never>;
  hostname: ColumnType<string, string, never>;
  verify_token: Ro<string>;
  cname_target: string | null;
  railway_verify: string | null;
  status: Ro<"pending" | "verified" | "live">;
  verified_at: Ro<Date | null>;
  last_checked_at: Ro<Date | null>;
  missed_proof: Ro<number>;
  missed_portal: Ro<number>;
  last_problem: Ro<"no_record" | "wrong_record" | "dns_unavailable" | "portal_unreachable" | null>;
  created_by: ColumnType<string | null, string, never>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export type StudioOrderStatus =
  "requested" | "priced" | "approved" | "in_progress" | "done" | "declined" | "cancelled";

/** A one-time upgrade or merchandise asked for. Changed only by the order functions. */
export interface StudioOrdersTable {
  id: Ro<string>;
  org_id: Ro<string>;
  kind: Ro<"full_upgrade" | "partial_upgrade" | "merchandise">;
  title: Ro<string>;
  plan_code: Ro<string | null>;
  product_codes: Ro<string[]>;
  merch_type: Ro<"shirts" | "drinkware" | "stickers" | "banners" | "cards" | "other" | null>;
  quantity: Ro<number | null>;
  needed_on: Ro<string | null>;
  details: Ro<string>;
  artwork_key: Ro<string | null>;
  artwork_name: Ro<string | null>;
  artwork_type: Ro<string | null>;
  status: Ro<StudioOrderStatus>;
  price_cents: Ro<number | null>;
  price_note: Ro<string>;
  priced_by: Ro<string | null>;
  priced_at: Ro<Date | null>;
  approved_by: Ro<string | null>;
  approved_at: Ro<Date | null>;
  invoice_id: Ro<string | null>;
  paid_at: Ro<Date | null>;
  closed_reason: Ro<string | null>;
  requested_by: Ro<string | null>;
  created_at: Ro<Date>;
  updated_at: Ro<Date>;
}

export interface Database {
  studio_orders: StudioOrdersTable;
  org_domains: OrgDomainsTable;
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
  services: ServicesTable;
  service_staff: ServiceStaffTable;
  availability_rules: AvailabilityRulesTable;
  blackout_dates: BlackoutDatesTable;
  calendar_entries: CalendarEntriesTable;
  sites: SitesTable;
  site_pages: SitePagesTable;
  site_fields: SiteFieldsTable;
  site_changes: SiteChangesTable;
  site_photos: SitePhotosTable;
  newsletters: NewslettersTable;
  newsletter_files: NewsletterFilesTable;
  money_entries: MoneyEntriesTable;
  tax_settings: TaxSettingsTable;
  tax_entries: TaxEntriesTable;
  calendar_connections: CalendarConnectionsTable;
  calendar_busy_blocks: CalendarBusyBlocksTable;
  appointments: AppointmentsTable;
  events: EventsTable;
  registrations: RegistrationsTable;
  event_participants: EventParticipantsTable;
  consents: ConsentsTable;
  email_suppressions: EmailSuppressionsTable;
  email_events: EmailEventsTable;
  templates: TemplatesTable;
  campaigns: CampaignsTable;
  campaign_sends: CampaignSendsTable;
  message_threads: MessageThreadsTable;
  messages: MessagesTable;
  diagnostic_questions: DiagnosticQuestionsTable;
  leads: LeadsTable;
  diagnostics: DiagnosticsTable;
  knowledge_items: KnowledgeItemsTable;
  roadmap_items: RoadmapItemsTable;
  tasks: TasksTable;
  evidence_items: EvidenceItemsTable;
  evidence_links: EvidenceLinksTable;
  applications: ApplicationsTable;
  requirements: RequirementsTable;
  responses: ResponsesTable;
  portfolios: PortfoliosTable;
  portfolio_items: PortfolioItemsTable;
  credit_profiles: CreditProfilesTable;
  tradelines: TradelinesTable;
  coupons: CouponsTable;
  products: ProductsTable;
  plan_products: PlanProductsTable;
  organization_products: OrganizationProductsTable;
  studio_internal_rates: StudioInternalRatesTable;
  subscriptions: SubscriptionsTable;
  billing_invoices: BillingInvoicesTable;
  billing_invoice_lines: BillingInvoiceLinesTable;
  payment_records: PaymentRecordsTable;
  processor_accounts: ProcessorAccountsTable;
  invoices: InvoicesTable;
  invoice_lines: InvoiceLinesTable;
  recurring_donations: RecurringDonationsTable;
  donations: DonationsTable;
  payments: PaymentsTable;
  sms_registrations: SmsRegistrationsTable;
  sms_messages: SmsMessagesTable;
  automation_recipes: AutomationRecipesTable;
  report_snapshots: ReportSnapshotsTable;
}
