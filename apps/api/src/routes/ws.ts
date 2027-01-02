import type { FastifyRequest } from "fastify";
import { sql, type MemberRole, type Tx } from "@pb/db";
import type {
  CalendarProvider,
  EmailProvider,
  PaymentsProvider,
  SmsProvider,
  ReceiptReader,
  ResponseDrafter,
  RoadmapDrafter,
  StorageProvider,
} from "@pb/providers";
import type { Config } from "../config.js";
import {
  inOrgContext,
  requireVerified,
  type Identity,
  type OrgRef,
  type Services,
} from "../context.js";
import type { Encryptor } from "../lib/crypto.js";
import { ApiError } from "../lib/http.js";

export type Deps = Services & {
  email: EmailProvider;
  payments: PaymentsProvider;
  sms: SmsProvider;
  storage: StorageProvider;
  config: Config;
  encryptor: Encryptor;
  calendars: CalendarProvider[];
  roadmap: RoadmapDrafter | null;
  responses: ResponseDrafter | null;
  receipts: ReceiptReader | null;
  /** Asks the background worker to run soon (after a change that queued jobs). */
  kickJobs?: () => void;
};

export interface Workspace {
  tx: Tx;
  org: OrgRef & { labels: Record<string, string>; timezone: string };
  id: Identity;
  role: MemberRole | null;
  /** Owner, manager, or studio admin with support access: sees everything. */
  manage: boolean;
  support: boolean;
}

/**
 * Runs `fn` in the organization's context for someone who works there (owner,
 * manager, staff, volunteer) or a studio admin holding support access. Row-level
 * security narrows what each of them sees; this only turns the others away early.
 */
export async function workspace<T>(
  s: Deps,
  req: FastifyRequest,
  slug: string,
  fn: (w: Workspace) => Promise<T>,
  opts: { manage?: boolean } = {},
): Promise<T> {
  const id = await requireVerified(s, req);
  return inOrgContext(s, req, id, slug, async (tx, ref) => {
    const role = ref.role;
    let support = false;
    if (id.isStudioAdmin && (!role || role === "member")) {
      support = (
        await sql<{ ok: boolean }>`SELECT app.has_support_access(${ref.id}::uuid) AS ok`.execute(tx)
      ).rows[0]!.ok;
      if (!support) throw new ApiError(403, "support_required");
    } else if (!role || role === "member") {
      throw new ApiError(404, "not_found");
    }
    const manage = support || role === "owner" || role === "manager";
    if (opts.manage && !manage) throw new ApiError(403, "not_allowed");
    const extra = await tx
      .selectFrom("organizations")
      .select(["labels", "timezone"])
      .where("id", "=", ref.id)
      .executeTakeFirstOrThrow();
    return fn({ tx, org: { ...ref, ...extra }, id, role, manage, support });
  });
}

export function displayName(c: {
  first_name: string;
  last_name: string;
  organization_name: string;
  email?: string | null;
}): string {
  const person = `${c.first_name} ${c.last_name}`.trim();
  return person || c.organization_name || c.email || "Unnamed";
}

export const uuid = (v: unknown) => {
  if (typeof v !== "string" || !/^[0-9a-f-]{36}$/i.test(v)) throw new ApiError(404, "not_found");
  return v;
};

export function itemRef(n: number) {
  return `R-${n}`;
}

export function audit(
  tx: Tx,
  orgId: string,
  action: string,
  table: string | null,
  target: string | null,
  metadata: Record<string, unknown> = {},
) {
  return sql`SELECT app.write_audit(${orgId}::uuid, ${action}, ${table}, ${target}, NULL, ${JSON.stringify(metadata)}::jsonb)`.execute(
    tx,
  );
}
