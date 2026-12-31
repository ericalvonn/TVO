import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { S3Bucket, type BucketObject } from "@pb/providers";
import pg from "pg";
import { bootstrap } from "./bootstrap.js";
import { pgTools, recordRestoreTest, verifyRestore, type RestoreReport } from "./restore.js";

const run = promisify(execFile);

/**
 * Nightly backups to Backblaze B2, in addition to Railway's own.
 *
 * - The database: a pg_dump made with the server's own version of the tools,
 *   encrypted with BACKUP_ENCRYPTION_KEY (AES-256-GCM), uploaded as
 *   postgres/<time>.dump.enc. Without the key the copy can't be read; with a
 *   wrong key or a changed byte it refuses to decrypt.
 * - Uploaded files: every object in the R2 bucket is mirrored under files/,
 *   copying what's new or changed and deleting what R2 no longer has. B2
 *   keeps deleted and overwritten versions for 30 days (its lifecycle rule).
 *
 * Each run is recorded in system_events, where System health and the
 * monitor read it. `restoreFromB2` takes a dump back out into an empty
 * database and checks it with verifyRestore.
 */

const MAGIC = Buffer.from("PBBACKUP1");
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** One upload request; past this the job needs multipart uploads. */
const MAX_DUMP_BYTES = 2 * 1024 ** 3;
export const DUMP_PREFIX = "postgres/";
export const FILES_PREFIX = "files/";

export function backupKey(base64: string | undefined): Buffer {
  const key = Buffer.from(base64 ?? "", "base64");
  if (key.length !== 32)
    throw new Error(
      "BACKUP_ENCRYPTION_KEY must be 32 random bytes in base64 (openssl rand -base64 32).",
    );
  return key;
}

export function encryptBackup(plain: Uint8Array, key: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, body, cipher.getAuthTag()]);
}

export function decryptBackup(sealed: Uint8Array, key: Buffer): Buffer {
  const b = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  if (b.length < MAGIC.length + IV_BYTES + TAG_BYTES || !b.subarray(0, MAGIC.length).equals(MAGIC))
    throw new Error("This isn't a Proof & Batter backup file.");
  const iv = b.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
  const tag = b.subarray(b.length - TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([
      decipher.update(b.subarray(MAGIC.length + IV_BYTES, b.length - TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    throw new Error("The backup didn't decrypt: wrong BACKUP_ENCRYPTION_KEY, or the file changed.");
  }
}

/** The URL without its password, plus the password for PGPASSWORD, so neither the
 * command line nor an error message ever carries it. */
export function splitPassword(url: string): { url: string; env: NodeJS.ProcessEnv } {
  const u = new URL(url);
  const password = decodeURIComponent(u.password);
  u.password = "";
  return { url: u.toString(), env: { ...process.env, PGPASSWORD: password } };
}

export interface BackupEnv {
  DATABASE_URL: string;
  BACKUP_ENCRYPTION_KEY?: string;
  [name: string]: string | undefined;
}

function need(env: Record<string, string | undefined>, name: string): string {
  // Trimmed: values pasted into Railway often bring a line break with them.
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is not set.`);
  if (/\s/.test(v)) throw new Error(`${name} has a space or line break in it.`);
  return v;
}

/** Keeps request signatures and credentials out of logs and System health,
 * whatever a library puts in its error message. */
export function scrub(message: string): string {
  return message
    .replace(/AWS4-HMAC-SHA256[^"\n]*/g, "[signature removed]")
    .replace(/Credential=[^\s,"]*/g, "Credential=[removed]")
    .replace(/(postgres(?:ql)?:\/\/[^:/\s]+:)[^@\s]+@/g, "$1[removed]@");
}

/** The B2 bucket (S3-compatible API) the backups go to. */
export function b2From(env: Record<string, string | undefined>, fetcher?: typeof fetch) {
  return new S3Bucket(
    {
      endpoint: need(env, "B2_ENDPOINT"),
      region: need(env, "B2_REGION"),
      bucket: need(env, "B2_BUCKET"),
      accessKeyId: need(env, "B2_KEY_ID"),
      secretAccessKey: need(env, "B2_APPLICATION_KEY"),
    },
    fetcher,
  );
}

/** The R2 files bucket, read with the backup job's read-only token. */
export function filesFrom(env: Record<string, string | undefined>, fetcher?: typeof fetch) {
  return new S3Bucket(
    {
      endpoint: need(env, "S3_ENDPOINT"),
      region: need(env, "S3_REGION"),
      bucket: need(env, "S3_BUCKET"),
      accessKeyId: need(env, "S3_ACCESS_KEY_ID"),
      secretAccessKey: need(env, "S3_SECRET_ACCESS_KEY"),
    },
    fetcher,
  );
}

export interface BackupReport {
  ok: boolean;
  dumpKey?: string;
  dumpBytes?: number;
  filesTotal?: number;
  filesCopied?: number;
  filesRemoved?: number;
  seconds: number;
  error?: string;
}

async function record(
  adminUrl: string,
  kind: "backup_completed" | "backup_failed",
  r: BackupReport,
) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query(
      "INSERT INTO public.system_events (kind, source, detail) VALUES ($1, 'b2-backup', $2)",
      [kind, JSON.stringify(r)],
    );
  } finally {
    await c.end();
  }
}

/** Mirrors the R2 bucket under files/ in B2. Returns what it did. */
export async function mirrorFiles(source: S3Bucket, dest: S3Bucket) {
  const [have, backed] = await Promise.all([source.list(), dest.list(FILES_PREFIX)]);
  const copies = new Map<string, BucketObject>(
    backed.map((o) => [o.key.slice(FILES_PREFIX.length), o]),
  );
  let copied = 0;
  for (const o of have) {
    const b = copies.get(o.key);
    if (b && b.size === o.size && b.lastModified >= o.lastModified) continue;
    const body = await source.get(o.key);
    if (!body) continue; // deleted while we ran
    await dest.put(FILES_PREFIX + o.key, body);
    copied++;
  }
  const live = new Set(have.map((o) => o.key));
  let removed = 0;
  for (const key of copies.keys())
    if (!live.has(key)) {
      await dest.delete(FILES_PREFIX + key);
      removed++;
    }
  return { total: have.length, copied, removed };
}

/** The nightly job. Never throws: the result is recorded and returned. */
export async function runBackup(
  env: BackupEnv,
  o: {
    dest?: S3Bucket;
    files?: S3Bucket;
    now?: () => Date;
    log?: (m: string) => void;
  } = {},
): Promise<BackupReport> {
  const log = o.log ?? (() => undefined);
  const now = o.now ?? (() => new Date());
  const started = Date.now();
  const dir = await mkdtemp(path.join(tmpdir(), "pb-backup-"));
  const report: BackupReport = { ok: false, seconds: 0 };
  try {
    const key = backupKey(env.BACKUP_ENCRYPTION_KEY);
    const dest = o.dest ?? b2From(env);
    const files = o.files ?? filesFrom(env);

    log("Dumping the database…");
    const tools = await pgTools(env.DATABASE_URL);
    const file = path.join(dir, "backup.dump");
    const conn = splitPassword(env.DATABASE_URL);
    await run(tools.dump, ["--format=custom", "--file", file, "--dbname", conn.url], {
      env: conn.env,
    }).catch((e: { stderr?: string }) => {
      throw new Error(
        `pg_dump failed: ${String(e.stderr ?? "")
          .trim()
          .slice(0, 300)}`,
      );
    });
    const size = (await stat(file)).size;
    if (size > MAX_DUMP_BYTES)
      throw new Error(
        `The dump is ${size} bytes, over the 2 GB a single upload allows. The job needs multipart uploads.`,
      );
    const sealed = encryptBackup(await readFile(file), key);
    report.dumpKey = `${DUMP_PREFIX}${now().toISOString().replace(/[:.]/g, "-")}.dump.enc`;
    await dest.put(report.dumpKey, sealed);
    const listed = await dest.list(report.dumpKey);
    if (listed.find((x) => x.key === report.dumpKey)?.size !== sealed.length)
      throw new Error("The uploaded dump isn't in B2 at the right size.");
    report.dumpBytes = sealed.length;
    log(`Uploaded ${report.dumpKey} (${(sealed.length / 1024 / 1024).toFixed(1)} MB).`);

    log("Copying uploaded files…");
    const m = await mirrorFiles(files, dest);
    report.filesTotal = m.total;
    report.filesCopied = m.copied;
    report.filesRemoved = m.removed;
    log(`Files: ${m.total} in R2, ${m.copied} copied, ${m.removed} removed from the copy.`);
    report.ok = true;
  } catch (e) {
    report.error = scrub(e instanceof Error ? e.message : String(e)).slice(0, 500);
    log(`Backup failed: ${report.error}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
    report.seconds = Math.round((Date.now() - started) / 1000);
  }
  await record(env.DATABASE_URL, report.ok ? "backup_completed" : "backup_failed", report).catch(
    (e: unknown) =>
      log(`Couldn't record the result: ${scrub(e instanceof Error ? e.message : String(e))}`),
  );
  return report;
}

/** The newest dump in B2, or the one named. */
export async function pickDump(dest: S3Bucket, key?: string): Promise<string> {
  if (key) return key;
  const dumps = (await dest.list(DUMP_PREFIX)).filter((d) => d.key.endsWith(".dump.enc"));
  if (!dumps.length) throw new Error("There are no database backups in B2 yet.");
  dumps.sort((a, b) => (a.key < b.key ? 1 : -1));
  return dumps[0]!.key;
}

/**
 * Restores a B2 dump into an empty database (a new Postgres service), then
 * checks it against the live database and records the result. Refuses a
 * target that is the live database or already holds tables.
 */
export async function restoreFromB2(
  env: BackupEnv & { RESTORE_URL: string },
  o: { key?: string; dest?: S3Bucket; log?: (m: string) => void } = {},
): Promise<RestoreReport & { dumpKey: string }> {
  const log = o.log ?? (() => undefined);
  const started = Date.now();
  const live = new URL(env.DATABASE_URL);
  const target = new URL(env.RESTORE_URL);
  if (live.host === target.host && live.pathname === target.pathname)
    throw new Error("RESTORE_URL is the live database. Restore into a new, empty database.");
  const c = new pg.Client({ connectionString: env.RESTORE_URL });
  await c.connect();
  try {
    const n = await c.query<{ n: string }>(
      "SELECT count(*) AS n FROM pg_tables WHERE schemaname IN ('public', 'auth', 'app')",
    );
    if (Number(n.rows[0]!.n) > 0)
      throw new Error("The RESTORE_URL database already holds tables. Use a new, empty one.");
  } finally {
    await c.end();
  }

  const key = backupKey(env.BACKUP_ENCRYPTION_KEY);
  const dest = o.dest ?? b2From(env);
  const dumpKey = await pickDump(dest, o.key);
  log(`Downloading ${dumpKey}…`);
  const sealed = await dest.get(dumpKey);
  if (!sealed) throw new Error(`${dumpKey} isn't in B2.`);
  const dir = await mkdtemp(path.join(tmpdir(), "pb-restore-b2-"));
  try {
    const file = path.join(dir, "backup.dump");
    await writeFile(file, decryptBackup(sealed, key), { mode: 0o600 });
    // The dump's tables belong to the app's roles, which a new server lacks.
    await bootstrap(env.RESTORE_URL, {
      app: need(env, "APP_DB_PASSWORD"),
      auth: need(env, "AUTH_DB_PASSWORD"),
    });
    log("Restoring…");
    const tools = await pgTools(env.RESTORE_URL);
    const conn = splitPassword(env.RESTORE_URL);
    await run(tools.restore, ["--exit-on-error", "--dbname", conn.url, file], {
      env: conn.env,
    }).catch((e: { stderr?: string }) => {
      throw new Error(
        `pg_restore failed: ${String(e.stderr ?? "")
          .trim()
          .slice(0, 300)}`,
      );
    });
    log("Checking the restored copy…");
    const report = await verifyRestore(env.DATABASE_URL, env.RESTORE_URL);
    report.backupBytes = sealed.byteLength;
    report.seconds = Math.round((Date.now() - started) / 1000);
    await recordRestoreTest(env.DATABASE_URL, report, "restore-from-b2");
    return { ...report, dumpKey };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
