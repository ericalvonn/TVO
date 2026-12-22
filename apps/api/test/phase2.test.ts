/**
 * Phase 2 through the HTTP API. Done when bookings land on a connected
 * calendar and a seeded event runs registration through check-in:
 *  - Proof & Batter's free consultation is booked from its website widget.
 *  - Magnolia Notary connects a calendar; bookings, moves and cancellations
 *    land on it, and busy times block slots. Reminders go out on time.
 *  - Bayou Youth's summer camp takes guardian registrations, fills, runs a
 *    waitlist, and a volunteer checks children in on the day.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, DASHBOARD, PORTAL, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let nia: B, chris: B, mina: B, sid: B, vic: B, pat: B, bea: B;

const PB = "proof-and-batter";
const MAG = "magnolia-notary";
const BAYOU = "bayou-youth";
const today = (plus: number) => new Date(Date.now() + plus * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  h = await harness();
  nia = await signedIn(h, "nia.owner@magnolianotary.example.com");
  chris = await signedIn(h, "chris.customer@magnolianotary.example.com", PORTAL);
  mina = await signedIn(h, "mina.manager@bayouyouth.example.org");
  sid = await signedIn(h, "sid.staff@bayouyouth.example.org");
  vic = await signedIn(h, "vic.volunteer@bayouyouth.example.org");
  pat = await signedIn(h, "pat.parent@bayouyouth.example.org", PORTAL);
  bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  await h.admin.query(
    `UPDATE organizations SET settings = settings || '{"widget_origins": ["https://proofandbatter.example"]}'
     WHERE slug = 'proof-and-batter'`,
  );
});
afterAll(() => h.close());

async function slots(org: string, service: string, from = 1, to = 14) {
  const r = await new Browser(h).get(
    `/api/public/orgs/${org}/booking/${service}/slots?from=${today(from)}&to=${today(to)}`,
  );
  expect(r.status).toBe(200);
  return r.json.slots as string[];
}
const runJobs = () => h.app.worker.runOnce();
const tokenFrom = (text: string) => /#token=([A-Za-z0-9_-]+)/.exec(text)?.[1];

describe("Proof & Batter's free consultation", () => {
  it("is offered on weekdays only, from its own website", async () => {
    const site = new Browser(h, "https://proofandbatter.example");
    const page = await site.get(`/api/public/orgs/${PB}/booking`);
    expect(page.status).toBe(200);
    expect(page.headers["access-control-allow-origin"]).toBe("https://proofandbatter.example");
    expect(page.json.services.map((s: { name: string }) => s.name)).toEqual([
      "Free 30-minute consultation",
    ]);
    expect(JSON.stringify(page.json)).not.toMatch(/staff|user_id|org_id/);
    const evil = await new Browser(h, "https://evil.example").get(`/api/public/orgs/${PB}/booking`);
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
    const times = await slots(PB, "free-consultation", 0, 13);
    expect(times.length).toBeGreaterThan(0);
    for (const t of times) {
      const weekday = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Chicago",
        weekday: "short",
      }).format(new Date(t));
      expect(["Mon", "Tue", "Wed", "Thu", "Fri"]).toContain(weekday);
      expect(new Date(t).getTime()).toBeGreaterThan(Date.now() + 24 * 3600_000 - 60_000);
    }
  });

  it("books a time and sends a confirmation with a calendar file and add-to-calendar links", async () => {
    const [slot] = await slots(PB, "free-consultation", 2, 13);
    h.email.clear();
    const r = await new Browser(h, "https://proofandbatter.example").post(
      `/api/public/orgs/${PB}/booking/free-consultation`,
      {
        startsAt: slot,
        firstName: "Rena",
        lastName: "Baker",
        email: "rena.baker@example.net",
        notes: "Thinking about opening a food truck.",
      },
    );
    expect(r.status).toBe(201);
    expect(r.json.appointment.service.name).toBe("Free 30-minute consultation");
    expect(r.json.links.google).toMatch(
      /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/,
    );
    expect(r.json.links.outlook).toMatch(
      /^https:\/\/outlook\.live\.com\/calendar\/0\/deeplink\/compose\?/,
    );
    expect(r.json.links.ics).toContain("BEGIN:VCALENDAR");
    const mail = h.email.lastTo("rena.baker@example.net")!;
    expect(mail.subject).toMatch(/^You're booked: Free 30-minute consultation/);
    expect(mail.attachments?.[0]?.filename).toBe("appointment.ics");
    const ics = mail.attachments![0]!.content;
    const start = new Date(slot!)
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "");
    expect(ics).toContain(`DTSTART:${start}`);
    expect(ics).toMatch(/\r\nUID:appointment-[0-9a-f-]+@proofandbatter\r\n/);
    // The manage link carries its token in the fragment, out of server logs.
    expect(mail.text).toContain(`${PORTAL}/${PB}/manage/appointment#token=`);
    expect(tokenFrom(mail.text)).toBe(r.json.manageToken);
    // The time is gone for the next visitor.
    expect(await slots(PB, "free-consultation", 2, 13)).not.toContain(slot);
  });

  it("refuses times it did not offer, explains what is missing, and keeps no SSNs", async () => {
    const [slot] = await slots(PB, "free-consultation", 2, 13);
    const b = new Browser(h, "https://proofandbatter.example");
    const odd = new Date(new Date(slot!).getTime() + 10 * 60_000).toISOString();
    const r1 = await b.post(`/api/public/orgs/${PB}/booking/free-consultation`, {
      startsAt: odd,
      firstName: "A",
      email: "a@example.net",
    });
    expect(r1.status).toBe(409);
    expect(r1.json.message).toMatch(/pick another/);
    const r2 = await b.post(`/api/public/orgs/${PB}/booking/free-consultation`, {
      startsAt: slot,
      email: "a@example.net",
    });
    expect(r2.status).toBe(422);
    const r3 = await b.post(`/api/public/orgs/${PB}/booking/free-consultation`, {
      startsAt: slot,
      firstName: "A",
      email: "a@example.net",
      notes: "My SSN is 123-45-6789",
    });
    expect(r3.status).toBe(422);
    expect(r3.json.issues[0].path).toBe("notes");
    const r4 = await new Browser(h).post(`/api/public/orgs/${MAG}/booking/mobile-notary`, {
      startsAt: (await slots(MAG, "mobile-notary", 2, 9))[0],
      firstName: "A",
      email: "a@example.net",
    });
    expect(r4.status).toBe(422);
    expect(r4.json).toMatchObject({
      error: "missing_required",
      field: "address",
      message: "Please tell us where to meet you.",
    });
  });
});

describe("Magnolia Notary's connected calendar", () => {
  let token: string;
  let slot: string;

  it("connects through the calendar's sign-in and lands existing bookings on it", async () => {
    const page = await nia.get(`/api/ws/${MAG}/booking`);
    expect(page.status).toBe(200);
    expect(page.json.calendars).toEqual([{ name: "memory", label: "Test calendar" }]);
    expect(page.json.people[0].calendar).toBeNull();
    const start = await nia.post(`/api/ws/${MAG}/calendar/memory/connect`);
    expect(start.status).toBe(200);
    const url = new URL(start.json.url);
    expect(url.origin + url.pathname).toBe(`${DASHBOARD}/api/calendar/callback`);
    // Someone else cannot finish Nia's connection with her link.
    const stolen = await bea.get(url.pathname + url.search);
    expect(stolen.status).toBe(403);
    // Change the signature's last character (to something it isn't already).
    const state = url.searchParams.get("state")!;
    const forged = state.slice(0, -1) + (state.endsWith("A") ? "B" : "A");
    const tampered = await nia.get(`${url.pathname}?code=x&state=${forged}`);
    expect(tampered.status).toBe(400);
    const back = await nia.get(url.pathname + url.search);
    expect(back.status).toBe(302);
    expect(back.headers.location).toBe(`${DASHBOARD}/w/${MAG}/booking?calendar=connected`);
    // Tokens are stored encrypted only.
    const stored = await h.admin.query("SELECT tokens_encrypted FROM calendar_connections");
    expect(stored.rows[0].tokens_encrypted).toMatch(/^v1\./);
    expect(stored.rows[0].tokens_encrypted).not.toContain("mem-access");
    await runJobs();
    const titles = [...h.calendar.events.values()].map((e) => e.title).sort();
    expect(titles).toEqual(["Loan signing: Dana Whitfield", "Mobile notary visit: Chris Customer"]);
    const after = await nia.get(`/api/ws/${MAG}/booking`);
    expect(after.json.people[0].calendar).toMatchObject({
      provider: "memory",
      status: "connected",
    });
    expect(after.json.people[0].calendar.lastSyncedAt).not.toBeNull();
  });

  it("a new booking lands on the calendar; moving and cancelling follow it", async () => {
    slot = (await slots(MAG, "mobile-notary", 6, 10))[0]!;
    h.email.clear();
    const r = await new Browser(h).post(`/api/public/orgs/${MAG}/booking/mobile-notary`, {
      startsAt: slot,
      firstName: "Omar",
      lastName: "Price",
      email: "omar.price@example.net",
      address: "88 Sample Way",
    });
    expect(r.status).toBe(201);
    token = r.json.manageToken;
    await runJobs();
    const mine = () =>
      [...h.calendar.events.entries()].find(
        ([, e]) => e.title === "Mobile notary visit: Omar Price",
      );
    expect(mine()?.[1].start.toISOString()).toBe(new Date(slot).toISOString());
    expect(mine()?.[1].location).toBe("88 Sample Way");

    const later = (await slots(MAG, "mobile-notary", 6, 10)).at(-1)!;
    const lookup = await new Browser(h, PORTAL).post("/api/public/appointments/lookup", { token });
    expect(lookup.json.appointment.canChange).toBe(true);
    const moved = await new Browser(h, PORTAL).post("/api/public/appointments/reschedule", {
      token,
      startsAt: later,
    });
    expect(moved.status).toBe(200);
    expect(h.email.lastTo("omar.price@example.net")!.subject).toMatch(/^New time:/);
    expect(h.email.lastTo("omar.price@example.net")!.attachments![0]!.content).toContain(
      "SEQUENCE:1",
    );
    await runJobs();
    expect(mine()?.[1].start.toISOString()).toBe(new Date(later).toISOString());
    expect(h.calendar.events.size).toBe(3);

    const cancelled = await new Browser(h, PORTAL).post("/api/public/appointments/cancel", {
      token,
      reason: "Signed early",
    });
    expect(cancelled.json.appointment.status).toBe("cancelled");
    expect(h.email.lastTo("omar.price@example.net")!.subject).toMatch(/^Cancelled:/);
    await runJobs();
    expect(mine()).toBeUndefined();
    expect(h.calendar.events.size).toBe(2);
    expect(
      (await new Browser(h, PORTAL).post("/api/public/appointments/cancel", { token })).status,
    ).toBe(409);
  });

  it("busy times on the calendar block slots after a sync", async () => {
    let day = 6;
    let before = await slots(MAG, "mobile-notary", day, day);
    while (before.length <= 3 && day < 11) before = await slots(MAG, "mobile-notary", ++day, day);
    expect(before.length).toBeGreaterThan(3);
    h.calendar.busy = [
      { start: new Date(before[1]!), end: new Date(new Date(before[1]!).getTime() + 3600_000) },
    ];
    await h.admin.query(
      "UPDATE calendar_connections SET last_synced_at = now() - interval '1 hour'",
    );
    await runJobs();
    const after = await slots(MAG, "mobile-notary", day, day);
    expect(after).not.toContain(before[1]);
    expect(after).toContain(before.at(-1));
  });

  it("refused tokens mark the calendar for reconnecting instead of retrying forever", async () => {
    const { CalendarError } = await import("@pb/providers");
    h.calendar.failNext = new CalendarError(401, "invalid_grant");
    await h.admin.query(
      "UPDATE calendar_connections SET last_synced_at = now() - interval '1 hour'",
    );
    await runJobs();
    const page = await nia.get(`/api/ws/${MAG}/booking`);
    expect(page.json.people[0].calendar.status).toBe("error");
    expect(page.json.people[0].calendar.lastError).toMatch(/reconnect/i);
    const failed = await h.admin.query(
      "SELECT 1 FROM jobs WHERE kind = 'calendar.sync' AND done_at IS NULL AND failed_at IS NULL",
    );
    expect(failed.rows).toHaveLength(0);
  });

  it("sends reminders when they are due, and none for cancelled appointments", async () => {
    const book = async (firstName: string, email: string, address: string) => {
      const [startsAt] = await slots(MAG, "mobile-notary", 3, 5);
      return new Browser(h).post(`/api/public/orgs/${MAG}/booking/mobile-notary`, {
        startsAt,
        firstName,
        email,
        address,
      });
    };
    const one = await book("Kim", "kim@example.net", "1 A St");
    const two = await book("Lou", "lou@example.net", "2 B St");
    expect(one.status).toBe(201);
    expect(two.status).toBe(201);
    await new Browser(h, PORTAL).post("/api/public/appointments/cancel", {
      token: two.json.manageToken,
    });
    h.email.clear();
    await h.admin.query(
      "UPDATE jobs SET run_at = now() - interval '1 second' WHERE kind = 'appointment.reminder' AND done_at IS NULL",
    );
    await runJobs();
    const kim = h.email.outbox.filter((m) => m.to === "kim@example.net");
    expect(kim.map((m) => m.subject.split(":")[0])).toEqual(["Reminder", "Reminder"]);
    expect(tokenFrom(kim[0]!.text)).toBe(one.json.manageToken);
    expect(h.email.outbox.filter((m) => m.to === "lou@example.net")).toHaveLength(0);
  });

  it("the owner sees the schedule and books on a client's behalf; other orgs see nothing", async () => {
    const list = await nia.get(`/api/ws/${MAG}/appointments?from=${today(-30)}&to=${today(40)}`);
    expect(list.status).toBe(200);
    expect(list.json.appointments.length).toBeGreaterThanOrEqual(5);
    const chrisAppt = list.json.appointments.find(
      (a: { contact: { name: string } }) => a.contact?.name === "Chris Customer",
    );
    expect(chrisAppt.onCalendar).toBe(true);
    expect((await bea.get(`/api/ws/${MAG}/appointments`)).status).toBe(404);
    const [slot] = await slots(MAG, "loan-signing", 8, 12);
    const made = await nia.post(`/api/ws/${MAG}/appointments`, {
      service: "loan-signing",
      startsAt: slot,
      contactId: chrisAppt.contact.id,
      address: "Title office",
    });
    expect(made.status).toBe(201);
    const outcome = await nia.post(`/api/ws/${MAG}/appointments/${chrisAppt.id}/outcome`, {
      status: "completed",
    });
    expect(outcome.status).toBe(409);
  });

  it("a member sees and cancels only their own appointments in the portal", async () => {
    const r = await chris.get(`/api/portal/${MAG}/appointments`);
    expect(r.status).toBe(200);
    expect(r.json.appointments.length).toBeGreaterThanOrEqual(2);
    const upcoming = r.json.appointments.find(
      (a: { upcoming: boolean; service: { slug: string } }) =>
        a.upcoming && a.service.slug === "mobile-notary",
    );
    const c = await chris.post(`/api/portal/${MAG}/appointments/${upcoming.id}/cancel`, {
      reason: "",
    });
    expect(c.status).toBe(200);
    expect(c.json.appointment.status).toBe("cancelled");
    const dana = (
      await nia.get(`/api/ws/${MAG}/appointments?from=${today(-30)}&to=${today(40)}`)
    ).json.appointments.find(
      (a: { contact: { name: string }; status: string }) =>
        a.contact?.name === "Dana Whitfield" && a.status === "booked",
    );
    expect((await chris.post(`/api/portal/${MAG}/appointments/${dana.id}/cancel`, {})).status).toBe(
      404,
    );
  });

  it("owners edit services and hours; a plan without booking turns it all off", async () => {
    const svc = await nia.put(`/api/ws/${MAG}/services/apostille`, {
      name: "Apostille help",
      durationMinutes: 45,
      locationType: "phone",
      travelMinutes: 10,
      staff: [nia.me.user.id],
    });
    expect(svc.status).toBe(422);
    const ok = await nia.put(`/api/ws/${MAG}/services/apostille`, {
      name: "Apostille help",
      durationMinutes: 45,
      locationType: "phone",
      staff: [nia.me.user.id],
    });
    expect(ok.status).toBe(200);
    const hours = await nia.put(`/api/ws/${MAG}/hours/${nia.me.user.id}`, {
      hours: [{ weekday: 1, start: "09:00", end: "12:00" }],
    });
    expect(hours.status).toBe(200);
    expect(
      (await nia.put(`/api/ws/${MAG}/booking/settings`, { reminderMinutes: [2880, 60] })).status,
    ).toBe(200);
    const page = await nia.get(`/api/ws/${MAG}/booking`);
    expect(page.json.reminderMinutes).toEqual([2880, 60]);
    expect(page.json.services.map((s: { slug: string }) => s.slug)).toContain("apostille");

    await h.admin.query(
      `UPDATE organizations SET module_overrides = '{"booking": false}' WHERE slug = $1`,
      [MAG],
    );
    try {
      expect((await new Browser(h).get(`/api/public/orgs/${MAG}/booking`)).status).toBe(404);
      const off = await nia.get(`/api/ws/${MAG}/booking`);
      expect(off.status).toBe(403);
      expect(off.json.error).toBe("module_off");
    } finally {
      await h.admin.query(`UPDATE organizations SET module_overrides = '{}' WHERE slug = $1`, [
        MAG,
      ]);
    }
  });
});

describe("Bayou Youth summer camp: registration through check-in", () => {
  const CAMP = `/api/public/orgs/${BAYOU}/events/summer-day-camp`;
  let waitToken: string;

  it("is listed with the spots left, and asks only what a youth event needs", async () => {
    const list = await new Browser(h).get(`/api/public/orgs/${BAYOU}/events`);
    expect(list.status).toBe(200);
    const camp = list.json.events.find((e: { slug: string }) => e.slug === "summer-day-camp");
    expect(camp).toMatchObject({
      audience: "youth",
      capacity: 3,
      spotsLeft: 1,
      minAge: 6,
      maxAge: 12,
      open: true,
    });
    const one = await new Browser(h).get(CAMP);
    expect(one.json.event).toMatchObject({ collectMedicalNotes: true, collectPickup: true });
  });

  it("a guardian registers two children; the camp is full so the family waits together", async () => {
    h.email.clear();
    const r = await new Browser(h).post(`${CAMP}/registrations`, {
      registrant: {
        firstName: "Gabe",
        lastName: "Rivera",
        email: "gabe.rivera@example.net",
        phone: "713-555-0123",
      },
      participants: [
        { firstName: "Lena", ageOrGrade: "7", medicalNotes: "Asthma inhaler in the front pocket" },
        { firstName: "Max", ageOrGrade: "2nd grade" },
      ],
      pickup: { name: "Gabe Rivera", phone: "713-555-0123" },
      guardianConfirmed: true,
    });
    expect(r.status).toBe(201);
    expect(r.json.registration.status).toBe("waitlisted");
    expect(r.json.links).toBeNull();
    waitToken = r.json.manageToken;
    expect(h.email.lastTo("gabe.rivera@example.net")!.subject).toMatch(/^You're on the waitlist/);
    // A guardian must confirm; a child's SSN is refused.
    const bad = await new Browser(h).post(`${CAMP}/registrations`, {
      registrant: { firstName: "No", email: "no@example.net" },
      participants: [{ firstName: "Zed", ageOrGrade: "9" }],
      pickup: { name: "No", phone: "713-555-0000" },
    });
    expect(bad.status).toBe(422);
    expect(bad.json.message).toMatch(/parent or legal guardian/);
    const ssn = await new Browser(h).post(`${CAMP}/registrations`, {
      registrant: { firstName: "No", email: "no@example.net" },
      participants: [{ firstName: "Zed", ageOrGrade: "9", medicalNotes: "SSN 123-45-6789" }],
      pickup: { name: "No", phone: "713-555-0000" },
      guardianConfirmed: true,
    });
    expect(ssn.status).toBe(422);
  });

  it("when Pat cancels in the portal, the waiting family moves up and is told", async () => {
    const mine = await pat.get(`/api/portal/${BAYOU}/registrations`);
    expect(mine.status).toBe(200);
    expect(mine.json.registrations).toHaveLength(1);
    expect(mine.json.registrations[0].participants.map((p: { name: string }) => p.name)).toEqual([
      "Jamie Parent",
    ]);
    h.email.clear();
    const c = await pat.post(
      `/api/portal/${BAYOU}/registrations/${mine.json.registrations[0].id}/cancel`,
      {},
    );
    expect(c.status).toBe(200);
    expect(h.email.lastTo("pat.parent@bayouyouth.example.org")!.subject).toMatch(/^Cancelled:/);
    await runJobs();
    const told = h.email.lastTo("gabe.rivera@example.net")!;
    expect(told.subject).toMatch(/^A spot opened up/);
    expect(told.attachments![0]!.filename).toBe("event.ics");
    const now = await new Browser(h, PORTAL).post("/api/public/registrations/lookup", {
      token: waitToken,
    });
    expect(now.json.registration.status).toBe("confirmed");
    // Pat re-registers Jamie from the portal: full now, so Jamie waits.
    const again = await pat.post(`/api/portal/${BAYOU}/events/summer-day-camp/registrations`, {
      participants: [{ firstName: "Jamie", ageOrGrade: "8", medicalNotes: "Peanut allergy" }],
      pickup: { name: "Pat Parent", phone: "713-555-0101" },
      guardianConfirmed: true,
    });
    expect(again.status).toBe(201);
    expect(again.json.registration.status).toBe("waitlisted");
  });

  it("everyone who works there sees the event list with spots filled", async () => {
    for (const b of [vic, sid, mina]) {
      const r = await b.get(`/api/ws/${BAYOU}/events`);
      expect(r.status).toBe(200);
      const camp = r.json.events.find((e: { slug: string }) => e.slug === "summer-day-camp");
      expect(camp).toMatchObject({ capacity: 3, spotsLeft: 0, status: "published", past: false });
      expect(r.json.manage).toBe(b === mina);
    }
    expect((await bea.get(`/api/ws/${BAYOU}/events`)).status).toBe(404);
    expect((await pat.get(`/api/ws/${BAYOU}/events`)).status).toBe(404);
  });

  it("only managers edit the event; staff and volunteers cannot", async () => {
    const current = await mina.get(`/api/ws/${BAYOU}/events/summer-day-camp`);
    expect(current.status).toBe(200);
    const body = { ...current.json.event, capacity: 3 };
    for (const k of ["id", "slug"]) delete body[k];
    expect((await vic.put(`/api/ws/${BAYOU}/events/summer-day-camp`, body)).status).toBe(403);
    expect((await sid.put(`/api/ws/${BAYOU}/events/summer-day-camp`, body)).status).toBe(403);
    expect(
      (await mina.put(`/api/ws/${BAYOU}/events/summer-day-camp`, { ...body, maxAge: 19 })).status,
    ).toBe(422);
    expect((await mina.put(`/api/ws/${BAYOU}/events/summer-day-camp`, body)).status).toBe(200);
    expect((await bea.get(`/api/ws/${BAYOU}/events`)).status).toBe(404);
  });

  it("a volunteer opens the roster on a tablet and checks children in", async () => {
    const roster = await vic.get(`/api/ws/${BAYOU}/events/summer-day-camp/roster`);
    expect(roster.status).toBe(200);
    const confirmed = roster.json.participants.filter(
      (p: { status: string }) => p.status === "confirmed",
    );
    expect(confirmed.map((p: { firstName: string }) => p.firstName).sort()).toEqual([
      "Avery",
      "Lena",
      "Max",
    ]);
    const lena = confirmed.find((p: { firstName: string }) => p.firstName === "Lena");
    expect(lena).toMatchObject({
      medicalNotes: "Asthma inhaler in the front pocket",
      pickupName: "Gabe Rivera",
      ageOrGrade: "7",
    });
    const inn = await vic.post(`/api/ws/${BAYOU}/participants/${lena.id}/check-in`, {
      checkedIn: true,
    });
    expect(inn.status).toBe(200);
    expect(inn.json.checkedInAt).not.toBeNull();
    const waiting = roster.json.participants.find(
      (p: { status: string }) => p.status === "waitlisted",
    );
    const no = await vic.post(`/api/ws/${BAYOU}/participants/${waiting.id}/check-in`, {
      checkedIn: true,
    });
    expect(no.status).toBe(409);
    expect(no.json.message).toMatch(/confirmed/);
    expect((await pat.get(`/api/ws/${BAYOU}/events/summer-day-camp/roster`)).status).toBe(404);
    expect(
      (await bea.post(`/api/ws/${BAYOU}/participants/${lena.id}/check-in`, { checkedIn: true }))
        .status,
    ).toBe(404);
    const audits = await h.admin.query(
      "SELECT count(*)::int AS n FROM audit_log WHERE action = 'event.roster_viewed'",
    );
    expect(audits.rows[0].n).toBeGreaterThanOrEqual(1);
    // Attendance is on record.
    const att = await h.admin.query("SELECT checked_in_by FROM event_participants WHERE id = $1", [
      lena.id,
    ]);
    expect(att.rows[0].checked_in_by).toBe(vic.me.user.id);
  });
});

describe("Embeddable widgets", () => {
  it("serves the booking and events scripts to any website", async () => {
    for (const name of ["booking", "events"]) {
      const r = await new Browser(h, "https://anysite.example").get(`/widgets/${name}.js`);
      expect(r.status).toBe(200);
      expect(r.headers["content-type"]).toMatch(/javascript/);
      expect(r.headers["access-control-allow-origin"]).toBe("*");
      expect(r.body.toString()).toContain(`data-pb-${name}`);
    }
  });
});
