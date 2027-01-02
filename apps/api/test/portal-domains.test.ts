/**
 * Phase 10 part 6 through the HTTP API: the studio adds a client's address, the
 * DNS proof turns it on, sign-in works there for that client's customers only,
 * the address can act only on its own portal, and emailed links follow it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import freshDatabase from "./global-setup.js";
import { Browser, PORTAL, harness, signedIn, type Harness, PASSWORD } from "./harness.js";

let h: Harness;
let avery: Browser, olivia: Browser;
const NS = "northside-neighbors";
const CC = "crumb-and-copper";
const HOST = "portal.northside.example.org";
const OWN = `https://${HOST}`;
const MARIA = "maria.member@northside.example.org";
const path = (slug = NS) => `/api/studio/orgs/${slug}/portal-domain`;
const txt = new Map<string, string[]>();
let reachable = false;
let dnsDown = false;

beforeAll(async () => {
  await freshDatabase();
  h = await harness({
    domainLookup: {
      txt: async (name) => {
        if (dnsDown) throw new Error("ETIMEOUT");
        return txt.get(name) ?? null;
      },
      reaches: async () => reachable,
    },
  });
  avery = await signedIn(h, "avery.admin@proofandbatter.example");
  olivia = await signedIn(h, "olivia.owner@northside.example.org");
});
afterAll(async () => {
  await h.close();
  await freshDatabase();
});

const host = async (x: string) =>
  (await avery.get(`/api/public/portal-host?host=${encodeURIComponent(x)}`)).json;
/** Tries to sign in from an address. */
const tryAt = async (email: string, origin: string) =>
  (await new Browser(h, origin).post("/api/auth/sign-in/email", { email, password: PASSWORD }))
    .status;

describe("setting up an address", () => {
  it("is the studio's, for plans with a portal, and never one of ours", async () => {
    expect((await olivia.get(path())).status).toBe(403);
    expect((await olivia.post(path(), { hostname: HOST })).status).toBe(403);
    await h.admin.query(
      `UPDATE organizations SET module_overrides = '{"portal": false}' WHERE slug = $1`,
      [CC],
    );
    expect((await avery.post(path(CC), { hostname: "p.crumb.example.com" })).json.error).toBe(
      "portal_not_in_plan",
    );
    for (const bad of ["example.org", "www.example.org", "not an address"])
      expect((await avery.post(path(), { hostname: bad })).status, bad).toBe(422);
    const r = await avery.post(path(), { hostname: `https://Portal.Northside.example.org/` });
    expect(r.status).toBe(201);
    expect(r.json.domain).toMatchObject({
      hostname: HOST,
      status: "pending",
      proof: {
        name: `_pb-portal.${HOST}`,
        value: expect.stringMatching(/^pb-verify=[0-9a-f]{32}$/),
      },
    });
    expect((await avery.post(path(), { hostname: "b.northside.example.org" })).json.error).toBe(
      "domain_exists",
    );
    const saved = await avery.patch(path(), { cnameTarget: "abc.up.railway.app" });
    expect(saved.json.domain.cnameTarget).toBe("abc.up.railway.app");
  });

  it("does nothing until the proof is there", async () => {
    expect(await host(HOST)).toEqual({ kind: "unknown" });
    txt.set(`_pb-portal.${HOST}`, ["pb-verify=somebody-elses"]);
    expect((await avery.post(`${path()}/check`)).json.domain).toMatchObject({
      status: "pending",
      problem: "wrong_record",
    });
    expect(await host(HOST)).toEqual({ kind: "unknown" });
    expect(await tryAt(MARIA, OWN)).toBe(403);
  });

  it("the proof turns it on, and reaching the portal makes it live", async () => {
    const { proof } = (await avery.get(path())).json.domain;
    txt.set(proof.name, ["v=spf1 -all", proof.value]);
    expect((await avery.post(`${path()}/check`)).json.domain).toMatchObject({
      status: "verified",
      problem: "portal_unreachable",
    });
    expect(await host(HOST)).toEqual({ kind: "org", slug: NS });
    expect(await host(new URL(PORTAL).host)).toEqual({ kind: "home" });
    expect(await host("evil.example")).toEqual({ kind: "unknown" });
    // The worker finds the rest by itself.
    reachable = true;
    await h.admin.query("UPDATE org_domains SET last_checked_at = now() - interval '6 minutes'");
    await h.app.worker.runOnce();
    expect((await avery.get(path())).json.domain.status).toBe("live");
    dnsDown = true;
    for (let i = 0; i < 4; i++) await avery.post(`${path()}/check`);
    dnsDown = false;
    expect((await avery.get(path())).json.domain.status).toBe("live");
  });
});

describe("signing in on a client's address", () => {
  let maria: Browser;

  it("a customer signs in there, and a temporary password leads there", async () => {
    const who = (await olivia.get(`/api/orgs/${NS}/members`)).json.find(
      (m: { email: string }) => m.email === MARIA,
    );
    expect((await olivia.post(`/api/orgs/${NS}/members/${who.id}/temp-password`)).status).toBe(200);
    expect(h.email.lastTo(MARIA)!.text).toContain(`${OWN}/${NS}/sign-in`);
    maria = new Browser(h, OWN);
    await maria.signIn(MARIA);
    expect((await maria.get(`/api/portal/${NS}/home`)).status).toBe(200);
  });

  it("everyone with more than that signs in at our address instead", async () => {
    for (const email of [
      "avery.admin@proofandbatter.example",
      "olivia.owner@northside.example.org",
      "cam.customer@crumbandcopper.example.com",
    ]) {
      await new Browser(h).signIn(email);
      const r = await new Browser(h, OWN).post("/api/auth/sign-in/email", {
        email,
        password: PASSWORD,
      });
      expect(r.status, email).toBe(401);
      expect(r.json.elsewhere).toBe(`${PORTAL}/${NS}/sign-in`);
    }
  });

  it("the address acts only on its own portal", async () => {
    expect((await maria.post(`/api/portal/${NS}/messages`, { body: "Hello" })).status).toBeLessThan(
      300,
    );
    const other = await maria.post(`/api/portal/${CC}/messages`, { body: "Hello" });
    expect(other.json.error).toBe("cross_site_request");
    // Creating a first password there is fine.
    expect((await maria.post("/api/password", { password: PASSWORD })).status).toBe(409);
    expect((await maria.patch(`/api/me`, {})).json.error).toBe("cross_site_request");
    // Nor can a studio session be used from it.
    const borrowed = new Browser(h, OWN);
    borrowed.cookies = new Map(avery.cookies);
    expect((await borrowed.request("DELETE", path())).json.error).toBe("cross_site_request");
  });

  it("links in emails use it", async () => {
    expect(h.app.domains.base(NS)).toBe(OWN);
    expect(h.app.domains.base(CC)).toBe(PORTAL);
  });

  it("removing it ends all of that", async () => {
    expect((await avery.request("DELETE", path())).json.domain).toBeNull();
    expect(await host(HOST)).toEqual({ kind: "unknown" });
    expect(h.app.domains.base(NS)).toBe(PORTAL);
    expect(await tryAt(MARIA, OWN)).toBe(403);
    expect((await maria.post(`/api/portal/${NS}/messages`, { body: "Hi" })).status).toBe(403);
    const { rows } = await h.admin.query(
      "SELECT action FROM audit_log WHERE action LIKE 'portal_domain.%' ORDER BY id",
    );
    expect(rows.map((r) => r.action)).toEqual(["portal_domain.added", "portal_domain.removed"]);
  });
});
