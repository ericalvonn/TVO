import { parse, type DefaultTreeAdapterMap } from "parse5";

/**
 * Reading HTML someone else wrote, and changing small parts of it in place. Edits
 * are made to the original text by position, so everything around them, including
 * the comments old email apps need, stays exactly as it was.
 */
export type Node = DefaultTreeAdapterMap["node"];
export type Element = DefaultTreeAdapterMap["element"];

export const isElement = (n: Node): n is Element => "tagName" in n;
export const attr = (e: Element, name: string) => e.attrs.find((a) => a.name === name)?.value;

export const parseHtml = (html: string) => parse(html, { sourceCodeLocationInfo: true });

export function walk(n: Node, fn: (e: Element) => void) {
  if (isElement(n)) fn(n);
  if ("childNodes" in n) for (const c of n.childNodes) walk(c, fn);
  if (isElement(n) && n.tagName === "template" && "content" in n)
    for (const c of (n.content as { childNodes: Node[] }).childNodes) walk(c, fn);
}

export function textOf(n: Node): string {
  if (n.nodeName === "#text") return (n as DefaultTreeAdapterMap["textNode"]).value;
  if (isElement(n) && ["script", "style", "head", "title"].includes(n.tagName)) return "";
  return "childNodes" in n ? n.childNodes.map(textOf).join("") : "";
}

const BLOCK = /^(p|div|h[1-6]|li|tr|table|section|article|header|footer|blockquote|hr|br)$/;

/** The words of an email for people who read plain text, with links written out. */
export function plainText(html: string): string {
  const out: string[] = [];
  const go = (n: Node) => {
    if (n.nodeName === "#text")
      out.push((n as DefaultTreeAdapterMap["textNode"]).value.replace(/\s+/g, " "));
    else if (isElement(n)) {
      if (["script", "style", "head", "title"].includes(n.tagName)) return;
      if (/display\s*:\s*none/i.test(attr(n, "style") ?? "")) return;
      if (n.tagName === "img") {
        const alt = attr(n, "alt")?.trim();
        if (alt) out.push(alt);
        return;
      }
      if (BLOCK.test(n.tagName)) out.push("\n");
      if (n.tagName === "li") out.push("- ");
      n.childNodes.forEach(go);
      const href = n.tagName === "a" ? attr(n, "href")?.trim() : "";
      if (href && !href.startsWith("#") && textOf(n).trim() !== href) out.push(` (${href})`);
      if (BLOCK.test(n.tagName)) out.push("\n");
    } else if ("childNodes" in n) n.childNodes.forEach(go);
  };
  go(parseHtml(html));
  return out
    .join("")
    .split("\n")
    .map((l) => l.replace(/(?:[ \t\u00a0\u200c]|\u034f)+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface Edit {
  from: number;
  to: number;
  text: string;
}
/** Applies edits that don't overlap. */
export function applyEdits(html: string, edits: Edit[]): string {
  let out = "";
  let at = 0;
  for (const e of [...edits].sort((a, b) => a.from - b.from)) {
    if (e.from < at) continue;
    out += html.slice(at, e.from) + e.text;
    at = e.to;
  }
  return out + html.slice(at);
}

export const escapeAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** An edit that sets an attribute an element already has. */
export function setAttr(e: Element, name: string, value: string): Edit | null {
  const at = e.sourceCodeLocation?.attrs?.[name];
  return at
    ? { from: at.startOffset, to: at.endOffset, text: `${name}="${escapeAttr(value)}"` }
    : null;
}
