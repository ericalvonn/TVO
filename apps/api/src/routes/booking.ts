import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { sql, withContext, type Tx } from "@pb/db";
import { inOrgContext, requestMeta, requireVerified } from "../context.js";
import {
  appointmentEmail,
  appointmentLinks,
  hashToken,
  localWhen,
  manageUrl,
  newManageToken,
  openManageToken,
  publicAppointment,
  whereText,
  type AppointmentJson,
  type AppointmentMail,
} from "../domain/scheduling.js";
import { calendarTokenContext } from "../jobs/worker.js";
import { ApiError } from "../lib/http.js";
import { FORBIDDEN_NUMBER_MESSAGE, looksLikeForbiddenNumber } from "../lib/least-data.js";
import { widgetCors } from "../lib/widget-cors.js";
import { audit, displayName, uuid, workspace, type Deps } from "./ws.js";

const slug = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(2)
  .max(63);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const instant = z.string().datetime({ offset: true });
const tokenSchema = z.string().min(20).max(100);

const contactFields = {
  firstName: z.string().trim().max(100).default(""),
  lastName: z.string().trim().max(100).default(""),
  email: z.string().trim().max(254).default(""),
  phone: z.string().trim().max(25).default(""),
};
const bookingBody = z.object({
  startsAt: instant,
  ...contactFields,
  notes: z.string().trim().max(2000).default(""),
  address: z.string().trim().max(500).default(""),
  /** Honeypot: people never fill this in. */
  website: z.string().optional(),
});

/** Free text never carries SSNs, bank or card numbers. */
export function refuseForbiddenNumbers(fields: Record<string, string | undefined>) {
  const issues = Object.entries(fields)
    .filter(([, v]) => v && looksLikeForbiddenNumber(v))
    .map(([path]) => ({ path, message: FORBIDDEN_NUMBER_MESSAGE }));
  if (issues.length) throw Object.assign(new ApiError(422, "invalid_input"), { issues });
}

export const throttle = async (tx: Tx, s: Deps, ip: string | null, what: string, max = 10) => {
  const key = `${what}:${createHash("sha256").update(`${s.config.AUTH_SECRET}|${ip}`).digest("hex")}`;
  const ok = (
    await sql<{ ok: boolean }>`SELECT app.hit_rate_limit(${key}, ${max}, 3600) AS ok`.execute(tx)
  ).rows[0]!.ok;
  if (!ok) throw new ApiError(429, "too_many_requests");
};

export async function requireModule(tx: Tx, orgId: string, key: string) {
  const on = (
    await sql<{ on: boolean }>`SELECT app.has_module(${orgId}::uuid, ${key}) AS on`.execute(tx)
  ).rows[0]!.on;
  if (!on) throw new ApiError(403, "module_off");
}

/** Emails the booker about their appointment (and returns add-to-calendar links). */
async function notify(s: Deps, kind: AppointmentMail, a: AppointmentJson, token?: string | null) {
  const t = token ?? openManageToken(s.encryptor, "appointment", a.manageTokenEnc);
  const manage = manageUrl(s.domains.base(a.org.slug), a.org.slug, "appointment", t);
  const msg = appointmentEmail(kind, a, { from: s.config.EMAIL_FROM, manage });
  if (msg) await s.email.send({ ...msg, from: s.config.EMAIL_FROM });
  return { manage, ...appointmentLinks(a, s.config.EMAIL_FROM, manage) };
}

function bookingDetails(b: z.infer<typeof bookingBody>) {
  return {
    first_name: b.firstName,
    last_name: b.lastName,
    email: b.email,
    phone: b.phone,
    notes: b.notes,
    address: b.address,
  };
}

async function book(
  tx: Tx,
  org: string,
  service: string,
  startsAt: string,
  details: object,
  t: ReturnType<typeof newManageToken>,
) {
  return (
    await sql<{
      r: AppointmentJson;
    }>`SELECT app.book_appointment(${org}, ${service}, ${startsAt}::timestamptz,
      ${JSON.stringify(details)}::jsonb, ${t.hash}, ${t.enc}) AS r`.execute(tx)
  ).rows[0]!.r;
}

const signState = (secret: string, payload: string) =>
  createHmac("sha256", secret).update(`calendar-state|${payload}`).digest("base64url");

export function bookingRoutes(app: FastifyInstance, s: Deps) {
  const cors = (req: FastifyRequest, reply: FastifyReply, org: string) =>
    widgetCors(s, req, reply, org);
  const anon = <T>(req: FastifyRequest, fn: (tx: Tx) => Promise<T>) =>
    withContext(s.db, { userId: null, ...requestMeta(req) }, fn);

  for (const url of [
    "/api/public/orgs/:slug/booking",
    "/api/public/orgs/:slug/booking/:service",
    "/api/public/orgs/:slug/booking/:service/slots",
    "/api/public/orgs/:slug/booking/text-reminders",
  ])
    app.options<{ Params: { slug: string } }>(url, async (req, reply) => {
      await cors(req, reply, req.params.slug);
      return reply.status(204).send();
    });
  for (const url of [
    "/api/public/appointments/lookup",
    "/api/public/appointments/cancel",
    "/api/public/appointments/reschedule",
  ])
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

  // --- Public: the booking widget -------------------------------------------

  app.get<{ Params: { slug: string } }>("/api/public/orgs/:slug/booking", async (req, reply) => {
    await cors(req, reply, req.params.slug);
    const r = await anon(req, (tx) =>
      sql<{
        r: Record<string, unknown>;
        texts: string | null;
      }>`SELECT app.public_booking(${req.params.slug}) AS r, app.public_sms_wording(${req.params.slug}) AS texts`.execute(
        tx,
      ),
    );
    reply.header("cache-control", "public, max-age=60");
    // The exact words beside the "Text me reminders" box, when the organization can text.
    return { ...r.rows[0]!.r, textWording: r.rows[0]!.texts };
  });

  // Right after booking, the person can ask for reminders by text too. The
  // manage token proves it's them; it works for 30 minutes after booking.
  app.post<{ Params: { slug: string } }>(
    "/api/public/orgs/:slug/booking/text-reminders",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      const b = z
        .object({
          token: tokenSchema,
          phone: z.string().trim().min(7, "Enter a mobile number.").max(30),
        })
        .parse(req.body);
      return anon(req, async (tx) => {
        await throttle(tx, s, requestMeta(req).ip, `text-opt-in:${req.params.slug}`, 10);
        return (
          await sql<{
            r: { phone: string };
          }>`SELECT app.booking_text_opt_in(${hashToken(b.token)}, ${b.phone}) AS r`.execute(tx)
        ).rows[0]!.r;
      });
    },
  );

  app.get<{
    Params: { slug: string; service: string };
    Querystring: { from?: string; to?: string };
  }>("/api/public/orgs/:slug/booking/:service/slots", async (req, reply) => {
    await cors(req, reply, req.params.slug);
    const from = day.parse(req.query.from);
    const to = day.parse(req.query.to ?? req.query.from);
    const r = await anon(req, (tx) =>
      sql<{
        r: unknown;
      }>`SELECT app.public_slots(${req.params.slug}, ${req.params.service}, ${from}::date, ${to}::date) AS r`.execute(
        tx,
      ),
    );
    return r.rows[0]!.r;
  });

  app.post<{ Params: { slug: string; service: string } }>(
    "/api/public/orgs/:slug/booking/:service",
    async (req, reply) => {
      await cors(req, reply, req.params.slug);
      const body = bookingBody.parse(req.body);
      refuseForbiddenNumbers({ notes: body.notes, address: body.address });
      const t = newManageToken(s.encryptor, "appointment");
      const a = await anon(req, async (tx) => {
        await throttle(tx, s, requestMeta(req).ip, `booking:${req.params.slug}`);
        if (body.website) return null; // a bot: say thanks, keep nothing
        return book(
          tx,
          req.params.slug,
          req.params.service,
          body.startsAt,
          bookingDetails(body),
          t,
        );
      });
      if (!a) return reply.status(201).send({ booked: true });
      const links = await notify(s, "booked", a, t.token);
      return reply.status(201).send({
        booked: true,
        appointment: publicAppointment(a),
        manageToken: t.token,
        links: { google: links.google, outlook: links.outlook, ics: links.ics },
      });
    },
  );

  // --- Public: change or cancel with the emailed link -----------------------

  const byToken = (tx: Tx, token: string) =>
    sql<{ r: AppointmentJson | null }>`SELECT app.appointment_by_token(${hashToken(token)}) AS r`
      .execute(tx)
      .then((r) => {
        const a = r.rows[0]?.r;
        if (!a) throw new ApiError(404, "not_found");
        return a;
      });

  app.post("/api/public/appointments/lookup", async (req) => {
    const { token } = z.object({ token: tokenSchema }).parse(req.body);
    const a = await anon(req, async (tx) => {
      await throttle(tx, s, requestMeta(req).ip, "appointment-lookup", 60);
      return byToken(tx, token);
    });
    const manage = manageUrl(s.domains.base(a.org.slug), a.org.slug, "appointment", token);
    const links = appointmentLinks(a, s.config.EMAIL_FROM, manage);
    return {
      appointment: publicAppointment(a),
      links: { google: links.google, outlook: links.outlook, ics: links.ics },
    };
  });

  app.post("/api/public/appointments/cancel", async (req) => {
    const { token, reason } = z
      .object({ token: tokenSchema, reason: z.string().trim().max(500).default("") })
      .parse(req.body);
    refuseForbiddenNumbers({ reason });
    const a = await anon(req, async (tx) => {
      await throttle(tx, s, requestMeta(req).ip, "appointment-change", 30);
      return (
        await sql<{
          r: AppointmentJson;
        }>`SELECT app.cancel_appointment(NULL, ${hashToken(token)}, ${reason}) AS r`.execute(tx)
      ).rows[0]!.r;
    });
    await notify(s, "cancelled", a, token);
    return { appointment: publicAppointment(a) };
  });

  app.post("/api/public/appointments/reschedule", async (req) => {
    const { token, startsAt } = z.object({ token: tokenSchema, startsAt: instant }).parse(req.body);
    const a = await anon(req, async (tx) => {
      await throttle(tx, s, requestMeta(req).ip, "appointment-change", 30);
      return (
        await sql<{
          r: AppointmentJson;
        }>`SELECT app.reschedule_appointment(NULL, ${hashToken(token)}, ${startsAt}::timestamptz) AS r`.execute(
          tx,
        )
      ).rows[0]!.r;
    });
    const links = await notify(s, "moved", a, token);
    return {
      appointment: publicAppointment(a),
      links: { google: links.google, outlook: links.outlook, ics: links.ics },
    };
  });

  // --- Portal: a member's own appointments ----------------------------------

  const member = <T>(req: FastifyRequest, org: string, fn: (tx: Tx) => Promise<T>) =>
    requireVerified(s, req).then((id) =>
      inOrgContext(s, req, id, org, async (tx, ref) => {
        if (ref.role !== "member") throw new ApiError(404, "not_found");
        return fn(tx);
      }),
    );

  app.get<{ Params: { slug: string } }>("/api/portal/:slug/appointments", async (req) =>
    member(req, req.params.slug, async (tx) => {
      const rows = await tx
        .selectFrom("appointments as a")
        .innerJoin("services as sv", "sv.id", "a.service_id")
        .select([
          "a.id",
          "a.starts_at",
          "a.ends_at",
          "a.timezone",
          "a.status",
          "a.location",
          "sv.name as service_name",
          "sv.slug as service_slug",
          "sv.location_type",
          "sv.is_public",
        ])
        .orderBy("a.starts_at", "desc")
        .limit(100)
        .execute();
      const now = Date.now();
      return {
        appointments: rows.map((r) => ({
          id: r.id,
          startsAt: r.starts_at,
          endsAt: r.ends_at,
          timezone: r.timezone,
          when: localWhen(r.starts_at, r.timezone, true),
          status: r.status,
          where:
            r.location ||
            whereText({
              location: "",
              service: { locationType: r.location_type } as AppointmentJson["service"],
            }),
          service: { name: r.service_name, slug: r.service_slug },
          upcoming: r.status === "booked" && r.starts_at.getTime() > now,
          canReschedule: r.status === "booked" && r.starts_at.getTime() > now && r.is_public,
        })),
      };
    }),
  );

  app.post<{ Params: { slug: string; service: string } }>(
    "/api/portal/:slug/booking/:service",
    async (req, reply) => {
      const body = bookingBody.parse(req.body);
      refuseForbiddenNumbers({ notes: body.notes, address: body.address });
      const t = newManageToken(s.encryptor, "appointment");
      const a = await member(req, req.params.slug, (tx) =>
        book(tx, req.params.slug, req.params.service, body.startsAt, bookingDetails(body), t),
      );
      await notify(s, "booked", a, t.token);
      return reply.status(201).send({ appointment: publicAppointment(a) });
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/portal/:slug/appointments/:id/cancel",
    async (req) => {
      const { reason } = z
        .object({ reason: z.string().trim().max(500).default("") })
        .parse(req.body ?? {});
      refuseForbiddenNumbers({ reason });
      const a = await member(
        req,
        req.params.slug,
        async (tx) =>
          (
            await sql<{
              r: AppointmentJson;
            }>`SELECT app.cancel_appointment(${uuid(req.params.id)}::uuid, NULL, ${reason}) AS r`.execute(
              tx,
            )
          ).rows[0]!.r,
      );
      await notify(s, "cancelled", a);
      return { appointment: publicAppointment(a) };
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/portal/:slug/appointments/:id/reschedule",
    async (req) => {
      const { startsAt } = z.object({ startsAt: instant }).parse(req.body);
      const a = await member(
        req,
        req.params.slug,
        async (tx) =>
          (
            await sql<{
              r: AppointmentJson;
            }>`SELECT app.reschedule_appointment(${uuid(req.params.id)}::uuid, NULL, ${startsAt}::timestamptz) AS r`.execute(
              tx,
            )
          ).rows[0]!.r,
      );
      await notify(s, "moved", a);
      return { appointment: publicAppointment(a) };
    },
  );

  // --- Workspace: services, hours, days off, settings ------------------------

  const serviceBody = z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).default(""),
    durationMinutes: z.number().int().min(5).max(720),
    bufferBeforeMinutes: z.number().int().min(0).max(240).default(0),
    bufferAfterMinutes: z.number().int().min(0).max(240).default(0),
    travelMinutes: z.number().int().min(0).max(240).default(0),
    priceCents: z.number().int().min(0).max(10_000_000).nullable().default(null),
    locationType: z.enum(["in_person", "video", "phone", "travel"]),
    locationDetails: z.string().trim().max(500).default(""),
    minNoticeMinutes: z.number().int().min(0).max(43_200).default(120),
    maxDaysAhead: z.number().int().min(1).max(365).default(60),
    slotStepMinutes: z
      .number()
      .int()
      .refine(
        (n) => [5, 10, 15, 20, 30, 45, 60, 90, 120].includes(n),
        "Pick 5, 10, 15, 20, 30, 45, 60, 90 or 120 minutes.",
      )
      .default(30),
    isPublic: z.boolean().default(true),
    status: z.enum(["active", "archived"]).default("active"),
    staff: z.array(z.string().uuid()).max(50).default([]),
  });

  app.get<{ Params: { slug: string } }>("/api/ws/:slug/booking", async (req) =>
    workspace(s, req, req.params.slug, async (w) => {
      await requireModule(w.tx, w.org.id, "booking");
      const [services, staffLinks, rules, blackouts, people, conns, settings, sync] =
        await Promise.all([
          w.tx.selectFrom("services").selectAll().orderBy("name").execute(),
          w.tx.selectFrom("service_staff").select(["service_id", "user_id"]).execute(),
          w.tx
            .selectFrom("availability_rules")
            .select(["id", "user_id", "weekday", "start_time", "end_time"])
            .orderBy("weekday")
            .orderBy("start_time")
            .execute(),
          w.tx
            .selectFrom("blackout_dates")
            .select(["id", "user_id", "starts_on", "ends_on", "reason"])
            .where("ends_on", ">=", sql<string>`current_date`)
            .orderBy("starts_on")
            .execute(),
          sql<{ id: string; name: string; email: string; role: string }>`
          SELECT u.id, u.name, u.email::text, m.role::text FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.org_id = ${w.org.id}::uuid AND m.status <> 'removed' AND m.role IN ('owner', 'manager', 'staff')
          ORDER BY u.name`.execute(w.tx),
          w.tx
            .selectFrom("calendar_connections")
            .select([
              "user_id",
              "provider",
              "account_email",
              "status",
              "last_synced_at",
              "last_error",
            ])
            .execute(),
          w.tx
            .selectFrom("organizations")
            .select(["settings", "slug"])
            .where("id", "=", w.org.id)
            .executeTakeFirstOrThrow(),
          sql<{
            on: boolean;
          }>`SELECT app.has_module(${w.org.id}::uuid, 'calendar_sync') AS on`.execute(w.tx),
        ]);
      const booking = (settings.settings.booking ?? {}) as { reminder_minutes?: number[] };
      return {
        me: w.id.userId,
        manage: w.manage,
        timezone: w.org.timezone,
        reminderMinutes: booking.reminder_minutes ?? [1440, 120],
        calendarSync: sync.rows[0]!.on,
        calendars: s.calendars.map((c) => ({ name: c.name, label: c.label })),
        services: services.map((sv) => ({
          id: sv.id,
          slug: sv.slug,
          name: sv.name,
          description: sv.description,
          durationMinutes: sv.duration_minutes,
          bufferBeforeMinutes: sv.buffer_before_minutes,
          bufferAfterMinutes: sv.buffer_after_minutes,
          travelMinutes: sv.travel_minutes,
          priceCents: sv.price_cents,
          locationType: sv.location_type,
          locationDetails: sv.location_details,
          minNoticeMinutes: sv.min_notice_minutes,
          maxDaysAhead: sv.max_days_ahead,
          slotStepMinutes: sv.slot_step_minutes,
          isPublic: sv.is_public,
          status: sv.status,
          staff: staffLinks.filter((l) => l.service_id === sv.id).map((l) => l.user_id),
        })),
        people: people.rows.map((p) => {
          const c = conns.find((x) => x.user_id === p.id);
          return {
            id: p.id,
            name: p.name || p.email,
            role: p.role,
            hours: rules
              .filter((r) => r.user_id === p.id)
              .map((r) => ({
                weekday: r.weekday,
                start: r.start_time.slice(0, 5),
                end: r.end_time.slice(0, 5),
              })),
            calendar: c
              ? {
                  provider: c.provider,
                  accountEmail: c.account_email,
                  status: c.status,
                  lastSyncedAt: c.last_synced_at,
                  lastError: c.last_error,
                }
              : null,
          };
        }),
        blackouts: blackouts.map((b) => ({
          id: b.id,
          userId: b.user_id,
          startsOn: String(b.starts_on).slice(0, 10),
          endsOn: String(b.ends_on).slice(0, 10),
          reason: b.reason,
        })),
      };
    }),
  );

  app.put<{ Params: { slug: string; service: string } }>(
    "/api/ws/:slug/services/:service",
    async (req) => {
      const key = slug.parse(req.params.service);
      const b = serviceBody.parse(req.body);
      if (b.travelMinutes && b.locationType !== "travel")
        throw Object.assign(new ApiError(422, "invalid_input"), {
          issues: [
            {
              path: "travelMinutes",
              message: "Travel time applies only when you go to the client.",
            },
          ],
        });
      return workspace(
        s,
        req,
        req.params.slug,
        async (w) => {
          await requireModule(w.tx, w.org.id, "booking");
          const values = {
            name: b.name,
            description: b.description,
            duration_minutes: b.durationMinutes,
            buffer_before_minutes: b.bufferBeforeMinutes,
            buffer_after_minutes: b.bufferAfterMinutes,
            travel_minutes: b.travelMinutes,
            price_cents: b.priceCents,
            location_type: b.locationType,
            location_details: b.locationDetails,
            min_notice_minutes: b.minNoticeMinutes,
            max_days_ahead: b.maxDaysAhead,
            slot_step_minutes: b.slotStepMinutes,
            is_public: b.isPublic,
            status: b.status,
          };
          const existing = await w.tx
            .selectFrom("services")
            .select("id")
            .where("slug", "=", key)
            .executeTakeFirst();
          const id = existing
            ? (
                await w.tx
                  .updateTable("services")
                  .set(values)
                  .where("id", "=", existing.id)
                  .returning("id")
                  .executeTakeFirstOrThrow()
              ).id
            : (
                await w.tx
                  .insertInto("services")
                  .values({ ...values, org_id: w.org.id, slug: key })
                  .returning("id")
                  .executeTakeFirstOrThrow()
              ).id;
          await w.tx.deleteFrom("service_staff").where("service_id", "=", id).execute();
          if (b.staff.length)
            await w.tx
              .insertInto("service_staff")
              .values(
                [...new Set(b.staff)].map((u) => ({
                  org_id: w.org.id,
                  service_id: id,
                  user_id: u,
                })),
              )
              .execute();
          await audit(w.tx, w.org.id, "service.saved", "services", id, { slug: key });
          return { saved: true, slug: key };
        },
        { manage: true },
      );
    },
  );

  const hoursBody = z.object({
    hours: z
      .array(
        z.object({
          weekday: z.number().int().min(0).max(6),
          start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/),
        }),
      )
      .max(28),
  });

  app.put<{ Params: { slug: string; user: string } }>("/api/ws/:slug/hours/:user", async (req) => {
    const { hours } = hoursBody.parse(req.body);
    const bad = hours.findIndex((h) => h.end <= h.start);
    if (bad >= 0)
      throw Object.assign(new ApiError(422, "invalid_input"), {
        issues: [{ path: `hours.${bad}`, message: "End time must be after the start time." }],
      });
    return workspace(s, req, req.params.slug, async (w) => {
      await requireModule(w.tx, w.org.id, "booking");
      const user = uuid(req.params.user);
      if (user !== w.id.userId && !w.manage) throw new ApiError(403, "not_allowed");
      await w.tx.deleteFrom("availability_rules").where("user_id", "=", user).execute();
      if (hours.length)
        await w.tx
          .insertInto("availability_rules")
          .values(
            hours.map((h) => ({
              org_id: w.org.id,
              user_id: user,
              weekday: h.weekday,
              start_time: h.start,
              end_time: h.end === "24:00" ? "23:59:59" : h.end,
            })),
          )
          .execute();
      return { saved: true };
    });
  });

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/blackouts", async (req, reply) => {
    const b = z
      .object({
        userId: z.string().uuid().nullable(),
        startsOn: day,
        endsOn: day,
        reason: z.string().trim().max(200).default(""),
      })
      .parse(req.body);
    if (b.endsOn < b.startsOn)
      throw Object.assign(new ApiError(422, "invalid_input"), {
        issues: [{ path: "endsOn", message: "The last day can't be before the first." }],
      });
    return workspace(s, req, req.params.slug, async (w) => {
      await requireModule(w.tx, w.org.id, "booking");
      if (b.userId !== w.id.userId && !w.manage) throw new ApiError(403, "not_allowed");
      const row = await w.tx
        .insertInto("blackout_dates")
        .values({
          org_id: w.org.id,
          user_id: b.userId,
          starts_on: b.startsOn,
          ends_on: b.endsOn,
          reason: b.reason,
          created_by: w.id.userId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return reply.status(201).send({ id: row.id });
    });
  });

  app.delete<{ Params: { slug: string; id: string } }>("/api/ws/:slug/blackouts/:id", async (req) =>
    workspace(s, req, req.params.slug, async (w) => {
      const r = await w.tx
        .deleteFrom("blackout_dates")
        .where("id", "=", uuid(req.params.id))
        .executeTakeFirst();
      if (!r.numDeletedRows) throw new ApiError(404, "not_found");
      return { removed: true };
    }),
  );

  app.put<{ Params: { slug: string } }>("/api/ws/:slug/booking/settings", async (req) => {
    const { reminderMinutes } = z
      .object({ reminderMinutes: z.array(z.number().int().min(5).max(20_160)).max(4) })
      .parse(req.body);
    return workspace(
      s,
      req,
      req.params.slug,
      async (w) => {
        await requireModule(w.tx, w.org.id, "reminders");
        await sql`SELECT app.set_booking_settings(${w.org.id}::uuid, ${reminderMinutes}::integer[])`.execute(
          w.tx,
        );
        return { saved: true };
      },
      { manage: true },
    );
  });

  // --- Workspace: appointments ----------------------------------------------

  app.get<{ Params: { slug: string }; Querystring: { from?: string; to?: string } }>(
    "/api/ws/:slug/appointments",
    async (req) => {
      const from = day.optional().parse(req.query.from);
      const to = day.optional().parse(req.query.to);
      return workspace(s, req, req.params.slug, async (w) => {
        await requireModule(w.tx, w.org.id, "booking");
        const tz = w.org.timezone;
        let q = w.tx
          .selectFrom("appointments as a")
          .innerJoin("services as sv", "sv.id", "a.service_id")
          .leftJoin("contacts as c", "c.id", "a.contact_id")
          .innerJoin("users as u", "u.id", "a.staff_user_id")
          .select([
            "a.id",
            "a.starts_at",
            "a.ends_at",
            "a.status",
            "a.location",
            "a.notes",
            "a.source",
            "a.calendar_event_id",
            "a.staff_user_id",
            "a.contact_id",
            "a.cancel_reason",
            "sv.name as service_name",
            "sv.slug as service_slug",
            "sv.location_type",
            "u.name as staff_name",
            "c.first_name",
            "c.last_name",
            "c.organization_name",
            "c.email",
            "c.phone",
          ]);
        if (from)
          q = q.where(
            "a.starts_at",
            ">=",
            sql<Date>`(${from}::date)::timestamp AT TIME ZONE ${tz}`,
          );
        if (to)
          q = q.where(
            "a.starts_at",
            "<",
            sql<Date>`(${to}::date + 1)::timestamp AT TIME ZONE ${tz}`,
          );
        const rows = await q.orderBy("a.starts_at").limit(500).execute();
        return {
          timezone: tz,
          appointments: rows.map((r) => ({
            id: r.id,
            startsAt: r.starts_at,
            endsAt: r.ends_at,
            when: localWhen(r.starts_at, tz),
            status: r.status,
            where:
              r.location ||
              whereText({
                location: "",
                service: { locationType: r.location_type } as AppointmentJson["service"],
              }),
            notes: r.notes,
            source: r.source,
            onCalendar: Boolean(r.calendar_event_id),
            cancelReason: r.cancel_reason,
            service: { name: r.service_name, slug: r.service_slug },
            staff: {
              id: r.staff_user_id,
              name: r.staff_name,
              isMe: r.staff_user_id === w.id.userId,
            },
            contact:
              r.first_name !== null
                ? {
                    id: r.contact_id,
                    name: displayName({
                      first_name: r.first_name,
                      last_name: r.last_name!,
                      organization_name: r.organization_name!,
                      email: r.email,
                    }),
                    email: r.email,
                    phone: r.phone,
                  }
                : null,
            past: r.starts_at.getTime() <= Date.now(),
          })),
        };
      });
    },
  );

  app.get<{
    Params: { slug: string; service: string };
    Querystring: { from?: string; to?: string };
  }>("/api/ws/:slug/booking/:service/slots", async (req) => {
    const from = day.parse(req.query.from);
    const to = day.parse(req.query.to ?? req.query.from);
    return workspace(
      s,
      req,
      req.params.slug,
      async (w) =>
        (
          await sql<{
            r: unknown;
          }>`SELECT app.public_slots(${w.org.slug}, ${req.params.service}, ${from}::date, ${to}::date) AS r`.execute(
            w.tx,
          )
        ).rows[0]!.r,
    );
  });

  app.post<{ Params: { slug: string } }>("/api/ws/:slug/appointments", async (req, reply) => {
    const b = z
      .object({
        service: slug,
        startsAt: instant,
        contactId: z.string().uuid(),
        staffUserId: z.string().uuid().optional(),
        notes: z.string().trim().max(2000).default(""),
        address: z.string().trim().max(500).default(""),
        sendEmail: z.boolean().default(true),
      })
      .parse(req.body);
    refuseForbiddenNumbers({ notes: b.notes, address: b.address });
    const t = newManageToken(s.encryptor, "appointment");
    const a = await workspace(s, req, req.params.slug, (w) =>
      book(
        w.tx,
        w.org.slug,
        b.service,
        b.startsAt,
        {
          contact_id: b.contactId,
          staff_user_id: b.staffUserId,
          notes: b.notes,
          address: b.address,
        },
        t,
      ),
    );
    if (b.sendEmail) await notify(s, "booked", a, t.token);
    return reply.status(201).send({ id: a.id, when: localWhen(a.startsAt, a.timezone) });
  });

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/appointments/:id/cancel",
    async (req) => {
      const { reason, notify: tell } = z
        .object({
          reason: z.string().trim().max(500).default(""),
          notify: z.boolean().default(true),
        })
        .parse(req.body ?? {});
      refuseForbiddenNumbers({ reason });
      const a = await workspace(
        s,
        req,
        req.params.slug,
        async (w) =>
          (
            await sql<{
              r: AppointmentJson;
            }>`SELECT app.cancel_appointment(${uuid(req.params.id)}::uuid, NULL, ${reason}) AS r`.execute(
              w.tx,
            )
          ).rows[0]!.r,
      );
      if (tell) await notify(s, "cancelled", a);
      return { status: a.status };
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/appointments/:id/reschedule",
    async (req) => {
      const { startsAt } = z.object({ startsAt: instant }).parse(req.body);
      const a = await workspace(
        s,
        req,
        req.params.slug,
        async (w) =>
          (
            await sql<{
              r: AppointmentJson;
            }>`SELECT app.reschedule_appointment(${uuid(req.params.id)}::uuid, NULL, ${startsAt}::timestamptz) AS r`.execute(
              w.tx,
            )
          ).rows[0]!.r,
      );
      await notify(s, "moved", a);
      return { when: localWhen(a.startsAt, a.timezone) };
    },
  );

  app.post<{ Params: { slug: string; id: string } }>(
    "/api/ws/:slug/appointments/:id/outcome",
    async (req) => {
      const { status } = z.object({ status: z.enum(["completed", "no_show"]) }).parse(req.body);
      return workspace(s, req, req.params.slug, async (w) => {
        await sql`SELECT app.set_appointment_outcome(${uuid(req.params.id)}::uuid, ${status})`.execute(
          w.tx,
        );
        return { status };
      });
    },
  );

  // --- Calendar connections ---------------------------------------------------

  const redirectUri = () => `${s.config.DASHBOARD_URL.replace(/\/$/, "")}/api/calendar/callback`;

  app.post<{ Params: { slug: string; provider: string } }>(
    "/api/ws/:slug/calendar/:provider/connect",
    async (req) => {
      const p = s.calendars.find((c) => c.name === req.params.provider);
      if (!p) throw new ApiError(404, "calendar_not_configured");
      return workspace(s, req, req.params.slug, async (w) => {
        await requireModule(w.tx, w.org.id, "calendar_sync");
        const bookable = (
          await sql<{
            ok: boolean;
          }>`SELECT app.is_bookable_staff(${w.org.id}::uuid, ${w.id.userId}::uuid) AS ok`.execute(
            w.tx,
          )
        ).rows[0]!.ok;
        if (!bookable) throw new ApiError(403, "not_allowed");
        const payload = Buffer.from(
          JSON.stringify({ o: w.org.slug, u: w.id.userId, p: p.name, x: Date.now() + 10 * 60_000 }),
        ).toString("base64url");
        const state = `${payload}.${signState(s.config.AUTH_SECRET, payload)}`;
        return { url: p.getAuthUrl({ state, redirectUri: redirectUri() }) };
      });
    },
  );

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    "/api/calendar/callback",
    async (req, reply) => {
      const [payload = "", sig = ""] = (req.query.state ?? "").split(".");
      const expected = signState(s.config.AUTH_SECRET, payload);
      const valid =
        sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
      if (!valid) throw new ApiError(400, "invalid_state");
      const st = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        o: string;
        u: string;
        p: string;
        x: number;
      };
      const back = (result: string) =>
        reply.redirect(
          `${s.config.DASHBOARD_URL.replace(/\/$/, "")}/w/${encodeURIComponent(st.o)}/booking?calendar=${result}`,
        );
      if (st.x < Date.now()) return back("expired");
      if (req.query.error || !req.query.code) return back("declined");
      const id = await requireVerified(s, req);
      if (id.userId !== st.u) throw new ApiError(403, "not_allowed");
      const p = s.calendars.find((c) => c.name === st.p);
      if (!p) throw new ApiError(404, "calendar_not_configured");
      let tokens;
      try {
        tokens = await p.exchangeCode({ code: req.query.code, redirectUri: redirectUri() });
      } catch (e) {
        req.log.warn({ err: String(e) }, "calendar code exchange failed");
        return back("failed");
      }
      await inOrgContext(s, req, id, st.o, async (tx, org) => {
        const enc = s.encryptor.encrypt(
          JSON.stringify({
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            expiresAt: tokens.expiresAt.toISOString(),
          }),
          calendarTokenContext(org.id, id.userId),
        );
        await sql`SELECT app.save_calendar_connection(${org.id}::uuid, ${p.name}, ${tokens.accountEmail}, ${enc})`.execute(
          tx,
        );
      });
      // Read busy times and write existing bookings right away.
      s.kickJobs?.();
      return back("connected");
    },
  );

  app.delete<{ Params: { slug: string }; Querystring: { user?: string } }>(
    "/api/ws/:slug/calendar",
    async (req) =>
      workspace(s, req, req.params.slug, async (w) => {
        await sql`SELECT app.disconnect_calendar(${w.org.id}::uuid, ${req.query.user ? uuid(req.query.user) : null}::uuid)`.execute(
          w.tx,
        );
        return { disconnected: true };
      }),
  );
}
