/**
 * Cross-organization matrix. Every persona of organization A tries to read and
 * write organization B's rows, with A in context and with B forged into
 * context. All of it must fail. Later phases add their tables to TABLES.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

const A_PERSONAS = {
  owner: P.owner,
  manager: P.manager,
  staff: P.staff,
  volunteer: P.volunteer,
  member: P.member,
} as const;

/** Reads of organization B's rows, by table. `$1` is B's org id. */
const B_READS: Record<string, string> = {
  test_client_records: "SELECT * FROM test_client_records WHERE org_id = $1",
  memberships: "SELECT * FROM memberships WHERE org_id = $1",
  audit_log: "SELECT * FROM audit_log WHERE org_id = $1",
  support_sessions: "SELECT * FROM support_sessions WHERE org_id = $1",
  organizations: "SELECT * FROM organizations WHERE id = $1",
  users: "SELECT u.* FROM users u WHERE u.email = 'bea.owner@crumbandcopper.example.com'",
};

/** Writes against organization B. `$1` is B's org id. */
const B_WRITES: Record<string, string> = {
  "insert client record": "INSERT INTO test_client_records (org_id, note) VALUES ($1, 'x')",
  "update client record":
    "UPDATE test_client_records SET note = 'x' WHERE org_id = $1 RETURNING id",
  "delete client record": "DELETE FROM test_client_records WHERE org_id = $1 RETURNING id",
  "update organization": "UPDATE organizations SET name = 'Hijacked' WHERE id = $1 RETURNING id",
  "insert membership":
    "INSERT INTO memberships (org_id, user_id, role) SELECT $1, id, 'owner' FROM users LIMIT 1",
  "update membership": "UPDATE memberships SET role = 'owner' WHERE org_id = $1 RETURNING id",
  "delete membership": "DELETE FROM memberships WHERE org_id = $1 RETURNING id",
  "insert audit entry":
    "INSERT INTO audit_log (org_id, actor_kind, action) VALUES ($1, 'user', 'x.y')",
  "invite into B": "SELECT app.invite_member($1, 'intruder@evil.example', 'Intruder', 'owner')",
  "start support session in B": "SELECT app.start_support_session($1, 'trying to get in to B', 30)",
};

/** A write "fails" if it errors or touches no rows. */
function denied(o: Awaited<ReturnType<Scenario["as"]>>): boolean {
  return !o.ok || o.rows.length === 0;
}

describe("organization walls: personas of A cannot reach B", () => {
  for (const [label, email] of Object.entries(A_PERSONAS)) {
    for (const context of ["own org in context", "B forged into context"] as const) {
      describe(`${label}, ${context}`, () => {
        for (const [table, query] of Object.entries(B_READS)) {
          it(`cannot read B's ${table}`, async () => {
            await scenario(async (s) => {
              const bId = await s.orgId(B);
              const org = context === "own org in context" ? { org: A } : { orgId: bId };
              const r = await s.as(
                { user: email, ...org },
                query,
                query.includes("$1") ? [bId] : [],
              );
              expect(r.ok ? r.rows : []).toEqual([]);
            });
          });
        }
        for (const [what, query] of Object.entries(B_WRITES)) {
          it(`cannot ${what}`, async () => {
            await scenario(async (s) => {
              const bId = await s.orgId(B);
              const org = context === "own org in context" ? { org: A } : { orgId: bId };
              const r = await s.as({ user: email, ...org }, query, [bId]);
              expect(denied(r)).toBe(true);
              const after = await s.admin("SELECT name FROM organizations WHERE id = $1", [bId]);
              expect(after[0]?.name).toBe("Crumb & Copper Bakery");
            });
          });
        }
      });
    }
  }
});

describe("no identity or no organization means no rows", () => {
  const ALL = [
    "plans",
    "organizations",
    "users",
    "memberships",
    "support_sessions",
    "audit_log",
    "test_client_records",
  ];
  for (const table of ALL) {
    it(`anonymous sees nothing in ${table}`, async () => {
      await scenario(async (s) => {
        const r = await s.as({ user: null, org: A }, `SELECT * FROM ${table}`);
        expect(r.ok ? r.rows : []).toEqual([]);
      });
    });
  }
  it("a workspace user with no org in context sees no client records", async () => {
    await scenario(async (s) => {
      const r = await s.as({ user: P.owner, org: null }, "SELECT * FROM test_client_records");
      expect(r.ok && r.rows).toEqual([]);
    });
  });
  it("a user in no organization sees only themselves", async () => {
    await scenario(async (s) => {
      const users = await s.as<{ email: string }>(
        { user: P.outsider, org: A },
        "SELECT email FROM users",
      );
      expect(users.ok && users.rows.map((u) => u.email)).toEqual([P.outsider]);
      for (const t of ["organizations", "memberships", "test_client_records", "audit_log"]) {
        const r = await s.as({ user: P.outsider, org: A }, `SELECT * FROM ${t}`);
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });
});

describe("same-organization access follows the permission table", () => {
  it("workspace roles read and write their own org's client records", async () => {
    for (const email of [P.owner, P.manager, P.staff, P.volunteer]) {
      await scenario(async (s) => {
        const aId = await s.orgId(A);
        const read = await s.as({ user: email, org: A }, "SELECT * FROM test_client_records");
        expect(read.ok && read.rows.length).toBe(1);
        const write = await s.as(
          { user: email, org: A },
          "INSERT INTO test_client_records (org_id, note) VALUES ($1, 'mine') RETURNING id",
          [aId],
        );
        expect(write.ok).toBe(true);
      });
    }
  });

  it("portal members do not see workspace client records", async () => {
    await scenario(async (s) => {
      const r = await s.as({ user: P.member, org: A }, "SELECT * FROM test_client_records");
      expect(r.ok && r.rows).toEqual([]);
    });
  });

  it("owners and managers see every membership; others see only their own", async () => {
    await scenario(async (s) => {
      for (const email of [P.owner, P.manager]) {
        const r = await s.as({ user: email, org: A }, "SELECT * FROM memberships");
        expect(r.ok && r.rows.length).toBe(5);
      }
      for (const email of [P.staff, P.volunteer, P.member]) {
        const r = await s.as<{ user_id: string }>(
          { user: email, org: A },
          "SELECT * FROM memberships",
        );
        expect(r.ok && r.rows.length).toBe(1);
        expect(r.ok && r.rows[0]?.user_id).toBe(await s.userId(email));
      }
    });
  });

  it("only owners read their org's audit log", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      await s.as(
        { user: P.owner, org: A },
        "SELECT app.write_audit($1, 'test.event', NULL, NULL, NULL, '{}')",
        [aId],
      );
      const owner = await s.as(
        { user: P.owner, org: A },
        "SELECT * FROM audit_log WHERE org_id = $1",
        [aId],
      );
      expect(owner.ok && owner.rows.length).toBe(1);
      for (const email of [P.manager, P.staff, P.volunteer, P.member]) {
        const r = await s.as({ user: email, org: A }, "SELECT * FROM audit_log");
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });

  it("an organization's owner cannot change its plan or modules", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r = await s.as(
        { user: P.owner, org: A },
        "UPDATE organizations SET plan_code = 'partner' WHERE id = $1 RETURNING id",
        [aId],
      );
      expect(denied(r)).toBe(true);
    });
  });
});

describe("studio admins", () => {
  it("see every organization and membership (platform administration)", async () => {
    await scenario(async (s) => {
      const orgs = await s.as({ user: P.studio, org: null }, "SELECT * FROM organizations");
      expect(orgs.ok && orgs.rows.length).toBe(5);
      const m = await s.as({ user: P.studio, org: null }, "SELECT * FROM memberships");
      expect(m.ok && m.rows.length).toBeGreaterThan(10);
    });
  });

  it("cannot open client records without a support session", async () => {
    await scenario(async (s) => {
      const r = await s.as({ user: P.studio, org: A }, "SELECT * FROM test_client_records");
      expect(r.ok && r.rows).toEqual([]);
    });
  });

  it("can open client records inside an active support session, for that org only", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const bId = await s.orgId(B);
      const start = await s.as(
        { user: P.studio, org: A },
        "SELECT app.start_support_session($1, 'Helping fix an import problem', 30)",
        [aId],
      );
      expect(start.ok).toBe(true);
      const inA = await s.as<{ org_id: string }>(
        { user: P.studio, org: A },
        "SELECT * FROM test_client_records",
      );
      expect(inA.ok && inA.rows.map((r) => r.org_id)).toEqual([aId]);
      const forged = await s.as(
        { user: P.studio, orgId: bId },
        "SELECT * FROM test_client_records",
      );
      expect(forged.ok && forged.rows).toEqual([]);
      const otherAdmin = await s.as(
        { user: P.studio2, org: A },
        "SELECT * FROM test_client_records",
      );
      expect(otherAdmin.ok && otherAdmin.rows).toEqual([]);
    });
  });

  it("lose access when the session expires or ends", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const start = await s.as<{ id: string }>(
        { user: P.studio, org: A },
        "SELECT app.start_support_session($1, 'Helping fix an import problem', 30) AS id",
        [aId],
      );
      const id = start.ok ? start.rows[0]!.id : "";
      await s.admin(
        "UPDATE support_sessions SET started_at = now() - interval '2 hours', expires_at = now() - interval '1 minute' WHERE id = $1",
        [id],
      );
      const expired = await s.as({ user: P.studio, org: A }, "SELECT * FROM test_client_records");
      expect(expired.ok && expired.rows).toEqual([]);

      const again = await s.as<{ id: string }>(
        { user: P.studio, org: A },
        "SELECT app.start_support_session($1, 'Second look at the import', 30) AS id",
        [aId],
      );
      const id2 = again.ok ? again.rows[0]!.id : "";
      await s.as({ user: P.studio, org: A }, "SELECT app.end_support_session($1)", [id2]);
      const ended = await s.as({ user: P.studio, org: A }, "SELECT * FROM test_client_records");
      expect(ended.ok && ended.rows).toEqual([]);
    });
  });

  it("a disabled studio admin loses everything", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE users SET disabled_at = now() WHERE email = $1", [P.studio2]);
      const r = await s.as({ user: P.studio2, org: null }, "SELECT * FROM organizations");
      expect(r.ok && r.rows).toEqual([]);
    });
  });
});

describe("losing a membership or an account closes the wall", () => {
  it("a removed member sees nothing of the org", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE memberships SET status = 'removed' WHERE user_id = $1", [
        await s.userId(P.staff),
      ]);
      for (const t of ["organizations", "test_client_records"]) {
        const r = await s.as({ user: P.staff, org: A }, `SELECT * FROM ${t}`);
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });

  it("a disabled user sees nothing of the org", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE users SET disabled_at = now() WHERE email = $1", [P.manager]);
      for (const t of ["organizations", "test_client_records", "memberships"]) {
        const r = await s.as({ user: P.manager, org: A }, `SELECT * FROM ${t}`);
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });
});

describe("a disabled user's own rows", () => {
  it("are hidden too", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE users SET disabled_at = now() WHERE email = $1", [P.staff]);
      for (const t of ["users", "memberships", "support_sessions"]) {
        const r = await s.as({ user: P.staff, org: A }, `SELECT * FROM ${t}`);
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });
});
