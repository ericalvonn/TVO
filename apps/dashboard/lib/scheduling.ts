/** Shapes and helpers for booking and events screens. Times are shown in the org's timezone. */

export interface Appointment {
  id: string;
  startsAt: string;
  endsAt: string;
  when: string;
  status: "booked" | "cancelled" | "completed" | "no_show";
  where: string;
  notes: string;
  source: string;
  onCalendar: boolean;
  cancelReason: string | null;
  service: { name: string; slug: string };
  staff: { id: string; name: string; isMe: boolean };
  contact: { id: string; name: string; email: string | null; phone: string | null } | null;
  past: boolean;
}

export interface Service {
  id: string;
  slug: string;
  name: string;
  description: string;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  travelMinutes: number;
  priceCents: number | null;
  locationType: "in_person" | "video" | "phone" | "travel";
  locationDetails: string;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  slotStepMinutes: number;
  isPublic: boolean;
  status: "active" | "archived";
  staff: string[];
}

export interface BookingPerson {
  id: string;
  name: string;
  role: string;
  hours: { weekday: number; start: string; end: string }[];
  calendar: {
    provider: string;
    accountEmail: string;
    status: "connected" | "error";
    lastSyncedAt: string | null;
    lastError: string | null;
  } | null;
}

export interface BookingSetup {
  me: string;
  manage: boolean;
  timezone: string;
  reminderMinutes: number[];
  calendarSync: boolean;
  calendars: { name: string; label: string }[];
  services: Service[];
  people: BookingPerson[];
  blackouts: {
    id: string;
    userId: string | null;
    startsOn: string;
    endsOn: string;
    reason: string;
  }[];
}

export interface EventRow {
  id: string;
  slug: string;
  title: string;
  startsAt: string;
  endsAt: string;
  when: string;
  status: "draft" | "published" | "cancelled";
  audience: "youth" | "adults" | "all";
  capacity: number | null;
  spotsLeft: number | null;
  location: string;
  past: boolean;
}

export interface EventDef {
  id?: string;
  slug?: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  location: string;
  capacity: number | null;
  waitlistEnabled: boolean;
  audience: "youth" | "adults" | "all";
  minAge: number | null;
  maxAge: number | null;
  priceCents: number | null;
  collectMedicalNotes: boolean;
  collectPickup: boolean;
  status: "draft" | "published" | "cancelled";
  registrationClosesAt: string | null;
}

export interface RosterPerson {
  id: string;
  firstName: string;
  lastName: string;
  isMinor: boolean;
  ageOrGrade: string;
  medicalNotes: string | null;
  status: "confirmed" | "waitlisted" | "cancelled";
  checkedInAt: string | null;
  registrationId: string;
  registrant: string;
  pickupName: string;
  pickupPhone: string;
  paymentStatus: string;
}

export interface Roster {
  event: EventDef & { id: string; slug: string; spotsLeft: number | null; timezone: string };
  participants: RosterPerson[];
  manage: boolean;
  when: string;
}

export const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

export const LOCATION_LABELS: Record<Service["locationType"], string> = {
  in_person: "In person, at your place",
  video: "Video call",
  phone: "Phone call",
  travel: "We travel to them",
};

export const STATUS_LABELS: Record<Appointment["status"], string> = {
  booked: "Booked",
  cancelled: "Cancelled",
  completed: "Completed",
  no_show: "No-show",
};

/** YYYY-MM-DD for today plus `days`, in a timezone. */
export function isoDay(tz: string, days = 0) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(Date.now() + days * 86_400_000));
}

export function dayHeading(iso: string, tz: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(iso));
}

export function timeOf(iso: string, tz: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

/** "2027-01-05T09:00" in the org's timezone, for a datetime-local input. */
export function toLocalInput(iso: string, tz: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The instant a datetime-local value names in the org's timezone (handles DST). */
export function fromLocalInput(local: string, tz: string) {
  const guess = new Date(`${local}:00Z`);
  for (let i = 0; i < 2; i++) {
    const shown = new Date(`${toLocalInput(guess.toISOString(), tz)}:00Z`);
    guess.setTime(guess.getTime() + (new Date(`${local}:00Z`).getTime() - shown.getTime()));
  }
  return guess.toISOString();
}

export function groupByDay<T extends { startsAt: string }>(rows: T[], tz: string) {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = toLocalInput(r.startsAt, tz).slice(0, 10);
    if (!out.has(k)) out.set(k, []);
    out.get(k)!.push(r);
  }
  return out;
}

/** "Central Time" rather than "America/Chicago". */
export function zoneName(tz: string) {
  return (
    new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longGeneric" })
      .formatToParts(new Date())
      .find((x) => x.type === "timeZoneName")?.value ?? tz.replace(/_/g, " ")
  );
}
