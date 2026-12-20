import pg from "pg";
import { afterAll, expect, it } from "vitest";
import { createPool } from "../src/client.js";
import { ADMIN_URL, APP_URL } from "./env.js";

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
afterAll(() => admin.end());

it("survives the database closing an idle connection, and reconnects", async () => {
  const pool = createPool(APP_URL, 1);
  const { rows } = await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  // Like a Postgres restart or failover: the server ends the idle connection.
  await admin.query("SELECT pg_terminate_backend($1)", [rows[0]!.pid]);
  await new Promise((r) => setTimeout(r, 200));
  const again = await pool.query<{ ok: number }>("SELECT 1 AS ok");
  expect(again.rows[0]!.ok).toBe(1);
  await pool.end();
});
