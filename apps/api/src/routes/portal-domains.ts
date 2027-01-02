import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql, type Tx } from "@pb/db";
import { inOrgContext, requireStudioAdmin, type Services } from "../context.js";
import type { Config } from "../config.js";
import { ApiError } from "../lib/http.js";
import { DOMAIN_LIMIT, PROOF_NAME, proofValue, type checkDomain } from "../lib/portal-domains.js";

type Deps = Services & {
  config: Config;
  checkDomain: (d: Parameters<typeof checkDomain>[2]) => ReturnType<typeof checkDomain>;
};

const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => v.replace(/^https?:\/\//, "").replace(/[/.]+$/, ""))
  .pipe(
    z
      .string()
      .max(200)
      .regex(
        /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z][a-z0-9-]*[a-z0-9]$/,
        "Use an address like portal.example.org, with a word before the domain.",
      )
      .refine(
        (v) => !v.startsWith("www."),
        "That's their website. Use one like portal.example.org.",
      ),
  );
const note = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .refine((v) => v === null || v.length >= 4, "Copy the whole value from Railway.");
const records = z
  .object({ cnameTarget: note(253), railwayVerify: note(300) })
  .partial()
  .strict();

/** A client's own address for its portal: the studio's screen, and what the portal asks about a host. */
export function portalDomainRoutes(app: FastifyInstance, s: Deps) {
  const ours = new Set(
    [s.config.DASHBOARD_URL, s.config.PORTAL_URL, s.config.API_PUBLIC_URL]
      .filter((u) => !!u)
      .map((u) => new URL(u!).hostname),
  );

  const view = async (tx: Tx, orgId: string) => {
    const d = await tx
      .selectFrom("org_domains")
      .selectAll()
      .where("org_id", "=", orgId)
      .executeTakeFirst();
    const r = await sql<{ allowed: boolean; used: number }>`
      SELECT app.has_module(${orgId}::uuid, 'portal') AS allowed,
             (SELECT count(*)::int FROM org_domains) AS used`.execute(tx);
    return {
      ...r.rows[0]!,
      limit: DOMAIN_LIMIT,
      domain: d
        ? {
            hostname: d.hostname,
            status: d.status,
            problem: d.last_problem,
            verifiedAt: d.verified_at,
            lastCheckedAt: d.last_checked_at,
            cnameTarget: d.cname_target,
            railwayVerify: d.railway_verify,
            proof: { name: `${PROOF_NAME}.${d.hostname}`, value: proofValue(d.verify_token) },
          }
        : null,
    };
  };
  const audit = (tx: Tx, orgId: string, action: string, host: string) =>
    sql`SELECT app.write_audit(${orgId}::uuid, ${action}, 'org_domains', ${orgId}, NULL,
        ${JSON.stringify({ hostname: host })}::jsonb)`.execute(tx);

  const path = "/api/studio/orgs/:slug/portal-domain";
  app.get<{ Params: { slug: string } }>(path, async (req) => {
    const id = await requireStudioAdmin(s, req);
    return inOrgContext(s, req, id, req.params.slug, (tx, org) => view(tx, org.id));
  });

  app.post<{ Params: { slug: string } }>(path, async (req, reply) => {
    const id = await requireStudioAdmin(s, req);
    const body = z.object({ hostname }).strict().parse(req.body);
    if (ours.has(body.hostname)) throw new ApiError(409, "domain_ours");
    const out = await inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      const before = await view(tx, org.id);
      if (!before.allowed) throw new ApiError(409, "portal_not_in_plan");
      if (before.domain) throw new ApiError(409, "domain_exists");
      const added = await tx
        .insertInto("org_domains")
        .values({ org_id: org.id, hostname: body.hostname, created_by: id.userId })
        .onConflict((c) => c.column("hostname").doNothing())
        .returning("id")
        .executeTakeFirst();
      if (!added) throw new ApiError(409, "domain_taken");
      await audit(tx, org.id, "portal_domain.added", body.hostname);
      return view(tx, org.id);
    });
    return reply.status(201).send(out);
  });

  /** What Railway gave for the address, so one list can go to whoever runs the client's DNS. */
  app.patch<{ Params: { slug: string } }>(path, async (req) => {
    const id = await requireStudioAdmin(s, req);
    const body = records.parse(req.body);
    return inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      const set = {
        ...(body.cnameTarget !== undefined ? { cname_target: body.cnameTarget } : {}),
        ...(body.railwayVerify !== undefined ? { railway_verify: body.railwayVerify } : {}),
      };
      if (Object.keys(set).length) {
        const r = await tx
          .updateTable("org_domains")
          .set(set)
          .where("org_id", "=", org.id)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
      }
      return view(tx, org.id);
    });
  });

  app.post<{ Params: { slug: string } }>(`${path}/check`, async (req) => {
    const id = await requireStudioAdmin(s, req);
    const d = await inOrgContext(s, req, id, req.params.slug, (tx, org) =>
      tx
        .selectFrom("org_domains")
        .select(["id", "hostname", "verify_token"])
        .where("org_id", "=", org.id)
        .executeTakeFirst(),
    );
    if (!d) throw new ApiError(404, "not_found");
    await s.checkDomain(d);
    await s.domains.refresh();
    return inOrgContext(s, req, id, req.params.slug, (tx, org) => view(tx, org.id));
  });

  app.delete<{ Params: { slug: string } }>(path, async (req) => {
    const id = await requireStudioAdmin(s, req);
    const out = await inOrgContext(s, req, id, req.params.slug, async (tx, org) => {
      const d = await tx
        .deleteFrom("org_domains")
        .where("org_id", "=", org.id)
        .returning("hostname")
        .executeTakeFirst();
      if (!d) throw new ApiError(404, "not_found");
      await audit(tx, org.id, "portal_domain.removed", d.hostname);
      return view(tx, org.id);
    });
    await s.domains.refresh();
    return out;
  });

  /** The portal asks whose pages to show for the address it was opened on. */
  app.get<{ Querystring: { host?: string } }>("/api/public/portal-host", async (req) =>
    s.domains.host(String(req.query.host ?? "").slice(0, 260)),
  );

  /** Our own check that an address leads to our portal. Says nothing about any organization. */
  app.get<{ Params: { id: string } }>("/api/public/portal-check/:id", async (req) => ({
    portalCheck: z.string().uuid().parse(req.params.id),
  }));
}
