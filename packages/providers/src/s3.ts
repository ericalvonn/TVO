import { createHash, createHmac } from "node:crypto";
import type { FetchLike } from "./calendar.js";
import { MAX_UPLOAD_BYTES, assertOrgKey, type StorageProvider } from "./storage.js";

/**
 * S3-compatible object storage (Cloudflare R2, AWS S3, Backblaze B2 and
 * others), called with fetch and signed with AWS Signature Version 4 (no SDK).
 * The bucket stays private: the API reads and writes with signed requests, and
 * people get short-lived presigned links.
 */

export interface S3Config {
  /** e.g. https://<account>.r2.cloudflarestorage.com or https://s3.us-east-1.amazonaws.com */
  endpoint: string;
  /** "auto" for R2; the bucket's region for S3. */
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Path-style URLs (endpoint/bucket/key). On by default; R2 and B2 use them. */
  pathStyle?: boolean;
}

export class StorageError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) =>
  createHmac("sha256", key).update(data).digest();
/** RFC 3986 encoding, as Signature V4 wants it. Slashes kept in paths. */
const enc = (s: string, keepSlash = false) =>
  encodeURIComponent(s)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(keepSlash ? /%2F/g : /$^/, "/");

export function amzDate(d: Date) {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/**
 * Signature V4 for one request. Returns the signature, the scope and the
 * signed-header list; callers put them in a header or in the query string.
 */
export function signV4(o: {
  method: string;
  host: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service?: string;
  accessKeyId: string;
  secretAccessKey: string;
  date: Date;
}) {
  const service = o.service ?? "s3";
  const stamp = amzDate(o.date);
  const day = stamp.slice(0, 8);
  const scope = `${day}/${o.region}/${service}/aws4_request`;
  const headers: Record<string, string> = { host: o.host };
  for (const [k, v] of Object.entries(o.headers)) headers[k.toLowerCase()] = v.trim();
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");
  const canonicalQuery = Object.keys(o.query)
    .sort()
    .map((k) => `${enc(k)}=${enc(o.query[k]!)}`)
    .join("&");
  const canonical = [
    o.method,
    o.path,
    canonicalQuery,
    names.map((n) => `${n}:${headers[n]}\n`).join(""),
    signedHeaders,
    o.payloadHash,
  ].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n");
  const key = hmac(
    hmac(hmac(hmac(`AWS4${o.secretAccessKey}`, day), o.region), service),
    "aws4_request",
  );
  return {
    signature: createHmac("sha256", key).update(toSign).digest("hex"),
    scope,
    signedHeaders,
    stamp,
    canonicalQuery,
  };
}

const MAX_EXPIRY = 60 * 60;

export class S3StorageProvider implements StorageProvider {
  readonly name = "s3";
  private readonly base: URL;

  constructor(
    private readonly c: S3Config,
    private readonly fetcher: FetchLike = fetch,
    private readonly now = () => new Date(),
  ) {
    this.base = new URL(c.endpoint);
    if (this.base.protocol !== "https:" && this.base.hostname !== "localhost")
      throw new Error("The storage endpoint must use https.");
  }

  private target(key: string) {
    assertOrgKey(key);
    const pathStyle = this.c.pathStyle ?? true;
    const host = pathStyle ? this.base.host : `${this.c.bucket}.${this.base.host}`;
    const path = pathStyle ? `/${enc(this.c.bucket)}/${enc(key, true)}` : `/${enc(key, true)}`;
    return { host, path, origin: `${this.base.protocol}//${host}` };
  }

  private presign(
    method: "GET" | "PUT",
    key: string,
    expiresInSeconds = 300,
    extraQuery: Record<string, string> = {},
    headers: Record<string, string> = {},
  ) {
    const t = this.target(key);
    const ttl = Math.min(Math.max(Math.floor(expiresInSeconds), 1), MAX_EXPIRY);
    const date = this.now();
    const signedNames = ["host", ...Object.keys(headers).map((h) => h.toLowerCase())]
      .sort()
      .join(";");
    const query: Record<string, string> = {
      ...extraQuery,
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": `${this.c.accessKeyId}/${amzDate(date).slice(0, 8)}/${this.c.region}/s3/aws4_request`,
      "X-Amz-Date": amzDate(date),
      "X-Amz-Expires": String(ttl),
      "X-Amz-SignedHeaders": signedNames,
    };
    const s = signV4({
      method,
      host: t.host,
      path: t.path,
      query,
      headers,
      payloadHash: "UNSIGNED-PAYLOAD",
      region: this.c.region,
      accessKeyId: this.c.accessKeyId,
      secretAccessKey: this.c.secretAccessKey,
      date,
    });
    return `${t.origin}${t.path}?${s.canonicalQuery}&X-Amz-Signature=${s.signature}`;
  }

  private async send(
    method: "GET" | "PUT" | "DELETE",
    key: string,
    body?: Uint8Array,
    contentType?: string,
  ) {
    const t = this.target(key);
    const date = this.now();
    const payloadHash = sha256(body ?? "");
    const headers: Record<string, string> = {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate(date),
      ...(contentType ? { "content-type": contentType } : {}),
    };
    const s = signV4({
      method,
      host: t.host,
      path: t.path,
      query: {},
      headers,
      payloadHash,
      region: this.c.region,
      accessKeyId: this.c.accessKeyId,
      secretAccessKey: this.c.secretAccessKey,
      date,
    });
    return this.fetcher(`${t.origin}${t.path}`, {
      method,
      headers: {
        ...headers,
        authorization: `AWS4-HMAC-SHA256 Credential=${this.c.accessKeyId}/${s.scope}, SignedHeaders=${s.signedHeaders}, Signature=${s.signature}`,
      },
      ...(body ? { body: body as unknown as NonNullable<RequestInit["body"]> } : {}),
    });
  }

  async createUploadUrl(opts: {
    key: string;
    contentType: string;
    maxBytes: number;
    expiresInSeconds?: number;
  }) {
    if (opts.maxBytes <= 0 || opts.maxBytes > 50 * 1024 * 1024)
      throw new Error("Uploads are limited to 50 MB.");
    // The content type is signed, so the upload must send the same one.
    return {
      url: this.presign(
        "PUT",
        opts.key,
        opts.expiresInSeconds,
        {},
        { "content-type": opts.contentType },
      ),
      headers: { "content-type": opts.contentType },
    };
  }

  async createDownloadUrl(opts: { key: string; expiresInSeconds?: number; downloadName?: string }) {
    // Always a download, never shown in the browser: uploads can be any file type.
    const name = (opts.downloadName ?? "download").replace(/["\\\r\n]/g, "_");
    return {
      url: this.presign("GET", opts.key, opts.expiresInSeconds, {
        "response-content-disposition": `attachment; filename="${name}"`,
      }),
    };
  }

  async putObject(key: string, body: Uint8Array, contentType: string) {
    if (body.byteLength > MAX_UPLOAD_BYTES) throw new Error("Files are limited to 10 MB.");
    const res = await this.send("PUT", key, body, contentType);
    if (!res.ok) throw new StorageError(res.status, `Storage refused the upload (${res.status}).`);
  }

  async getObject(key: string) {
    const res = await this.send("GET", key);
    if (res.status === 404) return null;
    if (!res.ok)
      throw new StorageError(res.status, `Storage refused the download (${res.status}).`);
    return {
      body: new Uint8Array(await res.arrayBuffer()),
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
    };
  }

  async delete(key: string) {
    const res = await this.send("DELETE", key);
    if (!res.ok && res.status !== 404)
      throw new StorageError(res.status, `Storage refused the delete (${res.status}).`);
  }
}
