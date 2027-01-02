/** Shapes the website editing API returns. */
export type Kind = "words" | "button" | "photo" | "gallery" | "notice";
export interface Photo {
  photo?: string;
  src?: string;
  alt: string;
  hide?: boolean;
}
export interface Value extends Partial<Photo> {
  text?: string;
  href?: string;
  photos?: Photo[];
  link?: string;
  linkText?: string;
  until?: string;
}
export interface SiteField {
  id: string;
  kind: Exclude<Kind, "notice">;
  label: string;
  value: Value;
  original: Value;
  changed: boolean;
}
export interface SitePage {
  id: string;
  title: string;
  path: string;
  url: string;
  fields: SiteField[];
  photos: Record<string, string>;
}
export interface SiteChange {
  id: string;
  what: string;
  status: "waiting" | "published" | "declined";
  edits: { field?: string; kind: Kind; label: string; from: Value; to: Value }[];
  note: string;
  undo: boolean;
  at: string;
  by: string | null;
}
export interface Site {
  on: true;
  url: string;
  canPublish: boolean;
  canChange: boolean;
  staffCanSuggest: boolean;
  notice: Value | null;
  pages: { id: string; title: string; path: string; spots: number }[];
  waiting: SiteChange[];
  recent: SiteChange[];
  photos: Record<string, string>;
}

/** Where to show a photo from: ours, or one already on their website. */
export function photoAddress(p: Photo, ours: Record<string, string>, page: string): string | null {
  if (p.photo) return ours[p.photo] ?? null;
  try {
    return p.src ? new URL(p.src, page).toString() : null;
  } catch {
    return null;
  }
}

/** What a change does, in a few words. */
export function inWords(kind: Kind, v: Value): string {
  switch (kind) {
    case "photo":
      return v.hide ? "No photo" : v.alt ? `Photo: ${v.alt}` : "A photo";
    case "gallery":
      return `${v.photos?.length ?? 0} ${v.photos?.length === 1 ? "photo" : "photos"}`;
    case "button":
      return `${v.text ?? ""}${v.href ? ` → ${v.href}` : ""}`;
    case "notice":
      return v.text ? `${v.text}${v.link ? ` (${v.linkText || "Learn more"})` : ""}` : "No message";
    default:
      return v.text ?? "";
  }
}
