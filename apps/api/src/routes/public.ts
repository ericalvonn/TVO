import type { FastifyInstance } from "fastify";
import { sql, withContext } from "@pb/db";
import { brandCssVars, validateBrand } from "@pb/ui";
import { ApiError } from "../lib/http.js";
import type { Services } from "../context.js";

export function publicRoutes(app: FastifyInstance, s: Services) {
  app.get("/api/health", async () => {
    await sql`SELECT 1`.execute(s.db);
    return { ok: true };
  });

  /** What a portal or widget shows before sign-in: name, brand and labels only. */
  app.get<{ Params: { slug: string } }>("/api/public/orgs/:slug", async (req) => {
    const row = await withContext(
      s.db,
      { userId: null },
      async (tx) =>
        (
          await sql<{
            slug: string;
            name: string;
            type: string;
            branding: Record<string, unknown>;
            labels: Record<string, string>;
          }>`
        SELECT * FROM app.public_org_profile(${req.params.slug})`.execute(tx)
        ).rows[0],
    );
    if (!row) throw new ApiError(404, "not_found");
    const { brand } = validateBrand(row.branding);
    return {
      slug: row.slug,
      name: row.name,
      type: row.type,
      labels: row.labels,
      brand,
      cssVars: brandCssVars(brand),
    };
  });
}
