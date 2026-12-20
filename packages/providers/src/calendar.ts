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
}

export interface CalendarTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

export type CalendarProviderName = "google" | "microsoft" | "memory";

/** A calendar API refused or failed. `status` is the HTTP status (0 for network errors). */
export class CalendarError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
  /** The tokens no longer work: the person must reconnect. */
  get needsReconnect() {
    return this.status === 400 || this.status === 401 || this.status === 403;
  }
}

/**
 * Google Calendar, Microsoft Graph and the test calendar implement this. The
 * API keeps tokens encrypted; adapters never store anything.
 */
export interface CalendarProvider {
  readonly name: CalendarProviderName;
  /** What people see on the connect button. */
  readonly label: string;
  getAuthUrl(opts: { state: string; redirectUri: string }): string;
  exchangeCode(opts: {
    code: string;
    redirectUri: string;
  }): Promise<CalendarTokens & { accountEmail: string | null }>;
  refreshTokens(tokens: CalendarTokens): Promise<CalendarTokens>;
  listBusy(tokens: CalendarTokens, range: { from: Date; to: Date }): Promise<BusyInterval[]>;
  createEvent(tokens: CalendarTokens, event: CalendarEventInput): Promise<{ id: string }>;
  updateEvent(tokens: CalendarTokens, id: string, event: CalendarEventInput): Promise<void>;
  /** Deleting an event that is already gone succeeds. */
  deleteEvent(tokens: CalendarTokens, id: string): Promise<void>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

async function call<T>(
  fetcher: FetchLike,
  url: string,
  init: RequestInit,
  what: string,
): Promise<T | null> {
  let res: Response;
  try {
    res = await fetcher(url, init);
  } catch (e) {
    throw new CalendarError(0, `${what}: ${(e as Error).message}`);
  }
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    let detail: string;
    try {
      const body = JSON.parse(text) as {
        error?: string | { message?: string };
        error_description?: string;
      };
      detail =
        typeof body.error === "string"
          ? `${body.error}${body.error_description ? `: ${body.error_description}` : ""}`
          : (body.error?.message ?? "");
    } catch {
      detail = text.slice(0, 200);
    }
    throw new CalendarError(res.status, `${what} failed (${res.status}) ${detail}`.trim());
  }
  return text ? (JSON.parse(text) as T) : null;
}

const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  id_token?: string;
}

function tokensFrom(r: TokenResponse, previousRefresh?: string): CalendarTokens {
  const refreshToken = r.refresh_token ?? previousRefresh;
  if (!r.access_token || !refreshToken)
    throw new CalendarError(400, "The calendar did not grant offline access.");
  return {
    accessToken: r.access_token,
    refreshToken,
    expiresAt: new Date(Date.now() + Math.max(60, r.expires_in) * 1000),
  };
}

/** The email claim of an ID token received directly from the token endpoint over TLS. */
function emailFromIdToken(idToken?: string): string | null {
  const part = idToken?.split(".")[1];
  if (!part) return null;
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as {
      email?: string;
    };
    return claims.email ?? null;
  } catch {
    return null;
  }
}

const bearer = (t: CalendarTokens, extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${t.accessToken}`,
  ...extra,
});

/** Google Calendar: free/busy for busy times, events for bookings. */
export class GoogleCalendarProvider implements CalendarProvider {
  readonly name = "google" as const;
  readonly label = "Google Calendar";
  static readonly SCOPES = [
    "openid",
    "email",
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/calendar.freebusy",
  ];
  constructor(
    private readonly client: OAuthClient,
    private readonly fetcher: FetchLike = fetch,
    private readonly calendarId = "primary",
  ) {}

  getAuthUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    const q = new URLSearchParams({
      client_id: this.client.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GoogleCalendarProvider.SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }

  async exchangeCode({ code, redirectUri }: { code: string; redirectUri: string }) {
    const r = await call<TokenResponse>(
      this.fetcher,
      "https://oauth2.googleapis.com/token",
      form({
        code,
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
      "Google sign-in",
    );
    return { ...tokensFrom(r!), accountEmail: emailFromIdToken(r!.id_token) };
  }

  async refreshTokens(t: CalendarTokens) {
    const r = await call<TokenResponse>(
      this.fetcher,
      "https://oauth2.googleapis.com/token",
      form({
        refresh_token: t.refreshToken,
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
        grant_type: "refresh_token",
      }),
      "Google token refresh",
    );
    return tokensFrom(r!, t.refreshToken);
  }

  async listBusy(t: CalendarTokens, range: { from: Date; to: Date }) {
    const r = await call<{
      calendars: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }>;
    }>(
      this.fetcher,
      "https://www.googleapis.com/calendar/v3/freeBusy",
      {
        method: "POST",
        headers: bearer(t, { "content-type": "application/json" }),
        body: JSON.stringify({
          timeMin: range.from.toISOString(),
          timeMax: range.to.toISOString(),
          items: [{ id: this.calendarId }],
        }),
      },
      "Google free/busy",
    );
    const cal = r!.calendars[this.calendarId];
    if (!cal || cal.errors?.length) throw new CalendarError(404, "Google calendar not found.");
    return (cal.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
  }

  private body(e: CalendarEventInput) {
    return JSON.stringify({
      summary: e.title,
      description: e.description ?? "",
      location: e.location ?? "",
      start: { dateTime: e.start.toISOString(), timeZone: e.timezone },
      end: { dateTime: e.end.toISOString(), timeZone: e.timezone },
      reminders: { useDefault: true },
    });
  }

  private eventsUrl(id?: string) {
    const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.calendarId)}/events`;
    return id ? `${base}/${encodeURIComponent(id)}` : base;
  }

  async createEvent(t: CalendarTokens, e: CalendarEventInput) {
    if (e.end <= e.start) throw new CalendarError(400, "An event must end after it starts.");
    const r = await call<{ id: string }>(
      this.fetcher,
      `${this.eventsUrl()}?sendUpdates=none`,
      {
        method: "POST",
        headers: bearer(t, { "content-type": "application/json" }),
        body: this.body(e),
      },
      "Google event create",
    );
    return { id: r!.id };
  }

  async updateEvent(t: CalendarTokens, id: string, e: CalendarEventInput) {
    await call(
      this.fetcher,
      `${this.eventsUrl(id)}?sendUpdates=none`,
      {
        method: "PATCH",
        headers: bearer(t, { "content-type": "application/json" }),
        body: this.body(e),
      },
      "Google event update",
    );
  }

  async deleteEvent(t: CalendarTokens, id: string) {
    try {
      await call(
        this.fetcher,
        `${this.eventsUrl(id)}?sendUpdates=none`,
        { method: "DELETE", headers: bearer(t) },
        "Google event delete",
      );
    } catch (e) {
      if (e instanceof CalendarError && (e.status === 404 || e.status === 410)) return;
      throw e;
    }
  }
}

/** Microsoft 365 / Outlook through Microsoft Graph. Times go and come back in UTC. */
export class MicrosoftCalendarProvider implements CalendarProvider {
  readonly name = "microsoft" as const;
  readonly label = "Outlook / Microsoft 365";
  static readonly SCOPES = [
    "offline_access",
    "openid",
    "email",
    "User.Read",
    "Calendars.ReadWrite",
  ];
  private static readonly LOGIN = "https://login.microsoftonline.com/common/oauth2/v2.0";
  private static readonly GRAPH = "https://graph.microsoft.com/v1.0";
  constructor(
    private readonly client: OAuthClient,
    private readonly fetcher: FetchLike = fetch,
  ) {}

  getAuthUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    const q = new URLSearchParams({
      client_id: this.client.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      response_mode: "query",
      scope: MicrosoftCalendarProvider.SCOPES.join(" "),
      prompt: "select_account",
      state,
    });
    return `${MicrosoftCalendarProvider.LOGIN}/authorize?${q}`;
  }

  async exchangeCode({ code, redirectUri }: { code: string; redirectUri: string }) {
    const r = await call<TokenResponse>(
      this.fetcher,
      `${MicrosoftCalendarProvider.LOGIN}/token`,
      form({
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        scope: MicrosoftCalendarProvider.SCOPES.join(" "),
      }),
      "Microsoft sign-in",
    );
    const tokens = tokensFrom(r!);
    const me = await call<{ mail?: string | null; userPrincipalName?: string }>(
      this.fetcher,
      `${MicrosoftCalendarProvider.GRAPH}/me?$select=mail,userPrincipalName`,
      { headers: bearer(tokens) },
      "Microsoft profile",
    );
    return { ...tokens, accountEmail: me?.mail ?? me?.userPrincipalName ?? null };
  }

  async refreshTokens(t: CalendarTokens) {
    const r = await call<TokenResponse>(
      this.fetcher,
      `${MicrosoftCalendarProvider.LOGIN}/token`,
      form({
        client_id: this.client.clientId,
        client_secret: this.client.clientSecret,
        refresh_token: t.refreshToken,
        grant_type: "refresh_token",
        scope: MicrosoftCalendarProvider.SCOPES.join(" "),
      }),
      "Microsoft token refresh",
    );
    return tokensFrom(r!, t.refreshToken);
  }

  async listBusy(t: CalendarTokens, range: { from: Date; to: Date }) {
    type View = {
      value: {
        start: { dateTime: string };
        end: { dateTime: string };
        showAs?: string;
        isCancelled?: boolean;
      }[];
      "@odata.nextLink"?: string;
    };
    const q = new URLSearchParams({
      startDateTime: range.from.toISOString(),
      endDateTime: range.to.toISOString(),
      $select: "start,end,showAs,isCancelled",
      $top: "250",
    });
    let url: string | undefined = `${MicrosoftCalendarProvider.GRAPH}/me/calendarView?${q}`;
    const out: BusyInterval[] = [];
    for (let page = 0; url && page < 20; page++) {
      const r: View | null = await call<View>(
        this.fetcher,
        url,
        { headers: bearer(t, { prefer: 'outlook.timezone="UTC"' }) },
        "Microsoft calendar view",
      );
      for (const e of r?.value ?? []) {
        if (e.isCancelled || e.showAs === "free" || e.showAs === "workingElsewhere") continue;
        out.push({ start: utc(e.start.dateTime), end: utc(e.end.dateTime) });
      }
      url = r?.["@odata.nextLink"];
    }
    return out;
  }

  private body(e: CalendarEventInput) {
    const at = (d: Date) => ({ dateTime: d.toISOString().replace("Z", ""), timeZone: "UTC" });
    return JSON.stringify({
      subject: e.title,
      body: { contentType: "text", content: e.description ?? "" },
      start: at(e.start),
      end: at(e.end),
      location: { displayName: e.location ?? "" },
      showAs: "busy",
    });
  }

  async createEvent(t: CalendarTokens, e: CalendarEventInput) {
    if (e.end <= e.start) throw new CalendarError(400, "An event must end after it starts.");
    const r = await call<{ id: string }>(
      this.fetcher,
      `${MicrosoftCalendarProvider.GRAPH}/me/events`,
      {
        method: "POST",
        headers: bearer(t, { "content-type": "application/json" }),
        body: this.body(e),
      },
      "Microsoft event create",
    );
    return { id: r!.id };
  }

  async updateEvent(t: CalendarTokens, id: string, e: CalendarEventInput) {
    await call(
      this.fetcher,
      `${MicrosoftCalendarProvider.GRAPH}/me/events/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: bearer(t, { "content-type": "application/json" }),
        body: this.body(e),
      },
      "Microsoft event update",
    );
  }

  async deleteEvent(t: CalendarTokens, id: string) {
    try {
      await call(
        this.fetcher,
        `${MicrosoftCalendarProvider.GRAPH}/me/events/${encodeURIComponent(id)}`,
        { method: "DELETE", headers: bearer(t) },
        "Microsoft event delete",
      );
    } catch (e) {
      if (e instanceof CalendarError && (e.status === 404 || e.status === 410)) return;
      throw e;
    }
  }
}

/** Graph returns UTC wall times without a zone when asked for UTC. */
function utc(s: string): Date {
  return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}Z`);
}

/**
 * The test calendar: keeps events in memory. Used by tests and in development
 * until real app registrations exist. Its "sign-in" goes straight back to the
 * callback. Refused in production.
 */
export class MemoryCalendarProvider implements CalendarProvider {
  readonly name = "memory" as const;
  readonly label = "Test calendar";
  readonly events = new Map<string, CalendarEventInput>();
  busy: BusyInterval[] = [];
  /** Set to make the next call fail, to test retries. */
  failNext: CalendarError | null = null;
  private n = 0;
  private check() {
    const f = this.failNext;
    this.failNext = null;
    if (f) throw f;
  }
  getAuthUrl({ state, redirectUri }: { state: string; redirectUri: string }) {
    const u = new URL(redirectUri);
    u.searchParams.set("code", "test-calendar-code");
    u.searchParams.set("state", state);
    return u.toString();
  }
  async exchangeCode() {
    this.check();
    return {
      accessToken: `mem-access-${randomish()}`,
      refreshToken: `mem-refresh-${randomish()}`,
      expiresAt: new Date(Date.now() + 3600_000),
      accountEmail: "test-calendar@example.invalid",
    };
  }
  async refreshTokens(t: CalendarTokens) {
    this.check();
    return {
      ...t,
      accessToken: `mem-access-${randomish()}`,
      expiresAt: new Date(Date.now() + 3600_000),
    };
  }
  async listBusy(_t: CalendarTokens, range: { from: Date; to: Date }) {
    this.check();
    const own = [...this.events.values()].map((e) => ({ start: e.start, end: e.end }));
    return [...this.busy, ...own].filter((b) => b.end > range.from && b.start < range.to);
  }
  async createEvent(_t: CalendarTokens, event: CalendarEventInput) {
    this.check();
    if (event.end <= event.start)
      throw new CalendarError(400, "An event must end after it starts.");
    const id = `mem_cal_${++this.n}`;
    this.events.set(id, event);
    return { id };
  }
  async updateEvent(_t: CalendarTokens, id: string, event: CalendarEventInput) {
    this.check();
    if (!this.events.has(id)) throw new CalendarError(404, "Unknown event.");
    this.events.set(id, event);
  }
  async deleteEvent(_t: CalendarTokens, id: string) {
    this.check();
    this.events.delete(id);
  }
}

function randomish() {
  return Math.random().toString(36).slice(2, 10);
}
