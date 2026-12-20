import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Encryptor } from "../src/lib/crypto.js";
import { base32Decode, base32Encode, hotp, matchStep, totp } from "../src/lib/totp.js";
import { loadConfig } from "../src/config.js";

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
