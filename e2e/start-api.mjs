/**
 * Starts the API for the end-to-end tests: builds a fresh database from
 * migrations and fictional seed data, then runs the API with its log written to
 * e2e/.out/api.log, where the development email stand-in prints every email.
 *
 * Secrets are generated for each run and never written to disk. The database
 * name ends in _dev because setup refuses to reset any other database.
 */
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "e2e", ".out");
fs.mkdirSync(out, { recursive: true });
// The database starts over, so the passwords and sign-ins saved for the last one are no use.
fs.rmSync(path.join(out, "auth"), { recursive: true, force: true });

const admin = process.env.E2E_DATABASE_ADMIN_URL ?? "postgres://postgres@localhost:5432/postgres";
const dbUrl = (user, db) => {
  const u = new URL(admin);
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  u.pathname = `/${db}`;
  return u.toString();
};
const db = "pb_e2e_dev";
const appPassword = crypto.randomBytes(18).toString("hex");
const authPassword = crypto.randomBytes(18).toString("hex");

const env = {
  ...process.env,
  NODE_ENV: "development",
  PORT: "4000",
  DATABASE_URL: dbUrl(null, db),
  APP_DB_PASSWORD: appPassword,
  AUTH_DB_PASSWORD: authPassword,
  APP_DATABASE_URL: dbUrl({ name: "app_user", password: appPassword }, db),
  AUTH_DATABASE_URL: dbUrl({ name: "app_auth", password: authPassword }, db),
  AUTH_SECRET: crypto.randomBytes(48).toString("base64"),
  ENCRYPTION_KEYS: `k1:${crypto.randomBytes(32).toString("base64")}`,
  DASHBOARD_URL: "http://localhost:3000",
  PORTAL_URL: "http://localhost:3001",
  API_PUBLIC_URL: "http://localhost:4000",
  EMAIL_PROVIDER: "console",
  STORAGE_PROVIDER: "local-disk",
  STORAGE_DIR: path.join(out, "storage"),
  STORAGE_SIGNING_SECRET: crypto.randomBytes(18).toString("hex"),
  CALENDAR_TEST: "on",
  WORKER: "on",
  ROADMAP_DRAFTER: "test",
  RESPONSE_DRAFTER: "test",
};
// Never let a real provider key from the shell reach the test stack.
for (const k of [
  "ANTHROPIC_API_KEY",
  "RESEND_API_KEY",
  "STRIPE_SECRET_KEY",
  "TWILIO_AUTH_TOKEN",
  "S3_SECRET_ACCESS_KEY",
  "PAYMENTS_PROVIDER",
  "SMS_PROVIDER",
]) {
  delete env[k];
}

const setup = spawnSync("pnpm", ["--filter", "@pb/db", "run", "setup"], {
  cwd: root,
  env,
  stdio: "inherit",
});
if (setup.status !== 0) process.exit(setup.status ?? 1);

// Everyone made up starts with the same password (e2e/helpers.ts). Invitations and
// temporary passwords have their own test.
const people = spawnSync("npx", ["tsx", "scripts/dev-passwords.ts"], {
  cwd: path.join(root, "apps", "api"),
  env: { ...env, DEV_PASSWORD: "copper kettle harbor moss" },
  stdio: "inherit",
});
if (people.status !== 0) process.exit(people.status ?? 1);

// The API serves the widget scripts from packages/widgets/dist, which is not
// committed. Railway builds it (apps/api/railway.json); so must a test run.
const widgets = spawnSync("pnpm", ["--filter", "@pb/widgets", "build"], {
  cwd: root,
  stdio: "inherit",
});
if (widgets.status !== 0) process.exit(widgets.status ?? 1);

const log = fs.openSync(path.join(out, "api.log"), "w");
const api = spawn("npx", ["tsx", "src/server.ts"], {
  cwd: path.join(root, "apps", "api"),
  env,
  stdio: ["ignore", log, log],
});
const stop = () => api.kill("SIGTERM");
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
api.on("exit", (code) => process.exit(code ?? 0));
