/** What the calendar shows, and its day arithmetic. Days are the organization's own, as YYYY-MM-DD. */

export interface CalendarItem {
  id: string;
  kind: "appointment" | "event" | "due" | "bill" | "other";
  title: string;
  date: string;
  start: string | null;
  end: string | null;
  detail: string;
  href: string | null;
  canEdit: boolean;
}
export interface CalendarFeed {
  timezone: string;
  canAdd: boolean;
  items: CalendarItem[];
}

const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number) {
  const d = utc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}
/** The first day of the month `n` months from this one. */
export function monthStart(day: string, n = 0) {
  const d = utc(day);
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)));
}
/** Whole weeks, Monday first, that cover the month. */
export function monthGrid(first: string) {
  const start = addDays(first, -((utc(first).getUTCDay() + 6) % 7));
  const end = addDays(monthStart(first, 1), -1);
  const days: string[] = [];
  for (let d = start; d <= end || days.length % 7; d = addDays(d, 1)) days.push(d);
  return days;
}
export const sayDay = (day: string, o: Intl.DateTimeFormatOptions) =>
  utc(day).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });

/** "2:30 PM" from "14:30". */
export function sayTime(t: string) {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
export const sayTimes = (i: Pick<CalendarItem, "start" | "end">) =>
  i.start ? (i.end ? `${sayTime(i.start)} to ${sayTime(i.end)}` : sayTime(i.start)) : "";
