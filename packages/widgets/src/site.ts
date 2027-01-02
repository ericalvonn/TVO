/*
 * Proof & Batter website editing.
 *
 *   <script src="https://API/widgets/site.js" data-org="ORG" async></script>
 *
 * Shows the words and photos an organization published from its dashboard, in the
 * spots marked for it: data-pb-edit="KEY", or the class pb-edit-KEY. Only words,
 * links and pictures are ever set, never HTML. If anything goes wrong the page
 * keeps what it already says.
 */
(function () {
  type Photo = { src?: string; alt?: string };
  type Field = Photo & {
    kind: string;
    text?: string;
    href?: string;
    hide?: boolean;
    photos?: Photo[];
  };
  type Notice = { text?: string; link?: string; linkText?: string };
  type Content = { notice: Notice | null; fields: Record<string, Field> };

  const script = document.currentScript as HTMLScriptElement | null;
  const org = script?.getAttribute("data-org") ?? "";
  const api = script?.src ? new URL(script.src).origin : "";
  if (!org || !api) return;
  const path = location.pathname;
  const store = `pb-site:${org}:${path}`;
  const SAFE = /^(https?:\/\/|mailto:|tel:|[/#])/i;

  function words(el: Element, text: string) {
    const lines = text.split("\n");
    const same = lines.length === 1 && el.childElementCount === 0 && el.textContent === text;
    if (same) return;
    el.textContent = "";
    lines.forEach((l, i) => {
      if (i) el.appendChild(document.createElement("br"));
      el.appendChild(document.createTextNode(l));
    });
  }
  function picture(img: HTMLImageElement, p: Photo) {
    if (p.src && img.getAttribute("src") !== p.src) {
      img.removeAttribute("srcset");
      img.removeAttribute("sizes");
      const parent = img.parentElement;
      if (parent && parent.tagName === "PICTURE")
        parent.querySelectorAll("source").forEach((x) => x.remove());
      img.src = p.src;
    }
    img.alt = p.alt ?? "";
  }
  function gallery(el: Element, photos: Photo[]) {
    const first = el.firstElementChild;
    if (!first) return;
    const shape = first.cloneNode(true) as Element;
    const now = Array.from(el.children);
    photos.forEach((p, i) => {
      const box = now[i] ?? (shape.cloneNode(true) as Element);
      if (!now[i]) el.appendChild(box);
      const img = box.tagName === "IMG" ? box : box.querySelector("img");
      if (img) picture(img as HTMLImageElement, p);
      // A photo that opens bigger should open itself, not the one it was copied from.
      const a = box.tagName === "A" ? box : box.querySelector("a");
      if (a && p.src && /\.(jpe?g|png|webp|gif)([?#]|$)/i.test(a.getAttribute("href") ?? ""))
        a.setAttribute("href", p.src);
    });
    now.slice(photos.length).forEach((x) => x.remove());
  }
  function notice(n: Notice | null) {
    document.getElementById("pb-notice")?.remove();
    if (!n || !n.text || !document.body) return;
    const bar = document.createElement("div");
    bar.id = "pb-notice";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Notice");
    bar.setAttribute(
      "style",
      "position:relative;z-index:10;padding:12px 16px;background:#0f0f0f;color:#fff;text-align:center;font-size:16px;line-height:1.5",
    );
    bar.appendChild(document.createTextNode(n.text));
    if (n.link && SAFE.test(n.link)) {
      const a = document.createElement("a");
      a.href = n.link;
      a.textContent = n.linkText || "Learn more";
      a.setAttribute(
        "style",
        "color:#fff;font-weight:700;text-decoration:underline;margin-left:8px",
      );
      bar.appendChild(a);
    }
    document.body.insertBefore(bar, document.body.firstChild);
  }
  function show(c: Content) {
    for (const key of Object.keys(c.fields)) {
      if (!/^[a-z0-9-]+$/.test(key)) continue;
      const f = c.fields[key]!;
      document.querySelectorAll(`[data-pb-edit="${key}"], .pb-edit-${key}`).forEach((el) => {
        if (f.kind === "photo") {
          // A page builder puts the class on the box around the picture.
          const img = el.tagName === "IMG" ? el : el.querySelector("img");
          if (img) picture(img as HTMLImageElement, f);
          (el as HTMLElement).style.display = f.hide ? "none" : "";
        } else if (f.kind === "gallery") gallery(el, f.photos ?? []);
        else {
          const at =
            f.kind === "button" ? (el.matches("a,button") ? el : el.querySelector("a,button")) : el;
          if (!at || f.text === undefined) return;
          words(at, f.text);
          if (f.kind === "button" && f.href && SAFE.test(f.href) && at.tagName === "A")
            at.setAttribute("href", f.href);
        }
      });
    }
    notice(c.notice);
  }

  let last: string | null = null;
  const ready = (fn: () => void) =>
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn) : fn();
  const apply = (raw: string) =>
    ready(() => {
      if (raw === last) return;
      try {
        show(JSON.parse(raw) as Content);
        last = raw;
      } catch {
        /* the page keeps its own words */
      }
    });
  // What it said last time, at once, so returning visitors don't see it change.
  try {
    const was = localStorage.getItem(store);
    if (was) apply(was);
  } catch {
    /* storage is off */
  }
  fetch(
    `${api}/api/public/orgs/${encodeURIComponent(org)}/website?path=${encodeURIComponent(path)}`,
  )
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
    .then((raw) => {
      // Something was put back to the page's own words: those are in the page's file.
      if (last && raw !== last) {
        const gone = (JSON.parse(last) as Content).fields;
        const now = (JSON.parse(raw) as Content).fields;
        if (Object.keys(gone).some((k) => !(k in now))) {
          try {
            localStorage.removeItem(store);
          } catch {
            /* storage is off */
          }
          location.reload();
          return;
        }
      }
      try {
        localStorage.setItem(store, raw);
      } catch {
        /* storage is off */
      }
      apply(raw);
    })
    .catch(() => undefined);
})();
