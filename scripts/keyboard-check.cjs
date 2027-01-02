/**
 * Keyboard-only checks: real tasks done with Tab, Shift+Tab, Enter, Space and
 * typing, never the mouse. At each stop it records what has focus and whether
 * the focus is visible. The book-a-notary task uses the seed's Magnolia widget page.
 *
 *   SITE_URL=http://localhost:8080 node scripts/keyboard-check.cjs
 *
 * Needs the development stack and site/ served on SITE_URL. Exits non-zero on
 * any failure. Screen-reader checks (VoiceOver, NVDA) are done by hand: see
 * docs/launch-checklist.md.
 */
const { chromium } = require("playwright");

const DASH = process.env.DASHBOARD_URL ?? "http://localhost:3000";
const PORTAL = process.env.PORTAL_URL ?? "http://localhost:3001";
const SITE = process.env.SITE_URL ?? "http://localhost:8080";
const failures = [];

// What has focus, through shadow roots, and whether it shows a visible focus ring.
const FOCUS = () => {
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  if (!a || a === document.body) return null;
  const cs = getComputedStyle(a);
  const visible =
    (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2) ||
    (cs.boxShadow && cs.boxShadow !== "none");
  const name =
    a.getAttribute("aria-label") ||
    (a.labels && a.labels[0] && a.labels[0].textContent) ||
    a.textContent ||
    a.getAttribute("placeholder") ||
    a.tagName;
  return {
    tag: a.tagName.toLowerCase(),
    name: name.trim().replace(/\s+/g, " ").slice(0, 60),
    visible,
  };
};

async function tabTo(page, label, match, max = 60) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const f = await page.evaluate(FOCUS);
    if (!f) continue;
    if (!f.visible) failures.push(`${label}: no visible focus on ${f.tag} "${f.name}"`);
    if (match.test(f.name)) return f;
  }
  failures.push(`${label}: couldn't reach ${match} by keyboard`);
  throw new Error(`${label}: couldn't reach ${match}`);
}

async function task(name, fn) {
  const browser = await chromium.launch();
  const page = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  try {
    await fn(page);
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${String(e.message).split("\n")[0]}`);
    failures.push(name);
  } finally {
    await browser.close();
  }
}

(async () => {
  await task("Sign in to the dashboard", async (page) => {
    await page.goto(`${DASH}/sign-in`);
    await page.getByLabel(/email/i).first().waitFor();
    // The button can be reached and pressed before anything is typed, and says what's missing.
    await tabTo(page, "dashboard", /^sign in$/i);
    await page.keyboard.press("Enter");
    await page.getByText(/enter your email address/i).waitFor({ timeout: 5000 });
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Forgot your password?" }).waitFor({ timeout: 5000 });
    await tabTo(page, "dashboard", /^email address/i);
    await page.keyboard.type("nobody@example.org");
    await page.keyboard.press("Enter");
    await page.getByText(/check your email/i).waitFor({ timeout: 10000 });
  });

  await task("Portal sign-in", async (page) => {
    await page.goto(`${PORTAL}/northside-neighbors/sign-in`);
    await page.getByLabel(/email/i).first().waitFor();
    await tabTo(page, "portal", /email/i);
    await tabTo(page, "portal", /^sign in$/i);
    // The legal links are checked by the audit (they appear only once PRIVACY_URL and TERMS_URL are set).
  });

  await task("Book a notary with the website widget, keyboard only", async (page) => {
    await page.goto(`${SITE}/magnolia.html`);
    await page.waitForTimeout(2500);
    await tabTo(page, "booking", /open time/i);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    const after = await page.evaluate(FOCUS);
    if (!after) failures.push("booking: focus was lost after picking a day");
    await tabTo(page, "booking", /^\d{1,2}:\d{2}/);
    await page.keyboard.press("Space");
    await page.waitForTimeout(800);
    await tabTo(page, "booking", /first name/i);
    await page.keyboard.type("Keyboard");
    await tabTo(page, "booking", /^email/i);
    await page.keyboard.type("keyboard.check@example.org");
    // Magnolia's mobile notary travels, so it asks where to meet.
    await tabTo(page, "booking", /where should we meet/i);
    await page.keyboard.type("1 Main St, Houston");
    await tabTo(page, "booking", /book this time/i);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(2500);
    const done = await page.evaluate(FOCUS);
    if (!done || !/booked/i.test(done.name))
      failures.push(
        `booking: focus after booking is ${JSON.stringify(done)}, not the confirmation`,
      );
  });

  console.log(
    failures.length
      ? `\n${failures.length} problems:\n- ${failures.join("\n- ")}`
      : "\nAll keyboard tasks passed.",
  );
  process.exit(failures.length ? 1 : 0);
})();
