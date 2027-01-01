import { describe, expect, it } from "vitest";
import { scrubPath, scrubReport, scrubText } from "../src/reporting.js";

describe("error reports hold nothing personal", () => {
  it("takes people's details and secrets out of messages", () => {
    const hidden: [string, string][] = [
      ["No user maria.lopez+1@example.org here", "maria"],
      ["Call 713-555-0142 back", "555"],
      ['invalid input syntax for type uuid: "Maria"', "Maria"],
      ["Unexpected token 'M', \"Maria said hi\" is not valid JSON", "Maria"],
      ["GET https://app.example.com/x?token=abc failed", "abc"],
      ["connect postgres://app:hunter2@db:5432/x", "hunter2"],
      ["Invalid API Key provided: sk_test_51HabcDEFghiJKLmno", "51Habc"],
      ["bad link eyJpIjoiMSJ9.c2lnbmF0dXJlLWhlcmU", "c2lnbmF0"],
      ["row 2f1b6c1e-8d7e-4b8a-9a51-0c6f0d6d2b11 missing", "2f1b6c1e"],
    ];
    for (const [text, secret] of hidden) expect(scrubText(text)).not.toContain(secret);
  });
  it("keeps what's needed to fix the problem", () => {
    expect(scrubText("Cannot read properties of undefined (reading 'dueOn')")).toBe(
      "Cannot read properties of undefined (reading 'dueOn')",
    );
    expect(scrubText('null value in column "org_id" violates not-null constraint')).toContain(
      "org_id",
    );
    expect(scrubText("Storage refused the upload (401).")).toBe(
      "Storage refused the upload (401).",
    );
  });
  it("keeps only the fixed words of an address", () => {
    expect(scrubPath("/w/northside-neighbors/invoices/2f1b6c1e?x=1")).toBe("/w/:x/invoices/:x");
    expect(scrubPath("/northside/invoice/eyJhbGciOi.abc")).toBe("/:x/invoice/:x");
  });
  it("drops every field that isn't on the list", () => {
    const out = JSON.stringify(
      scrubReport({
        event_id: "1",
        user: { email: "maria@example.org", ip_address: "203.0.113.9" },
        request: { url: "https://x/maria", headers: { cookie: "pb.session=1" }, data: "maria" },
        breadcrumbs: [{ message: "maria" }],
        extra: { body: "maria" },
        contexts: { state: "maria" },
        transaction: "/w/maria",
        server_name: "maria",
        something_new: "maria",
        tags: { app: "api", email: "maria@example.org" },
        exception: {
          values: [
            {
              type: "Error",
              value: "for maria@example.org",
              mechanism: { type: "generic", handled: true, data: { body: "maria" } },
              stacktrace: {
                frames: [
                  { filename: "/app/a.ts?maria", lineno: 4, vars: { name: "maria" } },
                  { filename: "https://portal.example.com/org/invoice/maria" },
                ],
              },
            },
          ],
        },
      }),
    );
    expect(out).not.toMatch(/maria|203\.0|cookie/);
    expect(out).toContain('"filename":"/app/a.ts"');
    expect(out).toContain('"infer_ip":"never"');
  });
});
