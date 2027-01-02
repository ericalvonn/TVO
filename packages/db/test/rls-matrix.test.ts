/**
 * Cross-organization matrix. Every persona of organization A tries to read and
 * write organization B's rows, with A in context and with B forged into
 * context. All of it must fail. Later phases add their tables to TABLES.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

const A_PERSONAS = {
  owner: P.owner,
  manager: P.manager,
  staff: P.staff,
  volunteer: P.volunteer,
  member: P.member,
} as const;

/** Reads of organization B's rows, by table. `$1` is B's org id. */
const B_READS: Record<string, string> = {
  test_client_records: "SELECT * FROM test_client_records WHERE org_id = $1",
  memberships: "SELECT * FROM memberships WHERE org_id = $1",
  audit_log: "SELECT * FROM audit_log WHERE org_id = $1",
  support_sessions: "SELECT * FROM support_sessions WHERE org_id = $1",
  organizations: "SELECT * FROM organizations WHERE id = $1",
  users: "SELECT u.* FROM users u WHERE u.email = 'bea.owner@crumbandcopper.example.com'",
  // Phase 1
  operating_profiles: "SELECT * FROM operating_profiles WHERE org_id = $1",
  contacts: "SELECT * FROM contacts WHERE org_id = $1",
  contact_relationships: "SELECT * FROM contact_relationships WHERE org_id = $1",
  tags: "SELECT * FROM tags WHERE org_id = $1",
  contact_tags: "SELECT * FROM contact_tags WHERE org_id = $1",
  custom_fields: "SELECT * FROM custom_fields WHERE org_id = $1",
  saved_segments: "SELECT * FROM saved_segments WHERE org_id = $1",
  pipelines: "SELECT * FROM pipelines WHERE org_id = $1",
  stages: "SELECT * FROM stages WHERE org_id = $1",
  items: "SELECT * FROM items WHERE org_id = $1",
  activities: "SELECT * FROM activities WHERE org_id = $1",
  forms: "SELECT * FROM forms WHERE org_id = $1",
  form_fields: "SELECT * FROM form_fields WHERE org_id = $1",
  submissions: "SELECT * FROM submissions WHERE org_id = $1",
  files: "SELECT * FROM files WHERE org_id = $1",
  service_requests: "SELECT * FROM service_requests WHERE org_id = $1",
  studio_time_entries: "SELECT * FROM studio_time_entries WHERE org_id = $1",
  form_rate_limits: "SELECT * FROM form_rate_limits",
  // Phase 3
  consents: "SELECT * FROM consents WHERE org_id = $1",
  email_suppressions: "SELECT * FROM email_suppressions WHERE org_id = $1",
  email_events: "SELECT * FROM email_events WHERE org_id = $1",
  templates: "SELECT * FROM templates WHERE org_id = $1",
  campaigns: "SELECT * FROM campaigns WHERE org_id = $1",
  campaign_sends: "SELECT * FROM campaign_sends WHERE org_id = $1",
  message_threads: "SELECT * FROM message_threads WHERE org_id = $1",
  messages: "SELECT * FROM messages WHERE org_id = $1",
  "B's audience": 'SELECT app.audience_summary($1, \'{"kind":"all"}\') AS r',
  // Phase 4
  diagnostics: "SELECT * FROM diagnostics WHERE org_id = $1",
  roadmap_items: "SELECT * FROM roadmap_items WHERE org_id = $1",
  tasks: "SELECT * FROM tasks WHERE org_id = $1",
  leads: "SELECT * FROM leads",
  "B's roadmap inputs": "SELECT app.roadmap_inputs(NULL, $1) AS r",
  "B's draft state":
    "SELECT app.roadmap_draft_state(NULL, $1) AS r WHERE app.roadmap_draft_state(NULL, $1) IS NOT NULL",
  // Phase 5
  evidence_items: "SELECT * FROM evidence_items WHERE org_id = $1",
  evidence_links: "SELECT * FROM evidence_links WHERE org_id = $1",
  applications: "SELECT * FROM applications WHERE org_id = $1",
  requirements: "SELECT * FROM requirements WHERE org_id = $1",
  responses: "SELECT * FROM responses WHERE org_id = $1",
  portfolios: "SELECT * FROM portfolios WHERE org_id = $1",
  portfolio_items: "SELECT * FROM portfolio_items WHERE org_id = $1",
  credit_profiles: "SELECT * FROM credit_profiles WHERE org_id = $1",
  tradelines: "SELECT * FROM tradelines WHERE org_id = $1",
  subscriptions: "SELECT * FROM subscriptions WHERE org_id = $1",
  billing_invoices: "SELECT * FROM billing_invoices WHERE org_id = $1",
  billing_invoice_lines: "SELECT * FROM billing_invoice_lines WHERE org_id = $1",
  payment_records: "SELECT * FROM payment_records WHERE org_id = $1",
  processor_accounts: "SELECT * FROM processor_accounts WHERE org_id = $1",
  invoices: "SELECT * FROM invoices WHERE org_id = $1",
  invoice_lines: "SELECT * FROM invoice_lines WHERE org_id = $1",
  payments: "SELECT * FROM payments WHERE org_id = $1",
  donations: "SELECT * FROM donations WHERE org_id = $1",
  recurring_donations: "SELECT * FROM recurring_donations WHERE org_id = $1",
  coupons: "SELECT * FROM coupons WHERE $1::uuid IS NOT NULL",
  "B's money status": "SELECT app.money_status($1) AS s WHERE app.money_status($1) IS NOT NULL",
  // Phase 7
  sms_registrations: "SELECT * FROM sms_registrations WHERE org_id = $1",
  sms_messages: "SELECT * FROM sms_messages WHERE org_id = $1",
  automation_recipes: "SELECT * FROM automation_recipes WHERE org_id = $1",
  report_snapshots: "SELECT * FROM report_snapshots WHERE org_id = $1",
  "B's texting status": "SELECT app.sms_status($1) AS r",
  // Pricing (2026-12-27)
  org_domains: "SELECT * FROM org_domains WHERE org_id = $1",
  studio_orders: "SELECT * FROM studio_orders WHERE org_id = $1",
  calendar_entries: "SELECT * FROM calendar_entries WHERE org_id = $1",
  sites: "SELECT * FROM sites WHERE org_id = $1",
  site_pages: "SELECT * FROM site_pages WHERE org_id = $1",
  site_fields: "SELECT * FROM site_fields WHERE org_id = $1",
  site_changes: "SELECT * FROM site_changes WHERE org_id = $1",
  site_photos: "SELECT * FROM site_photos WHERE org_id = $1",
  newsletters: "SELECT * FROM newsletters WHERE org_id = $1",
  newsletter_files: "SELECT * FROM newsletter_files WHERE org_id = $1",
  money_entries: "SELECT * FROM money_entries WHERE org_id = $1",
  tax_settings: "SELECT * FROM tax_settings WHERE org_id = $1",
  tax_entries: "SELECT * FROM tax_entries WHERE org_id = $1",
  "B's money received": "SELECT * FROM app.money_received($1, 'month')",
  "B's next plan": "SELECT app.next_plan($1) AS p WHERE app.next_plan($1) IS NOT NULL",
  organization_products: "SELECT * FROM organization_products WHERE org_id = $1",
  studio_internal_rates: "SELECT * FROM studio_internal_rates WHERE $1::uuid IS NOT NULL",
  "B's product hours": "SELECT app.product_hours($1, app.today()) AS r",
  "B's add-on modules": "SELECT m FROM unnest(app.product_modules($1)) m",
  "B's text log": "SELECT app.sms_log($1, 10) AS r",
  "B's recipes": "SELECT app.recipes($1) AS r",
  "B's report so far": "SELECT app.report_preview($1) AS r",
  "the studio dashboard": "SELECT app.studio_dashboard() AS r",
  "B's vault by search": "SELECT * FROM app.match_evidence($1, 'wholesale customer accounts', 5)",
  "B's credit progress": "SELECT app.credit_progress($1) AS r",
  "B's answer inputs": "SELECT app.response_inputs(r.id) AS r FROM responses r WHERE r.org_id = $1",
  "B's draft state for an answer":
    "SELECT app.response_draft_state(r.id) AS r FROM responses r WHERE r.org_id = $1",
  "B's expiry notices": "SELECT app.proof_room_daily($1) AS r",
};

/** Writes against organization B. `$1` is B's org id. */
const B_WRITES: Record<string, string> = {
  "insert client record": "INSERT INTO test_client_records (org_id, note) VALUES ($1, 'x')",
  "update client record":
    "UPDATE test_client_records SET note = 'x' WHERE org_id = $1 RETURNING id",
  "delete client record": "DELETE FROM test_client_records WHERE org_id = $1 RETURNING id",
  "update organization": "UPDATE organizations SET name = 'Hijacked' WHERE id = $1 RETURNING id",
  "insert membership":
    "INSERT INTO memberships (org_id, user_id, role) SELECT $1, id, 'owner' FROM users LIMIT 1",
  "update membership": "UPDATE memberships SET role = 'owner' WHERE org_id = $1 RETURNING id",
  "delete membership": "DELETE FROM memberships WHERE org_id = $1 RETURNING id",
  "insert audit entry":
    "INSERT INTO audit_log (org_id, actor_kind, action) VALUES ($1, 'user', 'x.y')",
  "invite into B": "SELECT app.invite_member($1, 'intruder@evil.example', 'Intruder', 'owner')",
  "start support session in B": "SELECT app.start_support_session($1, 'trying to get in to B', 30)",
  // Phase 1
  "insert contact":
    "INSERT INTO contacts (org_id, first_name) VALUES ($1, 'Intruder') RETURNING id",
  "update contact": "UPDATE contacts SET first_name = 'x' WHERE org_id = $1 RETURNING id",
  "delete contact":
    "DELETE FROM contacts WHERE org_id = $1 AND NOT EXISTS (SELECT 1 FROM items WHERE contact_id = contacts.id) RETURNING id",
  "insert tag": "INSERT INTO tags (org_id, name) VALUES ($1, 'x') RETURNING id",
  "tag B's contact":
    "INSERT INTO contact_tags (org_id, contact_id, tag_id) SELECT $1, c.id, t.id FROM contacts c, tags t WHERE c.org_id = $1 AND t.org_id = $1 RETURNING contact_id",
  "insert custom field":
    "INSERT INTO custom_fields (org_id, entity, key, label, field_type) VALUES ($1, 'contact', 'x', 'X', 'text') RETURNING id",
  "insert pipeline":
    "INSERT INTO pipelines (org_id, key, name, kind) VALUES ($1, 'x', 'X', 'case') RETURNING id",
  "rename B's stages": "UPDATE stages SET name = 'x' WHERE org_id = $1 RETURNING id",
  "insert item":
    "INSERT INTO items (org_id, pipeline_id, stage_id, title) SELECT $1, pipeline_id, id, 'x' FROM stages WHERE org_id = $1 LIMIT 1 RETURNING id",
  "update item": "UPDATE items SET title = 'x' WHERE org_id = $1 RETURNING id",
  "move B's item": "UPDATE items SET stage_id = stage_id WHERE org_id = $1 RETURNING id",
  "delete item": "DELETE FROM items WHERE org_id = $1 RETURNING id",
  "note on B's item":
    "INSERT INTO activities (org_id, item_id, kind, body, created_by) SELECT $1, id, 'note', 'x', app.me() FROM items WHERE org_id = $1 LIMIT 1 RETURNING id",
  "share B's notes": "UPDATE activities SET visibility = 'shared' WHERE org_id = $1 RETURNING id",
  "insert form": "INSERT INTO forms (org_id, slug, title) VALUES ($1, 'x', 'X') RETURNING id",
  "edit B's form": "UPDATE forms SET title = 'x' WHERE org_id = $1 RETURNING id",
  "insert submission":
    "INSERT INTO submissions (org_id, form_id, answers) SELECT $1, id, '{}' FROM forms WHERE org_id = $1 RETURNING id",
  "insert file":
    "INSERT INTO files (org_id, storage_key, filename, content_type, size_bytes, uploaded_by) VALUES ($1::uuid, 'orgs/' || $1::uuid::text || '/x', 'x', 'text/plain', 1, app.me()) RETURNING id",
  "write B's profile":
    "INSERT INTO operating_profiles (org_id, answers) VALUES ($1, '{}') ON CONFLICT (org_id) DO UPDATE SET answers = '{}' RETURNING org_id",
  "request studio work for B":
    "INSERT INTO service_requests (org_id, title, requested_by) VALUES ($1, 'x', app.me()) RETURNING id",
  "edit B's service request":
    "UPDATE service_requests SET title = 'x' WHERE org_id = $1 RETURNING id",
  "invite B's contact to the portal":
    "SELECT app.invite_contact_to_portal(id) FROM contacts WHERE email = 'priya@example.com'",
  "merge B's contacts":
    "SELECT app.merge_contacts(a.id, b.id) FROM contacts a, contacts b WHERE a.email = 'priya@example.com' AND b.email = 'cam.customer@crumbandcopper.example.com'",
  "approve B's studio work":
    "SELECT app.approve_service_request(id, 'Intruder') FROM service_requests WHERE org_id = $1",
  "apply a profile to B": "SELECT app.apply_operating_profile($1, '{\"contact\": \"x\"}', '{}')",
  "read B's studio time": "SELECT app.studio_time_summary($1)",
  "log studio time in B": "SELECT app.log_studio_time($1, NULL, 10, current_date, 'x')",
  // Phase 3
  "insert consent for B's contact":
    "INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source) SELECT $1, id, 'email', 'marketing', 'granted', 'x', 'manual' FROM contacts WHERE org_id = $1 RETURNING id",
  "record consent for B's contact":
    "SELECT app.record_consent(id, 'email', 'marketing', 'granted', 'Said yes in person') FROM contacts WHERE email = 'ren.ito@example.com'",
  "lift B's suppressions": "DELETE FROM email_suppressions WHERE org_id = $1 RETURNING id",
  "insert template": "INSERT INTO templates (org_id, name) VALUES ($1, 'x') RETURNING id",
  "edit B's template": "UPDATE templates SET name = 'x' WHERE org_id = $1 RETURNING id",
  "insert campaign": "INSERT INTO campaigns (org_id, name) VALUES ($1, 'x') RETURNING id",
  "edit B's campaign": "UPDATE campaigns SET subject = 'x' WHERE org_id = $1 RETURNING id",
  "submit B's campaign": "SELECT app.submit_campaign(id) FROM campaigns WHERE org_id = $1",
  "approve B's campaign": "SELECT app.approve_campaign(id) FROM campaigns WHERE org_id = $1",
  "cancel B's campaign": "SELECT app.cancel_campaign(id) FROM campaigns WHERE org_id = $1",
  "read B's campaign results":
    "SELECT app.campaign_results(id) FROM campaigns WHERE name = 'January specials'",
  "message B's contact":
    "SELECT app.send_message(id, 'portal', NULL, 'hello') FROM contacts WHERE email = 'cam.customer@crumbandcopper.example.com'",
  "insert message":
    "INSERT INTO messages (org_id, thread_id, direction, channel, body_text, status) SELECT $1, id, 'outbound', 'portal', 'x', 'sent' FROM message_threads WHERE org_id = $1 RETURNING id",
  "set B's email settings":
    "SELECT app.set_email_settings($1, 'Intruder', NULL, '1 Intruder Way, Nowhere TX')",
  "start B's campaign as the worker would":
    "SELECT app.start_campaign(id) FROM campaigns WHERE org_id = $1",
  // Phase 4
  "take B's diagnostic": "SELECT app.submit_org_diagnostic($1, '{}')",
  "insert task for B":
    "INSERT INTO tasks (org_id, title, kind, created_by) VALUES ($1, 'x', 'next_step', app.me()) RETURNING id",
  "edit B's tasks": "UPDATE tasks SET title = 'x' WHERE org_id = $1 RETURNING id",
  "hand B's task to the studio":
    "SELECT app.start_task(t.id, 'handle') FROM tasks t WHERE t.org_id = $1",
  "close B's task": "SELECT app.close_task(t.id, 'done') FROM tasks t WHERE t.org_id = $1",
  "finish B's roadmap item":
    "SELECT app.set_roadmap_status(r.id, 'done') FROM roadmap_items r WHERE r.org_id = $1",
  "approve B's drafts":
    "SELECT app.approve_roadmap_items(array_agg(id)) FROM roadmap_items WHERE org_id = $1 HAVING count(*) > 0",
  "insert roadmap item for B":
    "INSERT INTO roadmap_items (org_id, title, why, drafted_by, created_by) VALUES ($1, 'x', 'y', 'studio', app.me()) RETURNING id",
  "edit B's roadmap": "UPDATE roadmap_items SET title = 'x' WHERE org_id = $1 RETURNING id",
  "ask for a draft for B": "SELECT app.request_roadmap_draft(NULL, $1)",
  // Phase 5
  "insert evidence for B":
    "INSERT INTO evidence_items (org_id, kind, title, created_by) VALUES ($1, 'outcome', 'x', app.me()) RETURNING id",
  "edit B's evidence": "UPDATE evidence_items SET title = 'x' WHERE org_id = $1 RETURNING id",
  "archive B's evidence":
    "UPDATE evidence_items SET archived_at = now() WHERE org_id = $1 RETURNING id",
  "recount B's figures":
    "SELECT app.refresh_evidence($1, NULL) AS n WHERE app.refresh_evidence($1, NULL) > 0",
  "insert application for B":
    "INSERT INTO applications (org_id, title, created_by) VALUES ($1, 'x', app.me()) RETURNING id",
  "edit B's requirements": "UPDATE requirements SET text = 'x' WHERE org_id = $1 RETURNING id",
  "delete B's requirements": "DELETE FROM requirements WHERE org_id = $1 RETURNING id",
  "edit B's answers": "UPDATE responses SET question = 'x' WHERE org_id = $1 RETURNING id",
  "approve B's answers": "SELECT app.approve_response(r.id) FROM responses r WHERE r.org_id = $1",
  "draft B's answers":
    "SELECT app.request_response_draft(r.id) FROM responses r WHERE r.org_id = $1",
  "save a draft over B's answer":
    "SELECT app.save_response_draft(r.id, '[]', 'x', '') FROM responses r WHERE r.org_id = $1",
  "hand B's application to the studio":
    "SELECT app.handle_application(a.id) FROM applications a WHERE a.org_id = $1",
  "insert portfolio for B":
    "INSERT INTO portfolios (org_id, title, created_by) VALUES ($1, 'x', app.me()) RETURNING id",
  "edit B's credit profile": "UPDATE credit_profiles SET paydex = 1 WHERE org_id = $1 RETURNING id",
  "insert tradeline for B":
    "INSERT INTO tradelines (org_id, vendor, created_by) VALUES ($1, 'x', app.me()) RETURNING id",
  "delete B's tradelines": "DELETE FROM tradelines WHERE org_id = $1 RETURNING id",
  "insert invoice for B":
    "INSERT INTO invoices (org_id, contact_id, created_by) SELECT $1, c.id, app.me() FROM contacts c WHERE c.org_id = $1 LIMIT 1 RETURNING id",
  "edit B's invoices": "UPDATE invoices SET memo = 'x' WHERE org_id = $1 RETURNING id",
  "delete B's invoices": "DELETE FROM invoices WHERE org_id = $1 RETURNING id",
  "send B's invoice": "SELECT app.send_invoice(i.id) FROM invoices i WHERE i.org_id = $1",
  "void B's invoice": "SELECT app.void_invoice(i.id) FROM invoices i WHERE i.org_id = $1",
  "accept B's estimate":
    "SELECT app.answer_estimate(i.id, true) FROM invoices i WHERE i.org_id = $1 AND i.kind = 'estimate'",
  "start a payment on B's invoice":
    "SELECT app.add_payment('invoice', i.id, 'memory', 'pay_x', 100, 'u') FROM invoices i WHERE i.org_id = $1",
  "start a payment on B's plan invoice":
    "SELECT app.add_payment('billing', b.id, 'memory', 'pay_y', 100, 'u') FROM billing_invoices b WHERE b.org_id = $1",
  "connect B's payment account":
    "INSERT INTO processor_accounts (org_id, provider, account_ref) VALUES ($1, 'memory', 'acct_x') RETURNING org_id",
  "disconnect B's payment account":
    "UPDATE processor_accounts SET status = 'disconnected' WHERE org_id = $1 RETURNING org_id",
  "record a gift for B":
    'SELECT app.record_offline_gift($1, \'{"name": "x", "amountCents": 500}\')',
  "change B's plan":
    'SELECT app.update_subscription(x.id, \'{"planCode": "partner"}\') FROM subscriptions x WHERE x.org_id = $1',
  // Phase 7
  "register B for texting":
    'SELECT app.set_sms_registration($1, \'{"brandStatus": "approved", "campaignStatus": "approved", "sendingNumber": "+17135550199", "helpContact": "x@example.com"}\')',
  "switch on B's recipes": "SELECT app.set_recipe($1, 'inquiry_follow_up', true, '{}')",
  "insert B's recipe":
    "INSERT INTO automation_recipes (org_id, recipe, enabled) VALUES ($1, 'case_feedback', true) RETURNING org_id",
  "text B's contact":
    "SELECT app.send_message(id, 'sms', NULL, 'hello') FROM contacts WHERE email = 'cam.customer@crumbandcopper.example.com'",
  "queue a text to B's contact":
    "SELECT app.queue_sms($1, c.id, 'reminder', 'x', now(), NULL, NULL) FROM contacts c WHERE c.org_id = $1",
  "insert a text for B":
    "INSERT INTO sms_messages (org_id, direction, purpose, to_number, from_number, body, status) VALUES ($1, 'outbound', 'message', '+17135550123', '+17135550100', 'x', 'queued') RETURNING id",
  "fake a text into B's number":
    "SELECT app.receive_sms('SMfake', '+17135550100', '+17135550142', 'STOP', false)",
  "build B's report": "SELECT app.build_report($1, '2026-01-01')",
  "bill B's texting": "SELECT app.bill_texting()",
  "cancel B's plan":
    "SELECT app.cancel_subscription(x.id, app.today(), '') FROM subscriptions x WHERE x.org_id = $1",
  // Pricing (2026-12-27)
  "propose a product to B": 'SELECT app.propose_product($1, \'{"productCode": "dva"}\')',
  "approve B's proposal":
    "SELECT app.answer_product(p.id, true, '') FROM organization_products p WHERE p.org_id = $1",
  "end B's product":
    "SELECT app.end_product(p.id, app.today(), 'x') FROM organization_products p WHERE p.org_id = $1",
  "log time on B's hours":
    "SELECT app.log_product_time($1, 'va_hours', NULL, 10, app.today(), 'x')",
  "insert a product for B":
    "INSERT INTO organization_products (org_id, product_code) VALUES ($1, 'dva') RETURNING id",
  "add a portal address for B":
    "INSERT INTO org_domains (org_id, hostname) VALUES ($1, 'portal.b.example') RETURNING id",
  "order for B":
    'SELECT app.place_order($1, \'{"kind": "merchandise", "merchType": "shirts", "quantity": 1}\')',
  "price B's order":
    "SELECT app.price_order(o.id, 100, '') FROM studio_orders o WHERE o.org_id = $1",
  "approve B's order":
    "SELECT app.answer_order(o.id, true, 100, '') FROM studio_orders o WHERE o.org_id = $1",
  "set up B's website":
    "INSERT INTO sites (org_id, url, is_on) VALUES ($1, 'https://x.example', true) RETURNING org_id",
  "add a page to B's website":
    "INSERT INTO site_pages (org_id, path, title) VALUES ($1, '/x', 'x') RETURNING id",
  "change B's website":
    'SELECT app.save_site_change(NULL, \'[{"to": {"text": "x"}}]\') WHERE $1::uuid IS NOT NULL',
  "add a photo to B's website":
    "INSERT INTO site_photos (org_id, name, content_type, bytes, storage_key, created_by) VALUES ($1, 'x', 'image/png', 1, 'orgs/' || $1 || '/x', app.current_user_id()) RETURNING id",
  "start B's newsletter": "INSERT INTO newsletters (org_id, issue) VALUES ($1, 'x') RETURNING id",
  "upload B's newsletter":
    "SELECT app.save_newsletter_design($1, NULL, 'x', 'x', '', '<p>x</p>', 'x', '[]', '[]')",
  "add B's expense":
    "INSERT INTO money_entries (org_id, kind, what, amount_cents, on_date) VALUES ($1, 'expense', 'x', 100, '2027-01-04') RETURNING id",
  "set B's tax rates": "INSERT INTO tax_settings (org_id) VALUES ($1) RETURNING org_id",
  "add B's tax payment":
    "INSERT INTO tax_entries (org_id, kind, period, amount_cents, on_date) VALUES ($1, 'paid', '2027-1', 100, '2027-01-04') RETURNING id",
  "add to B's calendar":
    "INSERT INTO calendar_entries (org_id, kind, title, on_date) VALUES ($1, 'other', 'x', '2027-01-04') RETURNING id",
  "insert an order for B":
    "INSERT INTO studio_orders (org_id, kind, title, merch_type, quantity) VALUES ($1, 'merchandise', 'x', 'shirts', 1) RETURNING id",
  "edit B's products":
    "UPDATE organization_products SET price_cents = 0 WHERE org_id = $1 RETURNING id",
};

/** A write "fails" if it errors or touches no rows. */
function denied(o: Awaited<ReturnType<Scenario["as"]>>): boolean {
  return !o.ok || o.rows.length === 0;
}

describe("organization walls: personas of A cannot reach B", () => {
  for (const [label, email] of Object.entries(A_PERSONAS)) {
    for (const context of ["own org in context", "B forged into context"] as const) {
      describe(`${label}, ${context}`, () => {
        for (const [table, query] of Object.entries(B_READS)) {
          it(`cannot read B's ${table}`, async () => {
            await scenario(async (s) => {
              const bId = await s.orgId(B);
              const org = context === "own org in context" ? { org: A } : { orgId: bId };
              const r = await s.as(
                { user: email, ...org },
                query,
                query.includes("$1") ? [bId] : [],
              );
              expect(r.ok ? r.rows : []).toEqual([]);
            });
          });
        }
        for (const [what, query] of Object.entries(B_WRITES)) {
          it(`cannot ${what}`, async () => {
            await scenario(async (s) => {
              const bId = await s.orgId(B);
              const org = context === "own org in context" ? { org: A } : { orgId: bId };
              const r = await s.as({ user: email, ...org }, query, [bId]);
              expect(denied(r)).toBe(true);
              const after = await s.admin("SELECT name FROM organizations WHERE id = $1", [bId]);
              expect(after[0]?.name).toBe("Crumb & Copper Bakery");
            });
          });
        }
      });
    }
  }
});

describe("no identity or no organization means no rows", () => {
  const ALL = [
    "plans",
    "organizations",
    "users",
    "memberships",
    "support_sessions",
    "audit_log",
    "test_client_records",
    "operating_profiles",
    "contacts",
    "contact_relationships",
    "tags",
    "contact_tags",
    "custom_fields",
    "saved_segments",
    "pipelines",
    "stages",
    "items",
    "activities",
    "forms",
    "form_fields",
    "submissions",
    "files",
    "service_requests",
    "studio_time_entries",
    "form_rate_limits",
    "consents",
    "email_suppressions",
    "email_events",
    "templates",
    "campaigns",
    "campaign_sends",
    "message_threads",
    "messages",
    "diagnostic_questions",
    "leads",
    "diagnostics",
    "knowledge_items",
    "roadmap_items",
    "tasks",
    "evidence_items",
    "evidence_links",
    "applications",
    "requirements",
    "responses",
    "portfolios",
    "portfolio_items",
    "credit_profiles",
    "tradelines",
    "coupons",
    "subscriptions",
    "billing_invoices",
    "billing_invoice_lines",
    "payment_records",
    "processor_accounts",
    "invoices",
    "invoice_lines",
    "payments",
    "donations",
    "recurring_donations",
    "sms_registrations",
    "sms_messages",
    "automation_recipes",
    "report_snapshots",
    "system_heartbeats",
    "system_events",
    "products",
    "plan_products",
    "organization_products",
    "studio_internal_rates",
    "org_domains",
    "studio_orders",
    "calendar_entries",
    "sites",
    "site_pages",
    "site_fields",
    "site_changes",
    "site_photos",
    "newsletters",
    "newsletter_files",
    "money_entries",
    "tax_settings",
    "tax_entries",
  ];
  for (const table of ALL) {
    it(`anonymous sees nothing in ${table}`, async () => {
      await scenario(async (s) => {
        const r = await s.as({ user: null, org: A }, `SELECT * FROM ${table}`);
        expect(r.ok ? r.rows : []).toEqual([]);
      });
    });
  }
  it("a workspace user with no org in context sees no client records", async () => {
    await scenario(async (s) => {
      const r = await s.as({ user: P.owner, org: null }, "SELECT * FROM test_client_records");
      expect(r.ok && r.rows).toEqual([]);
    });
  });
  it("a user in no organization sees only themselves", async () => {
    await scenario(async (s) => {
      const users = await s.as<{ email: string }>(
        { user: P.outsider, org: A },
        "SELECT email FROM users",
      );
      expect(users.ok && users.rows.map((u) => u.email)).toEqual([P.outsider]);
      for (const t of ["organizations", "memberships", "test_client_records", "audit_log"]) {
        const r = await s.as({ user: P.outsider, org: A }, `SELECT * FROM ${t}`);
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });
});

describe("same-organization access follows the permission table", () => {
  it("workspace roles read and write their own org's client records", async () => {
    for (const email of [P.owner, P.manager, P.staff, P.volunteer]) {
      await scenario(async (s) => {
        const aId = await s.orgId(A);
        const read = await s.as({ user: email, org: A }, "SELECT * FROM test_client_records");
        expect(read.ok && read.rows.length).toBe(1);
        const write = await s.as(
          { user: email, org: A },
          "INSERT INTO test_client_records (org_id, note) VALUES ($1, 'mine') RETURNING id",
          [aId],
        );
        expect(write.ok).toBe(true);
      });
    }
  });

  it("portal members do not see workspace client records", async () => {
    await scenario(async (s) => {
      const r = await s.as({ user: P.member, org: A }, "SELECT * FROM test_client_records");
      expect(r.ok && r.rows).toEqual([]);
    });
  });

  it("owners and managers see every membership; others see only their own", async () => {
    await scenario(async (s) => {
      for (const email of [P.owner, P.manager]) {
        const r = await s.as({ user: email, org: A }, "SELECT * FROM memberships");
        expect(r.ok && r.rows.length).toBe(5);
      }
      for (const email of [P.staff, P.volunteer, P.member]) {
        const r = await s.as<{ user_id: string }>(
          { user: email, org: A },
          "SELECT * FROM memberships",
        );
        expect(r.ok && r.rows.length).toBe(1);
        expect(r.ok && r.rows[0]?.user_id).toBe(await s.userId(email));
      }
    });
  });

  it("only owners read their org's audit log", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      await s.as(
        { user: P.owner, org: A },
        "SELECT app.write_audit($1, 'test.event', NULL, NULL, NULL, '{}')",
        [aId],
      );
      const owner = await s.as(
        { user: P.owner, org: A },
        "SELECT * FROM audit_log WHERE org_id = $1 AND action = 'test.event'",
        [aId],
      );
      expect(owner.ok && owner.rows.length).toBe(1);
      for (const email of [P.manager, P.staff, P.volunteer, P.member]) {
        const r = await s.as({ user: email, org: A }, "SELECT * FROM audit_log");
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });

  it("an organization's owner cannot change its plan or modules", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const r = await s.as(
        { user: P.owner, org: A },
        "UPDATE organizations SET plan_code = 'partner' WHERE id = $1 RETURNING id",
        [aId],
      );
      expect(denied(r)).toBe(true);
    });
  });
});

describe("studio admins", () => {
  it("see every organization and membership (platform administration)", async () => {
    await scenario(async (s) => {
      const orgs = await s.as({ user: P.studio, org: null }, "SELECT * FROM organizations");
      expect(orgs.ok && orgs.rows.length).toBe(5);
      const m = await s.as({ user: P.studio, org: null }, "SELECT * FROM memberships");
      expect(m.ok && m.rows.length).toBeGreaterThan(10);
    });
  });

  it("cannot open client records without a support session", async () => {
    await scenario(async (s) => {
      const r = await s.as({ user: P.studio, org: A }, "SELECT * FROM test_client_records");
      expect(r.ok && r.rows).toEqual([]);
    });
  });

  it("can open client records inside an active support session, for that org only", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const bId = await s.orgId(B);
      const start = await s.as(
        { user: P.studio, org: A },
        "SELECT app.start_support_session($1, 'Helping fix an import problem', 30)",
        [aId],
      );
      expect(start.ok).toBe(true);
      const inA = await s.as<{ org_id: string }>(
        { user: P.studio, org: A },
        "SELECT * FROM test_client_records",
      );
      expect(inA.ok && inA.rows.map((r) => r.org_id)).toEqual([aId]);
      const forged = await s.as(
        { user: P.studio, orgId: bId },
        "SELECT * FROM test_client_records",
      );
      expect(forged.ok && forged.rows).toEqual([]);
      const otherAdmin = await s.as(
        { user: P.studio2, org: A },
        "SELECT * FROM test_client_records",
      );
      expect(otherAdmin.ok && otherAdmin.rows).toEqual([]);
    });
  });

  it("lose access when the session expires or ends", async () => {
    await scenario(async (s) => {
      const aId = await s.orgId(A);
      const start = await s.as<{ id: string }>(
        { user: P.studio, org: A },
        "SELECT app.start_support_session($1, 'Helping fix an import problem', 30) AS id",
        [aId],
      );
      const id = start.ok ? start.rows[0]!.id : "";
      await s.admin(
        "UPDATE support_sessions SET started_at = now() - interval '2 hours', expires_at = now() - interval '1 minute' WHERE id = $1",
        [id],
      );
      const expired = await s.as({ user: P.studio, org: A }, "SELECT * FROM test_client_records");
      expect(expired.ok && expired.rows).toEqual([]);

      const again = await s.as<{ id: string }>(
        { user: P.studio, org: A },
        "SELECT app.start_support_session($1, 'Second look at the import', 30) AS id",
        [aId],
      );
      const id2 = again.ok ? again.rows[0]!.id : "";
      await s.as({ user: P.studio, org: A }, "SELECT app.end_support_session($1)", [id2]);
      const ended = await s.as({ user: P.studio, org: A }, "SELECT * FROM test_client_records");
      expect(ended.ok && ended.rows).toEqual([]);
    });
  });

  it("a disabled studio admin loses everything", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE users SET disabled_at = now() WHERE email = $1", [P.studio2]);
      const r = await s.as({ user: P.studio2, org: null }, "SELECT * FROM organizations");
      expect(r.ok && r.rows).toEqual([]);
    });
  });
});

describe("losing a membership or an account closes the wall", () => {
  it("a removed member sees nothing of the org", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE memberships SET status = 'removed' WHERE user_id = $1", [
        await s.userId(P.staff),
      ]);
      for (const t of ["organizations", "test_client_records"]) {
        const r = await s.as({ user: P.staff, org: A }, `SELECT * FROM ${t}`);
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });

  it("a disabled user sees nothing of the org", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE users SET disabled_at = now() WHERE email = $1", [P.manager]);
      for (const t of ["organizations", "test_client_records", "memberships"]) {
        const r = await s.as({ user: P.manager, org: A }, `SELECT * FROM ${t}`);
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });
});

describe("a disabled user's own rows", () => {
  it("are hidden too", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE users SET disabled_at = now() WHERE email = $1", [P.staff]);
      for (const t of ["users", "memberships", "support_sessions"]) {
        const r = await s.as({ user: P.staff, org: A }, `SELECT * FROM ${t}`);
        expect(r.ok && r.rows).toEqual([]);
      }
    });
  });
});
