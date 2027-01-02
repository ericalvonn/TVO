/**
 * Changing a website from the dashboard: the studio picks the spots, managers
 * publish, staff changes wait, everything can be undone, and the public only
 * ever sees what was published.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { markPage, newKey, pagePath, scanPage } from "../src/domain/website.js";
import freshDatabase from "./global-setup.js";
import { Browser, harness, signedIn, type Harness } from "./harness.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const PAGE = `<!doctype html>
<html><head><title>Northside  Neighbors</title></head>
<body>
<!-- keep me -->
<h1 class="big">Neighbors helping<br>neighbors</h1>
<p>We help <a href="/x">families</a> every day.</p>
<a class="btn" href="/give">Give now</a>
<img src="img/team.jpg" srcset="img/team-2x.jpg 2x">
<div class="photos"><figure><img src="a.jpg" alt="A"></figure><figure><img src="b.jpg" alt="B"></figure></div>
<ul><li>One</li><li><p>Nested</p></li></ul>
</body></html>`;

describe("reading a page", () => {
  const { found, title, script } = scanPage(PAGE);
  const by = (kind: string, tag?: string) =>
    found.find((f) => f.kind === kind && (!tag || f.tag === tag))!;

  it("finds the words, buttons, photos and photo groups", () => {
    expect([title, script]).toEqual(["Northside Neighbors", false]);
    expect(by("words", "h1")).toMatchObject({
      value: { text: "Neighbors helping\nneighbors" },
      mixed: false,
    });
    expect(by("words", "p").mixed).toBe(true);
    expect(by("button").value).toEqual({ text: "Give now", href: "/give" });
    expect(by("photo").value).toEqual({ src: "img/team.jpg", alt: "" });
    const g = by("gallery");
    expect(g.value.photos).toHaveLength(2);
    expect(found.filter((f) => f.inside === g.spot)).toHaveLength(2);
    expect(found.filter((f) => f.tag === "li").map((f) => f.value.text)).toEqual(["One"]);
  });

  it("marks the spots without touching the rest, and can be done again", () => {
    const o = {
      script: `<script src="https://x/widgets/site.js"></script>`,
      photoUrl: (i: string) => `https://x/${i}`,
    };
    const marks = [
      {
        spot: by("words", "h1").spot,
        key: "home-headline",
        kind: "words" as const,
        live: { text: "Hi <there>\nall" },
      },
      {
        spot: by("button").spot,
        key: "home-give",
        kind: "button" as const,
        live: { text: "Donate", href: "/donate?a=1&b=2" },
      },
      {
        spot: by("photo").spot,
        key: "home-team",
        kind: "photo" as const,
        live: { photo: "p1", alt: `Our "team"` },
      },
      { spot: by("gallery").spot, key: "home-photos", kind: "gallery" as const, live: null },
    ];
    const once = markPage(PAGE, marks, o);
    expect(once).toContain("<!-- keep me -->");
    expect(once).toContain(
      `<h1 data-pb-edit="home-headline" class="big">Hi &lt;there&gt;<br>all</h1>`,
    );
    expect(once).toContain(`href="/donate?a=1&amp;b=2">Donate</a>`);
    expect(once).toContain(`src="https://x/p1" srcset=""`);
    expect(once).toContain(`alt="Our &quot;team&quot;"`);
    expect(once).toContain(`<div data-pb-edit="home-photos" class="photos">`);
    const again = scanPage(once);
    expect(again.script).toBe(true);
    expect(again.found.filter((f) => f.key).map((f) => f.key)).toEqual([
      "home-headline",
      "home-give",
      "home-team",
      "home-photos",
    ]);
    const twice = markPage(
      once,
      again.found
        .filter((f) => f.key)
        .map((f) => ({ spot: f.spot, key: f.key!, kind: f.kind, live: null })),
      o,
    );
    expect(twice).toBe(once);
  });

  it("names things the way people would", () => {
    expect(["/", "/index.html", "/about/", "about?x=1", "/a//b"].map(pagePath)).toEqual([
      "/",
      "/",
      "/about",
      "/about",
      "/a/b",
    ]);
    const taken = new Set<string>();
    expect(newKey("/", "Main headline!", taken)).toBe("home-main-headline");
    expect(newKey("/", "Main headline", taken)).toBe("home-main-headline-2");
  });
});

describe("changing it", () => {
  let h: Harness;
  let studio: Browser, owner: Browser, staff: Browser, other: Browser;
  const NS = "northside-neighbors";
  const ws = `/api/ws/${NS}/website`;
  const st = `/api/studio/orgs/${NS}/website`;
  const OWNER = "olivia.owner@northside.example.org";
  const pub = async (path = "/") =>
    (
      await new Browser(h, "https://northside.example").get(
        `/api/public/orgs/${NS}/website?path=${path}`,
      )
    ).json;
  let page = "";
  let fields: Record<string, { id: string; value: any }> = {};
  const load = async () => {
    const r = await owner.get(`${ws}/pages/${page}`);
    fields = Object.fromEntries(r.json.fields.map((f: { label: string }) => [f.label, f]));
    return r.json;
  };
  const change = (b: Browser, label: string, value: unknown) =>
    b.post(`${ws}/changes`, { page, edits: [{ field: fields[label]!.id, value }] });

  beforeAll(async () => {
    await freshDatabase();
    h = await harness();
    studio = await signedIn(h, "avery.admin@proofandbatter.example");
    owner = await signedIn(h, OWNER);
    staff = await signedIn(h, "sam.staff@northside.example.org");
    other = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  });
  afterAll(async () => {
    await h.close();
    await freshDatabase();
  });

  it("is set up by the studio alone", async () => {
    expect((await owner.get(ws)).json).toEqual({ on: false });
    expect((await owner.put(st, { url: "https://a.example", on: true })).status).toBe(403);
    expect((await studio.put(st, { url: "not a site", on: true })).status).toBe(422);
    expect((await studio.put(st, { url: "northside.example/home", on: true })).status).toBe(200);
    expect((await studio.get(st)).json.url).toBe("https://northside.example");
    expect((await owner.get(`/api/orgs/${NS}`)).json.website).toBe(true);

    const up = await studio.upload(
      `${st}/pages?path=/index.html&title=Home`,
      PAGE,
      "application/octet-stream",
    );
    expect(up.status).toBe(201);
    page = up.json.id;
    const spot = (kind: string, tag?: string) =>
      up.json.found.find(
        (f: { kind: string; tag: string }) => f.kind === kind && (!tag || f.tag === tag),
      ).spot;
    const spots = [
      { spot: spot("words", "h1"), kind: "words", label: "Headline" },
      { spot: spot("button"), kind: "button", label: "Give button" },
      { spot: spot("photo"), kind: "photo", label: "Team photo" },
      { spot: spot("gallery"), kind: "gallery", label: "Event photos" },
    ];
    const inside = up.json.found.find((f: { inside: number | null }) => f.inside !== null);
    expect(
      (
        await studio.put(`${st}/pages/${page}/spots`, {
          spots: [...spots, { spot: inside.spot, kind: "photo", label: "One of them" }],
        })
      ).status,
    ).toBe(422);
    const saved = await studio.put(`${st}/pages/${page}/spots`, { spots });
    expect(saved.json.fields.map((f: { key: string }) => f.key)).toEqual([
      "home-headline",
      "home-give-button",
      "home-team-photo",
      "home-event-photos",
    ]);
    const file = await studio.get(`${st}/pages/${page}/file`);
    expect(file.headers["content-disposition"]).toContain("index.html");
    expect(file.body.toString()).toContain(`data-pb-edit="home-headline"`);
    expect(file.body.toString()).toContain(`/widgets/site.js" data-org="${NS}"`);
    // The same page sent again, without its marks, keeps its spots.
    const again = await studio.upload(
      `${st}/pages?path=/&title=Home`,
      PAGE,
      "application/octet-stream",
    );
    expect(again.json.fields.map((f: { spot: number }) => f.spot)).toEqual(
      spots.map((x) => x.spot),
    );
    await load();
  });

  it("shows an owner's change at once, and can undo it", async () => {
    expect(await pub()).toEqual({ notice: null, fields: {} });
    const r = await change(owner, "Headline", { text: "A warm place\nfor everyone" });
    expect(r.json.published).toBe(true);
    expect((await pub("/index.html")).fields["home-headline"]).toEqual({
      kind: "words",
      text: "A warm place\nfor everyone",
    });
    expect((await pub("/other")).fields).toEqual({});
    await load();
    expect(
      (await change(owner, "Headline", { text: "A warm place\nfor everyone" })).json.error,
    ).toBe("nothing_changed");
    expect((await change(owner, "Headline", { text: " " })).status).toBe(422);
    expect(
      (await change(owner, "Give button", { text: "Give", href: "javascript:alert(1)" })).status,
    ).toBe(422);
    expect(
      (await change(owner, "Team photo", { src: "https://evil.example/x.jpg", alt: "" })).status,
    ).toBe(422);

    await change(owner, "Headline", { text: "Newer words" });
    const [second, first] = (await owner.get(ws)).json.recent;
    expect((await owner.post(`${ws}/changes/${first.id}/undo`)).json.error).toBe("changed_since");
    expect((await owner.post(`${ws}/changes/${second.id}/undo`)).status).toBe(200);
    expect((await pub()).fields["home-headline"].text).toBe("A warm place\nfor everyone");
    expect((await owner.post(`${ws}/changes/${first.id}/undo`)).status).toBe(200);
    // Back to the page's own words: nothing is put over them.
    expect((await pub()).fields).toEqual({});
  });

  it("keeps a staff member's change, and its photo, off the website until it's approved", async () => {
    h.email.clear();
    const up = await staff.upload(`${ws}/photos?name=new.png`, PNG, "image/png");
    expect(up.status).toBe(201);
    expect(
      (await staff.upload(`${ws}/photos?name=x.svg`, "<svg/>", "application/octet-stream")).json
        .error,
    ).toBe("photo_type");
    const photo = up.json.id;
    const pic = () => new Browser(h).get(`/api/public/site-photos/${photo}`);
    const r = await change(staff, "Team photo", { photo, alt: "Our team" });
    expect(r.json.published).toBe(false);
    expect((await pub()).fields).toEqual({});
    expect((await pic()).status).toBe(404);
    await h.app.worker.runOnce();
    expect(h.email.outbox.filter((m) => m.to === OWNER).map((m) => m.subject)).toContain(
      "A website change is waiting for your OK",
    );
    const home = await owner.get(`/api/orgs/${NS}/briefing`);
    expect(JSON.stringify(home.json)).toContain("A website change is waiting for your OK");

    const id = r.json.id;
    expect((await staff.post(`${ws}/changes/${id}/decide`, { ok: true })).status).toBe(403);
    expect(
      (await other.post(`/api/ws/crumb-and-copper/website/changes/${id}/decide`, { ok: true }))
        .status,
    ).toBe(404);
    expect((await owner.post(`${ws}/changes/${id}/decide`, { ok: true })).status).toBe(200);
    expect((await pub()).fields["home-team-photo"].src).toMatch(
      new RegExp(`/api/public/site-photos/${photo}$`),
    );
    expect((await pic()).status).toBe(200);
    expect((await owner.post(`${ws}/changes/${id}/decide`, { ok: false })).json.error).toBe(
      "already_decided",
    );

    const no = await change(staff, "Headline", { text: "Not this" });
    await owner.post(`${ws}/changes/${no.json.id}/decide`, { ok: false, note: "Keep ours" });
    expect((await pub()).fields["home-headline"]).toBeUndefined();
    expect((await owner.put(`${ws}/staff`, { on: false })).status).toBe(200);
    expect((await change(staff, "Headline", { text: "Again" })).status).toBe(403);
    expect((await staff.put(`${ws}/staff`, { on: true })).status).toBe(403);
  });

  it("changes photo groups and the message across the top", async () => {
    await load();
    const was = fields["Event photos"]!.value.photos;
    const up = await owner.upload(`${ws}/photos?name=c.png`, PNG, "image/png");
    await change(owner, "Event photos", { photos: [was[1], { photo: up.json.id, alt: "C" }] });
    const g = (await pub()).fields["home-event-photos"].photos;
    expect(g[0]).toEqual({ src: "b.jpg", alt: "B" });
    expect(g[1].src).toContain(up.json.id);

    const notice = (n: object) => owner.post(`${ws}/changes`, { notice: n });
    await notice({ text: "Closed Monday", link: "/contact", linkText: "Call us" });
    expect((await pub("/anything")).notice).toMatchObject({ text: "Closed Monday" });
    await notice({ text: "Old news", until: "2020-01-01" });
    expect((await pub()).notice).toBeNull();
    await notice({});
    expect((await pub()).notice).toBeNull();
  });

  it("stays inside its own organization, and off means off", async () => {
    expect((await other.get(`${ws}/pages/${page}`)).status).toBe(404);
    expect((await other.get("/api/ws/crumb-and-copper/website")).json).toEqual({ on: false });
    const member = await signedIn(h, "val.volunteer@northside.example.org");
    expect((await member.get(ws)).status).toBe(403);
    await studio.put(st, { url: "https://northside.example", on: false });
    expect(await pub()).toEqual({ notice: null, fields: {} });
    expect((await owner.post(`${ws}/changes`, { notice: { text: "x" } })).json.error).toBe(
      "website_off",
    );
    expect((await studio.del(`${st}/pages/${page}`)).status).toBe(200);
  });
});
