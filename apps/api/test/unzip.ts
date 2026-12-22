import { inflateRawSync } from "node:zlib";

/** Reads a zip made by src/lib/zip.ts (deflate entries, no data descriptors). */
export function zipEntries(buf: Buffer): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extra = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 30, p + 30 + nameLen).toString("utf8");
    const start = p + 30 + nameLen + extra;
    out[name] = inflateRawSync(buf.subarray(start, start + size));
    p = start + size;
  }
  return out;
}
