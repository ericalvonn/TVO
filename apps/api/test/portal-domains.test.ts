/**
 * Phase 10 part 6 through the HTTP API: the studio adds a client's address, the
 * DNS proof turns it on, sign-in works there for that client's customers only,
 * the address can act only on its own portal, and emailed links follow it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signInLink } from "../src/lib/portal-domains.js";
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
/** Asks for a new password at an address and returns the link emailed. */
const linkFor = async (email: string, origin: string, slug = NS) => {
  h.email.clear();
  const b = new Browser(h, origin);
  const r = await b.post("/api/auth/request-password-reset", {
    email,
    redirectTo: `${origin}/${slug}/reset-password`,
  });
  const text = h.email.lastTo(email)?.text ?? "";
  return { b, status: r.status, link: /https?:\/\/\S*#token=\S*/.exec(text)?.[0] };
};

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
    expect((await linkFor(MARIA, OWN)).status).toBe(403);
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

  it("a customer signs in there, and a new-password link opens there", async () => {
    const { link } = await linkFor(MARIA, OWN);
    expect(link).toMatch(new RegExp(`^${OWN}/${NS}/reset-password#token=`));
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
      const { link } = await linkFor(email, OWN);
      expect(link, email).toMatch(new RegExp(`^${PORTAL}/${NS}/reset-password#token=`));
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
    expect((await linkFor(MARIA, OWN)).status).toBe(403);
    expect((await maria.post(`/api/portal/${NS}/messages`, { body: "Hi" })).status).toBe(403);
    const { rows } = await h.admin.query(
      "SELECT action FROM audit_log WHERE action LIKE 'portal_domain.%' ORDER BY id",
    );
    expect(rows.map((r) => r.action)).toEqual(["portal_domain.added", "portal_domain.removed"]);
  });
});

describe("signInLink", () => {
  const o = {
    ours: ["https://app.pb.example", "https://portal.pb.example"],
    portalUrl: "https://portal.pb.example",
    slugOf: (x: string) => (x === "https://portal.client.example" ? "client" : null),
  };
  const url = (cb: string) =>
    `https://app.pb.example/api/auth/magic-link/verify?token=t&callbackURL=${encodeURIComponent(cb)}`;

  it("never leads from our address to a client's", () => {
    const l = new URL(
      signInLink(url("https://portal.client.example/client"), "https://app.pb.example", {
        ...o,
        ownAllowed: true,
      }),
    );
    expect(l.origin).toBe("https://app.pb.example");
    expect(l.searchParams.get("callbackURL")).toBe("https://portal.pb.example/client");
  });

  it("ignores an address it doesn't know", () => {
    const l = new URL(signInLink(url("/x"), "https://evil.example", { ...o, ownAllowed: true }));
    expect(l.origin).toBe("https://app.pb.example");
  });
});
