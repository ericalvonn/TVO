/**
 * Database commands. Usage: tsx src/cli/run.ts <bootstrap|migrate|seed|reset|setup>
 *   DATABASE_URL       administrator connection (migrations owner)
 *   APP_DB_PASSWORD    password for the app_user login role
 *   AUTH_DB_PASSWORD   password for the app_auth login role
 */
import { bootstrap, migrate, resetDatabase, seed } from "../index.js";

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is not set.`);
    process.exit(1);
  }
  return v;
}

const command = process.argv[2];
const url = need("DATABASE_URL");
const passwords = () => ({ app: need("APP_DB_PASSWORD"), auth: need("AUTH_DB_PASSWORD") });

switch (command) {
  case "bootstrap":
    await bootstrap(url, passwords());
    console.log("Database roles are ready.");
    break;
  case "migrate": {
    const applied = await migrate(url, { log: console.log });
    console.log(
      applied.length ? `Applied ${applied.length} migration(s).` : "Database is up to date.",
    );
    break;
  }
  case "seed":
    await seed(url);
    console.log("Seed data loaded.");
    break;
  case "reset":
    await resetDatabase(url);
    console.log("Database recreated.");
    break;
  case "setup":
    await resetDatabase(url);
    await bootstrap(url, passwords());
    await migrate(url, { log: console.log });
    await seed(url);
    console.log("Fresh database is ready.");
    break;
  default:
    console.error("Usage: run.ts <bootstrap|migrate|seed|reset|setup>");
    process.exit(1);
}
