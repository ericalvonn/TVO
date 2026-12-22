import pg from "pg";
import { bootstrap, migrate, resetDatabase, seed } from "../src/index.js";
import { ADMIN_URL, PASSWORDS } from "./env.js";

export default async function setup(): Promise<void> {
  await resetDatabase(ADMIN_URL);
  await bootstrap(ADMIN_URL, PASSWORDS);
  await migrate(ADMIN_URL);
  await seed(ADMIN_URL);

  // A stand-in for Phase 1 client-record tables (contacts, items...), protected
  // by the same standard policy those tables will use.
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  await c.query(`
    CREATE TABLE test_client_records (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES organizations(id),
      note text NOT NULL
    );
    SELECT app.enable_org_rls('test_client_records');
    GRANT SELECT, INSERT, UPDATE, DELETE ON test_client_records TO app_user;
    INSERT INTO test_client_records (org_id, note)
      SELECT id, 'record of ' || slug FROM organizations;
    INSERT INTO users (email, name) VALUES ('outsider@nowhere.example', 'Outsider');
  `);
  await c.end();
}
