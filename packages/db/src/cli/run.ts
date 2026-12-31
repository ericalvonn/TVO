/**
 * Database commands. Usage: tsx src/cli/run.ts <bootstrap|migrate|seed|seed-staging|reset|setup|restore-drill|verify-restore>
 *   DATABASE_URL       administrator connection (migrations owner)
 *   APP_DB_PASSWORD    password for the app_user login role
 *   AUTH_DB_PASSWORD   password for the app_auth login role
 */
import {
  bootstrap,
  migrate,
  recordRestoreTest,
  resetDatabase,
  restoreDrill,
  seed,
  seedStaging,
  verifyRestore,
  type RestoreReport,
} from "../index.js";

function report(r: RestoreReport) {
  console.log(
    `${r.ok ? "Restore test passed" : "Restore test FAILED"}: ${r.tables} tables, ${r.rows} rows${
      r.wallChecked
        ? ", walls between organizations hold"
        : ", no two organizations to check walls with"
    }${r.seconds !== undefined ? `, ${r.seconds}s` : ""}.`,
  );
  for (const p of r.problems) console.log(`  - ${p}`);
  if (!r.ok) process.exit(1);
}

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
  // Railway's pre-deploy step: loads the seed once on staging, does nothing elsewhere.
  case "seed-staging":
    await seedStaging(url, console.log);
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
  // Backs up DATABASE_URL, restores it into a scratch database, checks it, records the result.
  case "restore-drill":
    report(await restoreDrill(url, { keep: process.argv.includes("--keep"), log: console.log }));
    break;
  // Checks a copy restored some other way (e.g. from Railway's backups) against DATABASE_URL.
  case "verify-restore": {
    const restored = process.argv[3] ?? need("RESTORED_DATABASE_URL");
    const r = await verifyRestore(url, restored);
    await recordRestoreTest(url, r);
    report(r);
    break;
  }
  default:
    console.error(
      "Usage: run.ts <bootstrap|migrate|seed|reset|setup|restore-drill|verify-restore>",
    );
    process.exit(1);
}
