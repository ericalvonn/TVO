import { promises as dns } from "node:dns";
import { sql, withContext, type Db } from "@pb/db";
import type { Config } from "../config.js";

/** Where the proof goes: a TXT record at this name under the client's address. */
export const PROOF_NAME = "_pb-portal";
export const proofValue = (token: string) => `pb-verify=${token}`;
/** Railway's limit of custom domains on one service. */
export const DOMAIN_LIMIT = 20;

/** The outside world, so tests need no network. */
export interface DomainLookup {
  /** TXT values at a name, or null when there is no such record. Throws when DNS can't be asked. */
  txt(name: string): Promise<string[] | null>;
  /** Whether our portal answers at https://<hostname> with a valid certificate. */
  reaches(hostname: string, id: string): Promise<boolean>;
}

export const networkLookup: DomainLookup = {
  async txt(name) {
    try {
      return (await dns.resolveTxt(name)).map((parts) => parts.join(""));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOTFOUND" || code === "ENODATA") return null;
      throw e;
    }
  },
  async reaches(hostname, id) {
    try {
      const r = await fetch(`https://${hostname}/api/public/portal-check/${id}`, {
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      const text = (await r.text()).slice(0, 200);
      return r.ok && (JSON.parse(text) as { portalCheck?: string }).portalCheck === id;
    } catch {
      return false;
    }
  },
};

/** Checks one address and records what was found. Returns its status now. */
export async function checkDomain(
  db: Db,
  lookup: DomainLookup,
  d: { id: string; hostname: string; verify_token: string },
): Promise<string | null> {
  let proof: "ok" | "no_record" | "wrong_record" | "dns_unavailable";
  try {
    const found = await lookup.txt(`${PROOF_NAME}.${d.hostname}`);
    proof = !found?.length
      ? "no_record"
      : found.some((v) => v.trim() === proofValue(d.verify_token))
        ? "ok"
        : "wrong_record";
  } catch {
    proof = "dns_unavailable";
  }
  const reached = proof === "ok" && (await lookup.reaches(d.hostname, d.id));
  return withContext(db, { userId: null }, async (tx) => {
    await sql`SELECT set_config('app.job_worker', 'on', true)`.execute(tx);
    const r = await sql<{
      s: string | null;
    }>`SELECT app.record_domain_check(${d.id}::uuid, ${proof}, ${reached}) AS s`.execute(tx);
    return r.rows[0]!.s;
  });
}

/**
 * The verified portal addresses, read from the database at most every 15
 * seconds and kept in memory, because every request asks. If the database
 * can't be read, the last answer stands.
 */
export class PortalDomains {
  private byHost = new Map<string, { slug: string; live: boolean }>();
  private bySlug = new Map<string, string>();
  private readAt = -Infinity;
  private reading: Promise<void> | null = null;
  private readonly home: string;
  private readonly homeHost: string;

  constructor(
    private readonly db: Db,
    config: Config,
    private readonly log?: (msg: string, extra?: Record<string, unknown>) => void,
  ) {
    this.home = config.PORTAL_URL.replace(/\/$/, "");
    this.homeHost = new URL(config.PORTAL_URL).host;
  }

  async fresh(): Promise<void> {
    if (performance.now() - this.readAt < 15_000) return;
    await this.refresh();
  }

  refresh(): Promise<void> {
    return (this.reading ??= this.read()
      .catch((e) => this.log?.("reading portal domains failed", { error: String(e) }))
      .finally(() => {
        this.readAt = performance.now();
        this.reading = null;
      }));
  }

  private async read() {
    const rows = await withContext(this.db, { userId: null }, async (tx) => {
      await sql`SELECT set_config('app.job_worker', 'on', true)`.execute(tx);
      return (
        await sql<{
          hostname: string;
          slug: string;
          live: boolean;
        }>`SELECT * FROM app.portal_domains()`.execute(tx)
      ).rows;
    });
    this.byHost = new Map(rows.map((r) => [r.hostname, { slug: r.slug, live: r.live }]));
    this.bySlug = new Map(rows.filter((r) => r.live).map((r) => [r.slug, r.hostname]));
  }

  /** What the portal should do for a Host header. */
  host(host: string): { kind: "home" } | { kind: "org"; slug: string } | { kind: "unknown" } {
    const h = host.toLowerCase();
    if (h === this.homeHost) return { kind: "home" };
    const d = this.byHost.get(h.replace(/:443$/, ""));
    return d ? { kind: "org", slug: d.slug } : { kind: "unknown" };
  }

  origins(): string[] {
    return [...this.byHost.keys()].map((h) => `https://${h}`);
  }

  /** The organization whose own address this origin is, if any. */
  slugOf(origin: string): string | null {
    return origin.startsWith("https://")
      ? (this.byHost.get(origin.slice("https://".length))?.slug ?? null)
      : null;
  }

  /** The portal's address for links to an organization's pages, without the slug. */
  base(slug: string): string {
    const own = this.bySlug.get(slug);
    return own ? `https://${own}` : this.home;
  }
}

/**
 * Moves a sign-in link to the app it was asked from. A link opens on a client's
 * own address only when `ownAllowed`; otherwise it, and where it leads after
 * signing in, go to our portal.
 */
export function signInLink(
  url: string,
  origin: string | null,
  o: {
    ours: string[];
    portalUrl: string;
    slugOf: (origin: string) => string | null;
    ownAllowed: boolean;
  },
): string {
  const link = new URL(url);
  const own = !!origin && !!o.slugOf(origin);
  const to =
    origin && (o.ours.includes(origin) || (own && o.ownAllowed))
      ? origin
      : own
        ? new URL(o.portalUrl).origin
        : null;
  if (to) {
    const t = new URL(to);
    link.protocol = t.protocol;
    link.host = t.host;
    // URL.host keeps the old port when the new one has none.
    link.port = t.port;
  }
  for (const key of ["callbackURL", "newUserCallbackURL", "errorCallbackURL"]) {
    const v = link.searchParams.get(key);
    if (!v || !/^https?:/i.test(v)) continue;
    const c = new URL(v);
    if (o.slugOf(c.origin) && c.origin !== link.origin)
      link.searchParams.set(key, `${new URL(o.portalUrl).origin}${c.pathname}${c.search}${c.hash}`);
  }
  return link.toString();
}
