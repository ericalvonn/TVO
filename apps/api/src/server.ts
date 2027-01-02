import pg from "pg";
import { createPool, keepPoolAlive } from "@pb/db";
import { createProviders } from "@pb/providers";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { welcomeAdmins } from "./auth/first-admins.js";
import { finishReporting, startReporting } from "./lib/reporting.js";

const report = startReporting(process.env);
const config = loadConfig();
const appPool = createPool(config.APP_DATABASE_URL, 10);
// The sign-in service's tables live in the auth schema.
const authPool = keepPoolAlive(
  new pg.Pool({
    connectionString: config.AUTH_DATABASE_URL,
    max: 5,
    options: "-c search_path=auth,public",
  }),
  "auth",
);

const { server, services } = buildApp({
  config,
  appPool,
  authPool,
  providers: createProviders(process.env),
  logger: true,
  report,
  // Set WORKER=off on extra API instances that should only serve requests.
  runWorker: process.env.WORKER !== "off",
});

const shutdown = async () => {
  await server.close();
  await Promise.all([appPool.end(), authPool.end()]);
  await finishReporting();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await server.listen({ port: config.PORT, host: "0.0.0.0" });
await welcomeAdmins(services).then(
  (n) => n && server.log.info({ sent: n }, "temporary passwords sent to studio admins"),
  (e) => server.log.warn({ error: String(e) }, "sending studio admins a temporary password failed"),
);
