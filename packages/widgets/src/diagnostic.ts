/*
 * Proof & Batter diagnostic widget, for the studio's own website.
 *
 *   <div data-pb-diagnostic></div>
 *   <script src="https://API/widgets/diagnostic.js" async></script>
 *
 * Optional: data-type="nonprofit" to skip the first question, data-api to
 * point at another API. Twelve questions, one at a time; results show at once
 * and nothing is kept. Only someone who asks for their personal roadmap, and
 * agrees to be emailed, is saved as a lead.
 */
(function () {
  type Option = { value: string; label: string };
  type Question = {
    id: string;
    position: number;
    area: string;
    prompt: string;
    help: string;
    options: Option[];
  };
  type Info = { type: string; questions: Question[]; consent: string; promiseBusinessDays: number };
  type Score = { key: string; name: string; score: number };
  type Results = {
    overall: number;
    areas: Score[];
    barriers: Score[];
    focus: Score;
    strongest: Score;
    holdingBack: Score;
  };
  type Issue = { path: string; message: string };

  const script = document.currentScript as HTMLScriptElement | null;
  const defaultApi = script && script.src ? new URL(script.src).origin : "";
  let seq = 0;

  const css = `
:host { all: initial; display: block; }
.pb { --ink:#16130F; --paper:#FBFAF7; --surface:#F2EDE5; --accent:#B4470C; --bright:#E0611A; --on-accent:#FFFFFF;
  font-family: Manrope, system-ui, sans-serif; color: var(--ink); background: var(--paper);
  font-size: 16px; line-height: 1.5; padding: 24px; border-radius: 12px; max-width: 42rem; box-sizing: border-box; }
.pb * { box-sizing: border-box; }
h2, h3 { font-family: Fraunces, Georgia, serif; line-height: 1.2; margin: 0 0 8px; font-weight: 600; }
h2 { font-size: 1.6rem; } h3 { font-size: 1.2rem; margin-top: 20px; }
p { margin: 0 0 16px; }
.muted { opacity: 0.85; font-size: 0.95rem; }
.step { font-size: 0.9rem; font-weight: 700; letter-spacing: 0.02em; margin: 0 0 6px; }
.progress { height: 6px; background: var(--surface); border-radius: 999px; margin: 0 0 20px; overflow: hidden; }
.progress span { display: block; height: 100%; background: var(--bright); }
.field { margin: 0 0 18px; }
label, legend { display: block; font-weight: 600; margin-bottom: 6px; padding: 0; }
legend { font-family: Fraunces, Georgia, serif; font-size: 1.25rem; line-height: 1.3; margin-bottom: 4px; }
fieldset { border: 0; padding: 0; margin: 0 0 18px; min-width: 0; }
input[type=text], input[type=email] { width: 100%; min-height: 44px; padding: 10px 12px; font: inherit;
  color: var(--ink); background: #fff; border: 2px solid var(--ink); border-radius: 8px; }
.choice { display: flex; align-items: flex-start; gap: 12px; min-height: 48px; padding: 12px 14px; font-weight: 400; cursor: pointer;
  background: #fff; border: 2px solid var(--surface); border-radius: 10px; margin: 0 0 8px; }
.choice:has(input:checked) { border-color: var(--ink); background: var(--surface); }
.choice input { width: 22px; height: 22px; margin: 1px 0 0; accent-color: var(--accent); flex: none; }
.row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
button { min-height: 44px; padding: 10px 22px; font: inherit; font-weight: 700; border: 0; border-radius: 999px;
  background: var(--accent); color: var(--on-accent); cursor: pointer; }
button[disabled] { opacity: 0.7; cursor: progress; }
button.quiet { background: transparent; color: var(--accent); text-decoration: underline; padding: 10px 4px; }
.score { font-family: Fraunces, Georgia, serif; font-size: 3rem; line-height: 1; margin: 0 0 4px; }
.bars { list-style: none; padding: 0; margin: 0 0 16px; }
.bars li { margin: 0 0 12px; }
.bars .label { display: flex; justify-content: space-between; gap: 12px; font-weight: 600; }
.bar { height: 10px; background: var(--surface); border-radius: 999px; overflow: hidden; margin-top: 4px; }
.bar span { display: block; height: 100%; background: var(--accent); }
.callout { background: var(--surface); border-radius: 10px; padding: 14px 16px; margin: 0 0 20px; }
.callout p { margin: 0 0 6px; } .callout p:last-child { margin: 0; }
:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
[tabindex="-1"]:focus { outline: none; }
.error { color: #9B1C1C; font-weight: 600; margin: 6px 0 0; }
[aria-invalid=true] { border-color: #9B1C1C !important; }
.summary { border: 2px solid #9B1C1C; border-radius: 8px; padding: 12px 16px; margin: 0 0 20px; background: #fff; }
.consent { display: flex; gap: 10px; align-items: flex-start; font-weight: 400; min-height: 44px; cursor: pointer; }
.consent input { width: 22px; height: 22px; margin: 2px 0 0; accent-color: var(--accent); flex: none; }
.trap { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;

  function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs: Record<string, string> = {},
    text?: string,
  ) {
    const n = document.createElement(tag);
    for (const k of Object.keys(attrs)) n.setAttribute(k, attrs[k]!);
    if (text !== undefined) n.textContent = text;
    return n;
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

  function mount(host: HTMLElement) {
    const api = (host.getAttribute("data-api") || defaultApi).replace(/\/$/, "");
    const fixedType = host.getAttribute("data-type");
    const id = `pbd${++seq}`;
    const root = host.attachShadow({ mode: "open" });
    const style = el("style");
    style.textContent = css;
    root.appendChild(style);
    const wrap = el("div", { class: "pb" });
    root.appendChild(wrap);
    fetch(`${api}/api/public/legal`, { credentials: "omit" })
      .then((r) => (r.ok ? r.json() : null))
      .then((l: { privacyUrl: string | null } | null) => {
        if (l?.privacyUrl) privacyLink(root, { privacyUrl: l.privacyUrl });
      })
      .catch(() => undefined);

    let info: Info | null = null;
    let type = fixedType === "nonprofit" ? "nonprofit" : "business";
    const answers: Record<string, string> = {};
    let results: Results | null = null;

    /** Replaces the content and moves focus to the new heading. */
    function screen(build: (box: HTMLElement) => HTMLElement | void, moveFocus = true) {
      wrap.textContent = "";
      const focus = build(wrap) || wrap.querySelector("h2");
      if (focus && moveFocus) {
        (focus as HTMLElement).setAttribute("tabindex", "-1");
        (focus as HTMLElement).focus();
      }
    }

    function failed(message: string) {
      screen((box) => {
        const h = box.appendChild(el("h2", {}, "Something went wrong"));
        box.appendChild(el("p", { role: "alert" }, message));
        const again = box.appendChild(el("button", { type: "button" }, "Start again"));
        again.addEventListener("click", () => intro());
        return h;
      });
    }

    function intro(moveFocus = true) {
      screen((box) => {
        const h = box.appendChild(el("h2", {}, "How ready are you to grow?"));
        box.appendChild(
          el(
            "p",
            {},
            "Twelve quick questions about strategy, your brand and website, your systems, your marketing and your proof. About five minutes. You'll see your results right away.",
          ),
        );
        const form = box.appendChild(
          el("form", { novalidate: "", "aria-label": "Start the diagnostic" }),
        );
        if (!fixedType) {
          const fs = form.appendChild(el("fieldset"));
          fs.appendChild(el("legend", {}, "Which describes you?"));
          for (const [value, label] of [
            ["business", "A business"],
            ["nonprofit", "A nonprofit or community organization"],
          ] as const) {
            const l = fs.appendChild(el("label", { class: "choice" }));
            const r = l.appendChild(el("input", { type: "radio", name: `${id}-type`, value }));
            if (value === type) r.checked = true;
            r.addEventListener("change", () => (type = value));
            l.appendChild(document.createTextNode(label));
          }
        }
        const go = form.appendChild(el("button", { type: "submit" }, "Start the diagnostic"));
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          go.disabled = true;
          go.textContent = "Loading the questions…";
          fetch(`${api}/api/public/diagnostic?type=${type}`, { credentials: "omit" })
            .then((r) => {
              if (!r.ok) throw new Error(String(r.status));
              return r.json() as Promise<Info>;
            })
            .then(
              (data) => {
                info = data;
                question(0);
              },
              () =>
                failed(
                  "The diagnostic isn't available right now. Please try again in a little while.",
                ),
            );
        });
        return h;
      }, moveFocus);
    }

    function question(i: number) {
      const qs = info!.questions;
      const q = qs[i]!;
      screen((box) => {
        const total = qs.length;
        const step = box.appendChild(el("p", { class: "step" }, `Question ${i + 1} of ${total}`));
        const bar = box.appendChild(el("div", { class: "progress", "aria-hidden": "true" }));
        bar.appendChild(el("span", { style: `width:${Math.round(((i + 1) / total) * 100)}%` }));
        const form = box.appendChild(el("form", { novalidate: "" }));
        const fs = form.appendChild(el("fieldset", { "aria-describedby": `${id}-q-help` }));
        fs.appendChild(el("legend", {}, q.prompt));
        fs.appendChild(el("p", { id: `${id}-q-help`, class: "muted" }, q.help));
        const err = el(
          "p",
          { id: `${id}-q-err`, class: "error", hidden: "" },
          "Choose the answer that fits best.",
        );
        for (const o of q.options) {
          const l = fs.appendChild(el("label", { class: "choice" }));
          const r = l.appendChild(
            el("input", { type: "radio", name: `${id}-${q.id}`, value: o.value }),
          );
          if (answers[q.id] === o.value) r.checked = true;
          r.addEventListener("change", () => {
            answers[q.id] = o.value;
            err.hidden = true;
            fs.removeAttribute("aria-invalid");
          });
          l.appendChild(document.createTextNode(o.label));
        }
        fs.appendChild(err);
        const row = form.appendChild(el("div", { class: "row" }));
        const last = i === total - 1;
        const next = row.appendChild(
          el("button", { type: "submit" }, last ? "See my results" : "Next question"),
        );
        if (i > 0) {
          const back = row.appendChild(el("button", { type: "button", class: "quiet" }, "Back"));
          back.addEventListener("click", () => question(i - 1));
        }
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          if (!answers[q.id]) {
            err.hidden = false;
            fs.setAttribute("aria-invalid", "true");
            fs.setAttribute("aria-describedby", `${id}-q-help ${id}-q-err`);
            (fs.querySelector("input") as HTMLInputElement).focus();
            return;
          }
          if (!last) return question(i + 1);
          next.disabled = true;
          next.textContent = "Adding it up…";
          fetch(`${api}/api/public/diagnostic/score`, {
            method: "POST",
            credentials: "omit",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ type, answers }),
          })
            .then((r) => {
              if (!r.ok) throw new Error(String(r.status));
              return r.json() as Promise<Results>;
            })
            .then(
              (r) => {
                results = r;
                showResults();
              },
              () => failed("We couldn't add up your answers just now. Please try again."),
            );
        });
        return step;
      });
    }

    function showResults() {
      const r = results!;
      screen((box) => {
        const h = box.appendChild(el("h2", {}, "Your results"));
        box.appendChild(el("p", { class: "score" }, `${r.overall}%`));
        box.appendChild(el("p", { class: "muted" }, "Overall. Higher means stronger."));
        const list = box.appendChild(el("ul", { class: "bars" }));
        for (const a of r.areas) {
          const li = list.appendChild(el("li"));
          const label = li.appendChild(el("div", { class: "label" }));
          label.appendChild(el("span", {}, a.name));
          label.appendChild(el("span", {}, `${a.score}%`));
          const bar = li.appendChild(el("div", { class: "bar", "aria-hidden": "true" }));
          bar.appendChild(el("span", { style: `width:${a.score}%` }));
        }
        const call = box.appendChild(el("div", { class: "callout" }));
        call.appendChild(el("p", {}, `Start with: ${r.focus.name}.`));
        call.appendChild(el("p", {}, `Your strongest area: ${r.strongest.name}.`));
        call.appendChild(
          el("p", {}, `What's holding you back most: ${r.holdingBack.name.toLowerCase()}.`),
        );
        box.appendChild(el("h3", {}, "Get your personal roadmap"));
        box.appendChild(
          el(
            "p",
            {},
            `A person at Proof & Batter turns your answers into a few clear next steps, and emails them to you within ${info!.promiseBusinessDays} business days. Free.`,
          ),
        );
        roadmapForm(box);
        const again = box.appendChild(
          el("button", { type: "button", class: "quiet" }, "Change my answers"),
        );
        again.addEventListener("click", () => question(0));
        return h;
      });
    }

    function roadmapForm(box: HTMLElement) {
      const form = box.appendChild(
        el("form", { novalidate: "", "aria-label": "Get your personal roadmap" }),
      );
      const summary = form.appendChild(
        el("div", { class: "summary", role: "alert", tabindex: "-1", hidden: "" }),
      );
      const input = (name: string, label: string, attrs: Record<string, string>) => {
        const f = form.appendChild(el("div", { class: "field" }));
        const inp = el("input", { id: `${id}-${name}`, name, ...attrs });
        f.appendChild(el("label", { for: inp.id }, label));
        f.appendChild(inp);
        return inp;
      };
      const name = input("name", "Your name", {
        type: "text",
        autocomplete: "name",
        maxlength: "200",
        required: "",
      });
      const email = input("email", "Email address", {
        type: "email",
        autocomplete: "email",
        maxlength: "254",
        required: "",
      });
      const biz = input(
        "businessName",
        type === "nonprofit" ? "Organization name (optional)" : "Business name (optional)",
        {
          type: "text",
          autocomplete: "organization",
          maxlength: "200",
        },
      );
      const trap = form.appendChild(el("div", { class: "trap", "aria-hidden": "true" }));
      trap.appendChild(el("label", {}, "Website"));
      const bot = trap.appendChild(
        el("input", { type: "text", name: "website", tabindex: "-1", autocomplete: "off" }),
      );
      const cf = form.appendChild(el("div", { class: "field" }));
      const cl = cf.appendChild(el("label", { class: "consent" }));
      const consent = cl.appendChild(
        el("input", { type: "checkbox", id: `${id}-consent`, name: "consent" }),
      );
      cl.appendChild(document.createTextNode(info!.consent));
      const button = form.appendChild(el("button", { type: "submit" }, "Send me my roadmap"));
      box.appendChild(
        el(
          "p",
          { class: "muted" },
          "We use your answers only to write your roadmap. We never ask for tax returns, bank or card numbers.",
        ),
      );
      const fields: Record<string, HTMLInputElement> = { name, email, businessName: biz, consent };

      function showErrors(issues: Issue[]) {
        summary.textContent = "";
        form.querySelectorAll(".error").forEach((n) => n.remove());
        form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
        summary.appendChild(el("p", { style: "margin:0" }, issues.map((i) => i.message).join(" ")));
        for (const i of issues) {
          const f = fields[i.path] || email;
          f.setAttribute("aria-invalid", "true");
          const errId = `${f.id}-err`;
          const holder = f.type === "checkbox" ? f.parentElement!.parentElement! : f.parentElement!;
          holder.appendChild(el("p", { id: errId, class: "error" }, i.message));
          f.setAttribute("aria-describedby", errId);
        }
        summary.hidden = false;
        summary.focus();
      }

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const issues: Issue[] = [];
        if (!name.value.trim()) issues.push({ path: "name", message: "Tell us your name." });
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.value.trim()))
          issues.push({ path: "email", message: "Enter an email address, like name@example.com." });
        if (!consent.checked)
          issues.push({
            path: "consent",
            message: "Check the box so we can email you your roadmap.",
          });
        if (issues.length) return showErrors(issues);
        button.disabled = true;
        button.textContent = "Sending…";
        fetch(`${api}/api/public/diagnostic`, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            type,
            answers,
            name: name.value.trim(),
            email: email.value.trim(),
            businessName: biz.value.trim(),
            consent: true,
            website: bot.value,
          }),
        })
          .then(async (r) => {
            const data = (await r.json().catch(() => ({}))) as {
              roadmapDueText?: string;
              issues?: Issue[];
            };
            if (r.ok) return done(data.roadmapDueText || "");
            if (data.issues && data.issues.length) return showErrors(data.issues);
            showErrors([
              {
                path: "email",
                message:
                  r.status === 429
                    ? "That's a lot of tries. Please wait a little while and try again."
                    : "We couldn't send that just now. Please try again.",
              },
            ]);
          })
          .catch(() =>
            showErrors([
              { path: "email", message: "We couldn't reach our service. Please try again." },
            ]),
          )
          .finally(() => {
            button.disabled = false;
            button.textContent = "Send me my roadmap";
          });
      });
    }

    function done(due: string) {
      screen((box) => {
        const h = box.appendChild(el("h2", {}, "You're all set"));
        box.appendChild(
          el(
            "p",
            { role: "status" },
            `We've emailed you a copy of your results. Your personal roadmap will arrive${due ? ` by ${due}` : " within a week"}.`,
          ),
        );
        return h;
      });
    }

    // On page load, leave focus where the page put it.
    intro(false);
  }

  function start() {
    document.querySelectorAll<HTMLElement>("[data-pb-diagnostic]").forEach((h) => {
      if (!h.shadowRoot) mount(h);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
