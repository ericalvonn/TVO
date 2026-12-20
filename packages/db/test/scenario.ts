import pg from "pg";
import { ADMIN_URL } from "./env.js";

export interface AsOptions {
  /** Email of the signed-in user, or null for anonymous. */
  user: string | null;
  /** Slug of the organization in context, or null for none. */
  org?: string | null;
  /** Use this raw org id instead of a slug (to forge context). */
  orgId?: string;
  /** Mark the transaction as the background worker's. */
  worker?: boolean;
}

export type Outcome<T = Record<string, unknown>> =
  { ok: true; rows: T[] } | { ok: false; code: string; message: string };

/**
 * One transaction on an administrator connection that is always rolled back.
 * `admin()` runs setup as the owner; `as()` runs a statement as the app_user
 * role with the given identity, exactly as the API would.
 */
export class Scenario {
  private sp = 0;
  constructor(private readonly client: pg.Client) {}

  async admin<T extends pg.QueryResultRow = Record<string, unknown>>(
    text: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    return (await this.client.query<T>(text, params)).rows;
  }

  async userId(email: string): Promise<string> {
    const rows = await this.admin<{ id: string }>("SELECT id FROM users WHERE email = $1", [email]);
    if (!rows[0]) throw new Error(`No seed user ${email}`);
    return rows[0].id;
  }

  async orgId(slug: string): Promise<string> {
    const rows = await this.admin<{ id: string }>("SELECT id FROM organizations WHERE slug = $1", [
      slug,
    ]);
    if (!rows[0]) throw new Error(`No seed org ${slug}`);
    return rows[0].id;
  }

  async as<T = Record<string, unknown>>(
    opts: AsOptions,
    text: string,
    params: unknown[] = [],
  ): Promise<Outcome<T>> {
    const userId = opts.user ? await this.userId(opts.user) : "";
    const orgId = opts.orgId ?? (opts.org ? await this.orgId(opts.org) : "");
    const name = `sp${++this.sp}`;
    await this.client.query(`SAVEPOINT ${name}`);
    try {
      await this.client.query(
        "SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true)",
        [userId, orgId],
      );
      if (opts.worker) await this.client.query("SELECT set_config('app.job_worker', 'on', true)");
      await this.client.query("SET LOCAL ROLE app_user");
      const res = await this.client.query(text, params);
      await this.client.query("RESET ROLE");
      if (opts.worker) await this.client.query("SELECT set_config('app.job_worker', '', true)");
      await this.client.query(`RELEASE SAVEPOINT ${name}`);
      return { ok: true, rows: res.rows as T[] };
    } catch (err) {
      await this.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await this.client.query("SELECT set_config('app.job_worker', '', true)");
      await this.client.query("RESET ROLE");
      const e = err as { code?: string; message?: string };
      return { ok: false, code: e.code ?? "unknown", message: e.message ?? "" };
    }
  }
}

export async function scenario<T>(fn: (s: Scenario) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    return await fn(new Scenario(client));
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}

/** Seed personas. */
export const P = {
  studio: "avery.admin@proofandbatter.example",
  studio2: "jordan.studio@proofandbatter.example",
  owner: "olivia.owner@northside.example.org",
  manager: "marcus.manager@northside.example.org",
  staff: "sam.staff@northside.example.org",
  volunteer: "val.volunteer@northside.example.org",
  member: "maria.member@northside.example.org",
  outsider: "outsider@nowhere.example",
  otherOwner: "bea.owner@crumbandcopper.example.com",
} as const;

export const A = "northside-neighbors";
export const B = "crumb-and-copper";
