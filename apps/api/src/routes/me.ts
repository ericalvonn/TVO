import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { inUserContext, requestMeta, requireUser, type Services } from "../context.js";
import { passwordProblem } from "../auth/passwords.js";
import { ApiError } from "../lib/http.js";

export function meRoutes(app: FastifyInstance, s: Services) {
  app.get("/api/me", async (req) => {
    const id = await requireUser(s, req);
    const memberships = await inUserContext(s, req, id, (tx) =>
      tx
        .selectFrom("memberships as m")
        .innerJoin("organizations as o", "o.id", "m.org_id")
        .select(["o.slug", "o.name", "o.type", "m.role", "m.status"])
        .where("m.user_id", "=", id.userId)
        .where("m.status", "<>", "removed")
        .orderBy("o.name")
        .execute(),
    );
    return {
      user: { id: id.userId, email: id.email, name: id.name, isStudioAdmin: id.isStudioAdmin },
      twoFactor: id.twoFactor,
      mustCreatePassword: id.mustCreatePassword,
      memberships,
    };
  });

  /** The first password of their own, after signing in with a temporary one. */
  app.post("/api/password", async (req) => {
    const id = await requireUser(s, req);
    const { password } = z
      .object({ password: z.string().max(1000) })
      .strict()
      .parse(req.body);
    const problem = passwordProblem(password, id.email);
    if (problem)
      throw Object.assign(new ApiError(422, "invalid_input"), {
        issues: [{ path: "password", message: problem }],
      });
    if (!(await s.passwords.create(id.userId, id.sessionId, password)))
      throw new ApiError(409, "password_exists");
    return { saved: true };
  });

  app.post("/api/two-factor/setup", async (req) => {
    const id = await requireUser(s, req);
    return s.twoFactor.beginSetup(id.userId, id.email);
  });

  const codeBody = z.object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Enter the 6-digit code."),
  });

  app.post("/api/two-factor/confirm", async (req) => {
    const id = await requireUser(s, req);
    const { code } = codeBody.parse(req.body);
    return s.twoFactor.confirmSetup(id.userId, id.sessionId, code, requestMeta(req));
  });

  app.post("/api/two-factor/verify", async (req) => {
    const id = await requireUser(s, req);
    const body = z
      .union([codeBody, z.object({ recoveryCode: z.string().trim().min(8).max(20) })])
      .parse(req.body);
    if ("code" in body)
      await s.twoFactor.verify(id.userId, id.sessionId, body.code, requestMeta(req));
    else
      await s.twoFactor.verifyRecovery(
        id.userId,
        id.sessionId,
        body.recoveryCode,
        requestMeta(req),
      );
    return { verified: true };
  });

  app.patch("/api/me", async (req) => {
    const id = await requireUser(s, req);
    const { name } = z.object({ name: z.string().trim().min(1).max(200) }).parse(req.body);
    const updated = await inUserContext(s, req, id, (tx) =>
      tx
        .updateTable("users")
        .set({ name })
        .where("id", "=", id.userId)
        .returning(["name"])
        .executeTakeFirst(),
    );
    if (!updated) throw new ApiError(404, "not_found");
    return updated;
  });
}
