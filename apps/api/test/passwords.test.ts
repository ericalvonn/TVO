/**
 * Passwords: an invitation carries a temporary one, the person has to create
 * their own, and "Forgot password?" works for everyone with an account.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    const other = new Browser(h);
    await enter(other, "nadia@example.org", temp!);
    const ok = await enter(b, "nadia@example.org", temp!);
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ ok: true });
    expect((await b.get("/api/me")).json.mustCreatePassword).toBe(true);
    expect((await b.get(`/api/orgs/${NS}`)).json.error).toBe("password_needed");

    expect((await b.post("/api/password", { password: "password1234" })).status).toBe(422);
    expect((await b.post("/api/password", { password: OWN })).status).toBe(200);
    expect((await b.get("/api/me")).json.mustCreatePassword).toBe(false);
    expect((await b.get(`/api/orgs/${NS}`)).status).toBe(200);
    // The temporary one is done everywhere, and this can't be used to change a password.
    expect((await other.get("/api/me")).status).toBe(401);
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

  it("stops a temporary password after seven days; the reset link still works", async () => {
    const { temp } = await invite("rowan@example.org");
    await h.admin.query("UPDATE auth.temp_passwords SET expires_at = now() - interval '1 minute'");
    expect((await enter(new Browser(h), "rowan@example.org", temp!)).status).toBe(401);
    h.email.clear();
    const b = new Browser(h);
    const ask = (email: string) =>
      b.post("/api/auth/request-password-reset", {
        email,
        redirectTo: `${DASHBOARD}/reset-password`,
      });
    const sent = await ask("rowan@example.org");
    const link = /https?:\/\/\S+/.exec(h.email.lastTo("rowan@example.org")!.text)![0];
    expect(link).toMatch(new RegExp(`^${DASHBOARD}/reset-password#token=`));
    const token = link.split("token=")[1]!;
    expect(
      (await h.admin.query("SELECT identifier FROM auth.verifications")).rows.some(
        (r: { identifier: string }) => r.identifier.includes(token),
      ),
    ).toBe(false);
    const set = (newPassword: string) => b.post("/api/auth/reset-password", { newPassword, token });
    expect((await set("password1234")).json.code).toBe("WEAK_PASSWORD");
    expect((await set(OWN)).status).toBe(200);
    expect((await set(`${OWN} again`)).status).toBe(400);
    expect((await enter(b, "rowan@example.org", OWN)).status).toBe(200);
    expect((await b.get("/api/me")).json.mustCreatePassword).toBe(false);
    // Someone without an account hears the same thing, and gets nothing.
    const none = await ask("nobody@example.org");
    expect([none.status, none.json]).toEqual([sent.status, sent.json]);
    expect(h.email.lastTo("nobody@example.org")).toBeUndefined();
  });

  it("limits guesses at one account from anywhere, without locking the person out", async () => {
    const { temp } = await invite("quinn@example.org");
    for (let i = 0; i < 10; i++)
      expect((await enter(new Browser(h), "quinn@example.org", `guess number ${i}`)).status).toBe(
        401,
      );
    expect((await enter(new Browser(h), "quinn@example.org", temp!)).status).toBe(429);
    const b = new Browser(h);
    await b.signIn("quinn@example.org");
    // The link lets them in, but they still have to create a password, which then stays theirs.
    expect((await b.get("/api/me")).json.mustCreatePassword).toBe(true);
    expect((await b.post("/api/password", { password: OWN })).status).toBe(200);
    await new Browser(h).signIn("quinn@example.org");
    expect((await enter(new Browser(h), "quinn@example.org", OWN)).status).toBe(200);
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
  });

  it("gives nobody a way to make an account", async () => {
    const b = new Browser(h);
    for (const p of ["sign-up/email", "change-password", "set-password", "verify-password"])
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
    await b.post("/api/auth/sign-in/magic-link", { email: "walk-in@example.org" });
    const found = await h.admin.query("SELECT 1 FROM users WHERE email = 'walk-in@example.org'");
    expect(found.rows).toHaveLength(0);
  });
});
