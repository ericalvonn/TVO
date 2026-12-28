/**
 * Phase 1 permission rules within an organization: who sees and changes which
 * contacts, items, notes, files, forms, submissions and studio work.
 * Seed: northside-neighbors (A). Sam (staff) is assigned James's contact and
 * items R-1 (Maria) and R-2 (James); Val (volunteer) has R-4 (Dev); Maria is a
 * portal member with R-1 and R-5.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

const BAYOU = "bayou-youth";
const PAT = "pat.parent@bayouyouth.example.org";
const BAYOU_OWNER = "olu.owner@bayouyouth.example.org";

type Row = Record<string, unknown>;
const rows = <T = Row>(o: Awaited<ReturnType<Scenario["as"]>>) => (o.ok ? (o.rows as T[]) : []);
const denied = (o: Awaited<ReturnType<Scenario["as"]>>) => !o.ok || o.rows.length === 0;

async function itemId(s: Scenario, org: string, number: number) {
  const r = await s.admin<{ id: string }>(
    "SELECT i.id FROM items i JOIN organizations o ON o.id = i.org_id WHERE o.slug = $1 AND i.number = $2",
    [org, number],
  );
  return r[0]!.id;
}
async function contactId(s: Scenario, org: string, first: string, last: string, extra = "") {
  const r = await s.admin<{ id: string }>(
    `SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id
     WHERE o.slug = $1 AND c.first_name = $2 AND c.last_name = $3 ${extra} ORDER BY c.created_at`,
    [org, first, last],
  );
  return r[0]!.id;
}
async function openSupport(s: Scenario, org: string) {
  const id = await s.orgId(org);
  const r = await s.as(
    { user: P.studio, org },
    "SELECT app.start_support_session($1, 'Phase 1 support test', 30)",
    [id],
  );
  expect(r.ok).toBe(true);
}

describe("contacts and items: who sees what", () => {
  it("owners and managers see every contact, item and note, sensitive ones included", async () => {
    await scenario(async (s) => {
      for (const user of [P.owner, P.manager]) {
        // Phase 1's seeded contacts; the Phase 6 seed adds donors.
        expect(
          rows(await s.as({ user, org: A }, "SELECT id FROM contacts WHERE source <> 'donation'"))
            .length,
        ).toBe(7);
        expect(rows(await s.as({ user, org: A }, "SELECT id FROM items")).length).toBe(6);
        const sensitive = await s.as({ user, org: A }, "SELECT id FROM activities WHERE sensitive");
        expect(rows(sensitive).length).toBe(1);
        expect(rows(await s.as({ user, org: A }, "SELECT id FROM submissions")).length).toBe(1);
      }
    });
  });

  it("staff see only what is assigned to them", async () => {
    await scenario(async (s) => {
      const items = rows<{ number: number }>(
        await s.as({ user: P.staff, org: A }, "SELECT number FROM items ORDER BY number"),
      );
      expect(items.map((i) => i.number)).toEqual([1, 2]);
      const contacts = rows<{ first_name: string }>(
        await s.as(
          { user: P.staff, org: A },
          "SELECT first_name FROM contacts ORDER BY first_name",
        ),
      );
      expect(contacts.map((c) => c.first_name)).toEqual(["James", "Maria"]);
      const acts = rows<{ item_id: string | null }>(
        await s.as({ user: P.staff, org: A }, "SELECT item_id FROM activities"),
      );
      const mine = [await itemId(s, A, 1), await itemId(s, A, 2)];
      expect(acts.length).toBeGreaterThan(0);
      for (const a of acts) expect(mine).toContain(a.item_id);
      // R-1's submission is visible to the assignee; nothing else.
      expect(rows(await s.as({ user: P.staff, org: A }, "SELECT id FROM submissions")).length).toBe(
        1,
      );
    });
  });

  it("volunteers see only their assigned item and its contact", async () => {
    await scenario(async (s) => {
      const items = rows<{ number: number }>(
        await s.as({ user: P.volunteer, org: A }, "SELECT number FROM items"),
      );
      expect(items.map((i) => i.number)).toEqual([4]);
      const contacts = rows<{ first_name: string }>(
        await s.as({ user: P.volunteer, org: A }, "SELECT first_name FROM contacts"),
      );
      expect(contacts.map((c) => c.first_name)).toEqual(["Dev"]);
      expect(rows(await s.as({ user: P.volunteer, org: A }, "SELECT id FROM submissions"))).toEqual(
        [],
      );
    });
  });

  it("portal members see their own records and only what was shared with them", async () => {
    await scenario(async (s) => {
      const contacts = rows<{ first_name: string }>(
        await s.as({ user: P.member, org: A }, "SELECT first_name FROM contacts"),
      );
      expect(contacts.map((c) => c.first_name)).toEqual(["Maria"]);
      const items = rows<{ number: number }>(
        await s.as({ user: P.member, org: A }, "SELECT number FROM items ORDER BY number"),
      );
      expect(items.map((i) => i.number)).toEqual([1, 5]);
      const acts = rows<{ visibility: string; sensitive: boolean; kind: string }>(
        await s.as(
          { user: P.member, org: A },
          "SELECT visibility, sensitive, kind FROM activities",
        ),
      );
      expect(acts.length).toBeGreaterThan(0);
      for (const a of acts) {
        expect(a.visibility).toBe("shared");
        expect(a.sensitive).toBe(false);
      }
      for (const t of [
        "submissions",
        "tags",
        "custom_fields",
        "forms",
        "saved_segments",
        "service_requests",
        "studio_time_entries",
        "operating_profiles",
        "contact_tags",
      ]) {
        expect(rows(await s.as({ user: P.member, org: A }, `SELECT * FROM ${t}`))).toEqual([]);
      }
      // Stage labels are readable so the portal can show status.
      expect(
        rows(await s.as({ user: P.member, org: A }, "SELECT portal_label FROM stages")).length,
      ).toBe(4);
    });
  });

  it("a guardian sees the minors they are guardian of, and no other children", async () => {
    await scenario(async (s) => {
      const contacts = rows<{ first_name: string; last_name: string }>(
        await s.as(
          { user: PAT, org: BAYOU },
          "SELECT first_name, last_name FROM contacts ORDER BY first_name",
        ),
      );
      expect(contacts.map((c) => `${c.first_name} ${c.last_name}`)).toEqual([
        "Jamie Parent",
        "Pat Parent",
      ]);
      const items = rows<{ title: string }>(
        await s.as({ user: PAT, org: BAYOU }, "SELECT title FROM items"),
      );
      expect(items.map((i) => i.title)).toEqual(["Summer camp registration"]);
    });
  });

  it("a studio admin sees no client records without support access, and all of them with it", async () => {
    await scenario(async (s) => {
      for (const t of ["contacts", "items", "activities", "submissions", "files", "tags"]) {
        expect(rows(await s.as({ user: P.studio, org: A }, `SELECT * FROM ${t}`))).toEqual([]);
      }
      await openSupport(s, A);
      expect(
        rows(
          await s.as(
            { user: P.studio, org: A },
            "SELECT id FROM contacts WHERE source <> 'donation'",
          ),
        ).length,
      ).toBe(7);
      expect(rows(await s.as({ user: P.studio, org: A }, "SELECT id FROM items")).length).toBe(6);
    });
  });
});

describe("contacts and items: who changes what", () => {
  it("staff update their assigned items but not others, and cannot hand them to someone else", async () => {
    await scenario(async (s) => {
      const r2 = await itemId(s, A, 2);
      const r3 = await itemId(s, A, 3);
      expect(
        rows(
          await s.as(
            { user: P.staff, org: A },
            "UPDATE items SET priority = 'urgent' WHERE id = $1 RETURNING id",
            [r2],
          ),
        ).length,
      ).toBe(1);
      expect(
        denied(
          await s.as(
            { user: P.staff, org: A },
            "UPDATE items SET priority = 'urgent' WHERE id = $1 RETURNING id",
            [r3],
          ),
        ),
      ).toBe(true);
      const marcus = await s.userId(P.manager);
      expect(
        denied(
          await s.as(
            { user: P.staff, org: A },
            "UPDATE items SET assigned_to = $2 WHERE id = $1 RETURNING id",
            [r2, marcus],
          ),
        ),
      ).toBe(true);
      expect(
        denied(
          await s.as({ user: P.staff, org: A }, "DELETE FROM items WHERE id = $1 RETURNING id", [
            r2,
          ]),
        ),
      ).toBe(true);
    });
  });

  it("staff create contacts and items only for themselves", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const sam = await s.userId(P.staff);
      const marcus = await s.userId(P.manager);
      const ok = await s.as(
        { user: P.staff, org: A },
        "INSERT INTO contacts (org_id, first_name, assigned_to) VALUES ($1, 'New', $2) RETURNING id",
        [aId, sam],
      );
      expect(rows(ok).length).toBe(1);
      expect(
        denied(
          await s.as(
            { user: P.staff, org: A },
            "INSERT INTO contacts (org_id, first_name, assigned_to) VALUES ($1, 'New', $2) RETURNING id",
            [aId, marcus],
          ),
        ),
      ).toBe(true);
      expect(
        denied(
          await s.as(
            { user: P.staff, org: A },
            "INSERT INTO contacts (org_id, first_name) VALUES ($1, 'Unassigned') RETURNING id",
            [aId],
          ),
        ),
      ).toBe(true);
      const james = await contactId(s, A, "James", "Carter");
      const linh = await contactId(s, A, "Linh", "Nguyen");
      const insertItem = (contact: string, assignee: string) =>
        s.as(
          { user: P.staff, org: A },
          `INSERT INTO items (org_id, pipeline_id, stage_id, title, contact_id, assigned_to)
           SELECT $1, pipeline_id, id, 'Follow up', $2, $3 FROM stages WHERE org_id = $1 AND key = 'submitted' RETURNING number`,
          [aId, contact, assignee],
        );
      expect(rows(await insertItem(james, sam)).length).toBe(1);
      expect(denied(await insertItem(linh, sam))).toBe(true); // a contact they can't see
      expect(denied(await insertItem(james, marcus))).toBe(true);
    });
  });

  it("staff cannot reassign a contact; owners can, but only to people who work there", async () => {
    await scenario(async (s) => {
      const james = await contactId(s, A, "James", "Carter");
      const marcus = await s.userId(P.manager);
      const maria = await s.userId(P.member);
      expect(
        await s.as(
          { user: P.staff, org: A },
          "UPDATE contacts SET assigned_to = $2 WHERE id = $1 RETURNING id",
          [james, marcus],
        ),
      ).toMatchObject({ ok: false });
      expect(
        rows(
          await s.as(
            { user: P.owner, org: A },
            "UPDATE contacts SET assigned_to = $2 WHERE id = $1 RETURNING id",
            [james, marcus],
          ),
        ).length,
      ).toBe(1);
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE contacts SET assigned_to = $2 WHERE id = $1",
          [james, maria],
        ),
      ).toMatchObject({ ok: false, code: "PB422" });
      const bea = await s.userId(P.otherOwner);
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE contacts SET assigned_to = $2 WHERE id = $1",
          [james, bea],
        ),
      ).toMatchObject({ ok: false, code: "PB422" });
    });
  });

  it("volunteers cannot create or change contacts or items", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r4 = await itemId(s, A, 4);
      const val = await s.userId(P.volunteer);
      expect(
        denied(
          await s.as(
            { user: P.volunteer, org: A },
            "UPDATE items SET title = 'x' WHERE id = $1 RETURNING id",
            [r4],
          ),
        ),
      ).toBe(true);
      expect(
        denied(
          await s.as(
            { user: P.volunteer, org: A },
            "INSERT INTO contacts (org_id, first_name, assigned_to) VALUES ($1, 'x', $2) RETURNING id",
            [aId, val],
          ),
        ),
      ).toBe(true);
      const dev = await contactId(s, A, "Dev", "Patel");
      expect(
        denied(
          await s.as(
            { user: P.volunteer, org: A },
            "UPDATE contacts SET first_name = 'x' WHERE id = $1 RETURNING id",
            [dev],
          ),
        ),
      ).toBe(true);
    });
  });

  it("members change nothing directly", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r1 = await itemId(s, A, 1);
      const maria = await contactId(s, A, "Maria", "Member");
      expect(
        denied(
          await s.as(
            { user: P.member, org: A },
            "UPDATE contacts SET first_name = 'x' WHERE id = $1 RETURNING id",
            [maria],
          ),
        ),
      ).toBe(true);
      expect(
        denied(
          await s.as(
            { user: P.member, org: A },
            "UPDATE items SET title = 'x' WHERE id = $1 RETURNING id",
            [r1],
          ),
        ),
      ).toBe(true);
      expect(
        denied(
          await s.as(
            { user: P.member, org: A },
            "INSERT INTO activities (org_id, item_id, kind, visibility, body, created_by) VALUES ($1, $2, 'note', 'shared', 'hi', app.me()) RETURNING id",
            [aId, r1],
          ),
        ),
      ).toBe(true);
    });
  });

  it("item numbers are assigned per organization and cannot be chosen or changed", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r = await s.as<{ number: number }>(
        { user: P.owner, org: A },
        `INSERT INTO items (org_id, pipeline_id, stage_id, title) SELECT $1, pipeline_id, id, 'Next' FROM stages
         WHERE org_id = $1 AND key = 'submitted' RETURNING number`,
        [aId],
      );
      expect(rows<{ number: number }>(r)[0]?.number).toBe(7);
      expect(
        await s.as({ user: P.owner, org: A }, "UPDATE items SET number = 99 WHERE org_id = $1", [
          aId,
        ]),
      ).toMatchObject({ ok: false, code: "42501" });
    });
  });

  it("a stage change goes on the timeline, shared with the member", async () => {
    await scenario(async (s) => {
      const r1 = await itemId(s, A, 1);
      const aId = await s.orgId(A);
      const done = await s.admin<{ id: string }>(
        "SELECT s.id FROM stages s WHERE s.org_id = $1 AND s.key = 'resolved'",
        [aId],
      );
      expect(
        rows(
          await s.as(
            { user: P.staff, org: A },
            "UPDATE items SET stage_id = $2 WHERE id = $1 RETURNING closed_at",
            [r1, done[0]!.id],
          ),
        ).length,
      ).toBe(1);
      const seen = rows<{ body: string }>(
        await s.as(
          { user: P.member, org: A },
          "SELECT body FROM activities WHERE item_id = $1 AND kind = 'status_change' ORDER BY created_at DESC LIMIT 1",
          [r1],
        ),
      );
      expect(seen[0]?.body).toBe("Resolved");
      const closed = await s.admin<{ closed_at: Date | null }>(
        "SELECT closed_at FROM items WHERE id = $1",
        [r1],
      );
      expect(closed[0]?.closed_at).not.toBeNull();
    });
  });
});

describe("notes", () => {
  it("staff add internal or shared notes on their items; volunteers only internal ones", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r1 = await itemId(s, A, 1);
      const r3 = await itemId(s, A, 3);
      const r4 = await itemId(s, A, 4);
      const add = (user: string, item: string, visibility: string) =>
        s.as(
          { user, org: A },
          "INSERT INTO activities (org_id, item_id, kind, visibility, body, created_by) VALUES ($1, $2, 'note', $3, 'hi', app.me()) RETURNING id",
          [aId, item, visibility],
        );
      expect((await add(P.staff, r1, "shared")).ok).toBe(true);
      expect(denied(await add(P.staff, r3, "internal"))).toBe(true);
      expect((await add(P.volunteer, r4, "internal")).ok).toBe(true);
      expect(denied(await add(P.volunteer, r4, "shared"))).toBe(true);
      expect(denied(await add(P.volunteer, r1, "internal"))).toBe(true);
    });
  });

  it("nobody writes timeline entries other than notes, or notes in someone else's name", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r1 = await itemId(s, A, 1);
      const sam = await s.userId(P.staff);
      expect(
        denied(
          await s.as(
            { user: P.owner, org: A },
            "INSERT INTO activities (org_id, item_id, kind, visibility, body, created_by) VALUES ($1, $2, 'status_change', 'shared', 'Resolved', app.me()) RETURNING id",
            [aId, r1],
          ),
        ),
      ).toBe(true);
      expect(
        denied(
          await s.as(
            { user: P.owner, org: A },
            "INSERT INTO activities (org_id, item_id, kind, body, created_by) VALUES ($1, $2, 'note', 'hi', $3) RETURNING id",
            [aId, r1, sam],
          ),
        ),
      ).toBe(true);
    });
  });

  it("sensitive notes default to internal and can never be shared", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r1 = await itemId(s, A, 1);
      const created = await s.as<{ visibility: string }>(
        { user: P.owner, org: A },
        "INSERT INTO activities (org_id, item_id, kind, sensitive, body, created_by) VALUES ($1, $2, 'note', true, 'Income details', app.me()) RETURNING visibility",
        [aId, r1],
      );
      expect(rows<{ visibility: string }>(created)[0]?.visibility).toBe("internal");
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE activities SET visibility = 'shared' WHERE sensitive",
        ),
      ).toMatchObject({ ok: false, code: "23514" });
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE activities SET body = 'rewritten' WHERE org_id = $1",
          [aId],
        ),
      ).toMatchObject({ ok: false, code: "42501" });
    });
  });
});

describe("youth data", () => {
  it("minors hold minimum fields only and never get accounts", async () => {
    await scenario(async (s) => {
      const jamie = await contactId(s, BAYOU, "Jamie", "Parent");
      expect(
        await s.as(
          { user: BAYOU_OWNER, org: BAYOU },
          "UPDATE contacts SET email = 'kid@example.com' WHERE id = $1",
          [jamie],
        ),
      ).toMatchObject({ ok: false, code: "23514" });
      expect(
        await s.as({ user: BAYOU_OWNER, org: BAYOU }, "SELECT app.invite_contact_to_portal($1)", [
          jamie,
        ]),
      ).toMatchObject({ ok: false, code: "PB422" });
    });
  });

  it("a minor cannot be recorded as someone's guardian", async () => {
    await scenario(async (s) => {
      const bId = await s.orgId(BAYOU);
      const jamie = await contactId(s, BAYOU, "Jamie", "Parent");
      const avery = await contactId(s, BAYOU, "Avery", "Lopez");
      expect(
        await s.as(
          { user: BAYOU_OWNER, org: BAYOU },
          "INSERT INTO contact_relationships (org_id, contact_id, related_contact_id, kind) VALUES ($1, $2, $3, 'guardian')",
          [bId, jamie, avery],
        ),
      ).toMatchObject({ ok: false, code: "PB422" });
    });
  });
});

describe("portal invitations are staff-initiated", () => {
  it("owners invite a contact; the member then sees their own records", async () => {
    await scenario(async (s) => {
      const james = await contactId(s, A, "James", "Carter");
      const r = await s.as(
        { user: P.owner, org: A },
        "SELECT app.invite_contact_to_portal($1) AS r",
        [james],
      );
      expect(r.ok).toBe(true);
      const items = rows<{ number: number }>(
        await s.as({ user: "james.carter@example.net", org: A }, "SELECT number FROM items"),
      );
      expect(items.map((i) => i.number)).toEqual([2]);
      const audit = await s.admin(
        "SELECT 1 FROM audit_log WHERE action = 'contact.portal_invited' AND target_id = $1",
        [james],
      );
      expect(audit.length).toBe(1);
      expect(
        await s.as({ user: P.owner, org: A }, "SELECT app.invite_contact_to_portal($1)", [james]),
      ).toMatchObject({ ok: false, code: "PB409" });
    });
  });

  it("staff, volunteers and members cannot invite; contacts without email cannot be invited", async () => {
    await scenario(async (s) => {
      const james = await contactId(s, A, "James", "Carter");
      for (const user of [P.staff, P.volunteer, P.member]) {
        expect(
          (await s.as({ user, org: A }, "SELECT app.invite_contact_to_portal($1)", [james])).ok,
        ).toBe(false);
      }
      const ruth = await contactId(s, A, "Ruth", "Okafor");
      expect(
        await s.as({ user: P.owner, org: A }, "SELECT app.invite_contact_to_portal($1)", [ruth]),
      ).toMatchObject({ ok: false, code: "PB422" });
    });
  });

  it("nobody links a portal account to a contact directly", async () => {
    await scenario(async (s) => {
      const james = await contactId(s, A, "James", "Carter");
      const maria = await s.userId(P.member);
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE contacts SET portal_user_id = $2 WHERE id = $1",
          [james, maria],
        ),
      ).toMatchObject({ ok: false, code: "42501" });
    });
  });
});

describe("merging duplicates", () => {
  it("owners merge; everything moves to the kept record", async () => {
    await scenario(async (s) => {
      const keep = await contactId(s, A, "Rosa", "Delgado", "AND c.email IS NOT NULL");
      const dupe = await contactId(s, A, "Rosa", "Delgado", "AND c.email IS NULL");
      const aId = await s.orgId(A);
      await s.admin(
        `INSERT INTO items (org_id, pipeline_id, stage_id, title, contact_id)
         SELECT $1, pipeline_id, id, 'Phone request', $2 FROM stages WHERE org_id = $1 AND key = 'submitted'`,
        [aId, dupe],
      );
      for (const user of [P.staff, P.volunteer, P.member]) {
        expect(
          (await s.as({ user, org: A }, "SELECT app.merge_contacts($1, $2)", [keep, dupe])).ok,
        ).toBe(false);
      }
      expect(
        (await s.as({ user: P.owner, org: A }, "SELECT app.merge_contacts($1, $2)", [keep, dupe]))
          .ok,
      ).toBe(true);
      const after = await s.admin<{ merged_into: string | null }>(
        "SELECT merged_into FROM contacts WHERE id = $1",
        [dupe],
      );
      expect(after[0]?.merged_into).toBe(keep);
      expect((await s.admin("SELECT 1 FROM items WHERE contact_id = $1", [keep])).length).toBe(2);
      expect(
        (await s.admin("SELECT 1 FROM contact_tags WHERE contact_id = $1", [keep])).length,
      ).toBe(2);
      expect(
        (await s.admin("SELECT 1 FROM contact_tags WHERE contact_id = $1", [dupe])).length,
      ).toBe(0);
      expect(
        (await s.admin("SELECT 1 FROM audit_log WHERE action = 'contact.merged'")).length,
      ).toBe(1);
      expect(
        await s.as({ user: P.owner, org: A }, "SELECT app.merge_contacts($1, $2)", [keep, dupe]),
      ).toMatchObject({ ok: false, code: "PB409" });
    });
  });
});

describe("forms and submissions", () => {
  it("only the studio, under support access, builds forms", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const insert = (user: string) =>
        s.as(
          { user, org: A },
          "INSERT INTO forms (org_id, slug, title) VALUES ($1, 'new-form', 'New') RETURNING id",
          [aId],
        );
      for (const user of [P.owner, P.manager, P.staff, P.studio])
        expect(denied(await insert(user))).toBe(true);
      expect(
        denied(await s.as({ user: P.owner, org: A }, "UPDATE forms SET title = 'x' RETURNING id")),
      ).toBe(true);
      await openSupport(s, A);
      expect(rows(await insert(P.studio)).length).toBe(1);
    });
  });

  it("fields that would collect SSNs, bank or card numbers are refused", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const form = await s.admin<{ id: string }>("SELECT id FROM forms WHERE org_id = $1", [aId]);
      for (const [key, label] of [
        ["ssn", "SSN"],
        ["ss", "Social Security number"],
        ["bank", "Bank account"],
        ["routing", "Routing number"],
        ["card", "Credit card number"],
        ["cvv_code", "CVV"],
      ]) {
        await s.admin("SAVEPOINT field_check");
        const code = await s
          .admin(
            "INSERT INTO form_fields (org_id, form_id, key, label, field_type) VALUES ($1, $2, $3, $4, 'text')",
            [aId, form[0]!.id, key, label],
          )
          .then(
            () => "inserted",
            (e: { code: string }) => e.code,
          );
        await s.admin("ROLLBACK TO SAVEPOINT field_check");
        expect(code, label).toBe("23514");
      }
    });
  });

  it("submissions arrive only through the form function", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      for (const user of [P.owner, P.staff, P.member, null]) {
        expect(
          denied(
            await s.as(
              { user, org: A },
              "INSERT INTO submissions (org_id, form_id, answers) SELECT $1, id, '{}' FROM forms WHERE org_id = $1 RETURNING id",
              [aId],
            ),
          ),
        ).toBe(true);
      }
    });
  });

  const answers = {
    first_name: "Tess",
    last_name: "Tester",
    email: "tess@example.net",
    need: "Food",
    details: "Need a pantry box.",
    email_ok: true,
  };

  it("an anonymous visitor submits; a contact, item, timeline and consent record are made", async () => {
    await scenario(async (s) => {
      const r = await s.as<{ r: { itemNumber: number; email: string } }>(
        { user: null, org: null },
        "SELECT app.submit_form('northside-neighbors', 'request-help', $1) AS r",
        [JSON.stringify(answers)],
      );
      expect(r.ok).toBe(true);
      const out = rows<{ r: { itemNumber: number; email: string } }>(r)[0]!.r;
      expect(out.itemNumber).toBe(7);
      expect(out.email).toBe("tess@example.net");
      const sub = await s.admin<{
        consents: { channel: string; granted: boolean; wording: string }[];
      }>("SELECT consents FROM submissions ORDER BY created_at DESC LIMIT 1");
      expect(sub[0]!.consents).toEqual([
        expect.objectContaining({
          channel: "email",
          granted: true,
          wording: expect.stringContaining("may email me"),
        }),
        expect.objectContaining({ channel: "sms", granted: false }),
      ]);
      const c = await s.admin(
        "SELECT source, portal_user_id FROM contacts WHERE email = 'tess@example.net'",
      );
      expect(c).toEqual([{ source: "form", portal_user_id: null }]);
      // No automatic portal access.
      expect(await s.admin("SELECT 1 FROM users WHERE email = 'tess@example.net'")).toEqual([]);
    });
  });

  it("an existing contact is linked by email, never overwritten", async () => {
    await scenario(async (s) => {
      await s.as(
        { user: null, org: null },
        "SELECT app.submit_form('northside-neighbors', 'request-help', $1)",
        [
          JSON.stringify({
            ...answers,
            first_name: "Someone",
            last_name: "Else",
            email: "james.carter@example.net",
          }),
        ],
      );
      const c = await s.admin(
        "SELECT first_name FROM contacts WHERE email = 'james.carter@example.net'",
      );
      expect(c).toEqual([{ first_name: "James" }]);
    });
  });

  it("unknown or missing fields are refused; hidden conditional answers are dropped", async () => {
    await scenario(async (s) => {
      const submit = (a: object) =>
        s.as(
          { user: null, org: null },
          "SELECT app.submit_form('northside-neighbors', 'request-help', $1) AS r",
          [JSON.stringify(a)],
        );
      expect(await submit({ ...answers, extra: "x" })).toMatchObject({ ok: false, code: "PB422" });
      const missing: Record<string, unknown> = { ...answers };
      delete missing.details;
      expect(await submit(missing)).toMatchObject({ ok: false, code: "PB422" });
      expect((await submit({ ...answers, utility_company: "CenterPoint" })).ok).toBe(true);
      const sub = await s.admin<{ answers: Row }>(
        "SELECT answers FROM submissions ORDER BY created_at DESC LIMIT 1",
      );
      expect(sub[0]!.answers).not.toHaveProperty("utility_company");
      expect(
        await s.as(
          { user: null, org: null },
          "SELECT app.submit_form('crumb-and-copper', 'request-help', '{}')",
        ),
      ).toMatchObject({ ok: false, code: "PB404" });
    });
  });

  it("draft forms cannot be submitted or read publicly", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE forms SET status = 'draft' WHERE slug = 'request-help'");
      expect(
        await s.as(
          { user: null, org: null },
          "SELECT app.public_form('northside-neighbors', 'request-help') AS f",
        ),
      ).toMatchObject({ ok: true, rows: [{ f: null }] });
      expect(
        await s.as(
          { user: null, org: null },
          "SELECT app.submit_form('northside-neighbors', 'request-help', $1)",
          [JSON.stringify(answers)],
        ),
      ).toMatchObject({ ok: false, code: "PB404" });
    });
  });

  it("a signed-in member's submission goes on their own record", async () => {
    await scenario(async (s) => {
      const r = await s.as<{ r: { itemNumber: number } }>(
        { user: P.member, org: null },
        "SELECT app.submit_form('northside-neighbors', 'request-help', $1) AS r",
        [JSON.stringify({ ...answers, email: "someone.else@example.net" })],
      );
      const n = rows<{ r: { itemNumber: number } }>(r)[0]!.r.itemNumber;
      const mine = rows<{ number: number }>(
        await s.as({ user: P.member, org: A }, "SELECT number FROM items WHERE number = $1", [n]),
      );
      expect(mine.length).toBe(1);
    });
  });

  it("the throttle counts per key", async () => {
    await scenario(async (s) => {
      const hit = async () =>
        rows<{ ok: boolean }>(
          await s.as(
            { user: null, org: null },
            "SELECT app.hit_rate_limit('test-key', 2, 60) AS ok",
          ),
        )[0]!.ok;
      expect([await hit(), await hit(), await hit()]).toEqual([true, true, false]);
    });
  });
});

describe("files", () => {
  it("members see only files shared with them; staff only files on their items", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r1 = await itemId(s, A, 1);
      const r3 = await itemId(s, A, 3);
      const add = (item: string, visibility: string, name: string) =>
        s.as(
          { user: P.owner, org: A },
          `INSERT INTO files (org_id, storage_key, filename, content_type, size_bytes, item_id, visibility, uploaded_by)
           VALUES ($1::uuid, 'orgs/' || $1::uuid::text || '/' || gen_random_uuid(), $4, 'text/plain', 1, $2, $3, app.me()) RETURNING id`,
          [aId, item, visibility, name],
        );
      expect((await add(r1, "shared", "letter.pdf")).ok).toBe(true);
      expect((await add(r1, "internal", "notes.pdf")).ok).toBe(true);
      expect((await add(r3, "internal", "other.pdf")).ok).toBe(true);
      const member = rows<{ filename: string }>(
        await s.as({ user: P.member, org: A }, "SELECT filename FROM files"),
      );
      expect(member.map((f) => f.filename)).toEqual(["letter.pdf"]);
      const staff = rows<{ filename: string }>(
        await s.as({ user: P.staff, org: A }, "SELECT filename FROM files ORDER BY filename"),
      );
      expect(staff.map((f) => f.filename)).toEqual(["letter.pdf", "notes.pdf"]);
      // Keys must live under the organization's own prefix.
      expect(
        await s.as(
          { user: P.owner, org: A },
          "INSERT INTO files (org_id, storage_key, filename, content_type, size_bytes, uploaded_by) VALUES ($1, 'orgs/other/x', 'x', 'text/plain', 1, app.me())",
          [aId],
        ),
      ).toMatchObject({ ok: false, code: "23514" });
    });
  });
});

describe("saved segments", () => {
  it("shared segments are visible to the workspace; private ones only to their owner", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const sam = await s.userId(P.staff);
      expect(
        rows(await s.as({ user: P.staff, org: A }, "SELECT name FROM saved_segments")).length,
      ).toBe(1);
      expect(
        denied(
          await s.as(
            { user: P.staff, org: A },
            "INSERT INTO saved_segments (org_id, owner_user_id, name, shared) VALUES ($1, $2, 'Mine', true) RETURNING id",
            [aId, sam],
          ),
        ),
      ).toBe(true);
      expect(
        rows(
          await s.as(
            { user: P.staff, org: A },
            "INSERT INTO saved_segments (org_id, owner_user_id, name) VALUES ($1, $2, 'Mine') RETURNING id",
            [aId, sam],
          ),
        ).length,
      ).toBe(1);
      expect(
        rows(
          await s.as(
            { user: P.manager, org: A },
            "SELECT name FROM saved_segments WHERE name = 'Mine'",
          ),
        ),
      ).toEqual([]);
    });
  });
});

describe("operating profile", () => {
  it("everyone in the workspace reads it; owners and managers change and apply it", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      expect(
        rows(await s.as({ user: P.volunteer, org: A }, "SELECT org_id FROM operating_profiles"))
          .length,
      ).toBe(1);
      expect(
        denied(
          await s.as(
            { user: P.staff, org: A },
            "UPDATE operating_profiles SET current_step = 'x' RETURNING org_id",
          ),
        ),
      ).toBe(true);
      expect(
        rows(
          await s.as(
            { user: P.manager, org: A },
            "UPDATE operating_profiles SET current_step = 'x' RETURNING org_id",
          ),
        ).length,
      ).toBe(1);
      expect(
        (
          await s.as(
            { user: P.staff, org: A },
            "SELECT app.apply_operating_profile($1, '{}', '{}')",
            [aId],
          )
        ).ok,
      ).toBe(false);
      expect(
        (
          await s.as(
            { user: P.owner, org: A },
            `SELECT app.apply_operating_profile($1, '{"contact": "Neighbor", "contacts": "Neighbors"}', '{"serves_minors": false}')`,
            [aId],
          )
        ).ok,
      ).toBe(true);
      const org = await s.admin<{ labels: Row }>("SELECT labels FROM organizations WHERE id = $1", [
        aId,
      ]);
      expect(org[0]!.labels).toMatchObject({
        contact: "Neighbor",
        contacts: "Neighbors",
        item: "Case",
      });
      expect(
        await s.as(
          { user: P.owner, org: A },
          `SELECT app.apply_operating_profile($1, '{"plan_code": "partner"}', '{}')`,
          [aId],
        ),
      ).toMatchObject({ ok: false, code: "PB422" });
    });
  });
});

describe("studio work: requests, approvals and the time ledger", () => {
  async function requestId(s: Scenario, title: string) {
    return (
      await s.admin<{ id: string }>("SELECT id FROM service_requests WHERE title = $1", [title])
    )[0]!.id;
  }
  const SIGNUP = "Add a volunteer sign-up page";

  it("owners and managers request and see studio work; staff and others do not", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      for (const user of [P.owner, P.manager]) {
        expect(rows(await s.as({ user, org: A }, "SELECT id FROM service_requests")).length).toBe(
          2,
        );
        expect(
          rows(await s.as({ user, org: A }, "SELECT id FROM studio_time_entries")).length,
        ).toBe(1);
      }
      for (const user of [P.staff, P.volunteer, P.member]) {
        expect(rows(await s.as({ user, org: A }, "SELECT id FROM service_requests"))).toEqual([]);
        expect(
          denied(
            await s.as(
              { user, org: A },
              "INSERT INTO service_requests (org_id, title, requested_by) VALUES ($1, 'x', app.me()) RETURNING id",
              [aId],
            ),
          ),
        ).toBe(true);
      }
      expect(
        rows(
          await s.as(
            { user: P.owner, org: A },
            "INSERT INTO service_requests (org_id, title, requested_by) VALUES ($1, 'New page', app.me()) RETURNING id",
            [aId],
          ),
        ).length,
      ).toBe(1);
      expect(
        denied(
          await s.as(
            { user: P.owner, org: A },
            "INSERT INTO service_requests (org_id, title, requested_by, status) VALUES ($1, 'x', app.me(), 'approved') RETURNING id",
            [aId],
          ),
        ),
      ).toBe(true);
      // Studio admins see requests from every organization, without support access.
      expect(
        rows(await s.as({ user: P.studio, org: null }, "SELECT id FROM service_requests")).length,
      ).toBeGreaterThanOrEqual(2);
    });
  });

  it("clients cannot approve or scope their own work by editing the row", async () => {
    await scenario(async (s) => {
      const id = await requestId(s, SIGNUP);
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE service_requests SET status = 'approved' WHERE id = $1",
          [id],
        ),
      ).toMatchObject({ ok: false, code: "42501" });
      expect(
        await s.as(
          { user: P.owner, org: A },
          "UPDATE service_requests SET approved_overage_minutes = 999 WHERE id = $1",
          [id],
        ),
      ).toMatchObject({ ok: false, code: "42501" });
      expect(
        (
          await s.as({ user: P.owner, org: A }, "SELECT app.scope_service_request($1, 10, NULL)", [
            id,
          ])
        ).ok,
      ).toBe(false);
    });
  });

  it("overage time cannot be logged until the client approves it in writing", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const id = await requestId(s, SIGNUP);
      const log = (minutes: number) =>
        s.as(
          { user: P.studio, org: null },
          "SELECT app.log_studio_time($1, $2, $3, (now() AT TIME ZONE 'America/Chicago')::date, 'Building the page') AS r",
          [aId, id, minutes],
        );
      expect(await log(30)).toMatchObject({ ok: false, code: "PB409" }); // not approved yet
      expect(
        (
          await s.as(
            { user: P.staff, org: A },
            "SELECT app.approve_service_request($1, 'Sam Staff')",
            [id],
          )
        ).ok,
      ).toBe(false);
      expect(
        await s.as({ user: P.owner, org: A }, "SELECT app.approve_service_request($1, '')", [id]),
      ).toMatchObject({ ok: false, code: "PB422" });
      expect(
        (
          await s.as(
            { user: P.owner, org: A },
            "SELECT app.approve_service_request($1, 'Olivia Owner')",
            [id],
          )
        ).ok,
      ).toBe(true);
      const r = await s.admin<{ approval_text: string; approved_overage_minutes: number }>(
        "SELECT approval_text, approved_overage_minutes FROM service_requests WHERE id = $1",
        [id],
      );
      // Growth includes 240 minutes a month (180 before 2026-12-27); overage is $125 an hour (was $100).
      expect(r[0]!.approved_overage_minutes).toBe(45);
      expect(r[0]!.approval_text).toContain("I, Olivia Owner, approve up to 45 minutes");
      expect(r[0]!.approval_text).toContain("$125.00 per hour (up to $93.75)");
      // 195 minutes left in the allowance + 45 approved overage = 240.
      expect(rows<{ r: Row }>(await log(200))[0]!.r).toMatchObject({
        allowanceMinutes: 195,
        overageMinutes: 5,
      });
      expect(rows<{ r: Row }>(await log(40))[0]!.r).toMatchObject({
        allowanceMinutes: 0,
        overageMinutes: 40,
      });
      expect(await log(1)).toMatchObject({ ok: false, code: "PB409" });
      const summary = rows<{ r: Row }>(
        await s.as({ user: P.owner, org: A }, "SELECT app.studio_time_summary($1) AS r", [aId]),
      )[0]!.r;
      expect(summary).toMatchObject({
        allowanceMinutes: 240,
        usedMinutes: 240,
        remainingMinutes: 0,
        overageMinutes: 45,
      });
    });
  });

  it("only studio admins log or void time; studio time before launch is onboarding", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      expect(
        (
          await s.as(
            { user: P.owner, org: A },
            "SELECT app.log_studio_time($1, NULL, 10, current_date, 'x')",
            [aId],
          )
        ).ok,
      ).toBe(false);
      const mag = await s.orgId("magnolia-notary");
      const r = rows<{ r: Row }>(
        await s.as(
          { user: P.studio, org: null },
          "SELECT app.log_studio_time($1, NULL, 300, current_date, 'Initial setup') AS r",
          [mag],
        ),
      )[0]!.r;
      expect(r).toMatchObject({ category: "onboarding", overageMinutes: 0 });
      // Within the allowance with no request is fine; beyond it is not.
      expect(
        (
          await s.as(
            { user: P.studio, org: null },
            "SELECT app.log_studio_time($1, NULL, 30, (now() AT TIME ZONE 'America/Chicago')::date, 'Routine care')",
            [aId],
          )
        ).ok,
      ).toBe(true);
      expect(
        await s.as(
          { user: P.studio, org: null },
          "SELECT app.log_studio_time($1, NULL, 200, (now() AT TIME ZONE 'America/Chicago')::date, 'Too much')",
          [aId],
        ),
      ).toMatchObject({ ok: false, code: "PB409" });
      const entry = (
        await s.admin<{ id: string }>(
          "SELECT id FROM studio_time_entries WHERE org_id = $1 LIMIT 1",
          [aId],
        )
      )[0]!.id;
      expect(
        (
          await s.as({ user: P.owner, org: A }, "SELECT app.void_studio_time($1, 'Logged twice')", [
            entry,
          ])
        ).ok,
      ).toBe(false);
      expect(
        (
          await s.as(
            { user: P.studio, org: null },
            "SELECT app.void_studio_time($1, 'Logged twice')",
            [entry],
          )
        ).ok,
      ).toBe(true);
    });
  });

  it("requests move through the allowed transitions only", async () => {
    await scenario(async (s) => {
      const id = await requestId(s, SIGNUP);
      expect(
        await s.as(
          { user: P.studio, org: null },
          "SELECT app.set_service_request_status($1, 'in_progress', NULL)",
          [id],
        ),
      ).toMatchObject({ ok: false, code: "PB409" }); // still awaiting approval
      expect(
        (
          await s.as(
            { user: P.manager, org: A },
            "SELECT app.set_service_request_status($1, 'cancelled', 'Not this month')",
            [id],
          )
        ).ok,
      ).toBe(true);
      expect(
        await s.as(
          { user: P.owner, org: A },
          "SELECT app.approve_service_request($1, 'Olivia Owner')",
          [id],
        ),
      ).toMatchObject({ ok: false, code: "PB409" });
    });
  });
});

describe("cross-organization calls with B's real ids", () => {
  it("every Phase 1 function refuses B's records to A's people", async () => {
    await scenario(async (s) => {
      const bId = await s.orgId(B);
      const cam = await contactId(s, B, "Cam", "Customer");
      const priya = await contactId(s, B, "Priya", "Shah");
      for (const user of [P.owner, P.manager, P.staff, P.volunteer, P.member]) {
        for (const org of [{ org: A }, { orgId: bId }]) {
          const calls: [string, unknown[]][] = [
            ["SELECT app.invite_contact_to_portal($1)", [priya]],
            ["SELECT app.merge_contacts($1, $2)", [cam, priya]],
            ["SELECT app.apply_operating_profile($1, '{}', '{}')", [bId]],
            ["SELECT app.studio_time_summary($1)", [bId]],
          ];
          for (const [q, p] of calls) expect((await s.as({ user, ...org }, q, p)).ok).toBe(false);
        }
      }
      const after = await s.admin(
        "SELECT portal_user_id, merged_into FROM contacts WHERE id = $1",
        [priya],
      );
      expect(after).toEqual([{ portal_user_id: null, merged_into: null }]);
    });
  });
});
