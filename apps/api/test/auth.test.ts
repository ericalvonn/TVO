import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, PORTAL, authenticator, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
beforeAll(async () => {
  h = await harness();
});
afterAll(() => h.close());

const OWNER = "olivia.owner@northside.example.org";
const STAFF = "sam.staff@northside.example.org";
const MEMBER = "maria.member@northside.example.org";

describe("magic-link sign-in", () => {
  it("signs a known person in and sets a session cookie", async () => {
    const b = new Browser(h);
    const { verify, message } = await b.signIn(STAFF);
    expect(message.subject).toBe("Your sign-in link");
    expect(verify.status).toBe(302);
    const me = await b.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.json.user.email).toBe(STAFF);
    expect(me.json.memberships).toEqual([
      expect.objectContaining({ slug: "northside-neighbors", role: "staff" }),
    ]);
  });

  it("a link works only once", async () => {
    const b = new Browser(h);
    const { link } = await b.signIn(STAFF);
    const again = new Browser(h);
    await again.get(link.pathname + link.search);
    expect((await again.get("/api/me")).status).toBe(401);
  });

  it("a link expires after 15 minutes", async () => {
    const b = new Browser(h);
    await b.post("/api/auth/sign-in/magic-link", { email: STAFF, callbackURL: "/" });
    const link = new URL(/https?:\/\/\S+/.exec(h.email.lastTo(STAFF)!.text)![0]);
    await h.admin.query("UPDATE auth.verifications SET expires_at = now() - interval '1 minute'");
    await b.get(link.pathname + link.search);
    expect((await b.get("/api/me")).status).toBe(401);
  });

  it("never creates accounts and never says whether an email has one", async () => {
    const b = new Browser(h);
    h.email.clear();
    const res = await b.post("/api/auth/sign-in/magic-link", {
      email: "stranger@nowhere.example",
      callbackURL: "/",
    });
    expect(res.status).toBe(200);
    expect(h.email.outbox).toHaveLength(0);
    const { rows } = await h.admin.query(
      "SELECT 1 FROM users WHERE email = 'stranger@nowhere.example'",
    );
    expect(rows).toHaveLength(0);
  });

  it("sends no link to a disabled account", async () => {
    await h.admin.query(
      "UPDATE users SET disabled_at = now() WHERE email = 'val.volunteer@northside.example.org'",
    );
    try {
      h.email.clear();
      const res = await new Browser(h).post("/api/auth/sign-in/magic-link", {
        email: "val.volunteer@northside.example.org",
        callbackURL: "/",
      });
      expect(res.status).toBe(200);
      expect(h.email.outbox).toHaveLength(0);
    } finally {
      await h.admin.query(
        "UPDATE users SET disabled_at = NULL WHERE email = 'val.volunteer@northside.example.org'",
      );
    }
  });

  it("disabling someone ends their existing sessions' access at once", async () => {
    const b = await signedIn(h, "sid.staff@bayouyouth.example.org");
    expect((await b.get("/api/me")).status).toBe(200);
    await h.admin.query(
      "UPDATE users SET disabled_at = now() WHERE email = 'sid.staff@bayouyouth.example.org'",
    );
    try {
      expect((await b.get("/api/me")).status).toBe(401);
    } finally {
      await h.admin.query(
        "UPDATE users SET disabled_at = NULL WHERE email = 'sid.staff@bayouyouth.example.org'",
      );
    }
  });

  it("refuses sign-in requests from origins that are not ours", async () => {
    const b = new Browser(h, "https://evil.example");
    h.email.clear();
    const res = await b.post("/api/auth/sign-in/magic-link", { email: STAFF, callbackURL: "/" });
    expect(res.status).toBe(403);
    expect(h.email.outbox).toHaveLength(0);
  });

  it("refuses to redirect to another site after sign-in", async () => {
    const b = new Browser(h);
    h.email.clear();
    const res = await b.post("/api/auth/sign-in/magic-link", {
      email: STAFF,
      callbackURL: "https://evil.example/steal",
    });
    expect(res.status).toBe(403);
  });

  it("portal sign-in links point back to the portal", async () => {
    const b = new Browser(h, PORTAL);
    const { link } = await b.signIn(MEMBER);
    expect(link.origin).toBe(PORTAL);
  });

  it("first sign-in turns an invitation into an active membership, and is audited", async () => {
    const owner = await signedIn(h, OWNER);
    const invite = await owner.post("/api/orgs/northside-neighbors/members", {
      email: "first.timer@northside.example.org",
      name: "First Timer",
      role: "staff",
    });
    expect(invite.status).toBe(201);
    const before = await h.admin.query("SELECT status FROM memberships WHERE id = $1", [
      invite.json.id,
    ]);
    expect(before.rows[0].status).toBe("invited");
    await new Browser(h).signIn("first.timer@northside.example.org");
    const after = await h.admin.query("SELECT status FROM memberships WHERE id = $1", [
      invite.json.id,
    ]);
    expect(after.rows[0].status).toBe("active");
    const audit = await h.admin.query(
      "SELECT 1 FROM audit_log a JOIN users u ON u.id = a.actor_user_id WHERE u.email = 'first.timer@northside.example.org' AND a.action = 'auth.signed_in'",
    );
    expect(audit.rowCount).toBe(1);
  });

  it("signing out ends the session", async () => {
    const b = await signedIn(h, STAFF);
    expect((await b.post("/api/auth/sign-out")).status).toBe(200);
    expect((await b.get("/api/me")).status).toBe(401);
  });
});

describe("sign-in rate limits", () => {
  it("limits magic-link requests per address", async () => {
    const limited = await harness({ rateLimit: { window: 60, max: 1000, magicLinkMax: 3 } });
    try {
      const b = new Browser(limited);
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++)
        statuses.push(
          (await b.post("/api/auth/sign-in/magic-link", { email: STAFF, callbackURL: "/" })).status,
        );
      expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
      expect(statuses.slice(3)).toEqual([429, 429]);
    } finally {
      await limited.close();
    }
  });
});

describe("two-factor sign-in", () => {
  it("owners, managers and studio admins must set it up before doing anything", async () => {
    for (const email of [
      OWNER,
      "marcus.manager@northside.example.org",
      "avery.admin@proofandbatter.example",
    ]) {
      await h.admin.query(
        "DELETE FROM auth.totp_factors WHERE user_id = (SELECT id FROM users WHERE email = $1)",
        [email],
      );
      const b = new Browser(h);
      await b.signIn(email);
      const me = await b.get("/api/me");
      expect(me.json.twoFactor).toEqual({ required: true, enrolled: false, verified: false });
      const blocked = await b.get("/api/orgs/northside-neighbors");
      expect(blocked.status).toBe(403);
      expect(blocked.json.error).toBe("two_factor_setup_required");
    }
  });

  it("staff, volunteers and portal members do not need it", async () => {
    for (const email of [STAFF, "val.volunteer@northside.example.org", MEMBER]) {
      const b = new Browser(h);
      await b.signIn(email);
      expect((await b.get("/api/me")).json.twoFactor.required).toBe(false);
      expect((await b.get("/api/orgs/northside-neighbors")).status).toBe(200);
    }
  });

  it("setup gives recovery codes; a later sign-in must enter a code", async () => {
    const first = await signedIn(h, OWNER);
    expect((await first.get("/api/orgs/northside-neighbors")).status).toBe(200);

    const b = new Browser(h);
    await b.signIn(OWNER);
    const blocked = await b.get("/api/orgs/northside-neighbors");
    expect(blocked.json.error).toBe("two_factor_required");
    expect((await b.post("/api/two-factor/verify", { code: "000000" })).status).toBe(422);
    expect((await b.post("/api/two-factor/verify", { code: first.code!() })).status).toBe(200);
    expect((await b.get("/api/orgs/northside-neighbors")).status).toBe(200);
  });

  it("a code cannot be used twice", async () => {
    const first = await signedIn(h, OWNER);
    const code = first.code!();
    const a = new Browser(h);
    await a.signIn(OWNER);
    expect((await a.post("/api/two-factor/verify", { code })).status).toBe(200);
    const b = new Browser(h);
    await b.signIn(OWNER);
    expect((await b.post("/api/two-factor/verify", { code })).status).toBe(422);
  });

  it("locks after five wrong codes", async () => {
    const first = await signedIn(h, "mina.manager@bayouyouth.example.org");
    const b = new Browser(h);
    await b.signIn("mina.manager@bayouyouth.example.org");
    for (let i = 0; i < 5; i++)
      expect((await b.post("/api/two-factor/verify", { code: "123456" })).status).toBe(422);
    const locked = await b.post("/api/two-factor/verify", { code: first.code!() });
    expect(locked.status).toBe(429);
    expect(locked.json.message).toMatch(/15 minutes/);
    h.clock.now += 16 * 60_000;
    expect((await b.post("/api/two-factor/verify", { code: first.code!() })).status).toBe(200);
  });

  it("a recovery code works once", async () => {
    const b0 = new Browser(h);
    await b0.signIn("bea.owner@crumbandcopper.example.com");
    await h.admin.query(
      "DELETE FROM auth.totp_factors WHERE user_id = (SELECT id FROM users WHERE email = 'bea.owner@crumbandcopper.example.com')",
    );
    const setup = await b0.post("/api/two-factor/setup");
    const confirm = await b0.post("/api/two-factor/confirm", {
      code: authenticator(h, setup.json.secret)(),
    });
    const recovery = confirm.json.recoveryCodes[0];
    expect(confirm.json.recoveryCodes).toHaveLength(10);

    const b = new Browser(h);
    await b.signIn("bea.owner@crumbandcopper.example.com");
    expect((await b.post("/api/two-factor/verify", { recoveryCode: recovery })).status).toBe(200);
    const c = new Browser(h);
    await c.signIn("bea.owner@crumbandcopper.example.com");
    expect((await c.post("/api/two-factor/verify", { recoveryCode: recovery })).status).toBe(422);
  });

  it("stores the secret encrypted, never in plain text", async () => {
    const b = new Browser(h);
    await b.signIn("nia.owner@magnolianotary.example.com");
    await h.admin.query(
      "DELETE FROM auth.totp_factors WHERE user_id = (SELECT id FROM users WHERE email = 'nia.owner@magnolianotary.example.com')",
    );
    const { secret } = (await b.post("/api/two-factor/setup")).json;
    const { rows } = await h.admin.query(
      "SELECT secret_ciphertext FROM auth.totp_factors f JOIN users u ON u.id = f.user_id WHERE u.email = 'nia.owner@magnolianotary.example.com'",
    );
    expect(rows[0].secret_ciphertext).toMatch(/^v1\.k1\./);
    expect(rows[0].secret_ciphertext).not.toContain(secret);
  });
});
