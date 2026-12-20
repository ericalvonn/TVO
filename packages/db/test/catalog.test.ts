/**
 * Guards that keep every future migration honest. These read Postgres's own
 * catalog, so a new table that forgets row-level security fails CI.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, APP_URL } from "./env.js";

let admin: pg.Client;
beforeAll(async () => {
  admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
});
afterAll(() => admin.end());

describe("database catalog", () => {
  it("every table in public has row-level security enabled and forced", async () => {
    const { rows } = await admin.query(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`);
    expect(rows).toEqual([]);
  });

  it("every table with an org_id column has at least one policy", async () => {
    const { rows } = await admin.query(`
      SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)`);
    expect(rows).toEqual([]);
  });

  it("the runtime roles cannot bypass security and own nothing", async () => {
    const { rows: roles } = await admin.query(`
      SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin
      FROM pg_roles WHERE rolname IN ('app_user', 'app_auth', 'app_definer') ORDER BY rolname`);
    expect(roles).toEqual([
      {
        rolname: "app_auth",
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: true,
      },
      {
        rolname: "app_definer",
        rolsuper: false,
        rolbypassrls: true,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: false,
      },
      {
        rolname: "app_user",
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: true,
      },
    ]);
    const { rows: owned } = await admin.query(`
      SELECT c.relname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
      WHERE r.rolname IN ('app_user', 'app_auth', 'app_definer')`);
    expect(owned).toEqual([]);
  });

  it("every SECURITY DEFINER function pins search_path and is owned by app_definer", async () => {
    const { rows } = await admin.query(`
      SELECT p.proname, r.rolname AS owner, p.proconfig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles r ON r.oid = p.proowner
      WHERE n.nspname IN ('app', 'public') AND p.prosecdef`);
    expect(rows.length).toBeGreaterThan(10);
    for (const f of rows) {
      expect(f.owner, f.proname).toBe("app_definer");
      expect(
        (f.proconfig ?? []).some((c: string) => c.startsWith("search_path=")),
        f.proname,
      ).toBe(true);
    }
  });

  it("app_user has no write privileges on memberships, support sessions or the audit log", async () => {
    const { rows } = await admin.query(`
      SELECT table_name, privilege_type FROM information_schema.role_table_grants
      WHERE grantee = 'app_user' AND table_name IN ('memberships', 'support_sessions', 'audit_log')
        AND privilege_type <> 'SELECT'`);
    expect(rows).toEqual([]);
  });

  it("app_user cannot reach the auth schema", async () => {
    const c = new pg.Client({ connectionString: APP_URL });
    await c.connect();
    try {
      await expect(c.query("SELECT * FROM auth.sessions")).rejects.toMatchObject({ code: "42501" });
      await expect(c.query("SELECT * FROM auth.totp_factors")).rejects.toMatchObject({
        code: "42501",
      });
    } finally {
      await c.end();
    }
  });

  it("a real app_user login sees nothing without context", async () => {
    const c = new pg.Client({ connectionString: APP_URL });
    await c.connect();
    try {
      const { rows } = await c.query(
        "SELECT current_user AS who, (SELECT count(*) FROM organizations)::int AS orgs",
      );
      expect(rows[0]).toEqual({ who: "app_user", orgs: 0 });
      await expect(c.query("SET ROLE app_definer")).rejects.toMatchObject({ code: "42501" });
    } finally {
      await c.end();
    }
  });
});
