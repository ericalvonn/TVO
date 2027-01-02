/**
 * Gives every made-up person in a development database the same password, so the
 * app can be tried without opening an invitation for each. Refuses any database
 * whose name doesn't end in _dev.
 *
 *   DEV_PASSWORD='three or four words' tsx scripts/dev-passwords.ts
 */
import pg from "pg";
import { hashPassword } from "better-auth/crypto";
import { passwordProblem } from "../src/auth/passwords.js";

const url = process.env.DATABASE_URL;
const password = process.env.DEV_PASSWORD ?? "";
if (!url || !new URL(url).pathname.endsWith("_dev") || process.env.NODE_ENV === "production")
  throw new Error("Only for a development database (its name ends in _dev).");
const problem = passwordProblem(password);
if (problem) throw new Error(`DEV_PASSWORD: ${problem}`);

const db = new pg.Client({ connectionString: url });
await db.connect();
const { rowCount } = await db.query(
  `INSERT INTO auth.accounts (user_id, account_id, provider_id, password)
   SELECT id, id::text, 'credential', $1 FROM public.users
   ON CONFLICT (user_id) WHERE provider_id = 'credential' DO UPDATE SET password = excluded.password`,
  [await hashPassword(password)],
);
await db.query("DELETE FROM auth.temp_passwords");
await db.end();
console.log(`${rowCount} people can sign in with DEV_PASSWORD.`);
