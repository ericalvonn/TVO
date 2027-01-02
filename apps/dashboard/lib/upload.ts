import { ApiFailure } from "./api";

const TYPES = ["image/png", "image/jpeg", "application/pdf"];
const MAX = 10 * 1024 * 1024;

/** Sends one file to the API as it is. */
export async function upload<T = unknown>(url: string, file: Blob): Promise<T> {
  if (file.size > MAX) throw new ApiFailure(413, "too_large", "Files can be up to 10 MB.");
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": TYPES.includes(file.type) ? file.type : "application/octet-stream" },
    body: file,
  });
  const d = (await res.json().catch(() => null)) as {
    error?: string;
    message?: string;
    issues?: { path: string; message: string }[];
  } | null;
  if (!res.ok)
    throw new ApiFailure(
      res.status,
      d?.error ?? "error",
      d?.message ?? "We couldn't upload that file.",
      d?.issues,
    );
  return d as T;
}

/**
 * Phone photos are bigger than a receipt needs. Makes them at most 2,000 pixels
 * long, and turns kinds the browser can open (like HEIC on a Mac) into JPEG.
 */
export async function shrinkPhoto(file: File): Promise<Blob> {
  const photo = file.type.startsWith("image/") || /\.hei[cf]$/i.test(file.name);
  const plain = file.type === "image/png" || file.type === "image/jpeg";
  if (!photo || (plain && file.size < 1_500_000)) return file;
  try {
    const img = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return (await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", 0.85))) ?? file;
  } catch {
    return file;
  }
}
