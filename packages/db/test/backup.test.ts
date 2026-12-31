/**
 * Phase 10 part 3: the nightly backup to Backblaze B2 and the restore from it,
 * against the test database, with B2 and R2 played by an in-memory
 * S3-compatible bucket.
 */
import { randomBytes } from "node:crypto";
import { S3Bucket } from "@pb/providers";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  backupKey,
  decryptBackup,
  encryptBackup,
  b2From,
  restoreFromB2,
  runBackup,
  scrub,
  splitPassword,
} from "../src/index.js";
import { ADMIN_URL, PASSWORDS, dbUrl } from "./env.js";

const KEY = randomBytes(32).toString("base64");

/** A bucket held in memory, answering the S3 requests S3Bucket makes. */
function fakeBucket(name: string, opts: { refuse?: number } = {}) {
  const objects = new Map<string, { body: Uint8Array; lastModified: Date }>();
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = decodeURIComponent(url.pathname.slice(`/${name}/`.length));
    const method = init?.method ?? "GET";
    if (opts.refuse && method === "PUT") return new Response("", { status: opts.refuse });
    if (method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const rows = [...objects]
        .filter(([k]) => k.startsWith(prefix))
        .map(
          ([k, o]) =>
            `<Contents><Key>${esc(k)}</Key><Size>${o.body.byteLength}</Size><LastModified>${o.lastModified.toISOString()}</LastModified></Contents>`,
        );
      return new Response(
        `<ListBucketResult><IsTruncated>false</IsTruncated>${rows.join("")}</ListBucketResult>`,
      );
    }
    if (method === "GET") {
      const o = objects.get(key);
      return o ? new Response(o.body) : new Response("", { status: 404 });
    }
    if (method === "PUT") {
      objects.set(key, {
        body: new Uint8Array(init!.body as Uint8Array),
        lastModified: new Date(),
      });
      return new Response("");
    }
    if (method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response("", { status: 405 });
  }) as typeof fetch;
  const bucket = new S3Bucket(
    {
      endpoint: "https://s3.example.test",
      region: "auto",
      bucket: name,
      accessKeyId: "KEY",
      secretAccessKey: "SECRET",
    },
    fetcher,
  );
  return { bucket, objects };
}

async function query(sqlText: string, params: unknown[] = [], url = ADMIN_URL) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await c.query(sqlText, params);
  } finally {
    await c.end();
  }
}

const SCRATCH = "pb_db_b2_restore";
const SCRATCH_URL = dbUrl(SCRATCH);
const cleanEvents = () =>
  query(
    "DELETE FROM system_events WHERE kind IN ('backup_completed', 'backup_failed') OR source = 'restore-from-b2'",
  );

beforeAll(cleanEvents);
afterAll(async () => {
  await query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`, [], dbUrl("postgres"));
  await cleanEvents();
});

describe("backup encryption", () => {
  const key = backupKey(KEY);

  it("round-trips, and refuses a wrong key, a changed byte or another file", () => {
    const plain = Buffer.from("PGDMP pretend dump");
    const sealed = encryptBackup(plain, key);
    expect(sealed.includes(plain)).toBe(false);
    expect(decryptBackup(sealed, key).equals(plain)).toBe(true);
    // Two encryptions of the same dump differ (fresh IV each time).
    expect(encryptBackup(plain, key).equals(sealed)).toBe(false);

    expect(() => decryptBackup(sealed, backupKey(randomBytes(32).toString("base64")))).toThrow(
      /didn't decrypt/,
    );
    const changed = Buffer.from(sealed);
    changed[20] = changed[20]! ^ 1;
    expect(() => decryptBackup(changed, key)).toThrow(/didn't decrypt/);
    expect(() => decryptBackup(plain, key)).toThrow(/isn't a Proof & Batter backup/);
  });

  it("needs a 32-byte key", () => {
    expect(() => backupKey(undefined)).toThrow(/BACKUP_ENCRYPTION_KEY/);
    expect(() => backupKey(randomBytes(16).toString("base64"))).toThrow(/32 random bytes/);
  });

  it("keeps the database password off the command line", () => {
    const s = splitPassword("postgres://admin:s3cr%40t@db.internal:5432/railway");
    expect(s.url).toBe("postgres://admin@db.internal:5432/railway");
    expect(s.env.PGPASSWORD).toBe("s3cr@t");
  });
});

describe("pasted settings", () => {
  const b2 = {
    B2_ENDPOINT: "https://s3.us-east-005.backblazeb2.com",
    B2_REGION: "us-east-005",
    B2_BUCKET: "pb-staging-backups",
    B2_KEY_ID: "\n005exampleKeyId\n",
    B2_APPLICATION_KEY: " exampleApplicationKey \n",
  };

  it("trims a line break or spaces around a pasted value", async () => {
    let auth = "";
    const bucket = b2From(b2, (async (_url: string, init: RequestInit) => {
      auth = (init.headers as Record<string, string>).authorization ?? "";
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch);
    expect(await bucket.get("postgres/x.dump.enc")).toBeNull();
    expect(auth).toMatch(/^AWS4-HMAC-SHA256 Credential=005exampleKeyId\//);
  });

  it("names the setting when a space or line break sits inside it", () => {
    expect(() => b2From({ ...b2, B2_KEY_ID: "005example\nKeyId" })).toThrow(
      "B2_KEY_ID has a space or line break in it.",
    );
  });

  it("keeps signatures, credentials and database passwords out of error text", () => {
    const m = scrub(
      'Headers.append: "AWS4-HMAC-SHA256 Credential=005exampleKeyId/20261231/us-east-005/s3/aws4_request, Signature=abc123" is an invalid header value. postgres://admin:hunter2@db:5432/railway',
    );
    expect(m).not.toMatch(/005exampleKeyId|abc123|hunter2/);
    expect(m).toContain("[signature removed]");
    expect(m).toContain("postgres://admin:[removed]@db:5432/railway");
  });
});

describe("nightly backup", () => {
  const b2 = fakeBucket("pb-staging-backups");
  const r2 = fakeBucket("pb-staging-files");
  const env = { DATABASE_URL: ADMIN_URL, BACKUP_ENCRYPTION_KEY: KEY };
  const now = () => new Date("2026-12-31T09:00:00.000Z");

  beforeAll(async () => {
    await r2.bucket.put("orgs/1/vault/a.pdf", new Uint8Array([1, 2, 3]));
    await r2.bucket.put("orgs/2/logo.png", new Uint8Array([4, 5]));
  });

  it("dumps, encrypts and uploads the database, copies the files, and records it", async () => {
    const r = await runBackup(env, { dest: b2.bucket, files: r2.bucket, now });
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({
      ok: true,
      dumpKey: "postgres/2026-12-31T09-00-00-000Z.dump.enc",
      filesTotal: 2,
      filesCopied: 2,
      filesRemoved: 0,
    });
    const sealed = b2.objects.get(r.dumpKey!)!.body;
    expect(r.dumpBytes).toBe(sealed.byteLength);
    // Unreadable as stored; a real pg_dump custom-format file once decrypted.
    expect(Buffer.from(sealed).includes(Buffer.from("PGDMP"))).toBe(false);
    expect(decryptBackup(sealed, backupKey(KEY)).subarray(0, 5).toString()).toBe("PGDMP");
    expect([...b2.objects.keys()].filter((k) => k.startsWith("files/")).sort()).toEqual([
      "files/orgs/1/vault/a.pdf",
      "files/orgs/2/logo.png",
    ]);

    const ev = await query(
      "SELECT detail FROM system_events WHERE kind = 'backup_completed' ORDER BY at DESC LIMIT 1",
    );
    expect(ev.rows[0].detail).toMatchObject({ ok: true, dumpKey: r.dumpKey, filesCopied: 2 });
  });

  it("copies only what changed, and drops what R2 no longer has", async () => {
    expect(await runBackup(env, { dest: b2.bucket, files: r2.bucket, now })).toMatchObject({
      ok: true,
      filesCopied: 0,
      filesRemoved: 0,
    });

    await new Promise((r) => setTimeout(r, 5));
    await r2.bucket.put("orgs/1/vault/a.pdf", new Uint8Array([9, 9, 9, 9]));
    await r2.bucket.delete("orgs/2/logo.png");
    const r = await runBackup(env, { dest: b2.bucket, files: r2.bucket, now });
    expect(r).toMatchObject({ ok: true, filesTotal: 1, filesCopied: 1, filesRemoved: 1 });
    expect([...b2.objects.get("files/orgs/1/vault/a.pdf")!.body]).toEqual([9, 9, 9, 9]);
    expect(b2.objects.has("files/orgs/2/logo.png")).toBe(false);
  });

  it("records a failure in plain words, without the password, and System health shows both", async () => {
    const refusing = fakeBucket("pb-staging-backups", { refuse: 403 });
    const r = await runBackup(
      { DATABASE_URL: ADMIN_URL, BACKUP_ENCRYPTION_KEY: KEY },
      { dest: refusing.bucket, files: r2.bucket, now },
    );
    expect(r.ok).toBe(false);
    expect(r.error).toBe("pb-staging-backups refused the upload (403).");

    const h = await query(
      "SELECT set_config('app.job_worker', 'on', false), app.system_health() AS h",
    );
    const health = h.rows[0].h;
    expect(health.lastBackup.detail).toMatchObject({ ok: true, filesRemoved: 1 });
    expect(health.lastBackupFailure.detail).toMatchObject({
      ok: false,
      error: "pb-staging-backups refused the upload (403).",
    });
  });

  it("without the encryption key, uploads nothing and records why", async () => {
    const empty = fakeBucket("pb-staging-backups");
    const r = await runBackup(
      { DATABASE_URL: ADMIN_URL },
      { dest: empty.bucket, files: r2.bucket, now },
    );
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/BACKUP_ENCRYPTION_KEY/);
    expect(empty.objects.size).toBe(0);
  });

  it("restores the newest B2 dump into an empty database and checks it", async () => {
    await query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`, [], dbUrl("postgres"));
    await query(`CREATE DATABASE ${SCRATCH}`, [], dbUrl("postgres"));
    const renv = {
      DATABASE_URL: ADMIN_URL,
      RESTORE_URL: SCRATCH_URL,
      BACKUP_ENCRYPTION_KEY: KEY,
      APP_DB_PASSWORD: PASSWORDS.app,
      AUTH_DB_PASSWORD: PASSWORDS.auth,
    };
    const r = await restoreFromB2(renv, { dest: b2.bucket });
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.wallChecked).toBe(true);
    expect(r.dumpKey).toBe("postgres/2026-12-31T09-00-00-000Z.dump.enc");
    const ev = await query(
      "SELECT detail FROM system_events WHERE kind = 'restore_tested' AND source = 'restore-from-b2' ORDER BY at DESC LIMIT 1",
    );
    expect(ev.rows[0].detail).toMatchObject({ ok: true });

    // Not into a database that already holds tables, and never into the live one.
    await expect(restoreFromB2(renv, { dest: b2.bucket })).rejects.toThrow(/already holds tables/);
    await expect(
      restoreFromB2({ ...renv, RESTORE_URL: ADMIN_URL }, { dest: b2.bucket }),
    ).rejects.toThrow(/is the live database/);
  });
});
