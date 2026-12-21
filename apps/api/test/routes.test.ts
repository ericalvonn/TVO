import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEED_ORGS } from "@pb/db";
import { validateBrand } from "@pb/ui";
import { Browser, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
let studio: Awaited<ReturnType<typeof signedIn>>;
let owner: Awaited<ReturnType<typeof signedIn>>;
let manager: Awaited<ReturnType<typeof signedIn>>;
let staff: Awaited<ReturnType<typeof signedIn>>;
let member: Awaited<ReturnType<typeof signedIn>>;
let otherOwner: Awaited<ReturnType<typeof signedIn>>;

const A = "/api/orgs/northside-neighbors";
const B = "/api/orgs/crumb-and-copper";

beforeAll(async () => {
  h = await harness();
  studio = await signedIn(h, "avery.admin@proofandbatter.example");
  owner = await signedIn(h, "olivia.owner@northside.example.org");
  manager = await signedIn(h, "marcus.manager@northside.example.org");
  staff = await signedIn(h, "sam.staff@northside.example.org");
  member = await signedIn(h, "maria.member@northside.example.org");
  otherOwner = await signedIn(h, "bea.owner@crumbandcopper.example.com");
});
afterAll(() => h.close());

const membershipId = async (email: string, slug = "northside-neighbors") =>
  (
    await h.admin.query(
      "SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.org_id WHERE u.email = $1 AND o.slug = $2",
      [email, slug],
    )
  ).rows[0]!.id as string;

describe("public endpoints", () => {
  it("health check", async () => {
    expect((await new Browser(h).get("/api/health")).json).toEqual({ ok: true });
  });

  it("an org's public profile shows only its name, brand and labels", async () => {
    const r = await new Browser(h).get("/api/public/orgs/northside-neighbors");
    expect(r.status).toBe(200);
    expect(Object.keys(r.json).sort()).toEqual([
      "brand",
      "cssVars",
      "labels",
      "name",
      "slug",
      "type",
    ]);
    expect(r.json.cssVars["--brand-ink"]).toBe("#1B1F24");
    expect((await new Browser(h).get("/api/public/orgs/no-such-org")).status).toBe(404);
  });

  it("every seed organization's brand passes the contrast check", () => {
    for (const o of SEED_ORGS) expect(validateBrand(o.branding).issues, o.slug).toEqual([]);
  });

  it("protected endpoints need a session", async () => {
    for (const url of ["/api/me", A, `${A}/members`, "/api/studio/orgs"])
      expect((await new Browser(h).get(url)).status).toBe(401);
  });
});

describe("organization walls over HTTP", () => {
  it("another org's workspace is not found, not forbidden", async () => {
    for (const b of [owner, manager, staff, member]) {
      expect((await b.get(B)).status).toBe(404);
      expect((await b.get(`${B}/members`)).status).toBe(404);
      expect((await b.get(`${B}/audit`)).status).toBe(404);
      expect((await b.post(`${B}/members`, { email: "x@y.example", role: "owner" })).status).toBe(
        404,
      );
    }
  });

  it("a membership id from another org cannot be changed through your own org", async () => {
    const theirs = await membershipId(
      "milo.manager@crumbandcopper.example.com",
      "crumb-and-copper",
    );
    expect((await owner.patch(`${A}/members/${theirs}`, { role: "staff" })).status).toBe(404);
    expect((await owner.del(`${A}/members/${theirs}`)).status).toBe(404);
    const still = await h.admin.query("SELECT role, status FROM memberships WHERE id = $1", [
      theirs,
    ]);
    expect(still.rows[0]).toEqual({ role: "manager", status: "active" });
  });

  it("studio routes are for studio admins only", async () => {
    for (const b of [owner, manager, staff, member, otherOwner]) {
      expect((await b.get("/api/studio/orgs")).status).toBe(403);
      expect(
        (await b.post("/api/studio/orgs", { name: "X", slug: "x-org", type: "business" })).status,
      ).toBe(403);
      expect(
        (await b.post(`${A}/support-sessions`, { reason: "I want to look around" })).status,
      ).toBe(403);
    }
  });
});

describe("managing people", () => {
  it("owners and managers see the member list; others cannot", async () => {
    const emails = (await owner.get(`${A}/members`)).json.map((m: { email: string }) => m.email);
    expect(emails).toEqual(
      expect.arrayContaining([
        "olivia.owner@northside.example.org",
        "marcus.manager@northside.example.org",
        "sam.staff@northside.example.org",
        "val.volunteer@northside.example.org",
        "maria.member@northside.example.org",
      ]),
    );
    expect((await manager.get(`${A}/members`)).status).toBe(200);
    expect((await staff.get(`${A}/members`)).status).toBe(403);
    expect((await member.get(`${A}/members`)).status).toBe(403);
  });

  it("an owner invites a manager and an email goes out", async () => {
    h.email.clear();
    const r = await owner.post(`${A}/members`, {
      email: "New.Manager@Northside.example.org",
      name: "New Manager",
      role: "manager",
    });
    expect(r.status).toBe(201);
    const mail = h.email.lastTo("new.manager@northside.example.org")!;
    expect(mail.subject).toBe("You've been added to Northside Neighbors Alliance");
    expect(mail.text).toContain("http://dashboard.test/sign-in");
  });

  it("a portal member's invitation points to the portal", async () => {
    h.email.clear();
    await owner.post(`${A}/members`, { email: "new.member@northside.example.org", role: "member" });
    expect(h.email.lastTo("new.member@northside.example.org")!.text).toContain(
      "http://portal.test/northside-neighbors/sign-in",
    );
  });

  it("a manager cannot invite an owner, and the reply says so plainly", async () => {
    const r = await manager.post(`${A}/members`, {
      email: "sneaky@northside.example.org",
      role: "owner",
    });
    expect(r.status).toBe(403);
    expect(r.json.message).toBe("You don't have access to do that.");
  });

  it("staff cannot change roles or remove people", async () => {
    const vol = await membershipId("val.volunteer@northside.example.org");
    expect((await staff.patch(`${A}/members/${vol}`, { role: "staff" })).status).toBe(403);
    expect((await staff.del(`${A}/members/${vol}`)).status).toBe(403);
  });

  it("the last owner is protected with a clear message", async () => {
    const r = await owner.patch(
      `${A}/members/${await membershipId("olivia.owner@northside.example.org")}`,
      { role: "manager" },
    );
    expect(r.status).toBe(409);
    expect(r.json.message).toMatch(/at least one owner/);
  });

  it("bad input gets a 422 with the field named", async () => {
    const r = await owner.post(`${A}/members`, { email: "not an email", role: "wizard" });
    expect(r.status).toBe(422);
    expect(r.json.issues.map((i: { path: string }) => i.path).sort()).toEqual(["email", "role"]);
  });

  it("only owners read the org's audit log", async () => {
    expect((await owner.get(`${A}/audit`)).status).toBe(200);
    expect((await manager.get(`${A}/audit`)).status).toBe(403);
    expect((await staff.get(`${A}/audit`)).status).toBe(403);
  });

  it("role changes are recorded with who, what and when", async () => {
    const id = await membershipId("val.volunteer@northside.example.org");
    expect((await manager.patch(`${A}/members/${id}`, { role: "staff" })).status).toBe(200);
    const log = (await owner.get(`${A}/audit`)).json;
    expect(log[0]).toMatchObject({
      action: "membership.role_changed",
      actorEmail: "marcus.manager@northside.example.org",
      metadata: { from: "volunteer", to: "staff" },
    });
    await manager.patch(`${A}/members/${id}`, { role: "volunteer" });
  });
});

describe("studio admin", () => {
  it("lists every organization", async () => {
    const r = await studio.get("/api/studio/orgs");
    expect(r.status).toBe(200);
    expect(r.json.map((o: { slug: string }) => o.slug)).toEqual(
      expect.arrayContaining([
        "proof-and-batter",
        "northside-neighbors",
        "bayou-youth",
        "magnolia-notary",
        "crumb-and-copper",
      ]),
    );
    expect(r.json.find((o: { slug: string }) => o.slug === "northside-neighbors")).toMatchObject({
      workspaceUsers: expect.any(Number),
      portalUsers: expect.any(Number),
      plan: { name: "Growth" },
    });
  });

  it("creates an organization with its owner, and both are audited", async () => {
    h.email.clear();
    const r = await studio.post("/api/studio/orgs", {
      name: "Harbor Tax Help",
      slug: "harbor-tax",
      type: "business",
      planCode: "foundation",
      owner: { email: "hana.owner@harbortax.example.com", name: "Hana Owner" },
    });
    expect(r.status).toBe(201);
    expect(h.email.lastTo("hana.owner@harbortax.example.com")).toBeTruthy();
    const d = await studio.get("/api/studio/orgs/harbor-tax");
    expect(d.json.org.labels).toMatchObject({ contact: "Customer", item: "Deal" });
    expect(d.json.members).toEqual([
      expect.objectContaining({
        email: "hana.owner@harbortax.example.com",
        role: "owner",
        status: "invited",
      }),
    ]);
    expect(d.json.audit.map((a: { action: string }) => a.action)).toEqual([
      "membership.invited",
      "organization.created",
    ]);
    expect(d.json.audit.every((a: { actorKind: string }) => a.actorKind === "studio_admin")).toBe(
      true,
    );
  });

  it("refuses a duplicate slug", async () => {
    const r = await studio.post("/api/studio/orgs", {
      name: "Again",
      slug: "northside-neighbors",
      type: "nonprofit",
    });
    expect(r.status).toBe(409);
  });

  it("changing the plan switches modules automatically; overrides apply on top", async () => {
    const before = (await owner.get(A)).json;
    expect(before.entitlements.modules).toContain("proof_room_vault");
    // The plan follows the subscription (Phase 6): changing it there switches modules.
    const down = await studio.patch("/api/studio/orgs/northside-neighbors/subscription", {
      planCode: "foundation",
    });
    expect(down.status).toBe(200);
    const after = (await owner.get(A)).json;
    expect(after.plan.name).toBe("Foundation");
    expect(after.entitlements.modules).not.toContain("proof_room_vault");
    await studio.patch("/api/studio/orgs/northside-neighbors", {
      moduleOverrides: { proof_room_vault: true },
    });
    expect((await owner.get(A)).json.entitlements.modules).toContain("proof_room_vault");
    await studio.patch("/api/studio/orgs/northside-neighbors/subscription", { planCode: "growth" });
    await studio.patch("/api/studio/orgs/northside-neighbors", { moduleOverrides: {} });
    const audit = (await studio.get("/api/studio/orgs/northside-neighbors")).json.audit;
    expect(
      audit.find((a: { action: string }) => a.action === "organization.updated").metadata.changes,
    ).toBeTruthy();
  });

  it("rejects brand colors that would fail contrast, explaining why", async () => {
    const r = await studio.patch("/api/studio/orgs/northside-neighbors", {
      branding: { ink: "#999999", paper: "#FFFFFF" },
    });
    expect(r.status).toBe(422);
    expect(r.json.issues[0].message).toMatch(/needs at least 4.5:1/);
  });

  it("rejects unknown modules", async () => {
    expect(
      (
        await studio.patch("/api/studio/orgs/northside-neighbors", {
          moduleOverrides: { teleport: true },
        })
      ).status,
    ).toBe(422);
  });

  it("support access needs a reason, is audited, and the owner can see it happened", async () => {
    expect((await studio.post(`${A}/support-sessions`, { reason: "help" })).status).toBe(422);
    const start = await studio.post(`${A}/support-sessions`, {
      reason: "Helping with the member import",
      minutes: 30,
    });
    expect(start.status).toBe(201);
    expect((await studio.get(A)).json.supportSessionId).toBe(start.json.id);
    const ownerLog = (await owner.get(`${A}/audit`)).json;
    expect(ownerLog[0]).toMatchObject({
      action: "support.started",
      actorKind: "studio_admin",
      reason: "Helping with the member import",
    });
    expect((await studio.post(`${A}/support-sessions/${start.json.id}/end`)).status).toBe(200);
    expect((await studio.get(A)).json.supportSessionId).toBeNull();
  });

  it("the platform audit log covers every organization", async () => {
    const r = await studio.get("/api/studio/audit?limit=200");
    const slugs = new Set(r.json.map((a: { orgSlug: string | null }) => a.orgSlug));
    expect(slugs.has("northside-neighbors")).toBe(true);
    expect(slugs.has("harbor-tax")).toBe(true);
  });
});

describe("workspace briefing", () => {
  it("is available to workspace roles, not to portal members", async () => {
    // Staff see no decisions or studio figures; those are for owners and managers.
    expect((await staff.get(`${A}/briefing`)).json).toMatchObject({ decisions: [], studio: null });
    expect((await member.get(`${A}/briefing`)).status).toBe(404);
  });
});
