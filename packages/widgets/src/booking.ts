/*
 * Proof & Batter booking widget.
 *
 *   <div data-pb-booking data-org="ORG" data-service="SERVICE (optional)"></div>
 *   <script src="https://API/widgets/booking.js" async></script>
 *
 * Date → time → details → confirmation. No dependencies; renders inside a
 * Shadow DOM, themed with the organization's brand tokens. Times are shown in
 * the organization's timezone.
 */
(function () {
  interface Service {
    slug: string;
    name: string;
    description: string;
    durationMinutes: number;
    priceCents: number | null;
    locationType: "in_person" | "video" | "phone" | "travel";
    locationDetails: string;
    maxDaysAhead: number;
  }
  interface Loaded {
    org: { slug: string; name: string; timezone: string; branding: Record<string, string> };
    services: Service[];
    /** The exact words beside "Text me reminders", when the organization can text. */
    textWording?: string | null;
  }
  interface Booked {
    manageToken?: string;
    appointment: { when: string; where: string; service: { name: string } };
    links: { google: string; outlook: string; ics: string };
  }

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
.field { margin: 0 0 20px; }
label { display: block; font-weight: 600; margin-bottom: 6px; }
input, textarea { width: 100%; min-height: 44px; padding: 10px 12px; font: inherit; color: var(--ink); background: #fff;
  border: 2px solid var(--ink); border-radius: 8px; }
textarea { min-height: 100px; resize: vertical; }
button { min-height: 44px; padding: 10px 22px; font: inherit; font-weight: 700; border: 0; border-radius: 999px;
  background: var(--accent); color: var(--on-accent); cursor: pointer; }
button[disabled] { opacity: 0.7; cursor: progress; }
button.quiet { background: transparent; color: var(--link); text-decoration: underline; padding: 10px 4px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; margin: 0 0 16px; padding: 0; list-style: none; }
.grid button { width: 100%; border-radius: 8px; background: #fff; color: var(--ink); border: 2px solid var(--ink); font-weight: 600; padding: 8px; }
.grid button[aria-pressed=true] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.day small { display: block; font-weight: 400; }
.cards { list-style: none; padding: 0; margin: 0 0 16px; display: grid; gap: 10px; }
.cards button { width: 100%; text-align: left; border-radius: 10px; background: var(--surface); color: var(--ink); padding: 14px 16px; }
.cards small { display: block; font-weight: 400; }
.row { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
[tabindex="-1"]:focus { outline: none; }
.error { color: #9B1C1C; font-weight: 600; margin: 6px 0 0; }
[aria-invalid=true] { border-color: #9B1C1C !important; }
.summary { border: 2px solid #9B1C1C; border-radius: 8px; padding: 12px 16px; margin: 0 0 20px; background: #fff; }
.picked { background: var(--surface); border-radius: 8px; padding: 12px 16px; margin: 0 0 16px; }
.done { background: var(--surface); border-radius: 8px; padding: 16px; }
.consent { display: flex; gap: 10px; align-items: flex-start; min-height: 44px; font-weight: 400; }
.consent input { width: 22px; height: 22px; margin-top: 2px; flex: none; accent-color: currentColor; }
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
  const WHERE: Record<string, string> = {
    in_person: "In person",
    video: "Video call",
    phone: "Phone call",
    travel: "We come to you",
  };

  let seq = 0;
  const WINDOW = 14;

  function mount(host: HTMLElement) {
    const org = host.getAttribute("data-org") || "";
    const only = host.getAttribute("data-service") || "";
    const api = (host.getAttribute("data-api") || defaultApi).replace(/\/$/, "");
    const id = `pbb${++seq}`;
    const root = host.attachShadow({ mode: "open" });
    const wrap = el("div", { class: "pb" });
    root.appendChild(wrap);
    wrap.appendChild(el("p", { role: "status" }, "Loading times…"));
    const base = `${api}/api/public/orgs/${encodeURIComponent(org)}/booking`;

    const fail = (msg: string) => {
      wrap.textContent = "";
      wrap.appendChild(el("p", { role: "alert" }, msg));
    };

    fetch(base, { credentials: "omit" })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json() as Promise<Loaded>;
      })
      .then((data) => {
        const style = el("style");
        style.textContent = css(data.org.branding || {});
        privacyLink(root, data.org.branding || {});
        root.insertBefore(style, wrap);
        const services = only ? data.services.filter((s) => s.slug === only) : data.services;
        if (!services.length)
          return fail("Online booking isn't open right now. Please check back soon.");
        if (services.length === 1) pickDate(data, services[0]!, 0);
        else pickService(data, services);
      })
      .catch(() => fail("Sorry, booking isn't available right now. Please try again later."));

    const tzParts = (iso: string, tz: string) => {
      const d = new Date(iso);
      return {
        key: new Intl.DateTimeFormat("en-CA", {
          timeZone: tz,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(d),
        weekday: new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(d),
        day: new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          month: "short",
          day: "numeric",
        }).format(d),
        long: new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          weekday: "long",
          month: "long",
          day: "numeric",
        }).format(d),
        time: new Intl.DateTimeFormat("en-US", {
          timeZone: tz,
          hour: "numeric",
          minute: "2-digit",
        }).format(d),
      };
    };
    const zoneName = (tz: string) => {
      try {
        const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longGeneric" })
          .formatToParts(new Date())
          .find((x) => x.type === "timeZoneName");
        if (part) return part.value;
      } catch {
        /* older browsers */
      }
      return `${tz.replace(/_/g, " ")} time`;
    };
    const isoDay = (offset: number, tz: string) =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(Date.now() + offset * 86_400_000));

    function screen(title: string, back?: () => void) {
      wrap.textContent = "";
      if (back) {
        const b = el("button", { type: "button", class: "quiet" }, "← Back");
        b.addEventListener("click", back);
        wrap.appendChild(b);
      }
      const h = el("h2", { tabindex: "-1" }, title);
      wrap.appendChild(h);
      setTimeout(() => h.focus(), 0);
      return h;
    }
    function serviceLine(s: Service) {
      const bits = [`${s.durationMinutes} minutes`, WHERE[s.locationType] || ""];
      bits.push(s.priceCents ? money(s.priceCents) : "Free");
      return bits.filter(Boolean).join(" · ");
    }

    function pickService(data: Loaded, services: Service[]) {
      screen(`Book with ${data.org.name}`);
      wrap.appendChild(el("p", {}, "What would you like to book?"));
      const list = el("ul", { class: "cards" });
      for (const s of services) {
        const li = el("li");
        const b = el("button", { type: "button" });
        b.appendChild(el("strong", {}, s.name));
        b.appendChild(el("small", {}, serviceLine(s)));
        if (s.description) b.appendChild(el("small", {}, s.description));
        b.addEventListener("click", () => pickDate(data, s, 0, () => pickService(data, services)));
        li.appendChild(b);
        list.appendChild(li);
      }
      wrap.appendChild(list);
    }

    function pickDate(data: Loaded, s: Service, offset: number, back?: () => void) {
      const tz = data.org.timezone;
      screen(s.name, back);
      wrap.appendChild(el("p", { class: "muted" }, serviceLine(s)));
      if (s.description) wrap.appendChild(el("p", {}, s.description));
      const status = el("p", { role: "status" }, "Finding open times…");
      wrap.appendChild(status);
      const from = isoDay(offset, tz);
      const to = isoDay(offset + WINDOW - 1, tz);
      fetch(`${base}/${encodeURIComponent(s.slug)}/slots?from=${from}&to=${to}`, {
        credentials: "omit",
      })
        .then((r) => {
          if (!r.ok) throw new Error(String(r.status));
          return r.json() as Promise<{ slots: string[] }>;
        })
        .then(({ slots }) => {
          const days = new Map<string, string[]>();
          for (const t of slots) {
            const k = tzParts(t, tz).key;
            if (!days.has(k)) days.set(k, []);
            days.get(k)!.push(t);
          }
          status.textContent = days.size
            ? `Choose a day. Times are in ${zoneName(tz)}.`
            : "No open times in these two weeks.";
          const grid = el("ul", { class: "grid", "aria-label": "Days with open times" });
          days.forEach((times, k) => {
            const p = tzParts(times[0]!, tz);
            const li = el("li");
            const b = el("button", {
              type: "button",
              class: "day",
              "aria-label": `${p.weekday} ${p.day}: ${p.long}, ${times.length} open ${times.length === 1 ? "time" : "times"}`,
            });
            // The space keeps the visible text ("Tue 22") inside the spoken name.
            b.appendChild(document.createTextNode(`${p.weekday} `));
            b.appendChild(el("small", {}, p.day));
            b.addEventListener("click", () =>
              pickTime(data, s, times, k, () => pickDate(data, s, offset, back)),
            );
            li.appendChild(b);
            grid.appendChild(li);
          });
          wrap.appendChild(grid);
          const nav = el("div", { class: "row" });
          if (offset > 0) {
            const prev = el("button", { type: "button", class: "quiet" }, "Earlier dates");
            prev.addEventListener("click", () =>
              pickDate(data, s, Math.max(0, offset - WINDOW), back),
            );
            nav.appendChild(prev);
          }
          if (offset + WINDOW < s.maxDaysAhead) {
            const next = el("button", { type: "button", class: "quiet" }, "Later dates");
            next.addEventListener("click", () => pickDate(data, s, offset + WINDOW, back));
            nav.appendChild(next);
          }
          wrap.appendChild(nav);
        })
        .catch(() => {
          status.textContent = "We couldn't load times. Check your connection and try again.";
          status.setAttribute("role", "alert");
        });
    }

    function pickTime(data: Loaded, s: Service, times: string[], _day: string, back: () => void) {
      const tz = data.org.timezone;
      screen(tzParts(times[0]!, tz).long, back);
      wrap.appendChild(el("p", {}, `Choose a time for your ${s.name.toLowerCase()}.`));
      const grid = el("ul", { class: "grid", "aria-label": "Open times" });
      for (const t of times) {
        const li = el("li");
        const b = el("button", { type: "button" }, tzParts(t, tz).time);
        b.addEventListener("click", () =>
          details(data, s, t, () => pickTime(data, s, times, _day, back)),
        );
        li.appendChild(b);
        grid.appendChild(li);
      }
      wrap.appendChild(grid);
    }

    function details(data: Loaded, s: Service, startsAt: string, back: () => void) {
      const tz = data.org.timezone;
      const p = tzParts(startsAt, tz);
      screen("Your details", back);
      const picked = el("div", { class: "picked" });
      picked.appendChild(el("strong", {}, s.name));
      picked.appendChild(el("div", {}, `${p.long} at ${p.time}`));
      wrap.appendChild(picked);
      const summary = el("div", { class: "summary", role: "alert", tabindex: "-1", hidden: "" });
      wrap.appendChild(summary);
      const form = el("form", { novalidate: "" });
      const fields: [string, string, string, boolean, string][] = [
        ["firstName", "First name", "text", true, "given-name"],
        ["lastName", "Last name", "text", false, "family-name"],
        ["email", "Email", "email", true, "email"],
        ["phone", "Phone", "tel", false, "tel"],
      ];
      if (s.locationType === "travel")
        fields.push(["address", "Where should we meet you?", "text", true, "street-address"]);
      for (const [key, label, type, req, auto] of fields) {
        const f = el("div", { class: "field" });
        f.appendChild(el("label", { for: `${id}-${key}` }, label + (req ? " (required)" : "")));
        const input = el("input", { id: `${id}-${key}`, name: key, type, autocomplete: auto });
        if (req) input.setAttribute("aria-required", "true");
        f.appendChild(input);
        form.appendChild(f);
      }
      const nf = el("div", { class: "field" });
      nf.appendChild(el("label", { for: `${id}-notes` }, "Anything we should know? (optional)"));
      nf.appendChild(
        el(
          "span",
          { class: "muted", id: `${id}-notes-help` },
          "Please don't include Social Security, bank or card numbers.",
        ),
      );
      nf.appendChild(
        el("textarea", {
          id: `${id}-notes`,
          name: "notes",
          rows: "3",
          "aria-describedby": `${id}-notes-help`,
        }),
      );
      form.appendChild(nf);
      const trap = el("div", { class: "trap", "aria-hidden": "true" });
      trap.appendChild(el("label", { for: `${id}-website` }, "Leave this empty"));
      trap.appendChild(
        el("input", { id: `${id}-website`, type: "text", tabindex: "-1", autocomplete: "off" }),
      );
      form.appendChild(trap);
      let textMe: HTMLInputElement | null = null;
      if (data.textWording) {
        const tf = el("div", { class: "field" });
        const tl = el("label", { class: "consent", for: `${id}-textMe` });
        textMe = el("input", {
          type: "checkbox",
          id: `${id}-textMe`,
          name: "textMe",
        }) as HTMLInputElement;
        tl.appendChild(textMe);
        // The exact wording the person agrees to, kept with their consent.
        tl.appendChild(el("span", {}, data.textWording));
        tf.appendChild(tl);
        form.appendChild(tf);
      }
      form.appendChild(
        el(
          "p",
          { class: "muted" },
          "We'll email your confirmation and a link to change or cancel.",
        ),
      );
      const button = el("button", { type: "submit" }, "Book this time");
      form.appendChild(button);
      wrap.appendChild(form);

      const val = (k: string) =>
        (root.getElementById(`${id}-${k}`) as HTMLInputElement | null)?.value.trim() || "";
      const show = (issues: { path: string; message: string }[]) => {
        summary.textContent = "";
        form.querySelectorAll(".error").forEach((n) => n.remove());
        form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
        summary.appendChild(el("p", {}, "Please fix these and try again:"));
        const list = el("ul");
        for (const i of issues) {
          const input = i.path ? root.getElementById(`${id}-${i.path}`) : null;
          const li = el("li", {}, i.message);
          if (input) {
            input.setAttribute("aria-invalid", "true");
            const err = el("p", { class: "error", id: `${id}-${i.path}-error` }, i.message);
            input.parentElement?.appendChild(err);
            const d = input.getAttribute("aria-describedby");
            input.setAttribute("aria-describedby", d ? `${d} ${err.id}` : err.id);
          }
          list.appendChild(li);
        }
        summary.appendChild(list);
        summary.hidden = false;
        summary.focus();
      };

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const issues: { path: string; message: string }[] = [];
        if (!val("firstName"))
          issues.push({ path: "firstName", message: "Please enter your first name." });
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val("email")))
          issues.push({
            path: "email",
            message: "Please enter an email address like name@example.com.",
          });
        if (textMe?.checked && val("phone").replace(/\D/g, "").length < 10)
          issues.push({
            path: "phone",
            message: "Enter your mobile number, like (713) 555-0123, to get texts.",
          });
        if (s.locationType === "travel" && !val("address"))
          issues.push({ path: "address", message: "Please tell us where to meet you." });
        if (issues.length) return show(issues);
        button.disabled = true;
        button.textContent = "Booking…";
        fetch(`${base}/${encodeURIComponent(s.slug)}`, {
          method: "POST",
          credentials: "omit",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            startsAt,
            firstName: val("firstName"),
            lastName: val("lastName"),
            email: val("email"),
            phone: val("phone"),
            address: val("address"),
            notes: val("notes"),
            website: val("website") || undefined,
          }),
        })
          .then(async (r) => {
            const body = (await r.json().catch(() => ({}))) as Partial<Booked> & {
              message?: string;
              error?: string;
              field?: string;
              issues?: { path: string; message: string }[];
            };
            if (r.ok) {
              if (textMe?.checked && body.manageToken) {
                const t = await fetch(`${base}/text-reminders`, {
                  method: "POST",
                  credentials: "omit",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ token: body.manageToken, phone: val("phone") }),
                }).catch(() => null);
                return confirmed(data, s, startsAt, body, t?.ok ? "yes" : "failed");
              }
              return confirmed(data, s, startsAt, body, null);
            }
            button.disabled = false;
            button.textContent = "Book this time";
            if (body.error === "slot_unavailable") {
              show([
                {
                  path: "",
                  message: "Someone just took that time. Please go back and pick another.",
                },
              ]);
              return;
            }
            if (r.status === 429)
              return show([
                {
                  path: "",
                  message: "We've had a lot of bookings from here. Please try again in an hour.",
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
            button.textContent = "Book this time";
            show([
              {
                path: "",
                message: "We couldn't reach the server. Check your connection and try again.",
              },
            ]);
          });
      });
    }

    function confirmed(
      data: Loaded,
      s: Service,
      startsAt: string,
      body: Partial<Booked>,
      texts: "yes" | "failed" | null,
    ) {
      const p = tzParts(startsAt, data.org.timezone);
      wrap.textContent = "";
      const done = el("div", { class: "done", role: "status", tabindex: "-1" });
      done.appendChild(el("h2", {}, "You're booked"));
      done.appendChild(el("p", {}, `${s.name} with ${data.org.name}`));
      done.appendChild(
        el("p", {}, body.appointment ? body.appointment.when : `${p.long} at ${p.time}`),
      );
      if (body.appointment && body.appointment.where)
        done.appendChild(el("p", {}, body.appointment.where));
      done.appendChild(
        el("p", {}, "We've emailed your confirmation, with a link to change or cancel."),
      );
      if (texts === "yes")
        done.appendChild(
          el("p", {}, "We'll text your reminders too. Reply STOP anytime to stop texts."),
        );
      if (texts === "failed")
        done.appendChild(
          el("p", {}, "We couldn't set up text reminders, so your reminders will come by email."),
        );
      if (body.links) {
        done.appendChild(el("h3", {}, "Add it to your calendar"));
        const ul = el("ul", { class: "links" });
        const add = (href: string, text: string, extra: Record<string, string> = {}) => {
          const li = el("li");
          li.appendChild(el("a", { href, target: "_blank", rel: "noopener", ...extra }, text));
          ul.appendChild(li);
        };
        add(body.links.google, "Google Calendar");
        add(body.links.outlook, "Outlook");
        const ics = URL.createObjectURL(new Blob([body.links.ics], { type: "text/calendar" }));
        add(ics, "Apple or other (.ics)", { download: "appointment.ics" });
        done.appendChild(ul);
      }
      wrap.appendChild(done);
      done.focus();
    }
  }

  function start() {
    document.querySelectorAll<HTMLElement>("[data-pb-booking]").forEach((h) => {
      if (!h.shadowRoot) mount(h);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
