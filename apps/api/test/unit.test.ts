import { forbiddenNumberPaths } from "../src/app.js";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Encryptor } from "../src/lib/crypto.js";
import { base32Decode, base32Encode, hotp, matchStep, otpauthUri, totp } from "../src/lib/totp.js";
import { loadConfig } from "../src/config.js";
import * as m from "../src/domain/messaging.js";
import { stripQuoted } from "../src/routes/communication.js";

const key = () => randomBytes(32).toString("base64");

describe("Encryptor", () => {
  it("round-trips and binds ciphertext to its context", () => {
    const e = new Encryptor(`k1:${key()}`);
    const c = e.encrypt("secret value", "totp:user-a");
    expect(e.decrypt(c, "totp:user-a")).toBe("secret value");
    expect(() => e.decrypt(c, "totp:user-b")).toThrow();
  });

  it("detects tampering", () => {
    const e = new Encryptor(`k1:${key()}`);
    const parts = e.encrypt("secret value", "x").split(".");
    parts[3] = Buffer.from("tampered!!!!").toString("base64url");
    expect(() => e.decrypt(parts.join("."), "x")).toThrow();
  });

  it("rotates keys: old ciphertext still decrypts, new writes use the first key", () => {
    const k0 = key();
    const old = new Encryptor(`k0:${k0}`).encrypt("v", "c");
    const rotated = new Encryptor(`k1:${key()},k0:${k0}`);
    expect(rotated.decrypt(old, "c")).toBe("v");
    expect(rotated.needsRotation(old)).toBe(true);
    expect(rotated.needsRotation(rotated.encrypt("v", "c"))).toBe(false);
  });

  it("rejects short keys", () => {
    expect(() => new Encryptor(`k1:${Buffer.alloc(16).toString("base64")}`)).toThrow(/32 bytes/);
  });
});

describe("TOTP (RFC 4226 / RFC 6238 vectors)", () => {
  const secret = Buffer.from("12345678901234567890");
  it("HOTP", () => {
    expect([0, 1, 2, 3, 9].map((c) => hotp(secret, c))).toEqual([
      "755224",
      "287082",
      "359152",
      "969429",
      "520489",
    ]);
  });
  it("TOTP", () => {
    expect(totp(secret, 59_000, 8)).toBe("94287082");
    expect(totp(secret, 1_111_111_109_000, 8)).toBe("07081804");
    expect(totp(secret, 1_234_567_890_000, 8)).toBe("89005924");
  });
  it("accepts one step of clock drift either way, no more", () => {
    const t = 1_700_000_000_000;
    expect(matchStep(secret, totp(secret, t - 30_000), t)).not.toBeNull();
    expect(matchStep(secret, totp(secret, t + 30_000), t)).not.toBeNull();
    expect(matchStep(secret, totp(secret, t - 90_000), t)).toBeNull();
    expect(matchStep(secret, "12a456", t)).toBeNull();
  });
  it("writes a setup link authenticator apps can read", () => {
    const uri = otpauthUri(secret, "info@example.com", "Proof & Batter");
    expect(uri).not.toContain("+");
    const u = new URL(uri);
    expect(decodeURIComponent(u.pathname)).toContain("Proof & Batter:info@example.com");
    expect(u.searchParams.get("issuer")).toBe("Proof & Batter");
    expect(u.searchParams.get("secret")).toBe(base32Encode(secret));
  });
  it("base32 round-trips", () => {
    const b = randomBytes(20);
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
    expect(base32Encode(Buffer.from("12345678901234567890"))).toBe(
      "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
    );
  });
});

describe("config", () => {
  it("explains what is missing", () => {
    expect(() => loadConfig({})).toThrow(/APP_DATABASE_URL/);
  });
});

describe("campaign email rendering", () => {
  it("fills merge fields, with fallbacks, and leaves unknown ones out", () => {
    expect(m.merge("Hi {{first_name|there}}!", { first_name: "Dana" })).toBe("Hi Dana!");
    expect(m.merge("Hi {{ first_name | there }}!", { first_name: "  " })).toBe("Hi there!");
    expect(m.merge("From {{org_name}}", { org_name: "Crumb" })).toBe("From Crumb");
    expect(m.merge("Code {{coupon|none}}", {})).toBe("Code none");
    expect(m.unknownMergeFields(["{{first_name}} {{coupon}}", "{{secret_field|x}}"])).toEqual([
      "coupon",
      "secret_field",
    ]);
  });

  it("escapes what people typed, and keeps the footer", () => {
    const out = m.renderEmail({
      subject: "Hello\r\nBcc: x@example.com",
      blocks: [
        { type: "heading", text: "<b>Sale</b>" },
        { type: "paragraph", text: "One\n\nTwo & three" },
        { type: "button", text: "Shop", url: 'https://x.test/?a=1&b="2"' },
      ],
      vars: { first_name: "<script>" },
      orgName: "Crumb & Copper",
      mailingAddress: "100 Example St",
      unsubscribeUrl: "https://p.test/u#t=1",
    });
    expect(out.subject).toBe("Hello Bcc: x@example.com");
    expect(out.html).toContain("&lt;b&gt;Sale&lt;/b&gt;");
    expect(out.html).toContain("Two &amp; three");
    expect(out.html).toContain('href="https://x.test/?a=1&amp;b=&quot;2&quot;"');
    expect(out.html).toContain("100 Example St");
    expect(out.html).toContain("Unsubscribe from these emails");
    expect(out.text).toContain("Shop: https://x.test/");
    expect(out.text).toContain("Unsubscribe: https://p.test/u#t=1");
    expect(
      m.blocksSchema.safeParse([{ type: "button", text: "x", url: "javascript:alert(1)" }]).success,
    ).toBe(false);
  });

  it("builds and reads reply addresses, and the From line", () => {
    const key = "a".repeat(64);
    expect(m.replyAddress("in.example.test", key)).toBe(`reply+${key}@in.example.test`);
    expect(m.replyAddress(undefined, key)).toBeNull();
    expect(m.replyKeyFrom([`Team <reply+${key}@IN.example.test>`], "in.example.test")).toBe(key);
    expect(m.replyKeyFrom([`reply+${key}@other.test`], "in.example.test")).toBeNull();
    expect(m.fromFor("P&B <notify@mail.test>", 'Crumb "&" Copper')).toBe(
      '"Crumb & Copper" <notify@mail.test>',
    );
  });

  it("drops the quoted history from replies", () => {
    expect(stripQuoted("Yes please\n\nOn Mon, Jan 4 at 9:00 AM Sky wrote:\n> old")).toBe(
      "Yes please",
    );
    expect(stripQuoted("Thanks\n> quoted\nmore")).toBe("Thanks\nmore");
    expect(stripQuoted("> only quoted")).toBe("> only quoted");
  });
});

describe("numbers we never keep", () => {
  it("doesn't mistake our own record ids for a card number", () => {
    const id = "41111111-1111-4111-8111-111111111111";
    expect(forbiddenNumberPaths({ ids: [id], page: id })).toEqual([]);
    expect(forbiddenNumberPaths({ note: `card 4111 1111 1111 1111` })).toEqual(["note"]);
    expect(forbiddenNumberPaths({ note: `${id} 123-45-6789` })).toEqual(["note"]);
  });
});
