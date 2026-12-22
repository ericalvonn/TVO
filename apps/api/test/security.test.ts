/**
 * Security review checks that run on every build:
 *  - Every API route refuses a visitor who isn't signed in, except the public
 *    ones listed here (each with the reason it's public).
 *  - Responses carry the security headers, and errors never leak internals.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_ROUTES as PUBLIC, forbiddenNumberPaths } from "../src/app.js";
import { Browser, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
beforeAll(async () => {
  h = await harness();
});
afterAll(async () => h.close());

describe("every private route refuses visitors", () => {
  it("covers the whole API", () => {
    expect(h.app.routes.length).toBeGreaterThan(150);
  });

  it("answers 401 without a session", async () => {
    const leaks: string[] = [];
    for (const r of h.app.routes) {
      if (r.method === "OPTIONS" || PUBLIC.some(([re]) => re.test(r.url))) continue;
      const url = r.url
        .replace(/:slug/g, "northside-neighbors")
        .replace(/:[A-Za-z]+/g, "00000000-0000-4000-8000-000000000000")
        .replace(/\*/g, "x");
      const res = await new Browser(h).request(
        r.method as "GET",
        url,
        r.method === "GET" || r.method === "DELETE" ? undefined : {},
      );
      if (res.status !== 401) leaks.push(`${r.method} ${r.url} → ${res.status}`);
    }
    expect(leaks).toEqual([]);
  });
});

describe("responses", () => {
  it("carry security headers and are never cached", async () => {
    const r = await new Browser(h).get("/api/health");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["referrer-policy"]).toBe("same-origin");
    expect(r.headers["x-powered-by"]).toBeUndefined();
  });

  it("don't echo internals on bad input", async () => {
    const r = await new Browser(h).request(
      "POST",
      "/api/public/orgs/northside-neighbors/forms/x/submissions",
      undefined,
      {
        body: "{not json",
        contentType: "application/json",
      },
    );
    expect(r.status).toBeLessThan(500);
    expect(JSON.stringify(r.json)).not.toMatch(/stack|at .*\.ts|SELECT|postgres/i);
  });
});

describe("least data, everywhere people type", () => {
  it("finds SSNs, bank and card numbers in any text field, but not in ids", () => {
    expect(
      forbiddenNumberPaths({
        note: "SSN 123-45-6789",
        nested: [{ text: "card 4111 1111 1111 1111" }],
        phone: "(713) 555-0100",
        messagingServiceSid: "MG123456789abc",
        amountCents: 123456789,
      }),
    ).toEqual(["note", "nested.0.text"]);
  });

  it("refuses a case note with a Social Security number", async () => {
    const olivia = await signedIn(h, "olivia.owner@northside.example.org");
    const c = await h.admin.query(
      "SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id WHERE o.slug = 'northside-neighbors' LIMIT 1",
    );
    const r = await olivia.post(`/api/orgs/northside-neighbors/contacts/${c.rows[0].id}/notes`, {
      body: "Her SSN is 123 45 6789 for the benefits form.",
    });
    expect(r.status).toBe(422);
    expect(r.json.issues[0]).toEqual({
      path: "body",
      message: "Please don't include Social Security, bank or card numbers. We don't keep them.",
    });
  });
});

describe("cross-site requests", () => {
  it("refuses a signed-in change sent from another site, and allows the dashboard's own", async () => {
    const olivia = await signedIn(h, "olivia.owner@northside.example.org");
    const evil = new Browser(h, "https://evil.example.net");
    evil.cookies = olivia.cookies;
    const body = { name: "Cross-site tag" };
    const bad = await evil.post("/api/orgs/northside-neighbors/tags", body);
    expect(bad.status).toBe(403);
    expect(bad.json.error).toBe("cross_site_request");
    const none = await olivia.request(
      "POST",
      "/api/orgs/northside-neighbors/tags",
      body,
      undefined,
      {
        origin: "",
      },
    );
    expect(none.status).toBe(403);
    // Reading is allowed (the browser keeps another site from seeing the answer).
    expect((await evil.get("/api/orgs/northside-neighbors/tags")).status).toBe(200);
    const ok = await olivia.post("/api/orgs/northside-neighbors/tags", body);
    expect(ok.status).toBeLessThan(300);
    await h.admin.query("DELETE FROM tags WHERE name = 'Cross-site tag'");
  });
});
