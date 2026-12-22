/**
 * Phase 3 through the HTTP API. Done when a campaign is drafted, approved,
 * sent, and unsubscribes are honored:
 *  - Crumb & Copper's manager drafts "January specials" for Regulars, previews
 *    it, sends herself a test and submits it. The owner sees it under
 *    "Decisions needed" and approves; only people with marketing consent and a
 *    deliverable address get it.
 *  - One reader unsubscribes in one click from their mail app; the next
 *    campaign skips them. A spam complaint suppresses the address.
 *  - The newsletter widget signs someone up, confirmed by email.
 *  - Staff message a customer by email; the reply comes back into the thread.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signResendWebhook } from "@pb/providers";
import { Browser, PORTAL, WEBHOOK_SECRET, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let bea: B, milo: B, sky: B, cam: B;

const CRUMB = "crumb-and-copper";
const WS = `/api/ws/${CRUMB}`;
const runJobs = () => h.app.worker.runOnce();
const SITE = "https://crumbandcopper.example.com";

beforeAll(async () => {
  h = await harness();
  bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  milo = await signedIn(h, "milo.manager@crumbandcopper.example.com");
  sky = await signedIn(h, "sky.staff@crumbandcopper.example.com");
  cam = await signedIn(h, "cam.customer@crumbandcopper.example.com", PORTAL);
  await h.admin.query(
    `UPDATE organizations SET settings = settings || '{"widget_origins": ["${SITE}"]}' WHERE slug = $1`,
    [CRUMB],
  );
});
afterAll(() => h.close());

async function january() {
  const list = await milo.get(`${WS}/campaigns`);
  expect(list.status).toBe(200);
  return list.json.campaigns.find((c: { name: string }) => c.name === "January specials");
}

async function webhook(type: string, data: Record<string, unknown>, id = `msg_${Math.random()}`) {
  const body = JSON.stringify({ type, created_at: new Date().toISOString(), data });
  const ts = Math.floor(Date.now() / 1000);
  const res = await h.app.server.inject({
    method: "POST",
    url: "/api/webhooks/resend",
    headers: {
      "content-type": "application/json",
      "svix-id": id,
      "svix-timestamp": String(ts),
      "svix-signature": signResendWebhook(WEBHOOK_SECRET, id, ts, body),
    },
    payload: body,
  });
  return { status: res.statusCode, json: res.json() as { result?: string } };
}

const consentOf = async (email: string) =>
  (
    await h.admin.query<{ s: string | null }>(
      "SELECT app.consent_status(id, 'email', 'marketing') AS s FROM contacts WHERE email = $1",
      [email],
    )
  ).rows[0]!.s;

describe("drafting", () => {
  it("is for owners and managers; staff are turned away", async () => {
    expect((await sky.get(`${WS}/campaigns`)).status).toBe(403);
    expect((await cam.get(`${WS}/campaigns`)).status).toBe(404);
    const settings = await milo.get(`${WS}/email/settings`);
    expect(settings.json).toMatchObject({
      fromName: "Crumb & Copper",
      ready: true,
      canApprove: false,
      quota: { limit: 4, used: 0 },
      inboundReplies: true,
    });
  });

  it("the manager edits, previews with merge fields, and sends herself a test", async () => {
    const c = await january();
    const detail = await milo.get(`${WS}/campaigns/${c.id}`);
    expect(detail.json.audienceSummary).toEqual({
      total: 6,
      reachable: 3,
      noConsent: 2,
      suppressed: 1,
      noEmail: 0,
    });

    // Links must be real links; unknown merge fields are flagged before submitting.
    const badLink = await milo.put(`${WS}/campaigns/${c.id}`, {
      ...c,
      blocks: [{ type: "button", text: "Go", url: "javascript:alert(1)" }],
    });
    expect(badLink.status).toBe(422);
    const odd = await milo.put(`${WS}/campaigns/${c.id}`, {
      ...c,
      blocks: [...c.blocks, { type: "paragraph", text: "Your code: {{coupon}}" }],
    });
    expect(odd.status).toBe(200);
    expect((await milo.get(`${WS}/campaigns/${c.id}`)).json.unknownMergeFields).toEqual(["coupon"]);
    expect((await milo.post(`${WS}/campaigns/${c.id}/submit`)).status).toBe(422);
    expect((await milo.put(`${WS}/campaigns/${c.id}`, c)).status).toBe(200);

    const preview = await milo.post(`${WS}/campaigns/${c.id}/preview`, {});
    expect(preview.json.html).toContain("Hi Sam, the citrus is in.");
    expect(preview.json.html).toContain("100 Example Street");
    expect(preview.json.html).toContain('lang="en"');
    expect(preview.json.text).toContain("Hi Sam, the citrus is in.");
    expect(preview.json.from).toBe('"Crumb & Copper" <hello@proofandbatter.example>');
    // Tags in content are shown as text, never as HTML.
    expect(preview.json.html).not.toContain("<script");

    h.email.clear();
    const test = await milo.post(`${WS}/campaigns/${c.id}/test`);
    expect(test.json.sentTo).toBe("milo.manager@crumbandcopper.example.com");
    expect(h.email.outbox).toHaveLength(1);
    expect(h.email.outbox[0]!.subject).toBe("[Test] Citrus season at Crumb & Copper");
    expect(h.email.outbox[0]!.text).toContain("Hi Milo,");
  });
});

describe("approval and sending", () => {
  it("waits for the owner, who sees it under Decisions needed", async () => {
    const c = await january();
    const sub = await milo.post(`${WS}/campaigns/${c.id}/submit`);
    expect(sub.json.campaign.status).toBe("pending_approval");
    expect((await milo.post(`${WS}/campaigns/${c.id}/approve`)).status).toBe(403);

    const briefing = await bea.get(`/api/orgs/${CRUMB}/briefing`);
    const d = briefing.json.decisions.find((x: { kind: string }) => x.kind === "approve_campaign");
    expect(d).toMatchObject({
      title: 'Approve the "January specials" email',
      href: `campaigns/${c.id}`,
    });
    expect(d.detail).toContain("goes to 3 people");
    const miloBriefing = await milo.get(`/api/orgs/${CRUMB}/briefing`);
    expect(
      miloBriefing.json.decisions.some((x: { kind: string }) => x.kind === "approve_campaign"),
    ).toBe(false);
  });

  it("once approved, goes only to people who agreed, with one-click unsubscribe", async () => {
    const c = await january();
    h.email.clear();
    const ok = await bea.post(`${WS}/campaigns/${c.id}/approve`);
    expect(ok.json.campaign.status).toBe("scheduled");
    await runJobs();
    // Other daily jobs (such as vault expiry reminders) may send in the same run.
    const to = h.email.outbox
      .filter((m) => m.subject === "Citrus season at Crumb & Copper")
      .map((m) => m.to)
      .sort();
    expect(to).toEqual([
      "cam.customer@crumbandcopper.example.com",
      "dana.reyes@example.com",
      "lee.park@example.com",
    ]);
    const dana = h.email.lastTo("dana.reyes@example.com")!;
    expect(dana.subject).toBe("Citrus season at Crumb & Copper");
    expect(dana.text).toContain("Hi Dana, the citrus is in.");
    expect(dana.replyTo).toBe("hello@crumbandcopper.example.com");
    expect(dana.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(dana.headers?.["List-Unsubscribe"]).toMatch(
      /^<http:\/\/portal\.test\/api\/public\/email\/unsubscribe\?t=[a-f0-9]{64}>$/,
    );
    expect(dana.text).toMatch(
      /Unsubscribe: http:\/\/portal\.test\/crumb-and-copper\/unsubscribe#t=/,
    );
    expect(dana.idempotencyKey).toMatch(/^campaign-send-/);

    const detail = await bea.get(`${WS}/campaigns/${c.id}`);
    expect(detail.json.campaign.status).toBe("sent");
    expect(detail.json.results).toMatchObject({ audience: 6, sent: 3, waiting: 0 });
    expect(detail.json.results.skipped).toMatchObject({ noConsent: 2, suppressed: 1 });
    // Sent is final.
    expect((await milo.put(`${WS}/campaigns/${c.id}`, { ...c, subject: "x" })).status).toBe(409);
    // Approved and sent counts toward the month.
    expect((await milo.get(`${WS}/email/settings`)).json.quota).toEqual({ limit: 4, used: 1 });
  });
});

describe("unsubscribes are honored", () => {
  it("one click from the mail app, then the next campaign skips them", async () => {
    const dana = h.email.lastTo("dana.reyes@example.com")!;
    const url = new URL(/<([^>]+)>/.exec(dana.headers!["List-Unsubscribe"]!)![1]!);
    const token = url.searchParams.get("t")!;

    const info = await new Browser(h, PORTAL).post("/api/public/email/unsubscribe/info", { token });
    expect(info.json).toMatchObject({ orgName: "Crumb & Copper Bakery", unsubscribed: false });

    // RFC 8058: the mail app posts List-Unsubscribe=One-Click to the URL.
    const res = await h.app.server.inject({
      method: "POST",
      url: url.pathname + url.search,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "List-Unsubscribe=One-Click",
    });
    expect(res.statusCode).toBe(200);
    expect(await consentOf("dana.reyes@example.com")).toBe("revoked");
    // The page's button does the same, and doing it twice is fine.
    const again = await new Browser(h, PORTAL).post("/api/public/email/unsubscribe", { token });
    expect(again.json.unsubscribed).toBe(true);
    // A made-up token finds nothing.
    expect(
      (
        await new Browser(h, PORTAL).post("/api/public/email/unsubscribe", {
          token: "x".repeat(64),
        })
      ).status,
    ).toBe(404);

    // February goes out: Dana is not on it.
    const tags = await milo.get(`/api/orgs/${CRUMB}/tags`);
    const regulars = tags.json.find((t: { name: string }) => t.name === "Regulars");
    const made = await milo.post(`${WS}/campaigns`, { name: "February" });
    const feb = made.json.id;
    expect(
      (
        await milo.put(`${WS}/campaigns/${feb}`, {
          name: "February",
          subject: "Valentine's boxes",
          blocks: [{ type: "paragraph", text: "Hi {{first_name|friend}}, boxes are back." }],
          audience: { kind: "tags", tagIds: [regulars.id] },
        })
      ).status,
    ).toBe(200);
    await milo.post(`${WS}/campaigns/${feb}/submit`);
    h.email.clear();
    expect((await bea.post(`${WS}/campaigns/${feb}/approve`)).status).toBe(200);
    await runJobs();
    expect(h.email.outbox.map((m) => m.to).sort()).toEqual([
      "cam.customer@crumbandcopper.example.com",
      "lee.park@example.com",
    ]);
  });
});

describe("provider webhooks", () => {
  it("refuses unsigned or forged calls", async () => {
    const res = await h.app.server.inject({
      method: "POST",
      url: "/api/webhooks/resend",
      headers: {
        "content-type": "application/json",
        "svix-id": "x",
        "svix-timestamp": String(Math.floor(Date.now() / 1000)),
        "svix-signature": "v1,Zm9yZ2Vk",
      },
      payload: JSON.stringify({ type: "email.complained", data: { email_id: "x" } }),
    });
    expect(res.statusCode).toBe(401);
  });

  it("delivery is recorded once; a complaint suppresses the address and withdraws consent", async () => {
    const lee = h.email.lastTo("lee.park@example.com")!;
    const delivered = await webhook("email.delivered", { email_id: lee.id }, "evt_d1");
    expect(delivered.json.result).toBe("applied");
    expect((await webhook("email.delivered", { email_id: lee.id }, "evt_d1")).json.result).toBe(
      "duplicate",
    );
    expect((await webhook("email.complained", { email_id: lee.id }, "evt_c1")).json.result).toBe(
      "applied",
    );
    expect(await consentOf("lee.park@example.com")).toBe("revoked");
    const sup = await bea.get(`${WS}/email/suppressions`);
    expect(sup.json.suppressions.map((x: { email: string }) => x.email)).toContain(
      "lee.park@example.com",
    );
    const complaint = sup.json.suppressions.find(
      (x: { email: string }) => x.email === "lee.park@example.com",
    );
    expect((await bea.del(`${WS}/email/suppressions/${complaint.id}`)).status).toBe(409);
  });
});

describe("newsletter widget", () => {
  it("signs up from the bakery's site, confirmed by email, with the same answer every time", async () => {
    const site = new Browser(h, SITE);
    const pub = await site.get(`/api/public/orgs/${CRUMB}/newsletter`);
    expect(pub.headers["access-control-allow-origin"]).toBe(SITE);
    expect(pub.json.wording).toContain("I can unsubscribe at any time.");
    expect(typeof pub.json.branding).toBe("object");

    const js = await site.get("/widgets/newsletter.js");
    expect(js.status).toBe(200);
    expect(js.body.toString()).toContain("data-pb-newsletter");

    h.email.clear();
    const first = await site.post(`/api/public/orgs/${CRUMB}/newsletter`, {
      email: "nora@example.com",
      firstName: "Nora",
    });
    expect(first.status).toBe(202);
    // Someone already subscribed gets the same reply, and no email.
    const known = await site.post(`/api/public/orgs/${CRUMB}/newsletter`, {
      email: "cam.customer@crumbandcopper.example.com",
    });
    expect(known.json).toEqual(first.json);
    expect(h.email.outbox.map((m) => m.to)).toEqual(["nora@example.com"]);
    expect(await consentOf("nora@example.com")).toBe("pending");

    const mail = h.email.lastTo("nora@example.com")!;
    expect(mail.subject).toBe("Confirm your subscription to Crumb & Copper Bakery");
    const token = /#token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
    const ok = await new Browser(h, PORTAL).post("/api/public/newsletter/confirm", { token });
    expect(ok.json).toMatchObject({ status: "confirmed", orgSlug: CRUMB });
    expect(await consentOf("nora@example.com")).toBe("granted");

    expect(
      (await site.post(`/api/public/orgs/${CRUMB}/newsletter`, { email: "not an email" })).status,
    ).toBe(422);
  });
});

describe("messages", () => {
  it("staff email a customer they work with; the reply lands in the thread", async () => {
    const contacts = await sky.get(`/api/orgs/${CRUMB}/contacts`);
    const priya = contacts.json.contacts.find(
      (c: { email: string }) => c.email === "priya@example.com",
    );
    h.email.clear();
    const sent = await sky.post(`${WS}/contacts/${priya.id}/messages`, {
      channel: "email",
      subject: "Your breakfast order",
      body: "Hi Priya, we can do 9am delivery.",
    });
    expect(sent.status).toBe(201);
    await runJobs();
    const mail = h.email.lastTo("priya@example.com")!;
    expect(mail.subject).toBe("Your breakfast order");
    expect(mail.text).toContain("— Sky Staff, Crumb & Copper Bakery");
    expect(mail.replyTo).toMatch(/^reply\+[a-f0-9]{64}@in\.example\.test$/);

    // Priya replies; the provider tells us, and we fetch the text.
    h.email.inbound.set("in_1", {
      id: "in_1",
      from: "Priya Shah <priya@example.com>",
      to: [mail.replyTo!],
      subject: "Re: Your breakfast order",
      text: "9am is perfect, thanks!\n\nOn Tue, Jan 5, 2027 at 9:00 AM Sky wrote:\n> Hi Priya, we can do 9am delivery.",
    });
    const r = await webhook("email.received", { email_id: "in_1", to: [mail.replyTo] }, "evt_in1");
    expect(r.json.result).toBe("stored");

    const inbox = await bea.get(`${WS}/inbox`);
    const t = inbox.json.threads.find(
      (x: { contactName: string }) => x.contactName === "Priya Shah",
    );
    expect(t).toMatchObject({ unread: 1, preview: "9am is perfect, thanks!" });
    const thread = await sky.get(`${WS}/contacts/${priya.id}/messages`);
    expect(thread.json.messages.map((m: { body: string }) => m.body)).toEqual([
      "Hi Priya, we can do 9am delivery.",
      "9am is perfect, thanks!",
    ]);
    expect(thread.json.messages[1].senderVerified).toBe(true);
    // Reading the thread marks it read.
    expect(
      (await bea.get(`${WS}/inbox`)).json.threads.find((x: { id: string }) => x.id === t.id).unread,
    ).toBe(0);

    // Sky does not work with Cam.
    const camId = (
      await h.admin.query<{ id: string }>("SELECT id FROM contacts WHERE email = $1", [
        "cam.customer@crumbandcopper.example.com",
      ])
    ).rows[0]!.id;
    expect((await sky.get(`${WS}/contacts/${camId}/messages`)).status).toBe(404);
    expect(
      (await sky.post(`${WS}/contacts/${camId}/messages`, { channel: "email", body: "hi" })).status,
    ).toBe(404);
  });

  it("members read and write their own thread in the portal, and choose their email", async () => {
    expect((await cam.get(`/api/portal/${CRUMB}/home`)).json.messaging).toBe(true);
    const before = await cam.get(`/api/portal/${CRUMB}/messages`);
    expect(before.json.messages).toHaveLength(3);
    const w = await cam.post(`/api/portal/${CRUMB}/messages`, { body: "Can we add cupcakes?" });
    expect(w.status).toBe(201);
    const after = await cam.get(`/api/portal/${CRUMB}/messages`);
    expect(after.json.messages.at(-1)).toMatchObject({
      fromMe: true,
      body: "Can we add cupcakes?",
    });

    const pref = await cam.get(`/api/portal/${CRUMB}/email-preferences`);
    expect(pref.json).toMatchObject({ available: true, marketing: true });
    await cam.put(`/api/portal/${CRUMB}/email-preferences`, { marketing: false });
    expect(await consentOf("cam.customer@crumbandcopper.example.com")).toBe("revoked");
    // Staff see the change on the contact, with where it came from.
    const camId = (
      await h.admin.query<{ id: string }>("SELECT id FROM contacts WHERE email = $1", [
        "cam.customer@crumbandcopper.example.com",
      ])
    ).rows[0]!.id;
    const log = await milo.get(`${WS}/contacts/${camId}/consents`);
    expect(log.json.current.emailMarketing).toBe("revoked");
    expect(log.json.history[0]).toMatchObject({ source: "portal", status: "revoked" });
  });
});
