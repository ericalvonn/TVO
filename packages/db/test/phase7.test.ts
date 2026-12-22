/**
 * Phase 7 permission rules: texting, automations and reports. Only studio
 * admins record carrier registration and configure recipes; texting is off
 * until the brand and campaign are approved and a number is set; texts go only
 * to the number a person agreed on, never to a minor, never in quiet hours;
 * STOP, START and HELP work from any phone with that number; only the worker
 * and the verified webhook queue, send, receive or bill texts. Reports are for
 * owners, managers and the studio; the studio dashboard is for studio admins.
 * Seed: Magnolia (Foundation) is registered on +17135550100, and Chris
 * (+17135550123) and Dana (+17135550142) agreed to texts; Bayou's brand is
 * submitted; Northside and Crumb & Copper have last month's report.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type AsOptions, type Scenario } from "./scenario.js";

type Row = Record<string, unknown>;
type Out = Awaited<ReturnType<Scenario["as"]>>;
const first = <T = Row>(o: Out): T => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows[0] as T;
};
const code = (o: Out) => (o.ok ? "ok" : o.code);

const MAG = "magnolia-notary";
const BAYOU = "bayou-youth";
const NIA = "nia.owner@magnolianotary.example.com";
const CHRIS = "chris.customer@magnolianotary.example.com";
const MAG_NUMBER = "+17135550100";
const CHRIS_PHONE = "+17135550123";
const nia = { user: NIA, org: MAG };
const studioA = { user: P.studio, org: A };
const worker = { user: null, worker: true };
const owner = { user: P.owner, org: A };
const manager = { user: P.manager, org: A };
const staff = { user: P.staff, org: A };

const contact = async (s: Scenario, slug: string, email: string) =>
  (
    await s.admin<{ id: string }>(
      "SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id WHERE o.slug = $1 AND c.email = $2",
      [slug, email],
    )
  )[0]!.id;
const queue = (s: Scenario, orgId: string, contactId: string, at = "now()", until = "NULL") =>
  s.as<{ r: Row | null }>(
    worker,
    `SELECT app.queue_sms($1, $2, 'reminder', 'Reminder: see you tomorrow.', ${at}, ${until}, NULL) AS r`,
    [orgId, contactId],
  );
const consentNow = async (s: Scenario, contactId: string, purpose = "service") =>
  (
    await s.admin<{ status: string | null }>("SELECT app.consent_status($1, 'sms', $2) AS status", [
      contactId,
      purpose,
    ])
  )[0]!.status;
/** Registers Northside for texting and gives Ana a yes on file. */
const registerNorthside = async (s: Scenario) => {
  const org = await s.orgId(A);
  await s.admin(
    `INSERT INTO sms_registrations (org_id, brand_status, campaign_status, sending_number, help_contact)
     VALUES ($1, 'approved', 'approved', '+17135550177', 'hello@northside.example.org')`,
    [org],
  );
  const ana = (
    await s.admin<{ id: string }>(
      "SELECT id FROM contacts WHERE org_id = $1 AND NOT is_minor AND email IS NOT NULL ORDER BY created_at LIMIT 1",
      [org],
    )
  )[0]!.id;
  await s.admin(
    `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, address)
     VALUES ($1, $2, 'sms', 'service', 'granted', 'Yes to texts', 'manual', '+17135550188')`,
    [org, ana],
  );
  return { org, ana };
};

describe("carrier registration", () => {
  it("only studio admins record it, with the organization in context", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(BAYOU);
      const body = '{"brandStatus": "approved"}';
      expect(
        code(
          await s.as(
            { user: "olu.owner@bayouyouth.example.org", org: BAYOU },
            "SELECT app.set_sms_registration($1, $2)",
            [org, body],
          ),
        ),
      ).toBe("PB403");
      expect(
        code(
          await s.as({ user: P.studio, org: null }, "SELECT app.set_sms_registration($1, $2)", [
            org,
            body,
          ]),
        ),
      ).toBe("PB403");
      const r = first<{ r: Row }>(
        await s.as({ user: P.studio, org: BAYOU }, "SELECT app.set_sms_registration($1, $2) AS r", [
          org,
          body,
        ]),
      ).r;
      expect(r.stage).toBe("campaign_needed");
      const audit = await s.admin(
        "SELECT 1 FROM audit_log WHERE org_id = $1 AND action = 'sms_registration.updated'",
        [org],
      );
      expect(audit.length).toBe(1);
    });
  });

  it("a campaign waits for the brand, and approval needs a HELP contact", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(BAYOU);
      const set = (body: string) =>
        s.as({ user: P.studio, org: BAYOU }, "SELECT app.set_sms_registration($1, $2) AS r", [
          org,
          body,
        ]);
      expect(code(await set('{"campaignStatus": "submitted"}'))).toBe("PB422");
      expect(code(await set('{"brandStatus": "approved", "campaignStatus": "approved"}'))).toBe(
        "PB422",
      );
      expect(
        code(
          await set(
            '{"brandStatus": "approved", "campaignStatus": "approved", "helpContact": "(713) 555-0111"}',
          ),
        ),
      ).toBe("ok");
      expect(code(await set('{"sendingNumber": "not a number"}'))).toBe("PB422");
      expect(code(await set(`{"sendingNumber": "${MAG_NUMBER}"}`))).toBe("PB409");
      const r = first<{ r: Row }>(await set('{"sendingNumber": "(713) 555-0166"}')).r;
      expect(r).toMatchObject({ ready: true, stage: "approved", sendingNumber: "+17135550166" });
    });
  });

  it("texting is ready only with both approvals, a number and the module", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const ready = async (id: string) =>
        (await s.admin<{ r: boolean }>("SELECT app.sms_ready($1) AS r", [id]))[0]!.r;
      expect(await ready(mag)).toBe(true);
      expect(await ready(await s.orgId(BAYOU))).toBe(false);
      await s.admin(`UPDATE organizations SET module_overrides = '{"sms": false}' WHERE id = $1`, [
        mag,
      ]);
      expect(await ready(mag)).toBe(false);
    });
  });

  it("staff see where it stands but not the registration details", async () => {
    await scenario(async (s) => {
      const { org } = await registerNorthside(s);
      const mine = first<{ r: Row }>(await s.as(staff, "SELECT app.sms_status($1) AS r", [org])).r;
      expect(mine.ready).toBe(true);
      expect(mine.registration).toBeNull();
      const full = first<{ r: Row }>(
        await s.as(manager, "SELECT app.sms_status($1) AS r", [org]),
      ).r;
      expect(full.registration).toMatchObject({
        brandStatus: "approved",
        helpContact: "hello@northside.example.org",
      });
      const member = await s.as({ user: P.member, org: A }, "SELECT app.sms_status($1) AS r", [
        org,
      ]);
      expect(code(member)).toBe("PB404");
      expect(
        (await s.as({ user: P.staff, org: A }, "SELECT * FROM sms_registrations")).ok &&
          (await s.as(
            { user: P.staff, org: A },
            "SELECT * FROM sms_registrations WHERE org_id = $1",
            [org],
          )),
      ).toMatchObject({ ok: true, rows: [] });
    });
  });

  it("Magnolia's people can't see or change another organization's registration", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      for (const who of [owner, manager, staff, { user: P.otherOwner, org: B }]) {
        const r = await s.as(who, "SELECT * FROM sms_registrations WHERE org_id = $1", [mag]);
        expect(r.ok ? r.rows : []).toEqual([]);
        const t = await s.as(who, "SELECT * FROM sms_messages WHERE org_id = $1", [mag]);
        expect(t.ok ? t.rows : []).toEqual([]);
        expect(code(await s.as({ ...who, orgId: mag }, "SELECT app.sms_log($1, 5)", [mag]))).toBe(
          "PB403",
        );
      }
    });
  });
});

describe("quiet hours", () => {
  it("move a text to the end of the quiet window, overnight or not", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const at = async (local: string) =>
        (
          await s.admin<{ t: string }>(
            `SELECT to_char(app.sms_window($1, ($2::timestamp AT TIME ZONE 'America/Chicago')) AT TIME ZONE 'America/Chicago',
                            'YYYY-MM-DD HH24:MI') AS t`,
            [mag, local],
          )
        )[0]!.t;
      expect(await at("2027-03-03 23:15")).toBe("2027-03-04 08:00");
      expect(await at("2027-03-03 06:59")).toBe("2027-03-03 08:00");
      expect(await at("2027-03-03 12:30")).toBe("2027-03-03 12:30");
      expect(await at("2027-03-03 21:00")).toBe("2027-03-04 08:00");
      await s.admin(
        "UPDATE sms_registrations SET quiet_start = '12:00', quiet_end = '13:00' WHERE org_id = $1",
        [mag],
      );
      expect(await at("2027-03-03 12:30")).toBe("2027-03-03 13:00");
      expect(await at("2027-03-03 23:30")).toBe("2027-03-03 23:30");
    });
  });
});

describe("queueing a text", () => {
  it("is the worker's, and goes to the number the person agreed on", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const chris = await contact(s, MAG, CHRIS);
      await s.admin("UPDATE contacts SET phone = '+17135559999' WHERE id = $1", [chris]);
      expect(
        code(
          await s.as(nia, "SELECT app.queue_sms($1, $2, 'reminder', 'x', now(), NULL, NULL)", [
            mag,
            chris,
          ]),
        ),
      ).toBe("PB403");
      const r = first<{ r: Row }>(await queue(s, mag, chris)).r;
      expect(r.status).toBe("queued");
      const row = (
        await s.admin<{ to_number: string; from_number: string }>(
          "SELECT * FROM sms_messages WHERE id = $1",
          [r.id],
        )
      )[0]!;
      expect(row).toMatchObject({ to_number: CHRIS_PHONE, from_number: MAG_NUMBER });
      const job = await s.admin(
        "SELECT 1 FROM jobs WHERE kind = 'sms.send' AND payload ->> 'smsId' = $1",
        [r.id],
      );
      expect(job.length).toBe(1);
    });
  });

  it("does nothing without a yes on file, for a minor, or before registration", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const chris = await contact(s, MAG, CHRIS);
      await s.admin(
        `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, address)
         VALUES ($1, $2, 'sms', 'service', 'revoked', 'Asked us to stop.', 'manual', $3)`,
        [mag, chris, CHRIS_PHONE],
      );
      expect(first<{ r: Row | null }>(await queue(s, mag, chris)).r).toBeNull();

      const { org, ana } = await registerNorthside(s);
      expect(first<{ r: Row | null }>(await queue(s, org, ana)).r).not.toBeNull();
      await s.admin(
        "UPDATE contacts SET is_minor = true, email = NULL, phone = NULL, address_line1 = NULL, address_line2 = NULL, portal_user_id = NULL WHERE id = $1",
        [ana],
      );
      expect(first<{ r: Row | null }>(await queue(s, org, ana)).r).toBeNull();

      const bayou = await s.orgId(BAYOU);
      const pat = (
        await s.admin<{ id: string }>("SELECT id FROM contacts WHERE org_id = $1 LIMIT 1", [bayou])
      )[0]!.id;
      await s.admin(
        `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, address)
         VALUES ($1, $2, 'sms', 'service', 'granted', 'Yes', 'manual', '+17135550144')`,
        [bayou, pat],
      );
      expect(first<{ r: Row | null }>(await queue(s, bayou, pat)).r).toBeNull();
    });
  });

  it("waits out quiet hours, or is skipped if that would be too late", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const chris = await contact(s, MAG, CHRIS);
      const late = "((current_date + 2)::timestamp + time '23:00') AT TIME ZONE 'America/Chicago'";
      const r = first<{ r: Row }>(await queue(s, mag, chris, late)).r;
      expect(r.status).toBe("queued");
      const local = (
        await s.admin<{ t: string }>(
          "SELECT to_char(send_after AT TIME ZONE 'America/Chicago', 'HH24:MI') AS t FROM sms_messages WHERE id = $1",
          [r.id],
        )
      )[0]!.t;
      expect(local).toBe("08:00");
      const until = "((current_date + 3)::timestamp + time '07:00') AT TIME ZONE 'America/Chicago'";
      const skip = first<{ r: Row }>(
        await s.as<{ r: Row }>(
          worker,
          `SELECT app.queue_sms($1, $2, 'reminder', 'x', ${late}, ${until}, 'test-skip') AS r`,
          [mag, chris],
        ),
      ).r;
      expect(skip).toMatchObject({ status: "skipped", skipReason: "quiet_hours" });
    });
  });

  it("is checked again before sending: a STOP in between drops it", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const chris = await contact(s, MAG, CHRIS);
      const r = first<{ r: Row }>(await queue(s, mag, chris)).r;
      await s.admin(
        `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, address)
         VALUES ($1, $2, 'sms', 'service', 'revoked', 'Texted STOP.', 'keyword', $3)`,
        [mag, chris, CHRIS_PHONE],
      );
      expect(code(await s.as(nia, "SELECT app.sms_for_job($1)", [r.id]))).toBe("PB403");
      const j = first<{ r: Row }>(await s.as(worker, "SELECT app.sms_for_job($1) AS r", [r.id])).r;
      expect(j).toMatchObject({ action: "drop", reason: "opted_out" });
    });
  });

  it("is sent and its delivery recorded, final reports winning over late ones", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const chris = await contact(s, MAG, CHRIS);
      const r = first<{ r: Row }>(await queue(s, mag, chris)).r;
      const j = first<{ r: Row }>(await s.as(worker, "SELECT app.sms_for_job($1) AS r", [r.id])).r;
      // In quiet hours right now the worker waits; outside them it sends.
      expect(["send", "wait"]).toContain(j.action);
      await s.admin("UPDATE sms_messages SET send_after = now() WHERE id = $1", [r.id]);
      await s.as(worker, "SELECT app.record_sms_send($1, 'SMtest1', 2, NULL)", [r.id]);
      expect(
        first<{ r: boolean }>(
          await s.as(worker, "SELECT app.apply_sms_status('SMtest1', 'delivered', NULL) AS r"),
        ).r,
      ).toBe(true);
      await s.as(worker, "SELECT app.apply_sms_status('SMtest1', 'sent', NULL)");
      const row = (
        await s.admin<{ status: string; segments: number }>(
          "SELECT * FROM sms_messages WHERE id = $1",
          [r.id],
        )
      )[0]!;
      expect(row).toMatchObject({ status: "delivered", segments: 2 });
      expect(code(await s.as(nia, "SELECT app.apply_sms_status('SMtest1', 'failed', NULL)"))).toBe(
        "PB403",
      );
    });
  });
});

describe("texting a contact from the inbox", () => {
  it("needs registration and a yes on file, and goes through the thread", async () => {
    await scenario(async (s) => {
      const send = (who: AsOptions, id: string, body = "Your forms are ready to pick up.") =>
        s.as<{ r: Row }>(who, "SELECT app.send_message($1, 'sms', NULL, $2) AS r", [id, body]);
      const org = await s.orgId(A);
      const ana = (
        await s.admin<{ id: string }>(
          "SELECT id FROM contacts WHERE org_id = $1 AND NOT is_minor AND email IS NOT NULL ORDER BY created_at LIMIT 1",
          [org],
        )
      )[0]!.id;
      expect(code(await send(owner, ana))).toBe("PB409");
      await registerNorthside(s);
      const r = first<{ r: Row }>(await send(owner, ana)).r;
      expect(r).toMatchObject({ channel: "sms", status: "queued" });
      const sms = await s.admin(
        "SELECT * FROM sms_messages WHERE message_id = $1 AND to_number = '+17135550188'",
        [r.id],
      );
      expect(sms.length).toBe(1);
      expect(code(await send(owner, ana, "x".repeat(641)))).toBe("PB422");
      const other = (
        await s.admin<{ id: string }>(
          `SELECT id FROM contacts WHERE org_id = $1 AND NOT is_minor AND id <> $2 AND merged_into IS NULL LIMIT 1`,
          [org, ana],
        )
      )[0]!.id;
      expect(code(await send(owner, other))).toBe("PB409");
      expect(code(await send({ user: P.volunteer, org: A }, ana))).toBe("PB404");
    });
  });
});

describe("STOP, START, HELP and replies", () => {
  const receive = (s: Scenario, ref: string, body: string, from = CHRIS_PHONE, reply = true) =>
    s.as<{ r: Row }>(worker, "SELECT app.receive_sms($1, $2, $3, $4, $5) AS r", [
      ref,
      MAG_NUMBER,
      from,
      body,
      reply,
    ]);

  it("only the verified webhook (worker) may report a text in", async () => {
    await scenario(async (s) => {
      expect(
        code(
          await s.as({ user: null }, "SELECT app.receive_sms('SMx', $1, $2, 'STOP', true)", [
            MAG_NUMBER,
            CHRIS_PHONE,
          ]),
        ),
      ).toBe("PB403");
    });
  });

  it("STOP revokes every text consent on that number and holds queued texts", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const chris = await contact(s, MAG, CHRIS);
      const q = first<{ r: Row }>(await queue(s, mag, chris)).r;
      const r = first<{ r: Row }>(await receive(s, "SMin1", " Stop ", "(713) 555-0123")).r;
      expect(r).toMatchObject({ matched: true, keyword: "stop", replyQueued: true });
      expect(String(r.reply)).toContain("Reply START");
      expect(await consentNow(s, chris)).toBe("revoked");
      expect(await consentNow(s, chris, "marketing")).toBe("revoked");
      const held = (
        await s.admin<{ status: string; skip_reason: string }>(
          "SELECT * FROM sms_messages WHERE id = $1",
          [q.id],
        )
      )[0]!;
      expect(held).toMatchObject({ status: "skipped", skip_reason: "opted_out" });
      expect(first<{ r: Row | null }>(await queue(s, mag, chris)).r).toBeNull();
      // The reply itself still goes out, without a consent check.
      const reply = (
        await s.admin<{ id: string }>(
          "SELECT id FROM sms_messages WHERE purpose = 'keyword_reply' AND to_number = $1",
          [CHRIS_PHONE],
        )
      )[0]!;
      await s.admin("UPDATE sms_messages SET send_after = now() WHERE id = $1", [reply.id]);
      expect(
        first<{ r: Row }>(await s.as(worker, "SELECT app.sms_for_job($1) AS r", [reply.id])).r
          .action,
      ).toBe("send");
    });
  });

  it("START opts back in; a provider that answers keywords itself gets no second reply", async () => {
    await scenario(async (s) => {
      const chris = await contact(s, MAG, CHRIS);
      await receive(s, "SMin2", "STOP", CHRIS_PHONE, false);
      expect(await consentNow(s, chris)).toBe("revoked");
      const r = first<{ r: Row }>(await receive(s, "SMin3", "start", CHRIS_PHONE, false)).r;
      expect(r).toMatchObject({ keyword: "start", replyQueued: false });
      expect(await consentNow(s, chris)).toBe("granted");
      const replies = await s.admin("SELECT 1 FROM sms_messages WHERE purpose = 'keyword_reply'");
      expect(replies.length).toBe(0);
    });
  });

  it("HELP answers with the organization's contact; other texts land in the thread", async () => {
    await scenario(async (s) => {
      const chris = await contact(s, MAG, CHRIS);
      const h = first<{ r: Row }>(await receive(s, "SMin4", "HELP")).r;
      expect(String(h.reply)).toContain("(713) 555-0110");
      const m = first<{ r: Row }>(await receive(s, "SMin5", "Running 10 minutes late!")).r;
      expect(m).toMatchObject({ keyword: null, contactId: chris });
      const msg = (
        await s.admin<{ channel: string; direction: string }>(
          "SELECT * FROM messages WHERE id = $1",
          [m.messageId],
        )
      )[0]!;
      expect(msg).toMatchObject({ channel: "sms", direction: "inbound" });
      expect(first<{ r: Row }>(await receive(s, "SMin5", "again")).r.duplicate).toBe(true);
      const stranger = first<{ r: Row }>(
        await s.as<{ r: Row }>(
          worker,
          "SELECT app.receive_sms('SMin6', '+17135550999', $1, 'hi', true) AS r",
          [CHRIS_PHONE],
        ),
      ).r;
      expect(stranger.matched).toBe(false);
    });
  });
});

describe("booking with a text opt-in", () => {
  it("records the server's wording against the booking's own token", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const appt = (
        await s.admin<{ id: string; contact_id: string; manage_token_hash: string }>(
          "SELECT id, contact_id, manage_token_hash FROM appointments WHERE org_id = $1 AND manage_token_hash IS NOT NULL LIMIT 1",
          [mag],
        )
      )[0]!;
      const optIn = () =>
        s.as({ user: null }, "SELECT app.booking_text_opt_in($1, '713-555-0177') AS r", [
          appt.manage_token_hash,
        ]);
      await s.admin(
        "UPDATE appointments SET created_at = now() - interval '1 hour' WHERE id = $1",
        [appt.id],
      );
      expect(code(await optIn())).toBe("PB404"); // booked too long ago
      await s.admin("UPDATE appointments SET created_at = now() WHERE id = $1", [appt.id]);
      expect(code(await optIn())).toBe("ok");
      const k = (
        await s.admin<{ wording: string; address: string; source: string }>(
          "SELECT * FROM consents WHERE contact_id = $1 AND channel = 'sms' ORDER BY created_at DESC LIMIT 1",
          [appt.contact_id],
        )
      )[0]!;
      expect(k).toMatchObject({ address: "+17135550177", source: "booking" });
      expect(k.wording).toContain("Reply STOP to stop");
      expect(
        code(await s.as({ user: null }, "SELECT app.booking_text_opt_in('nope', '713-555-0177')")),
      ).toBe("PB404");
      const w = first<{ w: string }>(
        await s.as({ user: null }, "SELECT app.public_sms_wording($1) AS w", [MAG]),
      ).w;
      expect(w).toBe(k.wording);
    });
  });
});

describe("texting at cost plus 20%", () => {
  it("bills earlier months once they reach a dollar, and never twice", async () => {
    await scenario(async (s) => {
      const mag = await s.orgId(MAG);
      const bill = () => s.as<{ n: number }>(worker, "SELECT app.bill_texting() AS n");
      expect(code(await s.as(nia, "SELECT app.bill_texting()"))).toBe("PB403");
      // Seeded: six texts at 0.83 cents, under a dollar, so they wait.
      expect(first<{ n: number }>(await bill()).n).toBe(0);
      await s.admin(
        `INSERT INTO sms_messages (org_id, direction, purpose, to_number, from_number, body, status, segments,
           provider_ref, cost_cents, created_at)
         SELECT $1, 'outbound', 'reminder', '+17135550123', '+17135550100', 'x', 'delivered', 1, 'SMbill' || g, 0.83,
                now() - interval '40 days'
         FROM generate_series(1, 200) g`,
        [mag],
      );
      // And one this month, which waits for next month.
      await s.admin(
        `INSERT INTO sms_messages (org_id, direction, purpose, to_number, from_number, body, status, provider_ref, cost_cents)
         VALUES ($1, 'outbound', 'reminder', '+17135550123', '+17135550100', 'x', 'delivered', 'SMnow', 0.83)`,
        [mag],
      );
      expect(first<{ n: number }>(await bill()).n).toBe(1);
      const inv = (
        await s.admin<{ id: string; total_cents: number; kind: string }>(
          "SELECT * FROM billing_invoices WHERE org_id = $1 AND kind = 'usage'",
          [mag],
        )
      )[0]!;
      // 206 texts x 0.83 cents = 170.98 cents; plus 20% = 205 cents.
      expect(inv.total_cents).toBe(205);
      expect(first<{ n: number }>(await bill()).n).toBe(0);
      const left = await s.admin(
        "SELECT 1 FROM sms_messages WHERE org_id = $1 AND billing_invoice_id IS NULL AND cost_cents IS NOT NULL",
        [mag],
      );
      expect(left.length).toBe(1);
      const record = await s.admin("SELECT 1 FROM payment_records WHERE billing_invoice_id = $1", [
        inv.id,
      ]);
      expect(record.length).toBe(1);
    });
  });
});

describe("automation recipes", () => {
  it("start from defaults, and need their module", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      const list = first<{ r: Row[] }>(await s.as(owner, "SELECT app.recipes($1) AS r", [org])).r;
      const by = Object.fromEntries(list.map((x) => [x.key, x]));
      expect(by.booking_reminders).toMatchObject({ available: true, enabled: true });
      expect(by.inquiry_follow_up).toMatchObject({ available: false, enabled: false });
      expect(code(await s.as(staff, "SELECT app.recipes($1)", [org]))).toBe("PB403");
    });
  });

  it("only studio admins change them, within the rules", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      const set = (who: AsOptions, key: string, on: boolean | null, settings: string) =>
        s.as<{ r: Row }>(who, "SELECT app.set_recipe($1, $2, $3, $4) AS r", [
          org,
          key,
          on,
          settings,
        ]);
      expect(code(await set(owner, "case_feedback", true, "{}"))).toBe("PB403");
      expect(code(await set(studioA, "case_feedback", true, '{"delayHours": 0}'))).toBe("PB422");
      expect(code(await set(studioA, "case_feedback", true, '{"message": "short"}'))).toBe("PB422");
      expect(code(await set(studioA, "made_up", true, "{}"))).toBe("PB404");
      const r = first<{ r: Row }>(
        await set(
          studioA,
          "case_feedback",
          true,
          '{"delayHours": 48, "evil": "<script>", "message": 5}',
        ),
      ).r;
      expect(r.settings).toMatchObject({ delayHours: 48 });
      expect(r.settings).not.toHaveProperty("evil");
      const stored = (
        await s.admin<{ settings: Row }>(
          "SELECT settings FROM automation_recipes WHERE org_id = $1",
          [org],
        )
      )[0]!;
      expect(stored.settings).toEqual({ delayHours: 48 });
      // Switched on but its module is off (Growth has no managed automations).
      expect(r).toMatchObject({ switchedOn: true, enabled: false });
    });
  });

  it("follow up a new inquiry unless someone has written since", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"managed_automations": true}' WHERE id = $1`,
        [org],
      );
      await s.as(
        studioA,
        "SELECT app.set_recipe($1, 'inquiry_follow_up', true, '{\"delayHours\": 2}')",
        [org],
      );
      const form = (
        await s.admin<{ id: string }>("SELECT id FROM forms WHERE org_id = $1 LIMIT 1", [org])
      )[0]!.id;
      const ana = (
        await s.admin<{ id: string }>(
          "SELECT id FROM contacts WHERE org_id = $1 AND NOT is_minor AND email IS NOT NULL ORDER BY created_at LIMIT 1",
          [org],
        )
      )[0]!.id;
      const sub = (
        await s.admin<{ id: string }>(
          "INSERT INTO submissions (org_id, form_id, contact_id, answers) VALUES ($1, $2, $3, '{}') RETURNING id",
          [org, form, ana],
        )
      )[0]!.id;
      const job = (
        await s.admin<{ hours: number }>(
          "SELECT round(extract(epoch FROM run_at - now()) / 3600) AS hours FROM jobs WHERE dedupe_key = $1",
          [`inquiry:${sub}`],
        )
      )[0]!;
      expect(Number(job.hours)).toBe(2);
      expect(
        code(await s.as(owner, "SELECT app.run_email_recipe('inquiry_follow_up', $1)", [sub])),
      ).toBe("PB403");
      const r = first<{ r: Row }>(
        await s.as(worker, "SELECT app.run_email_recipe('inquiry_follow_up', $1) AS r", [sub]),
      ).r;
      expect(r.sent).toBe(true);
      const msg = (
        await s.admin<{ automation: string; body_text: string }>(
          "SELECT * FROM messages WHERE id = $1",
          [r.messageId],
        )
      )[0]!;
      expect(msg.automation).toBe("inquiry_follow_up");
      expect(msg.body_text).toContain("Northside Neighbors Alliance");
      const again = first<{ r: Row }>(
        await s.as(worker, "SELECT app.run_email_recipe('inquiry_follow_up', $1) AS r", [sub]),
      ).r;
      expect(again).toMatchObject({ sent: false, reason: "already_answered" });
    });
  });

  it("ask for feedback when a case is resolved, never of a minor", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      await s.admin(
        `UPDATE organizations SET module_overrides = '{"managed_automations": true}' WHERE id = $1`,
        [org],
      );
      await s.as(studioA, "SELECT app.set_recipe($1, 'case_feedback', true, '{}')", [org]);
      const item = (
        await s.admin<{ id: string; contact_id: string; pipeline_id: string }>(
          `SELECT i.id, i.contact_id, i.pipeline_id FROM items i JOIN pipelines p ON p.id = i.pipeline_id
           JOIN stages st ON st.id = i.stage_id JOIN contacts c ON c.id = i.contact_id
           WHERE i.org_id = $1 AND p.kind = 'case' AND st.category = 'open' AND NOT c.is_minor AND c.email IS NOT NULL
           LIMIT 1`,
          [org],
        )
      )[0]!;
      await s.admin(
        `UPDATE items SET stage_id = (SELECT id FROM stages WHERE pipeline_id = $2 AND category IN ('won', 'closed') LIMIT 1)
         WHERE id = $1`,
        [item.id, item.pipeline_id],
      );
      expect(
        (await s.admin("SELECT 1 FROM jobs WHERE dedupe_key = $1", [`feedback:${item.id}`])).length,
      ).toBe(1);
      const email = (
        await s.admin<{ email: string }>("SELECT email FROM contacts WHERE id = $1", [
          item.contact_id,
        ])
      )[0]!.email;
      await s.admin(
        "UPDATE contacts SET is_minor = true, email = NULL, phone = NULL, address_line1 = NULL, address_line2 = NULL, portal_user_id = NULL WHERE id = $1",
        [item.contact_id],
      );
      const r = first<{ r: Row }>(
        await s.as(worker, "SELECT app.run_email_recipe('case_feedback', $1) AS r", [item.id]),
      ).r;
      expect(r).toMatchObject({ sent: false, reason: "minor" });
      await s.admin("UPDATE contacts SET is_minor = false, email = $2 WHERE id = $1", [
        item.contact_id,
        email,
      ]);
      expect(
        first<{ r: Row }>(
          await s.as(worker, "SELECT app.run_email_recipe('case_feedback', $1) AS r", [item.id]),
        ).r.sent,
      ).toBe(true);
    });
  });
});

describe("monthly report", () => {
  it("is for owners, managers and the studio, never staff or members", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      expect(code(await s.as(owner, "SELECT app.report_preview($1)", [org]))).toBe("ok");
      expect(code(await s.as(studioA, "SELECT app.report_preview($1)", [org]))).toBe("ok");
      for (const who of [staff, { user: P.member, org: A }, { user: P.volunteer, org: A }])
        expect(code(await s.as(who, "SELECT app.report_preview($1)", [org]))).toBe("PB403");
      const snaps = await s.as(owner, "SELECT * FROM report_snapshots WHERE org_id = $1", [org]);
      expect(snaps.ok && snaps.rows.length).toBe(1);
      const theirs = await s.as(staff, "SELECT * FROM report_snapshots WHERE org_id = $1", [org]);
      expect(theirs.ok && theirs.rows.length).toBe(0);
    });
  });

  it("counts the month, and is fixed once made", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      const d = first<{ r: Row }>(await s.as(owner, "SELECT app.report_preview($1) AS r", [org])).r;
      expect(d).toMatchObject({ orgName: "Northside Neighbors Alliance", complete: false });
      expect((d.contacts as Row).new).toBeGreaterThan(0);
      expect(d).toHaveProperty("donations");
      // Crumb & Copper is a business: no gifts section.
      const b = first<{ r: Row }>(
        await s.as({ user: P.otherOwner, org: B }, "SELECT app.report_preview($1) AS r", [
          await s.orgId(B),
        ]),
      ).r;
      expect(b).not.toHaveProperty("donations");

      const month = "date_trunc('month', now())::date - interval '1 month'";
      const before = first<{ r: Row }>(
        await s.as(worker, `SELECT app.build_report($1, (${month})::date) AS r`, [org]),
      ).r;
      await s.admin(
        "INSERT INTO contacts (org_id, first_name, created_at) VALUES ($1, 'Late', now() - interval '20 days')",
        [org],
      );
      const after = first<{ r: Row }>(
        await s.as(worker, `SELECT app.build_report($1, (${month})::date) AS r`, [org]),
      ).r;
      expect(after.id).toBe(before.id);
      expect(after.data).toEqual(before.data);
      expect(after.owners).toEqual([P.owner]);
      expect(code(await s.as(owner, `SELECT app.build_report($1, (${month})::date)`, [org]))).toBe(
        "PB403",
      );
    });
  });

  it("is queued once a month for each organization with the module", async () => {
    await scenario(async (s) => {
      const n = first<{ n: number }>(
        await s.as(worker, "SELECT app.enqueue_reports_monthly() AS n"),
      ).n;
      // Northside and Crumb & Copper already have last month's; Bayou and Magnolia don't.
      expect(n).toBe(2);
      const again = first<{ n: number }>(
        await s.as(worker, "SELECT app.enqueue_reports_monthly() AS n"),
      ).n;
      expect(again).toBe(2); // still unbuilt, so asked again, but the job is shared
      const jobs = await s.admin("SELECT 1 FROM jobs WHERE kind = 'report.build'");
      expect(jobs.length).toBe(2);
    });
  });
});

describe("studio dashboard", () => {
  it("is for studio admins only", async () => {
    await scenario(async (s) => {
      for (const who of [owner, { user: P.otherOwner, org: B }, nia])
        expect(code(await s.as(who, "SELECT app.studio_dashboard()"))).toBe("PB403");
      const d = first<{ r: Row }>(
        await s.as({ user: P.studio, org: null }, "SELECT app.studio_dashboard() AS r"),
      ).r;
      const orgs = d.orgs as Row[];
      expect(orgs.map((o) => o.slug)).not.toContain("proof-and-batter");
      const north = orgs.find((o) => o.slug === A)!;
      // Founding $597 less 10%.
      expect(north.monthlyCents).toBe(53_730);
      expect(north.signals).toContain("past_due");
      expect(north.risk).toBe(2);
      expect(d.mrrCents).toBe(orgs.reduce((t, o) => t + Number(o.monthlyCents), 0));
      expect(orgs.find((o) => o.slug === MAG)!.texting).toBe("ready");
      expect(orgs.find((o) => o.slug === BAYOU)!.texting).toBe("in_progress");
    });
  });
});

describe("saved texts", () => {
  it("are templates on the text channel with a body and no blocks", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      const ok = await s.as(
        manager,
        "INSERT INTO templates (org_id, name, channel, sms_body) VALUES ($1, 'Pickup', 'sms', 'Your box is ready.') RETURNING id",
        [org],
      );
      expect(code(ok)).toBe("ok");
      const bad = await s.as(
        manager,
        "INSERT INTO templates (org_id, name, channel) VALUES ($1, 'x', 'sms') RETURNING id",
        [org],
      );
      expect(code(bad)).toBe("23514");
      expect(
        code(
          await s.as(
            staff,
            "INSERT INTO templates (org_id, name, channel, sms_body) VALUES ($1, 'x', 'sms', 'y') RETURNING id",
            [org],
          ),
        ),
      ).not.toBe("ok");
    });
  });
});
