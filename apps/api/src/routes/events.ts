import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Tx } from "@pb/db";
import { inOrgContext, requestMeta, requireVerified } from "../context.js";
import {
  hashToken,
  localWhen,
  manageUrl,
  newManageToken,
  openManageToken,
  publicRegistration,
  registrationEmail,
  registrationLinks,
  type EventJson,
  type RegistrationJson,
  type RegistrationMail,
} from "../domain/scheduling.js";
import { ApiError } from "../lib/http.js";
import { widgetCors } from "../lib/widget-cors.js";
import { refuseForbiddenNumbers, requireModule, throttle } from "./booking.js";
import { audit, uuid, workspace, type Deps } from "./ws.js";

const slug = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(2)
  .max(63);
const tokenSchema = z.string().min(20).max(100);

const participant = z.object({
  firstName: z.string().trim().min(1, "Enter a first name.").max(100),
  lastName: z.string().trim().max(100).default(""),
  ageOrGrade: z.string().trim().max(20).default(""),
  medicalNotes: z.string().trim().max(500).default(""),
});
const registrationBody = z.object({
  registrant: z
    .object({
      firstName: z.string().trim().max(100).default(""),
      lastName: z.string().trim().max(100).default(""),
      email: z.string().trim().max(254).default(""),
      phone: z.string().trim().max(25).default(""),
    })
    .default({ firstName: "", lastName: "", email: "", phone: "" }),
  participants: z.array(participant).max(6).default([]),
  pickup: z
    .object({
      name: z.string().trim().max(120).default(""),
      phone: z.string().trim().max(25).default(""),
    })
    .default({ name: "", phone: "" }),
  guardianConfirmed: z.boolean().default(false),
  website: z.string().optional(),
});

function payload(b: z.infer<typeof registrationBody>, extra: Record<string, unknown> = {}) {
  refuseForbiddenNumbers(
    Object.fromEntries(
      b.participants.map((p, i) => [`participants.${i}.medicalNotes`, p.medicalNotes]),
    ),
  );
  return {
    registrant: {
      first_name: b.registrant.firstName,
      last_name: b.registrant.lastName,
      email: b.registrant.email,
      phone: b.registrant.phone,
    },
    participants: b.participants.map((p) => ({
      first_name: p.firstName,
      last_name: p.lastName,
      age_or_grade: p.ageOrGrade,
      medical_notes: p.medicalNotes,
    })),
    pickup: b.pickup,
    guardian_confirmed: b.guardianConfirmed,
    ...extra,
  };
}

async function register(
  tx: Tx,
  org: string,
  event: string,
  p: object,
  t: ReturnType<typeof newManageToken>,
) {
  return (
    await sql<{
      r: RegistrationJson;
    }>`SELECT app.register_for_event(${org}, ${event}, ${JSON.stringify(p)}::jsonb,
      ${t.hash}, ${t.enc}) AS r`.execute(tx)
  ).rows[0]!.r;
}

export function eventRoutes(app: FastifyInstance, s: Deps) {
  const cors = (req: FastifyRequest, reply: FastifyReply, org: string) =>
    widgetCors(s, req, reply, org);
  const anon = <T>(req: FastifyRequest, fn: (tx: Tx) => Promise<T>) =>
    withContext(s.db, { userId: null, ...requestMeta(req) }, fn);

  async function notify(kind: RegistrationMail, r: RegistrationJson, token?: string | null) {
    const t = token ?? openManageToken(s.encryptor, "registration", r.manageTokenEnc);
    const manage = manageUrl(s.domains.base(r.org.slug), r.org.slug, "registration", t);
    const note =
      kind === "registered" && r.status === "confirmed"
        ? (
            await withContext(s.db, { userId: null }, (tx) =>
              sql<{
                n: string | null;
              }>`SELECT app.registration_note(${r.org.id}::uuid) AS n`.execute(tx),
            )
          ).rows[0]!.n
        : null;
    const msg = registrationEmail(kind, r, { from: s.config.EMAIL_FROM, manage, note });
    if (msg) await s.email.send({ ...msg, from: s.config.EMAIL_FROM });
    // Registration texts are queued by the database; send them soon.
    if (kind === "registered") s.kickJobs?.();
    // A cancellation may have moved someone up from the waitlist.
    if (kind === "cancelled") s.kickJobs?.();
    return { manage, ...registrationLinks(r, s.config.EMAIL_FROM, manage) };
  }

  for (const url of [
    "/api/public/orgs/:slug/events",
    "/api/public/orgs/:slug/events/:event",
    "/api/public/orgs/:slug/events/:event/registrations",
  ])
    app.options<{ Params: { slug: string } }>(url, async (req, reply) => {
      await cors(req, reply, req.params.slug);
      return reply.status(204).send();
    });
  for (const url of ["/api/public/registrations/lookup", "/api/public/registrations/cancel"])
    app.options(url, async (req, reply) => {
      const origin = req.headers.origin;
      if (origin) {
        reply.header("access-control-allow-origin", origin);
        reply.header("vary", "Origin");
        reply.header("access-control-allow-methods", "POST");
        reply.header("access-control-allow-headers", "content-type");
      }
      return reply.status(204).send();
    });

  // --- Public: the registration widget --------------------------------------

  app.get<{ Params: { slug: string } }>("/api/public/orgs/:slug/events", async (req, reply) => {
    await cors(req, reply, req.params.slug);
    const r = await anon(req, (tx) =>
      sql<{ r: unknown }>`SELECT app.public_events(${req.params.slug}) AS r`.execute(tx),
    );
    reply.header("cache-control", "public, max-age=30");
    return r.rows[0]!.r;
  });

  app.get<{ Params: { slug: string; event: string } }>(
    "/api/public/orgs/:slug/events/:event",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      const r = await anon(req, (tx) =>
        sql<{
          r: unknown;
        }>`SELECT app.public_event(${req.params.slug}, ${req.params.event}) AS r`.execute(tx),
      );
      return r.rows[0]!.r;
    },
  );

  app.post<{ Params: { slug: string; event: string } }>(
    "/api/public/orgs/:slug/events/:event/registrations",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      const body = registrationBody.parse(req.body);
      const p = payload(body);
      const t = newManageToken(s.encryptor, "registration");
      const r = await anon(req, async (tx) => {
        await throttle(tx, s, requestMeta(req).ip, `register:${req.params.slug}`);
        if (body.website) return null;
        return register(tx, req.params.slug, req.params.event, p, t);
      });
      if (!r) return reply.status(201).send({ registered: true });
      const links = await notify("registered", r, t.token);
      return reply.status(201).send({
        registered: true,
        registration: publicRegistration(r),
        manageToken: t.token,
        links:
          r.status === "confirmed"
            ? { google: links.google, outlook: links.outlook, ics: links.ics }
            : null,
      });
    },
  );

  app.post("/api/public/registrations/lookup", async (req) => {
    const { token } = z.object({ token: tokenSchema }).parse(req.body);
    const r = await anon(req, async (tx) => {
      await throttle(tx, s, requestMeta(req).ip, "registration-lookup", 60);
      const row = (
        await sql<{
          r: RegistrationJson | null;
        }>`SELECT app.registration_by_token(${hashToken(token)}) AS r`.execute(tx)
      ).rows[0]?.r;
      if (!row) throw new ApiError(404, "not_found");
      return row;
    });
    const links = registrationLinks(
      r,
      s.config.EMAIL_FROM,
      manageUrl(s.domains.base(r.org.slug), r.org.slug, "registration", token),
    );
    return {
      registration: publicRegistration(r),
      links:
        r.status === "confirmed"
          ? { google: links.google, outlook: links.outlook, ics: links.ics }
          : null,
    };
  });

  app.post("/api/public/registrations/cancel", async (req) => {
    const { token, participantId } = z
      .object({ token: tokenSchema, participantId: z.string().uuid().optional() })
      .parse(req.body);
    const r = await anon(req, async (tx) => {
      await throttle(tx, s, requestMeta(req).ip, "registration-change", 30);
      return (
        await sql<{
          r: RegistrationJson;
        }>`SELECT app.cancel_registration(NULL, ${hashToken(token)}, ${participantId ?? null}::uuid) AS r`.execute(
          tx,
        )
      ).rows[0]!.r;
    });
    if (r.status === "cancelled") await notify("cancelled", r, token);
    else s.kickJobs?.();
    return { registration: publicRegistration(r) };
  });

  // --- Portal ---------------------------------------------------------------

  const member = <T>(req: FastifyRequest, org: string, fn: (tx: Tx) => Promise<T>) =>
    requireVerified(s, req).then((id) =>
      inOrgContext(s, req, id, org, async (tx, ref) => {
        if (ref.role !== "member") throw new ApiError(404, "not_found");
        return fn(tx);
      }),
    );

  app.get<{ Params: { slug: string } }>("/api/portal/:slug/registrations", async (req) =>
    member(req, req.params.slug, async (tx) => {
      const regs = await tx
        .selectFrom("registrations as r")
        .innerJoin("events as e", "e.id", "r.event_id")
        .select([
          "r.id",
          "r.status",
          "r.payment_status",
          "e.slug",
          "e.title",
          "e.starts_at",
          "e.ends_at",
          "e.timezone",
          "e.location",
          "e.price_cents",
        ])
        .orderBy("e.starts_at", "desc")
        .execute();
      const people = regs.length
        ? await tx
            .selectFrom("event_participants as p")
            .innerJoin("contacts as c", "c.id", "p.contact_id")
            .select([
              "p.id",
              "p.registration_id",
              "p.status",
              "p.checked_in_at",
              "c.first_name",
              "c.last_name",
            ])
            .where(
              "p.registration_id",
              "in",
              regs.map((r) => r.id),
            )
            .execute()
        : [];
      const now = Date.now();
      return {
        registrations: regs.map((r) => ({
          id: r.id,
          status: r.status,
          paymentStatus: r.payment_status,
          event: {
            slug: r.slug,
            title: r.title,
            startsAt: r.starts_at,
            location: r.location,
            priceCents: r.price_cents,
          },
          when: localWhen(r.starts_at, r.timezone, true),
          upcoming: r.starts_at.getTime() > now,
          participants: people
            .filter((p) => p.registration_id === r.id)
            .map((p) => ({
              id: p.id,
              name: `${p.first_name} ${p.last_name}`.trim(),
              status: p.status,
              attended: Boolean(p.checked_in_at),
            })),
        })),
      };
    }),
  );

  app.post<{ Params: { slug: string; event: string } }>(
    "/api/portal/:slug/events/:event/registrations",
    async (req, reply) => {
      const body = registrationBody.parse(req.body);
      const p = payload(body);
      const t = newManageToken(s.encryptor, "registration");
      const r = await member(req, req.params.slug, (tx) =>
        register(tx, req.params.slug, req.params.event, p, t),
      );
      await notify("registered", r, t.token);
      return reply.status(201).send({ registration: publicRegistration(r) });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/portal/:slug/registrations/:id/cancel",
    async (req) => {
      const { participantId } = z
        .object({ participantId: z.string().uuid().optional() })
        .parse(req.body ?? {});
      const r = await member(
        req,
        req.params.slug,
        async (tx) =>
          (
            await sql<{
              r: RegistrationJson;
            }>`SELECT app.cancel_registration(${uuid(req.params.id)}::uuid, NULL, ${participantId ?? null}::uuid) AS r`.execute(
              tx,
            )
          ).rows[0]!.r,
      );
      if (r.status === "cancelled") await notify("cancelled", r);
      else s.kickJobs?.();
      return { registration: publicRegistration(r) };
    },
  );

  // --- Workspace --------------------------------------------------------------

  const eventBody = z.object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(4000).default(""),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    location: z.string().trim().max(300).default(""),
    capacity: z.number().int().min(1).max(100_000).nullable().default(null),
    waitlistEnabled: z.boolean().default(true),
    audience: z.enum(["youth", "adults", "all"]).default("all"),
    minAge: z.number().int().min(0).max(120).nullable().default(null),
    maxAge: z.number().int().min(0).max(120).nullable().default(null),
    priceCents: z.number().int().min(0).max(10_000_000).nullable().default(null),
    collectMedicalNotes: z.boolean().default(false),
    collectPickup: z.boolean().default(false),
    status: z.enum(["draft", "published", "cancelled"]).default("draft"),
    registrationClosesAt: z.string().datetime({ offset: true }).nullable().default(null),
  });

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/events", async (req) =>
    workspace(s, req, req.params.slug, async (w) => {
      await requireModule(w.tx, w.org.id, "events");
      const list = (
        await sql<{
          r: (Pick<
            EventJson,
            | "slug"
            | "title"
            | "startsAt"
            | "endsAt"
            | "status"
            | "audience"
            | "capacity"
            | "spotsLeft"
            | "location"
          > & { id: string })[];
        }>`SELECT app.workspace_events() AS r`.execute(w.tx)
      ).rows[0]!.r;
      return {
        manage: w.manage,
        timezone: w.org.timezone,
        events: list.map((e) => ({
          id: e.id,
          slug: e.slug,
          title: e.title,
          startsAt: e.startsAt,
          endsAt: e.endsAt,
          when: localWhen(e.startsAt, w.org.timezone),
          status: e.status,
          audience: e.audience,
          capacity: e.capacity,
          spotsLeft: e.spotsLeft,
          location: e.location,
          past: new Date(e.endsAt).getTime() < Date.now(),
        })),
      };
    }),
  );

  app.get<{ Params: { slug: string; event: string } }>("/api/ws/:slug/events/:event", async (req) =>
    workspace(s, req, req.params.slug, async (w) => {
      await requireModule(w.tx, w.org.id, "events");
      const e = await w.tx
        .selectFrom("events")
        .selectAll()
        .where("slug", "=", slug.parse(req.params.event))
        .executeTakeFirst();
      if (!e) throw new ApiError(404, "not_found");
      return {
        timezone: w.org.timezone,
        manage: w.manage,
        event: {
          id: e.id,
          slug: e.slug,
          title: e.title,
          description: e.description,
          startsAt: e.starts_at,
          endsAt: e.ends_at,
          location: e.location,
          capacity: e.capacity,
          waitlistEnabled: e.waitlist_enabled,
          audience: e.audience,
          minAge: e.min_age,
          maxAge: e.max_age,
          priceCents: e.price_cents,
          collectMedicalNotes: e.collect_medical_notes,
          collectPickup: e.collect_pickup,
          status: e.status,
          registrationClosesAt: e.registration_closes_at,
        },
      };
    }),
  );

  app.put<{ Params: { slug: string; event: string } }>(
    "/api/ws/:slug/events/:event",
    async (req) => {
      const key = slug.parse(req.params.event);
      const b = eventBody.parse(req.body);
      const issues: { path: string; message: string }[] = [];
      if (new Date(b.endsAt) <= new Date(b.startsAt))
        issues.push({ path: "endsAt", message: "The event must end after it starts." });
      if (b.minAge !== null && b.maxAge !== null && b.maxAge < b.minAge)
        issues.push({ path: "maxAge", message: "The oldest age can't be below the youngest." });
      if (b.audience === "youth" && b.maxAge !== null && b.maxAge >= 18)
        issues.push({ path: "maxAge", message: "Youth events are for people under 18." });
      if (b.audience !== "youth" && b.collectPickup)
        issues.push({
          path: "collectPickup",
          message: "Pickup contacts are only for youth events.",
        });
      if (issues.length) throw Object.assign(new ApiError(422, "invalid_input"), { issues });
      return workspace(
        s,
        req,
        req.params.slug,
        async (w) => {
          await requireModule(w.tx, w.org.id, "events");
          const values = {
            title: b.title,
            description: b.description,
            starts_at: b.startsAt,
            ends_at: b.endsAt,
            location: b.location,
            capacity: b.capacity,
            waitlist_enabled: b.waitlistEnabled,
            audience: b.audience,
            min_age: b.minAge,
            max_age: b.maxAge,
            price_cents: b.priceCents,
            collect_medical_notes: b.collectMedicalNotes,
            collect_pickup: b.collectPickup,
            status: b.status,
            registration_closes_at: b.registrationClosesAt,
          };
          const existing = await w.tx
            .selectFrom("events")
            .select("id")
            .where("slug", "=", key)
            .executeTakeFirst();
          const id = existing
            ? (
                await w.tx
                  .updateTable("events")
                  .set(values)
                  .where("id", "=", existing.id)
                  .returning("id")
                  .executeTakeFirstOrThrow()
              ).id
            : (
                await w.tx
                  .insertInto("events")
                  .values({
                    ...values,
                    org_id: w.org.id,
                    slug: key,
                    timezone: w.org.timezone,
                    created_by: w.id.userId,
                  })
                  .returning("id")
                  .executeTakeFirstOrThrow()
              ).id;
          await audit(w.tx, w.org.id, "event.saved", "events", id, { slug: key, status: b.status });
          return { saved: true, slug: key };
        },
        { manage: true },
      );
    },
  );

  app.get<{ Params: { slug: string; event: string } }>(
    "/api/ws/:slug/events/:event/roster",
    async (req) =>
      workspace(s, req, req.params.slug, async (w) => {
        await requireModule(w.tx, w.org.id, "events");
        const e = await w.tx
          .selectFrom("events")
          .select("id")
          .where("slug", "=", slug.parse(req.params.event))
          .executeTakeFirst();
        if (!e) throw new ApiError(404, "not_found");
        const r = (
          await sql<{
            r: { event: Record<string, unknown>; participants: unknown[] };
          }>`SELECT app.event_roster(${e.id}::uuid) AS r`.execute(w.tx)
        ).rows[0]!.r;
        return {
          ...r,
          manage: w.manage,
          when: localWhen(String(r.event.startsAt), w.org.timezone),
        };
      }),
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/participants/:id/check-in",
    async (req) => {
      const { checkedIn } = z.object({ checkedIn: z.boolean() }).parse(req.body);
      return workspace(
        s,
        req,
        req.params.slug,
        async (w) =>
          (
            await sql<{
              r: unknown;
            }>`SELECT app.check_in(${uuid(req.params.id)}::uuid, ${checkedIn}) AS r`.execute(w.tx)
          ).rows[0]!.r,
      );
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/registrations/:id/cancel",
    async (req) => {
      const { participantId } = z
        .object({ participantId: z.string().uuid().optional() })
        .parse(req.body ?? {});
      const r = await workspace(
        s,
        req,
        req.params.slug,
        async (w) =>
          (
            await sql<{
              r: RegistrationJson;
            }>`SELECT app.cancel_registration(${uuid(req.params.id)}::uuid, NULL, ${participantId ?? null}::uuid) AS r`.execute(
              w.tx,
            )
          ).rows[0]!.r,
      );
      if (r.status === "cancelled") await notify("cancelled", r);
      else s.kickJobs?.();
      return { status: r.status };
    },
  );

  app.post<{ Params: { slug: string; event: string } }>(
    "/api/ws/:slug/events/:event/registrations",
    async (req, reply) => {
      const body = registrationBody.extend({ contactId: z.string().uuid() }).parse(req.body);
      const p = payload(body, { contact_id: body.contactId });
      const t = newManageToken(s.encryptor, "registration");
      const r = await workspace(s, req, req.params.slug, (w) =>
        register(w.tx, w.org.slug, req.params.event, p, t),
      );
      await notify("registered", r, t.token);
      return reply.status(201).send({ status: r.status });
    },
  );
}
