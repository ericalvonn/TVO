/**
 * What an error report to Sentry may hold. It lives here because all three apps
 * use it. Reports are rebuilt from a short list of allowed fields, so anything
 * a Sentry update starts collecting is left out until someone adds it here.
 * Never sent: who the person is, their IP address, requests, cookies, headers,
 * page addresses, breadcrumbs, or the values of variables.
 */

const EMAIL = /[^\s"'<>()=:,;]+@[^\s"'<>()=:,;]+\.[a-z]{2,}/gi;
const URL_LIKE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
const UUID = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;
/** Keys, signed links, session tokens: a long unbroken run with a digit or a capital in it. */
const SECRET = /\b(?=[\w.~+/=-]*[\dA-Z])[\w.~+/=-]{20,}/g;
const NUMBER = /\+?\d[\d\s().-]{6,}\d/g;
/** In quotes, only a plain identifier (a column, a file, a function) is kept. */
const QUOTED = /"([^"]*)"|'([^']*)'|`([^`]*)`|“([^”]*)”/g;
const IDENTIFIER = /^[a-z][a-z0-9]*([_.][a-zA-Z0-9]+)+$|^[a-z]+[A-Z][a-zA-Z0-9]*$/;

/** An error message with anything that could identify a person or open something taken out. */
export function scrubText(text: string): string {
  return text
    .slice(0, 2000)
    .replace(QUOTED, (whole, a, b, c, d) =>
      IDENTIFIER.test((a ?? b ?? c ?? d ?? "") as string) ? whole : "[text]",
    )
    .replace(URL_LIKE, "[address]")
    .replace(EMAIL, "[email]")
    .replace(UUID, "[id]")
    .replace(SECRET, "[hidden]")
    .replace(NUMBER, "[number]")
    .slice(0, 500);
}

/** A page path with organization names, record IDs and link tokens taken out. */
export function scrubPath(path: string): string {
  return path
    .split(/[?#]/)[0]!
    .split("/")
    .map((s) => (s === "" || PAGES.has(s) ? s : ":x"))
    .join("/");
}
/** The fixed words in the dashboard's and portal's addresses. */
const PAGES = new Set(
  `activity applications appointments audit automations billing book booking campaigns check-in
   confirm contacts credit dashboard diagnostic donations duplicates events forms give inbox invoice
   invoices items leads manage messages money new onboarding orgs people portfolios proof reports
   requests roadmap settings sign-in studio studio-work system templates texting two-factor
   unsubscribe vault w work`.split(/\s+/),
);

interface Frame {
  filename?: string;
  abs_path?: string;
  function?: string;
  module?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
  debug_id?: string;
}
interface ExceptionValue {
  type?: string;
  value?: string;
  mechanism?: { type?: string; handled?: boolean };
  stacktrace?: { frames?: Frame[] };
}
interface Report {
  event_id?: string;
  timestamp?: number;
  platform?: string;
  level?: unknown;
  environment?: string;
  release?: string;
  message?: string;
  tags?: Record<string, unknown>;
  exception?: { values?: ExceptionValue[] };
  debug_meta?: unknown;
  sdk?: { name?: string; version?: string };
}

const TAGS = ["app", "method", "route", "job"];
/** A code file. In a browser, a script inside the page is named by the page's address: dropped. */
const file = (f?: string) => {
  const name = f?.split(/[?#]/)[0];
  return name && /^https?:/i.test(name) && !name.includes("/_next/") ? "[page]" : name;
};

/** Sentry's beforeSend: the report rebuilt from allowed fields only. */
export function scrubReport<T extends object>(event: T): T {
  const e = event as Report;
  const clean = {
    event_id: e.event_id,
    timestamp: e.timestamp,
    platform: e.platform,
    level: e.level,
    environment: e.environment,
    release: e.release,
    ...(e.message ? { message: scrubText(e.message) } : {}),
    tags: Object.fromEntries(
      TAGS.filter((t) => typeof e.tags?.[t] === "string").map((t) => [t, e.tags![t]]),
    ),
    exception: {
      values: (e.exception?.values ?? []).map((v) => ({
        type: v.type?.slice(0, 100),
        value: scrubText(v.value ?? ""),
        ...(v.mechanism
          ? { mechanism: { type: v.mechanism.type ?? "generic", handled: v.mechanism.handled } }
          : {}),
        ...(v.stacktrace?.frames
          ? {
              stacktrace: {
                frames: v.stacktrace.frames.map((f) => ({
                  filename: file(f.filename),
                  abs_path: file(f.abs_path),
                  function: f.function,
                  module: f.module,
                  lineno: f.lineno,
                  colno: f.colno,
                  in_app: f.in_app,
                })),
              },
            }
          : {}),
      })),
    },
    ...(e.debug_meta ? { debug_meta: e.debug_meta } : {}),
    // Tells Sentry not to work the address out from the connection either.
    sdk: { name: e.sdk?.name, version: e.sdk?.version, settings: { infer_ip: "never" } },
  };
  return clean as unknown as T;
}

/** Settings every app shares: errors only, and nothing collected that we'd have to remove. */
export const REPORTING_OPTIONS = {
  defaultIntegrations: false as const,
  tracesSampleRate: undefined,
  maxBreadcrumbs: 0,
  sendClientReports: false,
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
  },
  beforeSend: scrubReport,
  // Tracing is off; if it were ever turned on, this still sends nothing. Sentry
  // skips beforeSendTransaction unless the lifecycle is "static".
  traceLifecycle: "static" as const,
  beforeSendTransaction: () => null,
};
