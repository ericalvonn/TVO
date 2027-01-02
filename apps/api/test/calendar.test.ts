/**
 * The workspace calendar, and texting a group about something they signed up for.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import freshDatabase from "./global-setup.js";
import { Browser, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
let nia: Browser, olivia: Browser, sam: Browser, maria: Browser, bea: Browser;
const MAG = "magnolia-notary";
const NS = "northside-neighbors";
const day = (offset = 0) =>
  new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", {
    timeZone: "America/Chicago",
  });

beforeAll(async () => {
  await freshDatabase();
  h = await harness();
  nia = await signedIn(h, "nia.owner@magnolianotary.example.com");
  olivia = await signedIn(h, "olivia.owner@northside.example.org");
  sam = await signedIn(h, "sam.staff@northside.example.org");
  maria = await signedIn(h, "maria.member@northside.example.org");
  bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  await h.admin.query(
    `UPDATE sms_registrations r SET
       quiet_start = (now() AT TIME ZONE 'America/Chicago' + interval '2 hours')::time,
       quiet_end = (now() AT TIME ZONE 'America/Chicago' + interval '3 hours')::time`,
  );
});
afterAll(async () => {
  await h.close();
  await freshDatabase();
});

type Item = { id: string; kind: string; title: string; date: string; canEdit: boolean };
const feed = async (b: Browser, org: string, from = day(-30), to = day(60)) =>
  b.get(`/api/orgs/${org}/calendar?from=${from}&to=${to}`);

describe("the calendar", () => {
  it("puts appointments, events, due work and the team's own entries together", async () => {
    const mag = await feed(nia, MAG);
    expect(mag.status).toBe(200);
    expect(mag.json.items.map((i: Item) => i.kind)).toContain("appointment");
    const ns = await feed(olivia, NS);
    expect(new Set(ns.json.items.map((i: Item) => i.kind))).toContain("due");
    const dates = ns.json.items.map((i: Item) => i.date);
    expect(dates).toEqual([...dates].sort());
    expect((await feed(olivia, NS, day(0), day(200))).status).toBe(422);
    expect((await feed(bea, NS)).status).toBe(404);
  });

  it("lets owners, managers and staff add entries, and staff change only their own", async () => {
    const path = `/api/orgs/${NS}/calendar`;
    const bill = { kind: "bill", title: "Rent", date: day(3) };
    const mine = await olivia.post(path, bill);
    expect(mine.status).toBe(201);
    const sams = await sam.post(path, {
      kind: "other",
      title: "Van inspection",
      date: day(4),
      start: "09:00",
      end: "10:00",
    });
    expect(sams.status).toBe(201);
    expect((await maria.post(path, bill)).status).toBeGreaterThanOrEqual(403);
    const back = await sam.post(path, {
      kind: "other",
      title: "x",
      date: day(4),
      start: "10:00",
      end: "09:00",
    });
    expect(back.status).toBe(422);

    const seen = (await feed(sam, NS)).json.items as Item[];
    expect(seen.find((i) => i.id === mine.json.id)).toMatchObject({
      title: "Rent",
      canEdit: false,
    });
    expect(seen.find((i) => i.id === sams.json.id)).toMatchObject({
      start: "09:00",
      end: "10:00",
      canEdit: true,
    });
    expect((await sam.put(`${path}/${mine.json.id}`, bill)).status).toBe(404);
    expect((await sam.del(`${path}/${mine.json.id}`)).status).toBe(404);
    expect((await sam.put(`${path}/${sams.json.id}`, { ...bill, title: "Van" })).status).toBe(200);
    expect((await olivia.del(`${path}/${sams.json.id}`)).status).toBe(200);
    expect((await bea.del(`/api/orgs/crumb-and-copper/calendar/${mine.json.id}`)).status).toBe(404);
  });
});

describe("texting a group", () => {
  const path = `/api/ws/${MAG}/texting/groups`;
  it("reaches only people with an appointment that day who said yes, once", async () => {
    // Give everyone with a coming appointment a clear answer: the first says yes, the rest haven't.
    const contacts = await h.admin.query(
      `SELECT DISTINCT a.contact_id, c.org_id FROM appointments a JOIN contacts c ON c.id = a.contact_id
        JOIN organizations o ON o.id = a.org_id
        WHERE o.slug = $1 AND a.status = 'booked' AND a.starts_at BETWEEN now() AND now() + interval '14 days'`,
      [MAG],
    );
    expect(contacts.rowCount).toBeGreaterThan(0);
    for (const c of contacts.rows)
      await h.admin.query(
        `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, address)
         VALUES ($1, $2, 'sms', 'service', 'granted', 'Text me', 'booking', '+17135550188')`,
        [c.org_id, c.contact_id],
      );
    const list = await nia.get(path);
    expect(list.status).toBe(200);
    const g = list.json.groups.find((x: { kind: string }) => x.kind === "day");
    expect(g.reachable).toBeGreaterThan(0);
    expect(g.reachable).toBeLessThanOrEqual(g.people);

    const body = "We're running 20 minutes late today. Thanks for your patience.";
    expect((await nia.post(path, { group: g.key, body, people: g.reachable + 1 })).json.error).toBe(
      "group_changed",
    );
    const sent = await nia.post(path, { group: g.key, body, people: g.reachable });
    expect(sent.status).toBe(201);
    expect(sent.json.sent).toBe(g.reachable);
    const again = await nia.post(path, { group: g.key, body, people: g.reachable });
    expect(again.json.error).toBe("group_already_texted");
    const queued = await h.admin.query(
      "SELECT 1 FROM messages WHERE channel = 'sms' AND body_text = $1",
      [body],
    );
    expect(queued.rowCount).toBe(g.reachable);
  });

  it("is for owners and managers, and only when texting is ready", async () => {
    expect((await sam.get(`/api/ws/${NS}/texting/groups`)).status).toBe(403);
    expect((await nia.post(path, { group: "everyone", body: "Sale!", people: 1 })).status).toBe(
      422,
    );
    expect((await nia.post(path, { group: `day:${day(400)}`, body: "x", people: 1 })).status).toBe(
      404,
    );
  });
});
