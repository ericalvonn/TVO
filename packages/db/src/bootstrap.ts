import pg from "pg";

/**
 * Creates the database roles if needed and gives the two login roles their
 * passwords. Run with an administrator connection before migrations.
 * Idempotent; safe to run on every deploy.
 */
export async function bootstrap(
  adminUrl: string,
  passwords: { app: string; auth: string },
): Promise<void> {
  for (const [name, pw] of Object.entries(passwords)) {
    if (!pw || pw.length < 16)
      throw new Error(`The ${name} database password must be at least 16 characters.`);
  }
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const db = (await client.query<{ db: string }>("SELECT current_database() AS db")).rows[0]!.db;
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
          CREATE ROLE app_user NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_auth') THEN
          CREATE ROLE app_auth NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_definer') THEN
          CREATE ROLE app_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
        END IF;
      END
      $$;
    `);
    const ident = (s: string) => client.escapeIdentifier(s);
    const lit = (s: string) => client.escapeLiteral(s);
    await client.query(`ALTER ROLE app_user LOGIN PASSWORD ${lit(passwords.app)}`);
    await client.query(`ALTER ROLE app_auth LOGIN PASSWORD ${lit(passwords.auth)}`);
    await client.query(`ALTER ROLE app_definer NOLOGIN`);
    await client.query(`GRANT CONNECT ON DATABASE ${ident(db)} TO app_user, app_auth`);
  } finally {
    await client.end();
  }
}

/** Builds a connection URL for a login role on the same server and database. */
export function roleUrl(adminUrl: string, role: "app_user" | "app_auth", password: string): string {
  const u = new URL(adminUrl);
  u.username = role;
  u.password = password;
  return u.toString();
}
