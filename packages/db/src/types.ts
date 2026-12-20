import type { ColumnType, Generated } from "kysely";

/** Kysely table types for the Phase 0 schema. Keep in step with migrations/. */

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

export interface Database {
  plans: PlansTable;
  organizations: OrganizationsTable;
  users: UsersTable;
  memberships: MembershipsTable;
  support_sessions: SupportSessionsTable;
  audit_log: AuditLogTable;
}
