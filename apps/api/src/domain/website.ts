import { z } from "zod";
import {
  applyEdits,
  attr,
  escapeAttr,
  isElement,
  parseHtml,
  textOf,
  walk,
  type Edit,
  type Element,
  type Node,
} from "../lib/html.js";

/**
 * A client's website page: finding the words and photos they could change, and
 * marking the ones the studio picked. The page's own file is only ever added to.
 */

export type Kind = "words" | "button" | "photo" | "gallery";

const href = z
  .string()
  .trim()
  .max(500)
  .refine(
    (u) => !u || /^(https?:\/\/[^\s]+|mailto:[^\s]+|tel:[+\d().\s-]+|[/#][^\s]*)$/i.test(u),
    "Use a full link starting with https://, a page like /contact, an email link or a phone link.",
  );
const words = z.string().trim().max(5000, "Keep it under 5,000 characters.");
const alt = z.string().trim().max(300).default("");
/** One we hold, or one that was already on the site. */
const photo = z
  .object({ photo: z.string().uuid().optional(), src: z.string().max(1000).optional(), alt })
  .strict()
  .refine((p) => Boolean(p.photo) !== Boolean(p.src), "Choose a photo.");

export const VALUES = {
  words: z.object({ text: words.min(1, "Write something, or keep what was there.") }).strict(),
  button: z.object({ text: words.min(1, "Write the button's words.").max(120), href }).strict(),
  photo: z
    .object({
      photo: z.string().uuid().optional(),
      src: z.string().max(1000).optional(),
      alt,
      hide: z.boolean().optional(),
    })
    .strict()
    .refine((p) => Boolean(p.photo) !== Boolean(p.src), "Choose a photo."),
  gallery: z.object({ photos: z.array(photo).min(1, "Keep at least one photo.").max(40) }).strict(),
} as const;

export const NoticeValue = z.union([
  z.object({}).strict(),
  z
    .object({
      text: z.string().trim().min(1, "Write the message.").max(300),
      link: href.default(""),
      linkText: z.string().trim().max(80).default(""),
      until: z
        .string()
        .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Choose a date.")
        .default(""),
    })
    .strict(),
]);

/** The address of a page the way visitors see it: no file name, no slash at the end. */
export function pagePath(p: string): string {
  const path = p
    .split(/[?#]/)[0]!
    .replace(/\/{2,}/g, "/")
    .replace(/\/index\.(html?|php)$/i, "/")
    .replace(/(.)\/$/, "$1");
  return path.startsWith("/") ? path : `/${path}`;
}

export interface Found {
  /** Which element it is, counting from the top of the page. */
  spot: number;
  kind: Kind;
  tag: string;
  value: Record<string, unknown>;
  /** Already marked with this key. */
  key: string | null;
  /** It has a link or styling inside that new words would replace. */
  mixed: boolean;
  /** The photo group it's part of. */
  inside: number | null;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const keyOf = (e: Element) => {
  const k =
    attr(e, "data-pb-edit") ?? /(?:^|\s)pb-edit-([a-z0-9-]+)/.exec(attr(e, "class") ?? "")?.[1];
  return k && /^[a-z0-9][a-z0-9-]{0,79}$/.test(k) ? k : null;
};
const children = (e: Element) => e.childNodes.filter(isElement);
const inner = (n: Node, tag: string): Element[] => {
  const out: Element[] = [];
  walk(n, (e) => e !== n && e.tagName === tag && out.push(e));
  return out;
};
/** Words with the line breaks the page shows. */
function lines(e: Element): string {
  const go = (n: Node): string =>
    isElement(n) && n.tagName === "br"
      ? "\n"
      : isElement(n) && n !== e
        ? n.childNodes.map(go).join("")
        : isElement(n)
          ? n.childNodes.map(go).join("")
          : textOf(n).replace(/\s+/g, " ");
  return go(e)
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .trim();
}
const WORDS = /^(h[1-6]|p|blockquote|figcaption|li|dt|dd|summary)$/;
const isButton = (e: Element) =>
  e.tagName === "button" ||
  (e.tagName === "a" && /\b(btn|button|cta|wp-block-button__link)/i.test(attr(e, "class") ?? ""));
const isGallery = (e: Element) => {
  const c = children(e);
  return (
    c.length >= 2 &&
    !/^(body|main|html|head|picture)$/.test(e.tagName) &&
    c.every((x) => (x.tagName === "img" ? 1 : inner(x, "img").length) === 1 && !squash(textOf(x)))
  );
};
const photoOf = (e: Element) => ({
  src: (attr(e, "src") ?? "").slice(0, 1000),
  alt: squash(attr(e, "alt") ?? "").slice(0, 300),
});
const goodPhoto = (p: { src: string }) => Boolean(p.src) && !p.src.startsWith("data:");

export function scanPage(html: string): { title: string; script: boolean; found: Found[] } {
  const found: Found[] = [];
  let title = "";
  let script = false;
  let spot = -1;
  const spots = new Map<Element, number>();
  const doc = parseHtml(html);
  walk(doc, (e) => spots.set(e, ++spot));
  const galleries = new Map<Element, number>();
  walk(doc, (e) => {
    const at = spots.get(e)!;
    if (e.tagName === "title") {
      const t = e.childNodes[0];
      if (t && "value" in t && !title) title = squash(t.value).slice(0, 120);
    }
    if (e.tagName === "script" && /\/widgets\/site\.js/.test(attr(e, "src") ?? "")) script = true;
    if (!e.sourceCodeLocation?.startTag && e.tagName !== "img") return;
    let group: number | null = null;
    for (let p: Node | null = e.parentNode; p; p = "parentNode" in p ? p.parentNode : null)
      if (isElement(p) && galleries.has(p)) group = galleries.get(p)!;
    const key = keyOf(e);
    const add = (kind: Kind, value: Record<string, unknown>, mixed = false) =>
      found.push({ spot: at, kind, tag: e.tagName, value, key, mixed, inside: group });
    if (e.tagName === "img") {
      const p = photoOf(e);
      if (goodPhoto(p)) add("photo", p);
    } else if (isButton(e)) {
      const text = lines(e);
      if (text)
        add(
          "button",
          { text, href: e.tagName === "a" ? (attr(e, "href") ?? "") : "" },
          children(e).some((c) => c.tagName !== "br"),
        );
    } else if (isGallery(e)) {
      const photos = children(e)
        .map((c) => photoOf(c.tagName === "img" ? c : inner(c, "img")[0]!))
        .filter(goodPhoto);
      if (photos.length >= 2) {
        galleries.set(e, at);
        add("gallery", { photos });
      }
    } else if (WORDS.test(e.tagName) || key) {
      // A list item or quote made of other pieces: the pieces are offered instead.
      if (
        !key &&
        children(e).some((c) => WORDS.test(c.tagName) || /^(ul|ol|div|img)$/.test(c.tagName))
      )
        return;
      const text = lines(e);
      if (text)
        add(
          "words",
          { text: text.slice(0, 5000) },
          children(e).some((c) => c.tagName !== "br"),
        );
    }
  });
  return { title, script, found };
}

export interface Mark {
  spot: number;
  key: string;
  kind: Kind;
  live: Record<string, unknown> | null;
}

/**
 * The page's file with its spots marked and the script added, ready to go back on
 * the website. What's published now is written in too, so the page is right even
 * before the script runs.
 */
export function markPage(
  html: string,
  marks: Mark[],
  o: { script: string; photoUrl: (id: string) => string },
): string {
  const edits: Edit[] = [];
  const at = new Map(marks.map((m) => [m.spot, m]));
  let spot = -1;
  let head: number | null = null;
  let has = false;
  walk(parseHtml(html), (e) => {
    const m = at.get(++spot);
    const loc = e.sourceCodeLocation;
    if (e.tagName === "head" && loc?.endTag) head = loc.endTag.startOffset;
    if (e.tagName === "script" && /\/widgets\/site\.js/.test(attr(e, "src") ?? "")) has = true;
    const tag = loc && ("startTag" in loc && loc.startTag ? loc.startTag : loc);
    if (!m || !loc || !tag) return;
    const afterName = tag.startOffset + 1 + e.tagName.length;
    const attrs: string[] = [];
    const set = (name: string, value: string) => {
      const was = loc.attrs?.[name];
      const text = `${name}="${escapeAttr(value)}"`;
      if (was) edits.push({ from: was.startOffset, to: was.endOffset, text });
      else attrs.push(text);
    };
    set("data-pb-edit", m.key);
    const v = m.live as {
      text?: string;
      href?: string;
      photo?: string;
      src?: string;
      alt?: string;
    } | null;
    if (v && (m.kind === "words" || m.kind === "button")) {
      if (m.kind === "button" && e.tagName === "a" && v.href) set("href", v.href);
      const end = "endTag" in loc ? loc.endTag : undefined;
      if (end)
        edits.push({
          from: tag.endOffset,
          to: end.startOffset,
          text: escapeAttr(v.text ?? "").replace(/\n/g, "<br>"),
        });
    } else if (v && m.kind === "photo") {
      if (v.photo) {
        set("src", o.photoUrl(v.photo));
        if (attr(e, "srcset") !== undefined) set("srcset", "");
      }
      set("alt", v.alt ?? "");
    }
    edits.push({ from: afterName, to: afterName, text: attrs.length ? ` ${attrs.join(" ")}` : "" });
  });
  if (!has) {
    const i = head ?? html.search(/<\/body/i);
    const where = i >= 0 ? i : html.length;
    edits.push({ from: where, to: where, text: `${o.script}\n` });
  }
  return applyEdits(html, edits);
}

/** A key people can read, unique within the site. */
export function newKey(path: string, label: string, taken: Set<string>): string {
  const slug = (s: string) =>
    s
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const base =
    `${(path === "/" ? "home" : slug(path).slice(0, 30)) || "page"}-${slug(label).slice(0, 40) || "spot"}`.replace(
      /-+$/,
      "",
    );
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
  taken.add(key);
  return key;
}
