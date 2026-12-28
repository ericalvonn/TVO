-- Pricing update approved by Erica on 2026-12-27.
--
-- Additive only: new columns, new tables and replaced functions. Existing
-- subscriptions keep their own list price, coupon and billing period (those
-- live on each subscription row), and an annual subscription created before
-- this migration keeps "10 months for 12" (its annual_discount_percent is NULL).
--
-- The plan, coupon and product catalog is written here rather than only in the
-- seed, because the seed refuses to run in production and production would
-- otherwise start with no plans.

------------------------------------------------------------------------------
-- Plans: the rules that were hardcoded become data
------------------------------------------------------------------------------

ALTER TABLE plans
  ADD COLUMN price_is_quote boolean NOT NULL DEFAULT false,
  ADD COLUMN annual_discount_percent numeric(5, 2) NOT NULL DEFAULT 10
    CHECK (annual_discount_percent >= 0 AND annual_discount_percent <= 50),
  ADD COLUMN overage_cents_per_hour integer NOT NULL DEFAULT 12500 CHECK (overage_cents_per_hour > 0),
  ADD COLUMN allowed_terms text[] NOT NULL DEFAULT '{12_month,6_month,month_to_month,3_month_min}'
    CHECK (cardinality(allowed_terms) > 0
           AND allowed_terms <@ '{12_month,6_month,month_to_month,3_month_min}'::text[]),
  ADD COLUMN website_value_cents integer NOT NULL DEFAULT 0 CHECK (website_value_cents >= 0),
  ADD COLUMN setup_fee_cents integer NOT NULL DEFAULT 50000 CHECK (setup_fee_cents >= 0),
  ADD CONSTRAINT plans_quote_has_no_price
    CHECK (NOT price_is_quote OR (monthly_price_cents = 0 AND NOT price_is_minimum));

INSERT INTO plans (code, name, monthly_price_cents, price_is_minimum, price_is_quote, studio_minutes, website_pages,
                   includes_platform, modules, limits, sort_order, allowed_terms, website_value_cents)
VALUES
  ('site_care', 'Site Care + Hosting', 20000, false, false, 30, 0, false,
   '{site_care}', '{}', 0, '{12_month,6_month,month_to_month,3_month_min}', 0),
  ('launch', 'Launch', 39700, false, false, 0, 3, true,
   '{site_care,crm,forms}', '{"staff_users_included": 5, "social_graphics_per_month": 4}', 1,
   '{12_month}', 150000),
  ('foundation', 'Foundation', 69700, false, false, 120, 5, true,
   '{site_care,crm,pipeline,forms,files,portal,booking,calendar_sync,events,reminders,messaging,email_campaigns,monthly_report,invoices,donations,sms}',
   '{"email_campaigns_per_month": 1, "staff_users_included": 5}', 2,
   '{12_month,6_month,month_to_month,3_month_min}', 300000),
  ('growth', 'Growth', 99700, false, false, 240, 5, true,
   '{site_care,crm,pipeline,forms,files,portal,booking,calendar_sync,events,reminders,messaging,email_campaigns,monthly_report,invoices,donations,sms,seo_check,proof_room_vault,credit_tracker,roadmap_review}',
   '{"email_campaigns_per_month": 4, "staff_users_included": 5}', 3,
   '{12_month,6_month,month_to_month,3_month_min}', 300000),
  ('managed', 'Managed', 179700, false, false, 480, 10, true,
   '{site_care,crm,pipeline,forms,files,portal,booking,calendar_sync,events,reminders,messaging,email_campaigns,monthly_report,invoices,donations,sms,seo_check,proof_room_vault,credit_tracker,roadmap_review,strategy_call,managed_automations,proof_room_portfolios,grant_responses}',
   '{"email_campaigns_per_month": 8, "staff_users_included": 5, "grant_responses_per_quarter": 1}', 4,
   '{12_month,6_month,month_to_month,3_month_min}', 600000),
  ('partner', 'Partner', 0, false, true, 720, 10, true,
   '{site_care,crm,pipeline,forms,files,portal,booking,calendar_sync,events,reminders,messaging,email_campaigns,monthly_report,invoices,donations,sms,seo_check,proof_room_vault,credit_tracker,roadmap_review,strategy_call,managed_automations,proof_room_portfolios,grant_responses,weekly_checkins}',
   '{"email_campaigns_per_month": 12, "staff_users_included": 5, "grant_responses_per_quarter": 1}', 5,
   '{12_month,6_month,month_to_month,3_month_min}', 600000)
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name, monthly_price_cents = EXCLUDED.monthly_price_cents,
  price_is_minimum = EXCLUDED.price_is_minimum, price_is_quote = EXCLUDED.price_is_quote,
  studio_minutes = EXCLUDED.studio_minutes, website_pages = EXCLUDED.website_pages,
  includes_platform = EXCLUDED.includes_platform, modules = EXCLUDED.modules, limits = EXCLUDED.limits,
  sort_order = EXCLUDED.sort_order, allowed_terms = EXCLUDED.allowed_terms,
  website_value_cents = EXCLUDED.website_value_cents, updated_at = now();

-- The old, unused overage key: the column is now the one source.
UPDATE plans SET limits = limits - 'overage_cents_per_hour' WHERE limits ? 'overage_cents_per_hour';

------------------------------------------------------------------------------
-- Coupons: the nonprofit discount is retired for new subscriptions
------------------------------------------------------------------------------

ALTER TABLE coupons ADD COLUMN available_for_new boolean NOT NULL DEFAULT true;
UPDATE coupons SET available_for_new = false WHERE code = 'NONPROFIT10';

------------------------------------------------------------------------------
-- Subscriptions: the annual discount is kept on the subscription, like its price
------------------------------------------------------------------------------

-- NULL means the rule before 2026-12-27: an annual year costs 10 months.
ALTER TABLE subscriptions ADD COLUMN annual_discount_percent numeric(5, 2)
  CHECK (annual_discount_percent IS NULL OR (annual_discount_percent >= 0 AND annual_discount_percent <= 50));

------------------------------------------------------------------------------
-- Products: everything sold besides plans
------------------------------------------------------------------------------

CREATE FUNCTION app.is_allowance_key(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p IN ('ai_requests', 'document_generations', 'document_analyses', 'meeting_summaries',
                     'workflow_executions', 'transcription_minutes', 'max_meeting_minutes',
                     'max_generated_pages', 'max_analyzed_pages') $$;

CREATE FUNCTION app.valid_allowances(p jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT jsonb_typeof(p) = 'object' AND NOT EXISTS (
      SELECT 1 FROM jsonb_each(p) e
      WHERE NOT app.is_allowance_key(e.key) OR jsonb_typeof(e.value) <> 'number'
         OR (e.value)::numeric < 0 OR (e.value)::numeric <> trunc((e.value)::numeric))
  $$;

CREATE TABLE products (
  code                   text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]*$'),
  name                   text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind                   text NOT NULL CHECK (kind IN ('digital_assistant', 'hour_block', 'retainer',
                                                       'creative_extra', 'tool_addon', 'usage_package')),
  -- monthly: billed each month while active. one_time: billed once.
  -- prepaid: paid before use (hour blocks and usage packages).
  billing                text NOT NULL CHECK (billing IN ('monthly', 'one_time', 'prepaid')),
  description            text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  -- A fixed price (monthly or one-time), or a range the studio picks within,
  -- or "from" (a minimum only), or a custom quote.
  price_cents            integer CHECK (price_cents >= 0),
  price_min_cents        integer CHECK (price_min_cents >= 0),
  price_max_cents        integer CHECK (price_max_cents >= 0),
  price_is_quote         boolean NOT NULL DEFAULT false,
  -- Tool add-ons: the one-time implementation fee's minimum.
  setup_min_cents        integer CHECK (setup_min_cents >= 0),
  -- Hour blocks.
  hourly_rate_cents      integer CHECK (hourly_rate_cents > 0),
  block_hours            integer[] NOT NULL DEFAULT '{}' CHECK (0 < ALL (block_hours)),
  -- Retainers: hours of work included each month (NULL when the retainer is not counted in hours).
  included_minutes       integer CHECK (included_minutes > 0),
  overage_cents_per_hour integer CHECK (overage_cents_per_hour > 0),
  -- Digital assistants: monthly allowances.
  allowances             jsonb NOT NULL DEFAULT '{}' CHECK (app.valid_allowances(allowances)),
  -- Usage packages: what one package adds.
  usage_category         text CHECK (usage_category IS NULL OR app.is_allowance_key(usage_category)),
  usage_quantity         integer CHECK (usage_quantity > 0),
  -- Tool add-ons: the modules they switch on.
  modules                text[] NOT NULL DEFAULT '{}',
  annual_discount        boolean NOT NULL DEFAULT false,
  -- Off until the feature behind it exists (several tool add-ons wait for the expansion).
  available              boolean NOT NULL DEFAULT true,
  sort_order             integer NOT NULL DEFAULT 0,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (price_max_cents IS NULL OR price_min_cents IS NULL OR price_max_cents >= price_min_cents),
  CHECK (NOT price_is_quote OR (price_cents IS NULL AND price_min_cents IS NULL AND price_max_cents IS NULL)),
  CHECK (kind <> 'digital_assistant' OR (billing = 'monthly' AND price_cents IS NOT NULL)),
  CHECK (kind <> 'hour_block' OR (billing = 'prepaid' AND hourly_rate_cents IS NOT NULL
                                  AND cardinality(block_hours) > 0)),
  CHECK (kind <> 'retainer' OR (billing = 'monthly' AND price_cents IS NOT NULL)),
  CHECK (kind <> 'tool_addon' OR (billing = 'monthly' AND price_min_cents IS NOT NULL
                                  AND setup_min_cents IS NOT NULL)),
  CHECK (kind <> 'usage_package' OR (billing = 'prepaid' AND price_cents IS NOT NULL
                                     AND usage_category IS NOT NULL AND usage_quantity IS NOT NULL)),
  CHECK (kind <> 'creative_extra' OR (billing IN ('one_time', 'monthly')
                                      AND (price_is_quote OR price_cents IS NOT NULL OR price_min_cents IS NOT NULL))),
  CHECK (NOT annual_discount)
);
CREATE TRIGGER products_touch BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

INSERT INTO products (code, name, kind, billing, description, price_cents, price_min_cents, price_max_cents,
                      price_is_quote, setup_min_cents, hourly_rate_cents, block_hours, included_minutes,
                      overage_cents_per_hour, allowances, usage_category, usage_quantity, modules, available, sort_order)
VALUES
  -- Assistants
  ('dva', 'Digital Virtual Assistant', 'digital_assistant', 'monthly', 'AI-powered assistant. Monthly only.',
   9900, NULL, NULL, false, NULL, NULL, '{}', NULL, NULL,
   '{"ai_requests": 300, "document_generations": 75, "document_analyses": 50, "meeting_summaries": 30,
     "workflow_executions": 100, "transcription_minutes": 900, "max_meeting_minutes": 90,
     "max_generated_pages": 15, "max_analyzed_pages": 50}', NULL, NULL, '{}', true, 10),
  ('dea', 'Digital Executive Assistant', 'digital_assistant', 'monthly', 'AI-powered assistant. Monthly only.',
   19900, NULL, NULL, false, NULL, NULL, '{}', NULL, NULL,
   '{"ai_requests": 750, "document_generations": 200, "document_analyses": 150, "meeting_summaries": 75,
     "workflow_executions": 300, "transcription_minutes": 3000, "max_meeting_minutes": 120,
     "max_generated_pages": 30, "max_analyzed_pages": 100}', NULL, NULL, '{}', true, 11),
  ('va_hours', 'Virtual Assistant hours', 'hour_block', 'prepaid', 'A person, prepaid by the hour.',
   NULL, NULL, NULL, false, NULL, 3500, '{5,10,20}', NULL, NULL, '{}', NULL, NULL, '{}', true, 20),
  ('ea_hours', 'Executive Assistant hours', 'hour_block', 'prepaid', 'A person, prepaid by the hour.',
   NULL, NULL, NULL, false, NULL, 5000, '{5,10,20}', NULL, NULL, '{}', NULL, NULL, '{}', true, 21),
  -- Creative retainers (unused hours don't roll over)
  ('studio_on_call', 'Studio on Call', 'retainer', 'monthly', '10 hours of design a month.',
   125000, NULL, NULL, false, NULL, NULL, '{}', 600, 12500, '{}', NULL, NULL, '{}', true, 30),
  ('studio_plus', 'Studio Plus', 'retainer', 'monthly',
   '20 hours of design, a monthly strategy call and a content calendar.',
   250000, NULL, NULL, false, NULL, NULL, '{}', 1200, 12500, '{}', NULL, NULL, '{}', true, 31),
  ('fractional_strategist', 'Fractional Strategist', 'retainer', 'monthly',
   'Weekly sessions, operations and program oversight, launch and growth execution, and partner coordination.',
   300000, NULL, NULL, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 32),
  -- Creative and marketing extras
  ('graphics_4', '4 additional branded graphics with captions', 'creative_extra', 'one_time', '',
   NULL, 10000, 17500, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 40),
  ('graphics_8', '8 additional branded graphics with captions', 'creative_extra', 'one_time', '',
   NULL, 18000, 32500, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 41),
  ('graphics_12', '12 additional branded graphics with captions', 'creative_extra', 'one_time', '',
   NULL, 25000, 45000, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 42),
  ('email_campaign', 'Additional email campaign', 'creative_extra', 'one_time', '',
   NULL, 7500, 12500, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 43),
  ('website_page', 'Additional website page', 'creative_extra', 'one_time', '',
   NULL, 25000, 35000, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 44),
  ('landing_page', 'Custom landing page', 'creative_extra', 'one_time', '',
   NULL, 55000, NULL, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 45),
  ('content_scheduling', 'Monthly content scheduling service', 'creative_extra', 'monthly', '',
   9900, NULL, NULL, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 46),
  ('strategy_session', 'Additional strategy session, 60 minutes', 'creative_extra', 'one_time', '',
   12500, NULL, NULL, false, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 47),
  ('branding_print', 'Branding, merchandise and print production', 'creative_extra', 'one_time', '',
   NULL, NULL, NULL, true, NULL, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', true, 48),
  -- Prepaid extra digital usage
  ('ai_requests_100', '100 AI requests', 'usage_package', 'prepaid', '', 1500, NULL, NULL, false, NULL, NULL,
   '{}', NULL, NULL, '{}', 'ai_requests', 100, '{}', true, 60),
  ('ai_requests_250', '250 AI requests', 'usage_package', 'prepaid', '', 3000, NULL, NULL, false, NULL, NULL,
   '{}', NULL, NULL, '{}', 'ai_requests', 250, '{}', true, 61),
  ('ai_requests_500', '500 AI requests', 'usage_package', 'prepaid', '', 5500, NULL, NULL, false, NULL, NULL,
   '{}', NULL, NULL, '{}', 'ai_requests', 500, '{}', true, 62),
  ('document_generations_25', '25 document generations', 'usage_package', 'prepaid', '', 1500, NULL, NULL, false,
   NULL, NULL, '{}', NULL, NULL, '{}', 'document_generations', 25, '{}', true, 63),
  ('document_analyses_25', '25 document analyses', 'usage_package', 'prepaid', '', 2000, NULL, NULL, false,
   NULL, NULL, '{}', NULL, NULL, '{}', 'document_analyses', 25, '{}', true, 64),
  ('meeting_summaries_10', '10 meeting summaries', 'usage_package', 'prepaid', '', 1500, NULL, NULL, false,
   NULL, NULL, '{}', NULL, NULL, '{}', 'meeting_summaries', 10, '{}', true, 65),
  ('transcription_minutes_300', '300 transcription minutes', 'usage_package', 'prepaid', '', 1500, NULL, NULL, false,
   NULL, NULL, '{}', NULL, NULL, '{}', 'transcription_minutes', 300, '{}', true, 66),
  ('workflow_executions_100', '100 workflow executions', 'usage_package', 'prepaid', '', 1500, NULL, NULL, false,
   NULL, NULL, '{}', NULL, NULL, '{}', 'workflow_executions', 100, '{}', true, 67),
  -- Tool add-ons: implementation from $250, then monitoring and maintenance from $99 a month.
  -- Those whose feature isn't built yet are listed but can't be sold until the expansion.
  ('tool_booking', 'Online booking and calendar', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{booking,calendar_sync,reminders}', true, 80),
  ('tool_crm', 'Expanded CRM and pipelines', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{crm,pipeline}', true, 81),
  ('tool_portal', 'Branded customer portal', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{portal}', true, 82),
  ('tool_invoicing', 'Invoicing and payments', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{invoices}', true, 83),
  ('tool_email_automation', 'Email marketing automation', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false,
   25000, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{email_campaigns}', true, 84),
  ('tool_events', 'Events and registration', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{events}', true, 85),
  ('tool_projects', 'Project and operations management', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false,
   25000, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', false, 86),
  ('tool_sop_library', 'SOP and knowledge library', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', false, 87),
  ('tool_credit_tracker', 'Business credit-readiness tracker', 'tool_addon', 'monthly', '', NULL, 9900, NULL,
   false, 25000, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{credit_tracker}', true, 88),
  ('tool_proof_room', 'The Proof Room, Essential', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{proof_room_vault}', true, 89),
  ('tool_documents', 'Documents and agreements', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', false, 90),
  ('tool_referrals', 'Referral and affiliate programs', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false,
   25000, NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', false, 91),
  ('tool_memberships', 'Membership management', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{}', false, 92),
  ('tool_donations', 'Donation management', 'tool_addon', 'monthly', '', NULL, 9900, NULL, false, 25000,
   NULL, '{}', NULL, NULL, '{}', NULL, NULL, '{donations}', true, 93);

-- What each plan includes, or offers at a set upgrade price.
CREATE TABLE plan_products (
  plan_code    text NOT NULL REFERENCES plans(code),
  product_code text NOT NULL REFERENCES products(code),
  rule         text NOT NULL CHECK (rule IN ('included', 'upgrade')),
  price_cents  integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  PRIMARY KEY (plan_code, product_code),
  CHECK (rule = 'upgrade' OR price_cents = 0)
);

INSERT INTO plan_products (plan_code, product_code, rule, price_cents) VALUES
  ('foundation', 'dva', 'included', 0),
  ('foundation', 'dea', 'upgrade', 10000),
  ('growth', 'dea', 'included', 0),
  ('managed', 'dea', 'included', 0),
  ('partner', 'dea', 'included', 0);

-- What an organization has bought (or has customized from its plan).
CREATE TABLE organization_products (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  product_code       text NOT NULL REFERENCES products(code),
  -- purchase: bought at its price. upgrade: a plan's upgrade price.
  -- included_custom: the plan's included assistant, with allowances set for this organization.
  source             text NOT NULL DEFAULT 'purchase' CHECK (source IN ('purchase', 'upgrade', 'included_custom')),
  -- proposed by the studio -> approved by the client -> active (once paid, for prepaid and one-time items).
  status             text NOT NULL DEFAULT 'proposed'
                     CHECK (status IN ('proposed', 'approved', 'active', 'ended', 'declined')),
  price_cents        integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  setup_cents        integer NOT NULL DEFAULT 0 CHECK (setup_cents >= 0),
  quantity           integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 100),
  -- Hour blocks: the hours bought and the rate they were bought at. Retainers: hours included a month.
  minutes            integer CHECK (minutes > 0),
  hourly_rate_cents  integer CHECK (hourly_rate_cents > 0),
  overage_cents_per_hour integer CHECK (overage_cents_per_hour > 0),
  allowances         jsonb NOT NULL DEFAULT '{}' CHECK (app.valid_allowances(allowances)),
  note               text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  proposed_by        uuid REFERENCES users(id),
  proposed_at        timestamptz NOT NULL DEFAULT now(),
  approval_kind      text CHECK (approval_kind IN ('in_app', 'written')),
  approval_text      text CHECK (length(approval_text) <= 2000),
  approved_by        uuid REFERENCES users(id),
  approved_at        timestamptz,
  invoice_id         uuid,
  setup_invoice_id   uuid,
  starts_on          date,
  billed_through     date,
  ends_on            date,
  ended_reason       text CHECK (length(ended_reason) <= 1000),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, invoice_id) REFERENCES billing_invoices (org_id, id),
  FOREIGN KEY (org_id, setup_invoice_id) REFERENCES billing_invoices (org_id, id),
  CHECK ((approved_at IS NULL) = (approval_kind IS NULL)),
  CHECK (approval_kind IS DISTINCT FROM 'written' OR length(btrim(coalesce(approval_text, ''))) > 0),
  CHECK (status IN ('proposed', 'declined') OR approved_at IS NOT NULL),
  CHECK (status <> 'active' OR starts_on IS NOT NULL)
);
CREATE INDEX organization_products_org ON organization_products (org_id, status);
CREATE INDEX organization_products_invoice ON organization_products (invoice_id);
CREATE INDEX organization_products_setup_invoice ON organization_products (setup_invoice_id);
CREATE INDEX organization_products_product ON organization_products (product_code);
CREATE TRIGGER organization_products_touch BEFORE UPDATE ON organization_products
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Studio-only numbers for profitability: wages and the Partner quote floor.
-- Kept in their own table so no client query can reach them.
CREATE TABLE studio_internal_rates (
  code             text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]*$'),
  kind             text NOT NULL CHECK (kind IN ('wage', 'quote_floor')),
  product_code     text REFERENCES products(code),
  plan_code        text REFERENCES plans(code),
  cents            integer NOT NULL CHECK (cents >= 0),
  overhead_percent numeric(5, 2) NOT NULL DEFAULT 0 CHECK (overhead_percent >= 0 AND overhead_percent <= 200),
  note             text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'wage') = (product_code IS NOT NULL)),
  CHECK ((kind = 'quote_floor') = (plan_code IS NOT NULL))
);
CREATE TRIGGER studio_internal_rates_touch BEFORE UPDATE ON studio_internal_rates
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

INSERT INTO studio_internal_rates (code, kind, product_code, plan_code, cents, overhead_percent, note) VALUES
  ('va_wage', 'wage', 'va_hours', NULL, 2000, 20, 'Hourly wage, plus employment overhead'),
  ('ea_wage', 'wage', 'ea_hours', NULL, 3000, 20, 'Hourly wage, plus employment overhead'),
  ('partner_quote_floor', 'quote_floor', NULL, 'partner', 350000, 0, 'Lowest monthly price quoted for Partner');

------------------------------------------------------------------------------
-- Studio time on products, and invoices for products
------------------------------------------------------------------------------

ALTER TABLE studio_time_entries ADD COLUMN organization_product_id uuid;
ALTER TABLE studio_time_entries ADD CONSTRAINT studio_time_entries_product_fk
  FOREIGN KEY (org_id, organization_product_id) REFERENCES organization_products (org_id, id);
CREATE INDEX studio_time_entries_product ON studio_time_entries (organization_product_id);
ALTER TABLE studio_time_entries DROP CONSTRAINT studio_time_entries_category_check;
ALTER TABLE studio_time_entries ADD CONSTRAINT studio_time_entries_category_check
  CHECK (category IN ('onboarding', 'plan', 'product'));
ALTER TABLE studio_time_entries DROP CONSTRAINT studio_time_entries_check1;
ALTER TABLE studio_time_entries ADD CONSTRAINT studio_time_entries_overage_category
  CHECK (category IN ('plan', 'product') OR overage_minutes = 0);
ALTER TABLE studio_time_entries ADD CONSTRAINT studio_time_entries_product_link
  CHECK ((category = 'product') = (organization_product_id IS NOT NULL));

-- A request for retainer time beyond the month's hours is scoped against that retainer.
ALTER TABLE service_requests ADD COLUMN organization_product_id uuid;
ALTER TABLE service_requests ADD CONSTRAINT service_requests_product_fk
  FOREIGN KEY (org_id, organization_product_id) REFERENCES organization_products (org_id, id);
CREATE INDEX service_requests_product ON service_requests (organization_product_id);

-- Plan time can't draw on overage that was approved for a retainer, and product time can't use a plan request.
CREATE FUNCTION app.studio_time_request_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_product uuid;
  BEGIN
    IF NEW.service_request_id IS NULL THEN RETURN NEW; END IF;
    SELECT organization_product_id INTO v_product FROM public.service_requests WHERE id = NEW.service_request_id;
    IF v_product IS DISTINCT FROM NEW.organization_product_id THEN
      RAISE EXCEPTION 'overage_not_approved' USING ERRCODE = 'PB409';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER studio_time_request_guard BEFORE INSERT ON studio_time_entries
  FOR EACH ROW EXECUTE FUNCTION app.studio_time_request_guard();

ALTER TABLE billing_invoices DROP CONSTRAINT billing_invoices_kind_check;
ALTER TABLE billing_invoices ADD CONSTRAINT billing_invoices_kind_check
  CHECK (kind IN ('subscription', 'setup', 'cancellation', 'overage', 'usage', 'addon', 'other'));

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['products', 'plan_products', 'organization_products', 'studio_internal_rates'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;

-- The catalog is readable by anyone signed in, like plans. Only the studio changes it.
CREATE POLICY products_read ON products FOR SELECT TO app_user
  USING ((SELECT app.current_user_id()) IS NOT NULL);
CREATE POLICY products_write ON products FOR UPDATE TO app_user
  USING ((SELECT app.is_studio_admin())) WITH CHECK ((SELECT app.is_studio_admin()));
CREATE POLICY plan_products_read ON plan_products FOR SELECT TO app_user
  USING ((SELECT app.current_user_id()) IS NOT NULL);
-- What an organization has: its owner and the studio, like the rest of its billing.
CREATE POLICY organization_products_read ON organization_products FOR SELECT TO app_user
  USING ((org_id = (SELECT app.current_org_id())) AND (SELECT app.billing_viewer((SELECT app.current_org_id()))));
-- Wages and the quote floor: studio admins only.
CREATE POLICY studio_internal_rates_read ON studio_internal_rates FOR SELECT TO app_user
  USING ((SELECT app.is_studio_admin()));
CREATE POLICY studio_internal_rates_write ON studio_internal_rates FOR UPDATE TO app_user
  USING ((SELECT app.is_studio_admin())) WITH CHECK ((SELECT app.is_studio_admin()));

GRANT SELECT ON products, plan_products, organization_products, studio_internal_rates TO app_user;
GRANT UPDATE (name, description, price_cents, price_min_cents, price_max_cents, setup_min_cents, hourly_rate_cents,
              block_hours, included_minutes, overage_cents_per_hour, allowances, available, sort_order)
  ON products TO app_user;
GRANT UPDATE (cents, overhead_percent, note) ON studio_internal_rates TO app_user;
GRANT SELECT ON products, plan_products, studio_internal_rates TO app_definer;
GRANT SELECT, INSERT, UPDATE ON organization_products TO app_definer;
GRANT SELECT, INSERT ON studio_time_entries TO app_definer;
GRANT SELECT, UPDATE ON service_requests TO app_definer;

------------------------------------------------------------------------------
-- Entitlements: active tool add-ons switch their modules on
------------------------------------------------------------------------------

-- Mirrors resolveEntitlements(): plan modules and active add-on modules, plus
-- overrides set true, minus overrides set false.
CREATE OR REPLACE FUNCTION app.has_module(p_org uuid, p_key text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.organizations o LEFT JOIN public.plans p ON p.code = o.plan_code
      WHERE o.id = p_org
        AND (p_key = ANY (coalesce(p.modules, '{}'))
             OR o.module_overrides ->> p_key = 'true'
             OR EXISTS (SELECT 1 FROM public.organization_products op
                        JOIN public.products pr ON pr.code = op.product_code
                        WHERE op.org_id = o.id AND op.status = 'active' AND p_key = ANY (pr.modules)))
        AND (o.module_overrides ->> p_key) IS DISTINCT FROM 'false')
  $$;

-- Modules switched on by an organization's active add-ons (for the API's entitlements).
CREATE FUNCTION app.product_modules(p_org uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(array_agg(DISTINCT m ORDER BY m), '{}')
    FROM public.organization_products op
    JOIN public.products pr ON pr.code = op.product_code
    CROSS JOIN LATERAL unnest(pr.modules) m
    WHERE op.org_id = p_org AND op.status = 'active' AND app.in_org(p_org)
  $$;

------------------------------------------------------------------------------
-- Studio hours: rate and allowance from data, no hardcoded fallback
------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.studio_period(p_org uuid, p_on date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org     public.organizations%ROWTYPE;
    v_launch  date;
    v_months  integer;
    v_start   date;
    v_end     date;
    v_allow   integer;
    v_rate    integer;
    v_used    integer;
    v_over    integer;
  BEGIN
    SELECT * INTO v_org FROM public.organizations WHERE id = p_org;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    SELECT studio_minutes, overage_cents_per_hour INTO v_allow, v_rate
      FROM public.plans WHERE code = v_org.plan_code;
    -- Per-organization terms (a Partner's "720 minutes or more", a negotiated rate).
    IF jsonb_typeof(v_org.limit_overrides -> 'studio_minutes') = 'number' THEN
      v_allow := (v_org.limit_overrides ->> 'studio_minutes')::integer;
    END IF;
    IF jsonb_typeof(v_org.limit_overrides -> 'overage_cents_per_hour') = 'number' THEN
      v_rate := (v_org.limit_overrides ->> 'overage_cents_per_hour')::integer;
    END IF;
    v_allow := coalesce(v_allow, 0);
    IF v_org.launched_at IS NULL THEN
      RETURN jsonb_build_object('launched', false, 'allowanceMinutes', v_allow, 'overageCentsPerHour', v_rate);
    END IF;
    v_launch := (v_org.launched_at AT TIME ZONE v_org.timezone)::date;
    IF p_on < v_launch THEN
      RETURN jsonb_build_object('launched', true, 'beforeLaunch', true, 'launchDate', v_launch,
                                'allowanceMinutes', v_allow, 'overageCentsPerHour', v_rate);
    END IF;
    v_months := (extract(year FROM age(p_on, v_launch)) * 12 + extract(month FROM age(p_on, v_launch)))::integer;
    v_start := (v_launch + make_interval(months => v_months))::date;
    v_end := (v_launch + make_interval(months => v_months + 1))::date;
    SELECT coalesce(sum(allowance_minutes), 0), coalesce(sum(overage_minutes), 0) INTO v_used, v_over
    FROM public.studio_time_entries
    WHERE org_id = p_org AND category = 'plan' AND period_start = v_start AND voided_at IS NULL;
    RETURN jsonb_build_object(
      'launched', true, 'launchDate', v_launch, 'periodStart', v_start, 'periodEnd', v_end,
      'allowanceMinutes', v_allow, 'usedMinutes', v_used, 'remainingMinutes', greatest(v_allow - v_used, 0),
      'overageMinutes', v_over, 'overageCentsPerHour', v_rate);
  END
  $$;

------------------------------------------------------------------------------
-- Subscriptions: annual discount, allowed terms, quote plans, retired coupons
------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.subscription_price(p_sub uuid, p_on date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    s public.subscriptions%ROWTYPE;
    v_base integer;
    v_founding boolean;
    v_pct integer := 0;
    v_discount integer;
    v_users integer;
    v_monthly integer;
    v_period integer;
    v_annual_off integer := 0;
  BEGIN
    SELECT * INTO s FROM public.subscriptions WHERE id = p_sub;
    IF NOT FOUND OR NOT (app.billing_viewer(s.org_id) OR current_setting('app.job_worker', true) IS NOT DISTINCT FROM 'on') THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    v_founding := s.founding_price_cents IS NOT NULL AND p_on <= s.founding_until;
    v_base := CASE WHEN v_founding THEN s.founding_price_cents ELSE s.list_price_cents END;
    SELECT percent_off INTO v_pct FROM public.coupons WHERE code = s.coupon_code AND applies_to = 'plans';
    v_discount := round(v_base * coalesce(v_pct, 0) / 100.0);
    v_users := s.extra_users * s.extra_user_price_cents;
    v_monthly := v_base - v_discount + v_users;
    IF s.billing <> 'annual' THEN
      v_period := v_monthly;
    ELSIF s.annual_discount_percent IS NULL THEN
      -- Annual subscriptions from before 2026-12-27: pay 10 months, get 12.
      v_period := v_monthly * 10;
    ELSE
      v_annual_off := round(v_monthly * 12 * s.annual_discount_percent / 100.0);
      v_period := v_monthly * 12 - v_annual_off;
    END IF;
    RETURN jsonb_build_object(
      'baseCents', v_base, 'founding', v_founding, 'couponPercent', coalesce(v_pct, 0),
      'discountCents', v_discount, 'extraUsersCents', v_users,
      'monthlyCents', v_monthly,
      'annualRule', CASE WHEN s.billing <> 'annual' THEN NULL
                         WHEN s.annual_discount_percent IS NULL THEN 'ten_for_twelve' ELSE 'percent' END,
      'annualDiscountPercent', s.annual_discount_percent,
      'annualDiscountCents', v_annual_off,
      'periodCents', v_period,
      'periodMonths', CASE WHEN s.billing = 'annual' THEN 12 ELSE 1 END);
  END
  $$;

-- A coupon a new subscription may use: it exists, is active, and isn't retired.
CREATE FUNCTION app.require_coupon_for_new(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF p_code IS NULL THEN RETURN; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.coupons WHERE code = p_code AND active AND available_for_new) THEN
      RAISE EXCEPTION 'coupon_unavailable' USING ERRCODE = 'PB422';
    END IF;
  END
  $$;

-- A quote-only plan needs an agreed price, at or above the studio's floor.
CREATE FUNCTION app.require_quote_price(p_plan text, p_price integer) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_floor integer;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.plans WHERE code = p_plan AND price_is_quote) THEN RETURN; END IF;
    IF p_price IS NULL OR p_price <= 0 THEN
      RAISE EXCEPTION 'quote_price_required' USING ERRCODE = 'PB422';
    END IF;
    SELECT cents INTO v_floor FROM public.studio_internal_rates WHERE kind = 'quote_floor' AND plan_code = p_plan;
    IF v_floor IS NOT NULL AND p_price < v_floor THEN
      RAISE EXCEPTION 'below_quote_floor' USING ERRCODE = 'PB422';
    END IF;
  END
  $$;

CREATE OR REPLACE FUNCTION app.start_subscription(p_org uuid, p jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_plan public.plans%ROWTYPE;
    v_id uuid;
    v_term text := coalesce(p ->> 'term', '12_month');
    v_price integer;
    v_coupon text := nullif(p ->> 'couponCode', '');
  BEGIN
    PERFORM app.require_studio_admin();
    PERFORM app.require_org_context(p_org);
    IF EXISTS (SELECT 1 FROM public.subscriptions WHERE org_id = p_org AND status IN ('active', 'cancelled')) THEN
      RAISE EXCEPTION 'already_subscribed' USING ERRCODE = 'PB409';
    END IF;
    SELECT * INTO v_plan FROM public.plans WHERE code = p ->> 'planCode' AND active;
    IF NOT FOUND THEN RAISE EXCEPTION 'unknown_plan' USING ERRCODE = 'PB422'; END IF;
    IF NOT (v_term = ANY (v_plan.allowed_terms)) THEN
      RAISE EXCEPTION 'term_not_offered' USING ERRCODE = 'PB422';
    END IF;
    v_price := coalesce((p ->> 'listPriceCents')::integer, CASE WHEN v_plan.price_is_quote THEN NULL
                                                                ELSE v_plan.monthly_price_cents END);
    PERFORM app.require_quote_price(v_plan.code, v_price);
    PERFORM app.require_coupon_for_new(v_coupon);
    INSERT INTO public.subscriptions (
      org_id, plan_code, term, billing, starts_on, list_price_cents, founding_price_cents, founding_until,
      coupon_code, setup_fee_cents, website_value_cents, website_paid_upfront, extra_users, created_by,
      annual_discount_percent)
    VALUES (
      p_org, v_plan.code, v_term, coalesce(p ->> 'billing', 'monthly'),
      coalesce((p ->> 'startsOn')::date, app.today()),
      v_price,
      (p ->> 'foundingPriceCents')::integer, (p ->> 'foundingUntil')::date,
      v_coupon,
      coalesce((p ->> 'setupFeeCents')::integer, CASE WHEN v_term = '6_month' THEN v_plan.setup_fee_cents ELSE 0 END),
      coalesce((p ->> 'websiteValueCents')::integer,
               CASE WHEN v_term = '3_month_min' THEN 0 ELSE v_plan.website_value_cents END),
      coalesce((p ->> 'websitePaidUpfront')::boolean, v_term = 'month_to_month'),
      coalesce((p ->> 'extraUsers')::integer, 0),
      app.me(),
      v_plan.annual_discount_percent)
    RETURNING id INTO v_id;
    PERFORM app.write_audit(p_org, 'subscription.started', 'subscriptions', v_id::text, NULL,
      jsonb_build_object('plan', v_plan.code, 'term', v_term));
    RETURN v_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.update_subscription(p_sub uuid, p jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    s public.subscriptions%ROWTYPE;
    v_plan public.plans%ROWTYPE;
    v_changes jsonb := '{}';
  BEGIN
    PERFORM app.require_studio_admin();
    SELECT * INTO s FROM public.subscriptions WHERE id = p_sub FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(s.org_id);
    IF s.status <> 'active' THEN RAISE EXCEPTION 'subscription_not_active' USING ERRCODE = 'PB409'; END IF;
    IF p ? 'planCode' AND p ->> 'planCode' IS DISTINCT FROM s.plan_code THEN
      SELECT * INTO v_plan FROM public.plans WHERE code = p ->> 'planCode' AND active;
      IF NOT FOUND THEN RAISE EXCEPTION 'unknown_plan' USING ERRCODE = 'PB422'; END IF;
      IF NOT (s.term = ANY (v_plan.allowed_terms)) THEN
        RAISE EXCEPTION 'term_not_offered' USING ERRCODE = 'PB422';
      END IF;
      v_changes := v_changes || jsonb_build_object('plan', jsonb_build_array(s.plan_code, v_plan.code));
      s.plan_code := v_plan.code;
      -- A new plan is billed at its own price unless a price is given.
      s.list_price_cents := coalesce((p ->> 'listPriceCents')::integer,
                                     CASE WHEN v_plan.price_is_quote THEN NULL ELSE v_plan.monthly_price_cents END);
      PERFORM app.require_quote_price(v_plan.code, s.list_price_cents);
    ELSIF p ? 'listPriceCents' THEN
      s.list_price_cents := (p ->> 'listPriceCents')::integer;
      PERFORM app.require_quote_price(s.plan_code, s.list_price_cents);
      v_changes := v_changes || jsonb_build_object('listPriceCents', s.list_price_cents);
    END IF;
    IF p ? 'couponCode' THEN
      -- Keeping the coupon a subscription already has is always allowed; adding one must be available.
      IF nullif(p ->> 'couponCode', '') IS DISTINCT FROM s.coupon_code THEN
        PERFORM app.require_coupon_for_new(nullif(p ->> 'couponCode', ''));
      END IF;
      s.coupon_code := nullif(p ->> 'couponCode', '');
      v_changes := v_changes || jsonb_build_object('coupon', s.coupon_code);
    END IF;
    IF p ? 'foundingPriceCents' OR p ? 'foundingUntil' THEN
      s.founding_price_cents := (p ->> 'foundingPriceCents')::integer;
      s.founding_until := (p ->> 'foundingUntil')::date;
      v_changes := v_changes || jsonb_build_object('founding', jsonb_build_array(s.founding_price_cents, s.founding_until));
    END IF;
    IF p ? 'extraUsers' THEN
      s.extra_users := (p ->> 'extraUsers')::integer;
      v_changes := v_changes || jsonb_build_object('extraUsers', s.extra_users);
    END IF;
    UPDATE public.subscriptions SET plan_code = s.plan_code, list_price_cents = s.list_price_cents,
      coupon_code = s.coupon_code, founding_price_cents = s.founding_price_cents,
      founding_until = s.founding_until, extra_users = s.extra_users
    WHERE id = p_sub;
    IF v_changes <> '{}' THEN
      PERFORM app.write_audit(s.org_id,
        CASE WHEN v_changes ? 'plan' THEN 'subscription.plan_changed' ELSE 'subscription.updated' END,
        'subscriptions', p_sub::text, NULL, v_changes);
    END IF;
  END
  $$;

------------------------------------------------------------------------------
-- Products: propose, approve, activate, end
------------------------------------------------------------------------------

-- What one row costs, as invoice lines, for its first invoice (prepaid and one-time items).
CREATE FUNCTION app.product_one_time_lines(r public.organization_products) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE pr public.products%ROWTYPE;
  BEGIN
    SELECT * INTO pr FROM public.products WHERE code = r.product_code;
    IF pr.kind = 'hour_block' THEN
      RETURN jsonb_build_array(jsonb_build_object(
        'description', pr.name || ', prepaid (' || (r.minutes / 60) || ' hours at '
                       || app.money_text(r.hourly_rate_cents) || ' an hour)',
        'quantity', r.minutes / 60, 'unitCents', r.hourly_rate_cents));
    END IF;
    RETURN jsonb_build_array(jsonb_build_object(
      'description', pr.name || CASE WHEN pr.kind = 'usage_package' THEN ', prepaid' ELSE '' END,
      'quantity', r.quantity, 'unitCents', r.price_cents));
  END
  $$;

-- After the client's approval: prepaid and one-time items are invoiced (and
-- become active once paid); monthly items start today, and a tool add-on's
-- implementation fee is invoiced once.
CREATE FUNCTION app.activate_product(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r public.organization_products%ROWTYPE;
    pr public.products%ROWTYPE;
    v_inv uuid;
    v_paid boolean;
    v_was text := current_setting('app.job_worker', true);
  BEGIN
    -- The client's approval issues the invoice, as the billing run would. Only
    -- for this call: the setting is put back before returning.
    PERFORM set_config('app.job_worker', 'on', true);
    SELECT * INTO r FROM public.organization_products WHERE id = p_id FOR UPDATE;
    SELECT * INTO pr FROM public.products WHERE code = r.product_code;
    IF pr.billing = 'monthly' THEN
      UPDATE public.organization_products SET status = 'active', starts_on = coalesce(starts_on, app.today())
      WHERE id = p_id;
      IF r.setup_cents > 0 THEN
        v_inv := app.create_billing_invoice(r.org_id, NULL, 'addon', NULL, NULL, 0, app.today() + 7,
          jsonb_build_array(jsonb_build_object('description', pr.name || ', implementation',
                                               'unitCents', r.setup_cents)));
        UPDATE public.organization_products SET setup_invoice_id = v_inv WHERE id = p_id;
      END IF;
      PERFORM set_config('app.job_worker', coalesce(v_was, ''), true);
      RETURN;
    END IF;
    IF r.price_cents * r.quantity = 0 AND pr.kind <> 'hour_block' THEN
      UPDATE public.organization_products SET status = 'active', starts_on = app.today() WHERE id = p_id;
      PERFORM set_config('app.job_worker', coalesce(v_was, ''), true);
      RETURN;
    END IF;
    v_inv := app.create_billing_invoice(r.org_id, NULL, 'addon', NULL, NULL, 0, app.today() + 7,
                                        app.product_one_time_lines(r));
    SELECT status = 'paid' INTO v_paid FROM public.billing_invoices WHERE id = v_inv;
    UPDATE public.organization_products SET invoice_id = v_inv,
      status = CASE WHEN v_paid THEN 'active' ELSE 'approved' END,
      starts_on = CASE WHEN v_paid THEN app.today() END
    WHERE id = p_id;
    PERFORM set_config('app.job_worker', coalesce(v_was, ''), true);
  END
  $$;

-- Prepaid and one-time items become active when their invoice is paid.
CREATE FUNCTION app.billing_invoices_products() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.status = 'paid' AND OLD.status <> 'paid' THEN
      UPDATE public.organization_products SET status = 'active', starts_on = NEW.paid_on
      WHERE invoice_id = NEW.id AND status = 'approved';
    ELSIF NEW.status = 'void' AND OLD.status <> 'void' THEN
      UPDATE public.organization_products SET status = 'ended', ends_on = app.today(),
        ended_reason = 'Invoice voided'
      WHERE invoice_id = NEW.id AND status = 'approved';
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER billing_invoices_products AFTER UPDATE OF status ON billing_invoices
  FOR EACH ROW EXECUTE FUNCTION app.billing_invoices_products();

-- The studio proposes a product for an organization. The client approves it in
-- the workspace, or the studio records a written approval with the proposal.
CREATE FUNCTION app.propose_product(p_org uuid, p jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    pr public.products%ROWTYPE;
    v_plan text;
    v_rule public.plan_products%ROWTYPE;
    v_source text := 'purchase';
    v_price integer := 0;
    v_setup integer := 0;
    v_qty integer := coalesce((p ->> 'quantity')::integer, 1);
    v_hours integer;
    v_minutes integer;
    v_rate integer;
    v_over integer;
    v_allow jsonb := '{}';
    v_written text := nullif(btrim(coalesce(p ->> 'writtenApproval', '')), '');
    v_id uuid;
  BEGIN
    PERFORM app.require_studio_admin();
    PERFORM app.require_org_context(p_org);
    SELECT * INTO pr FROM public.products WHERE code = p ->> 'productCode';
    IF NOT FOUND THEN RAISE EXCEPTION 'unknown_product' USING ERRCODE = 'PB422'; END IF;
    IF NOT pr.available THEN RAISE EXCEPTION 'product_not_available' USING ERRCODE = 'PB422'; END IF;
    IF v_qty < 1 OR v_qty > 100 THEN RAISE EXCEPTION 'invalid_quantity' USING ERRCODE = 'PB422'; END IF;
    SELECT plan_code INTO v_plan FROM public.organizations WHERE id = p_org;

    IF pr.kind = 'digital_assistant' THEN
      v_qty := 1;
      SELECT * INTO v_rule FROM public.plan_products WHERE plan_code = v_plan AND product_code = pr.code;
      v_allow := pr.allowances;
      IF v_rule.rule = 'included' THEN
        -- Already in the plan: only its allowances can be set for this organization.
        IF NOT (p ? 'allowances') THEN RAISE EXCEPTION 'already_included' USING ERRCODE = 'PB409'; END IF;
        v_source := 'included_custom';
        v_allow := pr.allowances || (p -> 'allowances');
        v_price := 0;
      ELSIF v_rule.rule = 'upgrade' THEN
        v_source := 'upgrade';
        v_price := v_rule.price_cents;
      ELSE
        v_price := pr.price_cents;
      END IF;
      IF NOT app.valid_allowances(v_allow) THEN RAISE EXCEPTION 'invalid_allowances' USING ERRCODE = 'PB422'; END IF;
    ELSIF pr.kind = 'hour_block' THEN
      v_qty := 1;
      v_hours := (p ->> 'hours')::integer;
      IF v_hours IS NULL OR v_hours < 1 OR v_hours > 200 THEN
        RAISE EXCEPTION 'invalid_hours' USING ERRCODE = 'PB422';
      END IF;
      -- The first purchase is a whole block. Once a block has been bought, single hours can be added.
      IF NOT (v_hours = ANY (pr.block_hours)) AND NOT EXISTS (
        SELECT 1 FROM public.organization_products
        WHERE org_id = p_org AND product_code = pr.code AND status IN ('active', 'ended')
          AND minutes / 60 = ANY (pr.block_hours)) THEN
        RAISE EXCEPTION 'block_required' USING ERRCODE = 'PB422';
      END IF;
      v_minutes := v_hours * 60;
      v_rate := pr.hourly_rate_cents;
      v_price := v_hours * v_rate;
    ELSIF pr.kind = 'retainer' THEN
      v_qty := 1;
      v_price := pr.price_cents;
      v_minutes := pr.included_minutes;
      v_over := pr.overage_cents_per_hour;
    ELSIF pr.kind = 'creative_extra' THEN
      IF pr.price_cents IS NOT NULL THEN
        v_price := pr.price_cents;
      ELSE
        v_price := (p ->> 'priceCents')::integer;
        IF v_price IS NULL OR v_price <= 0 THEN RAISE EXCEPTION 'price_required' USING ERRCODE = 'PB422'; END IF;
        IF (pr.price_min_cents IS NOT NULL AND v_price < pr.price_min_cents)
           OR (pr.price_max_cents IS NOT NULL AND v_price > pr.price_max_cents) THEN
          RAISE EXCEPTION 'price_out_of_range' USING ERRCODE = 'PB422';
        END IF;
      END IF;
      IF pr.billing = 'monthly' THEN v_qty := 1; END IF;
    ELSIF pr.kind = 'tool_addon' THEN
      v_qty := 1;
      v_price := (p ->> 'priceCents')::integer;
      v_setup := (p ->> 'setupCents')::integer;
      IF v_price IS NULL OR v_setup IS NULL THEN RAISE EXCEPTION 'price_required' USING ERRCODE = 'PB422'; END IF;
      IF v_price < pr.price_min_cents OR v_setup < pr.setup_min_cents THEN
        RAISE EXCEPTION 'below_minimum' USING ERRCODE = 'PB422';
      END IF;
    ELSIF pr.kind = 'usage_package' THEN
      v_price := pr.price_cents;
    END IF;

    INSERT INTO public.organization_products (
      org_id, product_code, source, price_cents, setup_cents, quantity, minutes, hourly_rate_cents,
      overage_cents_per_hour, allowances, note, proposed_by,
      approval_kind, approval_text, approved_by, approved_at, status)
    VALUES (
      p_org, pr.code, v_source, v_price, v_setup, v_qty, v_minutes, v_rate, v_over, v_allow,
      coalesce(p ->> 'note', ''), app.me(),
      CASE WHEN v_written IS NOT NULL THEN 'written' END, v_written,
      CASE WHEN v_written IS NOT NULL THEN app.me() END,
      CASE WHEN v_written IS NOT NULL THEN now() END,
      CASE WHEN v_written IS NOT NULL THEN 'approved' ELSE 'proposed' END)
    RETURNING id INTO v_id;
    PERFORM app.write_audit(p_org, 'product.proposed', 'organization_products', v_id::text, NULL,
      jsonb_build_object('product', pr.code, 'priceCents', v_price, 'setupCents', v_setup,
                         'quantity', v_qty, 'minutes', v_minutes, 'written', v_written IS NOT NULL));
    IF v_written IS NOT NULL THEN
      PERFORM app.write_audit(p_org, 'product.approved', 'organization_products', v_id::text, v_written,
        jsonb_build_object('kind', 'written'));
      PERFORM app.activate_product(v_id);
    END IF;
    RETURN v_id;
  END
  $$;

-- The client's owner approves (or declines) a proposal in the workspace.
CREATE FUNCTION app.answer_product(p_id uuid, p_approve boolean, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.organization_products%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.organization_products WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app.billing_viewer(r.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(r.org_id);
    -- The client's own decision: their owner, not the studio acting for them.
    IF NOT app.has_role(r.org_id, '{owner}') THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF r.status <> 'proposed' THEN RAISE EXCEPTION 'already_answered' USING ERRCODE = 'PB409'; END IF;
    IF p_approve THEN
      UPDATE public.organization_products SET status = 'approved', approval_kind = 'in_app',
        approved_by = app.me(), approved_at = now()
      WHERE id = p_id;
      PERFORM app.write_audit(r.org_id, 'product.approved', 'organization_products', p_id::text, NULL,
        jsonb_build_object('kind', 'in_app'));
      PERFORM app.activate_product(p_id);
    ELSE
      UPDATE public.organization_products SET status = 'declined', ended_reason = nullif(btrim(coalesce(p_reason, '')), '')
      WHERE id = p_id;
      PERFORM app.write_audit(r.org_id, 'product.declined', 'organization_products', p_id::text, p_reason, '{}');
    END IF;
    SELECT * INTO r FROM public.organization_products WHERE id = p_id;
    RETURN jsonb_build_object('status', r.status, 'invoiceId', r.invoice_id);
  END
  $$;

-- The studio ends a monthly product (or withdraws a proposal). Prepaid hours already paid stay usable.
CREATE FUNCTION app.end_product(p_id uuid, p_ends_on date, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r public.organization_products%ROWTYPE;
    pr public.products%ROWTYPE;
  BEGIN
    PERFORM app.require_studio_admin();
    SELECT * INTO r FROM public.organization_products WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(r.org_id);
    SELECT * INTO pr FROM public.products WHERE code = r.product_code;
    IF r.status IN ('ended', 'declined') THEN RAISE EXCEPTION 'already_ended' USING ERRCODE = 'PB409'; END IF;
    IF r.status = 'proposed' THEN
      UPDATE public.organization_products SET status = 'declined', ended_reason = coalesce(p_reason, 'Withdrawn')
      WHERE id = p_id;
    ELSIF pr.billing = 'monthly' THEN
      IF p_ends_on IS NULL OR p_ends_on < app.today() THEN RAISE EXCEPTION 'invalid_date' USING ERRCODE = 'PB422'; END IF;
      UPDATE public.organization_products SET ends_on = p_ends_on, ended_reason = p_reason,
        status = CASE WHEN p_ends_on <= app.today() THEN 'ended' ELSE status END
      WHERE id = p_id;
    ELSE
      RAISE EXCEPTION 'prepaid_cannot_end' USING ERRCODE = 'PB409';
    END IF;
    PERFORM app.write_audit(r.org_id, 'product.ended', 'organization_products', p_id::text, p_reason,
      jsonb_build_object('endsOn', p_ends_on));
  END
  $$;

------------------------------------------------------------------------------
-- Hours on products: prepaid blocks (pooled, no expiry) and monthly retainers
------------------------------------------------------------------------------

-- Hours for one organization: each prepaid pool (by product) and each active retainer this month.
CREATE FUNCTION app.product_hours(p_org uuid, p_on date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb := '[]';
  BEGIN
    IF NOT (app.billing_viewer(p_org) OR app.can_see_studio_work(p_org)
            OR current_setting('app.job_worker', true) IS NOT DISTINCT FROM 'on') THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    SELECT coalesce(jsonb_agg(x ORDER BY x ->> 'productCode'), '[]') INTO v FROM (
      SELECT jsonb_build_object(
        'kind', 'block', 'productCode', pr.code, 'name', pr.name,
        'purchasedMinutes', sum(op.minutes),
        'usedMinutes', coalesce((SELECT sum(t.minutes) FROM public.studio_time_entries t
                                 JOIN public.organization_products o2 ON o2.id = t.organization_product_id
                                 WHERE o2.org_id = p_org AND o2.product_code = pr.code AND t.voided_at IS NULL), 0),
        'pendingMinutes', coalesce((SELECT sum(o3.minutes) FROM public.organization_products o3
                                    WHERE o3.org_id = p_org AND o3.product_code = pr.code
                                      AND o3.status IN ('proposed', 'approved')), 0)) AS x
      FROM public.organization_products op JOIN public.products pr ON pr.code = op.product_code
      WHERE op.org_id = p_org AND pr.kind = 'hour_block' AND op.status IN ('active', 'ended')
      GROUP BY pr.code, pr.name
      UNION ALL
      SELECT jsonb_build_object(
        'kind', 'retainer', 'productCode', pr.code, 'name', pr.name, 'id', op.id,
        'periodStart', app.product_period_start(op.starts_on, p_on),
        'includedMinutes', op.minutes,
        'usedMinutes', coalesce((SELECT sum(t.allowance_minutes) FROM public.studio_time_entries t
                                 WHERE t.organization_product_id = op.id AND t.voided_at IS NULL
                                   AND t.period_start = app.product_period_start(op.starts_on, p_on)), 0),
        'overageMinutes', coalesce((SELECT sum(t.overage_minutes) FROM public.studio_time_entries t
                                    WHERE t.organization_product_id = op.id AND t.voided_at IS NULL
                                      AND t.period_start = app.product_period_start(op.starts_on, p_on)), 0)) AS x
      FROM public.organization_products op JOIN public.products pr ON pr.code = op.product_code
      WHERE op.org_id = p_org AND pr.kind = 'retainer' AND op.status = 'active'
    ) q;
    RETURN v;
  END
  $$;

-- The start of the monthly period that contains a date, counted from a start date.
CREATE FUNCTION app.product_period_start(p_start date, p_on date) RETURNS date
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT (p_start + make_interval(months =>
      (extract(year FROM age(p_on, p_start)) * 12 + extract(month FROM age(p_on, p_start)))::integer))::date
  $$;

-- Notify the owners when time logged crosses 75%, 90% or 100% of a block or a retainer's month.
CREATE FUNCTION app.hours_alert(p_org uuid, p_key text, p_name text, p_before integer, p_used integer,
                                p_total integer) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE t integer;
  BEGIN
    IF p_total IS NULL OR p_total <= 0 THEN RETURN; END IF;
    FOREACH t IN ARRAY ARRAY[75, 90, 100] LOOP
      IF p_before * 100 < p_total * t AND p_used * 100 >= p_total * t THEN
        PERFORM app.enqueue_job('hours.alert', p_org,
          jsonb_build_object('name', p_name, 'percent', t, 'usedMinutes', p_used, 'totalMinutes', p_total),
          now(), 'hours-alert:' || p_key || ':' || t);
      END IF;
    END LOOP;
  END
  $$;

-- For the worker's hours emails: who to tell, and where to link.
CREATE FUNCTION app.org_owner_contacts(p_org uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (SELECT jsonb_build_object('orgName', o.name, 'orgSlug', o.slug,
      'owners', coalesce((SELECT jsonb_agg(u.email::text ORDER BY u.email) FROM public.memberships m
                          JOIN public.users u ON u.id = m.user_id
                          WHERE m.org_id = o.id AND m.role = 'owner' AND m.status = 'active'
                            AND u.disabled_at IS NULL), '[]'))
            FROM public.organizations o WHERE o.id = p_org);
  END
  $$;

-- Logs studio time against a product. Prepaid hours are drawn oldest first and
-- can't go below zero; a retainer's month can go over only with an approved request.
CREATE FUNCTION app.log_product_time(p_org uuid, p_product text, p_request uuid, p_minutes integer,
                                     p_work_date date, p_description text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    pr public.products%ROWTYPE;
    op public.organization_products%ROWTYPE;
    v_req public.service_requests%ROWTYPE;
    v_left integer := p_minutes;
    v_take integer;
    v_used integer;
    v_avail integer;
    v_start date;
    v_allow integer;
    v_over integer;
    v_used_req integer;
    v_purchased integer;
    v_ids uuid[] := '{}';
    v_id uuid;
  BEGIN
    PERFORM app.require_studio_admin();
    IF p_minutes IS NULL OR p_minutes < 1 OR p_minutes > 1440 THEN
      RAISE EXCEPTION 'invalid_minutes' USING ERRCODE = 'PB422';
    END IF;
    IF p_work_date IS NULL OR p_work_date > current_date + 1 THEN
      RAISE EXCEPTION 'invalid_date' USING ERRCODE = 'PB422';
    END IF;
    IF length(btrim(coalesce(p_description, ''))) < 1 THEN
      RAISE EXCEPTION 'description_required' USING ERRCODE = 'PB422';
    END IF;
    PERFORM 1 FROM public.organizations WHERE id = p_org FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(p_org);
    SELECT * INTO pr FROM public.products WHERE code = p_product AND kind IN ('hour_block', 'retainer');
    IF NOT FOUND THEN RAISE EXCEPTION 'unknown_product' USING ERRCODE = 'PB422'; END IF;

    IF pr.kind = 'hour_block' THEN
      SELECT coalesce(sum(minutes), 0) INTO v_purchased FROM public.organization_products
      WHERE org_id = p_org AND product_code = pr.code AND status IN ('active', 'ended');
      FOR op IN SELECT * FROM public.organization_products
                WHERE org_id = p_org AND product_code = pr.code AND status IN ('active', 'ended')
                ORDER BY starts_on, created_at LOOP
        EXIT WHEN v_left = 0;
        SELECT coalesce(sum(minutes), 0) INTO v_used FROM public.studio_time_entries
        WHERE organization_product_id = op.id AND voided_at IS NULL;
        v_avail := op.minutes - v_used;
        CONTINUE WHEN v_avail <= 0;
        v_take := least(v_avail, v_left);
        INSERT INTO public.studio_time_entries (org_id, service_request_id, work_date, minutes, category,
          allowance_minutes, overage_minutes, period_start, description, created_by, organization_product_id)
        VALUES (p_org, NULL, p_work_date, v_take, 'product', v_take, 0, NULL, btrim(p_description), app.me(), op.id)
        RETURNING id INTO v_id;
        v_ids := v_ids || v_id;
        v_left := v_left - v_take;
      END LOOP;
      IF v_left > 0 THEN
        -- No hours are taken unless all of them fit: the client buys more first.
        RAISE EXCEPTION 'hours_exhausted' USING ERRCODE = 'PB409';
      END IF;
      SELECT coalesce(sum(t.minutes), 0) INTO v_used FROM public.studio_time_entries t
      JOIN public.organization_products o2 ON o2.id = t.organization_product_id
      WHERE o2.org_id = p_org AND o2.product_code = pr.code AND t.voided_at IS NULL;
      PERFORM app.hours_alert(p_org, p_org::text || ':' || pr.code || ':' || v_purchased, pr.name,
                              v_used - p_minutes, v_used, v_purchased);
      PERFORM app.write_audit(p_org, 'studio_time.logged', 'studio_time_entries', v_ids[1]::text, NULL,
        jsonb_build_object('product', pr.code, 'minutes', p_minutes));
      RETURN jsonb_build_object('ids', to_jsonb(v_ids), 'category', 'product', 'allowanceMinutes', p_minutes,
                                'overageMinutes', 0, 'remainingMinutes', v_purchased - v_used);
    END IF;

    -- A retainer.
    SELECT * INTO op FROM public.organization_products
    WHERE org_id = p_org AND product_code = pr.code AND status = 'active'
    ORDER BY starts_on DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'no_active_product' USING ERRCODE = 'PB409'; END IF;
    v_start := app.product_period_start(op.starts_on, p_work_date);
    IF op.minutes IS NULL THEN
      v_allow := p_minutes; v_over := 0;
    ELSE
      SELECT coalesce(sum(allowance_minutes), 0) INTO v_used FROM public.studio_time_entries
      WHERE organization_product_id = op.id AND period_start = v_start AND voided_at IS NULL;
      v_allow := least(p_minutes, greatest(op.minutes - v_used, 0));
      v_over := p_minutes - v_allow;
    END IF;
    IF v_over > 0 THEN
      IF p_request IS NULL THEN RAISE EXCEPTION 'overage_not_approved' USING ERRCODE = 'PB409'; END IF;
      SELECT * INTO v_req FROM public.service_requests WHERE id = p_request AND org_id = p_org;
      IF NOT FOUND OR v_req.organization_product_id IS DISTINCT FROM op.id
         OR v_req.status NOT IN ('approved', 'in_progress', 'done') THEN
        RAISE EXCEPTION 'overage_not_approved' USING ERRCODE = 'PB409';
      END IF;
      SELECT coalesce(sum(overage_minutes), 0) INTO v_used_req FROM public.studio_time_entries
      WHERE service_request_id = p_request AND voided_at IS NULL;
      IF v_used_req + v_over > v_req.approved_overage_minutes THEN
        RAISE EXCEPTION 'overage_not_approved' USING ERRCODE = 'PB409';
      END IF;
    END IF;
    INSERT INTO public.studio_time_entries (org_id, service_request_id, work_date, minutes, category,
      allowance_minutes, overage_minutes, period_start, description, created_by, organization_product_id)
    VALUES (p_org, p_request, p_work_date, p_minutes, 'product', v_allow, v_over, v_start, btrim(p_description),
            app.me(), op.id)
    RETURNING id INTO v_id;
    IF op.minutes IS NOT NULL THEN
      SELECT coalesce(sum(allowance_minutes), 0) INTO v_used FROM public.studio_time_entries
      WHERE organization_product_id = op.id AND period_start = v_start AND voided_at IS NULL;
      PERFORM app.hours_alert(p_org, op.id::text || ':' || v_start, pr.name, v_used - v_allow, v_used, op.minutes);
    END IF;
    PERFORM app.write_audit(p_org, 'studio_time.logged', 'studio_time_entries', v_id::text, NULL,
      jsonb_build_object('product', pr.code, 'minutes', p_minutes, 'overageMinutes', v_over));
    RETURN jsonb_build_object('ids', jsonb_build_array(v_id), 'category', 'product', 'allowanceMinutes', v_allow,
                              'overageMinutes', v_over,
                              'remainingMinutes', CASE WHEN op.minutes IS NULL THEN NULL
                                                       ELSE greatest(op.minutes - v_used, 0) END);
  END
  $$;

-- Scopes a request for retainer time beyond this month's hours. Its overage
-- needs the client's written approval, like plan time.
CREATE FUNCTION app.scope_product_request(p_id uuid, p_product text, p_estimate_minutes integer, p_note text)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r public.service_requests%ROWTYPE;
    op public.organization_products%ROWTYPE;
    v_tz text;
    v_start date;
    v_used integer;
    v_over integer;
  BEGIN
    PERFORM app.require_studio_admin();
    SELECT * INTO r FROM public.service_requests WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF r.status NOT IN ('requested', 'awaiting_approval') THEN
      RAISE EXCEPTION 'already_scoped' USING ERRCODE = 'PB409';
    END IF;
    IF p_estimate_minutes IS NULL OR p_estimate_minutes < 1 OR p_estimate_minutes > 100000 THEN
      RAISE EXCEPTION 'invalid_estimate' USING ERRCODE = 'PB422';
    END IF;
    SELECT op2.* INTO op FROM public.organization_products op2 JOIN public.products pr ON pr.code = op2.product_code
    WHERE op2.org_id = r.org_id AND op2.product_code = p_product AND pr.kind = 'retainer' AND op2.status = 'active'
    ORDER BY op2.starts_on DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'no_active_product' USING ERRCODE = 'PB409'; END IF;
    SELECT timezone INTO v_tz FROM public.organizations WHERE id = r.org_id;
    v_start := app.product_period_start(op.starts_on, (now() AT TIME ZONE v_tz)::date);
    IF op.minutes IS NULL THEN
      v_over := 0;
    ELSE
      SELECT coalesce(sum(allowance_minutes), 0) INTO v_used FROM public.studio_time_entries
      WHERE organization_product_id = op.id AND period_start = v_start AND voided_at IS NULL;
      v_over := greatest(p_estimate_minutes - greatest(op.minutes - v_used, 0), 0);
    END IF;
    UPDATE public.service_requests SET
      organization_product_id = op.id,
      estimate_minutes = p_estimate_minutes,
      scope_note = nullif(btrim(coalesce(p_note, '')), ''),
      estimated_overage_minutes = v_over,
      overage_rate_cents_per_hour = op.overage_cents_per_hour,
      status = CASE WHEN v_over = 0 THEN 'approved' ELSE 'awaiting_approval' END,
      approval_kind = CASE WHEN v_over = 0 THEN 'within_allowance' END,
      approved_at = CASE WHEN v_over = 0 THEN now() END,
      approved_by = NULL, approval_text = NULL, approved_overage_minutes = 0
    WHERE id = r.id;
    PERFORM set_config('app.org_id', r.org_id::text, true);
    PERFORM app.write_audit(r.org_id, 'service_request.scoped', 'service_requests', r.id::text, NULL,
      jsonb_build_object('estimate_minutes', p_estimate_minutes, 'overage_minutes', v_over, 'product', p_product));
    RETURN jsonb_build_object('status', CASE WHEN v_over = 0 THEN 'approved' ELSE 'awaiting_approval' END,
                              'overageMinutes', v_over, 'orgId', r.org_id);
  END
  $$;

------------------------------------------------------------------------------
-- Billing: the 10% annual line, and monthly product invoices
------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.run_billing() RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    s public.subscriptions%ROWTYPE;
    op public.organization_products%ROWTYPE;
    v_today date := app.today();
    v_billed integer;
    v_start date;
    v_end date;
    v_price jsonb;
    v_lines jsonb;
    v_plan text;
    v_issued integer := 0;
    v_ended integer := 0;
    v_months integer;
    v_guard integer;
    v_legacy boolean;
    v_qty integer;
    v_org uuid;
    v_name text;
    v_unit integer;
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.subscriptions SET status = 'ended', ended_at = now()
    WHERE status = 'cancelled' AND cancel_effective_on <= v_today;
    GET DIAGNOSTICS v_ended = ROW_COUNT;

    FOR s IN SELECT * FROM public.subscriptions WHERE status IN ('active', 'cancelled') ORDER BY created_at LOOP
      v_guard := 0;
      LOOP
        v_guard := v_guard + 1;
        EXIT WHEN v_guard > 24;
        v_billed := app.months_billed(s.id);
        v_start := (s.starts_on + make_interval(months => v_billed))::date;
        EXIT WHEN v_start > v_today;
        EXIT WHEN s.status = 'cancelled' AND v_start >= s.cancel_effective_on;
        v_price := app.subscription_price(s.id, v_start);
        v_months := (v_price ->> 'periodMonths')::integer;
        v_end := (v_start + make_interval(months => v_months) - interval '1 day')::date;
        v_legacy := v_months = 12 AND s.annual_discount_percent IS NULL;
        -- Months charged on each line: 10 under the old annual rule, else the period's months.
        v_qty := CASE WHEN v_legacy THEN 10 ELSE v_months END;
        SELECT name INTO v_plan FROM public.plans WHERE code = s.plan_code;
        v_lines := jsonb_build_array(jsonb_build_object(
          'description', v_plan || ' plan' ||
            CASE WHEN (v_price ->> 'founding')::boolean THEN ' (founding rate)' ELSE '' END ||
            CASE WHEN v_legacy THEN ', 12 months for the price of 10'
                 WHEN v_months = 12 THEN ', 12 months' ELSE '' END ||
            ', ' || to_char(v_start, 'Mon FMDD, YYYY') || ' to ' || to_char(v_end, 'Mon FMDD, YYYY'),
          'quantity', v_qty,
          'unitCents', (v_price ->> 'baseCents')::integer));
        IF (v_price ->> 'discountCents')::integer > 0 THEN
          v_lines := v_lines || jsonb_build_object(
            'description', 'Coupon ' || s.coupon_code || ' (' || (v_price ->> 'couponPercent') || '% off)',
            'quantity', v_qty,
            'unitCents', -(v_price ->> 'discountCents')::integer);
        END IF;
        IF s.extra_users > 0 THEN
          v_lines := v_lines || jsonb_build_object(
            'description', 'Additional users beyond the 5 included',
            'quantity', s.extra_users * v_qty,
            'unitCents', s.extra_user_price_cents);
        END IF;
        IF (v_price ->> 'annualDiscountCents')::integer > 0 THEN
          v_lines := v_lines || jsonb_build_object(
            'description', 'The year paid upfront (' || trim_scale(s.annual_discount_percent)::text || '% off)',
            'unitCents', -(v_price ->> 'annualDiscountCents')::integer);
        END IF;
        IF v_billed = 0 AND s.setup_fee_cents > 0 THEN
          v_lines := v_lines || jsonb_build_object('description', 'Setup fee', 'unitCents', s.setup_fee_cents);
        END IF;
        IF v_billed = 0 AND s.website_paid_upfront AND s.website_value_cents > 0 THEN
          v_lines := v_lines || jsonb_build_object('description', 'Website, paid upfront', 'unitCents', s.website_value_cents);
        END IF;
        PERFORM app.create_billing_invoice(s.org_id, s.id, 'subscription', v_start, v_end, v_months,
                                           v_start + 7, v_lines);
        v_issued := v_issued + 1;
      END LOOP;
    END LOOP;

    -- Monthly products: each is billed from its own start date, every month it
    -- has started. One invoice per organization per run. No annual discount.
    UPDATE public.organization_products SET status = 'ended'
    WHERE status = 'active' AND ends_on IS NOT NULL AND ends_on <= v_today;
    v_org := NULL;
    v_lines := '[]';
    FOR op IN
      SELECT o.* FROM public.organization_products o JOIN public.products pr ON pr.code = o.product_code
      WHERE pr.billing = 'monthly' AND o.status IN ('active', 'ended') AND o.starts_on IS NOT NULL
        AND o.price_cents > 0
        AND coalesce(o.billed_through + 1, o.starts_on) <= least(v_today, coalesce(o.ends_on - 1, v_today))
      ORDER BY o.org_id, o.starts_on, o.created_at
    LOOP
      IF v_org IS NOT NULL AND v_org <> op.org_id AND jsonb_array_length(v_lines) > 0 THEN
        PERFORM app.create_billing_invoice(v_org, NULL, 'addon', NULL, NULL, 0, v_today + 7, v_lines);
        v_issued := v_issued + 1;
        v_lines := '[]';
      END IF;
      v_org := op.org_id;
      SELECT name INTO v_name FROM public.products WHERE code = op.product_code;
      v_unit := op.price_cents;
      v_start := coalesce(op.billed_through + 1, op.starts_on);
      v_guard := 0;
      WHILE v_start <= v_today AND (op.ends_on IS NULL OR v_start < op.ends_on) AND v_guard < 24 LOOP
        v_guard := v_guard + 1;
        v_end := (v_start + interval '1 month' - interval '1 day')::date;
        v_lines := v_lines || jsonb_build_object(
          'description', v_name || CASE WHEN op.source = 'upgrade' THEN ' (plan upgrade)' ELSE '' END ||
                         ', ' || to_char(v_start, 'Mon FMDD, YYYY') || ' to ' || to_char(v_end, 'Mon FMDD, YYYY'),
          'quantity', op.quantity, 'unitCents', v_unit);
        UPDATE public.organization_products SET billed_through = v_end WHERE id = op.id;
        v_start := v_end + 1;
      END LOOP;
    END LOOP;
    IF v_org IS NOT NULL AND jsonb_array_length(v_lines) > 0 THEN
      PERFORM app.create_billing_invoice(v_org, NULL, 'addon', NULL, NULL, 0, v_today + 7, v_lines);
      v_issued := v_issued + 1;
    END IF;
    RETURN jsonb_build_object('issued', v_issued, 'ended', v_ended);
  END
  $$;

------------------------------------------------------------------------------
-- Owners and grants
------------------------------------------------------------------------------

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.product_modules(uuid)', 'app.studio_time_request_guard()', 'app.require_coupon_for_new(text)', 'app.require_quote_price(text, integer)',
    'app.product_one_time_lines(public.organization_products)', 'app.activate_product(uuid)',
    'app.billing_invoices_products()', 'app.propose_product(uuid, jsonb)', 'app.answer_product(uuid, boolean, text)',
    'app.end_product(uuid, date, text)', 'app.product_hours(uuid, date)', 'app.hours_alert(uuid, text, text, integer, integer, integer)',
    'app.log_product_time(uuid, text, uuid, integer, date, text)',
    'app.scope_product_request(uuid, text, integer, text)', 'app.org_owner_contacts(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.is_allowance_key(text), app.valid_allowances(jsonb),
  app.product_period_start(date, date) TO app_definer, app_user;
GRANT EXECUTE ON FUNCTION app.has_role(uuid, member_role[]), app.can_see_studio_work(uuid),
  app.require_org_context(uuid), app.enqueue_job(text, uuid, jsonb, timestamptz, text) TO app_definer;

-- Only what the API calls directly.
GRANT EXECUTE ON FUNCTION
  app.product_modules(uuid), app.propose_product(uuid, jsonb), app.answer_product(uuid, boolean, text),
  app.end_product(uuid, date, text), app.product_hours(uuid, date),
  app.log_product_time(uuid, text, uuid, integer, date, text), app.scope_product_request(uuid, text, integer, text),
  app.org_owner_contacts(uuid)
  TO app_user;
