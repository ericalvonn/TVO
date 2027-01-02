import { NextResponse, type NextRequest } from "next/server";

/**
 * Which organization's pages an address shows. Our own portal address shows
 * any; a client's own address shows only that client's, once it's verified.
 * This is only signposting: who may see what is decided by the API, never by
 * the address. /api isn't routed through here.
 */
type Host = { kind: "home" } | { kind: "org"; slug: string } | { kind: "unknown" };

const API_URL = process.env.API_URL ?? "http://localhost:4000";
const KEEP_MS = 15_000;
const known = new Map<string, { at: number; host: Host }>();

async function lookup(host: string): Promise<Host> {
  const hit = known.get(host);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.host;
  try {
    const r = await fetch(`${API_URL}/api/public/portal-host?host=${encodeURIComponent(host)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) throw new Error(String(r.status));
    const found = (await r.json()) as Host;
    if (known.size > 500) known.clear();
    known.set(host, { at: Date.now(), host: found });
    return found;
  } catch {
    // The API can't answer, so the pages couldn't load anything either.
    return hit?.host ?? { kind: "home" };
  }
}

const missing = () =>
  new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#FBFAF7;color:#16130F;max-width:32rem;margin:4rem auto;padding:0 1rem}</style></head>
<body><main><h1>We couldn't find that page</h1><p>Check the link in your email and try again.</p></main></body></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8" } },
  );

export async function proxy(req: NextRequest) {
  const host = req.headers.get("host") ?? "";
  const h = await lookup(host);
  if (h.kind === "home") return NextResponse.next();
  if (h.kind === "unknown") return missing();
  const first = req.nextUrl.pathname.split("/")[1] ?? "";
  // Written out: behind Railway's proxy, nextUrl holds our inner address.
  if (!first) return NextResponse.redirect(`https://${host}/${h.slug}`, 307);
  return first === h.slug ? NextResponse.next() : missing();
}

export const config = { matcher: ["/((?!api/|widgets/|_next/|favicon.ico).*)"] };
