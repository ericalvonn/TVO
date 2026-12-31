import { execFile } from "node:child_process";
import { access, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import pg from "pg";

const run = promisify(execFile);

/**
 * Backup restore checks. `verifyRestore` compares a restored copy with the
 * live database: the same migrations, the same tables with the same row
 * counts, row security still on and forced with the same policies, and the
 * walls between organizations still holding for app_user. `restoreDrill`
 * makes a fresh backup with pg_dump, restores it into a scratch database on
 * the same server, verifies it, records the result, and drops the copy.
 */

export interface RestoreReport {
  ok: boolean;
  tables: number;
  rows: number;
  problems: string[];
  wallChecked: boolean;
  backupBytes?: number;
  seconds?: number;
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

interface Snapshot {
  migrations: string[];
  tables: Map<string, { rows: number; rls: boolean; forced: boolean; policies: number }>;
  functions: number;
}

async function snapshot(c: pg.Client): Promise<Snapshot> {
  const migrations = (
    await c.query<{ m: string }>(
      "SELECT name || ':' || checksum AS m FROM public.schema_migrations ORDER BY name",
    )
  ).rows.map((r) => r.m);
  const meta = await c.query<{ name: string; rls: boolean; forced: boolean; policies: string }>(`
    SELECT n.nspname || '.' || t.relname AS name, t.relrowsecurity AS rls, t.relforcerowsecurity AS forced,
           (SELECT count(*) FROM pg_policy p WHERE p.polrelid = t.oid) AS policies
    FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE t.relkind = 'r' AND n.nspname IN ('public', 'auth', 'app')
    ORDER BY 1`);
  const tables = new Map<
    string,
    { rows: number; rls: boolean; forced: boolean; policies: number }
  >();
  for (const t of meta.rows) {
    const [schema, table] = t.name.split(".") as [string, string];
    const n = await c.query<{ n: string }>(
      `SELECT count(*) AS n FROM ${c.escapeIdentifier(schema)}.${c.escapeIdentifier(table)}`,
    );
    tables.set(t.name, {
      rows: Number(n.rows[0]!.n),
      rls: t.rls,
      forced: t.forced,
      policies: Number(t.policies),
    });
  }
  const functions = Number(
    (
      await c.query<{ n: string }>(
        "SELECT count(*) AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app'",
      )
    ).rows[0]!.n,
  );
  return { migrations, tables, functions };
}

/**
 * As app_user, a member of one organization sees none of another's contacts
 * in the restored copy. Skipped (and reported) when there aren't two
 * organizations with contacts to compare.
 */
async function wallHolds(c: pg.Client): Promise<boolean | null> {
  const pick = await c.query<{ user_id: string; mine: string; other: string }>(`
    SELECT m.user_id, m.org_id AS mine, o.id AS other
    FROM memberships m
    JOIN organizations o ON o.id <> m.org_id
    WHERE m.status = 'active'
      AND (SELECT count(*) FROM memberships x WHERE x.user_id = m.user_id) = 1
      AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.platform_role IS NOT NULL)
      AND EXISTS (SELECT 1 FROM contacts k WHERE k.org_id = o.id)
    LIMIT 1`);
  const p = pick.rows[0];
  if (!p) return null;
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL ROLE app_user");
    await c.query("SELECT set_config('app.user_id', $1, true)", [p.user_id]);
    const leak = await c.query<{ n: string }>(
      "SELECT count(*) AS n FROM contacts WHERE org_id = $1",
      [p.other],
    );
    const orgs = await c.query<{ n: string }>(
      "SELECT count(*) AS n FROM organizations WHERE id <> $1",
      [p.mine],
    );
    return Number(leak.rows[0]!.n) === 0 && Number(orgs.rows[0]!.n) === 0;
  } finally {
    await c.query("ROLLBACK");
  }
}

export async function verifyRestore(liveUrl: string, restoredUrl: string): Promise<RestoreReport> {
  const [live, copy] = await Promise.all([
    withClient(liveUrl, snapshot),
    withClient(restoredUrl, snapshot),
  ]);
  const problems: string[] = [];
  if (live.migrations.join("|") !== copy.migrations.join("|"))
    problems.push("The restored copy's migrations don't match the live database.");
  if (live.functions !== copy.functions)
    problems.push(
      `The restored copy has ${copy.functions} database functions; live has ${live.functions}.`,
    );
  let rows = 0;
  for (const [name, t] of live.tables) {
    const r = copy.tables.get(name);
    if (!r) {
      problems.push(`Table ${name} is missing from the restored copy.`);
      continue;
    }
    rows += r.rows;
    // Rows written to the live database during the drill (sessions, jobs,
    // heartbeats) are expected; anything fewer in the copy is not.
    if (
      r.rows < t.rows &&
      !/^(auth\.(sessions|verifications|rate_limits)|public\.(jobs|system_heartbeats|system_events|form_rate_limits))$/.test(
        name,
      )
    )
      problems.push(`Table ${name} has ${r.rows} rows in the copy and ${t.rows} live.`);
    if (r.rls !== t.rls || r.forced !== t.forced)
      problems.push(`Row security on ${name} changed in the restored copy.`);
    if (r.policies !== t.policies)
      problems.push(`Table ${name} has ${r.policies} policies in the copy and ${t.policies} live.`);
  }
  for (const name of copy.tables.keys())
    if (!live.tables.has(name)) problems.push(`The restored copy has an extra table, ${name}.`);
  const wall = await withClient(restoredUrl, wallHolds);
  if (wall === false)
    problems.push("The wall between organizations does not hold in the restored copy.");
  return {
    ok: problems.length === 0,
    tables: copy.tables.size,
    rows,
    problems,
    wallChecked: wall !== null,
  };
}

/** Records a drill's result, so System health and the monitor can see it. */
export async function recordRestoreTest(
  liveUrl: string,
  r: RestoreReport,
  source: "restore-drill" | "restore-from-b2" = "restore-drill",
) {
  await withClient(liveUrl, (c) =>
    c.query(
      "INSERT INTO public.system_events (kind, source, detail) VALUES ('restore_tested', $2, $1)",
      [
        JSON.stringify({
          ok: r.ok,
          tables: r.tables,
          rows: r.rows,
          wallChecked: r.wallChecked,
          backupBytes: r.backupBytes,
          seconds: r.seconds,
          problems: r.problems.slice(0, 10),
        }),
        source,
      ],
    ),
  );
}

/**
 * pg_dump and pg_restore of the server's own major version. A newer pg_dump
 * writes settings an older server refuses on restore (Postgres 17's
 * transaction_timeout on a 16 server), so the tools must not be newer.
 * Order: PG_BIN, then the Debian and Ubuntu layout for that version, then PATH.
 */
export async function pgTools(url: string): Promise<{ dump: string; restore: string }> {
  const major = await withClient(url, async (c) =>
    Math.floor(
      Number((await c.query("SHOW server_version_num")).rows[0].server_version_num) / 10000,
    ),
  );
  const dirs = [process.env.PG_BIN, `/usr/lib/postgresql/${major}/bin`].filter(Boolean) as string[];
  let dir: string | null = null;
  for (const d of dirs) {
    if (
      await access(path.join(d, "pg_dump")).then(
        () => true,
        () => false,
      )
    ) {
      dir = d;
      break;
    }
  }
  const dump = dir ? path.join(dir, "pg_dump") : "pg_dump";
  const restore = dir ? path.join(dir, "pg_restore") : "pg_restore";
  const { stdout } = await run(dump, ["--version"]);
  const toolMajor = Number(/(\d+)(\.\d+)?/.exec(stdout)?.[1]);
  if (toolMajor > major)
    throw new Error(
      `pg_dump is version ${toolMajor} but the database is version ${major}, so the backup wouldn't restore. ` +
        `Install the version ${major} client tools, or set PG_BIN to their folder.`,
    );
  return { dump, restore };
}

export async function restoreDrill(
  liveUrl: string,
  opts: { keep?: boolean; scratchName?: string; log?: (m: string) => void } = {},
): Promise<RestoreReport> {
  const log = opts.log ?? (() => undefined);
  const started = Date.now();
  const live = new URL(liveUrl);
  const scratch =
    opts.scratchName ??
    `restore_drill_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}_${process.pid}`;
  const target = new URL(liveUrl);
  target.pathname = `/${scratch}`;
  const maintenance = new URL(liveUrl);
  maintenance.pathname = "/postgres";
  const dir = await mkdtemp(path.join(tmpdir(), "pb-restore-"));
  const file = path.join(dir, "backup.dump");
  try {
    log(`Backing up ${decodeURIComponent(live.pathname.slice(1))}…`);
    const tools = await pgTools(liveUrl);
    await run(tools.dump, ["--format=custom", "--file", file, "--dbname", liveUrl]);
    const backupBytes = (await stat(file)).size;
    log(`Backup is ${(backupBytes / 1024 / 1024).toFixed(1)} MB. Restoring into ${scratch}…`);
    await withClient(maintenance.toString(), async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${c.escapeIdentifier(scratch)} WITH (FORCE)`);
      await c.query(`CREATE DATABASE ${c.escapeIdentifier(scratch)}`);
    });
    await run(tools.restore, ["--exit-on-error", "--dbname", target.toString(), file]);
    log("Checking the restored copy…");
    const report = await verifyRestore(liveUrl, target.toString());
    report.backupBytes = backupBytes;
    report.seconds = Math.round((Date.now() - started) / 1000);
    await recordRestoreTest(liveUrl, report);
    return report;
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (!opts.keep)
      await withClient(maintenance.toString(), (c) =>
        c.query(`DROP DATABASE IF EXISTS ${c.escapeIdentifier(scratch)} WITH (FORCE)`),
      ).catch(() => undefined);
  }
}
