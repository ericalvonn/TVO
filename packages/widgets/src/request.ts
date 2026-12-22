/*
 * Proof & Batter request-form widget.
 *
 *   <div data-pb-request data-org="ORG" data-form="FORM"></div>
 *   <script src="https://API/widgets/request.js" async></script>
 *
 * No dependencies. Renders inside a Shadow DOM, themed with the organization's
 * brand tokens, and posts to the API's public form endpoint.
 */
(function () {
  interface Field {
    key: string;
    label: string;
    help: string;
    type: string;
    required: boolean;
    options: string[];
    showIf: { field: string; equals: unknown } | null;
    consentChannel: string | null;
  }
  interface FormDef {
    slug: string;
    title: string;
    intro: string;
    submitLabel: string;
    fields: Field[];
  }
  interface Loaded {
    org: { name: string; branding: Record<string, string> };
    form: FormDef;
  }

  const script = document.currentScript as HTMLScriptElement | null;
  const defaultApi = script && script.src ? new URL(script.src).origin : "";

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
h2 { font-family: ${font(b.fontDisplay, "Georgia, serif")}; font-size: 1.6rem; line-height: 1.2; margin: 0 0 8px; }
p { margin: 0 0 16px; }
.field { margin: 0 0 20px; border: 0; padding: 0; }
label, legend { display: block; font-weight: 600; margin-bottom: 6px; padding: 0; }
.help { display: block; font-size: 0.9rem; margin: -2px 0 6px; opacity: 0.85; }
.req { font-weight: 400; }
input[type=text], input[type=email], input[type=tel], input[type=number], input[type=date], select, textarea {
  width: 100%; min-height: 44px; padding: 10px 12px; font: inherit; color: var(--ink); background: #fff;
  border: 2px solid var(--ink); border-radius: 8px; }
textarea { min-height: 120px; resize: vertical; }
.choice { display: flex; align-items: center; gap: 10px; min-height: 44px; font-weight: 400; margin: 0; cursor: pointer; }
.choice input { width: 22px; height: 22px; margin: 0; accent-color: var(--accent); flex: none; }
button { min-height: 44px; padding: 10px 22px; font: inherit; font-weight: 700; border: 0; border-radius: 999px;
  background: var(--accent); color: var(--on-accent); cursor: pointer; }
button[disabled] { opacity: 0.7; cursor: progress; }
:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
[tabindex="-1"]:focus { outline: none; }
.error { color: #9B1C1C; font-weight: 600; margin: 6px 0 0; }
[aria-invalid=true] { border-color: #9B1C1C !important; }
.summary { border: 2px solid #9B1C1C; border-radius: 8px; padding: 12px 16px; margin: 0 0 20px; background: #fff; }
.summary a { color: #9B1C1C; }
.done { background: var(--surface); border-radius: 8px; padding: 16px; }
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

  let seq = 0;

  function mount(host: HTMLElement) {
    const org = host.getAttribute("data-org") || "";
    const formSlug = host.getAttribute("data-form") || "";
    const api = (host.getAttribute("data-api") || defaultApi).replace(/\/$/, "");
    const id = `pbr${++seq}`;
    const root = host.attachShadow({ mode: "open" });
    const wrap = el("div", { class: "pb" });
    root.appendChild(wrap);
    wrap.appendChild(el("p", { role: "status" }, "Loading the form…"));

    const base = `${api}/api/public/orgs/${encodeURIComponent(org)}/forms/${encodeURIComponent(formSlug)}`;
    fetch(base, { credentials: "omit" })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json() as Promise<Loaded>;
      })
      .then((data) => render(data))
      .catch(() => {
        wrap.textContent = "";
        wrap.appendChild(
          el(
            "p",
            { role: "alert" },
            "Sorry, this form isn't available right now. Please try again later.",
          ),
        );
      });

    function render(data: Loaded) {
      const style = el("style");
      style.textContent = css(data.org.branding || {});
      privacyLink(root, data.org.branding || {});
      root.insertBefore(style, wrap);
      wrap.textContent = "";
      const heading = el("h2", { id: `${id}-title`, tabindex: "-1" }, data.form.title);
      wrap.appendChild(heading);
      if (data.form.intro) wrap.appendChild(el("p", {}, data.form.intro));
      const summary = el("div", { class: "summary", role: "alert", tabindex: "-1", hidden: "" });
      wrap.appendChild(summary);
      const form = el("form", { novalidate: "", "aria-labelledby": `${id}-title` });
      wrap.appendChild(form);

      const blocks = new Map<string, HTMLElement>();
      const values = (): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        for (const f of data.form.fields) {
          const name = `${id}-${f.key}`;
          if (f.type === "checkbox" || f.type === "consent") {
            const box = form.querySelector<HTMLInputElement>(`#${name}`);
            if (box) out[f.key] = box.checked;
          } else if (f.type === "multi_select") {
            const picked = Array.from(
              form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`),
            ).map((x) => x.value);
            if (picked.length) out[f.key] = picked;
          } else {
            const input = form.querySelector<
              HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
            >(`#${name}`);
            if (input && input.value.trim() !== "")
              out[f.key] = f.type === "number" ? Number(input.value) : input.value.trim();
          }
        }
        return out;
      };
      const visible = (f: Field, v: Record<string, unknown>) =>
        !f.showIf || JSON.stringify(v[f.showIf.field]) === JSON.stringify(f.showIf.equals);
      const refresh = () => {
        const v = values();
        for (const f of data.form.fields) {
          const b = blocks.get(f.key);
          if (b) b.hidden = !visible(f, v);
        }
      };

      for (const f of data.form.fields) {
        const name = `${id}-${f.key}`;
        const req = f.required ? " (required)" : "";
        const described: string[] = [];
        let block: HTMLElement;
        if (f.type === "multi_select") {
          block = el("fieldset", { class: "field" });
          block.appendChild(el("legend", {}, f.label + req));
          if (f.help) block.appendChild(el("span", { class: "help", id: `${name}-help` }, f.help));
          f.options.forEach((opt, i) => {
            const lab = el("label", { class: "choice" });
            const box = el("input", { type: "checkbox", name, value: opt, id: `${name}-${i}` });
            lab.appendChild(box);
            lab.appendChild(document.createTextNode(opt));
            block.appendChild(lab);
          });
        } else if (f.type === "checkbox" || f.type === "consent") {
          block = el("div", { class: "field" });
          const lab = el("label", { class: "choice", for: name });
          const box = el("input", { type: "checkbox", id: name });
          if (f.required) box.setAttribute("aria-required", "true");
          lab.appendChild(box);
          lab.appendChild(document.createTextNode(f.label + req));
          block.appendChild(lab);
          if (f.help) block.appendChild(el("span", { class: "help", id: `${name}-help` }, f.help));
          if (f.help) box.setAttribute("aria-describedby", `${name}-help`);
        } else {
          block = el("div", { class: "field" });
          block.appendChild(el("label", { for: name }, f.label + req));
          if (f.help) {
            block.appendChild(el("span", { class: "help", id: `${name}-help` }, f.help));
            described.push(`${name}-help`);
          }
          let input: HTMLElement;
          if (f.type === "long_text") input = el("textarea", { id: name, rows: "5" });
          else if (f.type === "select") {
            const sel = el("select", { id: name });
            sel.appendChild(el("option", { value: "" }, "Choose one"));
            for (const opt of f.options) sel.appendChild(el("option", { value: opt }, opt));
            input = sel;
          } else {
            const type =
              { email: "email", phone: "tel", number: "number", date: "date" }[f.type] || "text";
            const auto: Record<string, string> = { email: "email", phone: "tel" };
            input = el("input", { id: name, type });
            if (auto[f.type]) input.setAttribute("autocomplete", auto[f.type]!);
          }
          if (f.required) input.setAttribute("aria-required", "true");
          if (described.length) input.setAttribute("aria-describedby", described.join(" "));
          block.appendChild(input);
        }
        blocks.set(f.key, block);
        form.appendChild(block);
      }

      // Honeypot: off-screen and skipped by keyboard and screen readers.
      const trap = el("div", { class: "trap", "aria-hidden": "true" });
      trap.appendChild(el("label", { for: `${id}-website` }, "Leave this empty"));
      trap.appendChild(
        el("input", { id: `${id}-website`, type: "text", tabindex: "-1", autocomplete: "off" }),
      );
      form.appendChild(trap);

      const button = el("button", { type: "submit" }, data.form.submitLabel);
      form.appendChild(button);
      form.addEventListener("change", refresh);
      form.addEventListener("input", refresh);
      refresh();

      const clearErrors = () => {
        summary.hidden = true;
        summary.textContent = "";
        form.querySelectorAll(".error").forEach((n) => n.remove());
        form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
      };
      const showErrors = (issues: { path: string; message: string }[]) => {
        summary.appendChild(el("p", {}, "Please fix these and try again:"));
        const list = el("ul");
        for (const issue of issues) {
          const f = data.form.fields.find((x) => x.key === issue.path);
          const li = el("li");
          if (f) {
            const target = f.type === "multi_select" ? `${id}-${f.key}-0` : `${id}-${f.key}`;
            const a = el("a", { href: `#${target}` }, issue.message);
            a.addEventListener("click", (e) => {
              e.preventDefault();
              (root.getElementById(target) as HTMLElement | null)?.focus();
            });
            li.appendChild(a);
            const block = blocks.get(f.key);
            const errId = `${id}-${f.key}-error`;
            block?.appendChild(el("p", { class: "error", id: errId }, issue.message));
            const input = root.getElementById(target);
            if (input) {
              input.setAttribute("aria-invalid", "true");
              const d = input.getAttribute("aria-describedby");
              input.setAttribute("aria-describedby", d ? `${d} ${errId}` : errId);
            }
          } else li.textContent = issue.message;
          list.appendChild(li);
        }
        summary.appendChild(list);
        summary.hidden = false;
        summary.focus();
      };

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearErrors();
        const v = values();
        const missing = data.form.fields
          .filter(
            (f) => f.required && visible(f, v) && (v[f.key] === undefined || v[f.key] === false),
          )
          .map((f) => ({ path: f.key, message: `Please answer "${f.label}".` }));
        if (missing.length) return showErrors(missing);
        const answers: Record<string, unknown> = {};
        for (const f of data.form.fields)
          if (visible(f, v) && v[f.key] !== undefined) answers[f.key] = v[f.key];
        button.disabled = true;
        button.textContent = "Sending…";
        const honeypot =
          (root.getElementById(`${id}-website`) as HTMLInputElement | null)?.value || undefined;
        fetch(`${base}/submissions`, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ answers, website: honeypot }),
        })
          .then(async (r) => {
            const body = (await r.json().catch(() => ({}))) as {
              message?: string;
              reference?: string | null;
              issues?: { path: string; message: string }[];
            };
            if (r.ok) {
              wrap.textContent = "";
              const done = el("div", { class: "done", role: "status", tabindex: "-1" });
              done.appendChild(el("h2", {}, "Thank you"));
              done.appendChild(el("p", {}, body.message || "We have your request."));
              if (body.reference)
                done.appendChild(
                  el(
                    "p",
                    {},
                    `Your reference number is ${body.reference}. We've emailed you a copy.`,
                  ),
                );
              wrap.appendChild(done);
              done.focus();
              return;
            }
            button.disabled = false;
            button.textContent = data.form.submitLabel;
            if (r.status === 429)
              return showErrors([
                {
                  path: "",
                  message: "We've had a lot of requests from here. Please try again in an hour.",
                },
              ]);
            showErrors(
              body.issues && body.issues.length
                ? body.issues
                : [
                    {
                      path: "",
                      message: body.message || "Something went wrong. Please try again.",
                    },
                  ],
            );
          })
          .catch(() => {
            button.disabled = false;
            button.textContent = data.form.submitLabel;
            showErrors([
              {
                path: "",
                message: "We couldn't reach the server. Check your connection and try again.",
              },
            ]);
          });
      });
    }
  }

  function start() {
    document.querySelectorAll<HTMLElement>("[data-pb-request]").forEach((h) => {
      if (!h.shadowRoot) mount(h);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
