/**
 * Accessibility audit: signs in as each seed persona, follows every link it
 * can reach in the dashboard and portal, opens every website widget, and runs
 * axe (WCAG 2.2 A and AA rules) on each screen at 390px and at desktop width.
 * Also checks that every screen has one h1, a main landmark, and controls at
 * least 44px tall.
 *
 * Needs the dev stack running against fresh seed data (see README), Playwright
 * with Chromium, and the dev API's console log, where emailed links land:
 *
 *   MAIL_LOG=api.log node scripts/a11y-audit.cjs
 *
 * SITE_URL is optional: a folder of test pages that embed each widget the way a
 * client's website would. The portal's public pages already embed the booking,
 * events and donation widgets, and are always checked.
 *
 * Exits non-zero when any screen has a violation.
 */
const { chromium } = require("playwright");
const { AxeBuilder } = require("@axe-core/playwright");
const crypto = require("node:crypto");
const fs = require("node:fs");

const DASH = process.env.DASHBOARD_URL ?? "http://localhost:3000";
const PORTAL = process.env.PORTAL_URL ?? "http://localhost:3001";
const SITE = process.env.SITE_URL ?? "";
const MAIL_LOG = process.env.MAIL_LOG ?? "api.log";
const MAX_PAGES = Number(process.env.MAX_PAGES ?? 120);
const OUT = process.env.OUT ?? "a11y-report.json";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32(s) {
  let bits = 0,
    v = 0;
  const out = [];
  for (const c of s.replace(/\s/g, "")) {
    v = (v << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((v >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
function totp(secret) {
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac("sha1", b32(secret)).update(m).digest();
  const o = h[19] & 15;
  return String(
    (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6,
  ).padStart(6, "0");
}
function lastLink(email) {
  const parts = fs
    .readFileSync(MAIL_LOG, "utf8")
    .split("[email ")
    .filter((p) => p.includes(`to=${email}`));
  if (!parts.length) throw new Error(`No email for ${email} in ${MAIL_LOG}`);
  return /https?:\/\/\S+/.exec(parts[parts.length - 1].split("\n").slice(2).join("\n"))[0];
}

const PASSWORD = "copper kettle harbor moss";

/** Creates a password the way anyone can ("Forgot password?"), then signs in with it. */
async function signIn(page, url, email) {
  // New-password links are limited to 5 a minute from one address; the limit resets
  // after a quiet minute, so wait one out and try again.
  for (let attempt = 0; ; attempt++) {
    await page.goto(url);
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Email me the link" }).click();
    const sent = await page
      .getByText(/check your email/i)
      .waitFor({ timeout: 8000 })
      .then(
        () => true,
        () => false,
      );
    if (sent) break;
    if (attempt >= 2) throw new Error(`Couldn't send a link to ${email}`);
    console.log(`(limit reached; waiting a minute)`);
    await sleep(65000);
  }
  await sleep(300);
  await page.goto(lastLink(email));
  await page.getByRole("textbox", { name: "New password" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Save my password" }).click();
  await page.getByText("Your new password is saved.").waitFor();
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await sleep(3500);
  if (
    await page
      .getByRole("heading", { name: "Set up two-factor sign-in" })
      .isVisible()
      .catch(() => false)
  ) {
    await page.getByRole("button", { name: "Set up my authenticator" }).click();
    const secret = (await page.getByLabel("Setup key").innerText()).replace(/\s/g, "");
    await page.getByLabel("6-digit code").fill(totp(secret));
    await page.getByRole("button", { name: "Turn on two-factor sign-in" }).click();
    await page.getByRole("button", { name: "I've saved my codes" }).click();
    await sleep(2000);
  }
}

/** One screen per route shape: ids and numbers collapse to ":id". */
const shape = (u) =>
  new URL(u).pathname
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}(\.[\w-]+)?/g, ":id")
    .replace(/\/\d+(?=\/|$)/g, "/:n")
    .replace(/\/\d{4}-\d{2}(?=\/|$)/g, "/:month");

const report = [];
async function audit(page, label, opts = {}) {
  // The dev server keeps a socket open, so wait for the page to settle instead of the network.
  await page.waitForLoadState("load").catch(() => undefined);
  await page
    .waitForFunction(
      () => !document.querySelector('[role="status"]')?.textContent?.includes("Loading"),
      null,
      { timeout: 10000 },
    )
    .catch(() => undefined);
  await sleep(600);
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const own = await page.evaluate((widget) => {
    const problems = [];
    // A widget lives on the client's own page, which owns the headings and landmarks.
    if (!widget) {
      const h1 = document.querySelectorAll("h1").length;
      if (h1 !== 1) problems.push(`${h1} h1 headings`);
      if (!document.querySelector("main")) problems.push("no main landmark");
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1)
      problems.push("scrolls sideways");
    for (const el of document.querySelectorAll(
      "button, select, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), a.pb-button",
    )) {
      const r = el.getBoundingClientRect();
      if (r.width && r.height && r.height < 43.5)
        problems.push(`small target (${Math.round(r.height)}px): ${el.outerHTML.slice(0, 80)}`);
    }
    // Controls inside widgets (shadow DOM) count too.
    for (const host of document.querySelectorAll("*"))
      if (host.shadowRoot)
        for (const el of host.shadowRoot.querySelectorAll(
          "button, select, input:not([type=hidden]):not([type=checkbox]):not([type=radio])",
        )) {
          const r = el.getBoundingClientRect();
          if (r.width && r.height && r.height < 43.5)
            problems.push(
              `small widget target (${Math.round(r.height)}px): ${el.outerHTML.slice(0, 80)}`,
            );
        }
    return problems;
  }, !!opts.widget);
  const v = axe.violations.map((x) => ({
    id: x.id,
    impact: x.impact,
    help: x.help,
    nodes: x.nodes.slice(0, 3).map((n) => n.target.join(" ")),
  }));
  report.push({ label, url: page.url(), violations: v, checks: own });
  console.log(
    `${v.length || own.length ? "FAIL" : "ok  "} ${label}${v.length ? ` axe: ${v.map((x) => x.id).join(", ")}` : ""}${own.length ? ` · ${own.slice(0, 3).join("; ")}` : ""}`,
  );
}

async function crawl(page, start, origin, label, seen) {
  const queue = [start];
  while (queue.length && seen.size < MAX_PAGES) {
    const url = queue.shift();
    const key = `${label}|${shape(url)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      await page.goto(url);
      await audit(page, `${label} ${shape(url)}`);
      const links = await page.$$eval("a[href]", (as) => as.map((a) => a.href));
      for (const l of links) {
        const u = new URL(l);
        if (u.origin !== origin || /sign-?out|\/api\/|export|download/.test(u.pathname) || u.hash)
          continue;
        if (!seen.has(`${label}|${shape(u.href)}`)) queue.push(u.origin + u.pathname + u.search);
      }
    } catch (e) {
      report.push({ label, url, error: String(e) });
      console.log(`ERR  ${label} ${url}: ${String(e).split("\n")[0]}`);
    }
  }
}

const PEOPLE = [
  {
    label: "studio",
    app: DASH,
    email: "avery.admin@proofandbatter.example",
    start: `${DASH}/studio`,
  },
  {
    label: "nonprofit owner",
    app: DASH,
    email: "olivia.owner@northside.example.org",
    start: `${DASH}/w/northside-neighbors`,
  },
  {
    label: "youth staff",
    app: DASH,
    email: "sid.staff@bayouyouth.example.org",
    start: `${DASH}/w/bayou-youth`,
  },
  {
    label: "notary owner",
    app: DASH,
    email: "nia.owner@magnolianotary.example.com",
    start: `${DASH}/w/magnolia-notary`,
  },
  {
    label: "bakery owner",
    app: DASH,
    email: "bea.owner@crumbandcopper.example.com",
    start: `${DASH}/w/crumb-and-copper`,
  },
  {
    label: "member",
    app: PORTAL,
    email: "maria.member@northside.example.org",
    start: `${PORTAL}/northside-neighbors`,
    signIn: `${PORTAL}/northside-neighbors/sign-in`,
  },
  {
    label: "parent",
    app: PORTAL,
    email: "pat.parent@bayouyouth.example.org",
    start: `${PORTAL}/bayou-youth`,
    signIn: `${PORTAL}/bayou-youth/sign-in`,
  },
  {
    label: "customer",
    app: PORTAL,
    email: "cam.customer@crumbandcopper.example.com",
    start: `${PORTAL}/crumb-and-copper`,
    signIn: `${PORTAL}/crumb-and-copper/sign-in`,
  },
];

(async () => {
  const browser = await chromium.launch();
  const sessions = new Map();
  try {
    for (const size of [
      { name: "390", viewport: { width: 390, height: 844 } },
      { name: "desktop", viewport: { width: 1280, height: 900 } },
    ]) {
      // Signed out
      const anon = await (await browser.newContext({ viewport: size.viewport })).newPage();
      // The portal's public pages, which embed the booking, events and donation widgets.
      const publicPages = [
        `${DASH}/sign-in`,
        `${PORTAL}/northside-neighbors/sign-in`,
        `${PORTAL}/`,
        `${PORTAL}/magnolia-notary/book`,
        `${PORTAL}/bayou-youth/events`,
        `${PORTAL}/bayou-youth/events/summer-day-camp`,
        `${PORTAL}/bayou-youth/give`,
        `${PORTAL}/northside-neighbors/forms/request-help`,
      ];
      for (const u of publicPages) {
        await anon.goto(u);
        await audit(anon, `${size.name} signed out ${shape(u)}`);
      }
      // Website widgets, as a visitor on a client's site
      if (SITE)
        for (const f of [
          "index.html",
          "booking.html",
          "camp.html",
          "newsletter.html",
          "diagnostic.html",
          "give.html",
          "magnolia.html",
        ]) {
          await anon.goto(`${SITE}/${f}`);
          await sleep(1500);
          await audit(anon, `${size.name} widget ${f}`, { widget: true });
        }
      for (const p of PEOPLE) {
        // Sign in once per person and reuse the session at each size (sign-in is rate limited).
        const page = await (
          await browser.newContext({ viewport: size.viewport, storageState: sessions.get(p.email) })
        ).newPage();
        if (!sessions.has(p.email)) {
          await signIn(page, p.signIn ?? `${p.app}/sign-in`, p.email);
          sessions.set(p.email, await page.context().storageState());
        }
        await crawl(page, p.start, new URL(p.app).origin, `${size.name} ${p.label}`, new Set());
        await page.context().close();
      }
    }
  } finally {
    await browser.close();
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
  }
  const bad = report.filter((r) => r.error || r.violations?.length || r.checks?.length);
  console.log(`\n${report.length} screens checked, ${bad.length} with problems. Report: ${OUT}`);
  process.exit(bad.length ? 1 : 0);
})();
