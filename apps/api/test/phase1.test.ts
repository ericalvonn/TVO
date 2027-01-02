/**
 * Phase 1 through the HTTP API: the seeded nonprofit (Northside, ACTS-like)
 * runs requests end to end, and members see their status in the portal.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, PORTAL, harness, signedIn, type Harness } from "./harness.js";
import { zipEntries } from "./unzip.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let studio: B, owner: B, manager: B, staff: B, volunteer: B, member: B, otherOwner: B;

const SLUG = "northside-neighbors";
const A = `/api/orgs/${SLUG}`;
const PUBLIC = `/api/public/orgs/${SLUG}/forms/request-help`;
const answers = {
  first_name: "Tess",
  last_name: "Tester",
  email: "tess.tester@example.net",
  need: "Food",
  details: "We need a pantry box this week.",
  email_ok: true,
};

beforeAll(async () => {
  h = await harness();
  studio = await signedIn(h, "avery.admin@proofandbatter.example");
  owner = await signedIn(h, "olivia.owner@northside.example.org");
  manager = await signedIn(h, "marcus.manager@northside.example.org");
  staff = await signedIn(h, "sam.staff@northside.example.org");
  volunteer = await signedIn(h, "val.volunteer@northside.example.org");
  member = await signedIn(h, "maria.member@northside.example.org", PORTAL);
  otherOwner = await signedIn(h, "bea.owner@crumbandcopper.example.com");
});
afterAll(() => h.close());

describe("the public request form", () => {
  it("shows the form, with no internal settings", async () => {
    const r = await new Browser(h, "https://northside.example.org").get(PUBLIC);
    expect(r.status).toBe(200);
    expect(r.json.form.title).toBe("Request help");
    expect(r.json.form.submitLabel).toBe("Send my request");
    expect(r.json.org.name).toBe("Northside Neighbors Alliance");
    const keys = JSON.stringify(r.json);
    for (const internal of ["maps_to", "mapsTo", "org_id", "pipeline", "contact_type"])
      expect(keys).not.toContain(internal);
  });

  it("allows embedding from the organization's own website only", async () => {
    const ok = await new Browser(h, "https://northside.example.org").request(
      "OPTIONS",
      `${PUBLIC}/submissions`,
    );
    expect(ok.headers["access-control-allow-origin"]).toBe("https://northside.example.org");
    const other = await new Browser(h, "https://evil.example").request(
      "OPTIONS",
      `${PUBLIC}/submissions`,
    );
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
    const crumb = await new Browser(h, "https://northside.example.org").request(
      "OPTIONS",
      "/api/public/orgs/crumb-and-copper/forms/order-inquiry/submissions",
    );
    expect(crumb.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("takes a request: reference number, confirmation email, no portal account", async () => {
    h.email.clear();
    const r = await new Browser(h, "https://northside.example.org").post(`${PUBLIC}/submissions`, {
      answers,
    });
    expect(r.status).toBe(201);
    expect(r.json.reference).toMatch(/^R-\d+$/);
    const mail = h.email.lastTo("tess.tester@example.net");
    expect(mail?.subject).toBe("Northside Neighbors Alliance received your request");
    expect(mail?.text).toContain(r.json.reference);
    expect(mail?.text).not.toContain("pantry box"); // never repeats what they wrote
    const u = await h.admin.query("SELECT 1 FROM users WHERE email = 'tess.tester@example.net'");
    expect(u.rowCount).toBe(0);
    const list = await owner.get(`${A}/items?q=${r.json.reference}`);
    expect(list.json[0]).toMatchObject({
      title: "Food",
      stageName: "Submitted",
      contact: { name: "Tess Tester" },
    });
  });

  it("refuses Social Security and card numbers in free text, and says why", async () => {
    for (const details of ["My SSN is 123-45-6789", "Card 4111 1111 1111 1111 please"]) {
      const r = await new Browser(h).post(`${PUBLIC}/submissions`, {
        answers: { ...answers, details },
      });
      expect(r.status).toBe(422);
      expect(r.json.issues[0]).toMatchObject({
        path: "details",
        message: expect.stringContaining("Social Security"),
      });
    }
    // A phone number is fine.
    expect(
      (
        await new Browser(h).post(`${PUBLIC}/submissions`, {
          answers: { ...answers, details: "Call 713-555-0101" },
        })
      ).status,
    ).toBe(201);
  });

  it("checks answers against the form", async () => {
    const bad = await new Browser(h).post(`${PUBLIC}/submissions`, {
      answers: { ...answers, need: "Free money", email: "nope", extra: 1 },
    });
    expect(bad.status).toBe(422);
    const paths = bad.json.issues.map((i: { path: string }) => i.path).sort();
    expect(paths).toEqual(["email", "extra", "need"]);
    const missing = await new Browser(h).post(`${PUBLIC}/submissions`, {
      answers: { first_name: "X" },
    });
    expect(missing.status).toBe(422);
  });

  it("thanks bots that fill the honeypot and keeps nothing", async () => {
    const before = await h.admin.query("SELECT count(*)::int AS n FROM submissions");
    const r = await new Browser(h).post(`${PUBLIC}/submissions`, {
      answers,
      website: "http://spam.example",
    });
    expect(r.status).toBe(201);
    expect(r.json.reference).toBeNull();
    const after = await h.admin.query("SELECT count(*)::int AS n FROM submissions");
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("limits how often one visitor can send it", async () => {
    const b = new Browser(h);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++)
      codes.push(
        (
          await b.post(`${PUBLIC}/submissions`, {
            answers: { ...answers, email: `t${i}@example.net` },
          })
        ).status,
      );
    expect(codes.slice(0, 10).every((c) => c === 201)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it("draft and unknown forms are not found", async () => {
    expect((await new Browser(h).get(`/api/public/orgs/${SLUG}/forms/nope`)).status).toBe(404);
    expect(
      (await new Browser(h).get(`/api/public/orgs/crumb-and-copper/forms/request-help`)).status,
    ).toBe(404);
  });

  it("serves the embeddable widget", async () => {
    const r = await new Browser(h).get("/widgets/request.js");
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toContain("javascript");
    expect(r.body.toString()).toContain("data-pb-request");
  });
});

describe("contacts and cases in the workspace", () => {
  it("staff see only their assigned contacts; members and outsiders see none", async () => {
    const r = await staff.get(`${A}/contacts`);
    expect(r.json.contacts.map((c: { name: string }) => c.name).sort()).toEqual([
      "James Carter",
      "Maria Member",
    ]);
    expect((await member.get(`${A}/contacts`)).status).toBe(404);
    expect((await otherOwner.get(`${A}/contacts`)).status).toBe(404);
    expect((await studio.get(`${A}/contacts`)).json).toMatchObject({ error: "support_required" });
  });

  it("owners search, filter by tag and use saved segments", async () => {
    const search = await owner.get(`${A}/contacts?q=rosa`);
    expect(search.json.total).toBe(2);
    const tags = await owner.get(`${A}/tags`);
    const spanish = tags.json.find((t: { name: string }) => t.name === "Spanish speaker").id;
    expect((await owner.get(`${A}/contacts?tag=${spanish}`)).json.total).toBe(2);
    const seg = (await owner.get(`${A}/segments`)).json.find(
      (g: { name: string }) => g.name === "Seniors who speak Spanish",
    );
    expect(
      (await owner.get(`${A}/contacts?segment=${seg.id}`)).json.contacts.map(
        (c: { name: string }) => c.name,
      ),
    ).toEqual(["Rosa Delgado"]);
    const phone = await owner.get(`${A}/contacts?q=555-0144`);
    expect(phone.json.contacts[0].name).toBe("James Carter");
  });

  it("a contact record shows the timeline, consent and duplicates", async () => {
    const maria = (await owner.get(`${A}/contacts?q=maria`)).json.contacts[0];
    const r = await owner.get(`${A}/contacts/${maria.id}`);
    expect(r.json.consent.email).toMatchObject({ granted: true });
    expect(r.json.consent.sms).toMatchObject({ granted: false });
    expect(r.json.contact.hasPortalAccess).toBe(true);
    expect(r.json.items.length).toBeGreaterThanOrEqual(2);
    expect(r.json.timeline.some((a: { sensitive: boolean }) => a.sensitive)).toBe(true);
    // Viewing sensitive notes is audited.
    const audit = await h.admin.query(
      "SELECT 1 FROM audit_log WHERE action = 'contact.sensitive_viewed' AND target_id = $1",
      [maria.id],
    );
    expect(audit.rowCount).toBeGreaterThan(0);
    const rosa = (await owner.get(`${A}/contacts?q=rosa`)).json.contacts[0];
    expect((await owner.get(`${A}/contacts/${rosa.id}`)).json.duplicates.length).toBe(1);
  });

  it("staff move their cases and the member is emailed the status, with a portal link", async () => {
    const pipelines = (await staff.get(`${A}/pipelines`)).json;
    const inProgress = pipelines[0].stages.find(
      (st: { key: string }) => st.key === "in_progress",
    ).id;
    h.email.clear();
    const r = await staff.patch(`${A}/items/R-1`, { stageId: inProgress });
    expect(r.json).toMatchObject({ updated: true, emailed: true });
    const mail = h.email.lastTo("maria.member@northside.example.org");
    expect(mail?.subject).toContain("in progress");
    expect(mail?.text).toContain(`${PORTAL}/${SLUG}`);
    expect(mail?.text).not.toContain("job loss");
    // Not their case: hidden.
    expect((await staff.patch(`${A}/items/R-3`, { title: "x" })).status).toBe(404);
    // Volunteers can't move cases, only add internal notes.
    expect((await volunteer.patch(`${A}/items/R-4`, { stageId: inProgress })).status).toBe(403);
    expect((await volunteer.post(`${A}/items/R-4/notes`, { body: "Bought lumber." })).status).toBe(
      201,
    );
    expect(
      (await volunteer.post(`${A}/items/R-4/notes`, { body: "Hi!", visibility: "shared" })).status,
    ).toBe(403);
  });

  it("staff can't see contacts, items or details they are not assigned", async () => {
    const all = await staff.get(`${A}/items?status=all`);
    expect(all.json.map((i: { ref: string }) => i.ref).sort()).toEqual(["R-1", "R-2"]);
    expect((await staff.get(`${A}/items/R-4`)).status).toBe(404);
  });

  it("owners invite a contact to the portal; staff cannot", async () => {
    const james = (await owner.get(`${A}/contacts?q=james`)).json.contacts[0];
    expect((await staff.post(`${A}/contacts/${james.id}/portal-invite`)).status).toBe(403);
    h.email.clear();
    expect((await owner.post(`${A}/contacts/${james.id}/portal-invite`)).json).toEqual({
      invited: true,
    });
    const mail = h.email.lastTo("james.carter@example.net");
    expect(mail?.text).toContain(`${PORTAL}/${SLUG}/sign-in`);
  });

  it("owners merge duplicates", async () => {
    const dupes = (await owner.get(`${A}/duplicates`)).json;
    const pair = dupes.find((d: { a: { name: string } }) => d.a.name === "Rosa Delgado");
    const keep = pair.a.email ? pair.a : pair.b;
    const other = pair.a.email ? pair.b : pair.a;
    expect((await staff.post(`${A}/contacts/${keep.id}/merge`, { mergeId: other.id })).status).toBe(
      403,
    );
    expect(
      (await owner.post(`${A}/contacts/${keep.id}/merge`, { mergeId: other.id })).json,
    ).toEqual({ merged: true });
    expect((await owner.get(`${A}/contacts?q=rosa`)).json.total).toBe(1);
  });

  it("finds duplicates by phone however it's written, and by name; not a short number", async () => {
    const make = (firstName: string, lastName: string, phone: string) =>
      owner.post(`${A}/contacts`, { firstName, lastName, phone }).then((r) => r.json.id as string);
    const p1 = await make("Dupe", "Phoneone", "(713) 555-0142");
    const p2 = await make("Other", "Phonetwo", "713.555.0142");
    const n1 = await make("Twin", "Namesake", "");
    const n2 = await make("twin", "NAMESAKE", "");
    const s1 = await make("Short", "Numberone", "555");
    const s2 = await make("Short", "Numbertwo", "5-5-5");
    const dupes = (await owner.get(`${A}/duplicates`)).json as {
      a: { id: string };
      b: { id: string };
      reason: string;
    }[];
    const find = (x: string, y: string) =>
      dupes.find((d) => [d.a.id, d.b.id].sort().join() === [x, y].sort().join());
    expect(find(p1, p2)?.reason).toBe("same phone");
    expect(find(n1, n2)?.reason).toBe("same name");
    expect(find(s1, s2)).toBeUndefined();
    await h.admin.query("DELETE FROM contacts WHERE id = ANY($1::uuid[])", [
      [p1, p2, n1, n2, s1, s2],
    ]);
  });
});

describe("files", () => {
  it("members download files shared with them through a short-lived signed link", async () => {
    const up = await owner.upload(
      `${A}/files?item=R-1&name=Pantry%20schedule.txt&visibility=shared`,
      "Thursdays 3-5pm",
      "text/plain",
    );
    expect(up.status).toBe(201);
    await owner.upload(`${A}/files?item=R-1&name=internal.txt`, "internal only", "text/plain");
    const detail = await member.get(`/api/portal/${SLUG}/requests/R-1`);
    expect(detail.json.files.map((f: { filename: string }) => f.filename)).toEqual([
      "Pantry schedule.txt",
    ]);
    const link = await member.get(`/api/portal/${SLUG}/files/${up.json.id}/link`);
    const dl = await new Browser(h).get(link.json.url);
    expect(dl.status).toBe(200);
    expect(dl.body.toString()).toBe("Thursdays 3-5pm");
    // Tampering with the link fails.
    expect(
      (await new Browser(h).get(link.json.url.replace(/sig=[0-9a-f]{4}/, "sig=0000"))).status,
    ).toBe(403);
    // Someone who can't see the file can't get a link.
    expect((await volunteer.get(`${A}/files/${up.json.id}/link`)).status).toBe(404);
  });
});

describe("the member portal", () => {
  it("lists the member's own requests with plain-language status", async () => {
    const r = await member.get(`/api/portal/${SLUG}/home`);
    expect(r.status).toBe(200);
    expect(r.json.people.map((p: { name: string }) => p.name)).toEqual(["Maria Member"]);
    const refs = r.json.requests.map((x: { ref: string }) => x.ref);
    expect(refs).toContain("R-1");
    expect(refs).toContain("R-5");
    expect(refs).not.toContain("R-2");
    expect(r.json.requests.find((x: { ref: string }) => x.ref === "R-1").status).toBe(
      "In progress",
    );
    expect(r.json.forms.map((f: { slug: string }) => f.slug)).toEqual(["request-help"]);
  });

  it("shows shared updates only: no internal or sensitive notes, no internal fields", async () => {
    const r = await member.get(`/api/portal/${SLUG}/requests/R-1`);
    const text = JSON.stringify(r.json);
    expect(text).toContain("Thursday's delivery route");
    expect(text).not.toContain("job loss");
    expect(text).not.toContain("senior box");
    for (const k of ["description", "assigned", "priority", "customFields", "value"])
      expect(Object.keys(r.json.request)).not.toContain(k);
    expect((await member.get(`/api/portal/${SLUG}/requests/R-2`)).status).toBe(404);
  });

  it("workspace people are not portal members", async () => {
    expect((await staff.get(`/api/portal/${SLUG}/home`)).status).toBe(404);
  });

  it("a member sends a new request from the portal and sees it straight away", async () => {
    const r = await member.post(`/api/portal/${SLUG}/forms/request-help`, {
      answers: {
        ...answers,
        first_name: "Maria",
        last_name: "Member",
        email: "maria.member@northside.example.org",
        need: "Transportation",
      },
    });
    expect(r.status).toBe(201);
    const home = await member.get(`/api/portal/${SLUG}/home`);
    expect(home.json.requests[0]).toMatchObject({ ref: r.json.reference, status: "Received" });
    // The portal's menu shows what the plan includes.
    expect(Object.keys(home.json.areas).sort()).toEqual([
      "booking",
      "donations",
      "events",
      "invoices",
    ]);
  });
});

describe("operating profile and briefing", () => {
  it("owners answer one question at a time; the answers set the workspace labels", async () => {
    const bea = otherOwner;
    const slug = "/api/orgs/crumb-and-copper";
    const p = await bea.get(`${slug}/profile`);
    expect(p.json.next).toBe("mission");
    const values: Record<string, unknown> = {
      mission: "Small-batch cakes and breads.",
      audience: ["individuals", "businesses"],
      contact_label: "Customers",
      item_label: "Orders",
      channels: ["email", "social"],
      time_sinks: ["answering_requests", "payments"],
      serves_minors: "no",
      financial_info: "no",
      team_size: "2_5",
      first_win: "Answer order questions faster.",
    };
    let last;
    for (const q of p.json.questions)
      last = await bea.put(`${slug}/profile/answers/${q.id}`, { value: values[q.id] });
    expect(last!.json).toEqual({ next: null, completed: true });
    const org = await bea.get(slug);
    expect(org.json.org.labels).toMatchObject({
      contacts: "Customers",
      contact: "Customer",
      items: "Orders",
      item: "Order",
    });
    expect((await bea.put(`${slug}/profile/answers/audience`, { value: ["aliens"] })).status).toBe(
      422,
    );
  });

  it("staff can read the profile but not change it", async () => {
    expect((await staff.get(`${A}/profile`)).status).toBe(200);
    expect((await staff.put(`${A}/profile/answers/mission`, { value: "x" })).status).toBe(403);
  });

  it("the owner's briefing asks for the studio approval and reports what was handled", async () => {
    const r = await owner.get(`${A}/briefing`);
    expect(r.json.decisions.map((d: { kind: string }) => d.kind)).toContain("approve_studio_work");
    expect(
      r.json.handled.some((x: { title: string }) => /Confirmed \d+ new request/.test(x.title)),
    ).toBe(true);
    // Growth includes 240 minutes a month since 2026-12-27 (was 180).
    expect(r.json.studio).toMatchObject({ launched: true, allowanceMinutes: 240 });
  });
});

describe("studio work", () => {
  it("owners request work and approve overage in writing; the studio logs time against it", async () => {
    const work = (await owner.get(`${A}/studio-work`)).json;
    const signup = work.requests.find(
      (r: { title: string }) => r.title === "Add a volunteer sign-up page",
    );
    expect(signup.status).toBe("awaiting_approval");
    // 240 minutes estimated, 195 left in Growth's 240: 45 minutes over, at $125 an hour (was 105 at $100).
    expect(signup.overage).toMatchObject({ estimatedMinutes: 45, estimatedCents: 9375 });
    expect((await staff.get(`${A}/studio-work`)).status).toBe(403);
    // Logging overage before approval is refused.
    const today = new Date().toISOString().slice(0, 10);
    const early = await studio.post(`/api/studio/orgs/${SLUG}/time`, {
      requestId: signup.id,
      minutes: 200,
      workDate: today,
      description: "Page build",
    });
    expect(early.status).toBe(409);
    expect(
      (await owner.post(`${A}/studio-work/${signup.id}/approve`, { signedName: "" })).status,
    ).toBe(422);
    expect(
      (await owner.post(`${A}/studio-work/${signup.id}/approve`, { signedName: "Olivia Owner" }))
        .json,
    ).toEqual({ approved: true });
    const logged = await studio.post(`/api/studio/orgs/${SLUG}/time`, {
      requestId: signup.id,
      minutes: 200,
      workDate: today,
      description: "Page build",
    });
    expect(logged.status).toBe(201);
    expect(logged.json).toMatchObject({ category: "plan", overageMinutes: 5 });
    // Clients can't log time.
    expect(
      (
        await owner.post(`/api/studio/orgs/${SLUG}/time`, {
          minutes: 5,
          workDate: today,
          description: "x",
        })
      ).status,
    ).toBe(403);
    const created = await manager.post(`${A}/studio-work`, {
      title: "Add our new address to the footer",
    });
    expect(created.status).toBe(201);
    const scoped = await studio.post(`/api/studio/work/${created.json.id}/scope`, {
      estimateMinutes: 15,
      note: "Footer text.",
    });
    expect(scoped.json).toMatchObject({ status: "awaiting_approval" }); // allowance is used up this month
    expect((await studio.get("/api/studio/work")).json.length).toBeGreaterThanOrEqual(3);
  });
});

describe("import and export", () => {
  it("owners import contacts from CSV, with a preview first; problem rows are reported", async () => {
    const csv =
      "First Name,Last Name,Email,Phone,Tags\n" +
      "Ana,Lopez,ana@example.net,(713) 555-0111,Seniors;New tag\n" +
      "Bad,Row,not-an-email,,\n" +
      'Secret,Number,secret@example.net,,"SSN 123-45-6789"\n' +
      "Linh,Nguyen,linh@example.net,,\n";
    const preview = await owner.upload(`${A}/import/contacts?dryRun=true`, csv, "text/csv");
    expect(preview.json).toMatchObject({ dryRun: true, created: 1, skipped: 1, problemRows: 2 });
    expect((await owner.get(`${A}/contacts?q=lopez`)).json.total).toBe(0);
    const real = await owner.upload(`${A}/import/contacts`, csv, "text/csv");
    expect(real.json).toMatchObject({ dryRun: false, created: 1, skipped: 1 });
    const ana = (await owner.get(`${A}/contacts?q=lopez`)).json.contacts[0];
    expect(ana.tags.map((t: { name: string }) => t.name).sort()).toEqual(["New tag", "Seniors"]);
    expect((await staff.upload(`${A}/import/contacts`, csv, "text/csv")).status).toBe(403);
  });

  it("owners import cases", async () => {
    const csv =
      "title,stage,contact_email,assigned_to,due_on\nRide to clinic,Reviewing,ana@example.net,sam.staff@northside.example.org,2027-01-05\n";
    const r = await owner.upload(`${A}/import/items`, csv, "text/csv");
    expect(r.json).toMatchObject({ created: 1, problemRows: 0 });
    const staffItems = (await staff.get(`${A}/items`)).json.map((i: { title: string }) => i.title);
    expect(staffItems).toContain("Ride to clinic");
  });

  it("owners export everything for handover; it is audited; managers cannot", async () => {
    expect((await manager.get(`${A}/export`)).status).toBe(403);
    // Other test files export too: count this export's entry only.
    const exportsBefore =
      (
        await h.admin.query(
          "SELECT 1 FROM audit_log WHERE action = 'org.exported' AND org_id = (SELECT id FROM organizations WHERE slug = 'northside-neighbors')",
        )
      ).rowCount ?? 0;
    const r = await owner.get(`${A}/export`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/zip");
    const files = zipEntries(r.body);
    const names = Object.keys(files);
    expect(names).toContain("export.json");
    expect(names).toContain("csv/contacts.csv");
    expect(names.some((n) => n.startsWith("files/") && n.endsWith("Pantry schedule.txt"))).toBe(
      true,
    );
    const data = JSON.parse(files["export.json"]!.toString()).data;
    expect(
      data.contacts.every((c: { org_id: string }) => c.org_id === data.organization[0].id),
    ).toBe(true);
    expect(data.activities.some((a: { sensitive: boolean }) => a.sensitive)).toBe(true);
    const audit = await h.admin.query(
      "SELECT 1 FROM audit_log WHERE action = 'org.exported' AND org_id = (SELECT id FROM organizations WHERE slug = 'northside-neighbors')",
    );
    expect(audit.rowCount).toBe(exportsBefore + 1);
  });
});

describe("forms are built by the studio", () => {
  const def = {
    title: "Volunteer interest",
    intro: "",
    submitLabel: "Count me in",
    successMessage: "Thanks! We'll be in touch.",
    status: "published",
    fields: [
      { key: "name", label: "Your name", type: "text", mapsTo: "first_name", required: true },
      { key: "email", label: "Email", type: "email", mapsTo: "email", required: true },
    ],
  };

  it("owners cannot build forms; the studio can, under support access", async () => {
    expect((await owner.put(`${A}/forms/volunteer`, def)).status).toBe(403);
    expect((await studio.put(`${A}/forms/volunteer`, def)).status).toBe(403);
    await studio.post(`${A}/support-sessions`, {
      reason: "Building the volunteer form",
      minutes: 30,
    });
    expect((await studio.put(`${A}/forms/volunteer`, def)).json).toEqual({
      saved: true,
      slug: "volunteer",
    });
    expect((await new Browser(h).get(`/api/public/orgs/${SLUG}/forms/volunteer`)).status).toBe(200);
  });

  it("refuses questions that would collect SSNs, bank or card numbers, and a 'Submit' button", async () => {
    const bad = await studio.put(`${A}/forms/volunteer`, {
      ...def,
      submitLabel: "Submit",
      fields: [...def.fields, { key: "ssn", label: "Social Security number", type: "text" }],
    });
    expect(bad.status).toBe(422);
    const msgs = bad.json.issues.map((i: { message: string }) => i.message).join(" ");
    expect(msgs).toContain("Social Security");
    expect(msgs).toContain("Send my request");
  });
});
