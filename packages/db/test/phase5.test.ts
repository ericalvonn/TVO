/**
 * Phase 5 permission rules: The Proof Room. The studio, owners and managers
 * edit; staff view; volunteers, members and other organizations see nothing.
 * Counted figures stay editable and say how they were counted; answers cite
 * the organization's own vault and need an owner or manager to approve them;
 * drafting sees only the vault; the credit tracker holds no account numbers.
 * Seed: Northside has a vault (two counted figures), an open grant
 * application with a checklist and three empty questions. Crumb & Copper has
 * a credit profile and two tradelines.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

type Row = Record<string, unknown>;
type Out = Awaited<ReturnType<Scenario["as"]>>;
const rows = <T = Row>(o: Out) => (o.ok ? (o.rows as T[]) : []);
const first = <T = Row>(o: Out): T => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows[0] as T;
};
const code = (o: Out) => (o.ok ? "ok" : o.code);

const SKY = "sky.staff@crumbandcopper.example.com";
const owner = { user: P.owner, org: A };
const manager = { user: P.manager, org: A };
const staff = { user: P.staff, org: A };
const studio = { user: P.studio, org: A };

const evidence = async (s: Scenario, title: string) =>
  (
    await s.admin<{ id: string }>(
      "SELECT e.id FROM evidence_items e JOIN organizations o ON o.id = e.org_id WHERE o.slug = $1 AND e.title = $2",
      [A, title],
    )
  )[0]!.id;
const responses = (s: Scenario) =>
  s.admin<{ id: string; question: string }>(
    `SELECT r.id, r.question FROM responses r JOIN organizations o ON o.id = r.org_id
     WHERE o.slug = $1 ORDER BY r.position`,
    [A],
  );
const grant = async (s: Scenario) =>
  (
    await s.admin<{ id: string }>(
      "SELECT a.id FROM applications a JOIN organizations o ON o.id = a.org_id WHERE o.slug = $1",
      [A],
    )
  )[0]!.id;
const setStatements = (s: Scenario, who: object, id: string, st: unknown) =>
  s.as(who as never, "UPDATE responses SET statements = $2 WHERE id = $1 RETURNING status", [
    id,
    JSON.stringify(st),
  ]);

describe("who sees The Proof Room", () => {
  const tables = [
    "evidence_items",
    "evidence_links",
    "applications",
    "requirements",
    "responses",
    "portfolios",
    "portfolio_items",
    "credit_profiles",
    "tradelines",
  ];

  it("owners, managers, staff and the studio see the vault; nobody else does", async () => {
    await scenario(async (s) => {
      for (const who of [owner, manager, staff, studio]) {
        expect(rows(await s.as(who, "SELECT id FROM evidence_items")).length).toBe(10);
        expect(rows(await s.as(who, "SELECT id FROM responses")).length).toBe(3);
      }
      for (const who of [
        { user: P.volunteer, org: A },
        { user: P.member, org: A },
        { user: P.otherOwner, org: A },
        { user: P.outsider, org: A },
        { user: P.studio, org: null },
        { user: null, org: A },
      ]) {
        for (const t of tables) expect(rows(await s.as(who, `SELECT * FROM ${t}`))).toEqual([]);
      }
    });
  });

  it("another organization's owner sees only their own", async () => {
    await scenario(async (s) => {
      const crumb = { user: P.otherOwner, org: B };
      const theirs = rows<{ org_id: string }>(
        await s.as(crumb, "SELECT org_id FROM evidence_items"),
      );
      expect(theirs.length).toBe(2);
      expect(theirs.every((r) => r.org_id === theirs[0]!.org_id)).toBe(true);
      expect(theirs[0]!.org_id).toBe(await s.orgId(B));
      expect(rows(await s.as(crumb, "SELECT id FROM tradelines")).length).toBe(2);
      expect(rows(await s.as(owner, "SELECT id FROM tradelines"))).toEqual([]);
      // Forged context: Bea claiming Northside sees nothing and can't write there.
      expect(
        rows(await s.as({ user: P.otherOwner, org: A }, "SELECT id FROM applications")),
      ).toEqual([]);
      const ns = await s.orgId(A);
      expect(
        code(
          await s.as(
            crumb,
            "INSERT INTO evidence_items (org_id, kind, title, created_by) VALUES ($1, 'outcome', 'x', $2)",
            [ns, await s.userId(P.otherOwner)],
          ),
        ),
      ).toBe("42501");
    });
  });

  it("staff can look but not change anything", async () => {
    await scenario(async (s) => {
      const id = await evidence(s, "Volunteer hours given");
      expect(
        rows(
          await s.as(staff, "UPDATE evidence_items SET title = 'x' WHERE id = $1 RETURNING id", [
            id,
          ]),
        ),
      ).toEqual([]);
      const ns = await s.orgId(A);
      expect(
        code(
          await s.as(
            staff,
            "INSERT INTO applications (org_id, title, created_by) VALUES ($1, 'x', $2)",
            [ns, await s.userId(P.staff)],
          ),
        ),
      ).toBe("42501");
      expect(code(await s.as(staff, "SELECT app.refresh_evidence($1, NULL)", [ns]))).toBe("PB403");
    });
  });

  it("evidence and applications are archived, never deleted", async () => {
    await scenario(async (s) => {
      const id = await evidence(s, "Volunteer hours given");
      expect(code(await s.as(owner, "DELETE FROM evidence_items WHERE id = $1", [id]))).toBe(
        "42501",
      );
      expect(code(await s.as(owner, "DELETE FROM applications"))).toBe("42501");
      expect(
        first<{ archived: boolean }>(
          await s.as(
            owner,
            "UPDATE evidence_items SET archived_at = now() WHERE id = $1 RETURNING archived_at IS NOT NULL AS archived",
            [id],
          ),
        ).archived,
      ).toBe(true);
    });
  });
});

describe("the evidence vault", () => {
  it("refuses card and account numbers", async () => {
    await scenario(async (s) => {
      const ns = await s.orgId(A);
      const me = await s.userId(P.owner);
      for (const text of ["Paid with card 4111 1111 1111 1111", "Account 1234567890123"]) {
        expect(
          code(
            await s.as(
              owner,
              "INSERT INTO evidence_items (org_id, kind, title, description, created_by) VALUES ($1, 'document', 'Receipt', $2, $3)",
              [ns, text, me],
            ),
          ),
        ).toBe("23514");
      }
      // Ordinary figures and phone-length numbers are fine.
      expect(
        code(
          await s.as(
            owner,
            "INSERT INTO evidence_items (org_id, kind, title, description, created_by) VALUES ($1, 'metric', 'Meals', 'Served 12,480 meals; call 713-555-0100', $2)",
            [ns, me],
          ),
        ),
      ).toBe("ok");
    });
  });

  it("records who verified an item", async () => {
    await scenario(async (s) => {
      const id = await evidence(s, "Volunteer hours given");
      const r = first<{ verified_by: string }>(
        await s.as(
          manager,
          "UPDATE evidence_items SET verified = true WHERE id = $1 RETURNING verified_by",
          [id],
        ),
      );
      expect(r.verified_by).toBe(await s.userId(P.manager));
      expect(
        code(
          await s.as(manager, "UPDATE evidence_items SET verified_by = NULL WHERE id = $1", [id]),
        ),
      ).toBe("42501");
    });
  });

  it("counted figures say how they were counted, stay editable, and can be reset", async () => {
    await scenario(async (s) => {
      const id = await evidence(s, "Requests resolved this year");
      const before = (
        await s.admin<{ value: string; auto_source: string }>(
          "SELECT value, auto_source FROM evidence_items WHERE id = $1",
          [id],
        )
      )[0]!;
      expect(before.auto_source).toMatch(
        /^Counted from 1 case closed as resolved or won in Requests between/,
      );
      // A hand edit sticks through a recount, and shows as edited.
      await s.as(owner, "UPDATE evidence_items SET value = 40 WHERE id = $1", [id]);
      await s.as(owner, "SELECT app.refresh_evidence($1, $2)", [await s.orgId(A), id]);
      const edited = (
        await s.admin<{ value: string; value_edited: boolean; auto_value: string }>(
          "SELECT value, value_edited, auto_value FROM evidence_items WHERE id = $1",
          [id],
        )
      )[0]!;
      expect(edited).toEqual({ value: "40", value_edited: true, auto_value: "1" });
      // The count itself can't be typed over.
      expect(
        code(await s.as(owner, "UPDATE evidence_items SET auto_value = 99 WHERE id = $1", [id])),
      ).toBe("42501");
      await s.as(owner, "SELECT app.reset_evidence_value($1)", [id]);
      const reset = (
        await s.admin<{ value: string; value_edited: boolean }>(
          "SELECT value, value_edited FROM evidence_items WHERE id = $1",
          [id],
        )
      )[0]!;
      expect(reset).toEqual({ value: "1", value_edited: false });
    });
  });

  it("links choose what a figure counts, within the organization only", async () => {
    await scenario(async (s) => {
      const id = await evidence(s, "People served this year");
      const crumbPipeline = (
        await s.admin<{ id: string }>(
          "SELECT p.id FROM pipelines p JOIN organizations o ON o.id = p.org_id WHERE o.slug = $1",
          [B],
        )
      )[0]!.id;
      const ns = await s.orgId(A);
      const me = await s.userId(P.owner);
      const link =
        "INSERT INTO evidence_links (org_id, evidence_id, target_type, target_id, created_by) VALUES ($1,$2,'pipeline',$3,$4)";
      expect(code(await s.as(owner, link, [ns, id, crumbPipeline, me]))).toBe("PB422");
      // Linked only to a service with no appointments, the count drops to zero.
      const service = await s.admin<{ id: string }>(
        "INSERT INTO services (org_id, name, slug, duration_minutes) VALUES ($1, 'Intake call', 'intake-call', 30) RETURNING id",
        [ns],
      );
      {
        expect(
          code(
            await s.as(
              owner,
              "INSERT INTO evidence_links (org_id, evidence_id, target_type, target_id, created_by) VALUES ($1,$2,'service',$3,$4)",
              [ns, id, service[0]!.id, me],
            ),
          ),
        ).toBe("ok");
        await s.as(owner, "SELECT app.refresh_evidence($1, $2)", [ns, id]);
        const v = (
          await s.admin<{ value: string; auto_source: string }>(
            "SELECT value, auto_source FROM evidence_items WHERE id = $1",
            [id],
          )
        )[0]!;
        expect(v.value).toBe("0");
        expect(v.auto_source).toMatch(/appointments for Intake call/);
      }
    });
  });

  it("warns once about licenses and insurance about to expire (worker only)", async () => {
    await scenario(async (s) => {
      const ns = await s.orgId(A);
      expect(code(await s.as(owner, "SELECT app.proof_room_daily($1)", [ns]))).toBe("PB403");
      const r = first<{
        r: { soon: { title: string }[]; expired: unknown[]; people: { email: string }[] };
      }>(await s.as({ user: null, worker: true }, "SELECT app.proof_room_daily($1) AS r", [ns])).r;
      expect(r.soon.map((x) => x.title)).toEqual(["General liability insurance"]);
      expect(r.people.map((p) => p.email).sort()).toEqual([P.manager, P.owner]);
      const again = first<{ r: { soon: unknown[] } }>(
        await s.as({ user: null, worker: true }, "SELECT app.proof_room_daily($1) AS r", [ns]),
      ).r;
      expect(again.soon).toEqual([]);
    });
  });

  it("suggests matching vault items for a requirement", async () => {
    await scenario(async (s) => {
      const ns = await s.orgId(A);
      const m = rows<{ evidence_id: string }>(
        await s.as(
          owner,
          "SELECT * FROM app.match_evidence($1, 'Certificate of general liability insurance', 3)",
          [ns],
        ),
      );
      expect(m[0]!.evidence_id).toBe(await evidence(s, "General liability insurance"));
      expect(
        rows(
          await s.as(
            { user: P.otherOwner, org: B },
            "SELECT * FROM app.match_evidence($1, 'insurance', 3)",
            [ns],
          ),
        ),
      ).toEqual([]);
    });
  });
});

describe("requirements and answers", () => {
  it("only the organization's own live evidence can be cited", async () => {
    await scenario(async (s) => {
      const [q] = await responses(s);
      const crumbEvidence = (
        await s.admin<{ id: string }>(
          `INSERT INTO evidence_items (org_id, kind, title) SELECT id, 'outcome', 'Crumb fact' FROM organizations WHERE slug = $1 RETURNING id`,
          [B],
        )
      )[0]!.id;
      expect(
        code(
          await setStatements(s, owner, q!.id, [
            { text: "We are great.", evidenceIds: [crumbEvidence] },
          ]),
        ),
      ).toBe("PB422");
      const req = (
        await s.admin<{ id: string }>(
          "SELECT id FROM requirements WHERE application_id = $1 LIMIT 1",
          [await grant(s)],
        )
      )[0]!.id;
      expect(
        code(
          await s.as(owner, "UPDATE requirements SET evidence_ids = $2 WHERE id = $1", [
            req,
            [crumbEvidence],
          ]),
        ),
      ).toBe("PB422");
      const archived = await evidence(s, "Volunteer hours given");
      await s.admin("UPDATE evidence_items SET archived_at = now() WHERE id = $1", [archived]);
      expect(
        code(
          await setStatements(s, owner, q!.id, [
            { text: "Volunteers gave time.", evidenceIds: [archived] },
          ]),
        ),
      ).toBe("PB422");
    });
  });

  it("every statement needs a source before an owner or manager approves it", async () => {
    await scenario(async (s) => {
      const [q] = await responses(s);
      const housed = await evidence(s, "Families still housed six months after help");
      expect(code(await s.as(manager, "SELECT app.approve_response($1)", [q!.id]))).toBe("PB422"); // empty
      await setStatements(s, manager, q!.id, [
        { text: "87% of families were still housed six months later.", evidenceIds: [housed] },
        { text: "We are the best in Houston.", evidenceIds: [] },
      ]);
      const uncited = await s.as(manager, "SELECT app.approve_response($1)", [q!.id]);
      expect(uncited.ok ? "" : uncited.message).toBe("uncited_statement");
      await setStatements(s, manager, q!.id, [
        { text: "87% of families were still housed six months later.", evidenceIds: [housed] },
      ]);
      expect(code(await s.as(staff, "SELECT app.approve_response($1)", [q!.id]))).toBe("PB404");
      expect(code(await s.as(studio, "SELECT app.approve_response($1)", [q!.id]))).toBe("PB404");
      expect(
        code(
          await s.as({ user: P.otherOwner, org: B }, "SELECT app.approve_response($1)", [q!.id]),
        ),
      ).toBe("PB404");
      expect(code(await s.as(manager, "SELECT app.approve_response($1)", [q!.id]))).toBe("ok");
      const audit = await s.admin<{ metadata: { evidence_ids: string[] } }>(
        "SELECT metadata FROM audit_log WHERE action = 'response.approved' AND target_id = $1",
        [q!.id],
      );
      expect(audit[0]!.metadata.evidence_ids).toEqual([housed]);
    });
  });

  it("approval can't be set directly, and an edit sends an approved answer back to draft", async () => {
    await scenario(async (s) => {
      const [q] = await responses(s);
      expect(
        code(await s.as(owner, "UPDATE responses SET status = 'approved' WHERE id = $1", [q!.id])),
      ).toBe("42501");
      const housed = await evidence(s, "Families still housed six months after help");
      await setStatements(s, owner, q!.id, [{ text: "87% stayed housed.", evidenceIds: [housed] }]);
      await s.as(owner, "SELECT app.approve_response($1)", [q!.id]);
      expect(code(await s.as(owner, "DELETE FROM responses WHERE id = $1", [q!.id]))).toBe("ok");
      expect((await s.admin("SELECT id FROM responses WHERE id = $1", [q!.id])).length).toBe(1);
      const back = first<{ status: string }>(
        await setStatements(s, owner, q!.id, [
          { text: "Most families stayed housed.", evidenceIds: [housed] },
        ]),
      );
      expect(back.status).toBe("draft");
    });
  });
});

describe("drafting answers from the vault", () => {
  it("queues a draft for editors only", async () => {
    await scenario(async (s) => {
      const [q] = await responses(s);
      expect(code(await s.as(staff, "SELECT app.request_response_draft($1)", [q!.id]))).toBe(
        "PB404",
      );
      expect(code(await s.as(owner, "SELECT app.request_response_draft($1)", [q!.id]))).toBe("ok");
      const jobs = await s.admin(
        "SELECT id FROM jobs WHERE kind = 'response.draft' AND dedupe_key = $1",
        [`response:${q!.id}`],
      );
      expect(jobs.length).toBe(1);
      expect(
        first<{ r: { pending: boolean } }>(
          await s.as(staff, "SELECT app.response_draft_state($1) AS r", [q!.id]),
        ).r.pending,
      ).toBe(true);
    });
  });

  it("the worker sees the question and the vault, and no people", async () => {
    await scenario(async (s) => {
      const [q] = await responses(s);
      expect(code(await s.as(owner, "SELECT app.response_inputs($1)", [q!.id]))).toBe("PB403");
      const r = first<{ r: { evidence: { title: string }[]; question: string } }>(
        await s.as({ user: null, worker: true }, "SELECT app.response_inputs($1) AS r", [q!.id]),
      ).r;
      expect(r.question).toMatch(/need your program addresses/);
      expect(r.evidence.length).toBe(10);
      const contacts = await s.admin<{ first_name: string; email: string | null }>(
        "SELECT c.first_name, c.email FROM contacts c JOIN organizations o ON o.id = c.org_id WHERE o.slug = $1",
        [A],
      );
      const text = JSON.stringify(r);
      for (const c of contacts) {
        if (c.email) expect(text).not.toContain(c.email);
      }
      expect(text).not.toMatch(/olivia|marcus|@northside/i);
    });
  });

  it("only the worker saves drafts, and never over an approved answer", async () => {
    await scenario(async (s) => {
      const [q] = await responses(s);
      const housed = await evidence(s, "Families still housed six months after help");
      const st = JSON.stringify([{ text: "87% stayed housed.", evidenceIds: [housed] }]);
      const save = "SELECT app.save_response_draft($1, $2, 'test-drafter', '') AS ok";
      expect(code(await s.as(owner, save, [q!.id, st]))).toBe("PB403");
      expect(
        first<{ ok: boolean }>(await s.as({ user: null, worker: true }, save, [q!.id, st])).ok,
      ).toBe(true);
      const saved = (
        await s.admin<{ drafted_by: string }>("SELECT drafted_by FROM responses WHERE id = $1", [
          q!.id,
        ])
      )[0]!;
      expect(saved.drafted_by).toBe("ai");
      await s.as(owner, "SELECT app.approve_response($1)", [q!.id]);
      expect(
        first<{ ok: boolean }>(await s.as({ user: null, worker: true }, save, [q!.id, st])).ok,
      ).toBe(false);
    });
  });

  it("Handle it for me needs the plan's grant responses and asks once", async () => {
    await scenario(async (s) => {
      const app = await grant(s);
      expect(code(await s.as(owner, "SELECT app.handle_application($1)", [app]))).toBe("PB403"); // Growth
      await s.admin(
        `UPDATE organizations SET module_overrides = module_overrides || '{"grant_responses": true}' WHERE slug = $1`,
        [A],
      );
      expect(code(await s.as(staff, "SELECT app.handle_application($1)", [app]))).toBe("PB404");
      const r = first<{ r: { included: boolean; serviceRequestId: string } }>(
        await s.as(owner, "SELECT app.handle_application($1) AS r", [app]),
      ).r;
      expect(r.included).toBe(true);
      expect(code(await s.as(owner, "SELECT app.handle_application($1)", [app]))).toBe("PB409");
      const modes = await s.admin<{ mode: string }>(
        "SELECT DISTINCT mode FROM responses WHERE application_id = $1",
        [app],
      );
      expect(modes).toEqual([{ mode: "handle" }]);
    });
  });
});

describe("portfolios", () => {
  it("hold only the organization's own evidence, and exports are audited", async () => {
    await scenario(async (s) => {
      const ns = await s.orgId(A);
      const p = first<{ id: string }>(
        await s.as(
          owner,
          "INSERT INTO portfolios (org_id, title, created_by) VALUES ($1, 'Funding portfolio', $2) RETURNING id",
          [ns, await s.userId(P.owner)],
        ),
      ).id;
      const crumbEvidence = (
        await s.admin<{ id: string }>(
          `INSERT INTO evidence_items (org_id, kind, title) SELECT id, 'outcome', 'Crumb fact' FROM organizations WHERE slug = $1 RETURNING id`,
          [B],
        )
      )[0]!.id;
      expect(
        code(
          await s.as(
            owner,
            "INSERT INTO portfolio_items (org_id, portfolio_id, evidence_id) VALUES ($1,$2,$3)",
            [ns, p, crumbEvidence],
          ),
        ),
      ).toBe("23503");
      expect(
        code(
          await s.as(
            owner,
            "INSERT INTO portfolio_items (org_id, portfolio_id, evidence_id) VALUES ($1,$2,$3)",
            [ns, p, await evidence(s, "Families helped with rent or utilities")],
          ),
        ),
      ).toBe("ok");
      expect(code(await s.as(staff, "SELECT app.record_portfolio_export($1)", [p]))).toBe("ok");
      expect(
        code(
          await s.as({ user: P.volunteer, org: A }, "SELECT app.record_portfolio_export($1)", [p]),
        ),
      ).toBe("PB404");
      expect(
        (
          await s.admin(
            "SELECT id FROM audit_log WHERE action = 'portfolio.exported' AND target_id = $1",
            [p],
          )
        ).length,
      ).toBe(1);
    });
  });
});

describe("the credit tracker", () => {
  const crumb = { user: P.otherOwner, org: B };

  it("shows progress toward three D&B tradelines from two suppliers", async () => {
    await scenario(async (s) => {
      const r = first<{
        r: { dnbTradelines: number; dnbSuppliers: number; ready: boolean; nextSteps: string[] };
      }>(
        await s.as({ user: SKY, org: B }, "SELECT app.credit_progress($1) AS r", [
          await s.orgId(B),
        ]),
      ).r;
      expect(r).toMatchObject({ dnbTradelines: 2, dnbSuppliers: 2, ready: false });
      expect(r.nextSteps).toContain("Open 1 more account with suppliers that report to D&B.");
      expect(code(await s.as(owner, "SELECT app.credit_progress($1)", [await s.orgId(B)]))).toBe(
        "PB404",
      );
    });
  });

  it("staff view; owners edit; no account numbers, and scores stay in range", async () => {
    await scenario(async (s) => {
      expect(
        rows(
          await s.as({ user: SKY, org: B }, "UPDATE credit_profiles SET paydex = 80 RETURNING id"),
        ),
      ).toEqual([]);
      expect(code(await s.as(crumb, "UPDATE credit_profiles SET paydex = 80"))).toBe("ok");
      expect(code(await s.as(crumb, "UPDATE credit_profiles SET paydex = 180"))).toBe("23514");
      expect(code(await s.as(crumb, "UPDATE credit_profiles SET duns_number = '12345'"))).toBe(
        "23514",
      );
      expect(
        code(
          await s.as(
            crumb,
            "UPDATE tradelines SET notes = 'Card 4111-1111-1111-1111' WHERE vendor = 'Bayou Packaging Co.'",
          ),
        ),
      ).toBe("23514");
      expect(code(await s.as(crumb, "UPDATE tradelines SET reports_to = '{transunion}'"))).toBe(
        "23514",
      );
    });
  });
});
