import { hostname } from "node:os";
import { sql, withContext, type Db, type Tx } from "@pb/db";
import {
  CalendarError,
  DraftRefusedError,
  EmailError,
  groundAnswer,
  groundDraft,
  type CalendarProvider,
  type CalendarTokens,
  type EmailProvider,
  type PaymentsProvider,
  type ReceiptFacts,
  type ReceiptReader,
  type ResponseDraftInput,
  type ResponseDrafter,
  type RoadmapDrafter,
  type SmsProvider,
  type StorageProvider,
} from "@pb/providers";
import { renderNewsletter } from "../domain/newsletter.js";
import { registrationText, reminderText, reportEmail, type ReportData } from "../domain/texting.js";
import { buildDraftInput, type RoadmapInputs } from "../domain/roadmap.js";
import type { EmailBlock } from "@pb/db";
import {
  fromFor,
  renderEmail,
  renderMessage,
  replyAddress,
  unsubscribeLinks,
  type EmailSettings,
} from "../domain/messaging.js";
import type { Config } from "../config.js";
import {
  billingEmail,
  disputeEmail,
  donationReceipt,
  hoursAlertEmail,
  newsletterEmail,
  websiteWaitingEmail,
  type WebsiteChangeDetails,
  type NewsletterDetails,
  orderEmail,
  type OrderDetails,
  invoicePaidReceipt,
  invoiceToken,
  invoiceUrl,
  type DisputeDetails,
  type DonationReceipt,
} from "../domain/money.js";
import type { Encryptor } from "../lib/crypto.js";
import { checkDomain, type DomainLookup, type PortalDomains } from "../lib/portal-domains.js";
import type { Report } from "../lib/reporting.js";
import {
  appointmentEmail,
  manageUrl,
  openManageToken,
  registrationEmail,
  whereText,
  type AppointmentJson,
  type RegistrationJson,
} from "../domain/scheduling.js";

export interface WorkerDeps {
  db: Db;
  /** Which address each organization's portal is on. */
  domains: PortalDomains;
  domainLookup: DomainLookup;
  email: EmailProvider;
  /** Texting; without one, texts are never queued for sending here. */
  sms?: SmsProvider;
  calendars: CalendarProvider[];
  /** Closes open payment pages when an organization disconnects its account. */
  payments?: PaymentsProvider;
  encryptor: Encryptor;
  config: Config;
  /** Null: drafting is off and the studio writes roadmap items by hand. */
  roadmap?: RoadmapDrafter | null;
  /** Null: drafting is off and people write grant answers by hand. */
  responses?: ResponseDrafter | null;
  /** Null: people type their receipts in. */
  receipts?: ReceiptReader | null;
  storage?: StorageProvider;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  report?: Report;
}

interface Job {
  id: string;
  kind: string;
  org_id: string | null;
  payload: Record<string, unknown>;
  attempts: number;
}

interface Connection {
  id: string;
  orgId: string;
  userId: string;
  provider: CalendarProvider["name"];
  calendarId: string;
  tokensEnc: string;
  horizonDays: number;
}

/** A job that should stop without retrying (its work no longer applies). */
class Skip extends Error {}

export const calendarTokenContext = (orgId: string, userId: string) =>
  `calendar:${orgId}:${userId}`;

/**
 * Runs background jobs from the Postgres queue, inside the API service. Each
 * job is claimed with FOR UPDATE SKIP LOCKED, so several API instances can run
 * workers side by side; a job whose worker died is taken again after five minutes.
 * Database steps run in short transactions; calls to calendars and email happen
 * between them, never inside one.
 */
export class JobWorker {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private readonly name = `${hostname()}:${process.pid}`;

  constructor(
    private readonly d: WorkerDeps,
    private readonly opts = { intervalMs: 15_000, syncEveryMinutes: 15 },
  ) {}

  private tx<T>(fn: (tx: Tx) => Promise<T>) {
    return withContext(this.d.db, { userId: null }, async (tx) => {
      await sql`SELECT set_config('app.job_worker', 'on', true)`.execute(tx);
      return fn(tx);
    });
  }

  start() {
    if (this.timer) return;
    const tick = () => {
      this.running ??= this.runOnce()
        .then(() => undefined)
        .catch((e) => {
          this.d.log?.("job worker tick failed", { error: String(e) });
          this.d.report?.(e, { job: "worker" });
        })
        .finally(() => {
          this.running = null;
        });
    };
    this.timer = setInterval(tick, this.opts.intervalMs);
    this.timer.unref();
    tick();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Queues due calendar syncs, then works through due jobs. Returns how many ran. */
  async runOnce(max = 100): Promise<number> {
    const started = Date.now();
    await this.tx(async (tx) => {
      await sql`SELECT app.enqueue_calendar_syncs(${this.opts.syncEveryMinutes})`.execute(tx);
      await sql`SELECT app.enqueue_proof_room_daily()`.execute(tx);
      await sql`SELECT app.enqueue_billing_daily()`.execute(tx);
      await sql`SELECT app.enqueue_reports_monthly()`.execute(tx);
    });
    await this.d.domains.fresh();
    await this.checkDomains().catch((e) =>
      this.d.log?.("checking portal domains failed", { error: String(e) }),
    );
    await this.priceTexts().catch((e) =>
      this.d.log?.("pricing texts failed", { error: String(e) }),
    );
    let done = 0;
    while (done < max) {
      const jobs = await this.tx(
        async (tx) =>
          (await sql<Job>`SELECT * FROM app.claim_jobs(${this.name}, 10)`.execute(tx)).rows,
      );
      if (!jobs.length) break;
      for (const job of jobs) {
        let error: string | null = null;
        try {
          await this.handle(job);
        } catch (e) {
          if (!(e instanceof Skip)) {
            error = e instanceof Error ? e.message : String(e);
            this.d.log?.("job failed", {
              id: job.id,
              kind: job.kind,
              attempt: job.attempts,
              error,
            });
            this.d.report?.(e, { job: job.kind });
          }
        }
        await this.tx((tx) => sql`SELECT app.finish_job(${job.id}::bigint, ${error})`.execute(tx));
        done++;
      }
    }
    // The monitor alerts when no worker has checked in for ten minutes.
    await this.tx((tx) =>
      sql`SELECT app.worker_beat(${this.name}, ${JSON.stringify({ jobs: done, ms: Date.now() - started })}::jsonb)`.execute(
        tx,
      ),
    );
    return done;
  }

  /** Looks for the DNS proof of clients' portal addresses, and whether the portal answers there. */
  private async checkDomains() {
    const due = await this.tx(
      async (tx) =>
        (
          await sql<{
            id: string;
            hostname: string;
            verify_token: string;
          }>`SELECT * FROM app.domains_due()`.execute(tx)
        ).rows,
    );
    if (!due.length) return;
    await Promise.all(due.map((d) => checkDomain(this.d.db, this.d.domainLookup, d)));
    await this.d.domains.refresh();
  }

  private async handle(job: Job) {
    switch (job.kind) {
      case "appointment.reminder":
        return this.reminder(job);
      case "calendar.push":
        return this.push(String(job.payload.appointmentId));
      case "calendar.sync":
        return this.sync(String(job.payload.connectionId));
      case "registration.promoted":
        return this.promoted(String(job.payload.registrationId));
      case "campaign.send":
        return this.campaign(String(job.payload.campaignId));
      case "message.send":
        return this.message(String(job.payload.messageId));
      case "roadmap.draft":
        return this.roadmapDraft(job);
      case "response.draft":
        return this.responseDraft(String(job.payload.responseId));
      case "proof.daily":
        return this.proofDaily(String(job.payload.orgId));
      case "billing.run":
        await this.tx((tx) => sql`SELECT app.run_billing()`.execute(tx));
        await this.tx((tx) => sql`SELECT app.bill_texting()`.execute(tx));
        return;
      case "sms.send":
        return this.sendText(String(job.payload.smsId));
      case "automation.inquiry":
        return this.emailRecipe("inquiry_follow_up", String(job.payload.submissionId));
      case "automation.feedback":
        return this.emailRecipe("case_feedback", String(job.payload.itemId));
      case "automation.registration":
        return this.registrationText(String(job.payload.registrationId));
      case "report.build":
        return this.report(String(job.payload.orgId), String(job.payload.month));
      case "billing.issued":
        return this.billingIssued(String(job.payload.invoiceId));
      case "website.waiting":
        return this.websiteWaiting(String(job.payload.changeId), job.id);
      case "newsletter.sent_in":
      case "newsletter.ready":
      case "newsletter.changes":
        return this.newsletter(job);
      case "receipt.read":
        return this.readReceipt(String(job.payload.entryId));
      case "order.requested":
      case "order.priced":
        return this.order(job);
      case "hours.alert":
        return this.hoursAlert(job);
      case "receipt.send":
        return this.receipt(String(job.payload.purpose), String(job.payload.id));
      case "dispute.notice":
        return this.dispute(String(job.payload.paymentId), String(job.payload.stage));
      case "payments.close":
        return this.closePayments(job);
      default:
        throw new Error(`Unknown job kind ${job.kind}`);
    }
  }

  private details<T>(purpose: string, id: string) {
    return this.tx(
      async (tx) =>
        (
          await sql<{
            r: T | null;
          }>`SELECT app.receipt_details(${purpose}, ${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
  }

  /** Tells the owners a Proof & Batter invoice is ready. */
  private async billingIssued(invoiceId: string) {
    const b = await this.details<{
      number: string;
      totalCents: number;
      dueOn: string;
      status: string;
      orgName: string;
      orgSlug: string;
      owners: string[];
    }>("billing", invoiceId);
    if (!b || b.status !== "open") throw new Skip();
    const link = `${this.d.config.DASHBOARD_URL}/w/${b.orgSlug}/billing`;
    for (const to of b.owners)
      await this.d.email.send({
        ...billingEmail("issued", { ...b, to }, link, this.d.config.EMAIL_FROM),
        idempotencyKey: `billing-issued:${invoiceId}:${to}`,
      });
  }

  /** Someone on staff changed the website: owners and managers hear it's waiting for them. */
  private async websiteWaiting(id: string, job: string | number) {
    const c = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: WebsiteChangeDetails | null;
          }>`SELECT app.site_change_details(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!c || c.status !== "waiting") throw new Skip();
    const { DASHBOARD_URL, EMAIL_FROM } = this.d.config;
    for (const to of c.to)
      await this.d.email.send({
        ...websiteWaitingEmail(c, to, `${DASHBOARD_URL}/w/${c.orgSlug}/website`, EMAIL_FROM),
        idempotencyKey: `website-waiting:${job}:${to}`,
      });
  }

  /** A newsletter: sent in or sent back (to the studio), or ready to read (to the owners). */
  private async newsletter(job: Job) {
    const id = String(job.payload.newsletterId);
    const n = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: NewsletterDetails | null;
          }>`SELECT app.newsletter_details(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    const stage = job.kind.split(".")[1] as "sent_in" | "ready" | "changes";
    // Moved on since: that email isn't true any more.
    const still =
      n &&
      (stage === "sent_in"
        ? n.status === "requested"
        : stage === "ready"
          ? n.delivered && n.campaignStatus === "pending_approval"
          : n.campaignStatus === "draft" && Boolean(n.note));
    if (!n || !still) throw new Skip();
    const { DASHBOARD_URL, ALERT_EMAILS, EMAIL_FROM } = this.d.config;
    const link =
      stage === "ready"
        ? `${DASHBOARD_URL}/w/${n.orgSlug}/campaigns/${n.campaignId}`
        : `${DASHBOARD_URL}/studio/newsletters`;
    for (const to of stage === "ready" ? n.owners : ALERT_EMAILS.length ? ALERT_EMAILS : n.studio)
      await this.d.email.send({
        ...newsletterEmail(stage, n, to, link, EMAIL_FROM),
        idempotencyKey: `newsletter:${job.id}:${to}`,
      });
  }

  /** Fills in a draft expense from its receipt. Whatever happens, a person checks it. */
  private async readReceipt(id: string) {
    const r = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: { key: string; type: string } | null;
          }>`SELECT app.receipt_for_job(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!r) throw new Skip();
    let facts: ReceiptFacts | null = null;
    try {
      const file = await this.d.storage?.getObject(r.key);
      if (file && this.d.receipts)
        facts = await this.d.receipts.read({ body: file.body, contentType: r.type });
    } catch (e) {
      // Not worth holding anyone up: they type it in, as they would without this.
      this.d.log?.("receipt reading failed", { error: e instanceof Error ? e.message : String(e) });
    }
    await this.tx((tx) =>
      sql`SELECT app.record_receipt(${id}::uuid, ${facts ? JSON.stringify(facts) : null}::jsonb)`.execute(
        tx,
      ),
    );
  }

  /** An order: the studio hears it was asked for; the owners hear it has a price. */
  private async order(job: Job) {
    const id = String(job.payload.orderId);
    const o = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: OrderDetails | null;
          }>`SELECT app.order_details(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    const asked = job.kind === "order.requested";
    // Answered, cancelled or priced again since: that email isn't true any more.
    if (!o || o.status !== (asked ? "requested" : "priced")) throw new Skip();
    if (!asked && o.priceCents !== job.payload.priceCents) throw new Skip();
    const { DASHBOARD_URL, ALERT_EMAILS, EMAIL_FROM } = this.d.config;
    const link = asked
      ? `${DASHBOARD_URL}/studio/orders`
      : `${DASHBOARD_URL}/w/${o.orgSlug}/orders`;
    for (const to of asked ? (ALERT_EMAILS.length ? ALERT_EMAILS : o.studio) : o.owners)
      await this.d.email.send({
        ...orderEmail(asked ? "requested" : "priced", o, to, link, EMAIL_FROM),
        idempotencyKey: `order:${job.id}:${to}`,
      });
  }

  /** Tells the owners how much of a prepaid block or a retainer's month is used. */
  private async hoursAlert(job: Job) {
    if (!job.org_id) throw new Skip();
    const o = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: { orgName: string; orgSlug: string; owners: string[] } | null;
          }>`SELECT app.org_owner_contacts(${job.org_id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!o) throw new Skip();
    const p = job.payload as {
      name: string;
      percent: number;
      usedMinutes: number;
      totalMinutes: number;
    };
    const link = `${this.d.config.DASHBOARD_URL}/w/${o.orgSlug}/billing`;
    for (const to of o.owners)
      await this.d.email.send({
        ...hoursAlertEmail({ ...p, to, orgName: o.orgName }, link, this.d.config.EMAIL_FROM),
        idempotencyKey: `hours-alert:${job.id}:${to}`,
      });
  }

  /** A payment was disputed, or the bank decided: the owners and the studio hear about it. */
  private async dispute(paymentId: string, stage: string) {
    const d = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: DisputeDetails | null;
          }>`SELECT app.dispute_details(${paymentId}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    // Decided already: that email says what matters.
    if (!d || d.status !== stage) throw new Skip();
    const dash = this.d.config.DASHBOARD_URL;
    const studio = this.d.config.ALERT_EMAILS.length ? this.d.config.ALERT_EMAILS : d.studio;
    // A disputed plan payment is the studio's to answer, not the client's.
    const owners = d.purpose === "billing" ? [] : d.owners;
    const links = new Map<string, string>();
    for (const to of studio) links.set(to, `${dash}/studio/orgs/${d.orgSlug}`);
    for (const to of owners)
      links.set(
        to,
        d.purpose === "donation"
          ? `${dash}/w/${d.orgSlug}/donations`
          : `${dash}/w/${d.orgSlug}/invoices/${d.targetId}`,
      );
    for (const [to, link] of links)
      await this.d.email.send({
        ...disputeEmail(d, to, link, this.d.config.EMAIL_FROM),
        idempotencyKey: `dispute:${paymentId}:${stage}:${to}`,
      });
  }

  /** The organization disconnected its payment account: nobody can pay on a page opened before. */
  private async closePayments(job: Job) {
    const p = this.d.payments;
    const { provider, account } = job.payload as { provider: string; account: string };
    if (!p || !job.org_id || p.name !== provider) throw new Skip();
    const open = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: { kind: "payment" | "monthly"; ref: string }[];
          }>`SELECT app.payments_to_close(${job.org_id}::uuid, ${provider}) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    let failed: unknown;
    for (const x of open) {
      try {
        // Paid a moment ago: its own webhook records it. With no access to the account any
        // more, the page closes by itself within a day; we stop offering it now.
        if ((await p.closePaymentLink(x.ref, account)) === "finished") continue;
        // A monthly gift nobody started is never shown: nothing to record.
        if (x.kind === "payment")
          await this.tx((tx) =>
            sql`SELECT app.record_payment(${provider}, ${x.ref}, 'failed', NULL)`.execute(tx),
          );
      } catch (err) {
        failed = err;
      }
    }
    // Try the rest again later.
    if (failed) throw failed;
  }

  /** A receipt once a payment or gift succeeds. */
  private async receipt(purpose: string, id: string) {
    const from = this.d.config.EMAIL_FROM;
    if (purpose === "donation") {
      const d = await this.details<
        DonationReceipt & { sent: boolean; email: string | null; orgSlug: string }
      >("donation", id);
      if (!d || d.sent || !d.email || !d.receiptNumber) throw new Skip();
      await this.d.email.send({
        ...donationReceipt({ ...d, email: d.email }, fromFor(from, d.orgName)),
        idempotencyKey: `receipt:donation:${id}`,
      });
      await this.tx((tx) => sql`SELECT app.mark_receipt_sent(${id}::uuid)`.execute(tx));
      return;
    }
    if (purpose === "invoice") {
      const i = await this.details<{
        email: string | null;
        name: string;
        number: string;
        title: string;
        totalCents: number;
        status: string;
        orgName: string;
        orgSlug: string;
        minor: boolean;
      }>("invoice", id);
      if (!i || i.status !== "paid" || !i.email || i.minor) throw new Skip();
      const link = invoiceUrl(
        this.d.domains.base(i.orgSlug),
        i.orgSlug,
        invoiceToken(this.d.config.AUTH_SECRET, id),
      );
      await this.d.email.send({
        ...invoicePaidReceipt({ ...i, email: i.email }, link, fromFor(from, i.orgName)),
        idempotencyKey: `receipt:invoice:${id}`,
      });
      return;
    }
    if (purpose === "billing") {
      const b = await this.details<{
        number: string;
        totalCents: number;
        dueOn: string;
        status: string;
        orgName: string;
        orgSlug: string;
        owners: string[];
      }>("billing", id);
      if (!b || b.status !== "paid") throw new Skip();
      const link = `${this.d.config.DASHBOARD_URL}/w/${b.orgSlug}/billing`;
      for (const to of b.owners)
        await this.d.email.send({
          ...billingEmail("paid", { ...b, to }, link, from),
          idempotencyKey: `receipt:billing:${id}:${to}`,
        });
      return;
    }
    throw new Skip();
  }

  /**
   * Drafts roadmap items for the studio to review. Only answers, profile
   * choices and counts are sent; items that cite nothing real are dropped.
   */
  private async roadmapDraft(job: Job) {
    const drafter = this.d.roadmap;
    if (!drafter) throw new Skip();
    const leadId = typeof job.payload.leadId === "string" ? job.payload.leadId : null;
    const orgId = typeof job.payload.orgId === "string" ? job.payload.orgId : null;
    const used = await this.tx(
      async (tx) =>
        (await sql<{ n: number }>`SELECT app.roadmap_drafts_today() AS n`.execute(tx)).rows[0]!.n,
    );
    if (used >= this.d.config.ROADMAP_DAILY_LIMIT) {
      this.d.log?.("roadmap draft skipped: daily limit reached", { id: job.id });
      throw new Skip();
    }
    const inputs = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: RoadmapInputs | null;
          }>`SELECT app.roadmap_inputs(${leadId}::uuid, ${orgId}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!inputs?.diagnostic) throw new Skip();
    const input = buildDraftInput(inputs);
    let draft;
    try {
      draft = await drafter.draft(input);
    } catch (e) {
      if (e instanceof DraftRefusedError) {
        this.d.log?.("roadmap draft declined by the model", { id: job.id, category: e.category });
        throw new Skip();
      }
      throw e;
    }
    const items = groundDraft(input, draft);
    if (!items.length) throw new Error("The draft had no items backed by data.");
    await this.tx((tx) =>
      sql`SELECT app.save_roadmap_drafts(${leadId}::uuid, ${orgId}::uuid, ${inputs.diagnostic!.id}::uuid,
            ${JSON.stringify(items)}::jsonb, ${draft.model})`.execute(tx),
    );
  }

  /**
   * Drafts one grant or bid answer from the organization's vault. Statements
   * that cite nothing real, or use numbers their sources don't hold, are
   * dropped. A person approves the answer before it leaves draft.
   */
  private async responseDraft(responseId: string) {
    const drafter = this.d.responses;
    const save = (statements: unknown[] | null, model: string, note: string) =>
      this.tx((tx) =>
        sql`SELECT app.save_response_draft(${responseId}::uuid,
              ${statements ? JSON.stringify(statements) : null}::jsonb, ${model}, ${note})`.execute(
          tx,
        ),
      );
    if (!drafter) {
      await save(null, "", "Drafting is off. Write this answer from the vault by hand.");
      throw new Skip();
    }
    const input = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: ResponseDraftInput | null;
          }>`SELECT app.response_inputs(${responseId}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!input) throw new Skip(); // approved or removed meanwhile
    if (!input.evidence.length) {
      await save(null, "", "Your vault is empty. Add evidence first, then ask again.");
      throw new Skip();
    }
    let draft;
    try {
      draft = await drafter.draft(input);
    } catch (e) {
      if (e instanceof DraftRefusedError) {
        await save(
          null,
          "",
          "The drafter couldn't write this one. Write it by hand from the vault.",
        );
        throw new Skip();
      }
      throw e;
    }
    const grounded = groundAnswer(input, draft);
    if (!grounded.statements.length) {
      await save(
        null,
        grounded.model,
        grounded.note || "Nothing in the vault backs an answer to this question yet.",
      );
      return;
    }
    await save(grounded.statements, grounded.model, grounded.note);
  }

  /** Once a day: recount figures, and tell owners and managers what is about to expire. */
  private async proofDaily(orgId: string) {
    const r = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: {
              org?: { name: string; slug: string };
              soon: { title: string; expiresOn: string }[];
              expired: { title: string; expiresOn: string }[];
              people: { email: string; name: string }[];
            };
          }>`SELECT app.proof_room_daily(${orgId}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!r.org || !r.people.length || !(await this.hasModule(orgId, "proof_room_vault"))) return;
    const day = (d: string) =>
      new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      });
    const lines = [
      ...r.expired.map((e) => `- ${e.title}: expired ${day(e.expiresOn)}`),
      ...r.soon.map((e) => `- ${e.title}: expires ${day(e.expiresOn)}`),
    ];
    const link = `${this.d.config.DASHBOARD_URL}/w/${r.org.slug}/proof`;
    for (const p of r.people) {
      await this.d.email.send({
        to: p.email,
        from: this.d.config.EMAIL_FROM,
        subject: r.expired.length
          ? `Expired in your Proof Room: ${r.expired[0]!.title}`
          : `Coming up for renewal: ${r.soon[0]!.title}`,
        text: [
          `Hi ${p.name.split(" ")[0] || "there"},`,
          "",
          `These items in ${r.org.name}'s Proof Room need renewing:`,
          "",
          ...lines,
          "",
          "Funders and buyers usually ask for current copies. Upload the new one and update the date here:",
          link,
        ].join("\n"),
        tags: { kind: "proof_expiry", org: orgId },
      });
    }
  }

  private hasModule(orgId: string, key: string) {
    return this.tx(
      async (tx) =>
        (
          await sql<{ on: boolean }>`SELECT app.has_module(${orgId}::uuid, ${key}) AS on`.execute(
            tx,
          )
        ).rows[0]!.on,
    );
  }

  private appointment(id: string) {
    return this.tx(
      async (tx) =>
        (
          await sql<{
            r: AppointmentJson | null;
          }>`SELECT app.job_appointment(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
  }

  private async reminder(job: Job) {
    const a = await this.appointment(String(job.payload.appointmentId));
    // Moved or cancelled since this was queued: a newer reminder (or none) applies.
    if (
      !a ||
      a.status !== "booked" ||
      new Date(a.startsAt).getTime() !== new Date(String(job.payload.startsAt)).getTime()
    )
      throw new Skip();
    if (!(await this.hasModule(a.org.id, "reminders"))) throw new Skip();
    const token = openManageToken(this.d.encryptor, "appointment", a.manageTokenEnc);
    const msg = appointmentEmail("reminder", a, {
      from: this.d.config.EMAIL_FROM,
      manage: manageUrl(this.d.domains.base(a.org.slug), a.org.slug, "appointment", token),
      minutesBefore: Number(job.payload.minutesBefore),
    });
    if (msg) await this.d.email.send({ ...msg, from: this.d.config.EMAIL_FROM });
    // And by text, for people who agreed to texts, when the recipe sends them.
    const minutes = Number(job.payload.minutesBefore);
    const on = await this.tx(
      async (tx) =>
        (
          await sql<{ on: boolean }>`SELECT app.reminder_texts_on(${a.org.id}::uuid) AS on`.execute(
            tx,
          )
        ).rows[0]!.on,
    );
    if (!on) return;
    const startsAt = new Date(a.startsAt);
    await this.tx((tx) =>
      sql`SELECT app.queue_sms(${a.org.id}::uuid, ${a.contact.id}::uuid, 'reminder',
            ${reminderText(a, minutes, manageUrl(this.d.domains.base(a.org.slug), a.org.slug, "appointment", token))},
            now(), ${new Date(startsAt.getTime() - 15 * 60_000)}::timestamptz,
            ${`reminder-text:${a.id}:${minutes}:${Math.floor(startsAt.getTime() / 1000)}`})`.execute(
        tx,
      ),
    );
  }

  // --- Texting ------------------------------------------------------------------

  /** Sends one queued text, checking consent and quiet hours again first. */
  private async sendText(id: string) {
    const j = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: {
              action: "send" | "wait" | "drop";
              at?: string;
              to?: string;
              from?: string;
              body?: string;
              messagingServiceRef?: string | null;
            };
          }>`SELECT app.sms_for_job(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (j.action === "drop") throw new Skip();
    if (j.action === "wait") {
      await this.tx((tx) =>
        sql`SELECT app.enqueue_job('sms.send', NULL, ${JSON.stringify({ smsId: id })}::jsonb,
              ${j.at!}::timestamptz, ${`sms:${id}:${j.at}`})`.execute(tx),
      );
      throw new Skip();
    }
    if (!this.d.sms) throw new Error("Texting is not configured.");
    let ref: string | null = null;
    let segments = 1;
    let error: string | null = null;
    try {
      const sent = await this.d.sms.send({
        to: j.to!,
        from: j.from!,
        body: j.body!,
        messagingServiceRef: j.messagingServiceRef ?? null,
        ...(this.d.config.API_PUBLIC_URL
          ? {
              statusCallback: `${this.d.config.API_PUBLIC_URL.replace(/\/$/, "")}/api/webhooks/sms`,
            }
          : {}),
      });
      ref = sent.id;
      segments = sent.segments;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    await this.tx((tx) =>
      sql`SELECT app.record_sms_send(${id}::uuid, ${ref}, ${segments}, ${error})`.execute(tx),
    );
  }

  /** Asks the provider what recent texts cost, for billing at cost plus 20%. */
  private async priceTexts() {
    if (!this.d.sms) return;
    const rows = await this.tx(
      async (tx) =>
        (
          await sql<{
            id: string;
            provider_ref: string;
          }>`SELECT * FROM app.unpriced_sms(25)`.execute(tx)
        ).rows,
    );
    for (const r of rows) {
      const cents = await this.d.sms.price(r.provider_ref);
      if (cents === null) continue;
      await this.tx((tx) => sql`SELECT app.record_sms_price(${r.id}::uuid, ${cents})`.execute(tx));
    }
  }

  // --- Automation recipes -------------------------------------------------------

  private async emailRecipe(key: "inquiry_follow_up" | "case_feedback", ref: string) {
    const r = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: { sent: boolean; reason?: string };
          }>`SELECT app.run_email_recipe(${key}, ${ref}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!r.sent) throw new Skip();
  }

  private async registrationText(id: string) {
    const r = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: {
              orgId: string;
              contactId: string;
              event: { title: string; startsAt: string; timezone: string; orgName: string };
            } | null;
          }>`SELECT app.registration_text(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!r) throw new Skip();
    await this.tx((tx) =>
      sql`SELECT app.queue_sms(${r.orgId}::uuid, ${r.contactId}::uuid, 'confirmation',
            ${registrationText(r.event)}, now(), ${r.event.startsAt}::timestamptz,
            ${`registration-text:${id}`})`.execute(tx),
    );
  }

  // --- Monthly report -----------------------------------------------------------

  private async report(orgId: string, month: string) {
    const r = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: {
              id: string;
              emailed: boolean;
              data: ReportData;
              orgSlug: string;
              owners: string[];
            };
          }>`SELECT app.build_report(${orgId}::uuid, ${month}::date) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (r.emailed) return;
    const link = `${this.d.config.DASHBOARD_URL}/w/${r.orgSlug}/reports/${r.data.month.slice(0, 7)}`;
    for (const to of r.owners)
      await this.d.email.send({
        ...reportEmail(r.data, to, link, this.d.config.EMAIL_FROM),
        idempotencyKey: `report:${r.id}:${to}`,
      });
    await this.tx((tx) => sql`SELECT app.mark_report_emailed(${r.id}::uuid)`.execute(tx));
  }

  private async promoted(id: string) {
    const r = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: RegistrationJson | null;
          }>`SELECT app.job_registration(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!r || r.status !== "confirmed") throw new Skip();
    const token = openManageToken(this.d.encryptor, "registration", r.manageTokenEnc);
    const msg = registrationEmail("promoted", r, {
      from: this.d.config.EMAIL_FROM,
      manage: manageUrl(this.d.domains.base(r.org.slug), r.org.slug, "registration", token),
    });
    if (msg) await this.d.email.send({ ...msg, from: this.d.config.EMAIL_FROM });
  }

  // --- Campaigns and messages ---------------------------------------------------

  /** Sends one email, waiting once and trying again if the provider says slow down. */
  private async sendPaced(msg: Parameters<EmailProvider["send"]>[0]) {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    if (this.d.config.EMAIL_SEND_INTERVAL_MS) await wait(this.d.config.EMAIL_SEND_INTERVAL_MS);
    try {
      return await this.d.email.send(msg);
    } catch (e) {
      if (e instanceof EmailError && e.status === 429) {
        await wait(1500);
        return this.d.email.send(msg);
      }
      throw e;
    }
  }

  /**
   * Fixes the audience, then sends in batches until none are left. Each batch
   * re-checks consent and suppressions in the database. If the worker dies, the
   * job and any half-sent batch are taken again; the provider's idempotency key
   * (the send id) keeps anyone from getting the email twice.
   */
  private async campaign(id: string) {
    const start = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: { go: boolean; status: string };
          }>`SELECT app.start_campaign(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!start.go) throw new Skip();
    const c = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: {
              id: string;
              orgSlug: string;
              orgName: string;
              subject: string;
              preheader: string;
              blocks: EmailBlock[];
              email: EmailSettings;
              newsletter: { html: string; plain: string } | null;
            };
          }>`SELECT app.campaign_for_job(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    const from = fromFor(this.d.config.EMAIL_FROM, c.email.from_name || c.orgName);
    for (;;) {
      const batch = await this.tx(
        async (tx) =>
          (
            await sql<{
              send_id: string;
              email: string;
              first_name: string;
              last_name: string;
              unsubscribe_token: string;
            }>`SELECT * FROM app.claim_campaign_sends(${id}::uuid, 50)`.execute(tx)
          ).rows,
      );
      if (!batch.length) break;
      for (const r of batch) {
        const links = unsubscribeLinks(
          this.d.domains.base(c.orgSlug),
          c.orgSlug,
          r.unsubscribe_token,
        );
        const common = {
          subject: c.subject,
          preheader: c.preheader,
          vars: { first_name: r.first_name, last_name: r.last_name },
          orgName: c.orgName,
          unsubscribeUrl: links.page,
        };
        const out = c.newsletter
          ? renderNewsletter({
              ...common,
              ...c.newsletter,
              mailingAddress: c.email.mailing_address ?? "",
            })
          : renderEmail({
              ...common,
              blocks: c.blocks,
              mailingAddress: c.email.mailing_address,
              reason: `You're getting this because you joined the ${c.orgName} email list.`,
            });
        let providerId: string | null = null;
        let error: string | null = null;
        try {
          providerId = (
            await this.sendPaced({
              to: r.email,
              from,
              replyTo: c.email.reply_to ?? undefined,
              subject: out.subject,
              text: out.text,
              html: out.html,
              headers: {
                "List-Unsubscribe": `<${links.oneClick}>`,
                "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
              },
              tags: { kind: "campaign", campaign: c.id },
              idempotencyKey: `campaign-send-${r.send_id}`,
            })
          ).id;
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
          this.d.log?.("campaign email failed", { campaign: id, error });
        }
        await this.tx((tx) =>
          sql`SELECT app.record_campaign_send(${r.send_id}::uuid, ${providerId}, ${error})`.execute(
            tx,
          ),
        );
      }
    }
    const finished = await this.tx(
      async (tx) =>
        (await sql<{ d: boolean }>`SELECT app.finish_campaign(${id}::uuid) AS d`.execute(tx))
          .rows[0]!.d,
    );
    // Another worker still holds a batch: let this job run again to close it out.
    if (!finished) throw new Error("campaign still has emails in flight");
  }

  private async message(id: string) {
    const m = await this.tx(
      async (tx) =>
        (
          await sql<{
            r: {
              id: string;
              status: string;
              channel: string;
              subject: string | null;
              body: string;
              to: string | null;
              replyKey: string;
              orgName: string;
              email: EmailSettings;
              suppressed: boolean;
              authorName: string | null;
            } | null;
          }>`SELECT app.message_for_job(${id}::uuid) AS r`.execute(tx)
        ).rows[0]!.r,
    );
    if (!m || m.status !== "queued" || m.channel !== "email") throw new Skip();
    const record = (providerId: string | null, error: string | null) =>
      this.tx((tx) =>
        sql`SELECT app.record_message_send(${id}::uuid, ${providerId}, ${error})`.execute(tx),
      );
    if (!m.to || m.suppressed) {
      await record(
        null,
        m.to ? "This address is suppressed after a bounce or complaint." : "No email address.",
      );
      throw new Skip();
    }
    const out = renderMessage({ body: m.body, orgName: m.orgName, authorName: m.authorName });
    let sent: { id: string };
    try {
      sent = await this.d.email.send({
        to: m.to,
        from: fromFor(this.d.config.EMAIL_FROM, m.email.from_name || m.orgName),
        replyTo:
          replyAddress(this.d.config.REPLY_DOMAIN, m.replyKey) ?? m.email.reply_to ?? undefined,
        subject: m.subject || `A message from ${m.orgName}`,
        text: out.text,
        html: out.html,
        tags: { kind: "message" },
        idempotencyKey: `message-${m.id}`,
      });
    } catch (e) {
      // The provider refused it outright (bad address and the like): retrying will not help.
      if (e instanceof EmailError && e.status >= 400 && e.status < 500 && e.status !== 429) {
        await record(null, e.message);
        throw new Skip();
      }
      throw e;
    }
    await record(sent.id, null);
  }

  // --- Calendars --------------------------------------------------------------

  private connection(by: { id: string } | { orgId: string; userId: string }) {
    return this.tx(async (tx) => {
      const r =
        "id" in by
          ? await sql<{
              r: Connection | null;
            }>`SELECT app.job_calendar_connection(${by.id}::uuid, NULL, NULL) AS r`.execute(tx)
          : await sql<{
              r: Connection | null;
            }>`SELECT app.job_calendar_connection(NULL, ${by.orgId}::uuid, ${by.userId}::uuid) AS r`.execute(
              tx,
            );
      return r.rows[0]!.r;
    });
  }

  private provider(c: Connection) {
    const p = this.d.calendars.find((x) => x.name === c.provider);
    if (!p) throw new Error(`The ${c.provider} calendar is not configured on this server.`);
    return p;
  }

  /** Decrypts the tokens, refreshing (and saving) them when they are about to expire. */
  private async tokens(c: Connection, p: CalendarProvider): Promise<CalendarTokens> {
    const ctx = calendarTokenContext(c.orgId, c.userId);
    const raw = JSON.parse(this.d.encryptor.decrypt(c.tokensEnc, ctx)) as {
      accessToken: string;
      refreshToken: string;
      expiresAt: string;
    };
    let t: CalendarTokens = { ...raw, expiresAt: new Date(raw.expiresAt) };
    if (t.expiresAt.getTime() - Date.now() < 120_000) {
      t = await this.guard(c, () => p.refreshTokens(t));
      const enc = this.d.encryptor.encrypt(JSON.stringify(t), ctx);
      await this.tx((tx) =>
        sql`SELECT app.update_calendar_tokens(${c.id}::uuid, ${enc})`.execute(tx),
      );
    }
    return t;
  }

  /** Refused tokens mark the connection for reconnecting and stop retries. */
  private async guard<T>(c: Connection, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof CalendarError && e.needsReconnect) {
        await this.tx((tx) =>
          sql`SELECT app.mark_calendar_error(${c.id}::uuid, ${"Please reconnect your calendar. " + e.message})`.execute(
            tx,
          ),
        );
        throw new Skip();
      }
      throw e;
    }
  }

  private async push(appointmentId: string) {
    const a = await this.appointment(appointmentId);
    if (!a) throw new Skip();
    if (!(await this.hasModule(a.org.id, "calendar_sync"))) throw new Skip();
    const current = await this.connection({ orgId: a.org.id, userId: a.staff.id });
    const setEvent = (conn: string | null, eventId: string | null) =>
      this.tx((tx) =>
        sql`SELECT app.set_appointment_calendar_event(${a.id}::uuid, ${conn}::uuid, ${eventId})`.execute(
          tx,
        ),
      );

    // An entry on a calendar that is no longer this booking's: take it off.
    if (
      a.calendarEventId &&
      a.calendarConnectionId &&
      (a.status !== "booked" || a.calendarConnectionId !== current?.id)
    ) {
      const old = await this.connection({ id: a.calendarConnectionId });
      if (old) {
        const p = this.provider(old);
        const t = await this.tokens(old, p);
        await this.guard(old, () => p.deleteEvent(t, a.calendarEventId!));
      }
      await setEvent(null, null);
      a.calendarEventId = null;
    }
    if (a.status !== "booked" || !current) return;

    const p = this.provider(current);
    const t = await this.tokens(current, p);
    const entry = {
      title: `${a.service.name}: ${[a.contact.firstName, a.contact.lastName].filter(Boolean).join(" ")}`,
      description: [a.notes, `Booked through ${a.org.name}.`].filter(Boolean).join("\n\n"),
      start: new Date(a.startsAt),
      end: new Date(a.endsAt),
      timezone: a.timezone,
      location: whereText(a),
    };
    if (a.calendarEventId) {
      try {
        await this.guard(current, () => p.updateEvent(t, a.calendarEventId!, entry));
        return;
      } catch (e) {
        // Deleted on the calendar side: make it again.
        if (!(e instanceof CalendarError && (e.status === 404 || e.status === 410))) throw e;
      }
    }
    const made = await this.guard(current, () => p.createEvent(t, entry));
    await setEvent(current.id, made.id);
  }

  private async sync(connectionId: string) {
    const c = await this.connection({ id: connectionId });
    if (!c) throw new Skip();
    if (!(await this.hasModule(c.orgId, "calendar_sync"))) throw new Skip();
    const p = this.provider(c);
    const t = await this.tokens(c, p);
    const from = new Date(Date.now() - 24 * 3600_000);
    const to = new Date(Date.now() + (c.horizonDays + 1) * 24 * 3600_000);
    const busy = await this.guard(c, () => p.listBusy(t, { from, to }));
    const blocks = busy.map((b) => ({ start: b.start.toISOString(), end: b.end.toISOString() }));
    await this.tx((tx) =>
      sql`SELECT app.replace_busy_blocks(${c.id}::uuid, ${from.toISOString()}::timestamptz,
            ${to.toISOString()}::timestamptz, ${JSON.stringify(blocks)}::jsonb, NULL)`.execute(tx),
    );
  }
}
