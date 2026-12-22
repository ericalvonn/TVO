import { roleUrl } from "../src/bootstrap.js";

/** Test database settings. Override the server with TEST_DATABASE_ADMIN_URL. */
const server = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres@localhost:5432/postgres";

export function dbUrl(name: string): string {
  const u = new URL(server);
  u.pathname = `/${name}`;
  return u.toString();
}

export const ADMIN_URL = dbUrl("pb_db_test");
export const PASSWORDS = { app: "test-app-password-0001", auth: "test-auth-password-0001" };
export const APP_URL = roleUrl(ADMIN_URL, "app_user", PASSWORDS.app);
export const AUTH_URL = roleUrl(ADMIN_URL, "app_auth", PASSWORDS.auth);
