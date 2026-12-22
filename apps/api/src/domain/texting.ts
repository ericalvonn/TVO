import type { EmailMessage } from "@pb/providers";
import { money } from "./money.js";
import { localWhen, render } from "./scheduling.js";

/**
 * Text wording, and the owner's monthly report in plain language. Texts name
 * the organization first (carriers expect it) and stay short: one or two parts.
 */

const beforeText = (minutes: number) =>
  minutes >= 1440 && minutes % 1440 === 0
    ? minutes === 1440
      ? "tomorrow"
      : `in ${minutes / 1440} days`
    : minutes >= 60 && minutes % 60 === 0
      ? `in ${minutes / 60} hour${minutes === 60 ? "" : "s"}`
      : `in ${minutes} minutes`;

export function reminderText(
  a: { startsAt: string; timezone: string; org: { name: string }; service: { name: string } },
  minutesBefore: number,
  manage: string,
): string {
  const when = localWhen(a.startsAt, a.timezone);
  return `${a.org.name}: Reminder, your ${a.service.name} is ${beforeText(minutesBefore)}, ${when}. Change or cancel: ${manage} Reply STOP to stop texts.`;
}

export function registrationText(e: {
  title: string;
  startsAt: string;
  timezone: string;
  orgName: string;
}): string {
  return `${e.orgName}: You're registered for ${e.title}, ${localWhen(e.startsAt, e.timezone)}. Your confirmation email has the details. Reply STOP to stop texts.`;
}

// --- The monthly report ------------------------------------------------------

type Counts = Record<string, number>;
export interface ReportData {
  month: string;
  orgName: string;
  orgType: string;
  complete: boolean;
  modules: string[];
  contacts?: Counts;
  requests?: Counts;
  appointments?: Counts;
  events?: Counts;
  messages?: Counts;
  campaigns?: Counts;
  texts?: Counts;
  invoices?: Counts;
  donations?: Counts;
  proof?: Counts;
  studioTime?: Counts;
}

export interface ReportSection {
  key: string;
  heading: string;
  lines: string[];
}

const n = (x: number | undefined, one: string, many = `${one}s`) =>
  `${(x ?? 0).toLocaleString("en-US")} ${(x ?? 0) === 1 ? one : many}`;
const hours = (minutes: number) => {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} hour${h === 1 ? "" : "s"}`;
};

export function monthName(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  });
}

/** Each part of the report as short sentences. A quiet month says so. */
export function reportSections(d: ReportData): ReportSection[] {
  const out: ReportSection[] = [];
  const add = (key: string, heading: string, lines: (string | false | undefined)[]) => {
    const kept = lines.filter((l): l is string => Boolean(l));
    if (kept.length) out.push({ key, heading, lines: kept });
  };
  const people = d.orgType === "nonprofit" ? "people" : "customers";
  if (d.contacts)
    add("contacts", d.orgType === "nonprofit" ? "People" : "Customers", [
      d.contacts.new
        ? `${n(d.contacts.new, "new contact")} joined your records, for ${n(d.contacts.total, "contact")} in all.`
        : `No new contacts this month. You have ${n(d.contacts.total, "contact")} in all.`,
    ]);
  if (d.requests)
    add("requests", "Requests", [
      `${n(d.requests.submitted, "form")} came in and ${n(d.requests.opened, "new request")} opened.`,
      `${n(d.requests.resolved, "request")} resolved.`,
      d.requests.open
        ? `${n(d.requests.open, "request is", "requests are")} still open.`
        : "Nothing is left open.",
    ]);
  if (d.appointments)
    add("appointments", "Appointments", [
      `${n(d.appointments.booked, "appointment")} booked and ${n(d.appointments.held, "appointment")} held.`,
      d.appointments.noShows
        ? `${n(d.appointments.noShows, "person", "people")} didn't come.`
        : undefined,
      d.appointments.cancelled ? `${n(d.appointments.cancelled, "cancellation")}.` : undefined,
    ]);
  if (d.events && (d.events.held || d.events.registrations || d.events.checkedIn))
    add("events", "Events", [
      `${n(d.events.held, "event")} held, with ${n(d.events.registrations, "new registration")} and ${n(d.events.checkedIn, "check-in")}.`,
    ]);
  if (d.messages)
    add("messages", "Messages", [
      `${n(d.messages.received, "message")} from ${people}, and ${n(d.messages.sent, "reply", "replies")} from your team.`,
      d.messages.automatic
        ? `${n(d.messages.automatic, "automatic follow-up")} went out for you.`
        : undefined,
    ]);
  if (d.campaigns && d.campaigns.sent)
    add("campaigns", "Email campaigns", [
      `${n(d.campaigns.sent, "campaign")} sent, ${n(d.campaigns.emails, "email")} delivered.`,
      d.campaigns.unsubscribes
        ? `${n(d.campaigns.unsubscribes, "person", "people")} unsubscribed.`
        : undefined,
    ]);
  if (d.texts && (d.texts.sent || d.texts.received))
    add("texts", "Texts", [
      `${n(d.texts.sent, "text")} sent${d.texts.reminders ? `, including ${n(d.texts.reminders, "reminder")}` : ""}.`,
      d.texts.received ? `${n(d.texts.received, "text")} came back.` : undefined,
      d.texts.optOuts
        ? `${n(d.texts.optOuts, "person", "people")} asked to stop getting texts.`
        : undefined,
    ]);
  if (d.invoices && (d.invoices.sent || d.invoices.paidCents || d.invoices.overdue))
    add("invoices", "Invoices", [
      `${n(d.invoices.sent, "invoice")} sent and ${money(d.invoices.paidCents ?? 0)} paid online.`,
      d.invoices.overdue
        ? `${n(d.invoices.overdue, "invoice is", "invoices are")} past due.`
        : undefined,
    ]);
  if (d.donations)
    add("donations", "Gifts", [
      d.donations.count
        ? `${n(d.donations.count, "gift")} from ${n(d.donations.donors, "donor")}, ${money(d.donations.cents ?? 0)} in all.`
        : "No gifts this month.",
      d.donations.monthly
        ? `${n(d.donations.monthly, "was a monthly gift", "were monthly gifts")}.`
        : undefined,
    ]);
  if (d.proof && d.proof.added)
    add("proof", "The Proof Room", [`${n(d.proof.added, "item")} added to your evidence vault.`]);
  if (d.studioTime)
    add("studioTime", "Studio time", [
      `The studio spent ${hours(d.studioTime.usedMinutes ?? 0)} of your ${hours(d.studioTime.allowanceMinutes ?? 0)} this month.`,
    ]);
  return out;
}

/** One sentence for the top of the report. */
export function reportHeadline(d: ReportData): string {
  const bits: string[] = [];
  if (d.contacts?.new) bits.push(n(d.contacts.new, "new contact"));
  if (d.requests?.resolved) bits.push(`${n(d.requests.resolved, "request")} resolved`);
  if (d.appointments?.held) bits.push(`${n(d.appointments.held, "appointment")} held`);
  if (d.donations?.cents) bits.push(`${money(d.donations.cents)} in gifts`);
  if (d.invoices?.paidCents) bits.push(`${money(d.invoices.paidCents)} paid`);
  const when = monthName(d.month);
  if (!bits.length) return `${when} was quiet for ${d.orgName}.`;
  const list = bits.length === 1 ? bits[0] : `${bits.slice(0, -1).join(", ")} and ${bits.at(-1)}`;
  return `In ${when}, ${d.orgName} had ${list}.`;
}

export function reportEmail(d: ReportData, to: string, link: string, from: string): EmailMessage {
  const sections = reportSections(d);
  return {
    ...render({
      to,
      subject: `Your ${monthName(d.month)} report for ${d.orgName}`,
      hello: "Hi,",
      paragraphs: [reportHeadline(d), ...sections.map((s) => `${s.heading}: ${s.lines.join(" ")}`)],
      links: [{ label: "See the full report", href: link }],
      signoff: "Proof & Batter",
      kind: "monthly_report",
    }),
    from,
  };
}
