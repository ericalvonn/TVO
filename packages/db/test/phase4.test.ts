/**
 * Phase 4 permission rules: the diagnostic (public and in-app), leads (studio
 * only), roadmap drafts (studio only until approved), tasks with Guide /
 * Assist / Handle, worker inputs that carry no personal details, and turning
 * a lead into an organization.
 * Seed: Rosa Delgado is a public lead with three machine drafts. Crumb &
 * Copper took the diagnostic in the app; two items are approved (each with a
 * task) and one is still a draft.
 */
import { describe, expect, it } from "vitest";
import { A, P, scenario, type Scenario } from "./scenario.js";

const CRUMB = "crumb-and-copper";
const BEA = "bea.owner@crumbandcopper.example.com";
const MILO = "milo.manager@crumbandcopper.example.com";
const SKY = "sky.staff@crumbandcopper.example.com";
const CAM = "cam.customer@crumbandcopper.example.com";
const ROSA = "rosa@thirdwardtamales.example.com";
const CONSENT = "Yes, Proof & Batter may email me my results and my personal roadmap.";

type Row = Record<string, unknown>;
type Out = Awaited<ReturnType<Scenario["as"]>>;
const rows = <T = Row>(o: Out) => (o.ok ? (o.rows as T[]) : []);
const first = <T = Row>(o: Out): T => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows[0] as T;
};
const code = (o: Out) => (o.ok ? "ok" : o.code);

/** A full set of answers: the option at `pick` (0-3) for every question. */
async function answers(s: Scenario, pick = 2): Promise<Record<string, string>> {
  const qs = await s.admin<{ id: string; options: { value: string }[] }>(
    "SELECT id, options FROM diagnostic_questions WHERE active ORDER BY position",
  );
  return Object.fromEntries(
    qs.map((q) => [q.id, q.options[Math.min(pick, q.options.length - 1)]!.value]),
  );
}
const leadId = async (s: Scenario, email = ROSA) =>
  (await s.admin<{ id: string }>("SELECT id FROM leads WHERE email = $1", [email]))[0]!.id;
const crumbItems = async (s: Scenario) =>
  s.admin<{ id: string; title: string; status: string }>(
    `SELECT r.id, r.title, r.status FROM roadmap_items r JOIN organizations o ON o.id = r.org_id
     WHERE o.slug = $1 ORDER BY r.position`,
    [CRUMB],
  );
const crumbTask = async (s: Scenario, title: string) =>
  (
    await s.admin<{ id: string }>(
      "SELECT t.id FROM tasks t JOIN organizations o ON o.id = t.org_id WHERE o.slug = $1 AND t.title = $2",
      [CRUMB, title],
    )
  )[0]!.id;
const submitPublic = (
  s: Scenario,
  a: Record<string, string>,
  email = "new.lead@example.com",
  consent = CONSENT,
) =>
  s.as<{ r: Row }>(
    { user: null },
    "SELECT app.submit_public_diagnostic('nonprofit', $1, 'Pat Lee', $2, 'Bayou Pantry', $3) AS r",
    [JSON.stringify(a), email, consent],
  );

describe("diagnostic questions", () => {
  it("are served to the public with nonprofit wording and without scores", async () => {
    await scenario(async (s) => {
      const biz = first<{ q: Row[] }>(
        await s.as({ user: null }, "SELECT app.diagnostic_questions_for('business') AS q"),
      ).q;
      const np = first<{ q: Row[] }>(
        await s.as({ user: null }, "SELECT app.diagnostic_questions_for('nonprofit') AS q"),
      ).q;
      expect(biz).toHaveLength(12);
      const areas = new Set(biz.map((q) => q.area));
      expect([...areas].sort()).toEqual(["brand", "marketing", "proof", "strategy", "systems"]);
      expect(biz[0]!.prompt).toMatch(/what you sell/);
      expect(np[0]!.prompt).toMatch(/who it serves/);
      expect(JSON.stringify(biz)).not.toMatch(/"score"|"barrier"/);
    });
  });

  it("can't be read directly by the public, and only the studio edits them", async () => {
    await scenario(async (s) => {
      expect(rows(await s.as({ user: null }, "SELECT * FROM diagnostic_questions"))).toEqual([]);
      expect(
        rows(await s.as({ user: BEA, org: CRUMB }, "SELECT id FROM diagnostic_questions")),
      ).toHaveLength(12);
      const edit =
        "UPDATE diagnostic_questions SET prompt = 'Changed?', updated_by = app.me() WHERE position = 1 RETURNING version";
      expect(rows(await s.as({ user: BEA, org: CRUMB }, edit))).toEqual([]);
      expect(first<{ version: number }>(await s.as({ user: P.studio }, edit)).version).toBe(2);
      // Changing only the help text keeps the version.
      const help =
        "UPDATE diagnostic_questions SET help = 'New help', updated_by = app.me() WHERE position = 1 RETURNING version";
      expect(first<{ version: number }>(await s.as({ user: P.studio }, help)).version).toBe(2);
    });
  });

  it("reject bad answer options", async () => {
    await scenario(async (s) => {
      const r = await s.as(
        { user: P.studio },
        `UPDATE diagnostic_questions SET options = '[{"value":"a","label":"A","score":5},{"value":"b","label":"B","score":0}]',
           updated_by = app.me() WHERE position = 1 RETURNING id`,
      );
      expect(code(r)).toBe("23514");
    });
  });
});

describe("scoring", () => {
  it("needs an answer to every question", async () => {
    await scenario(async (s) => {
      const a = await answers(s);
      const firstId = Object.keys(a)[0]!;
      const missing = { ...a };
      delete missing[firstId];
      const r = await s.as({ user: null }, "SELECT app.score_diagnostic('business', $1)", [
        JSON.stringify(missing),
      ]);
      expect(code(r)).toBe("PB422");
      const wrong = { ...a, [firstId]: "not-an-option" };
      expect(
        code(
          await s.as({ user: null }, "SELECT app.score_diagnostic('business', $1)", [
            JSON.stringify(wrong),
          ]),
        ),
      ).toBe("PB422");
    });
  });

  it("scores by area and barrier as percentages", async () => {
    await scenario(async (s) => {
      const top = first<{ r: Row }>(
        await s.as({ user: null }, "SELECT app.score_diagnostic('business', $1) AS r", [
          JSON.stringify(await answers(s, 3)),
        ]),
      ).r;
      expect(top.overall).toBe(100);
      expect(top.areaScores).toEqual({
        strategy: 100,
        brand: 100,
        systems: 100,
        marketing: 100,
        proof: 100,
      });
      const low = first<{ r: Row }>(
        await s.as({ user: null }, "SELECT app.score_diagnostic('business', $1) AS r", [
          JSON.stringify(await answers(s, 0)),
        ]),
      ).r;
      expect(low.overall).toBe(0);
      expect(Object.keys(low.barrierScores as Row).sort()).toEqual([
        "capability",
        "clarity",
        "knowledge",
        "resources",
        "time",
      ]);
    });
  });
});

describe("the public diagnostic", () => {
  it("stores a lead and its diagnostic only with consent, and queues a draft", async () => {
    await scenario(async (s) => {
      const a = await answers(s);
      expect(code(await submitPublic(s, a, "pat@example.com", ""))).toBe("PB422");
      expect(code(await submitPublic(s, a, "not-an-email"))).toBe("PB422");
      const r = first<{ r: Row }>(await submitPublic(s, a, "pat@example.com")).r;
      expect(r).toMatchObject({ overall: 67, email: "pat@example.com" });
      expect(r).not.toHaveProperty("answers");
      const lead = (await s.admin<Row>("SELECT * FROM leads WHERE email = 'pat@example.com'"))[0]!;
      expect(lead).toMatchObject({
        status: "new",
        org_type: "nonprofit",
        consent_wording: CONSENT,
      });
      // Seven working days.
      const due = await s.admin<{ ok: boolean }>(
        "SELECT $1::date = app.add_business_days((now() AT TIME ZONE 'America/Chicago')::date, 7) AS ok",
        [lead.roadmap_due_on],
      );
      expect(due[0]!.ok).toBe(true);
      const diag = await s.admin<Row>("SELECT * FROM diagnostics WHERE lead_id = $1", [lead.id]);
      expect(diag).toHaveLength(1);
      expect(diag[0]).toMatchObject({ source: "public", org_id: null });
      expect((diag[0]!.answers as Row[])[0]).toMatchObject({ version: 1, area: "strategy" });
      const jobs = await s.admin<Row>(
        "SELECT org_id, payload FROM jobs WHERE kind = 'roadmap.draft' AND dedupe_key = $1",
        [`roadmap:${lead.id as string}`],
      );
      expect(jobs).toEqual([{ org_id: null, payload: { leadId: lead.id, orgId: null } }]);
    });
  });

  it("keeps one open lead per email and limits repeat submissions", async () => {
    await scenario(async (s) => {
      const a = await answers(s);
      for (let i = 0; i < 5; i++)
        expect(code(await submitPublic(s, a, "pat@example.com"))).toBe("ok");
      expect(await s.admin("SELECT id FROM leads WHERE email = 'pat@example.com'")).toHaveLength(1);
      expect(code(await submitPublic(s, a, "pat@example.com"))).toBe("PB429");
    });
  });

  it("can't be faked by writing the tables directly", async () => {
    await scenario(async (s) => {
      for (const sql of [
        `INSERT INTO leads (name, email, org_type, consent_wording, roadmap_due_on) VALUES ('x', 'x@example.com', 'business', 'Yes please', current_date)`,
        `INSERT INTO diagnostics (lead_id, source, org_type, answers, area_scores, barrier_scores, overall)
         SELECT id, 'public', 'business', '[]', '{}', '{}', 100 FROM leads LIMIT 1`,
      ]) {
        expect(code(await s.as({ user: null }, sql))).toBe("42501");
        expect(code(await s.as({ user: P.studio }, sql))).toBe("42501");
      }
    });
  });
});

describe("leads are the studio's alone", () => {
  it("only studio admins read or update them", async () => {
    await scenario(async (s) => {
      for (const who of [
        { user: null },
        { user: BEA, org: CRUMB },
        { user: P.owner, org: A },
        { user: CAM, org: CRUMB },
      ]) {
        expect(rows(await s.as(who, "SELECT * FROM leads"))).toEqual([]);
        expect(rows(await s.as(who, "UPDATE leads SET studio_note = 'x' RETURNING id"))).toEqual(
          [],
        );
        expect(
          rows(await s.as(who, "SELECT * FROM diagnostics WHERE lead_id IS NOT NULL")),
        ).toEqual([]);
        expect(
          rows(
            await s.as(
              who,
              "SELECT * FROM roadmap_items WHERE lead_id IS NOT NULL AND org_id IS NULL",
            ),
          ),
        ).toEqual([]);
      }
      expect(rows(await s.as({ user: P.studio }, "SELECT email FROM leads"))).toEqual([
        { email: ROSA },
      ]);
      const note = await s.as(
        { user: P.studio },
        "UPDATE leads SET studio_note = 'Called Tuesday' RETURNING id",
      );
      expect(rows(note)).toHaveLength(1);
    });
  });

  it("the studio can't mark a lead converted by hand or change who agreed to what", async () => {
    await scenario(async (s) => {
      expect(
        code(await s.as({ user: P.studio }, "UPDATE leads SET status = 'converted' RETURNING id")),
      ).not.toBe("ok");
      expect(
        code(await s.as({ user: P.studio }, "UPDATE leads SET consent_wording = 'x' RETURNING id")),
      ).toBe("42501");
      expect(
        code(await s.as({ user: P.studio }, "UPDATE leads SET status = 'closed' RETURNING id")),
      ).toBe("23514");
      expect(
        rows(
          await s.as(
            { user: P.studio },
            "UPDATE leads SET status = 'closed', closed_reason = 'Not a fit' RETURNING id",
          ),
        ),
      ).toHaveLength(1);
    });
  });
});

describe("roadmap drafts stay with the studio until approved", () => {
  it("owners and managers see approved items only; others see none", async () => {
    await scenario(async (s) => {
      for (const u of [BEA, MILO]) {
        const seen = rows<{ title: string; status: string }>(
          await s.as(
            { user: u, org: CRUMB },
            "SELECT title, status FROM roadmap_items ORDER BY position",
          ),
        );
        expect(seen.map((r) => r.status)).toEqual(["approved", "approved"]);
      }
      for (const u of [SKY, CAM]) {
        expect(rows(await s.as({ user: u, org: CRUMB }, "SELECT * FROM roadmap_items"))).toEqual(
          [],
        );
        expect(rows(await s.as({ user: u, org: CRUMB }, "SELECT * FROM diagnostics"))).toEqual([]);
        expect(rows(await s.as({ user: u, org: CRUMB }, "SELECT * FROM tasks"))).toEqual([]);
      }
      expect(rows(await s.as({ user: P.studio }, "SELECT id FROM roadmap_items"))).toHaveLength(6);
    });
  });

  it("clients can't write, approve or delete roadmap items", async () => {
    await scenario(async (s) => {
      const draft = (await crumbItems(s)).find((r) => r.status === "draft")!;
      const bea = { user: BEA, org: CRUMB };
      expect(rows(await s.as(bea, "UPDATE roadmap_items SET title = 'x' RETURNING id"))).toEqual(
        [],
      );
      expect(rows(await s.as(bea, "DELETE FROM roadmap_items RETURNING id"))).toEqual([]);
      expect(
        code(
          await s.as(
            bea,
            "INSERT INTO roadmap_items (org_id, title, why, drafted_by, created_by) VALUES (app.current_org_id(), 'x', 'y', 'studio', app.me())",
          ),
        ),
      ).toBe("42501");
      expect(code(await s.as(bea, "SELECT app.approve_roadmap_items($1)", [[draft.id]]))).toBe(
        "PB403",
      );
      expect(code(await s.as(bea, "SELECT app.set_roadmap_status($1, 'done')", [draft.id]))).toBe(
        "PB404",
      );
    });
  });

  it("the studio writes drafts by hand but can't pass them off as approved or machine-written", async () => {
    await scenario(async (s) => {
      const studio = { user: P.studio, org: CRUMB };
      const ok = await s.as(
        studio,
        "INSERT INTO roadmap_items (org_id, title, why, drafted_by, created_by) VALUES (app.current_org_id(), 'Raise prices', 'Costs went up', 'studio', app.me()) RETURNING status",
      );
      expect(first(ok)).toEqual({ status: "draft" });
      expect(
        code(
          await s.as(
            studio,
            "INSERT INTO roadmap_items (org_id, title, why, drafted_by, created_by, status) VALUES (app.current_org_id(), 'x', 'y', 'studio', app.me(), 'approved')",
          ),
        ),
      ).toBe("42501");
      expect(
        code(
          await s.as(
            studio,
            "INSERT INTO roadmap_items (org_id, title, why, drafted_by, created_by) VALUES (app.current_org_id(), 'x', 'y', 'ai', app.me())",
          ),
        ),
      ).not.toBe("ok");
    });
  });

  it("approving puts a task on the briefing and is audited", async () => {
    await scenario(async (s) => {
      const draft = (await crumbItems(s)).find((r) => r.status === "draft")!;
      // An organization's item is approved with that organization in context.
      expect(
        code(await s.as({ user: P.studio }, "SELECT app.approve_roadmap_items($1)", [[draft.id]])),
      ).toBe("PB403");
      expect(
        first<{ n: number }>(
          await s.as({ user: P.studio, org: CRUMB }, "SELECT app.approve_roadmap_items($1) AS n", [
            [draft.id],
          ]),
        ).n,
      ).toBe(1);
      const seen = rows<{ title: string }>(
        await s.as({ user: BEA, org: CRUMB }, "SELECT title FROM tasks WHERE status = 'open'"),
      );
      expect(seen.map((t) => t.title)).toContain("Ask for reviews at pickup");
      const audit = await s.admin(
        "SELECT actor_kind FROM audit_log WHERE action = 'roadmap.approved' AND target_id = $1",
        [draft.id],
      );
      expect(audit).toEqual([{ actor_kind: "studio_admin" }]);
      // Approving again changes nothing.
      expect(
        first<{ n: number }>(
          await s.as({ user: P.studio, org: CRUMB }, "SELECT app.approve_roadmap_items($1) AS n", [
            [draft.id],
          ]),
        ).n,
      ).toBe(0);
    });
  });
});

describe("tasks: Guide me, Assist me, Handle it for me", () => {
  it("guide and assist return what to show; staff can't work tasks", async () => {
    await scenario(async (s) => {
      const t = await crumbTask(s, "Ask every new customer how they found you");
      expect(
        code(await s.as({ user: SKY, org: CRUMB }, "SELECT app.start_task($1, 'guide')", [t])),
      ).toBe("PB404");
      const g = first<{ r: Row }>(
        await s.as({ user: MILO, org: CRUMB }, "SELECT app.start_task($1, 'guide') AS r", [t]),
      ).r;
      expect(g).toEqual({ mode: "guide", knowledgeSlug: "ask-where-they-heard", assistHref: null });
      const a = first<{ r: Row }>(
        await s.as({ user: MILO, org: CRUMB }, "SELECT app.start_task($1, 'assist') AS r", [t]),
      ).r;
      expect(a.mode).toBe("assist");
    });
  });

  it("handle it for me becomes a studio request; the task follows the request", async () => {
    await scenario(async (s) => {
      const t = await crumbTask(s, "Keep a business basics packet ready");
      const r = first<{ r: { serviceRequestId: string } }>(
        await s.as({ user: BEA, org: CRUMB }, "SELECT app.start_task($1, 'handle') AS r", [t]),
      ).r;
      const sr = await s.admin<Row>("SELECT status, title FROM service_requests WHERE id = $1", [
        r.serviceRequestId,
      ]);
      expect(sr).toEqual([{ status: "requested", title: "Keep a business basics packet ready" }]);
      expect(await s.admin("SELECT mode, performer FROM tasks WHERE id = $1", [t])).toEqual([
        { mode: "handle", performer: "studio" },
      ]);
      expect(
        code(await s.as({ user: BEA, org: CRUMB }, "SELECT app.start_task($1, 'handle')", [t])),
      ).toBe("PB409");
      const item = await s.admin<{ status: string }>(
        "SELECT r.status FROM roadmap_items r JOIN tasks t ON t.roadmap_item_id = r.id WHERE t.id = $1",
        [t],
      );
      expect(item[0]!.status).toBe("in_progress");

      // The studio turns it down: the task is the client's again.
      await s.admin(
        "UPDATE service_requests SET status = 'declined', closed_reason = 'Out of scope' WHERE id = $1",
        [r.serviceRequestId],
      );
      expect(
        await s.admin(
          "SELECT mode, performer, status, service_request_id FROM tasks WHERE id = $1",
          [t],
        ),
      ).toEqual([{ mode: null, performer: "client", status: "open", service_request_id: null }]);

      // Asked again and finished: the task and roadmap item are done.
      const again = first<{ r: { serviceRequestId: string } }>(
        await s.as({ user: BEA, org: CRUMB }, "SELECT app.start_task($1, 'handle') AS r", [t]),
      ).r;
      await s.admin("UPDATE service_requests SET status = 'done' WHERE id = $1", [
        again.serviceRequestId,
      ]);
      expect(
        (await s.admin<{ status: string }>("SELECT status FROM tasks WHERE id = $1", [t]))[0]!
          .status,
      ).toBe("done");
      const done = await s.admin<{ status: string }>(
        "SELECT r.status FROM roadmap_items r JOIN tasks t ON t.roadmap_item_id = r.id WHERE t.id = $1",
        [t],
      );
      expect(done[0]!.status).toBe("done");
    });
  });

  it("closing a task closes its roadmap item, and reopening reopens it", async () => {
    await scenario(async (s) => {
      const t = await crumbTask(s, "Ask every new customer how they found you");
      expect(
        code(await s.as({ user: BEA, org: CRUMB }, "SELECT app.close_task($1, 'done')", [t])),
      ).toBe("ok");
      const item = () =>
        s.admin<{ status: string }>(
          "SELECT r.status FROM roadmap_items r JOIN tasks t ON t.roadmap_item_id = r.id WHERE t.id = $1",
          [t],
        );
      expect((await item())[0]!.status).toBe("done");
      expect(
        code(await s.as({ user: BEA, org: CRUMB }, "SELECT app.close_task($1, 'open')", [t])),
      ).toBe("ok");
      expect((await item())[0]!.status).toBe("approved");
    });
  });

  it("clients add their own next steps but can't fake handled work or studio tasks", async () => {
    await scenario(async (s) => {
      const bea = { user: BEA, org: CRUMB };
      expect(
        code(
          await s.as(
            bea,
            "INSERT INTO tasks (org_id, title, kind, created_by) VALUES (app.current_org_id(), 'Call the printer', 'next_step', app.me())",
          ),
        ),
      ).toBe("ok");
      expect(
        code(
          await s.as(
            bea,
            "INSERT INTO tasks (org_id, title, kind, performer, created_by) VALUES (app.current_org_id(), 'x', 'handled', 'studio', app.me())",
          ),
        ),
      ).toBe("42501");
      expect(code(await s.as(bea, "UPDATE tasks SET status = 'done' RETURNING id"))).toBe("42501");
      expect(
        code(
          await s.as(
            { user: SKY, org: CRUMB },
            "INSERT INTO tasks (org_id, title, kind, created_by) VALUES (app.current_org_id(), 'x', 'next_step', app.me())",
          ),
        ),
      ).toBe("42501");
    });
  });
});

describe("organization walls", () => {
  it("another organization's owner sees and changes none of it", async () => {
    await scenario(async (s) => {
      const crumb = await s.orgId(CRUMB);
      const t = await crumbTask(s, "Ask every new customer how they found you");
      const item = (await crumbItems(s))[0]!.id;
      for (const ctx of [
        { user: P.owner, org: A },
        { user: P.owner, orgId: crumb },
      ]) {
        for (const table of ["diagnostics", "roadmap_items", "tasks"]) {
          expect(
            rows(await s.as(ctx, `SELECT * FROM ${table} WHERE org_id = $1`, [crumb])),
          ).toEqual([]);
        }
        expect(code(await s.as(ctx, "SELECT app.start_task($1, 'handle')", [t]))).toBe("PB404");
        expect(code(await s.as(ctx, "SELECT app.close_task($1, 'done')", [t]))).toBe("PB404");
        expect(
          code(await s.as(ctx, "SELECT app.set_roadmap_status($1, 'dismissed')", [item])),
        ).toBe("PB404");
        expect(
          rows(
            await s.as(ctx, "UPDATE tasks SET title = 'x' WHERE org_id = $1 RETURNING id", [crumb]),
          ),
        ).toEqual([]);
      }
      expect(
        code(
          await s.as(
            { user: P.owner, orgId: crumb },
            "SELECT app.submit_org_diagnostic($1, '{}')",
            [crumb],
          ),
        ),
      ).toBe("PB403");
    });
  });
});

describe("the in-app diagnostic", () => {
  it("owners and managers take it; staff and the public can't", async () => {
    await scenario(async (s) => {
      const a = JSON.stringify(await answers(s, 1));
      const crumb = await s.orgId(CRUMB);
      expect(
        code(
          await s.as({ user: SKY, org: CRUMB }, "SELECT app.submit_org_diagnostic($1, $2)", [
            crumb,
            a,
          ]),
        ),
      ).toBe("PB403");
      expect(
        code(
          await s.as({ user: null, org: CRUMB }, "SELECT app.submit_org_diagnostic($1, $2)", [
            crumb,
            a,
          ]),
        ),
      ).toBe("PB401");
      const r = first<{ r: Row }>(
        await s.as({ user: MILO, org: CRUMB }, "SELECT app.submit_org_diagnostic($1, $2) AS r", [
          crumb,
          a,
        ]),
      ).r;
      expect(r.overall).toBe(33);
      const mine = rows(
        await s.as(
          { user: BEA, org: CRUMB },
          "SELECT source, taken_by FROM diagnostics ORDER BY created_at DESC",
        ),
      );
      expect(mine[0]).toEqual({ source: "in_app", taken_by: await s.userId(MILO) });
      expect(
        await s.admin("SELECT 1 FROM jobs WHERE kind = 'roadmap.draft' AND org_id = $1", [crumb]),
      ).toHaveLength(1);
    });
  });
});

describe("drafting inputs and results (worker only)", () => {
  it("only the worker reads inputs and saves drafts", async () => {
    await scenario(async (s) => {
      const lead = await leadId(s);
      for (const who of [{ user: P.studio }, { user: null }]) {
        expect(code(await s.as(who, "SELECT app.roadmap_inputs($1, NULL)", [lead]))).toBe("PB403");
        expect(
          code(
            await s.as(who, "SELECT app.save_roadmap_drafts($1, NULL, NULL, '[]', 'x')", [lead]),
          ),
        ).toBe("PB403");
      }
    });
  });

  it("inputs carry answers, profile choices and counts, never names or contact details", async () => {
    await scenario(async (s) => {
      const lead = first<{ r: Row }>(
        await s.as({ user: null, worker: true }, "SELECT app.roadmap_inputs($1, NULL) AS r", [
          await leadId(s),
        ]),
      ).r;
      const text = JSON.stringify(lead);
      expect(lead.diagnostic).not.toBeNull();
      expect(text).not.toMatch(/Rosa|Delgado|thirdwardtamales|Third Ward/);
      const org = first<{ r: Row }>(
        await s.as({ user: null, worker: true }, "SELECT app.roadmap_inputs(NULL, $1) AS r", [
          await s.orgId(CRUMB),
        ]),
      ).r;
      expect(org.activity).toMatchObject({
        contacts: expect.any(Number),
        emailListSize: expect.any(Number),
      });
      const orgText = JSON.stringify(org);
      expect(orgText).not.toMatch(/@|Crumb|Copper|Bea |Cam /);
      expect((org.existing as Row[]).map((e) => e.status).sort()).toEqual(["approved", "approved"]);
    });
  });

  it("new drafts replace old machine drafts, keep the studio's, and drop unknown links", async () => {
    await scenario(async (s) => {
      const lead = await leadId(s);
      await s.as(
        { user: P.studio },
        "INSERT INTO roadmap_items (lead_id, title, why, drafted_by, created_by) VALUES ($1, 'Studio idea', 'Because', 'studio', app.me())",
        [lead],
      );
      const items = [
        {
          title: "New one",
          why: "Why",
          evidence: [{ label: "Admin hours", value: "5 to 10", source: "Diagnostic" }],
          mode: "assist",
          knowledgeSlug: "made-up",
          assistHref: "https://evil.example",
        },
      ];
      expect(
        first<{ n: number }>(
          await s.as(
            { user: null, worker: true },
            "SELECT app.save_roadmap_drafts($1, NULL, NULL, $2, 'test-drafter') AS n",
            [lead, JSON.stringify(items)],
          ),
        ).n,
      ).toBe(1);
      const now = await s.admin<Row>(
        "SELECT title, drafted_by, knowledge_slug, assist_href FROM roadmap_items WHERE lead_id = $1 ORDER BY position",
        [lead],
      );
      expect(now).toEqual([
        { title: "Studio idea", drafted_by: "studio", knowledge_slug: null, assist_href: null },
        { title: "New one", drafted_by: "ai", knowledge_slug: null, assist_href: null },
      ]);
    });
  });

  it("the studio asks for a new draft; nobody else can", async () => {
    await scenario(async (s) => {
      const lead = await leadId(s);
      expect(
        code(
          await s.as({ user: BEA, org: CRUMB }, "SELECT app.request_roadmap_draft($1, NULL)", [
            lead,
          ]),
        ),
      ).toBe("PB403");
      expect(
        code(await s.as({ user: P.studio }, "SELECT app.request_roadmap_draft($1, NULL)", [lead])),
      ).toBe("ok");
      const state = first<{ r: Row }>(
        await s.as({ user: P.studio }, "SELECT app.roadmap_draft_state($1, NULL) AS r", [lead]),
      ).r;
      expect(state.pending).toBe(true);
      expect(
        first<{ r: Row | null }>(
          await s.as({ user: BEA, org: CRUMB }, "SELECT app.roadmap_draft_state($1, NULL) AS r", [
            lead,
          ]),
        ).r,
      ).toBeNull();
    });
  });
});

describe("a diagnostic lead becomes an organization with an approved roadmap", () => {
  async function newOrg(s: Scenario, type = "business") {
    return (
      await s.admin<{ id: string }>(
        "INSERT INTO organizations (slug, name, type, plan_code) VALUES ('third-ward-tamales', 'Third Ward Tamales', $1, 'growth') RETURNING id",
        [type],
      )
    )[0]!.id;
  }

  it("moves the diagnostic and roadmap, and approved items become tasks", async () => {
    await scenario(async (s) => {
      const lead = await leadId(s);
      const ids = (
        await s.admin<{ id: string }>(
          "SELECT id FROM roadmap_items WHERE lead_id = $1 ORDER BY position",
          [lead],
        )
      ).map((r) => r.id);
      expect(
        first<{ n: number }>(
          await s.as({ user: P.studio }, "SELECT app.approve_roadmap_items($1) AS n", [
            ids.slice(0, 2),
          ]),
        ).n,
      ).toBe(2);
      expect(code(await s.as({ user: P.studio }, "SELECT app.mark_roadmap_sent($1)", [lead]))).toBe(
        "ok",
      );
      const org = await newOrg(s);
      expect(
        code(await s.as({ user: BEA, orgId: org }, "SELECT app.convert_lead($1, $2)", [lead, org])),
      ).toBe("PB403");
      expect(
        code(await s.as({ user: P.studio }, "SELECT app.convert_lead($1, $2)", [lead, org])),
      ).toBe("PB403");
      expect(
        code(
          await s.as({ user: P.studio, orgId: org }, "SELECT app.convert_lead($1, $2)", [
            lead,
            org,
          ]),
        ),
      ).toBe("ok");
      expect(
        await s.admin("SELECT status, converted_org_id FROM leads WHERE id = $1", [lead]),
      ).toEqual([{ status: "converted", converted_org_id: org }]);
      expect(await s.admin("SELECT org_id FROM diagnostics WHERE lead_id = $1", [lead])).toEqual([
        { org_id: org },
      ]);
      const tasks = await s.admin<{ title: string }>(
        "SELECT title FROM tasks WHERE org_id = $1 ORDER BY title",
        [org],
      );
      expect(tasks.map((t) => t.title)).toEqual([
        "Make your website's next step obvious",
        "Put your customers in one list",
      ]);
      expect(
        await s.admin("SELECT 1 FROM audit_log WHERE action = 'lead.converted' AND org_id = $1", [
          org,
        ]),
      ).toHaveLength(1);
      // Once converted, the lead is closed to edits and can't convert again.
      expect(
        rows(
          await s.as(
            { user: P.studio },
            "UPDATE leads SET studio_note = 'x' WHERE id = $1 RETURNING id",
            [lead],
          ),
        ),
      ).toEqual([]);
      expect(
        code(
          await s.as({ user: P.studio, orgId: org }, "SELECT app.convert_lead($1, $2)", [
            lead,
            org,
          ]),
        ),
      ).toBe("PB409");
    });
  });

  it("won't convert into an organization of a different type", async () => {
    await scenario(async (s) => {
      const lead = await leadId(s);
      const org = await newOrg(s, "nonprofit");
      expect(
        code(
          await s.as({ user: P.studio, orgId: org }, "SELECT app.convert_lead($1, $2)", [
            lead,
            org,
          ]),
        ),
      ).toBe("PB422");
    });
  });
});

describe("guidance", () => {
  it("is read by signed-in users and written by the studio", async () => {
    await scenario(async (s) => {
      expect(rows(await s.as({ user: null }, "SELECT * FROM knowledge_items"))).toEqual([]);
      expect(
        rows(await s.as({ user: BEA, org: CRUMB }, "SELECT slug FROM knowledge_items")).length,
      ).toBeGreaterThanOrEqual(10);
      expect(
        rows(
          await s.as(
            { user: BEA, org: CRUMB },
            "UPDATE knowledge_items SET title = 'x' RETURNING id",
          ),
        ),
      ).toEqual([]);
      expect(
        rows(
          await s.as(
            { user: P.studio },
            "UPDATE knowledge_items SET title = 'Collect reviews', updated_by = app.me() WHERE slug = 'collect-reviews' RETURNING id",
          ),
        ),
      ).toHaveLength(1);
    });
  });
});
