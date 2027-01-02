/**
 * Phase 10 part 6: clients' own portal addresses (migration 0019). Only the
 * studio sets them up and nobody can mark one verified by hand; a DNS problem
 * takes an address down only after three checks in a row; and a sign-in link
 * opens on a client's address only for someone who is just that client's customer.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

const studio = { user: P.studio, org: A };
const worker = { user: null, worker: true };
type Out = Awaited<ReturnType<Scenario["as"]>>;
const code = (o: Out) => (o.ok ? "ok" : o.code);
const rows = (o: Out) => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows as Record<string, unknown>[];
};
const INSERT = "INSERT INTO org_domains (org_id, hostname) VALUES ($1, $2) RETURNING id";

const add = async (s: Scenario) =>
  rows(await s.as(studio, INSERT, [await s.orgId(A), "portal.northside.example.org"]))[0]!
    .id as string;
const check = async (s: Scenario, id: string, proof: string, reached = false) =>
  rows(
    await s.as(worker, "SELECT app.record_domain_check($1, $2, $3) AS s", [id, proof, reached]),
  )[0]!.s;
const answering = async (s: Scenario) =>
  rows(await s.as(worker, "SELECT * FROM app.portal_domains()"));

describe("portal addresses", () => {
  it("only the studio adds them, and only as waiting", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      for (const user of [P.owner, P.manager, P.member])
        expect(code(await s.as({ user, org: A }, INSERT, [org, "portal.x.example"]))).toBe("42501");
      const id = await add(s);
      expect(rows(await s.as({ user: P.owner, org: A }, "SELECT * FROM org_domains"))).toEqual([]);
      for (const col of ["status = 'live'", "verify_token = 'x'", "hostname = 'a.b.example'"])
        expect(code(await s.as(studio, `UPDATE org_domains SET ${col}`))).toBe("42501");
      expect(code(await s.as(studio, "SELECT app.record_domain_check($1, 'ok', true)", [id]))).toBe(
        "PB403",
      );
      expect(code(await s.as(studio, "SELECT * FROM app.portal_domains()"))).toBe("PB403");
      // One address each, and one organization per address.
      expect(code(await s.as(studio, INSERT, [org, "other.northside.example.org"]))).toBe("23505");
      expect(
        code(
          await s.as({ user: P.studio, org: B }, INSERT, [
            await s.orgId(B),
            "portal.northside.example.org",
          ]),
        ),
      ).toBe("23505");
    });
  });

  it("refuses a bare domain and anything that isn't an address", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      for (const h of [
        "example.org",
        "Portal.example.org",
        "portal.example.org/x",
        "a..b.org",
        "1.2.3.4",
      ])
        expect(code(await s.as(studio, INSERT, [org, h])), h).toBe("23514");
    });
  });

  it("goes from waiting to verified to live, and comes down only after three misses", async () => {
    await scenario(async (s) => {
      const id = await add(s);
      expect(await answering(s)).toEqual([]);
      expect(await check(s, id, "no_record")).toBe("pending");
      expect(await check(s, id, "ok")).toBe("verified");
      expect(await answering(s)).toEqual([
        { hostname: "portal.northside.example.org", slug: A, live: false },
      ]);
      expect(await check(s, id, "ok", true)).toBe("live");
      // The portal unreachable: links go back to our address at the third miss.
      expect(await check(s, id, "ok")).toBe("live");
      expect(await check(s, id, "ok")).toBe("live");
      expect(await check(s, id, "ok")).toBe("verified");
      expect(await check(s, id, "ok", true)).toBe("live");
      // DNS that can't be asked says nothing either way.
      for (let i = 0; i < 5; i++) expect(await check(s, id, "dns_unavailable")).toBe("live");
      expect(await check(s, id, "wrong_record")).toBe("live");
      expect(await check(s, id, "no_record")).toBe("live");
      expect(await check(s, id, "no_record")).toBe("pending");
      expect(await answering(s)).toEqual([]);
    });
  });

  it("is off without a portal in the plan, or once archived", async () => {
    await scenario(async (s) => {
      await check(s, await add(s), "ok", true);
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"portal": false}' WHERE slug = $1`,
        [A],
      );
      expect(await answering(s)).toEqual([]);
    });
    await scenario(async (s) => {
      await check(s, await add(s), "ok", true);
      await s.admin("UPDATE organizations SET status = 'archived' WHERE slug = $1", [A]);
      expect(await answering(s)).toEqual([]);
      expect(rows(await s.as(worker, "SELECT * FROM app.domains_due()"))).toEqual([]);
    });
  });

  it("is checked when added, then not again for five minutes", async () => {
    await scenario(async (s) => {
      const id = await add(s);
      const due = async () => rows(await s.as(worker, "SELECT id FROM app.domains_due()"));
      expect(await due()).toEqual([{ id }]);
      await check(s, id, "no_record");
      expect(await due()).toEqual([]);
      await s.admin("UPDATE org_domains SET last_checked_at = now() - interval '6 minutes'");
      expect(await due()).toEqual([{ id }]);
      await check(s, id, "ok", true);
      await s.admin("UPDATE org_domains SET last_checked_at = now() - interval '6 minutes'");
      expect(await due()).toEqual([]);
    });
  });

  it("sign-in links open there only for someone who is only that client's customer", async () => {
    await scenario(async (s) => {
      const ok = async (email: string, slug = A) =>
        (
          await s.admin<{ ok: boolean }>("SELECT app.portal_sign_in_allowed($1, $2) AS ok", [
            slug,
            email,
          ])
        )[0]!.ok;
      expect(await ok(P.member)).toBe(true);
      expect(await ok(P.member, B)).toBe(false);
      for (const who of [P.owner, P.manager, P.staff, P.studio, "nobody@example.org"])
        expect(await ok(who), who).toBe(false);
      // Also someone else's customer: a link there could be read by this client.
      await s.admin(
        `INSERT INTO memberships (org_id, user_id, role, status)
         SELECT o.id, u.id, 'member', 'invited' FROM organizations o, users u WHERE o.slug = $1 AND u.email = $2`,
        [B, P.member],
      );
      expect(await ok(P.member)).toBe(false);
      expect(code(await s.as(studio, "SELECT app.portal_sign_in_allowed('a', 'b')"))).toBe("42501");
    });
  });
});
