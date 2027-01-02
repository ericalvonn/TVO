/**
 * Custom newsletters: the client sends their information, the studio uploads a
 * design, the owner asks for a change, approves the next one, and it goes out
 * with its pictures hosted, an unsubscribe link and the mailing address.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prepareDesign, renderNewsletter } from "../src/domain/newsletter.js";
import { zip } from "../src/lib/zip.js";
import { unzip } from "../src/lib/unzip.js";
import freshDatabase from "./global-setup.js";
import { Browser, harness, signedIn, type Harness } from "./harness.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const page = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`;
const host = (p: { name: string }) => `https://pics.example/${p.name}`;
const check = (d: { checks: { what: string; ok: boolean; detail: string }[] }, what: string) =>
  d.checks.find((c) => c.what === what)!;

describe("checking a design", () => {
  it("hosts the ZIP's pictures, wherever the page sits, and leaves the rest alone", () => {
    const html = page(
      `<!--[if mso]><p>Outlook</p><![endif]--><table background="img/bg.png"><tr><td style="background:url('img/bg.png')"><img alt="Logo" src='./img/my%20logo.png'></td></tr></table><p>Hello {{first_name|friend}}, here is the news for February.</p><a href="https://example.org/book">Book</a><a href="#">Unsubscribe</a>`,
    );
    const d = prepareDesign(
      zip([
        { name: "feb/index.html", data: html },
        { name: "feb/img/my logo.png", data: PNG },
        { name: "feb/img/bg.png", data: PNG },
        { name: "__MACOSX/feb/._index.html", data: "x" },
      ]),
      host,
    );
    expect(d.pictures.map((p) => p.name).sort()).toEqual(["bg.png", "my logo.png"]);
    expect(d.html).toContain(`src="https://pics.example/my logo.png"`);
    expect(d.html).toContain(`background="https://pics.example/bg.png"`);
    expect(d.html).toContain(
      "url(&quot;https://pics.example/bg.png&quot;)".replace(/&quot;/g, "'"),
    );
    expect(d.html).toContain("<!--[if mso]><p>Outlook</p><![endif]-->");
    expect(d.html).toContain(`<a href="{{unsubscribe_url}}">Unsubscribe</a>`);
    expect(d.checks.every((c) => c.ok)).toBe(true);

    const out = renderNewsletter({
      ...d,
      subject: "For {{first_name}}",
      preheader: "Ruby & friends",
      vars: { first_name: "Ann <b>", last_name: "" },
      orgName: "Northside",
      mailingAddress: "1 Main St, Houston & Co",
      unsubscribeUrl: "https://portal.example/u#t=1&x=2",
    });
    expect(out.subject).toBe("For Ann <b>");
    expect(out.html).toContain("Hello Ann &lt;b&gt;, here");
    expect(out.html).toContain("1 Main St, Houston &amp; Co");
    expect(out.html).toContain(`href="https://portal.example/u#t=1&amp;x=2"`);
    expect(out.html).toContain("Ruby &amp; friends");
    expect(out.html).not.toContain("{{");
    expect(out.text).toContain("Hello Ann <b>, here is the news");
    expect(out.text).toContain("Book (https://example.org/book)");
  });

  it("says what has to be fixed", () => {
    const d = prepareDesign(
      Buffer.from(
        page(
          `<p onclick="x()">Hi</p><script>1</script><img src="gone.png"><a href="#">More</a>{{first_nam}}`,
        ),
      ),
      host,
    );
    expect(check(d, "Safe for every inbox").ok).toBe(false);
    expect(check(d, "Pictures").detail).toContain("gone.png");
    expect(check(d, "Picture descriptions").ok).toBe(false);
    expect(check(d, "Links").detail).toContain("nowhere");
    expect(check(d, "Names to fill in").detail).toContain("first_nam");
    expect(check(d, "Unsubscribe link and mailing address").detail).toContain("Added");
    expect(() => prepareDesign(Buffer.from("%PDF-1.4 hello"), host)).toThrow(/isn't an HTML/);
    expect(() => prepareDesign(zip([{ name: "a.txt", data: "x" }]), host)).toThrow(/no HTML/);
  });

  it("refuses a ZIP that unpacks to more than it should", () => {
    const big = zip([{ name: "a.html", data: Buffer.alloc(2_000_000, 65) }]);
    expect(big.length).toBeLessThan(10_000);
    expect(() => unzip(big, { files: 10, bytes: 1_000_000 })).toThrow();
    expect(() => unzip(big.subarray(0, big.length - 30))).toThrow();
  });
});

describe("from their information to their list", () => {
  let h: Harness;
  let studio: Browser, owner: Browser, manager: Browser, staff: Browser, other: Browser;
  const NS = "northside-neighbors";
  const ws = `/api/ws/${NS}`;
  const st = `/api/studio/orgs/${NS}/newsletters`;
  const OWNER = "olivia.owner@northside.example.org";
  const MARIA = "maria.member@northside.example.org";
  const STUDIO = "avery.admin@proofandbatter.example";

  beforeAll(async () => {
    await freshDatabase();
    h = await harness();
    studio = await signedIn(h, STUDIO);
    owner = await signedIn(h, OWNER);
    manager = await signedIn(h, "marcus.manager@northside.example.org");
    staff = await signedIn(h, "sam.staff@northside.example.org");
    other = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  });
  afterAll(async () => {
    await h.close();
    await freshDatabase();
  });
  const upload = (b: Browser, q: Record<string, string>, body: Buffer) =>
    b.upload(`${st}/design?${new URLSearchParams(q)}`, body, "application/octet-stream");

  it("goes the whole way", async () => {
    h.email.clear();
    expect((await staff.post(`${ws}/newsletters`, { issue: "February" })).status).toBe(403);
    const made = await manager.post(`${ws}/newsletters`, { issue: "February" });
    expect(made.status).toBe(201);
    const id = made.json.id as string;
    expect((await manager.post(`${ws}/newsletters/${id}/send-in`, {})).json.error).toBe(
      "newsletter_empty",
    );
    const saved = await manager.put(`${ws}/newsletters/${id}`, {
      issue: "February",
      brief: {
        title: "February at Northside",
        numbers: [{ number: "312", what: "families helped" }],
        brand: "Green and cream",
      },
    });
    expect(saved.status).toBe(200);
    const photo = await manager.upload(
      `${ws}/newsletters/${id}/files?name=team.png`,
      PNG,
      "image/png",
    );
    expect(photo.status).toBe(201);
    // Nobody else's business until it's sent in.
    expect((await studio.get(`${st}/${id}`)).status).toBe(404);
    expect((await other.get(`/api/ws/crumb-and-copper/newsletters/${id}`)).status).toBe(404);

    expect((await manager.post(`${ws}/newsletters/${id}/send-in`, {})).status).toBe(200);
    await h.app.worker.runOnce();
    expect(h.email.lastTo(STUDIO)?.subject).toBe(
      "Newsletter information from Northside Neighbors Alliance",
    );
    const seen = await studio.get(`${st}/${id}`);
    expect(seen.json.brief.title).toBe("February at Northside");
    expect(seen.json.files[0].name).toBe("team.png");
    const file = seen.json.files[0].id;
    expect((await studio.get(`${st}/${id}/files/${file}`)).json.url).toBeTruthy();
    // What they sent is private, even at a picture's address.
    expect((await new Browser(h).get(`/api/public/newsletter-pictures/${file}`)).status).toBe(404);

    // A design with a problem can be saved but not sent.
    const q = { id, issue: "February", subject: "February at Northside" };
    expect((await upload(owner, q, Buffer.from(page("<p>x</p>")))).status).toBe(403);
    const bad = await upload(studio, q, Buffer.from(page(`<p>Hi</p><img src="gone.png">`)));
    expect(bad.status).toBe(201);
    expect((await studio.post(`${st}/${id}/deliver`, {})).status).toBe(422);

    const design = zip([
      {
        name: "index.html",
        data: page(
          `<h1>February at Northside</h1><p>Hello {{first_name|friend}}, 312 families were helped.</p><img alt="Our team" src="team.png"><a href="#">Unsubscribe</a>`,
        ),
      },
      { name: "team.png", data: PNG },
    ]);
    expect((await upload(studio, q, design)).json.checks.every((c: { ok: boolean }) => c.ok)).toBe(
      true,
    );
    expect((await owner.get(`${ws}/campaigns`)).json.campaigns).toHaveLength(0);
    h.email.clear();
    expect((await studio.post(`${st}/${id}/deliver`, {})).status).toBe(200);
    await h.app.worker.runOnce();
    expect(h.email.lastTo(OWNER)?.subject).toBe("Your February newsletter is ready to read");

    const c = (await owner.get(`${ws}/campaigns`)).json.campaigns[0];
    expect(c).toMatchObject({ status: "pending_approval", newsletter: true });
    const view = await owner.post(`${ws}/campaigns/${c.id}/preview`, {});
    const src = /src="([^"]+newsletter-pictures[^"]+)"/.exec(view.json.html)![1]!;
    const pic = await new Browser(h).get(new URL(src).pathname);
    expect(pic.status).toBe(200);

    // They ask for a change, and have to say what.
    expect((await owner.post(`${ws}/campaigns/${c.id}/return`, { note: "" })).status).toBe(422);
    const back = await owner.post(`${ws}/campaigns/${c.id}/return`, { note: "Use the blue logo" });
    expect(back.status).toBe(200);
    await h.app.worker.runOnce();
    expect(h.email.lastTo(STUDIO)?.text).toContain("Use the blue logo");
    const list = (await studio.get("/api/studio/newsletters")).json.newsletters;
    expect(list[0]).toMatchObject({ campaignStatus: "draft", reviewNote: "Use the blue logo" });

    // While the studio works on it, the client can't send the old one.
    expect((await upload(studio, q, design)).status).toBe(201);
    expect((await owner.post(`${ws}/campaigns/${c.id}/submit`, {})).json.error).toBe(
      "newsletter_not_ready",
    );
    expect((await owner.post(`${ws}/campaigns/${c.id}/preview`, {})).status).toBe(409);
    expect((await studio.post(`${st}/${id}/deliver`, {})).status).toBe(200);

    await owner.put(`${ws}/email/settings`, {
      fromName: "Northside Neighbors",
      replyTo: null,
      mailingAddress: "500 Main St, Houston, TX 77002",
    });
    await h.admin.query(
      `INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, address)
       SELECT org_id, id, 'email', 'marketing', 'granted', 'x', 'manual', email FROM contacts WHERE email = $1`,
      [MARIA],
    );
    expect((await manager.post(`${ws}/campaigns/${c.id}/approve`, {})).status).toBe(403);
    h.email.clear();
    expect((await owner.post(`${ws}/campaigns/${c.id}/approve`, {})).status).toBe(200);
    await h.app.worker.runOnce();
    const got = h.email.lastTo(MARIA)!;
    expect(got.subject).toBe("February at Northside");
    expect(got.html).toContain("Hello Maria, 312 families");
    expect(got.html).toContain("500 Main St");
    expect(got.html).toMatch(/href="[^"]+\/unsubscribe#t=[^"]+">Unsubscribe/);
    expect(got.html).not.toContain("{{");
    expect(got.text).toContain("312 families");

    // Sent is final.
    expect((await upload(studio, q, design)).json.error).toBe("campaign_locked");
    expect((await studio.get("/api/studio/newsletters")).json.newsletters[0]).toMatchObject({
      campaignStatus: "sent",
      sent: 1,
    });
    // Their brand notes carry over to the next one.
    const next = await manager.post(`${ws}/newsletters`, { issue: "March" });
    const n = await manager.get(`${ws}/newsletters/${next.json.id}`);
    expect(n.json.brief).toEqual({ brand: "Green and cream" });
    expect((await manager.del(`${ws}/newsletters/${next.json.id}`)).status).toBe(200);
  });

  it("lets the studio upload without a request, and is the studio's alone", async () => {
    expect((await owner.get("/api/studio/newsletters")).status).toBe(403);
    const r = await upload(
      studio,
      { issue: "Special", subject: "Special news" },
      Buffer.from(page("<p>A longer piece of news for everyone on the list.</p>")),
    );
    expect(r.status).toBe(201);
    const p = await studio.get(`${st}/${r.json.id}/preview`);
    expect(p.json.html).toContain("A longer piece");
    expect((await owner.post(`${st}/${r.json.id}/deliver`, {})).status).toBe(403);
  });
});
