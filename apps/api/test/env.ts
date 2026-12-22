import { roleUrl } from "@pb/db";

const server = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres@localhost:5432/postgres";
const u = new URL(server);
u.pathname = "/pb_api_test";

export const ADMIN_URL = u.toString();
export const PASSWORDS = { app: "test-app-password-0001", auth: "test-auth-password-0001" };
export const APP_URL = roleUrl(ADMIN_URL, "app_user", PASSWORDS.app);
export const AUTH_URL = roleUrl(ADMIN_URL, "app_auth", PASSWORDS.auth);
