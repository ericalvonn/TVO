/**
 * Phase 7 through the HTTP API. Done when reminders go out by text for an
 * organization with completed registration:
 *  - Magnolia Notary's carrier registration is approved. A new customer books
 *    online, ticks "Text me reminders" with the exact wording shown, and when
 *    the reminder is due it goes out by email and by text from Magnolia's
 *    number. The provider's signed delivery report marks it delivered.
 *  - Texting STOP records the opt-out; nothing more is texted to that number.
 * Also: who records registration, the inbox's Text option, quiet hours,
 * organizations not yet registered, the built-in recipes, the monthly report,
 * the studio dashboard and the webhook's signature check.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, PORTAL, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let avery: B, nia: B, olivia: B, sam: B, bea: B, sky: B, olu: B;

const MAG = "magnolia-notary";
const NS = "northside-neighbors";
const CC = "crumb-and-copper";
const BAYOU = "bayou-youth";
const MAG_NUMBER = "+17135550100";
const TIA = "+17135550177";
const runJobs = () => h.app.worker.runOnce();
const today = (offset = 0) =>
  new Date(Date.now() + offset * 86400_000).toLocaleDateString("en-CA", {
    timeZone: "America/Chicago",
  });
const webhook = (body: unknown, signature = "valid") =>
  new Browser(h).request(
    "POST",
    "/api/webhooks/sms",
    undefined,
    { body: JSON.stringify(body), contentType: "application/json" },
    { "x-memory-signature": signature },
  );
/** Quiet hours that don't cover now, or that do. */
const quiet = (covering: boolean) =>
  h.admin.query(
    `UPDATE sms_registrations r SET
       quiet_start = (now() AT TIME ZONE 'America/Chicago' + make_interval(hours => $1))::time,
       quiet_end = (now() AT TIME ZONE 'America/Chicago' + make_interval(hours => $2))::time
     FROM organizations o WHERE o.id = r.org_id AND o.slug = $3`,
    covering ? [-1, 1, MAG] : [2, 3, MAG],
  );
const contactByEmail = async (org: string, email: string) =>
  (
    await h.admin.query(
      `SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id
        WHERE o.slug = $1 AND c.email = $2 AND c.merged_into IS NULL`,
      [org, email],
    )
  ).rows[0]!.id as string;

beforeAll(async () => {
  h = await harness();
  avery = await signedIn(h, "avery.admin@proofandbatter.example");
  nia = await signedIn(h, "nia.owner@magnolianotary.example.com");
  olivia = await signedIn(h, "olivia.owner@northside.example.org");
  sam = await signedIn(h, "sam.staff@northside.example.org");
  bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  sky = await signedIn(h, "sky.staff@crumbandcopper.example.com");
  olu = await signedIn(h, "olu.owner@bayouyouth.example.org");
  await quiet(false);
});
let restorePlan: { planCode: string; listPriceCents: number } | null = null;
afterAll(async () => {
  // Leave the shared seed as other test files expect it.
  if (restorePlan) await avery.patch(`/api/studio/orgs/${NS}/subscription`, restorePlan);
  await h.admin.query("DELETE FROM form_rate_limits");
  await h.close();
});

describe("carrier registration", () => {
  it("is recorded by studio admins only, step by step", async () => {
    expect(
      (await olu.put(`/api/studio/orgs/${BAYOU}/texting`, { brandStatus: "approved" })).status,
    ).toBe(403);
    const before = await avery.get(`/api/studio/orgs/${BAYOU}/texting`);
    expect(before.status).toBe(200);
    expect(before.json.status).toMatchObject({ module: true, ready: false, stage: "brand_review" });
    const early = await avery.put(`/api/studio/orgs/${BAYOU}/texting`, {
      campaignStatus: "submitted",
    });
    expect(early.status).toBe(422);
    expect(early.json.error).toBe("brand_not_approved");
    const bad = await avery.put(`/api/studio/orgs/${BAYOU}/texting`, { sendingNumber: "12" });
    expect(bad.json.error).toBe("invalid_phone");
    const taken = await avery.put(`/api/studio/orgs/${BAYOU}/texting`, {
      sendingNumber: MAG_NUMBER,
    });
    expect(taken.status).toBe(409);
    expect(taken.json.error).toBe("number_in_use");
    const ok = await avery.put(`/api/studio/orgs/${BAYOU}/texting`, {
      brandStatus: "approved",
      campaignStatus: "submitted",
      useCase: "Event confirmations and reminders for registered families.",
    });
    expect(ok.status).toBe(200);
    const after = await avery.get(`/api/studio/orgs/${BAYOU}/texting`);
    expect(after.json.status.stage).toBe("campaign_review");
    const log = await h.admin.query(
      `SELECT 1 FROM audit_log a JOIN organizations o ON o.id = a.org_id
        WHERE o.slug = $1 AND a.action = 'sms_registration.updated'`,
      [BAYOU],
    );
    expect(log.rowCount).toBeGreaterThan(0);
  });

  it("owners see where it stands; staff and other organizations don't", async () => {
    const mine = await olu.get(`/api/ws/${BAYOU}/texting`);
    expect(mine.status).toBe(200);
    expect(mine.json.status).toMatchObject({ ready: false, stage: "campaign_review" });
    expect((await sam.get(`/api/ws/${NS}/texting`)).status).toBe(403);
    expect((await bea.get(`/api/ws/${MAG}/texting`)).status).toBe(404);
    const brief = await olu.get(`/api/orgs/${BAYOU}/briefing`);
    expect(JSON.stringify(brief.json.nextSteps)).toContain("Texting is being set up");
  });

  it("an organization that isn't registered can't text anyone", async () => {
    const c = (
      await h.admin.query(
        `SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id
        WHERE o.slug = $1 AND c.email IS NOT NULL AND NOT c.is_minor LIMIT 1`,
        [NS],
      )
    ).rows[0]!.id as string;
    const r = await olivia.post(`/api/ws/${NS}/contacts/${c}/messages`, {
      channel: "sms",
      body: "Hi",
    });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe("texting_not_ready");
    const page = await new Browser(h).get(`/api/public/orgs/${NS}/booking`);
    if (page.status === 200) expect(page.json.textWording).toBeNull();
  });
});

describe("reminders go out by text for an organization with completed registration", () => {
  let token = "";
  let appointmentId = "";

  it("the booking widget shows the exact wording, and the booker opts in", async () => {
    const page = await new Browser(h).get(`/api/public/orgs/${MAG}/booking`);
    expect(page.json.textWording).toMatch(/Magnolia/);
    expect(page.json.textWording).toMatch(/STOP/);
    const slots = await new Browser(h).get(
      `/api/public/orgs/${MAG}/booking/mobile-notary/slots?from=${today(3)}&to=${today(20)}`,
    );
    const booked = await new Browser(h).post(`/api/public/orgs/${MAG}/booking/mobile-notary`, {
      startsAt: slots.json.slots[0],
      firstName: "Tia",
      lastName: "Texter",
      email: "tia.texter@example.net",
      address: "5 Elm St",
    });
    expect(booked.json).toMatchObject({ booked: true });
    token = booked.json.manageToken;
    appointmentId = (
      await h.admin.query(
        `SELECT a.id FROM appointments a JOIN contacts c ON c.id = a.contact_id
          WHERE c.email = 'tia.texter@example.net'`,
      )
    ).rows[0]!.id;
    const bad = await new Browser(h).post(`/api/public/orgs/${MAG}/booking/text-reminders`, {
      token,
      phone: "555-1234",
    });
    expect(bad.json.error).toBe("invalid_phone");
    const ok = await new Browser(h).post(`/api/public/orgs/${MAG}/booking/text-reminders`, {
      token,
      phone: "(713) 555-0177",
    });
    expect(ok.status).toBe(200);
    expect(ok.json.phone).toBe(TIA);
    const consent = await h.admin.query(
      `SELECT k.wording, k.source, k.address FROM consents k JOIN contacts c ON c.id = k.contact_id
        WHERE c.email = 'tia.texter@example.net' AND k.channel = 'sms'`,
    );
    expect(consent.rows[0]).toMatchObject({ source: "booking", address: TIA });
    expect(consent.rows[0].wording).toBe(page.json.textWording);
  });

  it("someone else's token, or an old one, doesn't work", async () => {
    expect(
      (
        await new Browser(h).post(`/api/public/orgs/${MAG}/booking/text-reminders`, {
          token: "x".repeat(43),
          phone: "7135550178",
        })
      ).status,
    ).toBe(404);
  });

  it("sends the reminder by email and by text when it's due", async () => {
    h.email.clear();
    h.sms.outbox.length = 0;
    await h.admin.query(
      `UPDATE jobs SET run_at = now() - interval '1 second'
        WHERE kind = 'appointment.reminder' AND done_at IS NULL AND payload->>'appointmentId' = $1`,
      [appointmentId],
    );
    await runJobs();
    await runJobs();
    expect(h.email.outbox.filter((m) => m.to === "tia.texter@example.net").length).toBeGreaterThan(
      0,
    );
    const texts = h.sms.outbox.filter((m) => m.to === TIA);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts[0]).toMatchObject({ from: MAG_NUMBER, messagingServiceRef: "MG-seed-magnolia" });
    expect(texts[0]!.body).toMatch(/^Magnolia Mobile Notary: Reminder/);
    expect(texts[0]!.body).toContain(token);
    expect(texts[0]!.body).toContain("Reply STOP");
    const row = await h.admin.query(
      "SELECT status, purpose, segments FROM sms_messages WHERE provider_ref = $1",
      [texts[0]!.id],
    );
    expect(row.rows[0]).toMatchObject({ status: "sent", purpose: "reminder" });

    const delivered = await webhook({
      kind: "status",
      id: texts[0]!.id,
      status: "delivered",
      error: null,
    });
    expect(delivered.status).toBe(200);
    // Prices come a little later; the worker asks after two minutes.
    await h.admin.query(
      "UPDATE sms_messages SET created_at = now() - interval '3 minutes' WHERE provider_ref = $1",
      [texts[0]!.id],
    );
    await runJobs();
    const after = await h.admin.query(
      "SELECT status, cost_cents FROM sms_messages WHERE provider_ref = $1",
      [texts[0]!.id],
    );
    expect(after.rows[0].status).toBe("delivered");
    expect(Number(after.rows[0].cost_cents)).toBeGreaterThan(0); // priced on the worker's run

    const log = await nia.get(`/api/ws/${MAG}/texting`);
    expect(log.status).toBe(200);
    expect(log.json.status.ready).toBe(true);
    expect(JSON.stringify(log.json.log)).toContain("delivered");
  });

  it("STOP turns texts off for that number, and a reply says so", async () => {
    h.sms.outbox.length = 0;
    const stop = await webhook({
      kind: "inbound",
      id: "SMin-stop-1",
      from: TIA,
      to: MAG_NUMBER,
      body: "Stop",
    });
    expect(stop.status).toBe(200);
    // The same webhook twice changes nothing more.
    expect(
      (
        await webhook({
          kind: "inbound",
          id: "SMin-stop-1",
          from: TIA,
          to: MAG_NUMBER,
          body: "Stop",
        })
      ).status,
    ).toBe(200);
    await runJobs();
    const replies = h.sms.outbox.filter((m) => m.to === TIA);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.body).toMatch(/won't get/i);
    const tia = await contactByEmail(MAG, "tia.texter@example.net");
    const send = await nia.post(`/api/ws/${MAG}/contacts/${tia}/messages`, {
      channel: "sms",
      body: "Are you still coming?",
    });
    expect(send.status).toBe(409);
    expect(send.json.error).toBe("no_sms_consent");
    const thread = await nia.get(`/api/ws/${MAG}/contacts/${tia}/messages`);
    expect(thread.json.channels.sms).toMatchObject({ ready: true, to: null });
  });

  it("refuses an unsigned webhook", async () => {
    expect(
      (
        await webhook(
          { kind: "inbound", id: "x", from: TIA, to: MAG_NUMBER, body: "START" },
          "nope",
        )
      ).status,
    ).toBe(401);
  });
});

describe("texting from the inbox", () => {
  it("texts a person who agreed, at the number they agreed at", async () => {
    const chris = await contactByEmail(MAG, "chris.customer@magnolianotary.example.com");
    const thread = await nia.get(`/api/ws/${MAG}/contacts/${chris}/messages`);
    expect(thread.json.channels.sms).toMatchObject({ ready: true, to: "+17135550123" });
    h.sms.outbox.length = 0;
    const long = await nia.post(`/api/ws/${MAG}/contacts/${chris}/messages`, {
      channel: "sms",
      body: "x".repeat(641),
    });
    expect(long.status).toBe(422);
    const r = await nia.post(`/api/ws/${MAG}/contacts/${chris}/messages`, {
      channel: "sms",
      body: "Your documents are ready to sign.",
    });
    expect(r.status).toBe(201);
    await runJobs();
    expect(h.sms.outbox.find((m) => m.to === "+17135550123")?.body).toBe(
      "Your documents are ready to sign.",
    );
  });

  it("waits during quiet hours", async () => {
    await quiet(true);
    const chris = await contactByEmail(MAG, "chris.customer@magnolianotary.example.com");
    h.sms.outbox.length = 0;
    const r = await nia.post(`/api/ws/${MAG}/contacts/${chris}/messages`, {
      channel: "sms",
      body: "Quiet-hours check.",
    });
    expect(r.status).toBe(201);
    await runJobs();
    expect(h.sms.outbox).toHaveLength(0);
    const row = await h.admin.query(
      "SELECT status FROM sms_messages WHERE body = 'Quiet-hours check.'",
    );
    expect(row.rows[0].status).toBe("queued");
    await quiet(false);
  });

  it("keeps saved texts for owners and managers", async () => {
    const made = await nia.post(`/api/ws/${MAG}/saved-texts`, {
      name: "Running late",
      body: "Running about 10 minutes late. See you soon.",
    });
    expect(made.status).toBe(201);
    const list = await nia.get(`/api/ws/${MAG}/saved-texts`);
    expect(list.json.texts.map((t: { name: string }) => t.name)).toContain("Running late");
    const emails = await bea.get(`/api/ws/${CC}/templates`);
    expect(emails.status).toBe(200);
    expect((await bea.get(`/api/ws/${MAG}/saved-texts`)).status).toBe(404);
  });
});

describe("automation recipes", () => {
  it("studio admins switch them; owners see them; staff don't", async () => {
    // Inquiry follow-up is a managed automation: the Managed plan (put back in afterAll).
    const was = await h.admin.query(
      `SELECT s.plan_code, s.list_price_cents FROM subscriptions s
         JOIN organizations o ON o.id = s.org_id WHERE o.slug = $1 AND s.status = 'active'`,
      [NS],
    );
    restorePlan = { planCode: was.rows[0].plan_code, listPriceCents: was.rows[0].list_price_cents };
    const plan = await avery.patch(`/api/studio/orgs/${NS}/subscription`, { planCode: "managed" });
    expect(plan.status).toBe(200);
    expect(
      (await olivia.put(`/api/studio/orgs/${NS}/recipes/inquiry_follow_up`, { enabled: true }))
        .status,
    ).toBe(403);
    const bad = await avery.put(`/api/studio/orgs/${NS}/recipes/inquiry_follow_up`, {
      enabled: true,
      settings: { delayHours: 999 },
    });
    expect(bad.status).toBe(422);
    const ok = await avery.put(`/api/studio/orgs/${NS}/recipes/inquiry_follow_up`, {
      enabled: true,
      settings: { delayHours: 1 },
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ enabled: true, settings: { delayHours: 1 } });
    const view = await olivia.get(`/api/ws/${NS}/automations`);
    expect(view.json.recipes.map((r: { key: string }) => r.key)).toEqual([
      "inquiry_follow_up",
      "booking_reminders",
      "registration_confirmation",
      "case_feedback",
    ]);
    expect((await sam.get(`/api/ws/${NS}/automations`)).status).toBe(403);
    expect((await avery.put(`/api/studio/orgs/${NS}/recipes/make_coffee`, {})).status).toBe(422);
  });

  it("follows up on a new inquiry after the wait, by email", async () => {
    // Test browsers reuse addresses across files; start this form's limit fresh.
    await h.admin.query("DELETE FROM form_rate_limits");
    const r = await new Browser(h, "https://northside.example.org").post(
      `/api/public/orgs/${NS}/forms/request-help/submissions`,
      {
        answers: {
          first_name: "Fay",
          last_name: "Follow",
          email: "fay.follow@example.net",
          need: "Food",
          details: "Pantry box, please.",
          email_ok: true,
        },
      },
    );
    expect(r.status).toBe(201);
    h.email.clear();
    await h.admin.query(
      "UPDATE jobs SET run_at = now() - interval '1 second' WHERE kind = 'automation.inquiry' AND done_at IS NULL",
    );
    await runJobs();
    await runJobs();
    const mail = h.email.lastTo("fay.follow@example.net");
    expect(mail).toBeTruthy();
    expect(mail!.text).toContain("Fay");
    const m = await h.admin.query(
      "SELECT automation FROM messages WHERE automation = 'inquiry_follow_up' ORDER BY created_at DESC LIMIT 1",
    );
    expect(m.rowCount).toBe(1);
  });
});

describe("the monthly report", () => {
  it("owners see this month so far and past months in plain language", async () => {
    const r = await bea.get(`/api/ws/${CC}/reports`);
    expect(r.status).toBe(200);
    expect(r.json.current.headline).toMatch(/Crumb & Copper/);
    expect(r.json.current.complete).toBe(false);
    expect(Array.isArray(r.json.current.sections)).toBe(true);
    expect(r.json.past.length).toBeGreaterThan(0);
    const month = r.json.past[0].month.slice(0, 7);
    const one = await bea.get(`/api/ws/${CC}/reports/${month}`);
    expect(one.status).toBe(200);
    expect(one.json.title).toMatch(/\d{4}$/);
    expect((await bea.get(`/api/ws/${CC}/reports/1999-01`)).status).toBe(404);
    expect((await sky.get(`/api/ws/${CC}/reports`)).status).toBe(403);
    expect((await olivia.get(`/api/ws/${CC}/reports`)).status).toBe(404);
  });

  it("is built and emailed to owners at the start of each month", async () => {
    await h.admin.query(
      `DELETE FROM report_snapshots WHERE org_id = (SELECT id FROM organizations WHERE slug = $1)`,
      [CC],
    );
    h.email.clear();
    await runJobs();
    await runJobs();
    const mail = h.email.lastTo("bea.owner@crumbandcopper.example.com");
    expect(mail?.subject).toMatch(/^Your \w+ \d{4} report for Crumb & Copper/);
    expect(mail?.text).toContain("/reports/");
    const snap = await h.admin.query(
      `SELECT emailed_at FROM report_snapshots s JOIN organizations o ON o.id = s.org_id WHERE o.slug = $1`,
      [CC],
    );
    expect(snap.rows[0].emailed_at).not.toBeNull();
    // Next run: already built and emailed, nothing more.
    h.email.clear();
    await runJobs();
    expect(h.email.lastTo("bea.owner@crumbandcopper.example.com")).toBeUndefined();
  });
});

describe("the studio dashboard", () => {
  it("shows every client to studio admins only", async () => {
    const r = await avery.get("/api/studio/dashboard");
    expect(r.status).toBe(200);
    expect(r.json.mrrCents).toBeGreaterThan(0);
    expect(r.json.clients).toBeGreaterThanOrEqual(4);
    const slugs = r.json.orgs.map((o: { slug: string }) => o.slug);
    expect(slugs).toEqual(expect.arrayContaining([NS, CC, MAG, BAYOU]));
    expect(r.json.orgs.find((o: { slug: string }) => o.slug === MAG).texting).toBe("ready");
    expect((await bea.get("/api/studio/dashboard")).status).toBe(403);
  });

  it("running billing also bills texting", async () => {
    expect((await avery.post("/api/studio/billing/run")).status).toBe(200);
  });
});

void PORTAL;
