import type { FastifyInstance } from "fastify";
import { sql } from "@pb/db";
import { ApiError } from "../lib/http.js";
import { longDate } from "../domain/pdf.js";
import {
  cleanAnswer,
  deriveFromProfile,
  guidanceFromProfile,
  nextQuestion,
  questionsFor,
  type Answers,
} from "../domain/profile.js";
import { findDuplicates } from "./contacts.js";
import { studioSummary } from "./studio-work.js";
import { itemRef, workspace, type Deps } from "./ws.js";

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function workspaceRoutes(app: FastifyInstance, s: Deps) {
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/profile", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx, org, manage }) => {
      const p = await tx
        .selectFrom("operating_profiles")
        .selectAll()
        .where("org_id", "=", org.id)
        .executeTakeFirst();
      const answers = (p?.answers ?? {}) as Answers;
      return {
        questions: questionsFor(org.type),
        answers,
        next: nextQuestion(org.type, answers)?.id ?? null,
        completedAt: p?.completed_at ?? null,
        canEdit: manage,
        guidance: guidanceFromProfile(answers),
      };
    }),
  );

  app.put<{ Params: { slug: string; question: string } }>(
    "/api/orgs/:slug/profile/answers/:question",
    async (req) => {
      const value = (req.body as { value?: unknown } | undefined)?.value;
      return workspace(
        s,
        req,
        req.params.slug,
        async ({ tx, org, id }) => {
          const q = questionsFor(org.type).find((x) => x.id === req.params.question);
          if (!q) throw new ApiError(404, "not_found");
          let clean: string | string[];
          try {
            clean = cleanAnswer(q, value);
          } catch (e) {
            throw Object.assign(new ApiError(422, "invalid_input"), {
              issues: [{ path: "value", message: (e as Error).message }],
            });
          }
          const existing = await tx
            .selectFrom("operating_profiles")
            .selectAll()
            .where("org_id", "=", org.id)
            .executeTakeFirst();
          const answers: Answers = { ...((existing?.answers ?? {}) as Answers), [q.id]: clean };
          const next = nextQuestion(org.type, answers);
          const completing = !next && !existing?.completed_at;
          if (existing) {
            await tx
              .updateTable("operating_profiles")
              .set({
                answers: JSON.stringify(answers),
                current_step: next?.id ?? "done",
                updated_by: id.userId,
                ...(completing ? { completed_at: new Date() } : {}),
              })
              .where("org_id", "=", org.id)
              .execute();
          } else {
            await tx
              .insertInto("operating_profiles")
              .values({
                org_id: org.id,
                answers: JSON.stringify(answers),
                current_step: next?.id ?? "done",
                updated_by: id.userId,
                completed_at: completing ? new Date() : null,
              })
              .execute();
          }
          // A finished profile (or a change after it) updates labels and safeguards.
          if (!next) {
            const { labels, settings } = deriveFromProfile(answers);
            await sql`SELECT app.apply_operating_profile(${org.id}::uuid, ${JSON.stringify(labels)}::jsonb, ${JSON.stringify(settings)}::jsonb)`.execute(
              tx,
            );
          }
          return { next: next?.id ?? null, completed: !next };
        },
        { manage: true },
      );
    },
  );

  /** Numbers beside the menu, and how much is open. Row security decides what each person counts. */
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/counts", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx, org, role }) => {
      const r = (
        await sql<{ items: number; due: number; inbox: number; invoices: number; orders: number }>`
          SELECT
            (SELECT count(*) FROM items i JOIN stages st ON st.id = i.stage_id
             WHERE i.org_id = ${org.id}::uuid AND st.category = 'open' AND i.archived_at IS NULL)::int AS items,
            (SELECT count(*) FROM items i JOIN stages st ON st.id = i.stage_id
             WHERE i.org_id = ${org.id}::uuid AND st.category = 'open' AND i.archived_at IS NULL
               AND i.due_on <= (now() AT TIME ZONE ${org.timezone})::date + 6)::int AS due,
            (SELECT count(DISTINCT m.thread_id) FROM messages m
             WHERE m.org_id = ${org.id}::uuid AND m.direction = 'inbound' AND m.read_at IS NULL)::int AS inbox,
            (SELECT count(*) FROM invoices v
             WHERE v.org_id = ${org.id}::uuid AND v.status = 'sent' AND v.kind <> 'estimate')::int AS invoices,
            (SELECT count(*) FROM studio_orders o
             WHERE o.org_id = ${org.id}::uuid AND o.status = 'priced')::int AS orders`.execute(tx)
      ).rows[0]!;
      return {
        openItems: r.items,
        dueItems: r.due,
        inbox: r.inbox,
        invoices: r.invoices,
        // Only the owner can answer a price.
        orders: role === "owner" ? r.orders : 0,
      };
    }),
  );

  /** The workspace home: what was handled, what needs a decision, and the next best step. */
  app.get<{ Params: { slug: string } }>("/api/orgs/:slug/briefing", async (req) =>
    workspace(s, req, req.params.slug, async ({ tx, org, id, manage, role, support }) => {
      const labels = org.labels;
      const itemsWord = (labels.items ?? "requests").toLowerCase();
      const contactsWord = (labels.contacts ?? "contacts").toLowerCase();
      const weekAgo = new Date(Date.now() - 7 * 86400_000);
      const handled: { title: string; detail?: string; href?: string }[] = [];
      const decisions: { kind: string; title: string; detail?: string; href: string }[] = [];
      const nextSteps: {
        title: string;
        why: string;
        href: string;
        /** A roadmap task: the briefing offers Guide me / Assist me / Handle it for me. */
        task?: {
          id: string;
          suggestedMode: string;
          mode: string | null;
          knowledgeSlug: string | null;
          assistHref: string | null;
          serviceRequestStatus: string | null;
        };
      }[] = [];

      const profile = await tx
        .selectFrom("operating_profiles")
        .selectAll()
        .where("org_id", "=", org.id)
        .executeTakeFirst();
      const answers = (profile?.answers ?? {}) as Answers;

      // Handled for you, in the last seven days.
      const confirmed = await sql<{ n: string }>`
        SELECT count(*) AS n FROM submissions sb JOIN contacts c ON c.id = sb.contact_id
        WHERE sb.org_id = ${org.id}::uuid AND sb.created_at > ${weekAgo} AND c.email IS NOT NULL`.execute(
        tx,
      );
      const nConfirmed = Number(confirmed.rows[0]?.n ?? 0);
      if (nConfirmed)
        handled.push({
          title: `Confirmed ${nConfirmed} new ${nConfirmed === 1 ? "request" : "requests"} by email`,
          detail: "Each person got a reference number and knows what happens next.",
          href: "items",
        });
      const updates = await sql<{ n: string }>`
        SELECT count(*) AS n FROM activities a JOIN items i ON i.id = a.item_id
        JOIN stages st ON st.key = a.metadata->>'to_stage' AND st.pipeline_id = i.pipeline_id
        JOIN contacts c ON c.id = i.contact_id
        WHERE a.org_id = ${org.id}::uuid AND a.kind = 'status_change' AND a.created_at > ${weekAgo}
          AND st.notify_contact AND c.email IS NOT NULL AND NOT c.is_minor`.execute(tx);
      const nUpdates = Number(updates.rows[0]?.n ?? 0);
      if (nUpdates)
        handled.push({
          title: `Sent ${nUpdates} status ${nUpdates === 1 ? "update" : "updates"}`,
          detail: "People heard when their request moved.",
        });

      let studio = null;
      // Shown after the organization's own next steps: it's for information.
      let textingStep: (typeof nextSteps)[number] | null = null;
      if (manage) {
        const done = await tx
          .selectFrom("service_requests")
          .select(["title", "updated_at"])
          .where("org_id", "=", org.id)
          .where("status", "=", "done")
          .where("updated_at", ">", new Date(Date.now() - 30 * 86400_000))
          .orderBy("updated_at", "desc")
          .limit(3)
          .execute();
        for (const d of done)
          handled.push({ title: `The studio finished "${d.title}"`, href: "studio-work" });

        // Decisions needed.
        if (role === "owner" || role === "manager" || support) {
          const awaiting = await tx
            .selectFrom("service_requests")
            .select(["id", "title", "estimated_overage_minutes", "overage_rate_cents_per_hour"])
            .where("org_id", "=", org.id)
            .where("status", "=", "awaiting_approval")
            .execute();
          for (const a of awaiting)
            decisions.push({
              kind: "approve_studio_work",
              title: `Approve extra studio time for "${a.title}"`,
              detail:
                a.overage_rate_cents_per_hour === null
                  ? `About ${a.estimated_overage_minutes} minutes beyond your plan. Nothing starts until you approve.`
                  : `About ${a.estimated_overage_minutes} minutes beyond your plan, up to ${money(
                      Math.ceil((a.estimated_overage_minutes * a.overage_rate_cents_per_hour) / 60),
                    )}. Nothing starts until you approve.`,
              href: "studio-work",
            });
        }
        const site = await sql<{ n: string; what: string | null }>`
          SELECT count(*) AS n, min(what) AS what FROM site_changes
          WHERE org_id = ${org.id}::uuid AND status = 'waiting'`.execute(tx);
        const nSite = Number(site.rows[0]?.n ?? 0);
        if (nSite)
          decisions.push({
            kind: "approve_website",
            title:
              nSite === 1
                ? "A website change is waiting for your OK"
                : `${nSite} website changes are waiting for your OK`,
            detail: `${nSite === 1 ? `${site.rows[0]!.what}. ` : ""}Nothing shows on your website until you publish it.`,
            href: "website",
          });
        if (role === "owner") {
          const offers = await tx
            .selectFrom("organization_products as op")
            .innerJoin("products as p", "p.code", "op.product_code")
            .select(["op.id", "p.name"])
            .where("op.org_id", "=", org.id)
            .where("op.status", "=", "proposed")
            .execute();
          for (const o of offers)
            decisions.push({
              kind: "approve_product",
              title: `Approve ${o.name}`,
              detail: "Proposed by Proof & Batter. Nothing is charged until you approve.",
              href: "billing",
            });
          const priced = await tx
            .selectFrom("studio_orders")
            .select(["title", "price_cents"])
            .where("org_id", "=", org.id)
            .where("status", "=", "priced")
            .orderBy("priced_at")
            .execute();
          for (const o of priced)
            decisions.push({
              kind: "approve_order",
              title: `Your price is ready: ${money(o.price_cents ?? 0)}`,
              detail: `${o.title}. Nothing is charged until you approve.`,
              href: "orders",
            });
          const pending = await tx
            .selectFrom("campaigns")
            .select(["id", "name", "subject", "audience", "scheduled_for"])
            .where("org_id", "=", org.id)
            .where("status", "=", "pending_approval")
            .orderBy("submitted_at")
            .execute();
          for (const c of pending) {
            const reach = (
              await sql<{
                r: { reachable: number };
              }>`SELECT app.audience_summary(${org.id}::uuid, ${JSON.stringify(c.audience)}::jsonb) AS r`.execute(
                tx,
              )
            ).rows[0]!.r.reachable;
            decisions.push({
              kind: "approve_campaign",
              title: `Approve the "${c.name}" email`,
              detail: `"${c.subject}" goes to ${reach} ${reach === 1 ? "person" : "people"} who agreed to hear from you${
                c.scheduled_for ? ", at the time you picked" : " as soon as you approve"
              }. Nothing is sent until you approve.`,
              href: `campaigns/${c.id}`,
            });
          }
        }
        const unassigned = await sql<{ n: string }>`
          SELECT count(*) AS n FROM items i JOIN stages st ON st.id = i.stage_id
          WHERE i.org_id = ${org.id}::uuid AND i.assigned_to IS NULL AND st.category = 'open' AND i.archived_at IS NULL`.execute(
          tx,
        );
        const nUnassigned = Number(unassigned.rows[0]?.n ?? 0);
        if (nUnassigned)
          decisions.push({
            kind: "assign",
            title: `${nUnassigned} open ${nUnassigned === 1 ? (labels.item ?? "request").toLowerCase() : itemsWord} ${nUnassigned === 1 ? "needs" : "need"} someone`,
            detail: "Choose who will follow up.",
            href: "items?assigned=none",
          });
        const dupes = (await findDuplicates(tx, org.id)).length;
        if (dupes)
          decisions.push({
            kind: "duplicates",
            title: `${dupes} possible duplicate ${dupes === 1 ? (labels.contact ?? "contact").toLowerCase() : contactsWord}`,
            detail: "Merge them so everyone's history is in one place.",
            href: "contacts/duplicates",
          });
        studio = await studioSummary(tx, org.id);

        // Texting: where carrier registration stands, and what went out by text this week.
        const texting = (
          await sql<{
            r: { module: boolean; ready: boolean; stage: string };
          }>`SELECT app.sms_status(${org.id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r;
        if (texting.module && !texting.ready)
          textingStep = {
            title:
              texting.stage === "rejected"
                ? "Texting registration needs changes"
                : "Texting is being set up",
            why:
              texting.stage === "rejected"
                ? "A carrier turned down the registration. The studio will fix it and resubmit; you don't need to do anything yet."
                : "Carriers must approve your business before it can text anyone. The studio is handling it. Reminders go by email until then.",
            href: "texting",
          };
        if (texting.ready) {
          const texts = await sql<{ n: string }>`
            SELECT count(*) AS n FROM sms_messages
            WHERE org_id = ${org.id}::uuid AND direction = 'outbound' AND status IN ('sent', 'delivered')
              AND purpose IN ('reminder', 'confirmation') AND sent_at > ${weekAgo}`.execute(tx);
          const nTexts = Number(texts.rows[0]?.n ?? 0);
          if (nTexts)
            handled.push({
              title: `Texted ${nTexts} ${nTexts === 1 ? "reminder or confirmation" : "reminders and confirmations"}`,
              detail: "Only to people who agreed to texts, and never during quiet hours.",
              href: "texting",
            });
        }
        const automatic = await sql<{ n: string }>`
          SELECT count(*) AS n FROM messages
          WHERE org_id = ${org.id}::uuid AND automation IS NOT NULL AND created_at > ${weekAgo}`.execute(
          tx,
        );
        const nAuto = Number(automatic.rows[0]?.n ?? 0);
        if (nAuto)
          handled.push({
            title: `Sent ${nAuto} automatic ${nAuto === 1 ? "follow-up" : "follow-ups"}`,
            detail: "New inquiries and resolved requests heard back from you.",
            href: "automations",
          });

        // The Proof Room: documents about to lapse, and answers waiting for approval.
        const vaultOn = (
          await sql<{
            on: boolean;
          }>`SELECT app.has_module(${org.id}::uuid, 'proof_room_vault') AS on`.execute(tx)
        ).rows[0]?.on;
        if (vaultOn) {
          const lapsing = await tx
            .selectFrom("evidence_items")
            .select(["title", "expires_on"])
            .where("org_id", "=", org.id)
            .where("archived_at", "is", null)
            .where("expires_on", "is not", null)
            .where(
              "expires_on",
              "<=",
              sql<string>`(now() AT TIME ZONE 'America/Chicago')::date + 30`,
            )
            .orderBy("expires_on")
            .limit(3)
            .execute();
          const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
          for (const e of lapsing)
            decisions.push({
              kind: "evidence_expiring",
              title:
                e.expires_on! < today
                  ? `Renew "${e.title}": it has expired`
                  : `Renew "${e.title}" before ${longDate(e.expires_on!)}`,
              detail: "Funders and buyers ask for current copies. Add the new one to your vault.",
              href: "proof/vault",
            });
          if (role === "owner" || role === "manager") {
            const waiting = await sql<{ id: string; title: string; n: string }>`
              SELECT a.id, a.title, count(*) AS n FROM responses r JOIN applications a ON a.id = r.application_id
              WHERE r.org_id = ${org.id}::uuid AND r.status = 'draft' AND a.status = 'open'
                AND jsonb_array_length(r.statements) > 0
              GROUP BY a.id, a.title, a.due_on ORDER BY a.due_on NULLS LAST LIMIT 3`.execute(tx);
            for (const w of waiting.rows) {
              const n = Number(w.n);
              decisions.push({
                kind: "approve_answers",
                title: `Review ${n} drafted ${n === 1 ? "answer" : "answers"} for "${w.title}"`,
                detail:
                  "Every sentence cites your vault. Nothing leaves draft until you approve it.",
                href: `proof/applications/${w.id}`,
              });
            }
          }
        }
      }

      // Money: payments recorded this week, invoices past due, and Proof & Batter's own bill.
      if (manage) {
        const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
        const paidWeek = await sql<{ n: string; cents: string | null }>`
          SELECT count(*) AS n, sum(amount_cents) AS cents FROM payments
          WHERE org_id = ${org.id}::uuid AND status = 'succeeded' AND purpose IN ('invoice', 'donation')
            AND succeeded_at > ${weekAgo}`.execute(tx);
        const nPaid = Number(paidWeek.rows[0]?.n ?? 0);
        if (nPaid)
          handled.push({
            title: `Recorded ${nPaid} online ${nPaid === 1 ? "payment" : "payments"}, ${money(Number(paidWeek.rows[0]!.cents ?? 0))} in all`,
            detail: "Each payer got a receipt by email.",
          });
        const late = await sql<{ n: string; cents: string | null }>`
          SELECT count(*) AS n, sum(total_cents - amount_paid_cents) AS cents FROM invoices
          WHERE org_id = ${org.id}::uuid AND status = 'sent' AND kind <> 'estimate' AND due_on < ${today}::date`.execute(
          tx,
        );
        const nLate = Number(late.rows[0]?.n ?? 0);
        if (nLate)
          decisions.push({
            kind: "invoices_overdue",
            title: `${nLate} ${nLate === 1 ? "invoice is" : "invoices are"} past due, ${money(Number(late.rows[0]!.cents ?? 0))}`,
            detail: "Send a friendly reminder with the link, or call them.",
            href: "invoices?status=open",
          });
        if (role === "owner") {
          const bill = await tx
            .selectFrom("billing_invoices")
            .select([
              "number",
              "total_cents",
              sql<string>`to_char(due_on, 'YYYY-MM-DD')`.as("due_on"),
            ])
            .where("org_id", "=", org.id)
            .where("status", "=", "open")
            .orderBy("due_on")
            .execute();
          if (bill.length)
            decisions.push({
              kind: "pay_billing",
              title:
                bill.length === 1
                  ? `Pay Proof & Batter invoice ${bill[0]!.number}, ${money(bill[0]!.total_cents)}`
                  : `Pay ${bill.length} Proof & Batter invoices, ${money(bill.reduce((t, b) => t + b.total_cents, 0))}`,
              detail:
                bill[0]!.due_on < today
                  ? `Past due since ${longDate(bill[0]!.due_on)}.`
                  : `Due ${longDate(bill[0]!.due_on)}.`,
              href: "billing",
            });
        }
      }

      // Next best step: the approved roadmap first, then guidance from the profile.
      if (manage) {
        const tasks = await tx
          .selectFrom("tasks as t")
          .leftJoin("service_requests as sr", "sr.id", "t.service_request_id")
          .select([
            "t.id",
            "t.title",
            "t.detail",
            "t.kind",
            "t.mode",
            "t.suggested_mode",
            "t.knowledge_slug",
            "t.assist_href",
            "sr.status as sr_status",
          ])
          .where("t.org_id", "=", org.id)
          .where("t.status", "=", "open")
          .orderBy(sql`t.due_on NULLS LAST`)
          .orderBy("t.created_at")
          .limit(10)
          .execute();
        for (const t of tasks) {
          if (t.kind === "decision") {
            decisions.push({ kind: "task", title: t.title, detail: t.detail, href: "roadmap" });
          } else if (t.kind === "next_step") {
            nextSteps.push({
              title: t.title,
              why: t.detail,
              href: "roadmap",
              task: {
                id: t.id,
                suggestedMode: t.suggested_mode,
                mode: t.mode,
                knowledgeSlug: t.knowledge_slug,
                assistHref: t.assist_href,
                serviceRequestStatus: t.sr_status ?? null,
              },
            });
          }
        }
        const doneThisWeek = await tx
          .selectFrom("tasks")
          .select("title")
          .where("org_id", "=", org.id)
          .where("status", "=", "done")
          .where("performer", "in", ["studio", "automation"])
          .where("completed_at", ">", weekAgo)
          .execute();
        for (const t of doneThisWeek)
          handled.push({ title: `Done for you: ${t.title}`, href: "roadmap" });
      }
      const next = nextQuestion(org.type, answers);
      if (!profile?.completed_at && next) {
        nextSteps.push({
          title: "Finish your Operating Profile",
          why: `A few plain questions set up your workspace. Next: "${next.prompt}"`,
          href: "onboarding",
        });
      } else {
        const published = await tx
          .selectFrom("forms")
          .select("id")
          .where("status", "=", "published")
          .executeTakeFirst();
        if (manage) {
          const took = await tx
            .selectFrom("diagnostics")
            .select("id")
            .where("org_id", "=", org.id)
            .executeTakeFirst();
          if (!took)
            nextSteps.push({
              title: "Take the 5-minute diagnostic",
              why: "Twelve quick questions show where you're strong and where to start. The studio turns your answers into a personal roadmap.",
              href: "diagnostic",
            });
        }
        for (const g of guidanceFromProfile(answers)) {
          if (g.href === "studio-work" && published) continue;
          nextSteps.push(g);
        }
      }

      // This week: open work that is due soon or is mine.
      const soon = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
      const open = await tx
        .selectFrom("items as i")
        .innerJoin("stages as st", "st.id", "i.stage_id")
        .select(["i.number", "i.title", "i.due_on", "st.name as stage", "i.assigned_to"])
        .where("i.org_id", "=", org.id)
        .where("st.category", "=", "open")
        .where("i.archived_at", "is", null)
        .where((eb) => eb.or([eb("i.due_on", "<=", soon), eb("i.assigned_to", "=", id.userId)]))
        .orderBy(sql`i.due_on NULLS LAST`)
        .limit(10)
        .execute();

      return {
        handled,
        decisions,
        nextSteps: [...nextSteps, ...(textingStep ? [textingStep] : [])].slice(0, 3),
        thisWeek: {
          appointments: [],
          events: [],
          openItems: open.map((i) => ({
            ref: itemRef(i.number),
            number: i.number,
            title: i.title,
            dueOn: i.due_on,
            stage: i.stage,
            mine: i.assigned_to === id.userId,
          })),
          campaignsAwaitingApproval: [],
        },
        studio,
        profileComplete: Boolean(profile?.completed_at),
      };
    }),
  );
}
