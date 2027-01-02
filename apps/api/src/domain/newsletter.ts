import { escapeHtml } from "../auth/emails.js";
import { BadZip, unzip } from "../lib/unzip.js";
import {
  applyEdits,
  attr,
  parseHtml,
  plainText,
  setAttr,
  textOf,
  walk,
  type Edit,
} from "../lib/html.js";
import { merge, unknownMergeFields, type MergeVars } from "./messaging.js";

/**
 * A newsletter the studio designed by hand: one HTML file, or a ZIP with its
 * pictures. We check it, host the pictures, and make sure it carries what every
 * marketing email must: a way to unsubscribe and the sender's mailing address.
 */

export const UNSUBSCRIBE = "{{unsubscribe_url}}";
export const ADDRESS = "{{mailing_address}}";

export interface Check {
  ok: boolean;
  /** Stops it from being sent until it's fixed. */
  must: boolean;
  what: string;
  detail: string;
}
export interface Picture {
  /** How the HTML names it, so the same file is stored once. */
  key: string;
  name: string;
  type: string;
  data: Buffer;
}
export interface Design {
  html: string;
  plain: string;
  checks: Check[];
  pictures: Picture[];
}

export class BadDesign extends Error {}

/** What a file really is, by its first bytes. */
export function pictureType(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString() === "WEBP")
    return "image/webp";
  return null;
}

/** The HTML and the files beside it. */
export function openUpload(body: Buffer): {
  html: string;
  files: Map<string, Buffer>;
  dir: string;
} {
  if (body.length > 4 && body.readUInt32LE(0) === 0x04034b50) {
    let files: Map<string, Buffer>;
    try {
      files = unzip(body);
    } catch (e) {
      if (e instanceof BadZip)
        throw new BadDesign("We couldn't open that ZIP. Make it again and retry.");
      throw e;
    }
    const pages = [...files.keys()].filter((n) => /\.html?$/i.test(n));
    // The page nearest the top; index.html wins a tie.
    pages.sort(
      (a, b) =>
        a.split("/").length - b.split("/").length ||
        Number(/index\.html?$/i.test(b)) - Number(/index\.html?$/i.test(a)) ||
        a.localeCompare(b),
    );
    if (!pages[0]) throw new BadDesign("That ZIP has no HTML file in it.");
    if (
      pages.length > 1 &&
      pages[0].split("/").length === pages[1]!.split("/").length &&
      !/index\.html?$/i.test(pages[0])
    )
      throw new BadDesign("That ZIP has more than one HTML file. Keep only the newsletter.");
    const page = pages[0];
    return {
      html: files.get(page)!.toString("utf8"),
      files,
      dir: page.includes("/") ? page.slice(0, page.lastIndexOf("/") + 1) : "",
    };
  }
  const html = body.toString("utf8");
  if (!/<(html|body|table|div|p)\b/i.test(html))
    throw new BadDesign("That isn't an HTML file or a ZIP.");
  return { html, files: new Map(), dir: "" };
}

/** Tags other email tools use, in our words. */
function ourTags(html: string): string {
  return html
    .replace(
      /\*\|UNSUB(SCRIBE)?\|\*|\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}|%unsubscribe_url%|\{\{\s*unsubscribe(_link|_url)?\s*\}\}|\{\$unsubscribe\}/gi,
      UNSUBSCRIBE,
    )
    .replace(
      /\*\|(HTML:)?LIST_ADDRESS(_HTML)?\|\*|\*\|LIST:ADDRESS\|\*|\{\{\s*(mailing_)?address\s*\}\}/gi,
      ADDRESS,
    )
    .replace(/\*\|FNAME\|\*/gi, "{{first_name}}")
    .replace(/\*\|LNAME\|\*/gi, "{{last_name}}");
}

const plural = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** `host(picture)` says where each picture will live. */
export function prepareDesign(body: Buffer, host: (p: Picture) => string): Design {
  const up = openUpload(body);
  let html = ourTags(up.html.replace(/^\uFEFF/, ""));
  if (html.length > 500_000)
    throw new BadDesign("That file is too big for an email. Keep pictures as files in the ZIP.");

  const pictures = new Map<string, Picture>();
  const missing = new Set<string>();
  const outside = new Set<string>();
  const unsafe = new Set<string>();
  /** The address a picture should have, or null to leave it alone. */
  const address = (src: string): string | null => {
    const s = src.trim();
    if (!s) return null;
    let p: Picture | undefined = pictures.get(s);
    if (!p) {
      let data: Buffer | undefined;
      let name = "picture";
      const inline = /^data:image\/[a-z+]+;base64,(.+)$/is.exec(s);
      if (inline) data = Buffer.from(inline[1]!, "base64");
      else if (/^https:\/\//i.test(s)) {
        outside.add(s);
        return null;
      } else if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
        unsafe.add("a picture that isn't on a secure (https) address");
        return null;
      } else {
        let path = s.split(/[?#]/)[0]!;
        try {
          path = decodeURIComponent(path);
        } catch {
          // Not encoded: use it as written.
        }
        const parts: string[] = [];
        for (const x of `${up.dir}${path.replace(/^\.?\//, "")}`.split("/"))
          if (x === "..") parts.pop();
          else if (x !== ".") parts.push(x);
        name = parts.at(-1) ?? name;
        data = up.files.get(parts.join("/"));
        if (!data) {
          const same = [...up.files.keys()].filter(
            (k) => k.split("/").at(-1)!.toLowerCase() === name.toLowerCase(),
          );
          if (same.length === 1) data = up.files.get(same[0]!);
        }
      }
      const type = data ? pictureType(data) : null;
      if (!data || !type) {
        missing.add(name);
        return null;
      }
      p = { key: s, name: name.slice(0, 200), type, data };
      pictures.set(s, p);
    }
    return host(p);
  };
  const css = (text: string) =>
    text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (all, _q, src: string) => {
      if (/^(https:|#)/i.test(src.trim())) return all;
      const to = address(src);
      return to ? `url('${to}')` : all;
    });

  const edits: Edit[] = [];
  let images = 0;
  let noAlt = 0;
  let links = 0;
  let dead = 0;
  walk(parseHtml(html), (e) => {
    const t = e.tagName;
    if (
      ["script", "iframe", "object", "embed", "form", "input", "video", "audio", "base"].includes(t)
    )
      unsafe.add(`a <${t}>`);
    if (t === "link" && !/stylesheet/i.test(attr(e, "rel") ?? "")) return;
    for (const a of e.attrs) {
      if (/^on/i.test(a.name)) unsafe.add("code that runs on its own");
      if (/^\s*(javascript|vbscript):/i.test(a.value)) unsafe.add("code that runs on its own");
      if (a.name === "style" && /url\(/i.test(a.value)) {
        const to = css(a.value);
        const edit = to !== a.value && setAttr(e, "style", to);
        if (edit) edits.push(edit);
      }
    }
    if (t === "style") {
      const at = e.sourceCodeLocation;
      if (at?.startTag && at.endTag) {
        const text = html.slice(at.startTag.endOffset, at.endTag.startOffset);
        const to = css(text);
        if (to !== text)
          edits.push({ from: at.startTag.endOffset, to: at.endTag.startOffset, text: to });
      }
    }
    for (const name of t === "img" ? ["src"] : ["background"]) {
      const v = attr(e, name);
      const to = v ? address(v) : null;
      const edit = to && setAttr(e, name, to);
      if (edit) edits.push(edit);
    }
    if (t === "img") {
      images++;
      if (attr(e, "alt") === undefined) noAlt++;
    }
    if (t === "a") {
      const href = (attr(e, "href") ?? "").trim();
      if (/unsubscribe/i.test(textOf(e)) && !href.includes(UNSUBSCRIBE)) {
        // A designed "Unsubscribe" that goes nowhere, or to another tool's page.
        const edit = setAttr(e, "href", UNSUBSCRIBE);
        if (edit) edits.push(edit);
        else if (e.sourceCodeLocation?.startTag)
          edits.push({
            from: e.sourceCodeLocation.startTag.startOffset + 2,
            to: e.sourceCodeLocation.startTag.startOffset + 2,
            text: ` href="${UNSUBSCRIBE}"`,
          });
        return;
      }
      links++;
      if (!/^(https?:\/\/[^/]|mailto:.+@|tel:\+?\d|#\w)/i.test(href) && !href.includes("{{"))
        dead++;
    }
  });
  html = applyEdits(html, edits);

  const hadUnsub = html.includes(UNSUBSCRIBE);
  const hadAddress = html.includes(ADDRESS);
  if (!hadUnsub || !hadAddress) {
    const lines = [
      ...(hadAddress ? [] : [ADDRESS]),
      ...(hadUnsub
        ? []
        : [`<a href="${UNSUBSCRIBE}" style="color:#16130F;">Unsubscribe from these emails</a>`]),
    ];
    const foot = `<div style="max-width:600px;margin:0 auto;padding:16px;font:13px/1.6 Helvetica,Arial,sans-serif;color:#16130F;background:#FFFFFF;text-align:center;">${lines.join("<br>")}</div>`;
    const at = html.toLowerCase().lastIndexOf("</body>");
    html = at < 0 ? html + foot : html.slice(0, at) + foot + html.slice(at);
  }
  const plain = plainText(html);
  const unknown = unknownMergeFields([
    html.replaceAll(UNSUBSCRIBE, "").replaceAll(ADDRESS, ""),
  ]).filter((f) => f !== "unsubscribe_url" && f !== "mailing_address");
  const kb = Math.ceil(Buffer.byteLength(html) / 1024);
  const checks: Check[] = [
    {
      ok: true,
      must: true,
      what: "Unsubscribe link and mailing address",
      detail: hadUnsub && hadAddress ? "Found" : "Added at the bottom for you",
    },
    {
      ok: !unsafe.size,
      must: true,
      what: "Safe for every inbox",
      detail: unsafe.size ? `Take out ${[...unsafe].join(", ")}` : "Good",
    },
    {
      ok: !missing.size,
      must: true,
      what: "Pictures",
      detail: missing.size
        ? `Not in the ZIP: ${[...missing].slice(0, 5).join(", ")}`
        : images
          ? `${plural(images, "picture")}${outside.size ? `, ${outside.size} on another website` : ""}`
          : "None",
    },
    {
      ok: !noAlt,
      must: false,
      what: "Picture descriptions",
      detail: noAlt ? `${plural(noAlt, "picture has", "pictures have")} none` : "Good",
    },
    {
      ok: !dead,
      must: false,
      what: "Links",
      detail: dead
        ? `${plural(dead, "link goes", "links go")} nowhere`
        : links
          ? `${plural(links, "link")}, all filled in`
          : "None",
    },
    {
      ok: kb <= 100,
      must: false,
      what: "Size",
      detail:
        kb <= 100
          ? "Fits in Gmail without being cut off"
          : `${kb} KB. Gmail cuts off emails over 102 KB`,
    },
  ];
  if (unknown.length)
    checks.push({
      ok: false,
      must: true,
      what: "Names to fill in",
      detail: `We don't know ${unknown.map((f) => `{{${f}}}`).join(", ")}`,
    });
  if (plain.length < 20)
    checks.push({
      ok: false,
      must: false,
      what: "Words",
      detail: "Almost none. Emails that are one big picture often land in spam",
    });
  return { html, plain, checks, pictures: [...pictures.values()] };
}

/** One person's copy. */
export function renderNewsletter(o: {
  html: string;
  plain: string;
  subject: string;
  preheader: string;
  vars: MergeVars;
  orgName: string;
  mailingAddress: string;
  unsubscribeUrl: string;
}) {
  const vars = { ...o.vars, org_name: o.orgName };
  const safe = Object.fromEntries(
    Object.entries(vars).map(([k, v]) => [k, escapeHtml(v ?? "")]),
  ) as MergeVars;
  const fill = (s: string, url: string, address: string, v: MergeVars) =>
    merge(
      s.replaceAll(UNSUBSCRIBE, () => url).replaceAll(ADDRESS, () => address),
      v,
    );
  let html = fill(o.html, escapeHtml(o.unsubscribeUrl), escapeHtml(o.mailingAddress), safe);
  const pre = o.preheader ? escapeHtml(merge(o.preheader, vars)) : "";
  if (pre) {
    const body = /<body\b[^>]*>/i.exec(html);
    const at = body ? body.index + body[0].length : 0;
    html = `${html.slice(0, at)}<div style="display:none;max-height:0;overflow:hidden;">${pre}</div>${html.slice(at)}`;
  }
  return {
    subject: merge(o.subject, vars)
      .replace(/[\r\n]+/g, " ")
      .slice(0, 200),
    html,
    text: fill(o.plain, o.unsubscribeUrl, o.mailingAddress, vars),
  };
}
