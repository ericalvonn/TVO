-- 0011: Money. Proof & Batter's plans billed from our own ledger (subscriptions,
-- founding rates, coupons, terms, cancellation balances, billing invoices and
-- payment_records), and each organization's own invoices, payments and
-- donations, paid on hosted processor pages into the organization's own
-- account. Card numbers never reach us: payments hold processor references.
--
-- Who sees what:
--   subscriptions, billing invoices, payment_records   the org's owner; studio admins
--   processor account                                    the org's owner (or support access); studio admins see status
--   invoices, payments, donations                        owners and managers (or support access);
--                                                        portal members see their own invoices and gifts
-- Plan changes go through subscriptions, which set organizations.plan_code, so
-- modules switch on and off by plan with no other step.

------------------------------------------------------------------------------
-- Helpers
------------------------------------------------------------------------------

-- Today in Houston: billing dates, due dates and receipts use the studio's calendar.
CREATE FUNCTION app.today() RETURNS date
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT (now() AT TIME ZONE 'America/Chicago')::date $$;

-- Sees the organization's Proof & Batter billing: its owner, or a studio admin.
CREATE FUNCTION app.billing_viewer(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.in_org(p_org) AND (app.has_role(p_org, '{owner}') OR app.is_studio_admin()) $$;

-- Runs the organization's invoices and donations: owners and managers, or support access.
CREATE FUNCTION app.money_manager(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.can_manage(p_org) $$;

CREATE FUNCTION app.term_months(p_term text) RETURNS integer
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT CASE p_term WHEN '12_month' THEN 12 WHEN '6_month' THEN 6 WHEN '3_month_min' THEN 3 ELSE NULL END
  $$;

CREATE FUNCTION app.money_text(p_cents bigint) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT '$' || to_char(p_cents / 100.0, 'FM999,999,990.00') $$;

-- Receipts to donors are service email, with a consent record like every other contact.
ALTER TABLE consents DROP CONSTRAINT consents_source_check;
ALTER TABLE consents ADD CONSTRAINT consents_source_check
  CHECK (source IN ('form', 'booking', 'event', 'newsletter', 'portal', 'manual', 'import', 'unsubscribe',
                    'complaint', 'backfill', 'donation'));

-- Donor records can come from a gift.
ALTER TABLE contacts DROP CONSTRAINT contacts_source_check;
ALTER TABLE contacts ADD CONSTRAINT contacts_source_check
  CHECK (source IN ('manual', 'form', 'import', 'portal', 'booking', 'event', 'newsletter', 'donation'));

------------------------------------------------------------------------------
-- Proof & Batter's plans: coupons, subscriptions, billing invoices
------------------------------------------------------------------------------

-- Coupons are data. The nonprofit coupon takes 10% off monthly plans.
CREATE TABLE coupons (
  code        text PRIMARY KEY CHECK (code ~ '^[A-Z0-9_]{2,40}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  percent_off integer NOT NULL CHECK (percent_off BETWEEN 1 AND 100),
  applies_to  text NOT NULL DEFAULT 'plans' CHECK (applies_to IN ('plans', 'projects')),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES organizations(id),
  plan_code              text NOT NULL REFERENCES plans(code),
  status                 text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'ended')),
  -- 12-month (no setup fee), 6-month ($500 setup fee), month-to-month (website paid upfront),
  -- 3-month minimum (existing website).
  term                   text NOT NULL CHECK (term IN ('12_month', '6_month', 'month_to_month', '3_month_min')),
  billing                text NOT NULL DEFAULT 'monthly' CHECK (billing IN ('monthly', 'annual')),
  starts_on              date NOT NULL,
  term_ends_on           date,
  list_price_cents       integer NOT NULL CHECK (list_price_cents >= 0),
  -- A founding rate: a locked price with an end date.
  founding_price_cents   integer CHECK (founding_price_cents >= 0),
  founding_until         date,
  coupon_code            text REFERENCES coupons(code),
  setup_fee_cents        integer NOT NULL DEFAULT 0 CHECK (setup_fee_cents >= 0),
  website_value_cents    integer NOT NULL DEFAULT 0 CHECK (website_value_cents >= 0),
  website_paid_upfront   boolean NOT NULL DEFAULT false,
  extra_users            integer NOT NULL DEFAULT 0 CHECK (extra_users BETWEEN 0 AND 500),
  extra_user_price_cents integer NOT NULL DEFAULT 1000 CHECK (extra_user_price_cents >= 0),
  cancel_effective_on    date,
  cancelled_at           timestamptz,
  cancel_reason          text NOT NULL DEFAULT '' CHECK (length(cancel_reason) <= 1000),
  cancellation_balance_cents integer CHECK (cancellation_balance_cents >= 0),
  ended_at               timestamptz,
  created_by             uuid REFERENCES users(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CHECK ((founding_price_cents IS NULL) = (founding_until IS NULL)),
  CHECK (billing = 'monthly' OR term = '12_month'),
  CHECK (status <> 'active' OR (cancelled_at IS NULL AND ended_at IS NULL)),
  CHECK (status <> 'cancelled' OR (cancel_effective_on IS NOT NULL AND cancelled_at IS NOT NULL))
);
-- One live subscription per organization.
CREATE UNIQUE INDEX subscriptions_one_live ON subscriptions (org_id) WHERE status IN ('active', 'cancelled');
CREATE TRIGGER subscriptions_touch BEFORE UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE billing_invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  subscription_id  uuid,
  number           text NOT NULL UNIQUE,
  kind             text NOT NULL CHECK (kind IN ('subscription', 'setup', 'cancellation', 'overage', 'other')),
  period_start     date,
  period_end       date,
  months           integer NOT NULL DEFAULT 0 CHECK (months BETWEEN 0 AND 12),
  issued_on        date NOT NULL,
  due_on           date NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'void')),
  total_cents      integer NOT NULL CHECK (total_cents >= 0),
  paid_on          date,
  paid_at          timestamptz,
  payment_ref      text,
  voided_at        timestamptz,
  void_reason      text NOT NULL DEFAULT '' CHECK (length(void_reason) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, subscription_id) REFERENCES subscriptions (org_id, id),
  CHECK (due_on >= issued_on),
  CHECK ((status = 'paid') = (paid_on IS NOT NULL)),
  CHECK ((status = 'void') = (voided_at IS NOT NULL)),
  CHECK ((period_start IS NULL) = (period_end IS NULL))
);
CREATE INDEX billing_invoices_org ON billing_invoices (org_id, issued_on DESC);
CREATE TRIGGER billing_invoices_touch BEFORE UPDATE ON billing_invoices
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE billing_invoice_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  invoice_id   uuid NOT NULL,
  position     integer NOT NULL DEFAULT 0,
  description  text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 300),
  quantity     integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 10000),
  unit_cents   integer NOT NULL,
  amount_cents integer NOT NULL,
  FOREIGN KEY (org_id, invoice_id) REFERENCES billing_invoices (org_id, id) ON DELETE CASCADE,
  CHECK (amount_cents = quantity * unit_cents)
);
CREATE INDEX billing_invoice_lines_invoice ON billing_invoice_lines (invoice_id, position);

-- Every Proof & Batter invoice to an organization, and when it was paid: the
-- source for business credit reporting (off until about 20 paying clients).
CREATE TABLE payment_records (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  billing_invoice_id uuid NOT NULL UNIQUE,
  amount_cents       integer NOT NULL CHECK (amount_cents >= 0),
  due_on             date NOT NULL,
  paid_on            date,
  -- Negative when paid early.
  days_late          integer,
  status             text NOT NULL CHECK (status IN ('open', 'paid', 'void')),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, billing_invoice_id) REFERENCES billing_invoices (org_id, id),
  CHECK ((status = 'paid') = (paid_on IS NOT NULL AND days_late IS NOT NULL))
);

CREATE SEQUENCE billing_invoice_number;

------------------------------------------------------------------------------
-- Each organization's payment account and its own invoices, payments, donations
------------------------------------------------------------------------------

-- The organization's own processor account (Stripe Connect Standard). Money goes
-- straight to it; Proof & Batter never holds client money.
CREATE TABLE processor_accounts (
  org_id            uuid PRIMARY KEY REFERENCES organizations(id),
  provider          text NOT NULL CHECK (provider ~ '^[a-z]{2,20}$'),
  account_ref       text NOT NULL CHECK (length(account_ref) BETWEEN 1 AND 200),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'restricted', 'disconnected')),
  charges_enabled   boolean NOT NULL DEFAULT false,
  details_submitted boolean NOT NULL DEFAULT false,
  connected_by      uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, account_ref)
);
CREATE TRIGGER processor_accounts_touch BEFORE UPDATE ON processor_accounts
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Invoices, estimates and deposits an organization sends its own customers.
CREATE TABLE invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  kind             text NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'estimate', 'deposit')),
  number           text CHECK (number ~ '^(INV|EST)-[0-9]{4,}$'),
  contact_id       uuid NOT NULL,
  title            text NOT NULL DEFAULT '' CHECK (length(title) <= 200),
  memo             text NOT NULL DEFAULT '' CHECK (length(memo) <= 2000),
  status           text NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'sent', 'accepted', 'declined', 'paid', 'void')),
  discount_percent integer NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  subtotal_cents   integer NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  discount_cents   integer NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents      integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  amount_paid_cents integer NOT NULL DEFAULT 0 CHECK (amount_paid_cents >= 0),
  issued_on        date,
  due_on           date,
  from_estimate_id uuid,
  sent_at          timestamptz,
  accepted_at      timestamptz,
  paid_at          timestamptz,
  voided_at        timestamptz,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, number),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, from_estimate_id) REFERENCES invoices (org_id, id),
  CHECK (status = 'draft' OR number IS NOT NULL),
  CHECK (kind = 'estimate' OR status NOT IN ('accepted', 'declined')),
  CHECK (kind <> 'estimate' OR status <> 'paid'),
  CHECK (due_on IS NULL OR issued_on IS NULL OR due_on >= issued_on),
  CHECK (NOT app.has_account_number(memo) AND NOT app.has_account_number(title))
);
CREATE INDEX invoices_org ON invoices (org_id, created_at DESC);
CREATE INDEX invoices_contact ON invoices (contact_id);
CREATE TRIGGER invoices_touch BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE invoice_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  invoice_id   uuid NOT NULL,
  position     integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  description  text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 300),
  quantity     numeric(10, 2) NOT NULL DEFAULT 1 CHECK (quantity > 0 AND quantity <= 100000),
  unit_cents   integer NOT NULL CHECK (abs(unit_cents) <= 100000000),
  amount_cents integer NOT NULL DEFAULT 0,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, invoice_id) REFERENCES invoices (org_id, id) ON DELETE CASCADE,
  CHECK (NOT app.has_account_number(description))
);
CREATE INDEX invoice_lines_invoice ON invoice_lines (invoice_id, position);

CREATE TABLE recurring_donations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  contact_id    uuid,
  donor_name    text NOT NULL CHECK (length(btrim(donor_name)) BETWEEN 1 AND 200),
  donor_email   citext NOT NULL CHECK (donor_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length(donor_email) <= 254),
  amount_cents  integer NOT NULL CHECK (amount_cents BETWEEN 100 AND 10000000),
  fund          text NOT NULL DEFAULT '' CHECK (length(fund) <= 120),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'cancelled')),
  provider      text,
  provider_ref  text,
  started_at    timestamptz,
  cancelled_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (provider, provider_ref),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE TRIGGER recurring_donations_touch BEFORE UPDATE ON recurring_donations
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE donations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  contact_id     uuid,
  recurring_id   uuid,
  donor_name     text NOT NULL CHECK (length(btrim(donor_name)) BETWEEN 1 AND 200),
  donor_email    citext CHECK (donor_email IS NULL OR (donor_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length(donor_email) <= 254)),
  amount_cents   integer NOT NULL CHECK (amount_cents BETWEEN 100 AND 10000000),
  fund           text NOT NULL DEFAULT '' CHECK (length(fund) <= 120),
  note           text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  -- online: through the processor. cash, check, other: recorded by hand.
  method         text NOT NULL DEFAULT 'online' CHECK (method IN ('online', 'cash', 'check', 'other')),
  source         text NOT NULL DEFAULT 'widget' CHECK (source IN ('widget', 'portal', 'manual')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded')),
  anonymous      boolean NOT NULL DEFAULT false,
  received_on    date,
  receipt_number text,
  receipt_sent_at timestamptz,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, receipt_number),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, recurring_id) REFERENCES recurring_donations (org_id, id),
  CHECK ((status = 'succeeded') = (received_on IS NOT NULL) OR status = 'refunded'),
  CHECK (method = 'online' OR source = 'manual'),
  CHECK (NOT app.has_account_number(note) AND NOT app.has_account_number(fund))
);
CREATE INDEX donations_org ON donations (org_id, created_at DESC);
CREATE INDEX donations_contact ON donations (contact_id);
CREATE TRIGGER donations_touch BEFORE UPDATE ON donations FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Payment attempts on the processor: references and status only, never card numbers.
CREATE TABLE payments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  purpose            text NOT NULL CHECK (purpose IN ('invoice', 'donation', 'billing')),
  invoice_id         uuid,
  donation_id        uuid,
  billing_invoice_id uuid,
  provider           text NOT NULL CHECK (provider ~ '^[a-z]{2,20}$'),
  provider_ref       text NOT NULL CHECK (length(provider_ref) BETWEEN 1 AND 200),
  amount_cents       integer NOT NULL CHECK (amount_cents > 0),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded')),
  pay_url            text CHECK (length(pay_url) <= 2000),
  succeeded_at       timestamptz,
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_ref),
  FOREIGN KEY (org_id, invoice_id) REFERENCES invoices (org_id, id),
  FOREIGN KEY (org_id, donation_id) REFERENCES donations (org_id, id),
  FOREIGN KEY (org_id, billing_invoice_id) REFERENCES billing_invoices (org_id, id),
  CHECK (num_nonnulls(invoice_id, donation_id, billing_invoice_id) = 1),
  CHECK ((purpose = 'invoice') = (invoice_id IS NOT NULL)),
  CHECK ((purpose = 'donation') = (donation_id IS NOT NULL)),
  CHECK ((purpose = 'billing') = (billing_invoice_id IS NOT NULL))
);
CREATE INDEX payments_invoice ON payments (invoice_id);
CREATE TRIGGER payments_touch BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

------------------------------------------------------------------------------
-- Subscriptions: plan changes switch modules
------------------------------------------------------------------------------

CREATE FUNCTION app.subscriptions_before() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public
  AS $$
  DECLARE v_months integer := app.term_months(NEW.term);
  BEGIN
    NEW.term_ends_on := CASE WHEN v_months IS NULL THEN NULL
                             ELSE (NEW.starts_on + make_interval(months => v_months) - interval '1 day')::date END;
    IF TG_OP = 'UPDATE' AND OLD.status = 'ended' THEN
      RAISE EXCEPTION 'subscription_ended' USING ERRCODE = 'PB409';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER subscriptions_before BEFORE INSERT OR UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.subscriptions_before();

-- The live subscription decides the organization's plan, and so its modules.
CREATE FUNCTION app.subscriptions_after() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.status IN ('active', 'cancelled') THEN
      UPDATE public.organizations SET plan_code = NEW.plan_code
      WHERE id = NEW.org_id AND plan_code IS DISTINCT FROM NEW.plan_code;
    ELSIF NEW.status = 'ended' AND (TG_OP = 'INSERT' OR OLD.status <> 'ended') THEN
      UPDATE public.organizations SET plan_code = NULL WHERE id = NEW.org_id;
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER subscriptions_after AFTER INSERT OR UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.subscriptions_after();

-- What one month costs on a date: the founding rate while it lasts, else the
-- list price; the coupon off that; plus extra users.
CREATE FUNCTION app.subscription_price(p_sub uuid, p_on date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    s public.subscriptions%ROWTYPE;
    v_base integer;
    v_founding boolean;
    v_pct integer := 0;
    v_discount integer;
    v_users integer;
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
    RETURN jsonb_build_object(
      'baseCents', v_base, 'founding', v_founding, 'couponPercent', coalesce(v_pct, 0),
      'discountCents', v_discount, 'extraUsersCents', v_users,
      'monthlyCents', v_base - v_discount + v_users,
      -- Annual billing: pay 10 months, get 12.
      'periodCents', CASE WHEN s.billing = 'annual' THEN (v_base - v_discount + v_users) * 10
                          ELSE v_base - v_discount + v_users END,
      'periodMonths', CASE WHEN s.billing = 'annual' THEN 12 ELSE 1 END);
  END
  $$;

-- Months already billed for a subscription (non-void plan invoices).
CREATE FUNCTION app.months_billed(p_sub uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(sum(months), 0)::integer FROM public.billing_invoices
    WHERE subscription_id = p_sub AND kind = 'subscription' AND status <> 'void'
  $$;

-- The unpaid share of the included website, spread evenly over the term:
-- website value × months not yet billed ÷ term months. Nothing is owed on a
-- month-to-month plan (website paid upfront) or a 3-month minimum (existing site).
CREATE FUNCTION app.cancellation_balance(p_sub uuid) RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    s public.subscriptions%ROWTYPE;
    v_term integer;
    v_left integer;
  BEGIN
    SELECT * INTO s FROM public.subscriptions WHERE id = p_sub;
    IF NOT FOUND THEN RETURN 0; END IF;
    v_term := app.term_months(s.term);
    IF v_term IS NULL OR s.term = '3_month_min' OR s.website_paid_upfront OR s.website_value_cents = 0 THEN
      RETURN 0;
    END IF;
    v_left := greatest(v_term - app.months_billed(p_sub), 0);
    RETURN round(s.website_value_cents::numeric * v_left / v_term)::integer;
  END
  $$;

-- Studio admins start, change and cancel plans. Each change is audited.
CREATE FUNCTION app.require_studio_admin() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
  END
  $$;

CREATE FUNCTION app.start_subscription(p_org uuid, p jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_plan public.plans%ROWTYPE;
    v_id uuid;
    v_term text := coalesce(p ->> 'term', '12_month');
  BEGIN
    PERFORM app.require_studio_admin();
    PERFORM app.require_org_context(p_org);
    IF EXISTS (SELECT 1 FROM public.subscriptions WHERE org_id = p_org AND status IN ('active', 'cancelled')) THEN
      RAISE EXCEPTION 'already_subscribed' USING ERRCODE = 'PB409';
    END IF;
    SELECT * INTO v_plan FROM public.plans WHERE code = p ->> 'planCode' AND active;
    IF NOT FOUND THEN RAISE EXCEPTION 'unknown_plan' USING ERRCODE = 'PB422'; END IF;
    INSERT INTO public.subscriptions (
      org_id, plan_code, term, billing, starts_on, list_price_cents, founding_price_cents, founding_until,
      coupon_code, setup_fee_cents, website_value_cents, website_paid_upfront, extra_users, created_by)
    VALUES (
      p_org, v_plan.code, v_term, coalesce(p ->> 'billing', 'monthly'),
      coalesce((p ->> 'startsOn')::date, app.today()),
      coalesce((p ->> 'listPriceCents')::integer, v_plan.monthly_price_cents),
      (p ->> 'foundingPriceCents')::integer, (p ->> 'foundingUntil')::date,
      nullif(p ->> 'couponCode', ''),
      coalesce((p ->> 'setupFeeCents')::integer, CASE WHEN v_term = '6_month' THEN 50000 ELSE 0 END),
      coalesce((p ->> 'websiteValueCents')::integer,
               CASE WHEN v_term = '3_month_min' THEN 0
                    WHEN v_plan.website_pages >= 10 THEN 600000
                    WHEN v_plan.website_pages >= 5 THEN 300000 ELSE 0 END),
      coalesce((p ->> 'websitePaidUpfront')::boolean, v_term = 'month_to_month'),
      coalesce((p ->> 'extraUsers')::integer, 0),
      app.me())
    RETURNING id INTO v_id;
    PERFORM app.write_audit(p_org, 'subscription.started', 'subscriptions', v_id::text, NULL,
      jsonb_build_object('plan', v_plan.code, 'term', v_term));
    RETURN v_id;
  END
  $$;

-- Changes the plan (modules follow), price terms, coupon or extra users.
CREATE FUNCTION app.update_subscription(p_sub uuid, p jsonb) RETURNS void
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
      v_changes := v_changes || jsonb_build_object('plan', jsonb_build_array(s.plan_code, v_plan.code));
      s.plan_code := v_plan.code;
      -- A new plan is billed at its own price unless a price is given.
      s.list_price_cents := coalesce((p ->> 'listPriceCents')::integer, v_plan.monthly_price_cents);
    ELSIF p ? 'listPriceCents' THEN
      s.list_price_cents := (p ->> 'listPriceCents')::integer;
      v_changes := v_changes || jsonb_build_object('listPriceCents', s.list_price_cents);
    END IF;
    IF p ? 'couponCode' THEN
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

-- Cancels at a date. The cancellation balance is billed right away; the plan
-- (and its modules) stays on until the date, then ends.
CREATE FUNCTION app.cancel_subscription(p_sub uuid, p_effective date, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    s public.subscriptions%ROWTYPE;
    v_balance integer;
    v_inv uuid;
  BEGIN
    PERFORM app.require_studio_admin();
    SELECT * INTO s FROM public.subscriptions WHERE id = p_sub FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(s.org_id);
    IF s.status <> 'active' THEN RAISE EXCEPTION 'subscription_not_active' USING ERRCODE = 'PB409'; END IF;
    IF p_effective IS NULL OR p_effective < app.today() THEN
      RAISE EXCEPTION 'invalid_date' USING ERRCODE = 'PB422';
    END IF;
    v_balance := app.cancellation_balance(p_sub);
    UPDATE public.subscriptions SET status = 'cancelled', cancel_effective_on = p_effective,
      cancelled_at = now(), cancel_reason = coalesce(p_reason, ''), cancellation_balance_cents = v_balance
    WHERE id = p_sub;
    IF v_balance > 0 THEN
      v_inv := app.create_billing_invoice(s.org_id, p_sub, 'cancellation', NULL, NULL, 0, app.today() + 15,
        jsonb_build_array(jsonb_build_object(
          'description', 'Early cancellation: unpaid share of the included website',
          'unitCents', v_balance)));
    END IF;
    PERFORM app.write_audit(s.org_id, 'subscription.cancelled', 'subscriptions', p_sub::text, p_reason,
      jsonb_build_object('effectiveOn', p_effective, 'balanceCents', v_balance));
    IF p_effective <= app.today() THEN
      UPDATE public.subscriptions SET status = 'ended', ended_at = now() WHERE id = p_sub;
    END IF;
    RETURN jsonb_build_object('balanceCents', v_balance, 'invoiceId', v_inv);
  END
  $$;

------------------------------------------------------------------------------
-- Billing invoices and payment_records
------------------------------------------------------------------------------

CREATE FUNCTION app.create_billing_invoice(
  p_org uuid, p_sub uuid, p_kind text, p_start date, p_end date, p_months integer, p_due date, p_lines jsonb
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_id uuid;
    v_total integer := 0;
    l jsonb;
    i integer := 0;
  BEGIN
    IF NOT (app.is_studio_admin() OR current_setting('app.job_worker', true) IS NOT DISTINCT FROM 'on') THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
      RAISE EXCEPTION 'no_lines' USING ERRCODE = 'PB422';
    END IF;
    SELECT coalesce(sum(coalesce((x ->> 'quantity')::integer, 1) * (x ->> 'unitCents')::integer), 0)
      INTO v_total FROM jsonb_array_elements(p_lines) x;
    IF v_total < 0 THEN RAISE EXCEPTION 'negative_total' USING ERRCODE = 'PB422'; END IF;
    INSERT INTO public.billing_invoices (org_id, subscription_id, number, kind, period_start, period_end, months,
                                         issued_on, due_on, total_cents)
    VALUES (p_org, p_sub, 'PB-' || to_char(app.today(), 'YYYY') || '-' || lpad(nextval('public.billing_invoice_number')::text, 4, '0'),
            p_kind, p_start, p_end, coalesce(p_months, 0), app.today(), greatest(p_due, app.today()), v_total)
    RETURNING id INTO v_id;
    FOR l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
      i := i + 1;
      INSERT INTO public.billing_invoice_lines (org_id, invoice_id, position, description, quantity, unit_cents, amount_cents)
      VALUES (p_org, v_id, i, l ->> 'description', coalesce((l ->> 'quantity')::integer, 1), (l ->> 'unitCents')::integer,
              coalesce((l ->> 'quantity')::integer, 1) * (l ->> 'unitCents')::integer);
    END LOOP;
    IF v_total = 0 THEN
      UPDATE public.billing_invoices SET status = 'paid', paid_on = app.today(), paid_at = now() WHERE id = v_id;
    END IF;
    PERFORM app.enqueue_job('billing.issued', p_org, jsonb_build_object('invoiceId', v_id), now(), 'billing-issued:' || v_id);
    RETURN v_id;
  END
  $$;

-- Each Proof & Batter invoice keeps one payment_records row in step.
CREATE FUNCTION app.billing_invoices_after() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    INSERT INTO public.payment_records (org_id, billing_invoice_id, amount_cents, due_on, paid_on, days_late, status)
    VALUES (NEW.org_id, NEW.id, NEW.total_cents, NEW.due_on, NEW.paid_on,
            CASE WHEN NEW.paid_on IS NULL THEN NULL ELSE NEW.paid_on - NEW.due_on END, NEW.status)
    ON CONFLICT (billing_invoice_id) DO UPDATE SET amount_cents = EXCLUDED.amount_cents, due_on = EXCLUDED.due_on,
      paid_on = EXCLUDED.paid_on, days_late = EXCLUDED.days_late, status = EXCLUDED.status, updated_at = now();
    RETURN NULL;
  END
  $$;
CREATE TRIGGER billing_invoices_after AFTER INSERT OR UPDATE ON billing_invoices
  FOR EACH ROW EXECUTE FUNCTION app.billing_invoices_after();

-- The monthly run (worker): bills each live subscription for every period that
-- has started, ends cancelled plans whose date has come, and returns a count.
CREATE FUNCTION app.run_billing() RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    s public.subscriptions%ROWTYPE;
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
        SELECT name INTO v_plan FROM public.plans WHERE code = s.plan_code;
        v_lines := jsonb_build_array(jsonb_build_object(
          'description', v_plan || ' plan' ||
            CASE WHEN (v_price ->> 'founding')::boolean THEN ' (founding rate)' ELSE '' END ||
            CASE WHEN v_months = 12 THEN ', 12 months for the price of 10' ELSE '' END ||
            ', ' || to_char(v_start, 'Mon FMDD, YYYY') || ' to ' || to_char(v_end, 'Mon FMDD, YYYY'),
          'quantity', CASE WHEN v_months = 12 THEN 10 ELSE 1 END,
          'unitCents', (v_price ->> 'baseCents')::integer));
        IF (v_price ->> 'discountCents')::integer > 0 THEN
          v_lines := v_lines || jsonb_build_object(
            'description', 'Coupon ' || s.coupon_code || ' (' || (v_price ->> 'couponPercent') || '% off)',
            'quantity', CASE WHEN v_months = 12 THEN 10 ELSE 1 END,
            'unitCents', -(v_price ->> 'discountCents')::integer);
        END IF;
        IF s.extra_users > 0 THEN
          v_lines := v_lines || jsonb_build_object(
            'description', 'Additional users beyond the 5 included',
            'quantity', s.extra_users * CASE WHEN v_months = 12 THEN 10 ELSE 1 END,
            'unitCents', s.extra_user_price_cents);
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
    RETURN jsonb_build_object('issued', v_issued, 'ended', v_ended);
  END
  $$;

-- One billing run a day (worker), at the first tick after midnight in Houston.
CREATE FUNCTION app.enqueue_billing_daily() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_key text := 'billing-run:' || app.today();
  BEGIN
    PERFORM app.require_worker();
    IF EXISTS (SELECT 1 FROM public.jobs WHERE dedupe_key = v_key) THEN RETURN 0; END IF;
    PERFORM app.enqueue_job('billing.run', NULL, '{}'::jsonb, now(), v_key);
    RETURN 1;
  END
  $$;

CREATE FUNCTION app.void_billing_invoice(p_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.billing_invoices%ROWTYPE;
  BEGIN
    PERFORM app.require_studio_admin();
    SELECT * INTO v FROM public.billing_invoices WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(v.org_id);
    IF v.status <> 'open' THEN RAISE EXCEPTION 'invoice_closed' USING ERRCODE = 'PB409'; END IF;
    UPDATE public.billing_invoices SET status = 'void', voided_at = now(), void_reason = coalesce(p_reason, '')
    WHERE id = p_id;
    PERFORM app.write_audit(v.org_id, 'billing_invoice.voided', 'billing_invoices', p_id::text, p_reason,
      jsonb_build_object('number', v.number, 'totalCents', v.total_cents));
  END
  $$;

-- A studio admin records a payment made outside the processor (a check, a transfer).
CREATE FUNCTION app.mark_billing_invoice_paid(p_id uuid, p_paid_on date, p_note text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.billing_invoices%ROWTYPE;
  BEGIN
    PERFORM app.require_studio_admin();
    SELECT * INTO v FROM public.billing_invoices WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(v.org_id);
    IF v.status <> 'open' THEN RAISE EXCEPTION 'invoice_closed' USING ERRCODE = 'PB409'; END IF;
    IF p_paid_on IS NULL OR p_paid_on > app.today() OR p_paid_on < v.issued_on - 60 THEN
      RAISE EXCEPTION 'invalid_date' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.billing_invoices SET status = 'paid', paid_on = p_paid_on, paid_at = now() WHERE id = p_id;
    PERFORM app.write_audit(v.org_id, 'billing_invoice.marked_paid', 'billing_invoices', p_id::text, p_note,
      jsonb_build_object('number', v.number, 'paidOn', p_paid_on));
  END
  $$;

------------------------------------------------------------------------------
-- Client invoices
------------------------------------------------------------------------------

-- Lines total themselves; only drafts change.
CREATE FUNCTION app.invoice_lines_before() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_status text;
  BEGIN
    SELECT status INTO v_status FROM public.invoices WHERE id = coalesce(NEW.invoice_id, OLD.invoice_id);
    -- The invoice itself is gone: its draft lines go with it.
    IF TG_OP = 'DELETE' AND v_status IS NULL THEN RETURN OLD; END IF;
    IF v_status IS DISTINCT FROM 'draft' AND current_setting('app.invoice_copy', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'invoice_not_draft' USING ERRCODE = 'PB409';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    NEW.amount_cents := round(NEW.quantity * NEW.unit_cents)::integer;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER invoice_lines_before BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.invoice_lines_before();

CREATE FUNCTION app.recalc_invoice(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_sub integer;
    v_pct integer;
  BEGIN
    SELECT coalesce(sum(amount_cents), 0) INTO v_sub FROM public.invoice_lines WHERE invoice_id = p_id;
    SELECT discount_percent INTO v_pct FROM public.invoices WHERE id = p_id;
    UPDATE public.invoices SET subtotal_cents = greatest(v_sub, 0),
      discount_cents = round(greatest(v_sub, 0) * coalesce(v_pct, 0) / 100.0),
      total_cents = greatest(v_sub, 0) - round(greatest(v_sub, 0) * coalesce(v_pct, 0) / 100.0)
    WHERE id = p_id;
  END
  $$;

CREATE FUNCTION app.invoice_lines_after() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.recalc_invoice(coalesce(NEW.invoice_id, OLD.invoice_id));
    RETURN NULL;
  END
  $$;
CREATE TRIGGER invoice_lines_after AFTER INSERT OR UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.invoice_lines_after();

-- Only drafts change their content; status moves through the functions below.
CREATE FUNCTION app.invoices_before() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' AND current_setting('app.invoice_copy', true) IS DISTINCT FROM 'on'
       AND (NEW.contact_id, NEW.title, NEW.memo, NEW.discount_percent, NEW.due_on, NEW.kind)
           IS DISTINCT FROM (OLD.contact_id, OLD.title, OLD.memo, OLD.discount_percent, OLD.due_on, OLD.kind) THEN
      RAISE EXCEPTION 'invoice_not_draft' USING ERRCODE = 'PB409';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.discount_percent IS DISTINCT FROM OLD.discount_percent THEN
      NEW.discount_cents := round(NEW.subtotal_cents * NEW.discount_percent / 100.0);
      NEW.total_cents := NEW.subtotal_cents - NEW.discount_cents;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER invoices_before BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION app.invoices_before();

-- Sends a draft: gives it a number and a date. The API then makes the payment
-- page and emails the customer.
CREATE FUNCTION app.send_invoice(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v public.invoices%ROWTYPE;
    v_prefix text;
    v_n integer;
  BEGIN
    SELECT * INTO v FROM public.invoices WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app.money_manager(v.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF v.status <> 'draft' THEN RAISE EXCEPTION 'invoice_not_draft' USING ERRCODE = 'PB409'; END IF;
    IF v.total_cents <= 0 THEN RAISE EXCEPTION 'empty_invoice' USING ERRCODE = 'PB422'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = v.contact_id AND email IS NOT NULL AND NOT is_minor) THEN
      RAISE EXCEPTION 'contact_needs_email' USING ERRCODE = 'PB422';
    END IF;
    v_prefix := CASE WHEN v.kind = 'estimate' THEN 'EST' ELSE 'INV' END;
    PERFORM pg_advisory_xact_lock(hashtext(v.org_id::text || v_prefix));
    SELECT coalesce(max(substring(number FROM 5)::integer), 0) + 1 INTO v_n
    FROM public.invoices WHERE org_id = v.org_id AND number LIKE v_prefix || '-%';
    UPDATE public.invoices SET status = 'sent', number = v_prefix || '-' || lpad(v_n::text, 4, '0'),
      issued_on = app.today(), due_on = coalesce(due_on, app.today() + 14), sent_at = now()
    WHERE id = p_id;
    PERFORM app.write_audit(v.org_id, 'invoice.sent', 'invoices', p_id::text, NULL,
      jsonb_build_object('kind', v.kind, 'totalCents', v.total_cents));
    RETURN jsonb_build_object('number', v_prefix || '-' || lpad(v_n::text, 4, '0'));
  END
  $$;

CREATE FUNCTION app.void_invoice(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.invoices%ROWTYPE;
  BEGIN
    SELECT * INTO v FROM public.invoices WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app.money_manager(v.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF v.status IN ('paid', 'void') OR v.amount_paid_cents > 0 THEN
      RAISE EXCEPTION 'invoice_closed' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.invoices SET status = 'void', voided_at = now() WHERE id = p_id;
    UPDATE public.payments SET status = 'failed' WHERE invoice_id = p_id AND status = 'pending';
    PERFORM app.write_audit(v.org_id, 'invoice.voided', 'invoices', p_id::text, NULL,
      jsonb_build_object('number', v.number));
  END
  $$;

-- A customer (in the portal) or the business accepts or declines an estimate.
CREATE FUNCTION app.answer_estimate(p_id uuid, p_accept boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.invoices%ROWTYPE;
  BEGIN
    SELECT * INTO v FROM public.invoices WHERE id = p_id FOR UPDATE;
    -- The business, the customer in the portal, or the customer's signed link (worker).
    IF NOT FOUND OR NOT (app.money_manager(v.org_id)
                         OR v.contact_id IN (SELECT app.my_contact_ids(v.org_id))
                         OR current_setting('app.job_worker', true) IS NOT DISTINCT FROM 'on') THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF v.kind <> 'estimate' OR v.status <> 'sent' THEN RAISE EXCEPTION 'estimate_closed' USING ERRCODE = 'PB409'; END IF;
    UPDATE public.invoices SET status = CASE WHEN p_accept THEN 'accepted' ELSE 'declined' END,
      accepted_at = CASE WHEN p_accept THEN now() END
    WHERE id = p_id;
    PERFORM app.write_audit(v.org_id, CASE WHEN p_accept THEN 'estimate.accepted' ELSE 'estimate.declined' END,
      'invoices', p_id::text, NULL, jsonb_build_object('number', v.number));
  END
  $$;

-- Turns an accepted estimate into invoices: an optional deposit for a share of
-- the total, and a draft for the rest (with the deposit taken off).
CREATE FUNCTION app.invoice_from_estimate(p_id uuid, p_deposit_percent integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v public.invoices%ROWTYPE;
    v_final uuid;
    v_dep uuid;
    v_dep_cents integer;
  BEGIN
    SELECT * INTO v FROM public.invoices WHERE id = p_id;
    IF NOT FOUND OR NOT app.money_manager(v.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF v.kind <> 'estimate' OR v.status <> 'accepted' THEN
      RAISE EXCEPTION 'estimate_not_accepted' USING ERRCODE = 'PB409';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoices WHERE from_estimate_id = p_id AND status <> 'void') THEN
      RAISE EXCEPTION 'already_invoiced' USING ERRCODE = 'PB409';
    END IF;
    IF coalesce(p_deposit_percent, 0) NOT BETWEEN 0 AND 90 THEN
      RAISE EXCEPTION 'invalid_deposit' USING ERRCODE = 'PB422';
    END IF;
    INSERT INTO public.invoices (org_id, kind, contact_id, title, memo, discount_percent, from_estimate_id, created_by)
    VALUES (v.org_id, 'invoice', v.contact_id, v.title, v.memo, v.discount_percent, p_id, app.me())
    RETURNING id INTO v_final;
    INSERT INTO public.invoice_lines (org_id, invoice_id, position, description, quantity, unit_cents)
    SELECT org_id, v_final, position, description, quantity, unit_cents FROM public.invoice_lines WHERE invoice_id = p_id;
    IF coalesce(p_deposit_percent, 0) > 0 THEN
      v_dep_cents := round(v.total_cents * p_deposit_percent / 100.0);
      INSERT INTO public.invoices (org_id, kind, contact_id, title, memo, from_estimate_id, created_by)
      VALUES (v.org_id, 'deposit', v.contact_id,
              left('Deposit: ' || coalesce(nullif(v.title, ''), v.number), 200), v.memo, p_id, app.me())
      RETURNING id INTO v_dep;
      INSERT INTO public.invoice_lines (org_id, invoice_id, position, description, quantity, unit_cents)
      VALUES (v.org_id, v_dep, 1, p_deposit_percent || '% deposit for estimate ' || v.number, 1, v_dep_cents);
      -- The deposit is taken off the final invoice after discount, as a fixed line.
      INSERT INTO public.invoice_lines (org_id, invoice_id, position, description, quantity, unit_cents)
      VALUES (v.org_id, v_final, 999, 'Less deposit', 1,
              -round(v_dep_cents * 100.0 / greatest(100 - v.discount_percent, 1))::integer);
    END IF;
    PERFORM app.write_audit(v.org_id, 'estimate.invoiced', 'invoices', p_id::text, NULL,
      jsonb_build_object('invoiceId', v_final, 'depositId', v_dep, 'depositPercent', coalesce(p_deposit_percent, 0)));
    RETURN jsonb_build_object('invoiceId', v_final, 'depositId', v_dep);
  END
  $$;

------------------------------------------------------------------------------
-- Payments: started by the API after the processor makes a hosted page,
-- finished by the processor's signed webhook
------------------------------------------------------------------------------

CREATE FUNCTION app.add_payment(p_purpose text, p_target uuid, p_provider text, p_ref text, p_amount integer,
                                p_url text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org uuid;
    v_ok boolean := false;
    v_id uuid;
    v_due integer;
  BEGIN
    IF p_purpose = 'invoice' THEN
      SELECT org_id, total_cents - amount_paid_cents,
             (app.money_manager(org_id) OR contact_id IN (SELECT app.my_contact_ids(org_id))
              OR current_setting('app.job_worker', true) IS NOT DISTINCT FROM 'on')
             AND status = 'sent' AND kind <> 'estimate'
        INTO v_org, v_due, v_ok FROM public.invoices WHERE id = p_target;
    ELSIF p_purpose = 'donation' THEN
      -- Public gifts: only a fresh, pending gift without a payment yet.
      SELECT org_id, amount_cents,
             status = 'pending' AND method = 'online' AND created_at > now() - interval '1 hour'
             AND NOT EXISTS (SELECT 1 FROM public.payments WHERE donation_id = p_target)
        INTO v_org, v_due, v_ok FROM public.donations WHERE id = p_target;
    ELSIF p_purpose = 'billing' THEN
      SELECT org_id, total_cents, app.billing_viewer(org_id) AND status = 'open'
        INTO v_org, v_due, v_ok FROM public.billing_invoices WHERE id = p_target;
    END IF;
    IF NOT coalesce(v_ok, false) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF p_amount IS NULL OR p_amount <= 0 OR p_amount > v_due THEN
      RAISE EXCEPTION 'invalid_amount' USING ERRCODE = 'PB422';
    END IF;
    INSERT INTO public.payments (org_id, purpose, invoice_id, donation_id, billing_invoice_id, provider, provider_ref,
                                 amount_cents, pay_url, created_by)
    VALUES (v_org, p_purpose,
            CASE WHEN p_purpose = 'invoice' THEN p_target END,
            CASE WHEN p_purpose = 'donation' THEN p_target END,
            CASE WHEN p_purpose = 'billing' THEN p_target END,
            p_provider, p_ref, p_amount, p_url, app.me())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- The latest open payment page for an invoice, if one can still be used.
CREATE FUNCTION app.open_payment(p_purpose text, p_target uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object('id', p.id, 'ref', p.provider_ref, 'url', p.pay_url, 'amountCents', p.amount_cents)
    FROM public.payments p
    WHERE p.status = 'pending' AND p.created_at > now() - interval '20 hours'
      AND ((p_purpose = 'invoice' AND p.invoice_id = p_target
            AND EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = p_target AND
                        (app.money_manager(i.org_id) OR i.contact_id IN (SELECT app.my_contact_ids(i.org_id))
                         OR current_setting('app.job_worker', true) IS NOT DISTINCT FROM 'on')))
        OR (p_purpose = 'billing' AND p.billing_invoice_id = p_target AND app.billing_viewer(p.org_id)))
    ORDER BY p.created_at DESC LIMIT 1
  $$;

-- The organization's payment account, when it can take payments: for anyone in
-- the organization making a payment page (managers, portal customers) or the worker.
CREATE FUNCTION app.pay_account(p_org uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object('provider', a.provider, 'account', a.account_ref)
    FROM public.processor_accounts a
    WHERE a.org_id = p_org AND a.status = 'active' AND a.charges_enabled
      AND ((app.in_org(p_org) AND (app.is_member(p_org) OR app.is_studio_admin()))
           OR current_setting('app.job_worker', true) IS NOT DISTINCT FROM 'on')
  $$;

-- What the customer's signed invoice link shows (worker): the invoice, its lines
-- and the organization. Drafts are never shown.
CREATE FUNCTION app.invoice_public(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb;
  BEGIN
    PERFORM app.require_worker();
    SELECT jsonb_build_object(
      'id', i.id, 'orgId', o.id, 'orgName', o.name, 'orgSlug', o.slug, 'branding', o.branding,
      'kind', i.kind, 'number', i.number, 'title', i.title, 'memo', i.memo, 'status', i.status,
      'discountPercent', i.discount_percent, 'subtotalCents', i.subtotal_cents, 'discountCents', i.discount_cents,
      'totalCents', i.total_cents, 'amountPaidCents', i.amount_paid_cents, 'issuedOn', i.issued_on, 'dueOn', i.due_on, 'paidAt', i.paid_at,
      'customerName', btrim(c.first_name || ' ' || c.last_name), 'customerEmail', c.email,
      'canPay', i.status = 'sent' AND i.kind <> 'estimate' AND EXISTS (
        SELECT 1 FROM public.processor_accounts a WHERE a.org_id = o.id AND a.status = 'active' AND a.charges_enabled),
      'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'quantity', l.quantity,
                  'unitCents', l.unit_cents, 'amountCents', l.amount_cents) ORDER BY l.position), '[]')
                FROM public.invoice_lines l WHERE l.invoice_id = i.id))
    INTO v
    FROM public.invoices i JOIN public.organizations o ON o.id = i.org_id JOIN public.contacts c ON c.id = i.contact_id
    WHERE i.id = p_id AND i.status <> 'draft';
    RETURN v;
  END
  $$;

-- Gives a donor record: an existing contact with this email, or a new one.
CREATE FUNCTION app.donor_contact(p_org uuid, p_name text, p_email text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_id uuid;
    v_first text := split_part(btrim(p_name), ' ', 1);
  BEGIN
    IF p_email IS NULL THEN RETURN NULL; END IF;
    SELECT id INTO v_id FROM public.contacts
    WHERE org_id = p_org AND email = p_email::citext AND merged_into IS NULL AND archived_at IS NULL
    ORDER BY created_at LIMIT 1;
    IF v_id IS NULL THEN
      INSERT INTO public.contacts (org_id, contact_type, first_name, last_name, email, source)
      VALUES (p_org, 'donor', left(v_first, 100),
              left(btrim(substring(btrim(p_name) FROM length(v_first) + 1)), 100), p_email, 'donation')
      RETURNING id INTO v_id;
    END IF;
    IF app.consent_status(v_id, 'email', 'service') IS NULL THEN
      INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, address)
      VALUES (p_org, v_id, 'email', 'service', 'granted',
              'Gave a gift and gave this address for the receipt.', 'donation', p_email::citext);
    END IF;
    RETURN v_id;
  END
  $$;

-- Gives a gift its receipt number and donor record once it succeeds.
CREATE FUNCTION app.complete_donation(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    d public.donations%ROWTYPE;
    v_n integer;
  BEGIN
    SELECT * INTO d FROM public.donations WHERE id = p_id FOR UPDATE;
    PERFORM pg_advisory_xact_lock(hashtext(d.org_id::text || 'receipt'));
    SELECT coalesce(max(substring(receipt_number FROM 3)::integer), 0) + 1 INTO v_n
    FROM public.donations WHERE org_id = d.org_id AND receipt_number IS NOT NULL;
    UPDATE public.donations SET status = 'succeeded', received_on = coalesce(received_on, app.today()),
      receipt_number = coalesce(receipt_number, 'R-' || lpad(v_n::text, 5, '0')),
      contact_id = coalesce(contact_id, app.donor_contact(d.org_id, d.donor_name, d.donor_email))
    WHERE id = p_id;
  END
  $$;

-- The processor says a payment succeeded, failed or was refunded. Idempotent.
-- Returns what to send: a receipt for invoices and gifts.
CREATE FUNCTION app.record_payment(p_provider text, p_ref text, p_status text, p_amount integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
    v_paid integer;
    v_total integer;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO p FROM public.payments WHERE provider = p_provider AND provider_ref = p_ref FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('result', 'unknown_payment'); END IF;
    IF p.status = p_status THEN RETURN jsonb_build_object('result', 'already_recorded'); END IF;
    IF p_status = 'succeeded' AND p.status <> 'pending' THEN
      RETURN jsonb_build_object('result', 'ignored');
    END IF;
    IF p_status = 'succeeded' AND p_amount IS DISTINCT FROM p.amount_cents THEN
      RAISE EXCEPTION 'amount_mismatch' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.payments SET status = p_status,
      succeeded_at = CASE WHEN p_status = 'succeeded' THEN now() ELSE succeeded_at END
    WHERE id = p.id;

    IF p.purpose = 'invoice' THEN
      IF p_status = 'succeeded' THEN
        UPDATE public.invoices SET amount_paid_cents = amount_paid_cents + p.amount_cents
        WHERE id = p.invoice_id RETURNING amount_paid_cents, total_cents INTO v_paid, v_total;
        IF v_paid >= v_total THEN
          UPDATE public.invoices SET status = 'paid', paid_at = now() WHERE id = p.invoice_id;
        END IF;
      ELSIF p_status = 'refunded' AND p.status = 'succeeded' THEN
        UPDATE public.invoices SET amount_paid_cents = greatest(amount_paid_cents - p.amount_cents, 0),
          status = CASE WHEN status = 'paid' THEN 'sent' ELSE status END, paid_at = NULL
        WHERE id = p.invoice_id;
      END IF;
    ELSIF p.purpose = 'donation' THEN
      IF p_status = 'succeeded' THEN
        PERFORM app.complete_donation(p.donation_id);
      ELSE
        UPDATE public.donations SET status = p_status WHERE id = p.donation_id;
      END IF;
    ELSIF p.purpose = 'billing' THEN
      IF p_status = 'succeeded' THEN
        UPDATE public.billing_invoices SET status = 'paid', paid_on = app.today(), paid_at = now(), payment_ref = p_ref
        WHERE id = p.billing_invoice_id AND status = 'open';
      END IF;
    END IF;
    IF p_status = 'succeeded' THEN
      PERFORM app.enqueue_job('receipt.send', p.org_id,
        jsonb_build_object('purpose', p.purpose, 'id', coalesce(p.invoice_id, p.donation_id, p.billing_invoice_id)),
        now(), 'receipt:' || p.id);
    END IF;
    RETURN jsonb_build_object('result', 'recorded', 'purpose', p.purpose, 'paymentId', p.id, 'orgId', p.org_id,
      'targetId', coalesce(p.invoice_id, p.donation_id, p.billing_invoice_id), 'status', p_status);
  END
  $$;

------------------------------------------------------------------------------
-- Donations
------------------------------------------------------------------------------

-- Donations are for nonprofits.
CREATE FUNCTION app.donations_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = NEW.org_id AND type = 'nonprofit') THEN
      RAISE EXCEPTION 'nonprofits_only' USING ERRCODE = 'PB422';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER donations_guard BEFORE INSERT ON donations FOR EACH ROW EXECUTE FUNCTION app.donations_guard();
CREATE TRIGGER recurring_donations_guard BEFORE INSERT ON recurring_donations
  FOR EACH ROW EXECUTE FUNCTION app.donations_guard();

-- A gift from the donation widget or the portal: checks the org takes gifts
-- online, rate limits, and returns the pending gift for the API to make a
-- payment page. Recurring gifts also get a pending monthly record.
CREATE FUNCTION app.start_donation(p_org_slug text, p jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org public.organizations%ROWTYPE;
    v_acct public.processor_accounts%ROWTYPE;
    v_id uuid;
    v_rec uuid;
    v_amount integer := (p ->> 'amountCents')::integer;
    v_email text := lower(btrim(p ->> 'email'));
    v_name text := btrim(coalesce(p ->> 'name', ''));
  BEGIN
    SELECT * INTO v_org FROM public.organizations
    WHERE slug = p_org_slug::citext AND status IN ('onboarding', 'active') AND type = 'nonprofit';
    IF NOT FOUND OR NOT app.has_module(v_org.id, 'donations') THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    SELECT * INTO v_acct FROM public.processor_accounts WHERE org_id = v_org.id;
    IF NOT FOUND OR v_acct.status <> 'active' OR NOT v_acct.charges_enabled THEN
      RAISE EXCEPTION 'payments_not_set_up' USING ERRCODE = 'PB409';
    END IF;
    IF NOT app.hit_rate_limit('donate:' || v_org.id || ':' || coalesce(current_setting('app.ip', true), ''), 10, 3600) THEN
      RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'PB429';
    END IF;
    IF v_amount IS NULL OR v_amount < 100 OR v_amount > 10000000 THEN
      RAISE EXCEPTION 'invalid_amount' USING ERRCODE = 'PB422';
    END IF;
    IF v_name = '' OR v_email IS NULL OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = 'PB422';
    END IF;
    IF (p ->> 'monthly')::boolean THEN
      INSERT INTO public.recurring_donations (org_id, donor_name, donor_email, amount_cents, fund)
      VALUES (v_org.id, left(v_name, 200), v_email, v_amount, left(coalesce(p ->> 'fund', ''), 120))
      RETURNING id INTO v_rec;
      RETURN jsonb_build_object('orgId', v_org.id, 'orgName', v_org.name, 'recurringId', v_rec,
        'accountRef', v_acct.account_ref, 'provider', v_acct.provider, 'amountCents', v_amount);
    END IF;
    INSERT INTO public.donations (org_id, donor_name, donor_email, amount_cents, fund, anonymous, source)
    VALUES (v_org.id, left(v_name, 200), v_email, v_amount, left(coalesce(p ->> 'fund', ''), 120),
            coalesce((p ->> 'anonymous')::boolean, false),
            CASE WHEN app.me() IS NOT NULL THEN 'portal' ELSE 'widget' END)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('orgId', v_org.id, 'orgName', v_org.name, 'donationId', v_id,
      'accountRef', v_acct.account_ref, 'provider', v_acct.provider, 'amountCents', v_amount);
  END
  $$;

-- What the donation widget shows: the organization, whether it takes gifts
-- online now, and its suggested amounts and funds (org settings).
CREATE FUNCTION app.public_donate_profile(p_slug text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object('name', o.name, 'slug', o.slug::text, 'branding', o.branding,
      'accepting', EXISTS (SELECT 1 FROM public.processor_accounts a
                           WHERE a.org_id = o.id AND a.status = 'active' AND a.charges_enabled),
      'funds', coalesce(o.settings -> 'donation_funds', '[]'::jsonb),
      'amounts', coalesce(o.settings -> 'donation_amounts', '[2500, 5000, 10000, 25000]'::jsonb))
    FROM public.organizations o
    WHERE o.slug = p_slug::citext AND o.status IN ('onboarding', 'active') AND o.type = 'nonprofit'
      AND app.has_module(o.id, 'donations')
  $$;

-- Saves the processor's reference for a monthly gift's checkout.
CREATE FUNCTION app.attach_recurring_ref(p_id uuid, p_provider text, p_ref text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    UPDATE public.recurring_donations SET provider = p_provider, provider_ref = p_ref
    WHERE id = p_id AND status = 'pending' AND provider_ref IS NULL AND created_at > now() - interval '1 hour';
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
  END
  $$;

-- The monthly checkout finished (worker): the processor's own recurring
-- reference replaces the checkout's, so each month's charge finds the gift.
CREATE FUNCTION app.confirm_recurring_ref(p_provider text, p_checkout_ref text, p_ref text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.recurring_donations%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.recurring_donations SET provider_ref = p_ref
    WHERE provider = p_provider AND provider_ref = p_checkout_ref AND status = 'pending'
    RETURNING * INTO r;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('result', CASE WHEN EXISTS (SELECT 1 FROM public.recurring_donations
        WHERE provider = p_provider AND provider_ref = p_ref) THEN 'already_recorded' ELSE 'unknown_payment' END);
    END IF;
    RETURN jsonb_build_object('result', 'recorded', 'orgId', r.org_id, 'recurringId', r.id);
  END
  $$;

-- The processor charged a monthly gift (worker): records the gift with a receipt.
CREATE FUNCTION app.record_recurring_gift(p_provider text, p_sub_ref text, p_payment_ref text, p_amount integer)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r public.recurring_donations%ROWTYPE;
    v_id uuid;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO r FROM public.recurring_donations WHERE provider = p_provider AND provider_ref = p_sub_ref FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('result', 'unknown_payment'); END IF;
    IF EXISTS (SELECT 1 FROM public.payments WHERE provider = p_provider AND provider_ref = p_payment_ref) THEN
      RETURN jsonb_build_object('result', 'already_recorded');
    END IF;
    IF r.status = 'cancelled' THEN RETURN jsonb_build_object('result', 'ignored'); END IF;
    UPDATE public.recurring_donations SET status = 'active', started_at = coalesce(started_at, now()),
      contact_id = coalesce(contact_id, app.donor_contact(r.org_id, r.donor_name, r.donor_email))
    WHERE id = r.id;
    INSERT INTO public.donations (org_id, recurring_id, donor_name, donor_email, amount_cents, fund, source)
    VALUES (r.org_id, r.id, r.donor_name, r.donor_email, p_amount, r.fund, 'widget')
    RETURNING id INTO v_id;
    INSERT INTO public.payments (org_id, purpose, donation_id, provider, provider_ref, amount_cents, status, succeeded_at)
    VALUES (r.org_id, 'donation', v_id, p_provider, p_payment_ref, p_amount, 'succeeded', now());
    PERFORM app.complete_donation(v_id);
    PERFORM app.enqueue_job('receipt.send', r.org_id, jsonb_build_object('purpose', 'donation', 'id', v_id),
      now(), 'receipt:donation:' || v_id);
    RETURN jsonb_build_object('result', 'recorded', 'purpose', 'donation', 'orgId', r.org_id, 'targetId', v_id,
      'status', 'succeeded');
  END
  $$;

-- The processor says a monthly gift stopped (worker), or the org stops it.
CREATE FUNCTION app.end_recurring_gift(p_provider text, p_sub_ref text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.recurring_donations SET status = 'cancelled', cancelled_at = now()
    WHERE provider = p_provider AND provider_ref = p_sub_ref AND status <> 'cancelled';
  END
  $$;

-- A gift by cash, check or another way, recorded by an owner or manager.
CREATE FUNCTION app.record_offline_gift(p_org uuid, p jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_id uuid;
    v_contact uuid := (p ->> 'contactId')::uuid;
  BEGIN
    IF NOT app.money_manager(p_org) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF NOT app.has_module(p_org, 'donations') THEN RAISE EXCEPTION 'module_off' USING ERRCODE = 'PB403'; END IF;
    IF coalesce(p ->> 'method', 'check') NOT IN ('cash', 'check', 'other') THEN
      RAISE EXCEPTION 'invalid_input' USING ERRCODE = 'PB422';
    END IF;
    IF v_contact IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = v_contact AND org_id = p_org) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF (p ->> 'receivedOn')::date > app.today() THEN RAISE EXCEPTION 'invalid_date' USING ERRCODE = 'PB422'; END IF;
    INSERT INTO public.donations (org_id, contact_id, donor_name, donor_email, amount_cents, fund, note, method,
                                  source, status, received_on, created_by)
    VALUES (p_org, v_contact, p ->> 'name', nullif(lower(btrim(p ->> 'email')), ''), (p ->> 'amountCents')::integer,
            coalesce(p ->> 'fund', ''), coalesce(p ->> 'note', ''), coalesce(p ->> 'method', 'check'), 'manual',
            'succeeded', coalesce((p ->> 'receivedOn')::date, app.today()), app.me())
    RETURNING id INTO v_id;
    PERFORM app.complete_donation(v_id);
    IF nullif(btrim(p ->> 'email'), '') IS NOT NULL THEN
      PERFORM app.enqueue_job('receipt.send', p_org, jsonb_build_object('purpose', 'donation', 'id', v_id),
        now(), 'receipt:donation:' || v_id);
    END IF;
    PERFORM app.write_audit(p_org, 'donation.recorded', 'donations', v_id::text, NULL,
      jsonb_build_object('amountCents', (p ->> 'amountCents')::integer, 'method', coalesce(p ->> 'method', 'check')));
    RETURN v_id;
  END
  $$;

-- What a receipt says (worker): the gift or invoice, the org, the donor.
CREATE FUNCTION app.receipt_details(p_purpose text, p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb;
  BEGIN
    PERFORM app.require_worker();
    IF p_purpose = 'donation' THEN
      SELECT jsonb_build_object('email', d.donor_email, 'name', d.donor_name, 'amountCents', d.amount_cents,
        'receiptNumber', d.receipt_number, 'receivedOn', d.received_on, 'fund', d.fund, 'monthly', d.recurring_id IS NOT NULL,
        'sent', d.receipt_sent_at IS NOT NULL, 'orgName', o.name, 'orgSlug', o.slug,
        'receiptNote', coalesce(o.settings ->> 'donation_receipt_note', ''))
      INTO v FROM public.donations d JOIN public.organizations o ON o.id = d.org_id WHERE d.id = p_id;
    ELSIF p_purpose = 'invoice' THEN
      SELECT jsonb_build_object('email', c.email, 'name', btrim(c.first_name || ' ' || c.last_name),
        'number', i.number, 'title', i.title, 'totalCents', i.total_cents, 'paidCents', i.amount_paid_cents,
        'status', i.status, 'orgName', o.name, 'orgSlug', o.slug, 'minor', c.is_minor)
      INTO v FROM public.invoices i JOIN public.contacts c ON c.id = i.contact_id
      JOIN public.organizations o ON o.id = i.org_id WHERE i.id = p_id;
    ELSIF p_purpose = 'billing' THEN
      SELECT jsonb_build_object('number', b.number, 'totalCents', b.total_cents, 'dueOn', b.due_on, 'status', b.status,
        'kind', b.kind, 'orgName', o.name, 'orgSlug', o.slug,
        'owners', (SELECT coalesce(jsonb_agg(u.email ORDER BY u.email), '[]') FROM public.memberships m
                   JOIN public.users u ON u.id = m.user_id
                   WHERE m.org_id = b.org_id AND m.role = 'owner' AND m.status = 'active' AND u.disabled_at IS NULL))
      INTO v FROM public.billing_invoices b JOIN public.organizations o ON o.id = b.org_id WHERE b.id = p_id;
    END IF;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.mark_receipt_sent(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.donations SET receipt_sent_at = now() WHERE id = p_id AND receipt_sent_at IS NULL;
  END
  $$;

-- The processor reports the org's account (worker).
CREATE FUNCTION app.update_processor_account(p_provider text, p_ref text, p_charges boolean, p_details boolean)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.processor_accounts SET charges_enabled = p_charges, details_submitted = p_details,
      status = CASE WHEN p_charges THEN 'active' WHEN p_details THEN 'restricted' ELSE 'pending' END
    WHERE provider = p_provider AND account_ref = p_ref AND status <> 'disconnected';
  END
  $$;

-- Which money modules the organization has, and whether it can take payments.
CREATE FUNCTION app.money_status(p_org uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'invoices', app.has_module(p_org, 'invoices'),
      'donations', app.has_module(p_org, 'donations') AND o.type = 'nonprofit',
      'account', CASE WHEN a.org_id IS NULL THEN NULL ELSE jsonb_build_object(
        'provider', a.provider, 'status', a.status, 'chargesEnabled', a.charges_enabled,
        'detailsSubmitted', a.details_submitted) END)
    FROM public.organizations o LEFT JOIN public.processor_accounts a ON a.org_id = o.id
    WHERE o.id = p_org AND app.in_org(p_org) AND (app.is_member(p_org) OR app.is_studio_admin())
  $$;

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

ALTER TABLE coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE coupons FORCE ROW LEVEL SECURITY;
CREATE POLICY coupons_read ON coupons FOR SELECT TO app_user USING (app.is_studio_admin());
CREATE POLICY coupons_write ON coupons FOR ALL TO app_user USING (app.is_studio_admin()) WITH CHECK (app.is_studio_admin());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscriptions', 'billing_invoices', 'billing_invoice_lines', 'payment_records',
                           'processor_accounts', 'invoices', 'invoice_lines', 'payments', 'donations',
                           'recurring_donations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;

-- Proof & Batter billing: owner and studio admins read; changes go through functions.
CREATE POLICY subscriptions_read ON subscriptions FOR SELECT TO app_user USING (app.billing_viewer(org_id));
CREATE POLICY billing_invoices_read ON billing_invoices FOR SELECT TO app_user USING (app.billing_viewer(org_id));
CREATE POLICY billing_invoice_lines_read ON billing_invoice_lines FOR SELECT TO app_user USING (app.billing_viewer(org_id));
CREATE POLICY payment_records_read ON payment_records FOR SELECT TO app_user USING (app.billing_viewer(org_id));

-- The payment account: owners (or support access) connect it; studio admins see its status.
CREATE POLICY processor_accounts_read ON processor_accounts FOR SELECT TO app_user
  USING (app.in_org(org_id) AND (app.has_role(org_id, '{owner}') OR app.has_support_access(org_id) OR app.is_studio_admin()));
-- Owners connect (pending) or disconnect; only the processor's signed webhook makes an account active.
CREATE POLICY processor_accounts_insert ON processor_accounts FOR INSERT TO app_user
  WITH CHECK (app.in_org(org_id) AND (app.has_role(org_id, '{owner}') OR app.has_support_access(org_id))
              AND status = 'pending' AND NOT charges_enabled);
CREATE POLICY processor_accounts_update ON processor_accounts FOR UPDATE TO app_user
  USING (app.in_org(org_id) AND (app.has_role(org_id, '{owner}') OR app.has_support_access(org_id)))
  WITH CHECK (app.in_org(org_id) AND (app.has_role(org_id, '{owner}') OR app.has_support_access(org_id))
              AND status IN ('pending', 'disconnected'));

-- Client invoices: owners and managers; portal members see their own sent invoices.
CREATE POLICY invoices_read ON invoices FOR SELECT TO app_user
  USING (app.money_manager(org_id)
         OR (app.in_org(org_id) AND status <> 'draft' AND contact_id IN (SELECT app.my_contact_ids(org_id))));
CREATE POLICY invoices_insert ON invoices FOR INSERT TO app_user
  WITH CHECK (app.money_manager(org_id) AND app.has_module(org_id, 'invoices') AND status = 'draft');
CREATE POLICY invoices_update ON invoices FOR UPDATE TO app_user
  USING (app.money_manager(org_id)) WITH CHECK (app.money_manager(org_id));
CREATE POLICY invoices_delete ON invoices FOR DELETE TO app_user
  USING (app.money_manager(org_id) AND status = 'draft');
CREATE POLICY invoice_lines_read ON invoice_lines FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_id));
CREATE POLICY invoice_lines_write ON invoice_lines FOR ALL TO app_user
  USING (app.money_manager(org_id)) WITH CHECK (app.money_manager(org_id));

-- Payments: invoice and gift payments for owners and managers; plan payments for the owner.
CREATE POLICY payments_read ON payments FOR SELECT TO app_user
  USING ((purpose <> 'billing' AND app.money_manager(org_id)) OR (purpose = 'billing' AND app.billing_viewer(org_id)));

-- Donations: owners and managers; donors in the portal see their own gifts.
CREATE POLICY donations_read ON donations FOR SELECT TO app_user
  USING (app.money_manager(org_id)
         OR (app.in_org(org_id) AND status IN ('succeeded', 'refunded') AND contact_id IN (SELECT app.my_contact_ids(org_id))));
CREATE POLICY donations_update ON donations FOR UPDATE TO app_user
  USING (app.money_manager(org_id)) WITH CHECK (app.money_manager(org_id));
CREATE POLICY recurring_donations_read ON recurring_donations FOR SELECT TO app_user
  USING (app.money_manager(org_id) OR (app.in_org(org_id) AND contact_id IN (SELECT app.my_contact_ids(org_id))));
CREATE POLICY recurring_donations_update ON recurring_donations FOR UPDATE TO app_user
  USING (app.money_manager(org_id)) WITH CHECK (app.money_manager(org_id));

------------------------------------------------------------------------------
-- Grants
------------------------------------------------------------------------------

GRANT SELECT ON coupons TO app_user;
GRANT INSERT, UPDATE ON coupons TO app_user;
GRANT SELECT ON subscriptions, billing_invoices, billing_invoice_lines, payment_records, processor_accounts,
  invoices, invoice_lines, payments, donations, recurring_donations TO app_user;
GRANT INSERT (org_id, provider, account_ref, connected_by) ON processor_accounts TO app_user;
GRANT UPDATE (provider, account_ref, status) ON processor_accounts TO app_user;
GRANT INSERT (org_id, kind, contact_id, title, memo, discount_percent, due_on, created_by) ON invoices TO app_user;
GRANT UPDATE (contact_id, title, memo, discount_percent, due_on) ON invoices TO app_user;
GRANT DELETE ON invoices TO app_user;
GRANT INSERT (org_id, invoice_id, position, description, quantity, unit_cents) ON invoice_lines TO app_user;
GRANT UPDATE (position, description, quantity, unit_cents) ON invoice_lines TO app_user;
GRANT DELETE ON invoice_lines TO app_user;
GRANT UPDATE (fund, note, anonymous) ON donations TO app_user;
GRANT UPDATE (status, cancelled_at) ON recurring_donations TO app_user;

GRANT SELECT, INSERT, UPDATE ON public.subscriptions, public.billing_invoices, public.billing_invoice_lines,
  public.payment_records, public.payments, public.donations, public.recurring_donations, public.invoices,
  public.invoice_lines TO app_definer;
GRANT SELECT, UPDATE ON public.processor_accounts TO app_definer;
GRANT SELECT ON public.coupons, public.plans TO app_definer;
GRANT UPDATE (plan_code) ON public.organizations TO app_definer;
GRANT INSERT ON public.contacts TO app_definer;
GRANT USAGE ON SEQUENCE public.billing_invoice_number TO app_definer;
GRANT EXECUTE ON FUNCTION app.is_member(uuid) TO app_definer;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.subscriptions_after()', 'app.subscription_price(uuid, date)', 'app.months_billed(uuid)',
    'app.cancellation_balance(uuid)', 'app.start_subscription(uuid, jsonb)', 'app.update_subscription(uuid, jsonb)',
    'app.cancel_subscription(uuid, date, text)',
    'app.create_billing_invoice(uuid, uuid, text, date, date, integer, date, jsonb)',
    'app.billing_invoices_after()', 'app.run_billing()', 'app.void_billing_invoice(uuid, text)',
    'app.mark_billing_invoice_paid(uuid, date, text)', 'app.invoice_lines_before()', 'app.recalc_invoice(uuid)',
    'app.invoice_lines_after()', 'app.send_invoice(uuid)', 'app.void_invoice(uuid)',
    'app.answer_estimate(uuid, boolean)', 'app.invoice_from_estimate(uuid, integer)',
    'app.add_payment(text, uuid, text, text, integer, text)', 'app.open_payment(text, uuid)',
    'app.donor_contact(uuid, text, text)', 'app.complete_donation(uuid)', 'app.pay_account(uuid)',
    'app.invoice_public(uuid)',
    'app.record_payment(text, text, text, integer)', 'app.donations_guard()', 'app.start_donation(text, jsonb)',
    'app.attach_recurring_ref(uuid, text, text)', 'app.confirm_recurring_ref(text, text, text)',
    'app.public_donate_profile(text)',
    'app.record_recurring_gift(text, text, text, integer)',
    'app.end_recurring_gift(text, text)', 'app.record_offline_gift(uuid, jsonb)',
    'app.receipt_details(text, uuid)', 'app.mark_receipt_sent(uuid)', 'app.enqueue_billing_daily()',
    'app.update_processor_account(text, text, boolean, boolean)', 'app.money_status(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.today(), app.billing_viewer(uuid), app.money_manager(uuid), app.term_months(text),
  app.money_text(bigint), app.require_studio_admin(), app.subscriptions_before(), app.invoices_before()
  TO app_definer, app_user;

-- Only what the API calls directly.
GRANT EXECUTE ON FUNCTION
  app.subscription_price(uuid, date), app.months_billed(uuid), app.cancellation_balance(uuid),
  app.start_subscription(uuid, jsonb), app.update_subscription(uuid, jsonb), app.cancel_subscription(uuid, date, text),
  app.create_billing_invoice(uuid, uuid, text, date, date, integer, date, jsonb), app.run_billing(),
  app.void_billing_invoice(uuid, text), app.mark_billing_invoice_paid(uuid, date, text), app.send_invoice(uuid),
  app.void_invoice(uuid), app.answer_estimate(uuid, boolean), app.invoice_from_estimate(uuid, integer),
  app.add_payment(text, uuid, text, text, integer, text), app.open_payment(text, uuid), app.pay_account(uuid),
  app.invoice_public(uuid),
  app.record_payment(text, text, text, integer), app.start_donation(text, jsonb),
  app.attach_recurring_ref(uuid, text, text), app.confirm_recurring_ref(text, text, text),
  app.public_donate_profile(text), app.record_recurring_gift(text, text, text, integer),
  app.end_recurring_gift(text, text), app.record_offline_gift(uuid, jsonb), app.receipt_details(text, uuid),
  app.mark_receipt_sent(uuid), app.enqueue_billing_daily(), app.update_processor_account(text, text, boolean, boolean), app.money_status(uuid)
  TO app_user;
