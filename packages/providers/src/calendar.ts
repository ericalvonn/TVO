export interface BusyInterval {
  start: Date;
  end: Date;
}

export interface CalendarEventInput {
  title: string;
  description?: string;
  start: Date;
  end: Date;
  timezone: string;
  location?: string;
  attendees?: { email: string; name?: string }[];
}

export interface CalendarTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

/** Google Calendar and Microsoft Graph adapters implement this (Phase 2). Tokens are stored encrypted. */
export interface CalendarProvider {
  readonly name: "google" | "microsoft" | "memory";
  getAuthUrl(opts: { state: string; redirectUri: string }): string;
  exchangeCode(opts: { code: string; redirectUri: string }): Promise<CalendarTokens>;
  listBusy(tokens: CalendarTokens, range: { from: Date; to: Date }): Promise<BusyInterval[]>;
  createEvent(tokens: CalendarTokens, event: CalendarEventInput): Promise<{ id: string }>;
  updateEvent(tokens: CalendarTokens, id: string, event: CalendarEventInput): Promise<void>;
  deleteEvent(tokens: CalendarTokens, id: string): Promise<void>;
}

export class MemoryCalendarProvider implements CalendarProvider {
  readonly name = "memory" as const;
  readonly events = new Map<string, CalendarEventInput>();
  busy: BusyInterval[] = [];
  private n = 0;
  getAuthUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    return `https://calendar.invalid/auth?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}`;
  }
  async exchangeCode() {
    return {
      accessToken: "mem-access",
      refreshToken: "mem-refresh",
      expiresAt: new Date(Date.now() + 3600_000),
    };
  }
  async listBusy(_t: CalendarTokens, range: { from: Date; to: Date }) {
    const own = [...this.events.values()].map((e) => ({ start: e.start, end: e.end }));
    return [...this.busy, ...own].filter((b) => b.end > range.from && b.start < range.to);
  }
  async createEvent(_t: CalendarTokens, event: CalendarEventInput) {
    if (event.end <= event.start) throw new Error("An event must end after it starts.");
    const id = `mem_cal_${++this.n}`;
    this.events.set(id, event);
    return { id };
  }
  async updateEvent(_t: CalendarTokens, id: string, event: CalendarEventInput) {
    if (!this.events.has(id)) throw new Error("Unknown event.");
    this.events.set(id, event);
  }
  async deleteEvent(_t: CalendarTokens, id: string) {
    this.events.delete(id);
  }
}
