import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import type { Database } from "./types.js";

// Return bigint (audit ids) as strings, timestamps as Date.
pg.types.setTypeParser(20, (v) => v);
// Dates (no time) stay as YYYY-MM-DD strings, never shifted by the server time zone.
pg.types.setTypeParser(1082, (v) => v);

export type Db = Kysely<Database>;
export type Tx = Transaction<Database>;

/**
 * An idle pooled connection can be closed by the server (restart, failover).
 * pg reports that as an 'error' event on the pool; with no listener Node would
 * crash the process. The pool drops the dead client and opens a new one on the
 * next query, so logging is enough.
 */
export function keepPoolAlive(pool: pg.Pool, name: string): pg.Pool {
  pool.on("error", (err) => {
    console.error(`[db] idle ${name} connection closed: ${err.message}`);
  });
  return pool;
}

export function createPool(connectionString: string, max = 10): pg.Pool {
  return keepPoolAlive(new pg.Pool({ connectionString, max, idleTimeoutMillis: 30_000 }), "app");
}

export function createDb(pool: pg.Pool): Db {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

export interface RequestContext {
  /** Signed-in user, or null for anonymous requests. */
  userId: string | null;
  /** Organization the request is about, or null for cross-org screens (studio list, my orgs). */
  orgId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Runs `fn` in one transaction with the request context set for row-level
 * security. Settings are transaction-local, so a pooled connection never
 * carries one request's identity into the next.
 */
export async function withContext<T>(
  db: Db,
  ctx: RequestContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (tx) => {
    await sql`SELECT
      set_config('app.user_id', ${ctx.userId ?? ""}, true),
      set_config('app.org_id', ${ctx.orgId ?? ""}, true),
      set_config('app.ip', ${ctx.ip ?? ""}, true),
      set_config('app.user_agent', ${ctx.userAgent ?? ""}, true)`.execute(tx);
    return fn(tx);
  });
}

/** Errors raised by the database's permission functions (SQLSTATE PBxxx). */
export class DbRuleError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const STATUS_BY_SQLSTATE: Record<string, number> = {
  PB401: 401,
  PB403: 403,
  PB404: 404,
  PB409: 409,
  PB422: 422,
  PB429: 429,
  "42501": 403, // insufficient_privilege, including row-level security violations
  "23505": 409, // unique_violation
  "23514": 422, // check_violation
  "22P02": 422, // invalid_text_representation
  "23503": 422, // foreign_key_violation
};

/** Turns a Postgres error into a DbRuleError when it is one we expect. */
export function toRuleError(err: unknown): DbRuleError | null {
  const e = err as { code?: string; message?: string; constraint?: string };
  if (!e?.code) return null;
  const status = STATUS_BY_SQLSTATE[e.code];
  if (!status) return null;
  const message = e.code.startsWith("PB")
    ? (e.message ?? "error")
    : e.code === "42501"
      ? "not_allowed"
      : e.code === "23505"
        ? "already_exists"
        : "invalid";
  return new DbRuleError(e.code, status, message);
}
