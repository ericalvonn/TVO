/**
 * Performance check. Grows one seed organization (Northside) to a busy
 * client's size, then times the API calls behind the screens people use most,
 * and reports the size of every website widget script.
 *
 *   DATABASE_URL=postgres://postgres@localhost:5432/pb_dev MAIL_LOG=api.log node scripts/perf-check.cjs
 *
 * Development databases only (the name must end in _dev): it adds thousands of
 * fictional records. Reset with `pnpm --filter @pb/db setup` afterwards. Exits non-zero when
 * a call's 95th percentile is over its budget.
 */
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const API = process.env.API_URL ?? "http://localhost:4000";
const ORIGIN = process.env.DASHBOARD_URL ?? "http://localhost:3000";
const DB = process.env.DATABASE_URL ?? "";
const MAIL_LOG = process.env.MAIL_LOG ?? "api.log";
const RUNS = Number(process.env.RUNS ?? 20);
const SLUG = "northside-neighbors";
const EMAIL = "olivia.owner@northside.example.org";
const BUDGET_MS = 300;
const WIDGET_BUDGET_KB = 40;

if (!/_dev(\?|$)/.test(DB)) {
  console.error("DATABASE_URL must point at a development database (name ending in _dev).");
  process.exit(1);
}
const psql = (sql) =>
  execFileSync("psql", [DB, "-Atq", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    stdio: ["ignore", "pipe", "inherit"],
  })
    .toString()
    .trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function grow() {
  const org = psql(`SELECT id FROM organizations WHERE slug = '${SLUG}'`);
  const have = Number(psql(`SELECT count(*) FROM contacts WHERE org_id = '${org}'`));
  if (have >= 5000) return console.log(`${SLUG} already has ${have} contacts.`);
  console.log(`Growing ${SLUG}: 5,000 contacts, 2,000 cases, 20,000 notes, 3,000 messages…`);
  psql(`
    INSERT INTO contacts (org_id, first_name, last_name, email, phone, city, source)
    SELECT '${org}', 'Test' || g, 'Person' || (g % 300), 'perf' || g || '@example.org',
           '713555' || lpad((g % 10000)::text, 4, '0'), 'Houston', 'import'
    FROM generate_series(1, 5000) g;
    INSERT INTO items (org_id, number, pipeline_id, stage_id, title, contact_id, priority, source)
    SELECT '${org}', (SELECT coalesce(max(number), 0) FROM items WHERE org_id = '${org}') + g, p.id, s.id,
           'Request ' || g, c.id, (ARRAY['low','normal','high','urgent'])[1 + g % 4], 'import'
    FROM generate_series(1, 2000) g
    CROSS JOIN LATERAL (SELECT id FROM pipelines WHERE org_id = '${org}' ORDER BY created_at LIMIT 1) p
    CROSS JOIN LATERAL (SELECT id FROM stages WHERE pipeline_id = p.id ORDER BY sort_order OFFSET (g % 3) LIMIT 1) s
    CROSS JOIN LATERAL (SELECT id FROM contacts WHERE org_id = '${org}' AND email = 'perf' || g || '@example.org') c;
    INSERT INTO activities (org_id, contact_id, kind, visibility, body)
    SELECT '${org}', c.id, 'note', 'internal', 'Called about the pantry schedule. ' || g
    FROM generate_series(1, 20000) g
    CROSS JOIN LATERAL (SELECT id FROM contacts WHERE org_id = '${org}' AND email = 'perf' || (1 + g % 5000) || '@example.org') c;
    INSERT INTO message_threads (org_id, contact_id, reply_key, last_message_at)
    SELECT '${org}', c.id, encode(sha256(convert_to(c.id::text, 'UTF8')), 'hex'), now() - (g || ' minutes')::interval
    FROM generate_series(1, 1000) g
    CROSS JOIN LATERAL (SELECT id FROM contacts WHERE org_id = '${org}' AND email = 'perf' || g || '@example.org') c;
    INSERT INTO messages (org_id, thread_id, direction, channel, body_text, status, created_at)
    SELECT '${org}', t.id, (ARRAY['inbound','outbound'])[1 + g % 2], 'email', 'Hello, about Saturday. ' || g,
           (ARRAY['received','sent'])[1 + g % 2], now() - (g || ' minutes')::interval
    FROM generate_series(1, 3000) g
    CROSS JOIN LATERAL (SELECT id FROM message_threads WHERE org_id = '${org}' ORDER BY id OFFSET (g % 1000) LIMIT 1) t;
    ANALYZE;`);
}

// Sign in as the owner through the API, with two-factor, the way the dashboard does.
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function totp(secret) {
  let bits = 0,
    v = 0;
  const key = [];
  for (const c of secret.replace(/\s/g, "")) {
    v = (v << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      key.push((v >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac("sha1", Buffer.from(key)).update(m).digest();
  const o = h[19] & 15;
  return String(
    (((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6,
  ).padStart(6, "0");
}
let cookie = "";
async function call(method, url, body) {
  const res = await fetch(API + url, {
    method,
    redirect: "manual",
    headers: { origin: ORIGIN, cookie, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const jar = new Map(cookie ? cookie.split("; ").map((p) => p.split(/=(.*)/s).slice(0, 2)) : []);
    const [k, v] = pair.split(/=(.*)/s);
    jar.set(k, v);
    cookie = [...jar].map(([a, b]) => `${a}=${b}`).join("; ");
  }
  return res;
}
async function signIn() {
  psql(
    `DELETE FROM auth.totp_factors WHERE user_id = (SELECT id FROM users WHERE email = '${EMAIL}')`,
  );
  await call("POST", "/api/auth/sign-in/magic-link", { email: EMAIL, callbackURL: "/" });
  await sleep(500);
  const mails = fs
    .readFileSync(MAIL_LOG, "utf8")
    .split("[email ")
    .filter((p) => p.includes(`to=${EMAIL}`));
  const link = new URL(
    /https?:\/\/\S+/.exec(mails[mails.length - 1].split("\n").slice(2).join("\n"))[0],
  );
  await call("GET", link.pathname + link.search);
  const setup = await (await call("POST", "/api/two-factor/setup", {})).json();
  const ok = await call("POST", "/api/two-factor/confirm", { code: totp(setup.secret) });
  if (!ok.ok) throw new Error(`two-factor setup failed: ${ok.status}`);
}

const pct = (xs, p) =>
  xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];

(async () => {
  grow();
  await signIn();
  const contact = psql(
    `SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id WHERE o.slug = '${SLUG}' AND c.email = 'perf10@example.org'`,
  );
  const calls = [
    ["Briefing", `/api/orgs/${SLUG}/briefing`],
    ["Contacts, first page", `/api/orgs/${SLUG}/contacts`],
    ["Contacts, search", `/api/orgs/${SLUG}/contacts?q=Person12`],
    ["One contact with history", `/api/orgs/${SLUG}/contacts/${contact}`],
    ["Cases", `/api/orgs/${SLUG}/items`],
    ["Inbox", `/api/ws/${SLUG}/inbox`],
    ["Possible duplicates", `/api/orgs/${SLUG}/duplicates`],
    ["Events", `/api/ws/${SLUG}/events`],
    ["Monthly report", `/api/ws/${SLUG}/reports`],
    ["Booking widget: services", `/api/public/orgs/magnolia-notary/booking`],
    ["Events widget", `/api/public/orgs/bayou-youth/events`],
  ];
  const rows = [];
  for (const [name, url] of calls) {
    const times = [];
    let status = 0;
    for (let i = 0; i < RUNS; i++) {
      const t = performance.now();
      const res = await call("GET", url);
      await res.arrayBuffer();
      times.push(performance.now() - t);
      status = res.status;
    }
    rows.push({ name, status, p50: Math.round(pct(times, 50)), p95: Math.round(pct(times, 95)) });
  }
  let failed = false;
  console.log(`\nAPI (${RUNS} runs each, budget ${BUDGET_MS} ms at p95)`);
  for (const r of rows) {
    const bad = r.status !== 200 || r.p95 > BUDGET_MS;
    failed ||= bad;
    console.log(
      `${bad ? "FAIL" : "ok  "} ${r.name.padEnd(28)} ${String(r.status).padEnd(4)} p50 ${String(r.p50).padStart(4)} ms   p95 ${String(r.p95).padStart(4)} ms`,
    );
  }
  const dist = path.join(__dirname, "..", "packages", "widgets", "dist");
  console.log(`\nWidget scripts (budget ${WIDGET_BUDGET_KB} KB each, gzipped)`);
  for (const f of fs.readdirSync(dist).filter((f) => f.endsWith(".js"))) {
    const raw = fs.readFileSync(path.join(dist, f));
    const kb = require("node:zlib").gzipSync(raw).length / 1024;
    const bad = kb > WIDGET_BUDGET_KB;
    failed ||= bad;
    console.log(
      `${bad ? "FAIL" : "ok  "} ${f.padEnd(16)} ${(raw.length / 1024).toFixed(1).padStart(6)} KB, ${kb.toFixed(1).padStart(5)} KB gzipped`,
    );
  }
  process.exit(failed ? 1 : 0);
})();
