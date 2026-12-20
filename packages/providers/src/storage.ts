import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Object storage. Buckets are private; every read and write goes through a
 * short-lived signed URL. Every key starts with the owning organization's id.
 */
export interface StorageProvider {
  readonly name: string;
  createUploadUrl(opts: {
    key: string;
    contentType: string;
    maxBytes: number;
    expiresInSeconds?: number;
  }): Promise<{ url: string; headers: Record<string, string> }>;
  createDownloadUrl(opts: {
    key: string;
    expiresInSeconds?: number;
    downloadName?: string;
  }): Promise<{ url: string }>;
  delete(key: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SAFE_PART = /^[A-Za-z0-9._-]{1,128}$/;

/** Builds `orgs/<orgId>/<parts...>`; rejects anything that could escape the org's prefix. */
export function orgKey(orgId: string, ...parts: string[]): string {
  if (!UUID.test(orgId)) throw new Error("Storage keys need a valid organization id.");
  for (const p of parts) {
    if (!SAFE_PART.test(p) || p === "." || p === "..")
      throw new Error(`Unsafe storage key part: ${p}`);
  }
  return ["orgs", orgId, ...parts].join("/");
}

export function assertOrgKey(key: string): void {
  const [root, orgId, ...rest] = key.split("/");
  if (root !== "orgs" || !orgId) throw new Error("Storage keys must start with orgs/<orgId>/.");
  orgKey(orgId, ...rest);
}

const MAX_EXPIRY = 60 * 60;

/** In-memory store with HMAC-signed, expiring URLs, mirroring how S3 presigning behaves. */
export class MemoryStorageProvider implements StorageProvider {
  readonly name = "memory";
  readonly objects = new Map<string, { contentType: string; body: Uint8Array }>();
  constructor(
    private readonly secret = "memory-storage-secret",
    private readonly now = () => Date.now(),
  ) {}

  private sign(method: string, key: string, expires: number) {
    return createHmac("sha256", this.secret).update(`${method}\n${key}\n${expires}`).digest("hex");
  }
  private url(method: string, key: string, expiresInSeconds = 300) {
    assertOrgKey(key);
    const ttl = Math.min(Math.max(expiresInSeconds, 1), MAX_EXPIRY);
    const expires = Math.floor(this.now() / 1000) + ttl;
    return `https://storage.invalid/${encodeURI(key)}?method=${method}&expires=${expires}&sig=${this.sign(method, key, expires)}`;
  }

  async createUploadUrl(opts: {
    key: string;
    contentType: string;
    maxBytes: number;
    expiresInSeconds?: number;
  }) {
    if (opts.maxBytes <= 0 || opts.maxBytes > 50 * 1024 * 1024)
      throw new Error("Uploads are limited to 50 MB.");
    return {
      url: this.url("PUT", opts.key, opts.expiresInSeconds),
      headers: { "content-type": opts.contentType },
    };
  }
  async createDownloadUrl(opts: { key: string; expiresInSeconds?: number }) {
    return { url: this.url("GET", opts.key, opts.expiresInSeconds) };
  }
  async delete(key: string) {
    assertOrgKey(key);
    this.objects.delete(key);
  }

  /** Checks a signed URL the way the storage service would. */
  verify(url: string, method: "GET" | "PUT"): boolean {
    const u = new URL(url);
    const key = decodeURI(u.pathname.slice(1));
    const expires = Number(u.searchParams.get("expires"));
    const sig = u.searchParams.get("sig") ?? "";
    if (u.searchParams.get("method") !== method || !Number.isFinite(expires)) return false;
    if (expires < Math.floor(this.now() / 1000)) return false;
    const want = Buffer.from(this.sign(method, key, expires));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  }
}
