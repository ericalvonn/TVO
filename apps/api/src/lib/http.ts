import type { FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { toRuleError } from "@pb/db";
import { PaymentsError } from "@pb/providers";
import { TwoFactorError } from "../auth/two-factor.js";

/** An error the API means to send, with a stable code the UI turns into plain words. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

const MESSAGES: Record<string, string> = {
  not_signed_in: "Please sign in.",
  payments_refused:
    "Our payment processor couldn't do that right now. Please try again, and contact Proof & Batter if it keeps happening.",
  cross_site_request:
    "That request came from another website, so it was refused. Please try again from the dashboard.",
  password_needed: "Create your own password to continue.",
  password_exists:
    "You already have a password. To change it, ask your account manager for a temporary one.",
  own_temp_password: "You can't send one to yourself. Ask another owner, or Proof & Batter.",
  belongs_elsewhere:
    "This person also belongs to another organization, so Proof & Batter has to send it. Please ask us.",
  two_factor_required: "Enter the code from your authenticator app to continue.",
  two_factor_setup_required: "Set up two-factor sign-in to continue.",
  not_allowed: "You don't have access to do that.",
  not_found: "We couldn't find that.",
  already_member: "That person is already part of this organization.",
  last_owner: "Every organization needs at least one owner. Add another owner first.",
  reason_required: "Please give a reason of at least 10 characters.",
  invalid_email: "That email address doesn't look right.",
  invalid_code: "That code didn't work. Check your authenticator app and try again.",
  locked: "Too many tries. Please wait 15 minutes and try again.",
  already_enrolled: "Two-factor sign-in is already set up.",
  not_enrolled: "Two-factor sign-in isn't set up yet.",
  invalid_input: "Some details need fixing.",
  already_exists: "That already exists.",
  org_context_mismatch: "You don't have access to do that.",
  user_disabled: "That account is turned off.",
  too_many_requests: "That's a lot of tries. Please wait a little and try again.",
  module_off: "This isn't part of your plan yet.",
  slot_unavailable: "Sorry, that time was just taken. Please pick another.",
  missing_contact_details: "Please add your name and email so we can confirm.",
  invalid_details: "Some details need fixing.",
  invalid_range: "Pick up to six weeks at a time.",
  not_booked: "This appointment can't be changed any more.",
  already_started: "This has already started, so it can't be changed online.",
  cannot_set_outcome: "You can mark this once the appointment time has passed.",
  not_bookable_staff: "Only owners, managers and staff can take bookings.",
  invalid_reminders: "Reminders can be from 5 minutes to 14 days before.",
  calendar_not_configured: "That calendar isn't set up on this server yet.",
  invalid_state: "That calendar link expired. Please try connecting again.",
  registration_closed: "Registration for this event is closed.",
  event_full: "Sorry, this event is full.",
  already_registered: "That person is already registered for this event.",
  guardian_required: "Please confirm you're the parent or legal guardian.",
  age_out_of_range: "This event is for a different age range.",
  not_registered: "That registration is already cancelled.",
  not_confirmed: "Only confirmed people can be checked in.",
  missing_answer: "Please answer every question.",
  consent_required: "Check the box so we can email you your roadmap.",
  name_required: "Tell us your name.",
  rate_limited: "That's a lot of tries. Please wait a little and try again.",
  drafting_off: "Drafting isn't turned on here. Write the steps by hand.",
  nothing_approved: "Approve at least one step before you send the roadmap.",
  lead_closed: "This lead is closed. Reopen it first.",
  already_converted: "This lead is already an organization.",
  already_approved: "Approved steps can't be deleted. Mark them dismissed instead.",
  type_mismatch: "That organization is a different type from the lead.",
  task_closed: "This step is already finished.",
  already_requested: "You've already asked the studio to handle this.",
  invalid_mode: "Choose Guide me, Assist me or Handle it for me.",
  answer_approved: "This answer is approved. Reopen it to change it.",
  empty_answer: "Write at least one sentence before you approve this answer.",
  uncited_statement: "Every sentence needs a source from your vault before you approve it.",
  unknown_evidence: "That evidence isn't in your vault (or was archived).",
  link_target_not_found: "That page or program wasn't found.",
  account_number: "Leave out card and account numbers. They don't belong here.",
  plan_follows_subscription:
    "This organization's plan follows its subscription. Change the plan on the Billing tab.",
  already_subscribed: "This organization already has a subscription. Change or cancel that one.",
  no_subscription: "This organization has no subscription yet.",
  subscription_not_active: "This subscription is already cancelled.",
  subscription_ended: "This subscription has ended.",
  unknown_plan: "Choose a plan from the list.",
  invalid_founding_rate: "A founding rate needs both a price and an end date.",
  invalid_date: "Choose a date that's today or later.",
  overage_needs_approval:
    "Studio time beyond the plan is billed only when the client approved it in writing.",
  invoice_closed: "This invoice is already paid or void.",
  invoice_not_draft: "This has been sent, so it can't be changed. Void it and make a new one.",
  empty_invoice: "Add at least one line with an amount before you send this.",
  contact_needs_email: "This customer needs an email address before you send this.",
  minor_contact: "Invoices go to an adult. Choose the parent or guardian instead.",
  estimate_closed: "This estimate has already been answered.",
  estimate_not_accepted: "The estimate needs to be accepted before you make the invoice.",
  already_invoiced: "This estimate already has an invoice.",
  invalid_deposit: "A deposit can be up to 90% of the estimate.",
  invalid_amount: "That amount doesn't match what's due.",
  payments_not_set_up: "Online payments aren't set up for this organization yet.",
  cannot_pay_online: "This can't be paid online. The business will tell you how to pay.",
  portal_not_in_plan: "This plan has no portal. Portals start with the Foundation plan.",
  domain_taken: "That address is already used by another organization.",
  domain_exists: "This organization already has an address. Remove it first.",
  domain_ours: "That address belongs to Proof & Batter's own apps.",
  already_connected: "Your payment account is already connected.",
  stop_at_processor:
    "We're no longer connected to the account this gift is charged in. Stop it in your Stripe dashboard.",
  owners_only: "Only the organization's owner can do that.",
  nonprofits_only: "Gifts are for nonprofit organizations.",
  already_stopped: "This monthly gift is already stopped.",
  bad_signature: "That webhook wasn't signed correctly.",
  texting_not_ready:
    "Texting isn't ready yet. The studio is finishing carrier registration for this organization.",
  no_sms_consent: "This person hasn't agreed to get texts, so we can't text them.",
  text_too_long: "Keep texts to 640 characters.",
  brand_not_approved: "The brand has to be approved before the campaign can move on.",
  invalid_phone: "Enter a US mobile number, like (713) 555-0123.",
  number_in_use: "Another organization already texts from that number.",
  minors_are_not_contacted: "We don't text or email children. Contact their parent or guardian.",
  invalid_recipe: "That isn't one of the built-in automations.",
  invalid_settings: "Some settings need fixing.",
  invalid_delay: "Pick a wait from 1 hour to 14 days.",
  note_too_long: "Keep the note to 500 characters.",
  too_many_orders:
    "You have 20 requests waiting for a price. Cancel one you don't need, or wait for us to answer.",
  no_bigger_plan: "You already have our biggest plan. Ask the studio for what you need.",
  unknown_product: "One of those pieces isn't on our price list any more. Please pick again.",
  invalid_quantity: "Tell us what you'd like and how many.",
  order_closed: "This order has already moved on, so that can't be changed.",
  order_not_paid: "Their invoice isn't paid yet. Work starts once it is.",
  price_required: "Enter a price.",
  price_changed: "The price changed since you opened this. Please look again before you approve.",
  already_answered: "This has already been answered.",
  newsletter_sent_in: "This one is already with the studio, so it can't be changed here.",
  newsletter_empty: "Add a few words, a story or a photo first.",
  newsletter_not_ready: "The studio is still working on this newsletter.",
  too_many_files: "That's the most files one newsletter can hold. Remove one first.",
  say_what: "Please say what to change, so the studio knows.",
  website_off: "This website isn't set up for changes from here yet.",
  nothing_changed: "Nothing is different from what's on your website.",
  changes_waiting:
    "There are already a lot of changes waiting. Ask an owner or manager to look first.",
  already_decided: "Someone already decided that one.",
  not_published: "That change isn't on your website.",
  changed_since: "Those spots have changed again since then, so there's nothing to put back.",
  photo_type: "Photos can be JPG, PNG or WebP.",
  receipt_type: "Receipts can be a JPG or PNG photo, or a PDF.",
  receipts_waiting: "Save or remove some of the receipts that are waiting first.",
  group_changed: "Who's in this group just changed. Please check the number and send again.",
  group_too_big: "That's more than 500 people. Ask the studio to help you send it.",
  group_already_texted: "Everyone in this group just got that same text.",
  say_why: "Please say why, so they know what to do next.",
  invalid_registration: "Some registration details need fixing.",
};

/** Codes like missing_required:address carry the field that is missing. */
const PREFIXED: Record<string, (field: string) => string> = {
  missing_required: (f) =>
    ({
      address: "Please tell us where to meet you.",
      participants: "Add at least one child to register.",
      pickup: "Please add who will pick up, with a phone number.",
      participant_name: "Each child needs a first name.",
      age_or_grade: "Each child needs an age or grade.",
      helpContact:
        "Add how people reach you for help. Carriers require it once the campaign is approved.",
      message: "Write the message.",
      subject: "Write a subject.",
    })[f] ?? "Please fill in every required answer.",
};

export function errorHandler(err: unknown, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof ApiError) {
    const issues = (err as ApiError & { issues?: unknown }).issues;
    if (issues)
      return reply
        .status(err.status)
        .send({ error: err.code, message: MESSAGES[err.code] ?? err.message, issues });
    return send(reply, err.status, err.code);
  }
  if (err instanceof TwoFactorError) return send(reply, err.status, err.code);
  if (err instanceof ZodError) {
    return reply.status(422).send({
      error: "invalid_input",
      message: MESSAGES.invalid_input,
      issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const rule = toRuleError(err);
  if (rule) return send(reply, rule.status, rule.message);
  // The processor's reason goes to our log; people get plain words.
  if (err instanceof PaymentsError) {
    req.log.error(err, `Payment processor: ${err.message}`);
    return send(reply, 502, "payments_refused");
  }
  const status = (err as { statusCode?: number }).statusCode;
  if (status && status >= 400 && status < 500)
    return reply
      .status(status)
      .send({ error: "bad_request", message: "That request couldn't be read." });
  req.log.error(err);
  return reply.status(500).send({
    error: "server_error",
    message: "Something went wrong on our side. Please try again.",
  });
}

function send(reply: FastifyReply, status: number, code: string) {
  const [base = code, field] = code.split(":");
  const message =
    MESSAGES[code] ?? (field && PREFIXED[base] ? PREFIXED[base](field) : "Something went wrong.");
  return reply
    .status(status)
    .send(field ? { error: base, field, message } : { error: code, message });
}
