import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Field encryption for secrets we must keep (two-factor secrets now, calendar
 * tokens in Phase 2). AES-256-GCM with a key ring so keys can be rotated:
 * the first key encrypts, every key can decrypt. `context` is bound as
 * additional data so a ciphertext copied to another row will not decrypt.
 *
 * Format: v1.<keyId>.<iv>.<ciphertext>.<tag>  (base64url parts)
 */
export class Encryptor {
  private readonly keys = new Map<string, Buffer>();
  private readonly activeId: string;

  constructor(keyRing: string) {
    const entries = keyRing
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!entries.length) throw new Error("ENCRYPTION_KEYS is empty.");
    for (const entry of entries) {
      const [id, b64] = entry.split(":");
      if (!id || !b64 || !/^[a-z0-9]{1,16}$/i.test(id))
        throw new Error("ENCRYPTION_KEYS entries must look like keyId:base64key.");
      const key = Buffer.from(b64, "base64");
      if (key.length !== 32) throw new Error(`Encryption key ${id} must be 32 bytes.`);
      this.keys.set(id, key);
    }
    this.activeId = entries[0]!.split(":")[0]!;
  }

  encrypt(plaintext: string, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.keys.get(this.activeId)!, iv);
    cipher.setAAD(Buffer.from(context));
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return [
      "v1",
      this.activeId,
      iv.toString("base64url"),
      ct.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
    ].join(".");
  }

  decrypt(payload: string, context: string): string {
    const [v, id, iv, ct, tag] = payload.split(".");
    if (v !== "v1" || !id || !iv || !ct || !tag) throw new Error("Unrecognised ciphertext.");
    const key = this.keys.get(id);
    if (!key) throw new Error(`No key ${id} to decrypt with.`);
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(ct, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  }

  /** True when the payload was written with an older key and should be re-encrypted. */
  needsRotation(payload: string): boolean {
    return payload.split(".")[1] !== this.activeId;
  }
}
