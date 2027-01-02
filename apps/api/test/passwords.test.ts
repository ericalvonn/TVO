/**
 * Passwords: an invitation carries a temporary one, the person has to create
 * their own, and only an account manager can send a new one.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { welcomeAdmins } from "../src/auth/first-admins.js";
import { passwordProblem } from "../src/auth/passwords.js";
import { DASHBOARD, Browser, harness, signedIn, type Harness } from "./harness.js";
import freshDatabase from "./global-setup.js";

const NS = "northside-neighbors";
const OWN = "copper kettle harbor moss";

it("turns away passwords that are easy to guess", () => {
  for (const p of ["short", "password1234", "111111111111", "qwerty123456", "aaaaaaaaaaaa"])
    expect(passwordProblem(p), p).toBeTruthy();
  expect(passwordProblem("nadia.newhire1", "nadia.newhire@example.org")).toBeTruthy();
  expect(passwordProblem("x".repeat(129))).toBeTruthy();
  expect(passwordProblem(OWN)).toBeNull();
});

describe("accounts and their passwords", () => {
  let h: Harness;
  let owner: Browser;
  beforeAll(async () => {
    await freshDatabase();
    h = await harness();
    owner = await signedIn(h, "olivia.owner@northside.example.org");
  });
  afterAll(async () => {
    await h.close();
    await freshDatabase();
  });
  const enter = (b: Browser, email: string, password: string) =>
    b.post("/api/auth/sign-in/email", { email, password, rememberMe: true });
  const invite = async (email: string, role = "staff") => {
    h.email.clear();
    const r = await owner.post(`/api/orgs/${NS}/members`, { email, name: "New Person", role });
    expect(r.status).toBe(201);
    const text = h.email.lastTo(email)!.text;
    return { text, temp: /temporary password: (\S+)/.exec(text)?.[1] };
  };

  it("emails a temporary password that only leads to creating your own", async () => {
    const { text, temp } = await invite("nadia@example.org");
    expect(temp).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(text).toContain(`${DASHBOARD}/sign-in`);
    const stored = await h.admin.query(
      "SELECT password FROM auth.accounts a JOIN users u ON u.id = a.user_id WHERE u.email = $1",
      ["nadia@example.org"],
    );
    expect(stored.rows[0].password).not.toContain(temp);

    const b = new Browser(h);
    expect((await enter(b, "nadia@example.org", "not-the-password")).status).toBe(401);
    const ok = await enter(b, "nadia@example.org", temp!);
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ ok: true });
    expect((await b.get("/api/me")).json.mustCreatePassword).toBe(true);
    // It works once.
    expect((await enter(new Browser(h), "nadia@example.org", temp!)).status).toBe(401);
    expect((await b.get(`/api/orgs/${NS}`)).json.error).toBe("password_needed");

    expect((await b.post("/api/password", { password: "password1234" })).status).toBe(422);
    expect((await b.post("/api/password", { password: OWN })).status).toBe(200);
    expect((await b.get("/api/me")).json.mustCreatePassword).toBe(false);
    expect((await b.get(`/api/orgs/${NS}`)).status).toBe(200);
    // The temporary one is done, and this can't be used to change a password.
    expect((await enter(new Browser(h), "nadia@example.org", temp!)).status).toBe(401);
    expect((await b.post("/api/password", { password: `${OWN} two` })).status).toBe(409);
    expect((await enter(new Browser(h), "NADIA@example.org", OWN)).status).toBe(200);
  });

  it("never replaces a password someone already made", async () => {
    const nadia = (await owner.get(`/api/orgs/${NS}/members`)).json.find(
      (m: { email: string }) => m.email === "nadia@example.org",
    );
    expect((await owner.del(`/api/orgs/${NS}/members/${nadia.id}`)).status).toBeLessThan(300);
    const again = await invite("nadia@example.org");
    expect(again.temp).toBeUndefined();
    expect(again.text).toContain("password you already have");
    expect((await enter(new Browser(h), "nadia@example.org", OWN)).status).toBe(200);
  });

  const send = (by: Browser, id: string) => by.post(`/api/orgs/${NS}/members/${id}/temp-password`);
  const member = async (email: string) =>
    (await owner.get(`/api/orgs/${NS}/members`)).json.find(
      (m: { email: string }) => m.email === email,
    );

  it("stops an unused temporary password after seven days; the account manager sends another", async () => {
    const { temp } = await invite("rowan@example.org");
    await h.admin.query("UPDATE auth.temp_passwords SET expires_at = now() - interval '1 minute'");
    expect((await enter(new Browser(h), "rowan@example.org", temp!)).status).toBe(401);
    h.email.clear();
    const r = await send(owner, (await member("rowan@example.org")).id);
    expect([r.status, r.json]).toEqual([200, { sentTo: "rowan@example.org" }]);
    const text = h.email.lastTo("rowan@example.org")!.text;
    const next = /temporary password: (\S+)/.exec(text)![1]!;
    expect(next).not.toBe(temp);
    const b = new Browser(h);
    expect((await enter(b, "rowan@example.org", next)).status).toBe(200);
    expect((await b.post("/api/password", { password: OWN })).status).toBe(200);
  });

  it("replaces a forgotten password, ends their sign-ins and is written down", async () => {
    const b = new Browser(h);
    expect((await enter(b, "rowan@example.org", OWN)).status).toBe(200);
    h.email.clear();
    expect((await send(owner, (await member("rowan@example.org")).id)).status).toBe(200);
    expect((await b.get("/api/me")).status).toBe(401);
    expect((await enter(b, "rowan@example.org", OWN)).status).toBe(401);
    const temp = /temporary password: (\S+)/.exec(h.email.lastTo("rowan@example.org")!.text)![1]!;
    expect((await enter(b, "rowan@example.org", temp)).status).toBe(200);
    const { rows } = await h.admin.query(
      "SELECT metadata FROM audit_log WHERE action = 'membership.temp_password_sent'",
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(temp);
  });

  it("is only for the people someone looks after", async () => {
    const quinn = await invite("quinn@example.org", "manager");
    const q = new Browser(h);
    await enter(q, "quinn@example.org", quinn.temp!);
    await q.post("/api/password", { password: OWN });
    const manager = await signedIn(h, "quinn@example.org");
    const olivia = await member("olivia.owner@northside.example.org");
    expect((await send(manager, olivia.id)).status).toBe(403);
    expect((await send(owner, olivia.id)).json.error).toBe("own_temp_password");
    const rowan = await member("rowan@example.org");
    const sam = await signedIn(h, "sam.staff@northside.example.org");
    expect((await send(sam, rowan.id)).status).toBe(403);
    expect((await send(manager, rowan.id)).status).toBe(200);
    // Someone another organization also relies on is the studio's to help.
    await h.admin.query(
      `INSERT INTO memberships (org_id, user_id, role, status)
       SELECT o.id, u.id, 'staff', 'active' FROM organizations o, users u
       WHERE o.slug = 'crumb-and-copper' AND u.email = 'rowan@example.org'`,
    );
    expect((await send(owner, rowan.id)).json.error).toBe("belongs_elsewhere");
    const avery = await signedIn(h, "avery.admin@proofandbatter.example");
    expect((await send(avery, rowan.id)).status).toBe(200);
    expect((await send(avery, olivia.id)).status).toBe(200);
  });

  it("pauses an account after ten wrong guesses; a new temporary password ends the pause", async () => {
    owner = await signedIn(h, "olivia.owner@northside.example.org");
    const { temp } = await invite("casey.g@example.org");
    for (let i = 0; i < 10; i++)
      expect((await enter(new Browser(h), "casey.g@example.org", `guess number ${i}`)).status).toBe(
        401,
      );
    expect((await enter(new Browser(h), "casey.g@example.org", temp!)).status).toBe(429);
    h.email.clear();
    await send(owner, (await member("casey.g@example.org")).id);
    const next = /temporary password: (\S+)/.exec(h.email.lastTo("casey.g@example.org")!.text)![1]!;
    expect((await enter(new Browser(h), "casey.g@example.org", next)).status).toBe(200);
  });

  it("emails a studio admin with no password one when the API starts, once", async () => {
    await h.admin.query(
      `INSERT INTO users (email, name, platform_role, email_verified)
       VALUES ('first.admin@studio-test.com', 'First Admin', 'studio_admin', true),
              ('made.up@studio.example', 'Made Up', 'studio_admin', true)`,
    );
    h.email.clear();
    const live = {
      ...h.app.services,
      config: { ...h.app.services.config, NODE_ENV: "production" },
    };
    expect(await welcomeAdmins(live as typeof h.app.services)).toBe(1);
    const text = h.email.lastTo("first.admin@studio-test.com")!.text;
    const temp = /temporary password: (\S+)/.exec(text)![1]!;
    expect(h.email.lastTo("made.up@studio.example")).toBeUndefined();
    expect(await welcomeAdmins(live as typeof h.app.services)).toBe(0);
    const b = new Browser(h);
    expect((await enter(b, "first.admin@studio-test.com", temp)).status).toBe(200);
    expect((await b.post("/api/password", { password: OWN })).status).toBe(200);
    expect(await welcomeAdmins(live as typeof h.app.services)).toBe(0);
  });

  it("still asks an owner for their code after the password", async () => {
    const { temp } = await invite("morgan@example.org", "manager");
    const b = new Browser(h);
    await enter(b, "morgan@example.org", temp!);
    await b.post("/api/password", { password: OWN });
    expect((await b.get(`/api/orgs/${NS}`)).json.error).toBe("two_factor_setup_required");
  });

  it("sends a client's customer to that client's portal", async () => {
    const c = await h.admin.query(
      `INSERT INTO contacts (org_id, first_name, last_name, email)
       SELECT id, 'Casey', 'Customer', 'casey@example.org' FROM organizations WHERE slug = $1 RETURNING id`,
      [NS],
    );
    h.email.clear();
    expect(
      (await owner.post(`/api/orgs/${NS}/contacts/${c.rows[0].id}/portal-invite`)).status,
    ).toBe(200);
    const text = h.email.lastTo("casey@example.org")!.text;
    expect(text).toContain(`/${NS}/sign-in`);
    expect(text).toMatch(/temporary password: \S+/);
    h.email.clear();
    expect(
      (await owner.post(`/api/orgs/${NS}/contacts/${c.rows[0].id}/temp-password`)).status,
    ).toBe(200);
    expect(h.email.lastTo("casey@example.org")!.text).toContain(`/${NS}/sign-in`);
  });

  it("gives nobody a way to make an account", async () => {
    const b = new Browser(h);
    for (const p of [
      "sign-up/email",
      "sign-in/magic-link",
      "change-password",
      "set-password",
      "verify-password",
      "request-password-reset",
      "reset-password",
    ])
      expect(
        (
          await b.post(`/api/auth/${p}`, {
            email: "walk-in@example.org",
            name: "Walk In",
            password: OWN,
            newPassword: OWN,
            currentPassword: OWN,
          })
        ).status,
        p,
      ).toBeGreaterThanOrEqual(400);
    const found = await h.admin.query("SELECT 1 FROM users WHERE email = 'walk-in@example.org'");
    expect(found.rows).toHaveLength(0);
  });
});
