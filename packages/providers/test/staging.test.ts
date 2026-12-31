/** Staging email: only the allowed domains reach the real provider. */
import { describe, expect, it } from "vitest";
import { MemoryEmailProvider, StagingEmailFilter, stagingEmail } from "../src/index.js";

const msg = (to: string) => ({ to, subject: "Hello", text: "Hi", tags: { kind: "reminder" } });

describe("staging email", () => {
  it("passes addresses on the allowed domain and drops the rest", async () => {
    const inner = new MemoryEmailProvider();
    const lines: string[] = [];
    const f = new StagingEmailFilter(inner, ["theproofandbatter.com"], (l) => lines.push(l));
    await f.send(msg("staging-owner@theproofandbatter.com"));
    await f.send(msg("Info <INFO@TheProofAndBatter.com>"));
    const dropped = await f.send(msg("olivia.owner@northside.example.org"));
    await f.send(msg("someone@theproofandbatter.com.example.org"));
    await f.send(msg("someone@sub.theproofandbatter.com"));
    expect(inner.outbox.map((m) => m.to)).toEqual([
      "staging-owner@theproofandbatter.com",
      "Info <INFO@TheProofAndBatter.com>",
    ]);
    expect(dropped.id).toMatch(/^staging_dropped_/);
    expect(lines).toHaveLength(3);
    // The log names neither the recipient nor the content.
    for (const l of lines) {
      expect(l).not.toMatch(/northside|olivia|Hello|Hi\b|sub\./);
      expect(l).toMatch(/kind=reminder/);
    }
  });

  it("is on only for PB_ENVIRONMENT=staging", () => {
    const inner = new MemoryEmailProvider();
    expect(stagingEmail({}, inner)).toBe(inner);
    expect(stagingEmail({ PB_ENVIRONMENT: "production" }, inner)).toBe(inner);
    expect(stagingEmail({ PB_ENVIRONMENT: "staging" }, inner)).toBeInstanceOf(StagingEmailFilter);
    expect(() => stagingEmail({ PB_ENVIRONMENT: "stage" }, inner)).toThrow(/PB_ENVIRONMENT/);
  });

  it("uses STAGING_EMAIL_DOMAINS when set", async () => {
    const inner = new MemoryEmailProvider();
    const f = stagingEmail(
      { PB_ENVIRONMENT: "staging", STAGING_EMAIL_DOMAINS: "example.com, @test.example" },
      inner,
    ) as StagingEmailFilter;
    expect(f.allows("a@example.com")).toBe(true);
    expect(f.allows("a@test.example")).toBe(true);
    expect(f.allows("a@theproofandbatter.com")).toBe(false);
    expect(() =>
      stagingEmail({ PB_ENVIRONMENT: "staging", STAGING_EMAIL_DOMAINS: " , " }, inner),
    ).toThrow(/at least one domain/);
  });
});
