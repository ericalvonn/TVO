import { inflateRawSync } from "node:zlib";

/**
 * Reads a .zip someone uploaded, from its central directory. Limits come first:
 * a small archive can claim to hold gigabytes.
 */
export class BadZip extends Error {}

export function unzip(
  buf: Buffer,
  limit: { files: number; bytes: number } = { files: 200, bytes: 30 * 1024 * 1024 },
): Map<string, Buffer> {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new BadZip("not a zip");
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  let left = limit.bytes;
  try {
    for (let i = 0; i < count; i++) {
      if (buf.readUInt32LE(p) !== 0x02014b50) throw new BadZip("bad entry");
      const flags = buf.readUInt16LE(p + 8);
      const method = buf.readUInt16LE(p + 10);
      const packed = buf.readUInt32LE(p + 20);
      const nameLen = buf.readUInt16LE(p + 28);
      const at = buf.readUInt32LE(p + 42);
      const name = buf
        .subarray(p + 46, p + 46 + nameLen)
        .toString("utf8")
        .replace(/\\/g, "/");
      p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
      // Folders, and the copies a Mac adds beside each file.
      if (name.endsWith("/") || /(^|\/)(__MACOSX\/|\.)/.test(name)) continue;
      if (flags & 1) throw new BadZip("locked");
      if (out.size >= limit.files) throw new BadZip("too many files");
      if (buf.readUInt32LE(at) !== 0x04034b50) throw new BadZip("bad entry");
      const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
      const raw = buf.subarray(start, start + packed);
      if (method !== 0 && method !== 8) throw new BadZip("unknown method");
      if (left <= 0) throw new BadZip("too big");
      const data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: left });
      left -= data.length;
      if (left < 0) throw new BadZip("too big");
      out.set(name, data);
    }
  } catch (e) {
    throw e instanceof BadZip ? e : new BadZip("damaged");
  }
  return out;
}
