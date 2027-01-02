-- 0023: What an organization spends and what it sets aside for taxes, so its tax
-- consultant gets one folder. Planning numbers only: nothing here is filed.
-- Owners and managers (and the studio with support access) see and change it.

CREATE TABLE money_entries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  -- expense: money spent. income: money received somewhere else (cash, a card reader).
  kind         text NOT NULL CHECK (kind IN ('expense', 'income')),
  -- draft: a receipt came in and nobody has checked it yet. Only saved entries count.
  status       text NOT NULL DEFAULT 'saved' CHECK (status IN ('draft', 'saved')),
  what         text NOT NULL DEFAULT '' CHECK (length(what) <= 160),
  amount_cents integer CHECK (amount_cents BETWEEN 1 AND 1000000000),
  on_date      date CHECK (on_date BETWEEN '2000-01-01' AND '2100-12-31'),
  category     text NOT NULL DEFAULT 'other' CHECK (category IN ('supplies', 'rent', 'utilities', 'insurance',
                 'advertising', 'software', 'equipment', 'contractors', 'payroll', 'travel', 'vehicle', 'meals', 'fees',
                 'repairs', 'other', 'sales', 'services', 'grants')),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  receipt_key  text UNIQUE CHECK (receipt_key LIKE 'orgs/' || org_id::text || '/%'),
  receipt_name text CHECK (length(btrim(receipt_name)) BETWEEN 1 AND 255),
  receipt_type text CHECK (length(receipt_type) <= 100),
  -- Automatic reading, where it's on: waiting, read, or couldn't.
  reading      text NOT NULL DEFAULT 'off' CHECK (reading IN ('off', 'waiting', 'read', 'failed')),
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CHECK (status = 'draft' OR (btrim(what) <> '' AND amount_cents IS NOT NULL AND on_date IS NOT NULL)),
  CHECK (num_nonnulls(receipt_key, receipt_name, receipt_type) IN (0, 3)),
  CHECK (NOT app.has_account_number(what) AND NOT app.has_account_number(note))
);
CREATE INDEX money_entries_org ON money_entries (org_id, kind, on_date DESC);
CREATE INDEX money_entries_created_by ON money_entries (created_by);
CREATE TRIGGER money_entries_touch BEFORE UPDATE ON money_entries FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- The rates an owner plans with. Their tax professional's numbers, not ours.
CREATE TABLE tax_settings (
  org_id        uuid PRIMARY KEY REFERENCES organizations(id),
  federal_rate  numeric(4, 1) NOT NULL DEFAULT 25 CHECK (federal_rate BETWEEN 0 AND 60),
  state_rate    numeric(4, 1) NOT NULL DEFAULT 0 CHECK (state_rate BETWEEN 0 AND 20),
  sales_rate    numeric(5, 3) NOT NULL DEFAULT 0 CHECK (sales_rate BETWEEN 0 AND 20),
  -- How much of what they sell is taxed.
  taxable_share integer NOT NULL DEFAULT 100 CHECK (taxable_share BETWEEN 0 AND 100),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER tax_settings_touch BEFORE UPDATE ON tax_settings FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Money set aside for a period's taxes, and tax payments made.
CREATE TABLE tax_entries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  kind         text NOT NULL CHECK (kind IN ('set_aside', 'paid')),
  tax          text NOT NULL DEFAULT 'federal' CHECK (tax IN ('federal', 'state', 'sales')),
  -- The estimated-tax period it's for: 2027-1 (January to March) to 2027-4 (September to December).
  period       text NOT NULL CHECK (period ~ '^20[0-9]{2}-[1-4]$'),
  amount_cents integer NOT NULL CHECK (amount_cents BETWEEN 1 AND 1000000000),
  on_date      date NOT NULL CHECK (on_date BETWEEN '2000-01-01' AND '2100-12-31'),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 300 AND NOT app.has_account_number(note)),
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);
CREATE INDEX tax_entries_org ON tax_entries (org_id, period);
CREATE INDEX tax_entries_created_by ON tax_entries (created_by);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['money_entries', 'tax_settings', 'tax_entries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON %I FOR ALL TO app_user
      USING (org_id = (SELECT app.current_org_id()) AND (SELECT app.can_manage((SELECT app.current_org_id()))))
      WITH CHECK (org_id = (SELECT app.current_org_id()) AND (SELECT app.can_manage((SELECT app.current_org_id()))))$p$,
      t || '_manage', t);
  END LOOP;
END
$$;
GRANT SELECT, DELETE ON money_entries, tax_entries TO app_user;
GRANT INSERT (id, org_id, kind, status, what, amount_cents, on_date, category, note, receipt_key, receipt_name, receipt_type,
              reading, created_by) ON money_entries TO app_user;
GRANT UPDATE (status, what, amount_cents, on_date, category, note, receipt_key, receipt_name, receipt_type, reading)
  ON money_entries TO app_user;
GRANT SELECT ON tax_settings TO app_user;
GRANT INSERT (org_id, federal_rate, state_rate, sales_rate, taxable_share),
  UPDATE (federal_rate, state_rate, sales_rate, taxable_share) ON tax_settings TO app_user;
GRANT INSERT (org_id, kind, tax, period, amount_cents, on_date, note, created_by) ON tax_entries TO app_user;
GRANT SELECT, UPDATE ON public.money_entries TO app_definer;

-- A receipt that should be read gets its job here, so nothing waits forever.
CREATE FUNCTION app.money_entries_read() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.enqueue_job('receipt.read', NEW.org_id, jsonb_build_object('entryId', NEW.id), now(),
      'receipt-read:' || NEW.id);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER money_entries_read AFTER INSERT ON money_entries FOR EACH ROW
  WHEN (NEW.reading = 'waiting') EXECUTE FUNCTION app.money_entries_read();

-- Worker: a receipt waiting to be read.
CREATE FUNCTION app.receipt_for_job(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (SELECT jsonb_build_object('key', e.receipt_key, 'type', e.receipt_type) FROM public.money_entries e
            WHERE e.id = p_id AND e.status = 'draft' AND e.reading = 'waiting' AND e.receipt_key IS NOT NULL);
  END
  $$;

-- Worker: fills in only what the person hasn't typed. They still check it and save it.
CREATE FUNCTION app.record_receipt(p_id uuid, p jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.money_entries e SET
      reading = CASE WHEN p IS NULL THEN 'failed' ELSE 'read' END,
      what = CASE WHEN e.what = '' THEN coalesce(left(p ->> 'store', 160), '') ELSE e.what END,
      amount_cents = coalesce(e.amount_cents, (p ->> 'amountCents')::integer),
      on_date = coalesce(e.on_date, (p ->> 'date')::date),
      category = CASE WHEN e.category = 'other' THEN coalesce(p ->> 'category', 'other') ELSE e.category END
    WHERE e.id = p_id AND e.status = 'draft' AND e.reading = 'waiting';
  END
  $$;
ALTER FUNCTION app.money_entries_read() OWNER TO app_definer;
REVOKE ALL ON FUNCTION app.money_entries_read() FROM PUBLIC;
ALTER FUNCTION app.receipt_for_job(uuid) OWNER TO app_definer;
ALTER FUNCTION app.record_receipt(uuid, jsonb) OWNER TO app_definer;
REVOKE ALL ON FUNCTION app.receipt_for_job(uuid), app.record_receipt(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipt_for_job(uuid), app.record_receipt(uuid, jsonb) TO app_user;

-- Every payment an organization received, one row each: invoices and gifts paid
-- here, and money it recorded from elsewhere. Row security decides what counts.
CREATE FUNCTION app.receipts_between(p_org uuid, p_from date, p_to date)
  RETURNS TABLE (on_date date, source text, who text, ref text, cents bigint)
  LANGUAGE sql STABLE SET search_path = pg_catalog, public
  AS $$
    SELECT (p.succeeded_at AT TIME ZONE o.timezone)::date, 'invoice',
           coalesce(nullif(btrim(c.first_name || ' ' || c.last_name), ''), nullif(c.organization_name, ''), c.email::text, ''),
           coalesce(v.number, ''), (p.amount_cents - p.returned_cents)::bigint
    FROM public.payments p JOIN public.organizations o ON o.id = p.org_id
    LEFT JOIN public.invoices v ON v.id = p.invoice_id LEFT JOIN public.contacts c ON c.id = v.contact_id
    WHERE p.org_id = p_org AND p.purpose = 'invoice' AND p.status IN ('succeeded', 'refunded')
      AND p.succeeded_at >= p_from::timestamp AT TIME ZONE o.timezone
      AND p.succeeded_at < (p_to + 1)::timestamp AT TIME ZONE o.timezone
    UNION ALL
    SELECT g.received_on, 'gift', g.donor_name, coalesce(g.receipt_number, ''), (g.amount_cents - g.refunded_cents)::bigint
    FROM public.donations g WHERE g.org_id = p_org AND g.status = 'succeeded' AND g.received_on BETWEEN p_from AND p_to
    UNION ALL
    SELECT e.on_date, 'recorded', e.what, '', e.amount_cents::bigint
    FROM public.money_entries e WHERE e.org_id = p_org AND e.kind = 'income' AND e.status = 'saved'
      AND e.on_date BETWEEN p_from AND p_to
  $$;
REVOKE ALL ON FUNCTION app.receipts_between(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipts_between(uuid, date, date) TO app_user;

CREATE OR REPLACE FUNCTION app.money_received(p_org uuid, p_by text) RETURNS TABLE (starts_on date, cents bigint)
  LANGUAGE sql STABLE SET search_path = pg_catalog, public
  AS $$
    WITH z AS (SELECT (now() AT TIME ZONE timezone)::date AS today FROM public.organizations WHERE id = p_org),
    spans AS (
      SELECT (date_trunc(CASE WHEN p_by = 'year' THEN 'year' ELSE 'month' END, z.today)
              - make_interval(months => n * CASE WHEN p_by = 'year' THEN 12 ELSE 1 END))::date AS d
      FROM z, generate_series(0, CASE WHEN p_by = 'year' THEN 3 ELSE 5 END) n),
    received AS (SELECT r.on_date AS d, r.cents FROM app.receipts_between(p_org,
      (SELECT min(d) FROM spans), (SELECT (today + 1)::date FROM z)) r)
    SELECT s.d, coalesce(sum(r.cents), 0)::bigint FROM spans s
    LEFT JOIN received r ON r.d >= s.d
      AND r.d < (s.d + make_interval(months => CASE WHEN p_by = 'year' THEN 12 ELSE 1 END))::date
    GROUP BY s.d ORDER BY s.d
  $$;
