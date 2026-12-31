/**
 * Phase 8 through the HTTP API: launch readiness.
 *  - Monitoring: the readiness check, the studio's System health page, rejected
 *    webhooks counted, and alert emails sent once per window.
 *  - Data export: every table holding an organization's records is in the
 *    handover export, with every row the database holds for it, no other
 *    organization's rows, and no keys to links, inboxes or calendars.
 *  - Legal links: Proof & Batter's own, and each organization's privacy policy.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Monitor, problems, type Health } from "../src/jobs/monitor.js";
import { EXPORT_EXCLUDED, EXPORT_TABLES } from "../src/routes/transfer.js";
import { Browser, config, harness, signedIn, type Harness } from "./harness.js";
import { zipEntries } from "./unzip.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let avery: B, olivia: B, marcus: B, nia: B;

const NS = "northside-neighbors";
const MAG = "magnolia-notary";

beforeAll(async () => {
  h = await harness();
  avery = await signedIn(h, "avery.admin@proofandbatter.example");
  olivia = await signedIn(h, "olivia.owner@northside.example.org");
  marcus = await signedIn(h, "marcus.manager@northside.example.org");
  nia = await signedIn(h, "nia.owner@magnolianotary.example.com");
});
afterAll(async () => {
  await h.admin.query("DELETE FROM system_events");
  await h.admin.query("DELETE FROM system_heartbeats");
  await h.admin.query(
    "UPDATE organizations SET branding = branding - 'privacyUrl' WHERE slug = $1",
    [MAG],
  );
  await h.close();
});

describe("monitoring", () => {
  // Test files share one database: start from no events and no failed jobs.
  beforeAll(async () => {
    await h.admin.query("DELETE FROM system_events");
    await h.admin.query(
      "UPDATE jobs SET failed_at = now() - interval '8 days' WHERE failed_at IS NOT NULL",
    );
    await h.admin.query(
      "UPDATE jobs SET run_at = now() WHERE done_at IS NULL AND failed_at IS NULL AND run_at < now()",
    );
  });
  it("the readiness check passes and says only what's failing", async () => {
    const r = await new Browser(h).get("/api/health/ready");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, failing: [] });
    expect((await new Browser(h).get("/api/health")).status).toBe(200);
  });

  it("System health is for studio admins", async () => {
    expect((await olivia.get("/api/studio/system")).status).toBe(403);
    expect((await new Browser(h).get("/api/studio/system")).status).toBe(401);
    await h.app.worker.runOnce();
    const r = await avery.get("/api/studio/system");
    expect(r.status).toBe(200);
    expect(r.json.lastBeatAt).toBeTruthy();
    expect(r.json.providers).toMatchObject({
      email: "memory",
      sms: "memory",
      storage: "local-disk",
    });
    expect(r.json.alertTo).toContain("avery.admin@proofandbatter.example");
    expect(r.json.problems).toEqual([]);
  });

  it("counts rejected webhooks and alerts the studio once per hour", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await new Browser(h).request(
        "POST",
        "/api/webhooks/sms",
        undefined,
        {
          body: JSON.stringify({ kind: "status", id: "x", status: "delivered" }),
          contentType: "application/json",
        },
        { "x-memory-signature": "forged" },
      );
      expect(r.status).toBe(401);
    }
    // Recorded after the response goes out.
    await new Promise((r) => setTimeout(r, 300));
    const health = await avery.get("/api/studio/system");
    expect(health.json.webhooks.sms).toBe(5);
    expect(health.json.problems.map((p: { key: string }) => p.key)).toContain(
      "webhook_rejected:sms",
    );

    h.email.clear();
    const monitor = new Monitor({ db: h.app.db, email: h.email, config, expectWorker: false });
    const sent = await monitor.checkOnce();
    expect(sent.map((p) => p.key)).toEqual(["webhook_rejected:sms"]);
    const mail = h.email.lastTo("avery.admin@proofandbatter.example");
    expect(mail?.subject).toBe("Alert: sms webhooks are being rejected");
    expect(mail?.text).toMatch(/5 sms webhooks failed their signature check/);
    expect(mail?.text).toContain("/studio/system");
    // A second check inside the hour sends nothing more, from this or any other instance.
    expect(
      await new Monitor({ db: h.app.db, email: h.email, config, expectWorker: false }).checkOnce(),
    ).toEqual([]);
    const alerts = await avery.get("/api/studio/system");
    expect(alerts.json.alerts[0].detail.title).toBe("sms webhooks are being rejected");
  });

  it("alerts when the worker stops checking in", async () => {
    await h.admin.query("UPDATE system_heartbeats SET beat_at = now() - interval '25 minutes'");
    h.email.clear();
    const monitor = new Monitor({
      db: h.app.db,
      email: h.email,
      config,
      expectWorker: true,
      startedAt: Date.now() - 3600_000,
    });
    const sent = await monitor.checkOnce();
    expect(sent.map((p) => p.key)).toContain("worker_stalled");
    expect(h.email.lastTo("avery.admin@proofandbatter.example")?.text).toMatch(
      /No background worker has checked in for 25 minutes/,
    );
  });

  it("reads problems in plain words", () => {
    const now = Date.parse("2026-12-22T18:00:00Z");
    const base: Health = {
      checkedAt: new Date(now).toISOString(),
      lastBeatAt: new Date(now - 60_000).toISOString(),
      workers: [],
      jobs: {
        waiting: 0,
        overdue: 0,
        oldestOverdueAt: null,
        failedLastDay: 0,
        retrying: 0,
        recentFailures: [],
      },
      webhooks: {},
      serverErrorsLastHour: 0,
      serverErrors: [],
      alerts: [],
      lastRestoreTest: { at: new Date(now - 86400_000).toISOString(), detail: {} },
      // Phase 10: a healthy production reading includes last night's B2 backup.
      lastBackup: { at: new Date(now - 20 * 3600_000).toISOString(), detail: { ok: true } },
      lastBackupFailure: null,
      alertTo: [],
    };
    const opts = {
      now,
      startedAt: 0,
      expectWorker: true,
      production: true,
      config: { ...config, PRIVACY_URL: "https://p.example", TERMS_URL: "https://t.example" },
    };
    expect(problems(base, opts)).toEqual([]);
    const bad: Health = {
      ...base,
      jobs: {
        ...base.jobs,
        overdue: 3,
        oldestOverdueAt: new Date(now - 40 * 60_000).toISOString(),
        recentFailures: [
          {
            id: 1,
            kind: "sms.send",
            attempts: 5,
            error: "Twilio said no",
            failedAt: new Date(now - 60_000).toISOString(),
          },
        ],
      },
      serverErrorsLastHour: 7,
      serverErrors: [{ route: "GET /api/ws/:slug/texting", at: base.checkedAt, detail: {} }],
      lastRestoreTest: null,
    };
    const found = problems(bad, { ...opts, config });
    expect(found.map((p) => p.key)).toEqual([
      "jobs_overdue",
      "jobs_failed",
      "server_errors",
      "restore_test",
      "legal_links",
    ]);
    expect(found[0]!.detail).toBe("3 jobs are overdue; the oldest was due 40 minutes ago.");
    expect(found[1]!.detail).toMatch(/sms\.send\. Latest error: Twilio said no/);
    // Development doesn't nag about restore tests or legal links.
    expect(problems(bad, { ...opts, production: false }).map((p) => p.key)).toEqual([
      "jobs_overdue",
      "jobs_failed",
      "server_errors",
    ]);
  });

  it("alerts in production when no B2 backup has succeeded in 36 hours", () => {
    const now = Date.parse("2026-12-31T18:00:00Z");
    const healthy: Health = {
      checkedAt: new Date(now).toISOString(),
      lastBeatAt: new Date(now - 60_000).toISOString(),
      workers: [],
      jobs: {
        waiting: 0,
        overdue: 0,
        oldestOverdueAt: null,
        failedLastDay: 0,
        retrying: 0,
        recentFailures: [],
      },
      webhooks: {},
      serverErrorsLastHour: 0,
      serverErrors: [],
      alerts: [],
      lastRestoreTest: { at: new Date(now - 86400_000).toISOString(), detail: {} },
      lastBackup: { at: new Date(now - 35 * 3600_000).toISOString(), detail: { ok: true } },
      lastBackupFailure: null,
      alertTo: [],
    };
    const opts = {
      now,
      startedAt: 0,
      expectWorker: true,
      production: true,
      config: { ...config, PRIVACY_URL: "https://p.example", TERMS_URL: "https://t.example" },
    };
    expect(problems(healthy, opts)).toEqual([]);

    const stale = problems(
      {
        ...healthy,
        lastBackup: { at: new Date(now - 37 * 3600_000).toISOString(), detail: {} },
        lastBackupFailure: {
          at: new Date(now - 3600_000).toISOString(),
          detail: { error: "B2 refused the upload (403)." },
        },
      },
      opts,
    );
    expect(stale.map((p) => p.key)).toEqual(["backup"]);
    expect(stale[0]!.detail).toBe(
      "The last backup to Backblaze B2 finished 37 hours ago. Check the backup service's logs in Railway. The last attempt failed: B2 refused the upload (403).",
    );

    const never = problems({ ...healthy, lastBackup: null }, opts);
    expect(never.map((p) => p.key)).toEqual(["backup"]);
    expect(never[0]!.detail).toMatch(/No backup has reached Backblaze B2 yet/);

    // Development doesn't nag about backups.
    expect(problems({ ...healthy, lastBackup: null }, { ...opts, production: false })).toEqual([]);
  });
});

describe("full organization export", () => {
  it("lists every table that holds an organization's records", async () => {
    const r = await h.admin.query<{ t: string }>(
      `SELECT table_name AS t FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'org_id' ORDER BY 1`,
    );
    const inDb = r.rows.map((x) => x.t);
    const covered = new Set<string>([...EXPORT_TABLES, ...Object.keys(EXPORT_EXCLUDED)]);
    expect(inDb.filter((t) => !covered.has(t))).toEqual([]);
    expect([...covered].filter((t) => !inDb.includes(t))).toEqual([]);
  });

  for (const [slug, who] of [
    [NS, () => olivia],
    [MAG, () => nia],
  ] as const) {
    it(`${slug}: the owner's export holds every row, theirs only, without keys`, async () => {
      const res = await who().get(`/api/orgs/${slug}/export`);
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      const files = zipEntries(res.body);
      const json = JSON.parse(files["export.json"]!.toString());
      const org = json.data.organization[0].id as string;
      const missing: string[] = [];
      for (const t of EXPORT_TABLES) {
        const n = await h.admin.query<{ n: string }>(
          `SELECT count(*) AS n FROM ${t} WHERE org_id = $1`,
          [org],
        );
        const rows = json.data[t] as { org_id: string }[];
        expect(rows, t).toBeDefined();
        // The export records itself in the audit log after reading it.
        const want = Number(n.rows[0]!.n) - (t === "audit_log" ? 1 : 0);
        if (rows.length !== want) missing.push(`${t}: ${rows.length} of ${want}`);
        expect(
          rows.every((x) => x.org_id === org),
          t,
        ).toBe(true);
        expect(files[`csv/${t}.csv`], t).toBeDefined();
      }
      expect(missing).toEqual([]);
      const text = files["export.json"]!.toString();
      for (const k of [
        "manage_token_enc",
        "manage_token_hash",
        "tokens_encrypted",
        "reply_key",
        "confirm_token_hash",
      ])
        expect(text).not.toContain(`"${k}"`);
      // Every person with access, by email.
      expect(json.data.people.length).toBeGreaterThan(0);
      expect(json.data.people[0].email).toMatch(/@/);
    });
  }

  it("is for owners only, and is audited", async () => {
    expect((await marcus.get(`/api/orgs/${NS}/export`)).status).toBe(403);
    expect((await nia.get(`/api/orgs/${NS}/export`)).status).toBe(404);
    const a = await h.admin.query(
      "SELECT metadata FROM audit_log a JOIN organizations o ON o.id = a.org_id WHERE o.slug = $1 AND action = 'org.exported' ORDER BY a.created_at DESC LIMIT 1",
      [MAG],
    );
    expect(a.rows[0].metadata.counts.appointments).toBeGreaterThan(0);
  });
});

describe("legal links", () => {
  it("serves Proof & Batter's links, null until set", async () => {
    const r = await new Browser(h).get("/api/public/legal");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ privacyUrl: null, termsUrl: null });
  });

  it("the studio sets an organization's own privacy policy; https only", async () => {
    const d = await avery.get(`/api/studio/orgs/${MAG}`);
    const branding = d.json.org.branding;
    const bad = await avery.patch(`/api/studio/orgs/${MAG}`, {
      branding: { ...branding, privacyUrl: "http://magnolia.example.com/privacy" },
    });
    expect(bad.status).toBe(422);
    const ok = await avery.patch(`/api/studio/orgs/${MAG}`, {
      branding: { ...branding, privacyUrl: "https://magnolia.example.com/privacy" },
    });
    expect(ok.status).toBe(200);
    const pub = await new Browser(h).get(`/api/public/orgs/${MAG}`);
    expect(pub.json.brand.privacyUrl).toBe("https://magnolia.example.com/privacy");
    expect((await nia.patch(`/api/studio/orgs/${MAG}`, { branding })).status).toBe(403);
  });
});
