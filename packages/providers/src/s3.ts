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

/** One request signed with Signature V4 in the Authorization header. */
async function signedFetch(
  c: Pick<S3Config, "region" | "accessKeyId" | "secretAccessKey">,
  fetcher: FetchLike,
  date: Date,
  r: {
    method: string;
    host: string;
    path: string;
    url: string;
    query?: Record<string, string>;
    body?: Uint8Array;
    headers?: Record<string, string>;
  },
) {
  // A key pasted with a space or line break would otherwise fail inside
  // fetch with an error that quotes the whole Authorization header.
  if (/\s/.test(c.accessKeyId) || /\s/.test(c.secretAccessKey))
    throw new Error("The access key ID or secret has a space or line break in it.");
  const payloadHash = sha256(r.body ?? "");
  const headers: Record<string, string> = {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate(date),
    ...r.headers,
  };
  const s = signV4({
    method: r.method,
    host: r.host,
    path: r.path,
    query: r.query ?? {},
    headers,
    payloadHash,
    region: c.region,
    accessKeyId: c.accessKeyId,
    secretAccessKey: c.secretAccessKey,
    date,
  });
  return fetcher(s.canonicalQuery ? `${r.url}?${s.canonicalQuery}` : r.url, {
    method: r.method,
    headers: {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${s.scope}, SignedHeaders=${s.signedHeaders}, Signature=${s.signature}`,
    },
    ...(r.body ? { body: r.body as unknown as NonNullable<RequestInit["body"]> } : {}),
  });
}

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
    return signedFetch(this.c, this.fetcher, this.now(), {
      method,
      host: t.host,
      path: t.path,
      url: `${t.origin}${t.path}`,
      body,
      headers: contentType ? { "content-type": contentType } : {},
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

export interface BucketObject {
  key: string;
  size: number;
  lastModified: Date;
}

const xmlText = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

/**
 * A whole bucket, for the backup job: list, read, write and delete any key.
 * Unlike S3StorageProvider, keys aren't limited to one organization, and
 * objects can be large (up to 5 GB, one request each).
 */
/** "<bucket> refused the upload (404 NoSuchBucket)": S3's own error code says
 * what is wrong (wrong bucket, wrong key, no permission). The code is a fixed
 * word from the S3 API, never a credential; the rest of the body isn't kept. */
async function refusal(res: Response, what: string): Promise<string> {
  const body = await res.text().catch(() => "");
  const code = /<Code>([A-Za-z]{1,64})<\/Code>/.exec(body)?.[1];
  return `${what} (${res.status}${code ? ` ${code}` : ""}).`;
}

export class S3Bucket {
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

  get name() {
    return this.c.bucket;
  }

  private request(
    method: "GET" | "PUT" | "DELETE",
    key: string,
    o: { query?: Record<string, string>; body?: Uint8Array; headers?: Record<string, string> } = {},
  ) {
    if (key && (key.startsWith("/") || key.split("/").includes("..") || key.length > 1024))
      throw new Error(`Unsafe object key: ${key}`);
    const pathStyle = this.c.pathStyle ?? true;
    const host = pathStyle ? this.base.host : `${this.c.bucket}.${this.base.host}`;
    const prefix = pathStyle ? `/${enc(this.c.bucket)}` : "";
    const path = key ? `${prefix}/${enc(key, true)}` : `${prefix}/`;
    return signedFetch(this.c, this.fetcher, this.now(), {
      method,
      host,
      path,
      url: `${this.base.protocol}//${host}${path}`,
      ...o,
    });
  }

  /** Every object under a prefix, following continuation tokens. */
  async list(prefix = ""): Promise<BucketObject[]> {
    const out: BucketObject[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { "list-type": "2", "max-keys": "1000" };
      if (prefix) query.prefix = prefix;
      if (token) query["continuation-token"] = token;
      const res = await this.request("GET", "", { query });
      if (!res.ok)
        throw new StorageError(
          res.status,
          await refusal(res, `${this.c.bucket} refused the listing`),
        );
      const xml = await res.text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const part = m[1]!;
        const field = (name: string) =>
          xmlText(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(part)?.[1] ?? "");
        out.push({
          key: field("Key"),
          size: Number(field("Size")),
          lastModified: new Date(field("LastModified")),
        });
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
        ? xmlText(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "")
        : undefined;
    } while (token);
    return out;
  }

  async get(key: string): Promise<Uint8Array | null> {
    const res = await this.request("GET", key);
    if (res.status === 404) return null;
    if (!res.ok)
      throw new StorageError(
        res.status,
        await refusal(res, `${this.c.bucket} refused the download`),
      );
    return new Uint8Array(await res.arrayBuffer());
  }

  async put(key: string, body: Uint8Array, contentType = "application/octet-stream") {
    if (body.byteLength > 5 * 1024 ** 3) throw new Error("Objects are limited to 5 GB.");
    const res = await this.request("PUT", key, { body, headers: { "content-type": contentType } });
    if (!res.ok)
      throw new StorageError(res.status, await refusal(res, `${this.c.bucket} refused the upload`));
  }

  async delete(key: string) {
    const res = await this.request("DELETE", key);
    if (!res.ok && res.status !== 404)
      throw new StorageError(res.status, await refusal(res, `${this.c.bucket} refused the delete`));
  }
}
