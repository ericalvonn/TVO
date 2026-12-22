/**
 * Phase 3 permission and consent rules: the consent log, templates and
 * campaigns (owner approval, monthly limit, consent and suppression checks on
 * every send, unsubscribe), provider events, the newsletter's double opt-in,
 * and message threads.
 * Seed: crumb-and-copper (Growth plan; Bea owner, Milo manager, Sky staff, Cam
 * member). "Regulars" are Cam, Dana and Lee (marketing consent granted), Omar
 * (unsubscribed), Jo (bounced, suppressed) and Ren (never agreed). The draft
 * campaign "January specials" goes to Regulars.
 */
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { A, P, scenario, type Scenario } from "./scenario.js";

const CRUMB = "crumb-and-copper";
const MAG = "magnolia-notary";
const BEA = "bea.owner@crumbandcopper.example.com";
const MILO = "milo.manager@crumbandcopper.example.com";
const SKY = "sky.staff@crumbandcopper.example.com";
const CAM = "cam.customer@crumbandcopper.example.com";
const NIA = "nia.owner@magnolianotary.example.com";

type Row = Record<string, unknown>;
type Out = Awaited<ReturnType<Scenario["as"]>>;
const rows = <T = Row>(o: Out) => (o.ok ? (o.rows as T[]) : []);
const first = <T = Row>(o: Out): T => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows[0] as T;
};
const code = (o: Out) => (o.ok ? "ok" : o.code);
const token = () => {
  const t = randomBytes(24).toString("base64url");
  return { t, hash: createHash("sha256").update(t).digest("hex") };
};
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

const contactId = async (s: Scenario, email: string) =>
  (await s.admin<{ id: string }>("SELECT id FROM contacts WHERE email = $1", [email]))[0]!.id;
const status = async (s: Scenario, contact: string, purpose = "marketing") =>
  (
    await s.admin<{ s: string | null }>("SELECT app.consent_status($1, 'email', $2) AS s", [
      contact,
      purpose,
    ])
  )[0]!.s;
const january = async (s: Scenario) =>
  (await s.admin<{ id: string }>("SELECT id FROM campaigns WHERE name = 'January specials'"))[0]!
    .id;
const campaign = async (s: Scenario, id: string) =>
  (await s.admin<Row>("SELECT * FROM campaigns WHERE id = $1", [id]))[0]!;

async function submitAndApprove(s: Scenario, id: string) {
  expect(code(await s.as({ user: MILO, org: CRUMB }, "SELECT app.submit_campaign($1)", [id]))).toBe(
    "ok",
  );
  return s.as<{ r: Row }>({ user: BEA, org: CRUMB }, "SELECT app.approve_campaign($1) AS r", [id]);
}

/** Approves January specials and has the worker fix its audience. */
async function startJanuary(s: Scenario) {
  const id = await january(s);
  expect(code(await submitAndApprove(s, id))).toBe("ok");
  const r = first<{ r: Row }>(
    await s.as({ user: null, worker: true }, "SELECT app.start_campaign($1) AS r", [id]),
  ).r;
  expect(r).toMatchObject({ go: true, status: "sending" });
  return id;
}

const sends = async (s: Scenario, id: string) =>
  s.admin<{ email: string; status: string; skip_reason: string | null }>(
    `SELECT cs.email, cs.status, cs.skip_reason FROM campaign_sends cs
     JOIN contacts c ON c.id = cs.contact_id WHERE cs.campaign_id = $1 ORDER BY c.email`,
    [id],
  );

describe("consents: an append-only log", () => {
  it("seeded forms, bookings and registrations land in the log as service email", async () => {
    await scenario(async (s) => {
      const n = await s.admin<{ source: string; purpose: string }>(
        "SELECT DISTINCT source, purpose FROM consents WHERE source IN ('form', 'booking', 'event')",
      );
      expect(n.length).toBeGreaterThan(0);
      expect(n.every((r) => r.purpose === "service")).toBe(true);
    });
  });

  it("a form's marketing checkbox records marketing consent; booking records service consent", async () => {
    await scenario(async (s) => {
      const r = await s.as(
        { user: null },
        "SELECT app.submit_form($1, 'order-inquiry', $2::jsonb) AS r",
        [
          CRUMB,
          JSON.stringify({
            name: "Tess",
            email: "tess@example.com",
            event: "Birthday",
            email_ok: true,
          }),
        ],
      );
      expect(code(r)).toBe("ok");
      const tess = await contactId(s, "tess@example.com");
      expect(await status(s, tess)).toBe("granted");
      const row = await s.admin<Row>("SELECT * FROM consents WHERE contact_id = $1", [tess]);
      expect(row[0]).toMatchObject({
        source: "form",
        wording: "Send me Crumb & Copper news and offers by email.",
        address: "tess@example.com",
      });

      // Unticked: nothing recorded.
      await s.as({ user: null }, "SELECT app.submit_form($1, 'order-inquiry', $2::jsonb)", [
        CRUMB,
        JSON.stringify({ name: "Uma", email: "uma@example.com", event: "Office party" }),
      ]);
      expect(await status(s, await contactId(s, "uma@example.com"))).toBeNull();
    });
  });

  it("nobody edits or deletes the log, or writes it directly", async () => {
    await scenario(async (s) => {
      for (const user of [BEA, MILO, P.studio]) {
        expect(
          code(
            await s.as({ user, org: CRUMB }, "UPDATE consents SET status = 'granted' RETURNING id"),
          ),
        ).toBe("42501");
        expect(code(await s.as({ user, org: CRUMB }, "DELETE FROM consents RETURNING id"))).toBe(
          "42501",
        );
        expect(
          code(
            await s.as(
              { user, org: CRUMB },
              `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source)
               SELECT org_id, id, 'email', 'marketing', 'granted', 'x', 'manual' FROM contacts LIMIT 1`,
            ),
          ),
        ).toBe("42501");
      }
    });
  });

  it("owners and managers record consent, audited; staff cannot; members change only their own", async () => {
    await scenario(async (s) => {
      const ren = await contactId(s, "ren.ito@example.com");
      const cam = await contactId(s, CAM);
      const rec = (user: string, contact: string, st: string, words = "Said yes at the counter.") =>
        s.as({ user, org: CRUMB }, "SELECT app.record_consent($1, 'email', 'marketing', $2, $3)", [
          contact,
          st,
          words,
        ]);

      expect(code(await rec(SKY, ren, "granted"))).toBe("PB403");
      expect(code(await rec(CAM, ren, "granted"))).toBe("PB403");
      expect(code(await rec(MILO, ren, "granted", ""))).toBe("PB422");
      expect(code(await rec(MILO, ren, "granted"))).toBe("ok");
      expect(await status(s, ren)).toBe("granted");
      const audit = await s.admin("SELECT 1 FROM audit_log WHERE action = 'consent.recorded'");
      expect(audit.length).toBe(1);

      expect(code(await rec(CAM, cam, "revoked", ""))).toBe("ok");
      expect(await status(s, cam)).toBe("revoked");
      const last = await s.admin<Row>(
        "SELECT source, wording FROM consents WHERE contact_id = $1 ORDER BY created_at DESC LIMIT 1",
        [cam],
      );
      expect(last[0]).toMatchObject({ source: "portal", wording: "Asked us to stop." });
    });
  });

  it("minors are never given consent to be contacted", async () => {
    await scenario(async (s) => {
      const kid = (
        await s.admin<{ id: string }>(
          `SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id
           WHERE o.slug = 'bayou-youth' AND c.is_minor LIMIT 1`,
        )
      )[0]!.id;
      const r = await s.as(
        { user: "olu.owner@bayouyouth.example.org", org: "bayou-youth" },
        "SELECT app.record_consent($1, 'email', 'marketing', 'granted', 'A guardian said yes.')",
        [kid],
      );
      expect(code(r)).toBe("PB422");
    });
  });

  it("members see only their own consents; staff see those of contacts they can see", async () => {
    await scenario(async (s) => {
      const cam = await contactId(s, CAM);
      const mine = rows<{ contact_id: string }>(
        await s.as({ user: CAM, org: CRUMB }, "SELECT contact_id FROM consents"),
      );
      expect(mine.length).toBeGreaterThan(0);
      expect(new Set(mine.map((r) => r.contact_id))).toEqual(new Set([cam]));
      // Sky is assigned only Priya, who has given no consent.
      expect(rows(await s.as({ user: SKY, org: CRUMB }, "SELECT * FROM consents"))).toEqual([]);
      expect(
        rows(await s.as({ user: BEA, org: CRUMB }, "SELECT * FROM consents")).length,
      ).toBeGreaterThan(5);
    });
  });
});

describe("templates and campaigns: who drafts", () => {
  it("owners, managers and studio support work on campaigns; staff, volunteers and members do not", async () => {
    await scenario(async (s) => {
      for (const user of [BEA, MILO]) {
        expect(rows(await s.as({ user, org: CRUMB }, "SELECT * FROM campaigns")).length).toBe(1);
        expect(rows(await s.as({ user, org: CRUMB }, "SELECT * FROM templates")).length).toBe(1);
      }
      for (const user of [SKY, CAM]) {
        expect(rows(await s.as({ user, org: CRUMB }, "SELECT * FROM campaigns"))).toEqual([]);
        expect(rows(await s.as({ user, org: CRUMB }, "SELECT * FROM templates"))).toEqual([]);
        expect(rows(await s.as({ user, org: CRUMB }, "SELECT * FROM campaign_sends"))).toEqual([]);
        expect(
          code(
            await s.as(
              { user, org: CRUMB },
              "INSERT INTO campaigns (org_id, name) VALUES (app.current_org_id(), 'x') RETURNING id",
            ),
          ),
        ).toBe("42501");
      }
      const crumb = await s.orgId(CRUMB);
      // Studio admins need a support session.
      expect(rows(await s.as({ user: P.studio, org: CRUMB }, "SELECT * FROM campaigns"))).toEqual(
        [],
      );
      await s.as(
        { user: P.studio, org: CRUMB },
        "SELECT app.start_support_session($1, 'Drafting the February campaign', 30)",
        [crumb],
      );
      expect(
        code(
          await s.as(
            { user: P.studio, org: CRUMB },
            'INSERT INTO campaigns (org_id, name, subject, blocks) VALUES ($1, \'February\', \'Hello\', \'[{"type":"paragraph","text":"Hi"}]\') RETURNING id',
            [crumb],
          ),
        ),
      ).toBe("ok");
    });
  });

  it("campaigns cannot be created when the module is off, nor inserted as already approved", async () => {
    await scenario(async (s) => {
      expect(
        code(
          await s.as(
            { user: MILO, org: CRUMB },
            "INSERT INTO campaigns (org_id, name, status) VALUES (app.current_org_id(), 'x', 'scheduled') RETURNING id",
          ),
        ),
      ).toBe("42501");
      expect(
        code(
          await s.as(
            { user: MILO, org: CRUMB },
            "UPDATE campaigns SET status = 'scheduled' RETURNING id",
          ),
        ),
      ).toBe("42501");
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"email_campaigns": false}' WHERE slug = $1`,
        [CRUMB],
      );
      expect(
        code(
          await s.as(
            { user: MILO, org: CRUMB },
            "INSERT INTO campaigns (org_id, name) VALUES (app.current_org_id(), 'x') RETURNING id",
          ),
        ),
      ).toBe("42501");
      expect(
        code(
          await s.as({ user: MILO, org: CRUMB }, "SELECT app.submit_campaign($1)", [
            await january(s),
          ]),
        ),
      ).toBe("PB403");
    });
  });

  it("the audience summary counts who can and cannot be reached", async () => {
    await scenario(async (s) => {
      const c = await campaign(s, await january(s));
      const r = first<{ r: Row }>(
        await s.as({ user: MILO, org: CRUMB }, "SELECT app.audience_summary($1, $2) AS r", [
          c.org_id,
          JSON.stringify(c.audience),
        ]),
      ).r;
      expect(r).toEqual({ total: 6, reachable: 3, noConsent: 2, suppressed: 1, noEmail: 0 });
      expect(
        code(
          await s.as({ user: SKY, org: CRUMB }, "SELECT app.audience_summary($1, $2)", [
            c.org_id,
            JSON.stringify(c.audience),
          ]),
        ),
      ).toBe("PB403");
    });
  });
});

describe("campaigns: the owner approves before anything is sent", () => {
  it("drafted, submitted, approved by the owner only, audited and queued", async () => {
    await scenario(async (s) => {
      const id = await january(s);
      expect(
        code(await s.as({ user: BEA, org: CRUMB }, "SELECT app.approve_campaign($1)", [id])),
      ).toBe("PB409");
      expect(
        code(await s.as({ user: MILO, org: CRUMB }, "SELECT app.submit_campaign($1)", [id])),
      ).toBe("ok");
      expect((await campaign(s, id)).status).toBe("pending_approval");

      // A manager and studio support cannot approve.
      expect(
        code(await s.as({ user: MILO, org: CRUMB }, "SELECT app.approve_campaign($1)", [id])),
      ).toBe("PB403");
      await s.as(
        { user: P.studio, org: CRUMB },
        "SELECT app.start_support_session($1, 'Checking the January campaign', 30)",
        [await s.orgId(CRUMB)],
      );
      expect(
        code(await s.as({ user: P.studio, org: CRUMB }, "SELECT app.approve_campaign($1)", [id])),
      ).toBe("PB403");
      // Someone else's owner, with Crumb forged into context.
      expect(
        code(
          await s.as(
            { user: P.owner, orgId: await s.orgId(CRUMB) },
            "SELECT app.approve_campaign($1)",
            [id],
          ),
        ),
      ).toBe("PB404");

      const r = await s.as<{ r: Row }>(
        { user: BEA, org: CRUMB },
        "SELECT app.approve_campaign($1) AS r",
        [id],
      );
      expect(first<{ r: Row }>(r).r).toMatchObject({ status: "scheduled" });
      const c = await campaign(s, id);
      expect(c.approved_by).toBe(await s.userId(BEA));
      const job = await s.admin(
        "SELECT 1 FROM jobs WHERE kind = 'campaign.send' AND dedupe_key = $1",
        [`campaign:${id}`],
      );
      expect(job.length).toBe(1);
      const audit = await s.admin(
        "SELECT 1 FROM audit_log WHERE action = 'campaign.approved' AND target_id = $1",
        [id],
      );
      expect(audit.length).toBe(1);
    });
  });

  it("any edit after submitting or approving sends it back to draft", async () => {
    await scenario(async (s) => {
      const id = await january(s);
      expect(code(await submitAndApprove(s, id))).toBe("ok");
      await s.as(
        { user: MILO, org: CRUMB },
        "UPDATE campaigns SET subject = 'Changed' WHERE id = $1",
        [id],
      );
      const c = await campaign(s, id);
      expect(c).toMatchObject({ status: "draft", approved_at: null, send_at: null });
      // The queued job finds nothing to send.
      const r = first<{ r: Row }>(
        await s.as({ user: null, worker: true }, "SELECT app.start_campaign($1) AS r", [id]),
      ).r;
      expect(r).toMatchObject({ go: false, status: "draft" });
    });
  });

  it("the owner can send it back with a note", async () => {
    await scenario(async (s) => {
      const id = await january(s);
      await s.as({ user: MILO, org: CRUMB }, "SELECT app.submit_campaign($1)", [id]);
      expect(
        code(await s.as({ user: MILO, org: CRUMB }, "SELECT app.return_campaign($1, 'x')", [id])),
      ).toBe("PB403");
      await s.as(
        { user: BEA, org: CRUMB },
        "SELECT app.return_campaign($1, 'Mention the new hours')",
        [id],
      );
      expect(await campaign(s, id)).toMatchObject({
        status: "draft",
        review_note: "Mention the new hours",
      });
    });
  });

  it("needs a mailing address before approval", async () => {
    await scenario(async (s) => {
      await s.admin(
        "UPDATE organizations SET settings = settings #- '{email,mailing_address}' WHERE slug = $1",
        [CRUMB],
      );
      const r = await submitAndApprove(s, await january(s));
      expect(r).toMatchObject({ code: "PB409", message: "missing_mailing_address" });
    });
  });

  it("the Foundation plan allows one campaign a month; an override allows more", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      await s.admin(
        `UPDATE organizations SET settings = jsonb_set(settings, '{email}', '{"from_name":"Magnolia","mailing_address":"Magnolia Notary, 200 Example Ave, Houston TX"}') WHERE id = $1`,
        [mag],
      );
      const make = async (name: string) =>
        first<{ id: string }>(
          await s.as(
            { user: NIA, org: MAG },
            `INSERT INTO campaigns (org_id, name, subject, blocks) VALUES ($1, $2, 'News', '[{"type":"paragraph","text":"Hi"}]') RETURNING id`,
            [mag, name],
          ),
        ).id;
      const go = async (id: string) => {
        await s.as({ user: NIA, org: MAG }, "SELECT app.submit_campaign($1)", [id]);
        return s.as({ user: NIA, org: MAG }, "SELECT app.approve_campaign($1)", [id]);
      };
      expect(code(await go(await make("One")))).toBe("ok");
      const second = await go(await make("Two"));
      expect(second).toMatchObject({ code: "PB409", message: "monthly_campaign_limit" });
      // Next month is fine.
      const later = await make("Next month");
      await s.as(
        { user: NIA, org: MAG },
        "UPDATE campaigns SET scheduled_for = date_trunc('month', now()) + interval '1 month 10 days' WHERE id = $1",
        [later],
      );
      expect(code(await go(later))).toBe("ok");
      await s.admin(
        `UPDATE organizations SET limit_overrides = '{"email_campaigns_per_month": 3}' WHERE id = $1`,
        [mag],
      );
      expect(code(await go(await make("Three")))).toBe("ok");
    });
  });
});

describe("sending: consent and suppressions are checked on every send", () => {
  it("only Regulars with marketing consent and a deliverable address are queued", async () => {
    await scenario(async (s) => {
      const id = await startJanuary(s);
      expect(await sends(s, id)).toEqual([
        { email: CAM, status: "queued", skip_reason: null },
        { email: "dana.reyes@example.com", status: "queued", skip_reason: null },
        { email: "jo.bounce@example.com", status: "skipped", skip_reason: "suppressed" },
        { email: "lee.park@example.com", status: "queued", skip_reason: null },
        { email: "omar.haddad@example.com", status: "skipped", skip_reason: "no_consent" },
        { email: "ren.ito@example.com", status: "skipped", skip_reason: "no_consent" },
      ]);
    });
  });

  it("worker steps refuse to run outside the worker", async () => {
    await scenario(async (s) => {
      const id = await january(s);
      for (const q of [
        "SELECT app.start_campaign($1)",
        "SELECT * FROM app.claim_campaign_sends($1, 10)",
        "SELECT app.finish_campaign($1)",
        "SELECT app.campaign_for_job($1)",
      ]) {
        expect(code(await s.as({ user: BEA, org: CRUMB }, q, [id]))).toBe("PB403");
      }
    });
  });

  it("someone who unsubscribes after the audience is fixed is skipped at send time", async () => {
    await scenario(async (s) => {
      const id = await startJanuary(s);
      await s.as(
        { user: CAM, org: CRUMB },
        "SELECT app.record_consent($1, 'email', 'marketing', 'revoked', '')",
        [await contactId(s, CAM)],
      );
      const batch = rows<{ send_id: string; email: string; unsubscribe_token: string }>(
        await s.as({ user: null, worker: true }, "SELECT * FROM app.claim_campaign_sends($1, 50)", [
          id,
        ]),
      );
      expect(batch.map((b) => b.email).sort()).toEqual([
        "dana.reyes@example.com",
        "lee.park@example.com",
      ]);
      for (const b of batch) expect(b.unsubscribe_token).toMatch(/^[a-f0-9]{64}$/);
      const cam = (await sends(s, id)).find((x) => x.email === CAM);
      expect(cam).toMatchObject({ status: "skipped", skip_reason: "no_consent" });

      // Only the hash of each token is kept.
      const stored = await s.admin<{ h: string }>(
        "SELECT unsubscribe_token_hash AS h FROM campaign_sends WHERE id = $1",
        [batch[0]!.send_id],
      );
      expect(stored[0]!.h).toBe(sha(batch[0]!.unsubscribe_token));

      for (const b of batch) {
        await s.as({ user: null, worker: true }, "SELECT app.record_campaign_send($1, $2, NULL)", [
          b.send_id,
          `msg_${b.send_id}`,
        ]);
      }
      const done = first<{ d: boolean }>(
        await s.as({ user: null, worker: true }, "SELECT app.finish_campaign($1) AS d", [id]),
      );
      expect(done.d).toBe(true);
      expect((await campaign(s, id)).status).toBe("sent");
      const results = first<{ r: Row }>(
        await s.as({ user: BEA, org: CRUMB }, "SELECT app.campaign_results($1) AS r", [id]),
      ).r;
      expect(results).toMatchObject({ audience: 6, sent: 2, waiting: 0 });
      expect(results.skipped).toMatchObject({ noConsent: 3, suppressed: 1 });
      // Sent is final.
      expect(
        code(
          await s.as(
            { user: MILO, org: CRUMB },
            "UPDATE campaigns SET subject = 'x' WHERE id = $1",
            [id],
          ),
        ),
      ).toBe("PB409");
      expect(
        code(await s.as({ user: MILO, org: CRUMB }, "SELECT app.cancel_campaign($1)", [id])),
      ).toBe("PB409");
    });
  });

  it("a cancelled campaign never starts", async () => {
    await scenario(async (s) => {
      const id = await january(s);
      expect(code(await submitAndApprove(s, id))).toBe("ok");
      await s.as({ user: MILO, org: CRUMB }, "SELECT app.cancel_campaign($1)", [id]);
      const r = first<{ r: Row }>(
        await s.as({ user: null, worker: true }, "SELECT app.start_campaign($1) AS r", [id]),
      ).r;
      expect(r).toMatchObject({ go: false, status: "cancelled" });
      expect(await sends(s, id)).toEqual([]);
    });
  });

  it("a campaign over the limit by the time it starts goes back to draft", async () => {
    await scenario(async (s) => {
      const id = await january(s);
      expect(code(await submitAndApprove(s, id))).toBe("ok");
      await s.admin(
        `UPDATE organizations SET limit_overrides = '{"email_campaigns_per_month": 0}' WHERE slug = $1`,
        [CRUMB],
      );
      const r = first<{ r: Row }>(
        await s.as({ user: null, worker: true }, "SELECT app.start_campaign($1) AS r", [id]),
      ).r;
      expect(r).toMatchObject({ go: false, status: "blocked" });
      expect((await campaign(s, id)).status).toBe("draft");
    });
  });
});

describe("unsubscribe", () => {
  it("the link in the email unsubscribes without signing in, and the next campaign skips them", async () => {
    await scenario(async (s) => {
      const id = await startJanuary(s);
      const batch = rows<{ email: string; unsubscribe_token: string }>(
        await s.as({ user: null, worker: true }, "SELECT * FROM app.claim_campaign_sends($1, 50)", [
          id,
        ]),
      );
      const dana = batch.find((b) => b.email === "dana.reyes@example.com")!;
      const hash = sha(dana.unsubscribe_token);

      const info = first<{ r: Row }>(
        await s.as({ user: null }, "SELECT app.unsubscribe_info($1) AS r", [hash]),
      ).r;
      expect(info).toEqual({
        orgName: "Crumb & Copper Bakery",
        orgSlug: CRUMB,
        email: "d•••@example.com",
        unsubscribed: false,
      });
      expect(code(await s.as({ user: null }, "SELECT app.unsubscribe($1)", [hash]))).toBe("ok");
      expect(code(await s.as({ user: null }, "SELECT app.unsubscribe($1)", [hash]))).toBe("ok");
      const danaId = await contactId(s, "dana.reyes@example.com");
      expect(await status(s, danaId)).toBe("revoked");
      const revoked = await s.admin(
        "SELECT 1 FROM consents WHERE contact_id = $1 AND source = 'unsubscribe'",
        [danaId],
      );
      expect(revoked.length).toBe(1);
      // A forged token finds nothing.
      expect(code(await s.as({ user: null }, "SELECT app.unsubscribe($1)", [sha("guess")]))).toBe(
        "PB404",
      );

      const c = await campaign(s, id);
      const summary = first<{ r: Row }>(
        await s.as({ user: MILO, org: CRUMB }, "SELECT app.audience_summary($1, $2) AS r", [
          c.org_id,
          JSON.stringify(c.audience),
        ]),
      ).r;
      expect(summary).toMatchObject({ reachable: 2, noConsent: 3 });
    });
  });
});

describe("provider events", () => {
  async function sentTo(s: Scenario, email: string) {
    const id = await startJanuary(s);
    const batch = rows<{ send_id: string; email: string }>(
      await s.as({ user: null, worker: true }, "SELECT * FROM app.claim_campaign_sends($1, 50)", [
        id,
      ]),
    );
    for (const b of batch)
      await s.as({ user: null, worker: true }, "SELECT app.record_campaign_send($1, $2, NULL)", [
        b.send_id,
        `msg_${b.email}`,
      ]);
    return `msg_${email}`;
  }
  const apply = (
    s: Scenario,
    ev: string,
    type: string,
    msg: string,
    permanent: boolean | null = null,
  ) =>
    s.as<{ r: string }>(
      { user: null, worker: true },
      "SELECT app.apply_email_event('resend', $1, $2, $3, now(), 'detail', $4) AS r",
      [ev, type, msg, permanent],
    );

  it("delivery and opens update the send; repeats are ignored", async () => {
    await scenario(async (s) => {
      const msg = await sentTo(s, "lee.park@example.com");
      expect(first<{ r: string }>(await apply(s, "evt_1", "delivered", msg)).r).toBe("applied");
      expect(first<{ r: string }>(await apply(s, "evt_1", "delivered", msg)).r).toBe("duplicate");
      await apply(s, "evt_2", "opened", msg);
      const row = await s.admin<Row>(
        "SELECT status, opened_at FROM campaign_sends WHERE provider_message_id = $1",
        [msg],
      );
      expect(row[0]!.status).toBe("delivered");
      expect(row[0]!.opened_at).not.toBeNull();
      expect(first<{ r: string }>(await apply(s, "evt_3", "delivered", "msg_unknown")).r).toBe(
        "unmatched",
      );
    });
  });

  it("a hard bounce suppresses the address; a soft one does not", async () => {
    await scenario(async (s) => {
      const msg = await sentTo(s, "lee.park@example.com");
      await apply(s, "evt_soft", "bounced", msg, false);
      expect(
        await s.admin("SELECT 1 FROM email_suppressions WHERE email = 'lee.park@example.com'"),
      ).toEqual([]);
      await apply(s, "evt_hard", "bounced", msg, true);
      const sup = await s.admin<Row>(
        "SELECT reason FROM email_suppressions WHERE email = 'lee.park@example.com'",
      );
      expect(sup[0]!.reason).toBe("bounce");
    });
  });

  it("a spam complaint suppresses the address and withdraws marketing consent", async () => {
    await scenario(async (s) => {
      const msg = await sentTo(s, "dana.reyes@example.com");
      await apply(s, "evt_c", "complained", msg);
      expect(await status(s, await contactId(s, "dana.reyes@example.com"))).toBe("revoked");
      const sup = await s.admin<Row>(
        "SELECT reason FROM email_suppressions WHERE email = 'dana.reyes@example.com'",
      );
      expect(sup[0]!.reason).toBe("complaint");
      // Managers may lift a bounce, never a complaint.
      expect(
        rows(
          await s.as(
            { user: MILO, org: CRUMB },
            "DELETE FROM email_suppressions WHERE email = 'dana.reyes@example.com' RETURNING id",
          ),
        ),
      ).toEqual([]);
      expect(
        rows(
          await s.as(
            { user: MILO, org: CRUMB },
            "DELETE FROM email_suppressions WHERE email = 'jo.bounce@example.com' RETURNING id",
          ),
        ).length,
      ).toBe(1);
      expect(
        rows(await s.as({ user: SKY, org: CRUMB }, "SELECT * FROM email_suppressions")),
      ).toEqual([]);
    });
  });

  it("events can only be applied by the system", async () => {
    await scenario(async (s) => {
      const r = await s.as(
        { user: BEA, org: CRUMB },
        "SELECT app.apply_email_event('resend', 'evt_x', 'complained', 'msg_x', now(), NULL, NULL)",
      );
      expect(code(r)).toBe("PB403");
    });
  });
});

describe("newsletter: confirmed by email", () => {
  it("a signup is pending until the link is used, then granted", async () => {
    await scenario(async (s) => {
      const tk = token();
      const r = first<{ r: Row }>(
        await s.as({ user: null }, "SELECT app.newsletter_signup($1, $2, $3, $4) AS r", [
          CRUMB,
          "  New.Person@Example.com ",
          "Nova",
          tk.hash,
        ]),
      ).r;
      expect(r).toMatchObject({ send: true, email: "new.person@example.com", firstName: "Nova" });
      const nova = await contactId(s, "new.person@example.com");
      expect(
        (await s.admin<Row>("SELECT source FROM contacts WHERE id = $1", [nova]))[0]!.source,
      ).toBe("newsletter");
      expect(await status(s, nova)).toBe("pending");

      const c1 = first<{ r: Row }>(
        await s.as({ user: null }, "SELECT app.newsletter_confirm($1) AS r", [tk.hash]),
      ).r;
      expect(c1).toMatchObject({ status: "confirmed", orgName: "Crumb & Copper Bakery" });
      expect(await status(s, nova)).toBe("granted");
      // Using the link again changes nothing.
      expect(code(await s.as({ user: null }, "SELECT app.newsletter_confirm($1)", [tk.hash]))).toBe(
        "ok",
      );
      expect(
        (
          await s.admin("SELECT 1 FROM consents WHERE contact_id = $1 AND status = 'granted'", [
            nova,
          ])
        ).length,
      ).toBe(1);
      // Signing up again while subscribed sends nothing and changes nothing.
      const again = first<{ r: Row }>(
        await s.as({ user: null }, "SELECT app.newsletter_signup($1, $2, '', $3) AS r", [
          CRUMB,
          "new.person@example.com",
          token().hash,
        ]),
      ).r;
      expect(again).toMatchObject({ send: false });
      expect(await status(s, nova)).toBe("granted");
    });
  });

  it("the wording shown is the wording kept", async () => {
    await scenario(async (s) => {
      const pub = first<{ r: { wording: string } }>(
        await s.as({ user: null }, "SELECT app.public_newsletter($1) AS r", [CRUMB]),
      ).r;
      const tk = token();
      await s.as({ user: null }, "SELECT app.newsletter_signup($1, 'w@example.com', '', $2)", [
        CRUMB,
        tk.hash,
      ]);
      const kept = await s.admin<{ wording: string }>(
        "SELECT wording FROM consents WHERE confirm_token_hash = $1",
        [tk.hash],
      );
      expect(kept[0]!.wording).toBe(pub.wording);
    });
  });

  it("links expire after seven days; bad input and missing modules are refused", async () => {
    await scenario(async (s) => {
      const tk = token();
      await s.as({ user: null }, "SELECT app.newsletter_signup($1, 'late@example.com', '', $2)", [
        CRUMB,
        tk.hash,
      ]);
      await s.admin(
        "UPDATE consents SET created_at = now() - interval '8 days' WHERE confirm_token_hash = $1",
        [tk.hash],
      );
      expect(
        await s.as({ user: null }, "SELECT app.newsletter_confirm($1)", [tk.hash]),
      ).toMatchObject({
        code: "PB409",
        message: "link_expired",
      });
      expect(
        code(await s.as({ user: null }, "SELECT app.newsletter_confirm($1)", [sha("nope")])),
      ).toBe("PB404");
      expect(
        code(
          await s.as({ user: null }, "SELECT app.newsletter_signup($1, 'not-an-email', '', $2)", [
            CRUMB,
            token().hash,
          ]),
        ),
      ).toBe("PB422");
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"email_campaigns": false}' WHERE slug = $1`,
        [CRUMB],
      );
      expect(
        code(
          await s.as({ user: null }, "SELECT app.newsletter_signup($1, 'x@example.com', '', $2)", [
            CRUMB,
            token().hash,
          ]),
        ),
      ).toBe("PB404");
      expect(code(await s.as({ user: null }, "SELECT app.public_newsletter($1)", [CRUMB]))).toBe(
        "PB404",
      );
    });
  });
});

describe("message threads", () => {
  it("owners and managers read every thread; staff only their contacts'; members their own", async () => {
    await scenario(async (s) => {
      for (const user of [BEA, MILO]) {
        expect(rows(await s.as({ user, org: CRUMB }, "SELECT * FROM messages")).length).toBe(3);
      }
      expect(rows(await s.as({ user: SKY, org: CRUMB }, "SELECT * FROM messages"))).toEqual([]);
      expect(rows(await s.as({ user: CAM, org: CRUMB }, "SELECT * FROM messages")).length).toBe(3);
      expect(
        rows(await s.as({ user: CAM, org: CRUMB }, "SELECT reply_key FROM message_threads")).length,
      ).toBe(1);
      // Writing directly is not allowed for anyone.
      expect(
        code(
          await s.as(
            { user: BEA, org: CRUMB },
            "INSERT INTO messages (org_id, thread_id, direction, channel, body_text, status) SELECT org_id, id, 'outbound', 'portal', 'x', 'sent' FROM message_threads RETURNING id",
          ),
        ),
      ).toBe("42501");
    });
  });

  it("staff message contacts they can see; volunteers and other contacts are refused", async () => {
    await scenario(async (s) => {
      const priya = await contactId(s, "priya@example.com");
      const cam = await contactId(s, CAM);
      const send = (user: string, contact: string, channel = "email", org = CRUMB) =>
        s.as<{ r: Row }>(
          { user, org },
          "SELECT app.send_message($1, $2, 'Your order', 'See you soon!') AS r",
          [contact, channel],
        );
      const r = first<{ r: Row }>(await send(SKY, priya)).r;
      expect(r).toMatchObject({
        direction: "outbound",
        channel: "email",
        status: "queued",
        author: "Sky Staff",
      });
      const job = await s.admin(
        "SELECT 1 FROM jobs WHERE kind = 'message.send' AND payload ->> 'messageId' = $1",
        [r.id],
      );
      expect(job.length).toBe(1);
      expect(code(await send(SKY, cam))).toBe("PB404");
      // Priya has no portal account.
      expect(code(await send(SKY, priya, "portal"))).toBe("PB422");

      const valContact = (
        await s.admin<{ id: string }>(
          `SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id
           WHERE o.slug = $1 AND c.assigned_to = (SELECT id FROM users WHERE email = $2) LIMIT 1`,
          [A, P.volunteer],
        )
      )[0];
      if (valContact)
        expect(code(await send(P.volunteer, valContact.id, "email", A))).toBe("PB404");
      expect(code(await send(P.owner, cam, "email", A))).toBe("PB404");
    });
  });

  it("suppressed addresses and minors cannot be emailed", async () => {
    await scenario(async (s) => {
      const jo = await contactId(s, "jo.bounce@example.com");
      const r = await s.as(
        { user: BEA, org: CRUMB },
        "SELECT app.send_message($1, 'email', NULL, 'Hi')",
        [jo],
      );
      expect(r).toMatchObject({ code: "PB409", message: "email_suppressed" });
      const kid = (
        await s.admin<{ id: string }>(
          `SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id
           WHERE o.slug = 'bayou-youth' AND c.is_minor LIMIT 1`,
        )
      )[0]!.id;
      expect(
        code(
          await s.as(
            { user: "olu.owner@bayouyouth.example.org", org: "bayou-youth" },
            "SELECT app.send_message($1, 'portal', NULL, 'Hi')",
            [kid],
          ),
        ),
      ).toBe("PB422");
    });
  });

  it("members write from the portal; replies by email land in the thread", async () => {
    await scenario(async (s) => {
      const m = first<{ r: Row }>(
        await s.as(
          { user: CAM, org: CRUMB },
          "SELECT app.portal_send_message('Can I add cupcakes?') AS r",
        ),
      ).r;
      expect(m).toMatchObject({ direction: "inbound", channel: "portal" });
      expect(
        code(await s.as({ user: SKY, org: CRUMB }, "SELECT app.portal_send_message('x')")),
      ).toBe("PB403");

      const key = (
        await s.admin<{ k: string }>(
          "SELECT t.reply_key AS k FROM message_threads t JOIN contacts c ON c.id = t.contact_id WHERE c.email = $1",
          [CAM],
        )
      )[0]!.k;
      const recv = (from: string, id: string) =>
        s.as<{ r: Row }>(
          { user: null, worker: true },
          "SELECT app.receive_email($1, $2, 'Re: your order', 'Sounds great', $3) AS r",
          [key, from, id],
        );
      expect(first<{ r: Row }>(await recv(CAM, "in_1")).r).toMatchObject({ stored: true });
      expect(first<{ r: Row }>(await recv(CAM, "in_1")).r).toMatchObject({
        stored: false,
        reason: "duplicate",
      });
      expect(first<{ r: Row }>(await recv("stranger@example.com", "in_2")).r).toMatchObject({
        stored: true,
      });
      const flags = await s.admin<{ v: boolean }>(
        "SELECT sender_verified AS v FROM messages WHERE provider_message_id IN ('in_1', 'in_2') ORDER BY provider_message_id",
      );
      expect(flags.map((f) => f.v)).toEqual([true, false]);
      const unknown = first<{ r: Row }>(
        await s.as(
          { user: null, worker: true },
          "SELECT app.receive_email($1, 'a@example.com', '', 'x', 'in_3') AS r",
          ["0".repeat(64)],
        ),
      ).r;
      expect(unknown).toMatchObject({ stored: false, reason: "unknown_address" });
      // Not from a request handler.
      expect(
        code(
          await s.as(
            { user: null },
            "SELECT app.receive_email($1, 'a@example.com', '', 'x', 'in_4')",
            [key],
          ),
        ),
      ).toBe("PB403");
    });
  });

  it("with messaging off, threads are hidden and nobody can write", async () => {
    await scenario(async (s) => {
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"messaging": false}' WHERE slug = $1`,
        [CRUMB],
      );
      for (const user of [BEA, CAM]) {
        expect(rows(await s.as({ user, org: CRUMB }, "SELECT * FROM messages"))).toEqual([]);
      }
      expect(
        code(
          await s.as(
            { user: BEA, org: CRUMB },
            "SELECT app.send_message($1, 'email', NULL, 'Hi')",
            [await contactId(s, "priya@example.com")],
          ),
        ),
      ).toBe("PB404");
      expect(
        code(await s.as({ user: CAM, org: CRUMB }, "SELECT app.portal_send_message('x')")),
      ).toBe("PB403");
    });
  });
});

describe("merging contacts keeps consents and conversations", () => {
  it("moves consents, campaign history and messages to the kept record", async () => {
    await scenario(async (s) => {
      const cam = await contactId(s, CAM);
      const priya = await contactId(s, "priya@example.com");
      await s.as(
        { user: BEA, org: CRUMB },
        "SELECT app.send_message($1, 'email', NULL, 'Hello Priya')",
        [priya],
      );
      await s.as({ user: BEA, org: CRUMB }, "SELECT app.merge_contacts($1, $2)", [cam, priya]);
      expect(await s.admin("SELECT 1 FROM consents WHERE contact_id = $1", [priya])).toEqual([]);
      expect(await s.admin("SELECT 1 FROM message_threads WHERE contact_id = $1", [priya])).toEqual(
        [],
      );
      const msgs = await s.admin(
        "SELECT 1 FROM messages m JOIN message_threads t ON t.id = m.thread_id WHERE t.contact_id = $1",
        [cam],
      );
      expect(msgs.length).toBe(4);
    });
  });
});
