import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sql } from "@pb/db";
import { periods } from "../domain/taxes.js";
import { ApiError } from "../lib/http.js";
import { audit, displayName, itemRef, uuid, workspace, type Deps } from "./ws.js";

/**
 * One calendar for the workspace: appointments, events, work that's due, and
 * what the team adds itself (bills and anything else). Times are the
 * organization's own. Row security decides what each person sees.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a day.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 14:30.");
const entryBody = z
  .object({
    kind: z.enum(["bill", "other"]),
    title: z.string().trim().min(1, "Give it a name.").max(160),
    date: day,
    start: time.nullable().default(null),
    end: time.nullable().default(null),
    note: z.string().trim().max(500).default(""),
  })
  .strict()
  .refine((b) => !b.end || (b.start !== null && b.end > b.start), {
    path: ["end"],
    message: "It needs to end after it starts.",
  });

export interface CalendarItem {
  id: string;
  kind: "appointment" | "event" | "due" | "bill" | "other";
  title: string;
  date: string;
  start: string | null;
  end: string | null;
  detail: string;
  /** Where it opens, inside the workspace. Null for the team's own entries. */
  href: string | null;
  canEdit: boolean;
}

export function calendarRoutes(app: FastifyInstance, s: Deps) {
  app.get<{ Params: { slug: string }; Querystring: { from?: string; to?: string } }>(
    "/api/orgs/:slug/calendar",
    async (req) => {
      const from = day.parse(req.query.from);
      const to = day.parse(req.query.to);
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
      if (!(days >= 0 && days <= 100)) throw new ApiError(422, "invalid_input");
      return workspace(s, req, req.params.slug, async ({ tx, org, id, manage, role }) => {
        const tz = org.timezone;
        const items: CalendarItem[] = [];
        const on = (
          await sql<{ booking: boolean; events: boolean }>`
            SELECT app.has_module(${org.id}::uuid, 'booking') AS booking,
                   app.has_module(${org.id}::uuid, 'events') AS events`.execute(tx)
        ).rows[0]!;
        type Span = { id: string; d: string; s: string; e: string };
        if (on.booking) {
          const r = await sql<
            Span & {
              service: string;
              first_name: string | null;
              last_name: string;
              organization_name: string;
              email: string | null;
            }
          >`
            SELECT a.id, to_char(a.starts_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS d,
                   to_char(a.starts_at AT TIME ZONE ${tz}, 'HH24:MI') AS s,
                   to_char(a.ends_at AT TIME ZONE ${tz}, 'HH24:MI') AS e,
                   sv.name AS service, c.first_name, c.last_name, c.organization_name, c.email
            FROM appointments a JOIN services sv ON sv.id = a.service_id
            LEFT JOIN contacts c ON c.id = a.contact_id
            WHERE a.org_id = ${org.id}::uuid AND a.status <> 'cancelled'
              AND a.starts_at >= ${from}::date::timestamp AT TIME ZONE ${tz}
              AND a.starts_at < (${to}::date + 1)::timestamp AT TIME ZONE ${tz}
            ORDER BY a.starts_at LIMIT 1000`.execute(tx);
          for (const a of r.rows)
            items.push({
              id: a.id,
              kind: "appointment",
              title: a.service,
              date: a.d,
              start: a.s,
              end: a.e,
              detail:
                a.first_name === null
                  ? ""
                  : displayName({
                      first_name: a.first_name,
                      last_name: a.last_name,
                      organization_name: a.organization_name,
                      email: a.email,
                    }),
              href: "appointments",
              canEdit: false,
            });
        }
        if (on.events) {
          const r = await sql<
            Span & { slug: string; title: string; location: string; status: string }
          >`
            SELECT v.id, v.slug::text AS slug, v.title, v.location, v.status,
                   to_char(v.starts_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS d,
                   to_char(v.starts_at AT TIME ZONE ${tz}, 'HH24:MI') AS s,
                   to_char(v.ends_at AT TIME ZONE ${tz}, 'HH24:MI') AS e
            FROM events v
            WHERE v.org_id = ${org.id}::uuid AND v.status <> 'cancelled'
              AND v.starts_at >= ${from}::date::timestamp AT TIME ZONE ${tz}
              AND v.starts_at < (${to}::date + 1)::timestamp AT TIME ZONE ${tz}
            ORDER BY v.starts_at LIMIT 500`.execute(tx);
          for (const v of r.rows)
            items.push({
              id: v.id,
              kind: "event",
              title: v.title,
              date: v.d,
              start: v.s,
              // An event that ends on another day shows when it starts.
              end: v.e > v.s ? v.e : null,
              detail: v.status === "draft" ? "Draft, not published" : v.location,
              href: `events/${v.slug}`,
              canEdit: false,
            });
        }
        const due = await sql<{
          id: string;
          number: number;
          title: string;
          d: string;
          stage: string;
        }>`
          SELECT i.id, i.number, i.title, to_char(i.due_on, 'YYYY-MM-DD') AS d, st.name AS stage
          FROM items i JOIN stages st ON st.id = i.stage_id
          WHERE i.org_id = ${org.id}::uuid AND st.category = 'open' AND i.archived_at IS NULL
            AND i.due_on BETWEEN ${from}::date AND ${to}::date
          ORDER BY i.due_on, i.number LIMIT 1000`.execute(tx);
        for (const i of due.rows)
          items.push({
            id: i.id,
            kind: "due",
            title: i.title,
            date: i.d,
            start: null,
            end: null,
            detail: `${itemRef(i.number)}, ${i.stage}`,
            href: `items/${itemRef(i.number)}`,
            canEdit: false,
          });
        const own = await sql<{
          id: string;
          kind: "bill" | "other";
          title: string;
          d: string;
          s: string | null;
          e: string | null;
          note: string;
          created_by: string | null;
        }>`
          SELECT id, kind, title, to_char(on_date, 'YYYY-MM-DD') AS d, to_char(start_time, 'HH24:MI') AS s,
                 to_char(end_time, 'HH24:MI') AS e, note, created_by
          FROM calendar_entries
          WHERE org_id = ${org.id}::uuid AND on_date BETWEEN ${from}::date AND ${to}::date
          ORDER BY on_date, start_time NULLS FIRST LIMIT 1000`.execute(tx);
        for (const o of own.rows)
          items.push({
            id: o.id,
            kind: o.kind,
            title: o.title,
            date: o.d,
            start: o.s,
            end: o.e,
            detail: o.note,
            href: null,
            canEdit: manage || o.created_by === id.userId,
          });
        if (manage && org.type !== "nonprofit") {
          const money = (
            await sql<{
              on: boolean;
            }>`SELECT app.has_module(${org.id}::uuid, 'invoices') AS on`.execute(tx)
          ).rows[0]!.on;
          const y = Number(from.slice(0, 4));
          if (money)
            for (const p of [...periods(y - 1), ...periods(y)].filter(
              (x) => x.due >= from && x.due <= to,
            ))
              items.push({
                id: p.key,
                kind: "bill",
                title: "Federal estimated taxes",
                date: p.due,
                start: null,
                end: null,
                detail: `For ${p.name}`,
                href: "money",
                canEdit: false,
              });
        }
        items.sort((a, b) =>
          `${a.date}${a.start ?? ""}${a.title}`.localeCompare(
            `${b.date}${b.start ?? ""}${b.title}`,
          ),
        );
        return { timezone: tz, canAdd: manage || role === "staff", items };
      });
    },
  );

  const values = (b: z.infer<typeof entryBody>) => ({
    kind: b.kind,
    title: b.title,
    on_date: b.date,
    start_time: b.start,
    end_time: b.end,
    note: b.note,
  });

  app.post<{ Params: { slug: string } }>("/api/orgs/:slug/calendar", async (req, reply) => {
    const b = entryBody.parse(req.body);
    const made = await workspace(s, req, req.params.slug, async ({ tx, org, id, manage, role }) => {
      if (!manage && role !== "staff") throw new ApiError(403, "not_allowed");
      const r = await tx
        .insertInto("calendar_entries")
        .values({ ...values(b), org_id: org.id, created_by: id.userId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await audit(tx, org.id, "calendar_entry.added", "calendar_entries", r.id);
      return r.id;
    });
    return reply.status(201).send({ id: made });
  });

  app.put<{ Params: { slug: string; id: string } }>("/api/orgs/:slug/calendar/:id", async (req) => {
    const b = entryBody.parse(req.body);
    const entry = uuid(req.params.id);
    return workspace(s, req, req.params.slug, async ({ tx, org }) => {
      const r = await tx
        .updateTable("calendar_entries")
        .set(values(b))
        .where("id", "=", entry)
        .where("org_id", "=", org.id)
        .returning("id")
        .executeTakeFirst();
      if (!r) throw new ApiError(404, "not_found");
      await audit(tx, org.id, "calendar_entry.changed", "calendar_entries", entry);
      return { saved: true };
    });
  });

  app.delete<{ Params: { slug: string; id: string } }>(
    "/api/orgs/:slug/calendar/:id",
    async (req) => {
      const entry = uuid(req.params.id);
      return workspace(s, req, req.params.slug, async ({ tx, org }) => {
        const r = await tx
          .deleteFrom("calendar_entries")
          .where("id", "=", entry)
          .where("org_id", "=", org.id)
          .returning("id")
          .executeTakeFirst();
        if (!r) throw new ApiError(404, "not_found");
        await audit(tx, org.id, "calendar_entry.removed", "calendar_entries", entry);
        return { removed: true };
      });
    },
  );
}
