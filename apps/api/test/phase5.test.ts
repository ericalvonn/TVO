/**
 * Phase 5 through the HTTP API. Done when a seeded nonprofit builds a grant
 * response from its vault with every claim cited:
 *  - Northside pastes a funder's checklist and questions. The checklist is
 *    matched against the vault: ready, expiring or missing.
 *  - Assist me drafts each answer from the vault only; every sentence cites
 *    vault items. Nothing uncited can be approved; an owner or manager
 *    approves each answer, and the answers export as a PDF with sources.
 * Also: who may see and change what, counted figures, expiry emails,
 * portfolios (Managed) with PDF export, and the credit tracker.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let olivia: B, marcus: B, sam: B, val: B, bea: B, sky: B;

const NS = "/api/ws/northside-neighbors/proof";
const CC = "/api/ws/crumb-and-copper/proof";
const runJobs = () => h.app.worker.runOnce();
const days = (n: number) =>
  new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-CA", {
    timeZone: "America/Chicago",
  });

beforeAll(async () => {
  h = await harness();
  olivia = await signedIn(h, "olivia.owner@northside.example.org");
  marcus = await signedIn(h, "marcus.manager@northside.example.org");
  sam = await signedIn(h, "sam.staff@northside.example.org");
  val = await signedIn(h, "val.volunteer@northside.example.org");
  bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  sky = await signedIn(h, "sky.staff@crumbandcopper.example.com");
});
afterAll(() => h.close());

describe("who reaches The Proof Room", () => {
  it("owners, managers and staff do; volunteers and other organizations don't", async () => {
    const o = await olivia.get(NS);
    expect(o.status).toBe(200);
    expect(o.json.modules).toEqual({ vault: true, credit: true, portfolios: false, handle: false });
    expect(o.json.canEdit).toBe(true);
    expect(o.json.expiring.map((e: { title: string }) => e.title)).toContain(
      "General liability insurance",
    );
    const s = await sam.get(NS);
    expect(s.status).toBe(200);
    expect(s.json.canEdit).toBe(false);
    expect((await val.get(NS)).status).toBe(404);
    expect((await bea.get(NS)).status).toBe(404);
    expect((await bea.get(`${NS}/evidence`)).status).toBe(404);
  });

  it("staff can't change anything", async () => {
    const r = await sam.post(`${NS}/evidence`, { kind: "outcome", title: "Sneaky" });
    expect(r.status).toBe(403);
  });
});

describe("the evidence vault", () => {
  it("adds evidence, and refuses card and account numbers", async () => {
    const bad = await marcus.post(`${NS}/evidence`, {
      kind: "document",
      title: "Donation receipt",
      description: "Paid by card 4111 1111 1111 1111",
    });
    expect(bad.status).toBe(422);
    // Refused by the API-wide least-data check (or the Proof Room's own, for long account numbers).
    expect(JSON.stringify(bad.json)).toMatch(/card (and account )?numbers/);
    const ok = await marcus.post(`${NS}/evidence`, {
      kind: "metric",
      title: "Meals served at the pantry",
      value: 12480,
      unit: "meals",
      periodStart: "2025-01-01",
      periodEnd: "2025-12-31",
      source: "Pantry sign-out sheets, 2025",
      program: "Food pantry",
    });
    expect(ok.status).toBe(201);
    expect(ok.json).toMatchObject({ figure: "12,480 meals", when: "2025", kindName: "Figure" });
  });

  it("counted figures say how they were counted and can be edited, then reset", async () => {
    const add = await olivia.post(`${NS}/evidence`, {
      kind: "metric",
      title: "Requests resolved (all time)",
      unit: "requests",
      autoMetric: "cases_resolved",
      periodStart: "2020-01-01",
      periodEnd: days(0),
    });
    expect(add.status).toBe(201);
    expect(add.json.howCounted).toMatch(
      /^Counted from \d+ cases? closed as resolved or won in all pipelines/,
    );
    const auto = add.json.autoValue;
    const edited = await olivia.patch(`${NS}/evidence/${add.json.id}`, { value: auto + 5 });
    expect(edited.json).toMatchObject({ valueEdited: true, value: auto + 5 });
    expect(edited.json.source).toBe(""); // typed over: the count's sentence no longer speaks for it
    const reset = await olivia.post(`${NS}/evidence/${add.json.id}/recount`, { reset: true });
    expect(reset.json).toMatchObject({ valueEdited: false, value: auto });
    expect(reset.json.source).toBe(reset.json.howCounted);
  });

  it("links a figure to a pipeline, and only to this organization's", async () => {
    const list = await olivia.get(`${NS}/evidence`);
    const served = list.json.evidence.find(
      (e: { title: string }) => e.title === "People served this year",
    );
    const targets = await olivia.get(`${NS}/link-targets`);
    const pipe = targets.json.targets.find((t: { type: string }) => t.type === "pipeline");
    const linked = await olivia.post(`${NS}/evidence/${served.id}/links`, {
      targetType: "pipeline",
      targetId: pipe.id,
    });
    expect(linked.status).toBe(201);
    expect(linked.json.howCounted).toMatch(/cases in Requests/);
    const crumbPipe = (
      await h.admin.query(
        "SELECT p.id FROM pipelines p JOIN organizations o ON o.id = p.org_id WHERE o.slug = 'crumb-and-copper'",
      )
    ).rows[0].id;
    const other = await olivia.post(`${NS}/evidence/${served.id}/links`, {
      targetType: "pipeline",
      targetId: crumbPipe,
    });
    expect(other.status).toBe(422);
  });

  it("attaches a document to an item", async () => {
    const list = await olivia.get(`${NS}/evidence`);
    const irs = list.json.evidence.find((e: { kind: string }) => e.kind === "certification");
    const up = await olivia.upload(
      `${NS}/evidence/${irs.id}/file?name=irs-letter.pdf`,
      Buffer.from("%PDF-1.4 sample"),
      "application/pdf",
    );
    expect(up.status).toBe(201);
    expect(up.json.file.filename).toBe("irs-letter.pdf");
    const link = await olivia.get(`/api/orgs/northside-neighbors/files/${up.json.file.id}/link`);
    expect(link.status).toBe(200);
  });

  it("emails owners and managers once about insurance about to expire", async () => {
    // Earlier test files share this database and may have run today's check already.
    await h.admin.query("DELETE FROM jobs WHERE kind = 'proof.daily'");
    await h.admin.query(
      "UPDATE evidence_items SET expiry_warned_on = NULL, expired_noted_on = NULL",
    );
    h.email.clear();
    await runJobs();
    const subjects = h.email.outbox.filter((m) => m.tags?.kind === "proof_expiry");
    expect(subjects.map((m) => m.to).sort()).toEqual([
      "marcus.manager@northside.example.org",
      "olivia.owner@northside.example.org",
    ]);
    expect(subjects[0]!.subject).toBe("Coming up for renewal: General liability insurance");
    expect(subjects[0]!.text).toMatch(/\/w\/northside-neighbors\/proof/);
    h.email.clear();
    await runJobs();
    expect(h.email.outbox.filter((m) => m.tags?.kind === "proof_expiry")).toEqual([]);
  });
});

describe("a seeded nonprofit builds a grant response from its vault, every claim cited", () => {
  let appId: string;

  it("pastes the funder's checklist and questions", async () => {
    const r = await olivia.post(`${NS}/applications`, {
      title: "Family Housing Fund 2027",
      funder: "Gulf Coast Neighbors Foundation",
      dueOn: days(45),
      requirements:
        "1. A copy of your IRS determination letter\n2. Certificate of general liability insurance\n3. Board list with affiliations",
      questions:
        "• Describe the need your program addresses and who it serves.\n• What results did your program achieve last year? Use numbers.\n• How will you measure success?",
    });
    expect(r.status).toBe(201);
    appId = r.json.id;
    const a = await olivia.get(`${NS}/applications/${appId}`);
    expect(a.json.requirements.map((x: { text: string }) => x.text)).toEqual([
      "A copy of your IRS determination letter",
      "Certificate of general liability insurance",
      "Board list with affiliations",
    ]);
    expect(a.json.requirements.every((x: { status: string }) => x.status === "missing")).toBe(true);
    expect(a.json.responses).toHaveLength(3);
  });

  it("matches the checklist against the vault: ready, expiring, missing", async () => {
    const a = await olivia.get(`${NS}/applications/${appId}`);
    const [irs, ins, board] = a.json.requirements;
    expect(irs.suggestions.length).toBeGreaterThan(0);
    expect(ins.suggestions.length).toBeGreaterThan(0);
    await olivia.patch(`${NS}/requirements/${irs.id}`, { evidenceIds: [irs.suggestions[0]] });
    const after = await olivia.patch(`${NS}/requirements/${ins.id}`, {
      evidenceIds: [ins.suggestions[0]],
    });
    const statuses = after.json.requirements.map((x: { status: string }) => x.status);
    expect(statuses).toEqual(["ready", "expiring", "missing"]);
    expect(board.suggestions).toEqual([]);
    expect(after.json.summary).toMatchObject({ ready: 1, total: 3 });
  });

  it("Assist me drafts every answer from the vault, each sentence cited", async () => {
    const a = await olivia.get(`${NS}/applications/${appId}`);
    for (const r of a.json.responses) {
      const d = await olivia.post(`${NS}/responses/${r.id}/draft`);
      expect(d.status).toBe(200);
    }
    await runJobs();
    const b = await olivia.get(`${NS}/applications/${appId}`);
    const vault = new Set(b.json.evidence.map((e: { id: string }) => e.id));
    for (const r of b.json.responses) {
      expect(r.draftedBy).toBe("ai");
      expect(r.statements.length).toBeGreaterThan(0);
      for (const st of r.statements) {
        expect(st.evidenceIds.length).toBeGreaterThan(0);
        for (const id of st.evidenceIds) expect(vault.has(id)).toBe(true);
      }
    }
    const results = b.json.responses[1];
    expect(JSON.stringify(results.statements)).toMatch(/87%/);
  });

  it("nothing uncited can be approved, and staff can't approve", async () => {
    const a = await olivia.get(`${NS}/applications/${appId}`);
    const r = a.json.responses[0];
    const withClaim = await olivia.patch(`${NS}/responses/${r.id}`, {
      statements: [...r.statements, { text: "We are the best in Houston.", evidenceIds: [] }],
    });
    expect(withClaim.json.responses[0].uncited).toBe(1);
    const no = await olivia.post(`${NS}/responses/${r.id}/approve`);
    expect(no.status).toBe(422);
    expect(no.json.message).toMatch(/Every sentence needs a source/);
    await olivia.patch(`${NS}/responses/${r.id}`, { statements: r.statements });
    expect((await sam.post(`${NS}/responses/${r.id}/approve`)).status).toBe(403);
    const crumbEvidence = (
      await h.admin.query(
        "SELECT e.id FROM evidence_items e JOIN organizations o ON o.id = e.org_id WHERE o.slug = 'crumb-and-copper' LIMIT 1",
      )
    ).rows[0].id;
    const foreign = await olivia.patch(`${NS}/responses/${r.id}`, {
      statements: [{ text: "Their sourdough sells out.", evidenceIds: [crumbEvidence] }],
    });
    expect(foreign.status).toBe(422);
  });

  it("an owner and a manager approve the answers; editing sends one back to draft", async () => {
    const a = await olivia.get(`${NS}/applications/${appId}`);
    const [q1, q2, q3] = a.json.responses;
    expect((await olivia.post(`${NS}/responses/${q1.id}/approve`)).status).toBe(200);
    expect((await marcus.post(`${NS}/responses/${q2.id}/approve`)).status).toBe(200);
    const done = await olivia.post(`${NS}/responses/${q3.id}/approve`);
    expect(done.json.summary).toMatchObject({ approved: 3, questions: 3 });
    expect(done.json.responses[0].approvedBy).toBeTruthy();
    const edit = await olivia.patch(`${NS}/responses/${q3.id}`, {
      statements: [{ text: q3.statements[0].text, evidenceIds: q3.statements[0].evidenceIds }],
    });
    expect(edit.json.responses[2].status).toBe("draft");
    await olivia.post(`${NS}/responses/${q3.id}/approve`);
    const audit = await h.admin.query(
      "SELECT count(*)::int AS n FROM audit_log WHERE action = 'response.approved' AND target_id = ANY($1)",
      [[q1.id, q2.id, q3.id]],
    );
    expect(audit.rows[0].n).toBe(4);
  });

  it("exports the answers with numbered sources", async () => {
    const r = await sam.get(`${NS}/applications/${appId}/pdf`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/pdf");
    expect(r.headers["content-disposition"]).toMatch(/Family-Housing-Fund-2027\.pdf/);
    expect(r.body.subarray(0, 5).toString()).toBe("%PDF-");
    expect(r.body.length).toBeGreaterThan(5000);
  });

  it("Handle it for me needs a plan with grant responses", async () => {
    const no = await olivia.post(`${NS}/applications/${appId}/handle`);
    expect(no.status).toBe(403);
    expect(no.json.message).toMatch(/plan/);
  });
});

describe("the briefing", () => {
  it("asks owners to renew lapsing documents and review drafted answers", async () => {
    const b = await olivia.get("/api/orgs/northside-neighbors/briefing");
    const kinds = b.json.decisions.map(
      (d: { kind: string; title: string }) => `${d.kind}:${d.title}`,
    );
    expect(
      kinds.some((k: string) =>
        k.startsWith('evidence_expiring:Renew "General liability insurance"'),
      ),
    ).toBe(true);
    const sam5 = await sam.get("/api/orgs/northside-neighbors/briefing");
    expect(sam5.json.decisions).toEqual([]);
  });
});

describe("portfolios", () => {
  it("are part of the Managed plan, and export as a branded PDF", async () => {
    expect((await olivia.get(`${NS}/portfolios`)).status).toBe(403);
    await h.admin.query(
      `UPDATE organizations SET module_overrides = module_overrides || '{"proof_room_portfolios": true}' WHERE slug = 'northside-neighbors'`,
    );
    const p = await olivia.post(`${NS}/portfolios`, {
      title: "Housing help results",
      purpose: "funding",
      audience: "Gulf Coast Neighbors Foundation",
      summary: "What a year of rent and utility help did for Northside families.",
    });
    expect(p.status).toBe(201);
    const full = await olivia.get(`${NS}/portfolios/${p.json.id}`);
    const pick = full.json.vault
      .filter((e: { program: string }) => e.program === "Housing help")
      .map((e: { id: string }) => e.id);
    const saved = await olivia.patch(`${NS}/portfolios/${p.json.id}`, {
      evidenceIds: pick,
      notes: { [pick[0]]: "Counted from our own case records." },
    });
    expect(saved.json.portfolio.items.length).toBe(pick.length);
    expect((await sam.patch(`${NS}/portfolios/${p.json.id}`, { title: "x" })).status).toBe(403);
    const pdf = await sam.get(`${NS}/portfolios/${p.json.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");
    const audit = await h.admin.query(
      "SELECT count(*)::int AS n FROM audit_log WHERE action = 'portfolio.exported' AND target_id = $1",
      [p.json.id],
    );
    expect(audit.rows[0].n).toBe(1);
  });
});

describe("the credit tracker", () => {
  it("shows progress and next steps; staff view only", async () => {
    const c = await sky.get(`${CC}/credit`);
    expect(c.status).toBe(200);
    expect(c.json.progress).toMatchObject({ dnbTradelines: 2, dnbSuppliers: 2, ready: false });
    expect(c.json.canEdit).toBe(false);
    expect((await sky.put(`${CC}/credit`, { paydex: 80 })).status).toBe(403);
    expect((await olivia.get(`${CC}/credit`)).status).toBe(404);
  });

  it("keeps the D-U-N-S number and scores the owner enters, and no account numbers", async () => {
    const bad = await bea.put(`${CC}/credit`, { dunsNumber: "12345" });
    expect(bad.status).toBe(422);
    const ok = await bea.put(`${CC}/credit`, {
      dunsNumber: "000000001",
      dnbFile: "open",
      paydex: 78,
      paydexOn: days(0),
      nextReviewOn: days(30),
    });
    expect(ok.json.profile).toMatchObject({
      dunsNumber: "000000001",
      dunsStatus: "assigned",
      paydex: 78,
    });
    const card = await bea.post(`${CC}/credit/tradelines`, {
      vendor: "Corner Office Supply",
      notes: "Card ending 4111 1111 1111 1111",
    });
    expect(card.status).toBe(422);
    const third = await bea.post(`${CC}/credit/tradelines`, {
      vendor: "Corner Office Supply",
      reportsTo: ["dnb"],
      terms: "Net 30",
    });
    expect(third.status).toBe(201);
    expect(third.json.progress).toMatchObject({ dnbTradelines: 3, ready: true });
  });
});
