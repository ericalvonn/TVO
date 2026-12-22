/*
 * Proof & Batter events widget.
 *
 *   <div data-pb-events data-org="ORG" data-event="EVENT (optional)"></div>
 *   <script src="https://API/widgets/events.js" async></script>
 *
 * Lists upcoming events and registers for one. Youth events are registered by
 * a parent or guardian, and ask only for what the event needs: each child's
 * name and age or grade, allergies or medical notes if the event collects
 * them, and a pickup contact.
 */
(function () {
  interface EventSummary {
    slug: string;
    title: string;
    startsAt: string;
    endsAt: string;
    timezone: string;
    location: string;
    audience: "youth" | "adults" | "all";
    minAge: number | null;
    maxAge: number | null;
    priceCents: number | null;
    capacity: number | null;
    waitlistEnabled: boolean;
    spotsLeft: number | null;
    open: boolean;
    status: string;
  }
  interface EventFull extends EventSummary {
    description: string;
    collectMedicalNotes: boolean;
    collectPickup: boolean;
  }
  type Org = { slug: string; name: string; timezone: string; branding: Record<string, string> };
  type Issue = { path: string; message: string };

  const script = document.currentScript as HTMLScriptElement | null;
  const defaultApi = script && script.src ? new URL(script.src).origin : "";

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
  const money = (cents: number) =>
    new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
  function when(e: EventSummary) {
    const day = new Intl.DateTimeFormat("en-US", {
      timeZone: e.timezone,
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    const time = new Intl.DateTimeFormat("en-US", {
      timeZone: e.timezone,
      hour: "numeric",
      minute: "2-digit",
    });
    const s = new Date(e.startsAt);
    const t = new Date(e.endsAt);
    return day.format(s) === day.format(t)
      ? `${day.format(s)}, ${time.format(s)} – ${time.format(t)}`
      : `${day.format(s)} ${time.format(s)} – ${day.format(t)} ${time.format(t)}`;
  }
  function audience(e: EventSummary) {
    if (e.audience === "youth") {
      if (e.minAge !== null && e.maxAge !== null) return `For ages ${e.minAge}–${e.maxAge}`;
      if (e.minAge !== null) return `For ages ${e.minAge} and up`;
      if (e.maxAge !== null) return `For ages ${e.maxAge} and under`;
      return "For young people";
    }
    return e.audience === "adults" ? "For adults" : "For everyone";
  }
  function spots(e: EventSummary) {
    if (e.status === "cancelled") return "This event is cancelled.";
    if (!e.open) return "Registration is closed.";
    if (e.spotsLeft === null) return "Open registration";
    if (e.spotsLeft === 0) return e.waitlistEnabled ? "Full — join the waitlist" : "Full";
    return `${e.spotsLeft} ${e.spotsLeft === 1 ? "spot" : "spots"} left`;
  }

  let seq = 0;

  function mount(host: HTMLElement) {
    const orgSlug = host.getAttribute("data-org") || "";
    const only = host.getAttribute("data-event") || "";
    const api = (host.getAttribute("data-api") || defaultApi).replace(/\/$/, "");
    const id = `pbe${++seq}`;
    const root = host.attachShadow({ mode: "open" });
    const style = el("style");
    root.appendChild(style);
    const wrap = el("div", { class: "pb" });
    root.appendChild(wrap);
    wrap.appendChild(el("p", { role: "status" }, "Loading events…"));
    const base = `${api}/api/public/orgs/${encodeURIComponent(orgSlug)}/events`;
    const get = <T>(url: string) =>
      fetch(url, { credentials: "omit" }).then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json() as Promise<T>;
      });
    const fail = (msg: string) => {
      wrap.textContent = "";
      wrap.appendChild(el("p", { role: "alert" }, msg));
    };
    const theme = (org: Org) => {
      style.textContent = css(org.branding || {});
      privacyLink(root, org.branding || {});
    };

    function screen(title: string, back?: () => void) {
      wrap.textContent = "";
      if (back) {
        const b = el("button", { type: "button", class: "quiet" }, "← All events");
        b.addEventListener("click", back);
        wrap.appendChild(b);
      }
      const h = el("h2", { tabindex: "-1" }, title);
      wrap.appendChild(h);
      setTimeout(() => h.focus(), 0);
    }

    if (only) openEvent(only);
    else list();

    function list() {
      get<{ org: Org; events: EventSummary[] }>(base)
        .then(({ org, events }) => {
          theme(org);
          screen(`Upcoming at ${org.name}`);
          if (!events.length)
            return wrap.appendChild(
              el("p", {}, "No upcoming events right now. Please check back soon."),
            );
          const ul = el("ul", { class: "cards" });
          for (const e of events) {
            const li = el("li");
            const b = el("button", { type: "button" });
            b.appendChild(el("strong", {}, e.title));
            b.appendChild(el("small", {}, when(e)));
            b.appendChild(
              el(
                "small",
                {},
                `${audience(e)} · ${e.priceCents ? money(e.priceCents) : "Free"} · ${spots(e)}`,
              ),
            );
            b.addEventListener("click", () => openEvent(e.slug, list));
            li.appendChild(b);
            ul.appendChild(li);
          }
          wrap.appendChild(ul);
          return undefined;
        })
        .catch(() => fail("Sorry, events aren't available right now. Please try again later."));
    }

    function openEvent(slug: string, back?: () => void) {
      get<{ org: Org; event: EventFull }>(`${base}/${encodeURIComponent(slug)}`)
        .then(({ org, event }) => {
          theme(org);
          render(org, event, back);
        })
        .catch(() => fail("Sorry, we couldn't find that event."));
    }

    function render(org: Org, e: EventFull, back?: () => void) {
      screen(e.title, back);
      const facts = el("div", { class: "facts" });
      facts.appendChild(el("p", {}, when(e)));
      if (e.location) facts.appendChild(el("p", {}, e.location));
      facts.appendChild(
        el(
          "p",
          {},
          `${audience(e)} · ${e.priceCents ? `${money(e.priceCents)} per person` : "Free"}`,
        ),
      );
      facts.appendChild(el("p", {}, spots(e)));
      wrap.appendChild(facts);
      if (e.description) wrap.appendChild(el("p", {}, e.description));
      const full = e.spotsLeft === 0;
      if (!e.open || (full && !e.waitlistEnabled)) return;

      const youth = e.audience === "youth";
      const summary = el("div", { class: "summary", role: "alert", tabindex: "-1", hidden: "" });
      wrap.appendChild(el("h3", {}, youth ? "Register your children" : "Register"));
      if (youth)
        wrap.appendChild(
          el(
            "p",
            { class: "muted" },
            "A parent or guardian registers. Children don't need an account.",
          ),
        );
      wrap.appendChild(summary);
      const form = el("form", { novalidate: "" });
      wrap.appendChild(form);

      const input = (
        parent: HTMLElement,
        key: string,
        label: string,
        type = "text",
        req = false,
        auto = "",
        help = "",
      ) => {
        const f = el("div", { class: "field" });
        f.appendChild(el("label", { for: `${id}-${key}` }, label + (req ? " (required)" : "")));
        if (help) f.appendChild(el("span", { class: "muted", id: `${id}-${key}-help` }, help));
        const tag =
          type === "textarea"
            ? el("textarea", { id: `${id}-${key}`, rows: "2" })
            : el("input", { id: `${id}-${key}`, type });
        if (auto) tag.setAttribute("autocomplete", auto);
        if (help) tag.setAttribute("aria-describedby", `${id}-${key}-help`);
        if (req) tag.setAttribute("aria-required", "true");
        f.appendChild(tag);
        parent.appendChild(f);
      };

      const who = el("fieldset");
      who.appendChild(el("legend", {}, youth ? "Parent or guardian" : "Your details"));
      input(who, "registrant-firstName", "First name", "text", true, "given-name");
      input(who, "registrant-lastName", "Last name", "text", false, "family-name");
      input(who, "registrant-email", "Email", "email", true, "email");
      input(who, "registrant-phone", "Phone", "tel", false, "tel");
      form.appendChild(who);

      const kids = el("div");
      let count = 0;
      const addChild = () => {
        const i = count++;
        const fs = el("fieldset", { "data-child": String(i) });
        fs.appendChild(el("legend", {}, `Child ${i + 1}`));
        input(fs, `participants-${i}-firstName`, "First name", "text", true);
        input(fs, `participants-${i}-lastName`, "Last name");
        input(
          fs,
          `participants-${i}-ageOrGrade`,
          "Age or grade",
          "text",
          true,
          "",
          "For example 8, or 3rd grade.",
        );
        if (e.collectMedicalNotes)
          input(
            fs,
            `participants-${i}-medicalNotes`,
            "Allergies or medical notes",
            "textarea",
            false,
            "",
            "Only what our staff need to keep your child safe.",
          );
        if (i > 0) {
          const rm = el("button", { type: "button", class: "quiet" }, `Remove child ${i + 1}`);
          rm.addEventListener("click", () => {
            fs.remove();
            addBtn.hidden = false;
            (root.getElementById(`${id}-add`) as HTMLElement | null)?.focus();
          });
          fs.appendChild(rm);
        }
        kids.appendChild(fs);
        addBtn.hidden = kids.children.length >= 6;
      };
      const addBtn = el(
        "button",
        { type: "button", class: "quiet", id: `${id}-add` },
        "Add another child",
      );
      if (youth) {
        form.appendChild(kids);
        form.appendChild(addBtn);
        addChild();
        addBtn.addEventListener("click", () => {
          addChild();
          (
            root.getElementById(`${id}-participants-${count - 1}-firstName`) as HTMLElement | null
          )?.focus();
        });
        if (e.collectPickup) {
          const pick = el("fieldset");
          pick.appendChild(el("legend", {}, "Who will pick up?"));
          input(pick, "pickup-name", "Name", "text", true);
          input(pick, "pickup-phone", "Phone", "tel", true);
          form.appendChild(pick);
        }
        const g = el("div", { class: "field" });
        const lab = el("label", { class: "choice", for: `${id}-guardianConfirmed` });
        lab.appendChild(
          el("input", { type: "checkbox", id: `${id}-guardianConfirmed`, "aria-required": "true" }),
        );
        lab.appendChild(
          document.createTextNode(
            "I am the parent or legal guardian of each child I'm registering. (required)",
          ),
        );
        g.appendChild(lab);
        form.appendChild(g);
      }
      const trap = el("div", { class: "trap", "aria-hidden": "true" });
      trap.appendChild(el("label", { for: `${id}-website` }, "Leave this empty"));
      trap.appendChild(
        el("input", { id: `${id}-website`, type: "text", tabindex: "-1", autocomplete: "off" }),
      );
      form.appendChild(trap);
      if (e.priceCents)
        form.appendChild(
          el(
            "p",
            { class: "muted" },
            `The fee is ${money(e.priceCents)} per person. We'll tell you how to pay.`,
          ),
        );
      const label = full ? "Join the waitlist" : youth ? "Register my children" : "Register";
      const button = el("button", { type: "submit" }, label);
      form.appendChild(button);

      const val = (k: string) =>
        (root.getElementById(`${id}-${k}`) as HTMLInputElement | null)?.value.trim() || "";
      // Children can be removed from the middle; map the server's list index back to the form.
      let order: string[] = [];
      const fieldId = (path: string) =>
        path
          .replace(
            /^participants\.(\d+)\./,
            (_m, n: string) => `participants.${order[Number(n)] ?? n}.`,
          )
          .replace(/\./g, "-");
      const show = (issues: Issue[]) => {
        summary.textContent = "";
        form.querySelectorAll(".error").forEach((n) => n.remove());
        form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
        summary.appendChild(el("p", {}, "Please fix these and try again:"));
        const ul = el("ul");
        for (const i of issues) {
          const target = i.path ? root.getElementById(`${id}-${fieldId(i.path)}`) : null;
          ul.appendChild(el("li", {}, i.message));
          if (target) {
            target.setAttribute("aria-invalid", "true");
            const err = el("p", { class: "error", id: `${target.id}-error` }, i.message);
            target.parentElement?.appendChild(err);
            const d = target.getAttribute("aria-describedby");
            target.setAttribute("aria-describedby", d ? `${d} ${err.id}` : err.id);
          }
        }
        summary.appendChild(ul);
        summary.hidden = false;
        summary.focus();
      };

      form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const issues: Issue[] = [];
        if (!val("registrant-firstName"))
          issues.push({ path: "registrant.firstName", message: "Please enter your first name." });
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val("registrant-email")))
          issues.push({
            path: "registrant.email",
            message: "Please enter an email address like name@example.com.",
          });
        const participants: Record<string, string>[] = [];
        order = [];
        if (youth) {
          kids.querySelectorAll<HTMLElement>("fieldset[data-child]").forEach((fs, n) => {
            const i = fs.getAttribute("data-child")!;
            order.push(i);
            const p = {
              firstName: val(`participants-${i}-firstName`),
              lastName: val(`participants-${i}-lastName`),
              ageOrGrade: val(`participants-${i}-ageOrGrade`),
              medicalNotes: val(`participants-${i}-medicalNotes`),
            };
            if (!p.firstName)
              issues.push({
                path: `participants.${n}.firstName`,
                message: `Please enter child ${n + 1}'s first name.`,
              });
            if (!p.ageOrGrade)
              issues.push({
                path: `participants.${n}.ageOrGrade`,
                message: `Please enter child ${n + 1}'s age or grade.`,
              });
            participants.push(p);
          });
          if (e.collectPickup && (!val("pickup-name") || !val("pickup-phone")))
            issues.push({
              path: !val("pickup-name") ? "pickup.name" : "pickup.phone",
              message: "Please tell us who will pick up, with a phone number.",
            });
          if (!(root.getElementById(`${id}-guardianConfirmed`) as HTMLInputElement).checked)
            issues.push({
              path: "guardianConfirmed",
              message: "Please confirm you are the parent or legal guardian.",
            });
        }
        if (issues.length) return show(issues);
        button.disabled = true;
        button.textContent = "Registering…";
        fetch(`${base}/${encodeURIComponent(e.slug)}/registrations`, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            registrant: {
              firstName: val("registrant-firstName"),
              lastName: val("registrant-lastName"),
              email: val("registrant-email"),
              phone: val("registrant-phone"),
            },
            participants,
            pickup: { name: val("pickup-name"), phone: val("pickup-phone") },
            guardianConfirmed: youth
              ? (root.getElementById(`${id}-guardianConfirmed`) as HTMLInputElement).checked
              : false,
            website: val("website") || undefined,
          }),
        })
          .then(async (r) => {
            const body = (await r.json().catch(() => ({}))) as {
              registration?: { status: string; when: string };
              links?: { google: string; outlook: string; ics: string } | null;
              message?: string;
              field?: string;
              issues?: Issue[];
            };
            if (r.ok)
              return done(org, e, body.registration?.status || "confirmed", body.links || null);
            button.disabled = false;
            button.textContent = label;
            if (r.status === 429)
              return show([
                {
                  path: "",
                  message:
                    "We've had a lot of registrations from here. Please try again in an hour.",
                },
              ]);
            show(
              body.issues && body.issues.length
                ? body.issues
                : [
                    {
                      path: body.field || "",
                      message: body.message || "Something went wrong. Please try again.",
                    },
                  ],
            );
          })
          .catch(() => {
            button.disabled = false;
            button.textContent = label;
            show([
              {
                path: "",
                message: "We couldn't reach the server. Check your connection and try again.",
              },
            ]);
          });
      });
    }

    function done(
      org: Org,
      e: EventFull,
      status: string,
      links: { google: string; outlook: string; ics: string } | null,
    ) {
      wrap.textContent = "";
      const box = el("div", { class: "done", role: "status", tabindex: "-1" });
      const waiting = status === "waitlisted";
      box.appendChild(el("h2", {}, waiting ? "You're on the waitlist" : "You're registered"));
      box.appendChild(el("p", {}, `${e.title} with ${org.name}`));
      box.appendChild(el("p", {}, when(e)));
      box.appendChild(
        el(
          "p",
          {},
          waiting
            ? "We'll email you if a spot opens up. Your place in line is saved."
            : "We've emailed your confirmation, with a link to cancel if plans change.",
        ),
      );
      if (links) {
        box.appendChild(el("h3", {}, "Add it to your calendar"));
        const ul = el("ul", { class: "links" });
        const add = (href: string, text: string, extra: Record<string, string> = {}) => {
          const li = el("li");
          li.appendChild(el("a", { href, target: "_blank", rel: "noopener", ...extra }, text));
          ul.appendChild(li);
        };
        add(links.google, "Google Calendar");
        add(links.outlook, "Outlook");
        add(
          URL.createObjectURL(new Blob([links.ics], { type: "text/calendar" })),
          "Apple or other (.ics)",
          { download: "event.ics" },
        );
        box.appendChild(ul);
      }
      wrap.appendChild(box);
      box.focus();
    }
  }

  function start() {
    document.querySelectorAll<HTMLElement>("[data-pb-events]").forEach((h) => {
      if (!h.shadowRoot) mount(h);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
