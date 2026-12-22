import { bootstrap, migrate, resetDatabase, seed } from "@pb/db";
import { ADMIN_URL, PASSWORDS } from "./env.js";

export default async function setup(): Promise<void> {
  await resetDatabase(ADMIN_URL);
  await bootstrap(ADMIN_URL, PASSWORDS);
  await migrate(ADMIN_URL);
  await seed(ADMIN_URL);
}
