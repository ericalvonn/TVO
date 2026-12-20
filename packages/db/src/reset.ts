import pg from "pg";

/**
 * Drops and recreates a development or test database. Refuses anything that
 * does not look like one, and refuses to run in production.
 */
export async function resetDatabase(databaseUrl: string): Promise<void> {
  if (process.env.NODE_ENV === "production")
    throw new Error("Refusing to reset a database in production.");
  const target = new URL(databaseUrl);
  const name = decodeURIComponent(target.pathname.slice(1));
  if (!/^[a-z0-9_]+_(dev|test)$/.test(name)) {
    throw new Error(
      `Refusing to reset "${name}": only databases ending in _dev or _test can be reset.`,
    );
  }
  const maintenance = new URL(databaseUrl);
  maintenance.pathname = "/postgres";
  const client = new pg.Client({ connectionString: maintenance.toString() });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`);
  } finally {
    await client.end();
  }
}
