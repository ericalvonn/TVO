/*
 * Proof & Batter donation widget.
 *
 *   <div data-pb-donate data-org="ORG"></div>
 *   <script src="https://API/widgets/donate.js" async></script>
 *
 * Takes a one-time or monthly gift for a nonprofit. The donor picks an
 * amount, gives a name and email for the receipt, and is sent to the
 * organization's own payment page. Card details never touch this page or
 * Proof & Batter: the processor collects them. The gift counts only once the
 * processor confirms it, and the receipt is emailed then.
 */
(function () {
  type Profile = {
    name: string;
    slug: string;
    branding: Record<string, string>;
    accepting: boolean;
    funds: string[];
    amounts: number[];
  };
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

  const money = (cents: number) =>
    (cents / 100).toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: cents % 100 ? 2 : 0,
    });

  function mount(host: HTMLElement) {
    const orgSlug = host.getAttribute("data-org") || "";
    const heading = host.getAttribute("data-heading") || "Give a gift";
    const api = (host.getAttribute("data-api") || defaultApi).replace(/\/$/, "");
    const id = `pbd${++seq}`;
    const root = host.attachShadow({ mode: "open" });
    const style = el("style");
    style.textContent = css({}) + EXTRA;
    root.appendChild(style);
    const wrap = el("div", { class: "pb" });
    root.appendChild(wrap);
    wrap.appendChild(el("p", { role: "status" }, "Loading…"));
    const url = `${api}/api/public/orgs/${encodeURIComponent(orgSlug)}/donate`;

    fetch(url, { credentials: "omit" })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json() as Promise<Profile>;
      })
      .then(render, () => {
        wrap.textContent = "";
        wrap.appendChild(el("p", { role: "alert" }, "Online giving isn't available right now."));
      });

    function render(p: Profile) {
      style.textContent = css(p.branding || {}) + EXTRA;
      privacyLink(root, p.branding || {});
      wrap.textContent = "";
      wrap.appendChild(el("h2", {}, heading));
      if (!p.accepting) {
        wrap.appendChild(
          el(
            "p",
            { role: "status" },
            `${p.name} isn't taking gifts online yet. Thank you for thinking of them.`,
          ),
        );
        return;
      }
      wrap.appendChild(el("p", { class: "muted" }, `Support ${p.name}.`));
      const form = el("form", { novalidate: "", "aria-label": `Give to ${p.name}` });
      const summary = el("div", { class: "summary", role: "alert", tabindex: "-1", hidden: "" });
      form.appendChild(summary);

      // How often
      const often = el("fieldset");
      often.appendChild(el("legend", {}, "How often"));
      const once = el("input", { type: "radio", name: "often", value: "once", checked: "" });
      const monthly = el("input", { type: "radio", name: "often", value: "monthly" });
      for (const [input, label] of [
        [once, "One time"],
        [monthly, "Every month"],
      ] as const) {
        const l = el("label", { class: "choice" });
        l.appendChild(input);
        l.appendChild(el("span", {}, label));
        often.appendChild(l);
      }
      form.appendChild(often);

      // Amount
      const amounts = el("fieldset");
      amounts.appendChild(el("legend", {}, "Amount"));
      const grid = el("div", { class: "amounts" });
      const radios: HTMLInputElement[] = [];
      (p.amounts.length ? p.amounts : [2500, 5000, 10000]).forEach((c, n) => {
        const r = el("input", { type: "radio", name: "amount", value: String(c) });
        if (n === 1) r.checked = true;
        radios.push(r);
        const l = el("label", { class: "choice pill" });
        l.appendChild(r);
        l.appendChild(el("span", {}, money(c)));
        grid.appendChild(l);
      });
      const other = el("input", { type: "radio", name: "amount", value: "other" });
      const ol = el("label", { class: "choice pill" });
      ol.appendChild(other);
      ol.appendChild(el("span", {}, "Other"));
      grid.appendChild(ol);
      amounts.appendChild(grid);
      const custom = el("input", {
        type: "text",
        inputmode: "decimal",
        autocomplete: "off",
        maxlength: "10",
      });
      const customField = field(`${id}-amount`, "Other amount, in dollars", custom);
      customField.hidden = true;
      amounts.appendChild(customField);
      form.appendChild(amounts);
      const syncOther = () => {
        customField.hidden = !other.checked;
      };
      for (const r of [...radios, other]) r.addEventListener("change", syncOther);
      custom.addEventListener("input", () => {
        other.checked = true;
      });

      // Fund
      let fund: HTMLSelectElement | null = null;
      if (p.funds.length) {
        fund = el("select");
        fund.appendChild(el("option", { value: "" }, "Wherever it's needed most"));
        for (const f of p.funds)
          if (!/needed most/i.test(f)) fund.appendChild(el("option", { value: f }, f));
        const f = el("div", { class: "field" });
        f.appendChild(el("label", { for: `${id}-fund` }, "Where your gift goes"));
        fund.id = `${id}-fund`;
        f.appendChild(fund);
        form.appendChild(f);
      }

      const name = el("input", {
        type: "text",
        name: "name",
        autocomplete: "name",
        required: "",
        maxlength: "200",
      });
      const email = el("input", {
        type: "email",
        name: "email",
        autocomplete: "email",
        required: "",
        maxlength: "254",
      });
      form.appendChild(field(`${id}-name`, "Your name", name));
      form.appendChild(field(`${id}-email`, "Email address", email, "We send your receipt here."));
      const anon = el("input", { type: "checkbox", name: "anonymous" });
      const al = el("label", { class: "choice" });
      al.appendChild(anon);
      al.appendChild(el("span", {}, "Don't list my name publicly"));
      form.appendChild(al);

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

      form.appendChild(
        el(
          "p",
          { class: "muted" },
          "You'll finish on a secure payment page. We never see your card number. Monthly gifts can be stopped any time by contacting us.",
        ),
      );
      const button = el("button", { type: "submit" });
      form.appendChild(button);
      wrap.appendChild(form);

      const chosen = (): number | null => {
        if (other.checked) {
          const v = Number(custom.value.replace(/[$,\s]/g, ""));
          return Number.isFinite(v) && v > 0 ? Math.round(v * 100) : null;
        }
        const r = radios.find((x) => x.checked);
        return r ? Number(r.value) : null;
      };
      const label = () => {
        const c = chosen();
        button.textContent = c
          ? `Give ${money(c)}${monthly.checked ? " a month" : ""}`
          : "Give now";
      };
      form.addEventListener("change", label);
      custom.addEventListener("input", label);
      label();

      const inputs: Record<string, HTMLInputElement> = { amountCents: custom, name, email };
      function showErrors(issues: Issue[]) {
        summary.textContent = "";
        form.querySelectorAll(".error").forEach((n) => n.remove());
        form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
        summary.appendChild(el("p", { style: "margin:0" }, issues.map((i) => i.message).join(" ")));
        for (const i of issues) {
          const input = inputs[i.path];
          if (!input || input.parentElement!.hidden) continue;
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
        const cents = chosen();
        const problems: Issue[] = [];
        if (!cents || cents < 100)
          problems.push({ path: "amountCents", message: "Choose an amount of $1 or more." });
        if (!name.value.trim()) problems.push({ path: "name", message: "Tell us your name." });
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.value.trim()))
          problems.push({
            path: "email",
            message: "Enter an email address, like name@example.com.",
          });
        if (problems.length) return showErrors(problems);
        button.disabled = true;
        button.textContent = "Taking you to the payment page…";
        fetch(url, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            amountCents: cents,
            name: name.value.trim(),
            email: email.value.trim(),
            fund: fund ? fund.value : "",
            monthly: monthly.checked,
            anonymous: anon.checked,
            website: bot.value,
          }),
        })
          .then(async (r) => {
            const data = (await r.json().catch(() => ({}))) as {
              url?: string | null;
              message?: string;
              issues?: Issue[];
            };
            if (r.ok && data.url) {
              window.location.assign(data.url);
              return;
            }
            if (r.ok) return showErrors([{ path: "", message: "Thank you." }]);
            if (data.issues && data.issues.length) return showErrors(data.issues);
            showErrors([
              {
                path: "",
                message:
                  r.status === 429
                    ? "That's a lot of tries. Please wait a few minutes and try again."
                    : data.message || "We couldn't start your gift just now. Please try again.",
              },
            ]);
          })
          .catch(() =>
            showErrors([
              { path: "", message: "We couldn't reach the giving service. Please try again." },
            ]),
          )
          .finally(() => {
            button.disabled = false;
            label();
          });
      });
    }
  }

  const EXTRA = `
.amounts { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; margin-bottom: 10px; }
.pill { border: 2px solid var(--ink); border-radius: 10px; padding: 8px 12px; align-items: center; font-weight: 700; }
.pill:has(input:checked) { background: var(--surface); }
select { width: 100%; min-height: 44px; padding: 10px 12px; font: inherit; color: var(--ink); background: #fff;
  border: 2px solid var(--ink); border-radius: 8px; }
`;

  function start() {
    document.querySelectorAll<HTMLElement>("[data-pb-donate]").forEach((h) => {
      if (!h.shadowRoot) mount(h);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
