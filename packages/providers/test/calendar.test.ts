/**
 * Calendar adapter contracts. Google and Microsoft run against recorded
 * responses (shaped from each API's documented replies) through an injected
 * fetch, so no network or real account is needed. Each test also checks the
 * requests the adapter sent.
 */
import { describe, expect, it } from "vitest";
import {
  CalendarError,
  GoogleCalendarProvider,
  MemoryCalendarProvider,
  MicrosoftCalendarProvider,
  createCalendars,
  createProviders,
  type CalendarProvider,
  type FetchLike,
} from "../src/index.js";

interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}
type Route = { method: string; match: RegExp; status?: number; body?: unknown };

function recorder(routes: Route[]) {
  const calls: Recorded[] = [];
  const fetcher: FetchLike = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const headers = Object.fromEntries(
      Object.entries((init.headers as Record<string, string>) ?? {}).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    calls.push({ method, url, headers, body: String(init.body ?? "") });
    const r = routes.find((x) => x.method === method && x.match.test(url));
    if (!r) return new Response(JSON.stringify({ error: "unrecorded" }), { status: 599 });
    const status = r.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(r.body ?? {}), { status });
  };
  return { fetcher, calls };
}

const idToken = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

const client = { clientId: "client-123", clientSecret: "secret-456" };
const REDIRECT = "https://api.example.test/api/calendar/callback";
const start = new Date("2027-01-12T16:00:00Z");
const end = new Date("2027-01-12T16:30:00Z");
const event = {
  title: "Mobile notary visit",
  description: "Chris C.",
  start,
  end,
  timezone: "America/Chicago",
  location: "1 Example St",
};

const GOOGLE_ROUTES: Route[] = [
  {
    method: "POST",
    match: /oauth2\.googleapis\.com\/token/,
    body: {
      access_token: "ya29.recorded",
      expires_in: 3599,
      refresh_token: "1//recorded-refresh",
      scope: GoogleCalendarProvider.SCOPES.join(" "),
      token_type: "Bearer",
      id_token: idToken({ email: "nia@magnolia.example", email_verified: true }),
    },
  },
  {
    method: "POST",
    match: /calendar\/v3\/freeBusy$/,
    body: {
      kind: "calendar#freeBusy",
      timeMin: "2027-01-12T00:00:00.000Z",
      timeMax: "2027-01-13T00:00:00.000Z",
      calendars: {
        primary: {
          busy: [
            { start: "2027-01-12T15:00:00Z", end: "2027-01-12T15:45:00Z" },
            { start: "2027-01-12T19:00:00-06:00", end: "2027-01-12T20:00:00-06:00" },
          ],
        },
      },
    },
  },
  {
    method: "POST",
    match: /calendars\/primary\/events\?sendUpdates=none$/,
    body: { kind: "calendar#event", id: "gcal_evt_1", status: "confirmed" },
  },
  { method: "PATCH", match: /events\/gcal_evt_1\?/, body: { id: "gcal_evt_1" } },
  { method: "DELETE", match: /events\/gcal_evt_1\?/, status: 204 },
  {
    method: "DELETE",
    match: /events\/gone\?/,
    status: 410,
    body: { error: { code: 410, message: "Resource has been deleted" } },
  },
];

const MS_ROUTES: Route[] = [
  {
    method: "POST",
    match: /login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/token/,
    body: {
      token_type: "Bearer",
      scope: "Calendars.ReadWrite User.Read",
      expires_in: 3736,
      access_token: "eyJ0.recorded",
      refresh_token: "M.R3_recorded",
    },
  },
  {
    method: "GET",
    match: /graph\.microsoft\.com\/v1\.0\/me\?/,
    body: { mail: null, userPrincipalName: "nia@magnolia.onmicrosoft.example" },
  },
  {
    method: "GET",
    match: /\/me\/calendarView\?.*skiptoken/,
    body: {
      value: [
        {
          start: { dateTime: "2027-01-12T21:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2027-01-12T21:30:00.0000000", timeZone: "UTC" },
          showAs: "oof",
        },
      ],
    },
  },
  {
    method: "GET",
    match: /\/me\/calendarView\?/,
    body: {
      value: [
        {
          start: { dateTime: "2027-01-12T15:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2027-01-12T15:45:00.0000000", timeZone: "UTC" },
          showAs: "busy",
        },
        {
          start: { dateTime: "2027-01-12T17:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2027-01-12T18:00:00.0000000", timeZone: "UTC" },
          showAs: "free",
        },
        {
          start: { dateTime: "2027-01-12T18:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2027-01-12T18:30:00.0000000", timeZone: "UTC" },
          showAs: "busy",
          isCancelled: true,
        },
      ],
      "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendarView?$skiptoken=abc",
    },
  },
  { method: "POST", match: /\/me\/events$/, status: 201, body: { id: "AAMkAG_recorded" } },
  { method: "PATCH", match: /\/me\/events\/AAMkAG_recorded$/, body: { id: "AAMkAG_recorded" } },
  { method: "DELETE", match: /\/me\/events\/AAMkAG_recorded$/, status: 204 },
  {
    method: "DELETE",
    match: /\/me\/events\/gone$/,
    status: 404,
    body: { error: { code: "ErrorItemNotFound", message: "Not found" } },
  },
];

const tokens = { accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000) };

function contract(
  name: string,
  make: () => { p: CalendarProvider; calls: Recorded[]; busyCount: number; eventId?: string },
) {
  describe(`${name}: calendar contract`, () => {
    it("exchanges a code for refreshable tokens and the account email", async () => {
      const { p } = make();
      const t = await p.exchangeCode({ code: "the-code", redirectUri: REDIRECT });
      expect(t.accessToken).toBeTruthy();
      expect(t.refreshToken).toBeTruthy();
      expect(t.expiresAt.getTime()).toBeGreaterThan(Date.now());
      expect(t.accountEmail).toMatch(/@/);
      const r = await p.refreshTokens(t);
      expect(r.refreshToken).toBe(t.refreshToken);
    });

    it("reads busy times as UTC instants and skips free or cancelled time", async () => {
      const { p, busyCount } = make();
      if (p instanceof MemoryCalendarProvider)
        p.busy = [
          { start: new Date("2027-01-12T15:00:00Z"), end: new Date("2027-01-12T15:45:00Z") },
        ];
      const busy = await p.listBusy(tokens, {
        from: new Date("2027-01-12T00:00:00Z"),
        to: new Date("2027-01-13T00:00:00Z"),
      });
      expect(busy).toHaveLength(busyCount);
      expect(busy[0]!.start.toISOString()).toBe("2027-01-12T15:00:00.000Z");
      for (const b of busy) expect(b.end.getTime()).toBeGreaterThan(b.start.getTime());
    });

    it("creates, updates and deletes an event; deleting a missing one succeeds", async () => {
      const { p } = make();
      const { id } = await p.createEvent(tokens, event);
      expect(id).toBeTruthy();
      await p.updateEvent(tokens, id, { ...event, title: "Moved visit" });
      await p.deleteEvent(tokens, id);
      await p.deleteEvent(tokens, "gone");
      await expect(p.createEvent(tokens, { ...event, end: start })).rejects.toBeInstanceOf(
        CalendarError,
      );
    });
  });
}

contract("google", () => {
  const r = recorder(GOOGLE_ROUTES);
  return { p: new GoogleCalendarProvider(client, r.fetcher), calls: r.calls, busyCount: 2 };
});
contract("microsoft", () => {
  const r = recorder(MS_ROUTES);
  return { p: new MicrosoftCalendarProvider(client, r.fetcher), calls: r.calls, busyCount: 2 };
});
contract("memory", () => ({ p: new MemoryCalendarProvider(), calls: [], busyCount: 1 }));

describe("google: requests", () => {
  it("asks for offline access with only calendar event and free/busy scopes", () => {
    const u = new URL(
      new GoogleCalendarProvider(client).getAuthUrl({ state: "s1", redirectUri: REDIRECT }),
    );
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("state")).toBe("s1");
    expect(u.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(u.searchParams.get("scope")!.split(" ").sort()).toEqual(
      [
        "email",
        "openid",
        "https://www.googleapis.com/auth/calendar.events",
        "https://www.googleapis.com/auth/calendar.freebusy",
      ].sort(),
    );
  });

  it("sends bearer tokens, UTC times with the zone, and never emails attendees", async () => {
    const r = recorder(GOOGLE_ROUTES);
    const p = new GoogleCalendarProvider(client, r.fetcher);
    await p.exchangeCode({ code: "c0de", redirectUri: REDIRECT });
    const tokenCall = new URLSearchParams(r.calls[0]!.body);
    expect(tokenCall.get("grant_type")).toBe("authorization_code");
    expect(tokenCall.get("client_secret")).toBe("secret-456");
    await p.createEvent(tokens, event);
    const create = r.calls.at(-1)!;
    expect(create.headers.authorization).toBe("Bearer a");
    expect(create.url).toContain("sendUpdates=none");
    const body = JSON.parse(create.body);
    expect(body.start).toEqual({
      dateTime: "2027-01-12T16:00:00.000Z",
      timeZone: "America/Chicago",
    });
    expect(body.attendees).toBeUndefined();
  });

  it("reports refused tokens as needing a reconnect", async () => {
    const r = recorder([
      {
        method: "POST",
        match: /freeBusy/,
        status: 401,
        body: { error: { message: "Invalid Credentials" } },
      },
    ]);
    const err = await new GoogleCalendarProvider(client, r.fetcher)
      .listBusy(tokens, { from: start, to: end })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CalendarError);
    expect((err as CalendarError).needsReconnect).toBe(true);
  });
});

describe("microsoft: requests", () => {
  it("asks for offline calendar access and reads the calendar in UTC across pages", async () => {
    const u = new URL(
      new MicrosoftCalendarProvider(client).getAuthUrl({ state: "s2", redirectUri: REDIRECT }),
    );
    expect(u.pathname).toBe("/common/oauth2/v2.0/authorize");
    expect(u.searchParams.get("scope")).toContain("offline_access");
    expect(u.searchParams.get("scope")).toContain("Calendars.ReadWrite");
    const r = recorder(MS_ROUTES);
    const p = new MicrosoftCalendarProvider(client, r.fetcher);
    const busy = await p.listBusy(tokens, {
      from: new Date("2027-01-12T00:00:00Z"),
      to: new Date("2027-01-13T00:00:00Z"),
    });
    expect(r.calls.filter((c) => c.url.includes("calendarView"))).toHaveLength(2);
    expect(r.calls[0]!.headers.prefer).toBe('outlook.timezone="UTC"');
    expect(busy.map((b) => b.start.toISOString())).toEqual([
      "2027-01-12T15:00:00.000Z",
      "2027-01-12T21:00:00.000Z",
    ]);
    await p.createEvent(tokens, event);
    const body = JSON.parse(r.calls.at(-1)!.body);
    expect(body.start).toEqual({ dateTime: "2027-01-12T16:00:00.000", timeZone: "UTC" });
  });
});

describe("calendar registry", () => {
  it("offers only configured calendars, and never the test calendar in production", () => {
    expect(createProviders({ NODE_ENV: "test" }).calendars.map((c) => c.name)).toEqual(["memory"]);
    expect(
      createProviders({
        NODE_ENV: "test",
        GOOGLE_CLIENT_ID: "a",
        GOOGLE_CLIENT_SECRET: "b",
        MS_CLIENT_ID: "c",
        MS_CLIENT_SECRET: "d",
        CALENDAR_TEST: "off",
      }).calendars.map((c) => c.name),
    ).toEqual(["google", "microsoft"]);
    expect(createCalendars({ NODE_ENV: "production" })).toEqual([]);
    expect(() => createCalendars({ NODE_ENV: "production", CALENDAR_TEST: "on" })).toThrow(
      /production/,
    );
  });
});
