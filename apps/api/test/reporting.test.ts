import { createTransport } from "@sentry/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { finishReporting, startReporting } from "../src/lib/reporting.js";
import { ApiError } from "../src/lib/http.js";
import { harness, type Harness } from "./harness.js";

/** What really leaves the API, read from Sentry's own sending step. */
const sent: string[] = [];
let h: Harness;

beforeAll(async () => {
  const report = startReporting(
    { SENTRY_DSN: "https://public@sentry.invalid/1", PB_ENVIRONMENT: "staging" },
    (o) =>
      createTransport(o, async (r) => {
        sent.push(typeof r.body === "string" ? r.body : new TextDecoder().decode(r.body));
        return { statusCode: 200 };
      }),
  );
  h = await harness({
    report,
    routes: (server) => {
      server.post("/api/public/boom/:token", async (req) => {
        const b = req.body as { name: string; email: string };
        throw new Error(`Could not save ${b.email} with key sk_test_51HabcDEFghiJKLmno`, {
          cause: new Error("phone 713-555-0142"),
        });
      });
      server.get("/api/public/refused", async () => {
        throw new ApiError(404, "not_found");
      });
    },
  });
});
afterAll(() => h.close());

describe("error reporting", () => {
  it("does nothing without SENTRY_DSN", () => {
    expect(() => startReporting({})(new Error("x"))).not.toThrow();
  });
  it("reports a server error with its route and nothing about the person", async () => {
    const res = await h.app.server.inject({
      method: "POST",
      url: "/api/public/boom/tok_secret123?email=maria@example.org",
      headers: { cookie: "pb.session_token=abc123", "user-agent": "MariaPhone" },
      payload: { name: "Maria Lopez", email: "maria@example.org" },
    });
    expect(res.statusCode).toBe(500);
    await h.app.server.inject({ url: "/api/public/refused" });
    await finishReporting();
    expect(sent).toHaveLength(1);
    const body = sent[0]!;
    expect(body).toContain("/api/public/boom/:token");
    expect(body).toContain("Could not save [email]");
    expect(body).toContain('"environment":"staging"');
    expect(body).not.toMatch(/maria|lopez|tok_secret|abc123|sk_test|555-0142|127\.0\.0\.1/i);
  });
});
