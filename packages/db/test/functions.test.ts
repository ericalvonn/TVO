/** Permission rules enforced by the database's own functions. */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario } from "./scenario.js";

const invite = "SELECT app.invite_member(app.current_org_id(), $1, 'Newcomer', $2) AS id";

describe("inviting people", () => {
  const cases: [string, string, boolean][] = [
    ["owner", "owner", true],
    ["owner", "manager", true],
    ["owner", "staff", true],
    ["owner", "member", true],
    ["manager", "owner", false],
    ["manager", "manager", false],
    ["manager", "staff", true],
    ["manager", "volunteer", true],
    ["manager", "member", true],
    ["staff", "staff", false],
    ["staff", "volunteer", false],
    ["volunteer", "volunteer", false],
    ["member", "member", false],
    ["studio", "owner", true],
  ];
  for (const [who, role, allowed] of cases) {
    it(`${who} ${allowed ? "can" : "cannot"} invite a ${role}`, async () => {
      await scenario(async (s) => {
        const r = await s.as({ user: P[who as keyof typeof P], org: A }, invite, [
          "new.one@northside.example.org",
          role,
        ]);
        if (allowed) expect(r.ok).toBe(true);
        else expect(r).toMatchObject({ ok: false, code: "PB403" });
      });
    });
  }

  it("writes an audit entry in the same transaction", async () => {
    await scenario(async (s) => {
      const r = await s.as<{ id: string }>({ user: P.owner, org: A }, invite, [
        "Audit.Me@Northside.example.org",
        "staff",
      ]);
      expect(r.ok).toBe(true);
      const audit = await s.admin(
        "SELECT action, actor_kind, metadata, org_id FROM audit_log WHERE target_id = $1",
        [r.ok && r.rows[0]!.id],
      );
      expect(audit).toEqual([
        {
          action: "membership.invited",
          actor_kind: "user",
          metadata: expect.objectContaining({
            email: "audit.me@northside.example.org",
            role: "staff",
          }),
          org_id: await s.orgId(A),
        },
      ]);
    });
  });

  it("refuses an existing member, accepts a removed one back", async () => {
    await scenario(async (s) => {
      expect(await s.as({ user: P.owner, org: A }, invite, [P.staff, "staff"])).toMatchObject({
        ok: false,
        code: "PB409",
      });
      await s.admin("UPDATE memberships SET status = 'removed' WHERE user_id = $1", [
        await s.userId(P.staff),
      ]);
      expect((await s.as({ user: P.owner, org: A }, invite, [P.staff, "volunteer"])).ok).toBe(true);
    });
  });

  it("refuses bad email addresses", async () => {
    await scenario(async (s) => {
      expect(
        await s.as({ user: P.owner, org: A }, invite, ["not-an-email", "staff"]),
      ).toMatchObject({ ok: false, code: "PB422" });
    });
  });

  it("marks a studio admin's action as studio_admin in the audit log", async () => {
    await scenario(async (s) => {
      const r = await s.as<{ id: string }>({ user: P.studio, org: B }, invite, [
        "second.owner@crumbandcopper.example.com",
        "owner",
      ]);
      const audit = await s.admin("SELECT actor_kind FROM audit_log WHERE target_id = $1", [
        r.ok && r.rows[0]!.id,
      ]);
      expect(audit).toEqual([{ actor_kind: "studio_admin" }]);
    });
  });
});

describe("changing roles and removing people", () => {
  const membershipOf = async (s: Parameters<Parameters<typeof scenario>[0]>[0], email: string) =>
    (
      await s.admin<{ id: string }>(
        "SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.org_id WHERE u.email = $1 AND o.slug = $2",
        [email, A],
      )
    )[0]!.id;

  it("a manager can move staff to volunteer but cannot promote anyone to manager or owner", async () => {
    await scenario(async (s) => {
      const staff = await membershipOf(s, P.staff);
      expect(
        (
          await s.as(
            { user: P.manager, org: A },
            "SELECT app.change_member_role($1, 'volunteer')",
            [staff],
          )
        ).ok,
      ).toBe(true);
      expect(
        await s.as({ user: P.manager, org: A }, "SELECT app.change_member_role($1, 'manager')", [
          staff,
        ]),
      ).toMatchObject({ code: "PB403" });
      expect(
        await s.as({ user: P.manager, org: A }, "SELECT app.change_member_role($1, 'owner')", [
          staff,
        ]),
      ).toMatchObject({ code: "PB403" });
    });
  });

  it("a manager cannot change their own role or the owner's", async () => {
    await scenario(async (s) => {
      expect(
        await s.as({ user: P.manager, org: A }, "SELECT app.change_member_role($1, 'staff')", [
          await membershipOf(s, P.manager),
        ]),
      ).toMatchObject({ code: "PB403" });
      expect(
        await s.as({ user: P.manager, org: A }, "SELECT app.change_member_role($1, 'staff')", [
          await membershipOf(s, P.owner),
        ]),
      ).toMatchObject({ code: "PB403" });
      expect(
        await s.as({ user: P.manager, org: A }, "SELECT app.remove_member($1)", [
          await membershipOf(s, P.owner),
        ]),
      ).toMatchObject({ code: "PB403" });
    });
  });

  it("staff, volunteers and members cannot change roles", async () => {
    await scenario(async (s) => {
      const vol = await membershipOf(s, P.volunteer);
      for (const who of [P.staff, P.volunteer, P.member]) {
        expect(
          await s.as({ user: who, org: A }, "SELECT app.change_member_role($1, 'staff')", [vol]),
        ).toMatchObject({ code: "PB403" });
        expect(
          await s.as({ user: who, org: A }, "SELECT app.remove_member($1)", [vol]),
        ).toMatchObject({ code: "PB403" });
      }
    });
  });

  it("the last owner cannot be demoted or removed", async () => {
    await scenario(async (s) => {
      const owner = await membershipOf(s, P.owner);
      expect(
        await s.as({ user: P.owner, org: A }, "SELECT app.change_member_role($1, 'manager')", [
          owner,
        ]),
      ).toMatchObject({ code: "PB409" });
      expect(
        await s.as({ user: P.owner, org: A }, "SELECT app.remove_member($1)", [owner]),
      ).toMatchObject({ code: "PB409" });
      await s.as({ user: P.owner, org: A }, "SELECT app.change_member_role($1, 'owner')", [
        await membershipOf(s, P.manager),
      ]);
      expect(
        (
          await s.as({ user: P.owner, org: A }, "SELECT app.change_member_role($1, 'manager')", [
            owner,
          ])
        ).ok,
      ).toBe(true);
    });
  });

  it("role changes and removals are audited with before and after", async () => {
    await scenario(async (s) => {
      const staff = await membershipOf(s, P.staff);
      await s.as({ user: P.owner, org: A }, "SELECT app.change_member_role($1, 'manager')", [
        staff,
      ]);
      await s.as({ user: P.owner, org: A }, "SELECT app.remove_member($1)", [staff]);
      const rows = await s.admin(
        "SELECT action, metadata->>'from' AS f, metadata->>'to' AS t FROM audit_log WHERE target_id = $1 ORDER BY id",
        [staff],
      );
      expect(rows).toEqual([
        { action: "membership.role_changed", f: "staff", t: "manager" },
        { action: "membership.removed", f: null, t: null },
      ]);
    });
  });

  it("a membership in another org is reported as not found", async () => {
    await scenario(async (s) => {
      const staff = await membershipOf(s, P.staff);
      expect(
        await s.as({ user: P.otherOwner, org: B }, "SELECT app.remove_member($1)", [staff]),
      ).toMatchObject({ code: "PB404" });
    });
  });

  const ask = "SELECT app.temp_password_for($1) AS r";
  it("a temporary password follows who manages whom, and never crosses organizations", async () => {
    await scenario(async (s) => {
      const staff = await membershipOf(s, P.staff);
      const owner = await membershipOf(s, P.owner);
      expect(await s.as({ user: P.otherOwner, org: B }, ask, [staff])).toMatchObject({
        code: "PB404",
      });
      expect(await s.as({ user: P.staff, org: A }, ask, [owner])).toMatchObject({ code: "PB403" });
      expect(await s.as({ user: P.manager, org: A }, ask, [owner])).toMatchObject({
        code: "PB403",
      });
      expect(await s.as({ user: P.owner, org: A }, ask, [owner])).toMatchObject({ code: "PB409" });
      expect(await s.as({ user: P.manager, org: A }, ask, [staff])).not.toHaveProperty("code");
    });
  });
});

describe("support access", () => {
  it("only studio admins can start it, and a reason is required", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      expect(
        await s.as(
          { user: P.owner, org: A },
          "SELECT app.start_support_session($1, 'I would like to look', 30)",
          [aId],
        ),
      ).toMatchObject({ code: "PB403" });
      expect(
        await s.as({ user: P.studio, org: A }, "SELECT app.start_support_session($1, 'help', 30)", [
          aId,
        ]),
      ).toMatchObject({ code: "PB422" });
      expect(
        await s.as(
          { user: P.studio, org: A },
          "SELECT app.start_support_session($1, 'Fixing the contact import', 600)",
          [aId],
        ),
      ).toMatchObject({ code: "PB422" });
    });
  });

  it("starting and ending are audited with the reason and the session id", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r = await s.as<{ id: string }>(
        { user: P.studio, org: A },
        "SELECT app.start_support_session($1, 'Fixing the contact import', 30) AS id",
        [aId],
      );
      const id = r.ok ? r.rows[0]!.id : "";
      await s.as({ user: P.studio, org: A }, "SELECT app.end_support_session($1)", [id]);
      const rows = await s.admin(
        "SELECT action, reason, support_session_id, actor_kind FROM audit_log WHERE target_id = $1 ORDER BY id",
        [id],
      );
      expect(rows).toEqual([
        {
          action: "support.started",
          reason: "Fixing the contact import",
          support_session_id: id,
          actor_kind: "studio_admin",
        },
        {
          action: "support.ended",
          reason: null,
          support_session_id: null,
          actor_kind: "studio_admin",
        },
      ]);
    });
  });

  it("the org's owner can see that support access happened", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      await s.as(
        { user: P.studio, org: A },
        "SELECT app.start_support_session($1, 'Fixing the contact import', 30)",
        [aId],
      );
      const r = await s.as({ user: P.owner, org: A }, "SELECT reason FROM support_sessions");
      expect(r.ok && r.rows).toEqual([{ reason: "Fixing the contact import" }]);
      const staff = await s.as({ user: P.staff, org: A }, "SELECT reason FROM support_sessions");
      expect(staff.ok && staff.rows).toEqual([]);
    });
  });
});

describe("the audit log is append-only", () => {
  it("even the table owner cannot update, delete or truncate it", async () => {
    await scenario(async (s) => {
      await s.admin("INSERT INTO audit_log (actor_kind, action) VALUES ('system', 'test.entry')");
      await s.admin("SAVEPOINT a");
      await expect(s.admin("UPDATE audit_log SET action = 'x.y'")).rejects.toMatchObject({
        code: "PB403",
      });
      await s.admin("ROLLBACK TO SAVEPOINT a");
      await expect(s.admin("DELETE FROM audit_log")).rejects.toMatchObject({ code: "PB403" });
      await s.admin("ROLLBACK TO SAVEPOINT a");
      await expect(s.admin("TRUNCATE audit_log")).rejects.toMatchObject({ code: "PB403" });
    });
  });

  it("write_audit refuses entries for an org the caller does not belong to", async () => {
    await scenario(async (s) => {
      const bId = await s.orgId(B);
      expect(
        await s.as(
          { user: P.owner, orgId: bId },
          "SELECT app.write_audit($1, 'export.started', NULL, NULL, NULL, '{}')",
          [bId],
        ),
      ).toMatchObject({ code: "PB403" });
      expect(
        await s.as(
          { user: null, org: A },
          "SELECT app.write_audit(NULL, 'export.started', NULL, NULL, NULL, '{}')",
        ),
      ).toMatchObject({ code: "PB401" });
    });
  });
});

describe("users", () => {
  it("cannot grant themselves a platform role or change their email", async () => {
    await scenario(async (s) => {
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE users SET platform_role = 'studio_admin' WHERE email = $1",
          [P.owner],
        ),
      ).toMatchObject({ ok: false });
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE users SET email = 'x@y.example' WHERE email = $1",
          [P.owner],
        ),
      ).toMatchObject({ ok: false });
      expect(
        (
          await s.as(
            { user: P.owner, org: A },
            "UPDATE users SET name = 'Olivia O.' WHERE email = $1 RETURNING id",
            [P.owner],
          )
        ).ok,
      ).toBe(true);
    });
  });

  it("only a studio admin can disable someone, and never themselves", async () => {
    await scenario(async (s) => {
      // The owner's update matches no rows: other people's accounts are not theirs to change.
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE users SET disabled_at = now() WHERE email = $1 RETURNING id",
          [P.staff],
        ),
      ).toEqual({ ok: true, rows: [] });
      expect(
        await s.as(
          { user: P.studio, org: null },
          "UPDATE users SET disabled_at = now() WHERE email = $1",
          [P.studio],
        ),
      ).toMatchObject({ ok: false, code: "PB403" });
      expect(
        (
          await s.as(
            { user: P.studio, org: null },
            "UPDATE users SET disabled_at = now() WHERE email = $1 RETURNING id",
            [P.staff],
          )
        ).ok,
      ).toBe(true);
    });
  });
});
