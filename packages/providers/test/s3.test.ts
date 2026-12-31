/**
 * S3-compatible storage: Signature V4 checked against the worked examples in
 * AWS's documentation, and the adapter's requests through an injected fetch.
 */
import { describe, expect, it } from "vitest";
import {
  S3Bucket,
  S3StorageProvider,
  StorageError,
  signV4,
  storageFrom,
  type FetchLike,
} from "../src/index.js";

// AWS's documentation example credentials and date.
const AWS = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  region: "us-east-1",
  date: new Date("2013-05-24T00:00:00Z"),
};
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("Signature V4", () => {
  it("matches AWS's GET Object example (signed headers)", () => {
    const s = signV4({
      ...AWS,
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      query: {},
      headers: {
        range: "bytes=0-9",
        "x-amz-content-sha256": EMPTY,
        "x-amz-date": "20130524T000000Z",
      },
      payloadHash: EMPTY,
    });
    expect(s.signature).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
    expect(s.signedHeaders).toBe("host;range;x-amz-content-sha256;x-amz-date");
  });

  it("matches AWS's presigned URL example", async () => {
    const p = new S3StorageProvider(
      { ...AWS, endpoint: "https://s3.amazonaws.com", bucket: "examplebucket", pathStyle: false },
      async () => new Response(""),
      () => AWS.date,
    );
    // The example key isn't under orgs/, so sign it directly the same way the provider does.
    const s = signV4({
      ...AWS,
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      query: {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": "AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request",
        "X-Amz-Date": "20130524T000000Z",
        "X-Amz-Expires": "86400",
        "X-Amz-SignedHeaders": "host",
      },
      headers: {},
      payloadHash: "UNSIGNED-PAYLOAD",
    });
    expect(s.signature).toBe("aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
    const url = new URL(
      (await p.createDownloadUrl({ key: "orgs/00000000-0000-4000-8000-000000000001/a.pdf" })).url,
    );
    expect(url.host).toBe("examplebucket.s3.amazonaws.com");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url.searchParams.get("response-content-disposition")).toBe(
      'attachment; filename="download"',
    );
  });
});

const ORG = "11111111-1111-4111-8111-111111111111";
const config = {
  endpoint: "https://acct.r2.cloudflarestorage.com",
  region: "auto",
  bucket: "pb-files",
  accessKeyId: "test-key",
  secretAccessKey: "test-secret",
};
function recorder(status = 200, body: string = "", headers: Record<string, string> = {}) {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const fetcher: FetchLike = async (url, init = {}) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      headers: (init.headers as Record<string, string>) ?? {},
    });
    return new Response(body, { status, headers });
  };
  return { fetcher, calls };
}

describe("S3-compatible storage", () => {
  it("stores, reads and deletes with signed requests, path-style", async () => {
    const r = recorder(200, "hello", { "content-type": "text/plain" });
    const p = new S3StorageProvider(config, r.fetcher);
    const key = `orgs/${ORG}/files/note.txt`;
    await p.putObject(key, new TextEncoder().encode("hello"), "text/plain");
    expect(r.calls[0]).toMatchObject({ method: "PUT", url: `${config.endpoint}/pb-files/${key}` });
    expect(r.calls[0]!.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=test-key\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(r.calls[0]!.headers["x-amz-content-sha256"]).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
    const got = await p.getObject(key);
    expect(new TextDecoder().decode(got!.body)).toBe("hello");
    expect(got!.contentType).toBe("text/plain");
    await p.delete(key);
    expect(r.calls.map((c) => c.method)).toEqual(["PUT", "GET", "DELETE"]);
  });

  it("returns null for a missing object and reports other refusals", async () => {
    expect(
      await new S3StorageProvider(config, recorder(404).fetcher).getObject(`orgs/${ORG}/x`),
    ).toBeNull();
    await expect(
      new S3StorageProvider(config, recorder(403).fetcher).putObject(
        `orgs/${ORG}/x`,
        new Uint8Array(1),
        "text/plain",
      ),
    ).rejects.toBeInstanceOf(StorageError);
  });

  it("presigns short-lived links, with a download name and a signed content type", async () => {
    const p = new S3StorageProvider(config, recorder().fetcher);
    const dl = new URL(
      (
        await p.createDownloadUrl({
          key: `orgs/${ORG}/a.pdf`,
          expiresInSeconds: 99_999,
          downloadName: 'Re"port.pdf',
        })
      ).url,
    );
    expect(dl.pathname).toBe(`/pb-files/orgs/${ORG}/a.pdf`);
    expect(dl.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(dl.searchParams.get("response-content-disposition")).toBe(
      'attachment; filename="Re_port.pdf"',
    );
    expect(dl.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    const up = await p.createUploadUrl({
      key: `orgs/${ORG}/u.png`,
      contentType: "image/png",
      maxBytes: 1000,
    });
    expect(new URL(up.url).searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
  });

  it("keeps every key inside an organization's folder", async () => {
    const p = new S3StorageProvider(config, recorder().fetcher);
    await expect(p.getObject("orgs/../secrets")).rejects.toThrow();
    await expect(p.createDownloadUrl({ key: "other/file" })).rejects.toThrow();
  });

  it("is chosen with STORAGE_PROVIDER=s3, and production needs it", () => {
    expect(() => storageFrom({ NODE_ENV: "production" })).toThrow(/STORAGE_PROVIDER=s3/);
    expect(() => storageFrom({ STORAGE_PROVIDER: "s3", S3_ENDPOINT: "https://x.example" })).toThrow(
      /S3_BUCKET/,
    );
    expect(
      storageFrom({
        STORAGE_PROVIDER: "s3",
        S3_ENDPOINT: "https://x.example",
        S3_BUCKET: "b",
        S3_ACCESS_KEY_ID: "k",
        S3_SECRET_ACCESS_KEY: "s",
      }).name,
    ).toBe("s3");
  });
});

describe("S3Bucket (the backup job's whole-bucket client)", () => {
  const cfg = {
    endpoint: "https://s3.example.test",
    region: "us-west-004",
    bucket: "pb-backups",
    accessKeyId: "KEYID",
    secretAccessKey: "SECRET",
  };

  it("lists every page, decoding names, and signs each request", async () => {
    const seen: string[] = [];
    const pages = [
      `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;2</NextContinuationToken>
        <Contents><Key>files/a &amp; b.pdf</Key><Size>10</Size><LastModified>2026-12-30T01:02:03.000Z</LastModified></Contents>
      </ListBucketResult>`,
      `<ListBucketResult><IsTruncated>false</IsTruncated>
        <Contents><Key>files/c.png</Key><Size>20</Size><LastModified>2026-12-31T01:02:03.000Z</LastModified></Contents>
      </ListBucketResult>`,
    ];
    const fetcher: FetchLike = async (url, init) => {
      seen.push(String(url));
      expect((init?.headers as Record<string, string>).authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=KEYID\/\d{8}\/us-west-004\/s3\/aws4_request/,
      );
      return new Response(pages.shift());
    };
    const b = new S3Bucket(cfg, fetcher);
    const list = await b.list("files/");
    expect(list.map((o) => [o.key, o.size])).toEqual([
      ["files/a & b.pdf", 10],
      ["files/c.png", 20],
    ]);
    expect(list[1]!.lastModified.toISOString()).toBe("2026-12-31T01:02:03.000Z");
    expect(seen[0]).toBe(
      "https://s3.example.test/pb-backups/?list-type=2&max-keys=1000&prefix=files%2F",
    );
    expect(seen[1]).toContain("continuation-token=t%262");
  });

  it("reads, writes and deletes any key, and reports refusals", async () => {
    const calls: [string, string][] = [];
    const fetcher: FetchLike = async (url, init) => {
      calls.push([init?.method ?? "GET", String(url)]);
      if (String(url).endsWith("missing")) return new Response("", { status: 404 });
      if (init?.method === "PUT" && String(url).endsWith("denied"))
        return new Response("", { status: 403 });
      return new Response("hello");
    };
    const b = new S3Bucket(cfg, fetcher);
    expect(new TextDecoder().decode((await b.get("postgres/x.dump.enc"))!)).toBe("hello");
    expect(await b.get("missing")).toBeNull();
    await b.put("files/orgs/1/a.pdf", new Uint8Array([1, 2]));
    await b.delete("files/orgs/1/a.pdf");
    await expect(b.put("denied", new Uint8Array([1]))).rejects.toThrow(
      /pb-backups refused the upload \(403\)/,
    );
    expect(calls.slice(0, 4)).toEqual([
      ["GET", "https://s3.example.test/pb-backups/postgres/x.dump.enc"],
      ["GET", "https://s3.example.test/pb-backups/missing"],
      ["PUT", "https://s3.example.test/pb-backups/files/orgs/1/a.pdf"],
      ["DELETE", "https://s3.example.test/pb-backups/files/orgs/1/a.pdf"],
    ]);
  });

  it("refuses keys that could escape and plain http", async () => {
    const b = new S3Bucket(cfg, async () => new Response(""));
    await expect(b.get("../x")).rejects.toThrow(/Unsafe object key/);
    await expect(b.get("/x")).rejects.toThrow(/Unsafe object key/);
    expect(() => new S3Bucket({ ...cfg, endpoint: "http://s3.example.test" })).toThrow(/https/);
  });
  it("refuses a key with a space or line break before signing", async () => {
    const bucket = new S3Bucket(
      {
        endpoint: "https://s3.example.com",
        region: "us-east-1",
        bucket: "b",
        accessKeyId: "AKIDEXAMPLE\n",
        secretAccessKey: "secret",
      },
      (async () => new Response(null)) as unknown as typeof fetch,
    );
    await expect(bucket.get("k")).rejects.toThrow(
      "The access key ID or secret has a space or line break in it.",
    );
  });
  it("names S3's own error code when a bucket refuses, and nothing else from the body", async () => {
    const bucket = new S3Bucket(
      {
        endpoint: "https://s3.us-east-005.backblazeb2.com",
        region: "us-east-005",
        bucket: "pb-staging-backups",
        accessKeyId: "005exampleKeyId",
        secretAccessKey: "exampleSecret",
      },
      (async () =>
        new Response(
          '<?xml version="1.0"?><Error><Code>NoSuchBucket</Code><Message>Bucket name not found: 005exampleKeyId</Message></Error>',
          { status: 404 },
        )) as unknown as typeof fetch,
    );
    const err = await bucket.put("postgres/a.dump.enc", new Uint8Array([1])).catch((e: Error) => e);
    expect((err as Error).message).toBe(
      "pb-staging-backups refused the upload (404 NoSuchBucket).",
    );
  });
});
