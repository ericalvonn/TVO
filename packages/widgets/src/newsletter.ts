/*
 * Proof & Batter newsletter widget.
 *
 *   <div data-pb-newsletter data-org="ORG"></div>
 *   <script src="https://API/widgets/newsletter.js" async></script>
 *
 * Signs someone up for an organization's email list. It asks only for an email
 * address and, optionally, a first name. Nobody is added until they click the
 * link we email them (double opt-in), and the answer is the same whether or not
 * the address was already on the list.
 */
(function () {
  type Info = { orgName: string; wording: string; branding: Record<string, string> };
  type Issue = { path: string; message: string };

  const script = document.currentScript as HTMLScriptElement | null;
  const defaultApi = script && script.src ? new URL(script.src).origin : "";
  let seq = 0;

  // --- Theme (kept in step with request.ts) --------------------------------
  const HEX = /^#[0-9a-fA-F]{6}$/;
  function luminance(hex: string): number {
    const c = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  }
  function contrast(a: string, b: string): number {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
    return (x + 0.05) / (y + 0.05);
  }
  function color(v: string | undefined, fallback: string): string {
    return v && HEX.test(v) ? v : fallback;
  }
  function font(v: string | undefined, fallback: string): string {
    return v && /^[A-Za-z0-9 -]{1,60}$/.test(v) ? `"${v}", ${fallback}` : fallback;
  }
  /** A privacy policy link under the widget, when one is set (https only). */
  function privacyLink(root: ShadowRoot, b: Record<string, string>) {
    const url = b.privacyUrl;
    if (!url || !/^https:\/\/[^\s"'<>]+$/.test(url) || root.querySelector(".pb-privacy")) return;
    const p = document.createElement("p");
    p.className = "pb-privacy";
    p.setAttribute("style", "margin:8px 0 0;font-size:0.875rem");
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = "Privacy policy";
    a.setAttribute("style", "color:inherit;display:inline-block;min-height:44px;line-height:44px");
    p.appendChild(a);
    root.appendChild(p);
  }

  function css(b: Record<string, string>): string {
    const ink = color(b.ink, "#16130F");
    const paper = color(b.paper, "#FBFAF7");
    const surface = color(b.surface, "#F2EDE5");
    const accent = color(b.accent, "#B4470C");
    const link = color(b.link, "#B4470C");
    const onAccent = contrast(accent, "#FFFFFF") >= 4.5 ? "#FFFFFF" : ink;
    return `
:host { all: initial; display: block; }
.pb { --ink:${ink}; --paper:${paper}; --surface:${surface}; --accent:${accent}; --link:${link}; --on-accent:${onAccent};
  font-family: ${font(b.fontBody, "system-ui, sans-serif")}; color: var(--ink); background: var(--paper);
  font-size: 16px; line-height: 1.5; padding: 24px; border-radius: 12px; max-width: 40rem; box-sizing: border-box; }
.pb * { box-sizing: border-box; }
h2, h3 { font-family: ${font(b.fontDisplay, "Georgia, serif")}; line-height: 1.2; margin: 0 0 8px; }
h2 { font-size: 1.6rem; } h3 { font-size: 1.2rem; margin-top: 8px; }
p { margin: 0 0 16px; }
.muted { opacity: 0.85; font-size: 0.95rem; }
.field { margin: 0 0 18px; }
label, legend { display: block; font-weight: 600; margin-bottom: 6px; padding: 0; }
fieldset { border: 2px solid var(--surface); border-radius: 10px; padding: 14px 16px 4px; margin: 0 0 18px; }
input[type=text], input[type=email], input[type=tel], textarea { width: 100%; min-height: 44px; padding: 10px 12px; font: inherit;
  color: var(--ink); background: #fff; border: 2px solid var(--ink); border-radius: 8px; }
textarea { min-height: 80px; resize: vertical; }
.choice { display: flex; align-items: flex-start; gap: 10px; min-height: 44px; font-weight: 400; cursor: pointer; }
.choice input { width: 22px; height: 22px; margin: 2px 0 0; accent-color: var(--accent); flex: none; }
button { min-height: 44px; padding: 10px 22px; font: inherit; font-weight: 700; border: 0; border-radius: 999px;
  background: var(--accent); color: var(--on-accent); cursor: pointer; }
button[disabled] { opacity: 0.7; cursor: progress; }
button.quiet { background: transparent; color: var(--link); text-decoration: underline; padding: 10px 4px; }
.cards { list-style: none; padding: 0; margin: 0 0 16px; display: grid; gap: 10px; }
.cards button { width: 100%; text-align: left; border-radius: 10px; background: var(--surface); color: var(--ink); padding: 14px 16px; }
.cards small { display: block; font-weight: 400; }
.facts { background: var(--surface); border-radius: 8px; padding: 12px 16px; margin: 0 0 16px; }
.facts p { margin: 0 0 4px; }
:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
[tabindex="-1"]:focus { outline: none; }
.error { color: #9B1C1C; font-weight: 600; margin: 6px 0 0; }
[aria-invalid=true] { border-color: #9B1C1C !important; }
.summary { border: 2px solid #9B1C1C; border-radius: 8px; padding: 12px 16px; margin: 0 0 20px; background: #fff; }
.done { background: var(--surface); border-radius: 8px; padding: 16px; }
.links { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0; padding: 0; list-style: none; }
.links a { display: inline-flex; align-items: center; min-height: 44px; font-weight: 600; }
.trap { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
a { color: var(--link); }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;
  }
  function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs: Record<string, string> = {},
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const n = document.createElement(tag);
    for (const k of Object.keys(attrs)) n.setAttribute(k, attrs[k]!);
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function field(id: string, label: string, input: HTMLInputElement, hint?: string) {
    const f = el("div", { class: "field" });
    f.appendChild(el("label", { for: id }, label));
    if (hint) {
      f.appendChild(el("p", { id: `${id}-hint`, class: "muted", style: "margin:0 0 6px" }, hint));
      input.setAttribute("aria-describedby", `${id}-hint`);
    }
    input.id = id;
    f.appendChild(input);
    return f;
  }

  function mount(host: HTMLElement) {
    const orgSlug = host.getAttribute("data-org") || "";
    const heading = host.getAttribute("data-heading") || "Stay in the loop";
    const api = (host.getAttribute("data-api") || defaultApi).replace(/\/$/, "");
    const id = `pbn${++seq}`;
    const root = host.attachShadow({ mode: "open" });
    const style = el("style");
    style.textContent = css({});
    root.appendChild(style);
    const wrap = el("div", { class: "pb" });
    root.appendChild(wrap);
    wrap.appendChild(el("p", { role: "status" }, "Loading…"));
    const url = `${api}/api/public/orgs/${encodeURIComponent(orgSlug)}/newsletter`;

    fetch(url, { credentials: "omit" })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json() as Promise<Info>;
      })
      .then(render, () => {
        wrap.textContent = "";
        wrap.appendChild(el("p", { role: "alert" }, "Email sign-up isn't available right now."));
      });

    function render(info: Info) {
      style.textContent = css(info.branding || {});
      privacyLink(root, info.branding || {});
      wrap.textContent = "";
      wrap.appendChild(el("h2", {}, heading));
      wrap.appendChild(el("p", { class: "muted" }, `News and offers from ${info.orgName}.`));
      const form = el("form", {
        novalidate: "",
        "aria-label": `Join the ${info.orgName} email list`,
      });
      const summary = el("div", { class: "summary", role: "alert", tabindex: "-1", hidden: "" });
      form.appendChild(summary);
      const email = el("input", {
        type: "email",
        name: "email",
        autocomplete: "email",
        required: "",
        maxlength: "254",
      });
      const first = el("input", {
        type: "text",
        name: "firstName",
        autocomplete: "given-name",
        maxlength: "100",
      });
      form.appendChild(field(`${id}-email`, "Email address", email));
      form.appendChild(field(`${id}-first`, "First name (optional)", first));
      // Hidden from people; bots tend to fill it in.
      const trap = el("div", { class: "trap", "aria-hidden": "true" });
      const bot = el("input", {
        type: "text",
        name: "website",
        tabindex: "-1",
        autocomplete: "off",
      });
      trap.appendChild(el("label", {}, "Website"));
      trap.appendChild(bot);
      form.appendChild(trap);
      form.appendChild(el("p", { class: "muted" }, info.wording));
      const button = el("button", { type: "submit" }, "Sign me up");
      form.appendChild(button);
      wrap.appendChild(form);

      function showErrors(issues: Issue[]) {
        summary.textContent = "";
        form.querySelectorAll(".error").forEach((n) => n.remove());
        form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
        summary.appendChild(el("p", { style: "margin:0" }, issues.map((i) => i.message).join(" ")));
        for (const i of issues) {
          const input = i.path === "firstName" ? first : email;
          input.setAttribute("aria-invalid", "true");
          const errId = `${input.id}-err`;
          input.parentElement!.appendChild(el("p", { id: errId, class: "error" }, i.message));
          input.setAttribute(
            "aria-describedby",
            [input.getAttribute("aria-describedby"), errId].filter(Boolean).join(" "),
          );
        }
        summary.hidden = false;
        summary.focus();
      }

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const value = email.value.trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value))
          return showErrors([
            { path: "email", message: "Enter an email address, like name@example.com." },
          ]);
        button.disabled = true;
        button.textContent = "Signing you up…";
        fetch(url, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: value, firstName: first.value.trim(), website: bot.value }),
        })
          .then(async (r) => {
            const data = (await r.json().catch(() => ({}))) as {
              message?: string;
              issues?: Issue[];
            };
            if (r.ok) return done(data.message || "Check your email to confirm.");
            if (data.issues && data.issues.length) return showErrors(data.issues);
            showErrors([
              {
                path: "email",
                message:
                  r.status === 429
                    ? "That's a lot of tries. Please wait a few minutes and try again."
                    : "We couldn't sign you up just now. Please try again.",
              },
            ]);
          })
          .catch(() =>
            showErrors([
              {
                path: "email",
                message: "We couldn't reach the sign-up service. Please try again.",
              },
            ]),
          )
          .finally(() => {
            button.disabled = false;
            button.textContent = "Sign me up";
          });
      });
    }

    function done(message: string) {
      wrap.textContent = "";
      const box = el("div", { class: "done", role: "status", tabindex: "-1" });
      box.appendChild(el("h2", {}, "Almost there"));
      box.appendChild(el("p", { style: "margin:0" }, message));
      wrap.appendChild(box);
      box.focus();
    }
  }

  function start() {
    document.querySelectorAll<HTMLElement>("[data-pb-newsletter]").forEach((h) => {
      if (!h.shadowRoot) mount(h);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
