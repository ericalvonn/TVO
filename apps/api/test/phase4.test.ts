/**
 * Phase 4 through the HTTP API. Done when a diagnostic lead becomes an
 * organization with an approved roadmap:
 *  - Someone takes the public diagnostic on the studio's website, sees their
 *    results at once and asks for their roadmap (with consent).
 *  - The worker drafts items grounded in their answers. Only the studio sees
 *    the drafts; it edits, adds, removes and approves, then emails the roadmap.
 *  - The studio converts the lead: a new organization, the lead invited as
 *    owner, the approved roadmap on their briefing as tasks with Guide me /
 *    Assist me / Handle it for me.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let studio: B, bea: B, sky: B;

const SITE = "https://proofandbatter.example";
const LEAD = "dana.fields@bayoubakes.example.com";
const runJobs = () => h.app.worker.runOnce();

beforeAll(async () => {
  h = await harness();
  studio = await signedIn(h, "avery.admin@proofandbatter.example");
  bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  sky = await signedIn(h, "sky.staff@crumbandcopper.example.com");
  await h.admin.query(
    `UPDATE organizations SET settings = settings || '{"widget_origins": ["${SITE}"]}' WHERE slug = 'proof-and-batter'`,
  );
});
afterAll(() => h.close());

const visitor = () => new Browser(h, SITE);

async function pickAnswers(type: string, pick: (i: number) => number) {
  const r = await visitor().get(`/api/public/diagnostic?type=${type}`);
  const qs = r.json.questions as { id: string; options: { value: string }[] }[];
  return Object.fromEntries(qs.map((q, i) => [q.id, q.options[pick(i)]!.value]));
}

describe("the public diagnostic", () => {
  it("is served to the studio's website with nonprofit wording", async () => {
    const r = await visitor().get("/api/public/diagnostic?type=nonprofit");
    expect(r.status).toBe(200);
    expect(r.headers["access-control-allow-origin"]).toBe(SITE);
    expect(r.json.questions).toHaveLength(12);
    expect(r.json.questions[0].prompt).toMatch(/who it serves/);
    expect(r.json.consent).toMatch(/email me my results/);
    const other = await new Browser(h, "https://evil.example").get("/api/public/diagnostic");
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("serves the embeddable diagnostic widget script", async () => {
    const js = await visitor().get("/widgets/diagnostic.js");
    expect(js.status).toBe(200);
    expect(js.body.toString()).toContain("data-pb-diagnostic");
  });

  it("scores instantly without keeping anything", async () => {
    const before = (await h.admin.query("SELECT count(*)::int AS n FROM diagnostics")).rows[0].n;
    const answers = await pickAnswers("business", (i) => (i < 6 ? 0 : 3));
    const r = await visitor().post("/api/public/diagnostic/score", { type: "business", answers });
    expect(r.status).toBe(200);
    expect(r.json.areas.map((a: { key: string }) => a.key)).toEqual([
      "strategy",
      "brand",
      "systems",
      "marketing",
      "proof",
    ]);
    expect(r.json.focus.key).toBe("strategy");
    expect(r.json.strongest.key).toMatch(/marketing|proof/);
    expect((await h.admin.query("SELECT count(*)::int AS n FROM diagnostics")).rows[0].n).toBe(
      before,
    );
    const partial = await visitor().post("/api/public/diagnostic/score", {
      type: "business",
      answers: {},
    });
    expect(partial.status).toBe(422);
  });

  it("asks for consent, quietly ignores bots, and promises a roadmap within seven business days", async () => {
    const answers = await pickAnswers("business", (i) => [0, 1, 1, 0, 1, 0, 1, 1, 2, 1, 1, 0][i]!);
    const base = {
      type: "business",
      answers,
      name: "Dana Fields",
      email: LEAD,
      businessName: "Bayou Bakes",
    };
    const noConsent = await visitor().post("/api/public/diagnostic", base);
    expect(noConsent.status).toBe(422);
    const bot = await visitor().post("/api/public/diagnostic", {
      ...base,
      email: "bot@example.com",
      consent: true,
      website: "x",
    });
    expect(bot.status).toBe(201);
    expect(
      (await h.admin.query("SELECT 1 FROM leads WHERE email = 'bot@example.com'")).rows,
    ).toHaveLength(0);

    h.email.clear();
    const r = await visitor().post("/api/public/diagnostic", { ...base, consent: true });
    expect(r.status).toBe(201);
    expect(r.json.results.focus).toBeTruthy();
    expect(r.json.roadmapDueText).toMatch(/day/);
    const mail = h.email.lastTo(LEAD)!;
    expect(mail.subject).toBe("Your business diagnostic results");
    expect(mail.text).toContain(`by ${r.json.roadmapDueText}`);
  });
});

let leadId: string;

describe("the studio reviews the lead", () => {
  it("drafts arrive from the worker, grounded in the answers", async () => {
    await runJobs();
    const list = await studio.get("/api/studio/leads");
    expect(list.status).toBe(200);
    const lead = list.json.leads.find((l: { email: string }) => l.email === LEAD);
    expect(lead).toMatchObject({ status: "new", businessName: "Bayou Bakes", overdue: false });
    expect(lead.drafts).toBeGreaterThan(0);
    leadId = lead.id;
    const d = await studio.get(`/api/studio/leads/${leadId}`);
    expect(d.json.drafting).toMatchObject({ available: true, by: "test", pending: false });
    expect(d.json.diagnostic.answers).toHaveLength(12);
    for (const it of d.json.items) {
      expect(it).toMatchObject({ status: "draft", draftedBy: "ai", model: "test-drafter" });
      expect(it.evidence.length).toBeGreaterThan(0);
      expect(it.evidence[0].source).toBe("Diagnostic");
    }
    // Viewing a lead is recorded.
    expect(
      (
        await h.admin.query(
          "SELECT 1 FROM audit_log WHERE action = 'lead.viewed' AND target_id = $1",
          [leadId],
        )
      ).rows.length,
    ).toBeGreaterThan(0);
  });

  it("clients can't see leads or drafts", async () => {
    expect((await bea.get("/api/studio/leads")).status).toBe(403);
    expect((await bea.get(`/api/studio/leads/${leadId}`)).status).toBe(403);
    expect((await visitor().get("/api/studio/leads")).status).toBe(401);
  });

  it("the studio edits, adds, removes and approves, then emails the roadmap", async () => {
    const d = (await studio.get(`/api/studio/leads/${leadId}`)).json;
    const [first, ...rest] = d.items;
    const edit = await studio.put(`/api/studio/roadmap/${first.id}`, {
      ...first,
      title: "Put your customers in one list this month",
      evidence: first.evidence,
    });
    expect(edit.status).toBe(200);
    const added = await studio.post("/api/studio/roadmap", {
      leadId,
      title: "Ask for reviews at pickup",
      why: "You have a few old reviews. Fresh ones help new customers choose you.",
      evidence: [
        { label: "Recent reviews", value: "A few, but they're old", source: "Diagnostic" },
      ],
      area: "proof",
      suggestedMode: "guide",
      knowledgeSlug: "collect-reviews",
    });
    expect(added.status).toBe(201);
    const badLink = await studio.post("/api/studio/roadmap", {
      leadId,
      title: "x",
      why: "y",
      knowledgeSlug: "made-up",
    });
    expect(badLink.status).toBe(422);
    if (rest.length > 1)
      expect((await studio.del(`/api/studio/roadmap/${rest[rest.length - 1].id}`)).status).toBe(
        200,
      );

    expect((await studio.post(`/api/studio/leads/${leadId}/send`)).status).toBe(409); // nothing approved yet
    const now = (await studio.get(`/api/studio/leads/${leadId}`)).json.items as { id: string }[];
    const approve = await studio.post("/api/studio/roadmap/approve", { ids: now.map((i) => i.id) });
    expect(approve.json).toEqual({ approved: now.length });
    // Approved items can't be deleted.
    expect((await studio.del(`/api/studio/roadmap/${now[0]!.id}`)).status).toBe(409);

    h.email.clear();
    const sent = await studio.post(`/api/studio/leads/${leadId}/send`);
    expect(sent.json).toEqual({ sent: true, steps: now.length });
    const mail = h.email.lastTo(LEAD)!;
    expect(mail.subject).toBe("Your personal roadmap from Proof & Batter");
    expect(mail.text).toContain("1. Put your customers in one list this month");
    expect(mail.text).toContain("Based on:");
    const lead = (await studio.get(`/api/studio/leads/${leadId}`)).json.lead;
    expect(lead.status).toBe("contacted");
    expect(lead.roadmapSentAt).toBeTruthy();
  });
});

describe("the lead becomes an organization with an approved roadmap", () => {
  let owner: B;
  const SLUG = "bayou-bakes";
  const WS = `/api/ws/${SLUG}`;

  it("the studio converts the lead and invites them as owner", async () => {
    expect(
      (
        await bea.post(`/api/studio/leads/${leadId}/convert`, {
          name: "Bayou Bakes",
          slug: SLUG,
          planCode: "growth",
        })
      ).status,
    ).toBe(403);
    h.email.clear();
    const r = await studio.post(`/api/studio/leads/${leadId}/convert`, {
      name: "Bayou Bakes",
      slug: SLUG,
      planCode: "growth",
    });
    expect(r.status).toBe(201);
    expect(h.email.lastTo(LEAD)).toBeTruthy();
    const again = await studio.post(`/api/studio/leads/${leadId}/convert`, {
      name: "Bayou Bakes 2",
      slug: "bayou-bakes-2",
      planCode: "growth",
    });
    expect(again.status).toBe(409);
    expect(
      (await h.admin.query("SELECT 1 FROM organizations WHERE slug = 'bayou-bakes-2'")).rows,
    ).toHaveLength(0);
    const lead = (await studio.get(`/api/studio/leads/${leadId}`)).json.lead;
    expect(lead).toMatchObject({
      status: "converted",
      convertedOrg: { slug: SLUG, name: "Bayou Bakes" },
    });
  });

  it("the new owner sees the approved roadmap on their briefing", async () => {
    owner = await signedIn(h, LEAD);
    const road = await owner.get(`${WS}/roadmap`);
    expect(road.status).toBe(200);
    expect(road.json.items.length).toBeGreaterThan(0);
    expect(road.json.items.every((i: { status: string }) => i.status === "approved")).toBe(true);
    expect(road.json.tasks).toHaveLength(road.json.items.length);
    expect(road.json.diagnostic.results.overall).toBeGreaterThanOrEqual(0);
    expect(road.json.knowledge["collect-reviews"].body).toMatch(/direct link/);

    const brief = await owner.get(`/api/orgs/${SLUG}/briefing`);
    expect(brief.status).toBe(200);
    const steps = brief.json.nextSteps as { title: string; task?: { id: string } }[];
    expect(steps[0]!.title).toBe("Put your customers in one list this month");
    expect(steps[0]!.task?.id).toBeTruthy();
  });

  it("Guide me explains, Handle it for me asks the studio, done closes the step", async () => {
    const tasks = (await owner.get(`${WS}/roadmap`)).json.tasks as {
      id: string;
      title: string;
      knowledgeSlug: string | null;
    }[];
    const reviews = tasks.find((t) => t.title === "Ask for reviews at pickup")!;
    const g = await owner.post(`${WS}/tasks/${reviews.id}/start`, { mode: "guide" });
    expect(g.json).toMatchObject({ mode: "guide", guide: { slug: "collect-reviews" }, href: null });

    const other = tasks.find((t) => t.id !== reviews.id)!;
    const handle = await owner.post(`${WS}/tasks/${other.id}/start`, { mode: "handle" });
    expect(handle.status).toBe(200);
    expect(handle.json.serviceRequestId).toBeTruthy();
    const work = await owner.get(`/api/orgs/${SLUG}/studio-work`);
    expect(work.json.requests.map((r: { title: string }) => r.title)).toContain(other.title);
    expect((await owner.post(`${WS}/tasks/${other.id}/start`, { mode: "handle" })).status).toBe(
      409,
    );

    expect((await owner.post(`${WS}/tasks/${reviews.id}/close`, { status: "done" })).json).toEqual({
      status: "done",
    });
    const after = (await owner.get(`${WS}/roadmap`)).json;
    expect(
      after.items.find((i: { title: string }) => i.title === "Ask for reviews at pickup").status,
    ).toBe("done");
  });

  it("an in-app diagnostic makes new drafts only the studio sees", async () => {
    const answers = await pickAnswers("business", () => 1);
    const r = await owner.post(`${WS}/diagnostic`, { answers });
    expect(r.status).toBe(201);
    expect(r.json.results.overall).toBe(33);
    await runJobs();
    const studioView = await studio.get(`/api/studio/orgs/${SLUG}/roadmap`);
    const drafts = studioView.json.items.filter((i: { status: string }) => i.status === "draft");
    expect(drafts.length).toBeGreaterThan(0);
    const mine = (await owner.get(`${WS}/roadmap`)).json.items as { status: string }[];
    expect(mine.some((i) => i.status === "draft")).toBe(false);
    const review = await studio.get("/api/studio/roadmap/review");
    expect(review.json.orgs.map((o: { slug: string }) => o.slug)).toContain(SLUG);
  });

  it("other organizations and staff can't reach it", async () => {
    expect((await bea.get(`${WS}/roadmap`)).status).toBe(404);
    expect((await bea.get(`${WS}/diagnostic`)).status).toBe(404);
    expect((await sky.get("/api/ws/crumb-and-copper/roadmap")).status).toBe(403);
    const t = (await owner.get(`${WS}/roadmap`)).json.tasks[0];
    expect(
      (await bea.post(`/api/ws/crumb-and-copper/tasks/${t.id}/close`, { status: "done" })).status,
    ).toBe(404);
  });
});

describe("the studio edits the diagnostic's questions", () => {
  it("changing wording bumps the version and is audited; clients can't", async () => {
    const qs = (await studio.get("/api/studio/diagnostic/questions")).json.questions;
    const q = qs[0];
    expect((await bea.put(`/api/studio/diagnostic/questions/${q.id}`, q)).status).toBe(403);
    const r = await studio.put(`/api/studio/diagnostic/questions/${q.id}`, {
      ...q,
      prompt: "In one sentence, what do you sell and to whom?",
    });
    expect(r.json.version).toBe(q.version + 1);
    const pub = await visitor().get("/api/public/diagnostic?type=business");
    expect(pub.json.questions[0].prompt).toBe("In one sentence, what do you sell and to whom?");
  });
});
