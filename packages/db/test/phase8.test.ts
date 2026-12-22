/**
 * Phase 8 rules: monitoring tables are closed to everyone but their own
 * functions; only the worker beats and claims alerts; anyone's request may
 * record a rejected webhook or a server error, but only those two kinds and
 * only up to a cap; the system health summary is for studio admins and the
 * worker; the public readiness check says only whether things work. The
 * restore drill passes on a good copy and catches a bad one.
 */
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { restoreDrill, verifyRestore } from "../src/index.js";
import { ADMIN_URL } from "./env.js";
import { A, P, scenario } from "./scenario.js";

const worker = { user: null, worker: true };
const code = (o: { ok: boolean; code?: string }) => (o.ok ? "ok" : (o as { code: string }).code);

describe("monitoring tables", () => {
  it("app_user can't read or write them directly, even as a studio admin", async () => {
    await scenario(async (s) => {
      for (const t of ["system_heartbeats", "system_events"]) {
        expect(code(await s.as({ user: P.studio, org: A }, `SELECT * FROM ${t}`))).toBe("42501");
        expect(code(await s.as(worker, `DELETE FROM ${t}`))).toBe("42501");
      }
      expect(
        code(
          await s.as(
            worker,
            "INSERT INTO system_events (kind, source) VALUES ('restore_tested', 'fake')",
          ),
        ),
      ).toBe("42501");
    });
  });

  it("only the worker records a heartbeat and claims alerts", async () => {
    await scenario(async (s) => {
      expect(
        code(await s.as({ user: P.studio, org: A }, "SELECT app.worker_beat('x', '{}')")),
      ).toBe("PB403");
      expect(code(await s.as({ user: null }, "SELECT app.claim_alert('k', 60, '{}')"))).toBe(
        "PB403",
      );
      expect(code(await s.as(worker, "SELECT app.worker_beat('w1', '{\"jobs\": 2}')"))).toBe("ok");
      const beat = await s.admin<{ detail: { jobs: number } }>(
        "SELECT detail FROM system_heartbeats WHERE name = 'w1'",
      );
      expect(beat[0]!.detail.jobs).toBe(2);
      const a = await s.as<{ ok: boolean }>(worker, "SELECT app.claim_alert('k', 60, '{}') AS ok");
      const b = await s.as<{ ok: boolean }>(worker, "SELECT app.claim_alert('k', 60, '{}') AS ok");
      expect(a.ok && a.rows[0]!.ok).toBe(true);
      expect(b.ok && b.rows[0]!.ok).toBe(false);
    });
  });

  it("anyone's request records only rejected webhooks and server errors, capped per hour", async () => {
    await scenario(async (s) => {
      expect(
        code(
          await s.as(
            { user: null },
            "SELECT app.record_system_event('webhook_rejected', 'sms', '{}')",
          ),
        ),
      ).toBe("ok");
      for (const kind of ["alert_sent", "restore_tested"])
        expect(
          code(await s.as({ user: null }, `SELECT app.record_system_event('${kind}', 'x', '{}')`)),
        ).toBe("PB403");
      await s.admin(
        "INSERT INTO system_events (kind, source) SELECT 'server_error', 'GET /flood' FROM generate_series(1, 500)",
      );
      await s.as(
        { user: null },
        "SELECT app.record_system_event('server_error', 'GET /flood', '{}')",
      );
      const n = await s.admin<{ n: string }>(
        "SELECT count(*) AS n FROM system_events WHERE source = 'GET /flood'",
      );
      expect(Number(n[0]!.n)).toBe(500);
    });
  });

  it("the health summary is for studio admins and the worker; readiness is public and says little", async () => {
    await scenario(async (s) => {
      expect(code(await s.as({ user: P.owner, org: A }, "SELECT app.system_health()"))).toBe(
        "PB403",
      );
      expect(code(await s.as({ user: null }, "SELECT app.system_health()"))).toBe("PB403");
      const h = await s.as<{ h: { jobs: object; alertTo: string[] } }>(
        { user: P.studio, org: null },
        "SELECT app.system_health() AS h",
      );
      expect(h.ok && h.rows[0]!.h.alertTo).toContain(P.studio);
      expect(code(await s.as(worker, "SELECT app.system_health()"))).toBe("ok");
      const r = await s.as<{ r: Record<string, unknown> }>(
        { user: null },
        "SELECT app.readiness() AS r",
      );
      expect(r.ok && Object.keys(r.rows[0]!.r).sort()).toEqual(["jobsStuck", "workerBeatAt"]);
    });
  });

  it("system health never includes job payloads", async () => {
    await scenario(async (s) => {
      await s.admin(
        `INSERT INTO jobs (kind, payload, attempts, failed_at, last_error)
         VALUES ('email.send', '{"to": "secret@example.org"}', 5, now(), 'bounced')`,
      );
      const h = await s.as<{ h: object }>(
        { user: P.studio, org: null },
        "SELECT app.system_health() AS h",
      );
      expect(JSON.stringify(h.ok && h.rows[0]!.h)).not.toContain("secret@example.org");
      expect(JSON.stringify(h.ok && h.rows[0]!.h)).toContain("bounced");
    });
  });
});

describe("restore drill", () => {
  const scratch = "pb_db_restore_check";
  const scratchUrl = (() => {
    const u = new URL(ADMIN_URL);
    u.pathname = `/${scratch}`;
    return u.toString();
  })();
  const admin = async (sqlText: string, url = ADMIN_URL) => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      return await c.query(sqlText);
    } finally {
      await c.end();
    }
  };
  afterAll(async () => {
    await admin(
      `DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`,
      ADMIN_URL.replace(/\/[^/]+$/, "/postgres"),
    );
    await admin("DELETE FROM system_events WHERE kind = 'restore_tested'");
  });

  it("backs up, restores, verifies and records a good copy", async () => {
    const r = await restoreDrill(ADMIN_URL);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.wallChecked).toBe(true);
    expect(r.tables).toBeGreaterThan(60);
    const rec = await admin(
      "SELECT detail FROM system_events WHERE kind = 'restore_tested' ORDER BY at DESC LIMIT 1",
    );
    expect(rec.rows[0].detail.ok).toBe(true);
  }, 120_000);

  it("catches missing rows, row security switched off, and a broken wall", async () => {
    await restoreDrill(ADMIN_URL, { keep: true, scratchName: scratch });
    // The audit log refuses deletes; skip its trigger the way a damaged backup would.
    await admin("SET session_replication_role = replica; DELETE FROM public.audit_log", scratchUrl);
    await admin("ALTER TABLE public.contacts NO FORCE ROW LEVEL SECURITY", scratchUrl);
    await admin(
      "CREATE POLICY leak ON public.contacts FOR SELECT TO app_user USING (true)",
      scratchUrl,
    );
    const r = await verifyRestore(ADMIN_URL, scratchUrl);
    expect(r.ok).toBe(false);
    const all = r.problems.join("\n");
    expect(all).toMatch(/audit_log has 0 rows/);
    expect(all).toMatch(/Row security on public\.contacts changed/);
    expect(all).toMatch(/public\.contacts has \d+ policies in the copy/);
    expect(all).toMatch(/wall between organizations does not hold/);
  }, 120_000);
});
