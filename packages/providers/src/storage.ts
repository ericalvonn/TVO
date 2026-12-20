import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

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
  /** Stores an object the API has already checked (server-side upload). */
  putObject(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** Reads an object back, or null when it is not there. */
  getObject(key: string): Promise<{ body: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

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
  async putObject(key: string, body: Uint8Array, contentType: string) {
    assertOrgKey(key);
    if (body.byteLength > MAX_UPLOAD_BYTES) throw new Error("Files are limited to 10 MB.");
    this.objects.set(key, { body, contentType });
  }
  async getObject(key: string) {
    assertOrgKey(key);
    return this.objects.get(key) ?? null;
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

/**
 * Development and test storage on local disk. Download links point back at the
 * API (`/api/storage/object`), which checks the signature and expiry before
 * serving the file. Not for production: Railway disks are not backed up with
 * the database. Swap for an S3-compatible provider when one is chosen.
 */
export class LocalDiskStorageProvider implements StorageProvider {
  readonly name = "local-disk";
  constructor(
    private readonly dir: string,
    private readonly secret: string,
    private readonly baseUrl = "",
    private readonly now = () => Date.now(),
  ) {
    if (secret.length < 16)
      throw new Error("STORAGE_SIGNING_SECRET must be at least 16 characters.");
  }

  private sign(method: string, key: string, expires: number) {
    return createHmac("sha256", this.secret).update(`${method}\n${key}\n${expires}`).digest("hex");
  }
  private file(key: string) {
    assertOrgKey(key);
    return path.join(this.dir, ...key.split("/"));
  }
  private link(method: string, key: string, expiresInSeconds = 300, downloadName?: string) {
    assertOrgKey(key);
    const ttl = Math.min(Math.max(expiresInSeconds, 1), MAX_EXPIRY);
    const expires = Math.floor(this.now() / 1000) + ttl;
    const q = new URLSearchParams({
      key,
      method,
      expires: String(expires),
      sig: this.sign(method, key, expires),
    });
    if (downloadName) q.set("name", downloadName);
    return `${this.baseUrl}/api/storage/object?${q.toString()}`;
  }

  async createUploadUrl(opts: {
    key: string;
    contentType: string;
    maxBytes: number;
    expiresInSeconds?: number;
  }) {
    return {
      url: this.link("PUT", opts.key, opts.expiresInSeconds),
      headers: { "content-type": opts.contentType },
    };
  }
  async createDownloadUrl(opts: { key: string; expiresInSeconds?: number; downloadName?: string }) {
    return { url: this.link("GET", opts.key, opts.expiresInSeconds, opts.downloadName) };
  }
  async putObject(key: string, body: Uint8Array, contentType: string) {
    if (body.byteLength > MAX_UPLOAD_BYTES) throw new Error("Files are limited to 10 MB.");
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, body);
    await writeFile(`${f}.type`, contentType);
  }
  async getObject(key: string) {
    const f = this.file(key);
    try {
      const [body, contentType] = await Promise.all([readFile(f), readFile(`${f}.type`, "utf8")]);
      return { body: new Uint8Array(body), contentType };
    } catch {
      return null;
    }
  }
  async delete(key: string) {
    const f = this.file(key);
    await rm(f, { force: true });
    await rm(`${f}.type`, { force: true });
  }

  /** Checks a link this provider made. Returns the key when it is valid. */
  verify(params: URLSearchParams, method: "GET" | "PUT"): string | null {
    const key = params.get("key") ?? "";
    const expires = Number(params.get("expires"));
    const sig = params.get("sig") ?? "";
    if (params.get("method") !== method || !Number.isFinite(expires)) return null;
    if (expires < Math.floor(this.now() / 1000)) return null;
    try {
      assertOrgKey(key);
    } catch {
      return null;
    }
    const want = Buffer.from(this.sign(method, key, expires));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got) ? key : null;
  }
}
