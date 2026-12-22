import { createHash, randomBytes } from "node:crypto";
import type { EmailMessage } from "@pb/providers";
import { escapeHtml } from "../auth/emails.js";
import type { Encryptor } from "../lib/crypto.js";
import {
  buildIcs,
  googleCalendarLink,
  outlookCalendarLink,
  type CalendarEntry,
} from "../lib/ics.js";

/** What app.appointment_json returns. manageTokenEnc never leaves the API. */
export interface AppointmentJson {
  id: string;
  status: "booked" | "cancelled" | "completed" | "no_show";
  startsAt: string;
  endsAt: string;
  timezone: string;
  location: string;
  notes: string;
  source: string;
  sequence: number;
  canChange: boolean;
  service: {
    slug: string;
    name: string;
    description: string;
    durationMinutes: number;
    priceCents: number | null;
    locationType: "in_person" | "video" | "phone" | "travel";
    locationDetails: string;
  };
  org: { id: string; slug: string; name: string; branding: Record<string, string> };
  staff: { id: string; name: string; email: string };
  contact: { id: string; firstName: string; lastName: string; email: string | null };
  calendarConnectionId: string | null;
  calendarEventId: string | null;
  manageTokenEnc: string | null;
  previousStartsAt?: string;
}

export interface EventJson {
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
  status: string;
  capacity: number | null;
  waitlistEnabled: boolean;
  spotsLeft: number | null;
  open: boolean;
  description?: string;
  collectMedicalNotes?: boolean;
  collectPickup?: boolean;
}

export interface RegistrationJson {
  id: string;
  status: "confirmed" | "waitlisted" | "cancelled";
  paymentStatus: string;
  canChange: boolean;
  event: EventJson;
  org: { id: string; slug: string; name: string; branding: Record<string, string> };
  registrant: { firstName: string; lastName: string; email: string | null };
  participants: { id: string; firstName: string; lastName: string; status: string }[];
  manageTokenEnc: string | null;
}

// --- Manage tokens ----------------------------------------------------------

type TokenKind = "appointment" | "registration";
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

/** A new secret link token: the hash is the lookup key, the ciphertext lets us email the link again. */
export function newManageToken(enc: Encryptor, kind: TokenKind) {
  const token = randomBytes(24).toString("base64url");
  return { token, hash: hashToken(token), enc: enc.encrypt(token, `manage:${kind}`) };
}

export function openManageToken(enc: Encryptor, kind: TokenKind, ciphertext: string | null) {
  if (!ciphertext) return null;
  try {
    return enc.decrypt(ciphertext, `manage:${kind}`);
  } catch {
    return null;
  }
}

/** The token rides in the fragment, so it never reaches a server log. */
export function manageUrl(portalUrl: string, org: string, kind: TokenKind, token: string | null) {
  const base = `${portalUrl.replace(/\/$/, "")}/${encodeURIComponent(org)}`;
  return token ? `${base}/manage/${kind}#token=${token}` : base;
}

// --- Display ----------------------------------------------------------------

export function localWhen(iso: string | Date, timezone: string, withZone = false) {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(d);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    ...(withZone ? { timeZoneName: "short" } : {}),
  }).format(d);
  return `${day} at ${time}`;
}

const LOCATION: Record<AppointmentJson["service"]["locationType"], string> = {
  in_person: "In person",
  video: "Video call",
  phone: "Phone call",
  travel: "We come to you",
};

export function whereText(a: Pick<AppointmentJson, "location" | "service">) {
  return a.location || LOCATION[a.service.locationType];
}

function entryForAppointment(a: AppointmentJson, from: string, manage: string): CalendarEntry {
  return {
    uid: `appointment-${a.id}@proofandbatter`,
    sequence: a.sequence,
    start: new Date(a.startsAt),
    end: new Date(a.endsAt),
    title: `${a.service.name} with ${a.org.name}`,
    description: [
      a.service.locationType === "video" || a.service.locationType === "phone"
        ? a.service.locationDetails || LOCATION[a.service.locationType]
        : "",
      `Change or cancel: ${manage}`,
    ]
      .filter(Boolean)
      .join("\n"),
    location:
      a.service.locationType === "in_person" || a.service.locationType === "travel"
        ? a.location
        : "",
    organizer: { name: a.org.name, email: emailAddress(from) },
    cancelled: a.status === "cancelled",
    url: manage,
  };
}

function entryForEvent(r: RegistrationJson, from: string, manage: string): CalendarEntry {
  return {
    uid: `registration-${r.id}@proofandbatter`,
    sequence: r.status === "cancelled" ? 1 : 0,
    start: new Date(r.event.startsAt),
    end: new Date(r.event.endsAt),
    title: r.event.title,
    description: `${r.org.name}\nYour registration: ${manage}`,
    location: r.event.location,
    organizer: { name: r.org.name, email: emailAddress(from) },
    cancelled: r.status === "cancelled",
    url: manage,
  };
}

function emailAddress(from: string) {
  return /<([^>]+)>/.exec(from)?.[1] ?? from;
}

export function calendarLinks(entry: CalendarEntry) {
  return {
    google: googleCalendarLink(entry),
    outlook: outlookCalendarLink(entry),
    ics: buildIcs(entry),
  };
}

export function appointmentLinks(a: AppointmentJson, from: string, manage: string) {
  return calendarLinks(entryForAppointment(a, from, manage));
}

export function registrationLinks(r: RegistrationJson, from: string, manage: string) {
  return calendarLinks(entryForEvent(r, from, manage));
}

/** Only what the booker should see about their own appointment. */
export function publicAppointment(a: AppointmentJson) {
  return {
    status: a.status,
    startsAt: a.startsAt,
    endsAt: a.endsAt,
    timezone: a.timezone,
    when: localWhen(a.startsAt, a.timezone, true),
    where: whereText(a),
    canChange: a.canChange,
    service: a.service,
    org: { slug: a.org.slug, name: a.org.name, branding: a.org.branding },
    firstName: a.contact.firstName,
  };
}

export function publicRegistration(r: RegistrationJson) {
  return {
    status: r.status,
    paymentStatus: r.paymentStatus,
    canChange: r.canChange,
    when: localWhen(r.event.startsAt, r.event.timezone, true),
    event: r.event,
    org: { slug: r.org.slug, name: r.org.name, branding: r.org.branding },
    firstName: r.registrant.firstName,
    participants: r.participants,
  };
}

// --- Emails -----------------------------------------------------------------

export type AppointmentMail = "booked" | "moved" | "cancelled" | "reminder";

export function render(o: {
  to: string;
  subject: string;
  hello: string;
  paragraphs: string[];
  links: { label: string; href: string }[];
  signoff: string;
  kind: string;
  ics?: { filename: string; content: string };
}): EmailMessage {
  const text = [
    o.hello,
    "",
    ...o.paragraphs.flatMap((p) => [p, ""]),
    ...o.links.map((l) => `${l.label}: ${l.href}`),
    "",
    `— ${o.signoff}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(o.hello)}</p>`,
    ...o.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`),
    o.links.length
      ? `<ul>${o.links.map((l) => `<li><a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a></li>`).join("")}</ul>`
      : "",
    `<p>— ${escapeHtml(o.signoff)}</p>`,
  ].join("");
  return {
    to: o.to,
    subject: o.subject,
    text,
    html,
    tags: { kind: o.kind },
    ...(o.ics
      ? {
          attachments: [
            {
              filename: o.ics.filename,
              contentType: "text/calendar; charset=utf-8; method=PUBLISH",
              content: o.ics.content,
            },
          ],
        }
      : {}),
  };
}

export function appointmentEmail(
  kind: AppointmentMail,
  a: AppointmentJson,
  o: { from: string; manage: string; minutesBefore?: number },
): EmailMessage | null {
  if (!a.contact.email) return null;
  const when = localWhen(a.startsAt, a.timezone, true);
  const where = whereText(a);
  const links = appointmentLinks(a, o.from, o.manage);
  const hello = a.contact.firstName ? `Hi ${a.contact.firstName},` : "Hi,";
  const details = `${a.service.name} · ${when} · ${where}`;
  const change = { label: "Change or cancel", href: o.manage };
  const add = [
    { label: "Add to Google Calendar", href: links.google },
    { label: "Add to Outlook", href: links.outlook },
  ];
  const ics = { filename: "appointment.ics", content: links.ics };
  switch (kind) {
    case "booked":
      return render({
        to: a.contact.email,
        subject: `You're booked: ${a.service.name} on ${localWhen(a.startsAt, a.timezone)}`,
        hello,
        paragraphs: [
          `You're booked with ${a.org.name}.`,
          details,
          "We'll send a reminder before your appointment.",
        ],
        links: [...add, change],
        signoff: a.org.name,
        kind: "appointment_booked",
        ics,
      });
    case "moved":
      return render({
        to: a.contact.email,
        subject: `New time: ${a.service.name} on ${localWhen(a.startsAt, a.timezone)}`,
        hello,
        paragraphs: [
          `Your appointment with ${a.org.name} has moved${a.previousStartsAt ? ` from ${localWhen(a.previousStartsAt, a.timezone)}` : ""}.`,
          details,
        ],
        links: [...add, change],
        signoff: a.org.name,
        kind: "appointment_moved",
        ics,
      });
    case "cancelled":
      return render({
        to: a.contact.email,
        subject: `Cancelled: ${a.service.name} on ${localWhen(a.startsAt, a.timezone)}`,
        hello,
        paragraphs: [
          `Your ${a.service.name} with ${a.org.name} on ${when} is cancelled.`,
          "Want another time? You can book again any time.",
        ],
        links: [],
        signoff: a.org.name,
        kind: "appointment_cancelled",
        ics: { filename: "appointment.ics", content: links.ics },
      });
    case "reminder": {
      const soon = (o.minutesBefore ?? 0) <= 180 ? "soon" : "coming up";
      return render({
        to: a.contact.email,
        subject: `Reminder: ${a.service.name} ${localWhen(a.startsAt, a.timezone)}`,
        hello,
        paragraphs: [`Your appointment with ${a.org.name} is ${soon}.`, details],
        links: [change],
        signoff: a.org.name,
        kind: "appointment_reminder",
      });
    }
  }
}

export type RegistrationMail = "registered" | "promoted" | "cancelled";

export function registrationEmail(
  kind: RegistrationMail,
  r: RegistrationJson,
  o: { from: string; manage: string; note?: string | null },
): EmailMessage | null {
  if (!r.registrant.email) return null;
  const when = localWhen(r.event.startsAt, r.event.timezone, true);
  const hello = r.registrant.firstName ? `Hi ${r.registrant.firstName},` : "Hi,";
  const who = r.participants.filter((p) => p.status !== "cancelled").map((p) => p.firstName);
  const people = who.length ? ` for ${who.join(" and ")}` : "";
  const links = registrationLinks(r, o.from, o.manage);
  const manage = { label: "See or cancel your registration", href: o.manage };
  const add = [
    { label: "Add to Google Calendar", href: links.google },
    { label: "Add to Outlook", href: links.outlook },
  ];
  const fee =
    r.paymentStatus === "due" && r.event.priceCents
      ? [
          `The fee is $${(r.event.priceCents / 100).toFixed(2)}. ${r.org.name} will tell you how to pay.`,
        ]
      : [];
  const ics = { filename: "event.ics", content: links.ics };
  if (kind === "cancelled")
    return render({
      to: r.registrant.email,
      subject: `Cancelled: ${r.event.title}`,
      hello,
      paragraphs: [`Your registration${people} for ${r.event.title} on ${when} is cancelled.`],
      links: [],
      signoff: r.org.name,
      kind: "registration_cancelled",
    });
  if (kind === "promoted")
    return render({
      to: r.registrant.email,
      subject: `A spot opened up: ${r.event.title}`,
      hello,
      paragraphs: [
        `Good news: a spot opened up and you're now confirmed${people}.`,
        `${r.event.title} · ${when} · ${r.event.location}`,
        ...fee,
      ],
      links: [...add, manage],
      signoff: r.org.name,
      kind: "registration_promoted",
      ics,
    });
  if (r.status === "waitlisted")
    return render({
      to: r.registrant.email,
      subject: `You're on the waitlist: ${r.event.title}`,
      hello,
      paragraphs: [
        `${r.event.title} is full right now, so you're on the waitlist${people}.`,
        "If a spot opens up we'll confirm you automatically and email you.",
      ],
      links: [manage],
      signoff: r.org.name,
      kind: "registration_waitlisted",
    });
  return render({
    to: r.registrant.email,
    subject: `You're registered: ${r.event.title}`,
    hello,
    paragraphs: [
      `You're registered${people}.`,
      `${r.event.title} · ${when} · ${r.event.location}`,
      ...fee,
      // The organization's own note, set in the registration confirmation recipe.
      ...(o.note ? [o.note] : []),
    ],
    links: [...add, manage],
    signoff: r.org.name,
    kind: "registration_confirmed",
    ics,
  });
}
