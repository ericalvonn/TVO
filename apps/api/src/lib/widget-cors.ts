import type { FastifyReply, FastifyRequest } from "fastify";
import { sql, withContext, type Db } from "@pb/db";
import { trustedOrigins, type Config } from "../config.js";

/** Cross-site widget calls are allowed only from the organization's own websites (and our apps). */
export async function widgetCors(
  s: { db: Db; config: Config },
  req: FastifyRequest,
  reply: FastifyReply,
  slug: string,
) {
  const origin = req.headers.origin;
  if (!origin) return;
  const allowed = new Set(trustedOrigins(s.config));
  const r = await withContext(s.db, { userId: null }, (tx) =>
    sql<{ o: string[] | null }>`SELECT app.widget_origins(${slug}) AS o`.execute(tx),
  );
  for (const o of r.rows[0]?.o ?? []) allowed.add(o);
  if (!allowed.has(origin)) return;
  reply.header("access-control-allow-origin", origin);
  reply.header("vary", "Origin");
  reply.header("access-control-allow-methods", "GET, POST");
  reply.header("access-control-allow-headers", "content-type");
  reply.header("access-control-max-age", "600");
}
