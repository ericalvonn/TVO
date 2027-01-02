-- 0020: Orders from Proof & Batter: one-time upgrades and merchandise.
--
-- An owner or manager asks; the studio sends a price; the owner approves it and
-- the invoice goes out. Asking never charges anything, and work starts once the
-- invoice is paid.
--
--  requested:   waiting for the studio's price.
--  priced:      waiting for the owner's answer.
--  approved:    the owner approved; its Proof & Batter invoice is issued.
--  in_progress: paid, and the studio started.
--  done, declined (by either side), cancelled (by the client, or its invoice was voided).
--
-- Additive: one new table and new functions.

CREATE TABLE studio_orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  -- full_upgrade: everything in a bigger plan, once. partial_upgrade: pieces from
  -- the price list. merchandise: printed goods.
  kind          text NOT NULL CHECK (kind IN ('full_upgrade', 'partial_upgrade', 'merchandise')),
  title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  plan_code     text REFERENCES plans(code),
  product_codes text[] NOT NULL DEFAULT '{}',
  merch_type    text CHECK (merch_type IN ('shirts', 'drinkware', 'stickers', 'banners', 'cards', 'other')),
  quantity      integer CHECK (quantity BETWEEN 1 AND 100000),
  needed_on     date,
  details       text NOT NULL DEFAULT '' CHECK (length(details) <= 5000),
  -- The client's artwork, in this organization's own part of file storage.
  artwork_key   text UNIQUE CHECK (artwork_key LIKE 'orgs/' || org_id::text || '/%'),
  artwork_name  text CHECK (length(btrim(artwork_name)) BETWEEN 1 AND 255),
  artwork_type  text CHECK (length(artwork_type) <= 100),
  status        text NOT NULL DEFAULT 'requested'
                CHECK (status IN ('requested', 'priced', 'approved', 'in_progress', 'done', 'declined', 'cancelled')),
  price_cents   integer CHECK (price_cents > 0),
  price_note    text NOT NULL DEFAULT '' CHECK (length(price_note) <= 1000),
  priced_by     uuid REFERENCES users(id),
  priced_at     timestamptz,
  approved_by   uuid REFERENCES users(id),
  approved_at   timestamptz,
  invoice_id    uuid,
  -- Kept in step with the invoice, so the studio's list and a manager can see it's paid.
  paid_at       timestamptz,
  closed_reason text CHECK (length(closed_reason) <= 1000),
  requested_by  uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, invoice_id) REFERENCES billing_invoices (org_id, id),
  CHECK ((kind = 'full_upgrade') = (plan_code IS NOT NULL)),
  CHECK ((kind = 'partial_upgrade') = (cardinality(product_codes) > 0)),
  CHECK ((kind = 'merchandise') = (merch_type IS NOT NULL AND quantity IS NOT NULL)),
  CHECK (num_nonnulls(artwork_key, artwork_name, artwork_type) IN (0, 3)),
  CHECK (status NOT IN ('priced', 'approved', 'in_progress', 'done') OR price_cents IS NOT NULL),
  CHECK (status NOT IN ('approved', 'in_progress', 'done') OR (approved_at IS NOT NULL AND invoice_id IS NOT NULL))
);
CREATE INDEX studio_orders_org ON studio_orders (org_id, created_at DESC);
CREATE INDEX studio_orders_open ON studio_orders (status, created_at)
  WHERE status IN ('requested', 'priced', 'approved', 'in_progress');
CREATE INDEX studio_orders_invoice ON studio_orders (invoice_id);
CREATE INDEX studio_orders_plan ON studio_orders (plan_code);
CREATE INDEX studio_orders_requested_by ON studio_orders (requested_by);
CREATE INDEX studio_orders_priced_by ON studio_orders (priced_by);
CREATE INDEX studio_orders_approved_by ON studio_orders (approved_by);
CREATE TRIGGER studio_orders_touch BEFORE UPDATE ON studio_orders FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE studio_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_orders FORCE ROW LEVEL SECURITY;
-- Their owners and managers, and the studio. Every change goes through the functions below.
CREATE POLICY studio_orders_read ON studio_orders FOR SELECT TO app_user
  USING ((SELECT app.is_studio_admin()) OR
         (org_id = (SELECT app.current_org_id()) AND (SELECT app.can_see_studio_work((SELECT app.current_org_id())))));
GRANT SELECT ON studio_orders TO app_user;
GRANT SELECT, INSERT, UPDATE ON public.studio_orders TO app_definer;

-- The plan a full upgrade means: the next one up that has a place in the list. NULL at the top.
CREATE FUNCTION app.next_plan(p_org uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT n.code FROM public.organizations o
    JOIN public.plans p ON p.code = o.plan_code
    JOIN public.plans n ON n.active AND n.sort_order > p.sort_order
    WHERE o.id = p_org AND app.can_manage(p_org)
    ORDER BY n.sort_order LIMIT 1
  $$;

-- What may be picked for a partial upgrade: things bought once, with a price in the list.
CREATE FUNCTION app.order_piece(p public.products) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT p.available AND NOT p.price_is_quote
       AND ((p.kind = 'creative_extra' AND p.billing = 'one_time') OR p.kind = 'hour_block')
  $$;

-- An owner or manager asks. Nothing is charged.
CREATE FUNCTION app.place_order(p_org uuid, p jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_kind  text := p ->> 'kind';
    v_codes text[] := '{}';
    v_names text;
    v_plan  text;
    v_title text;
    v_type  text := p ->> 'merchType';
    v_qty   integer := (p ->> 'quantity')::integer;
    v_need  date := (p ->> 'neededOn')::date;
    v_id    uuid;
  BEGIN
    PERFORM app.require_org_context(p_org);
    IF NOT app.can_manage(p_org) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF v_need < app.today() THEN RAISE EXCEPTION 'invalid_date' USING ERRCODE = 'PB422'; END IF;
    -- One organization's requests can't bury everyone else's.
    PERFORM 1 FROM public.organizations WHERE id = p_org FOR UPDATE;
    IF (SELECT count(*) FROM public.studio_orders WHERE org_id = p_org AND status = 'requested') >= 20 THEN
      RAISE EXCEPTION 'too_many_orders' USING ERRCODE = 'PB409';
    END IF;
    IF v_kind = 'full_upgrade' THEN
      v_plan := app.next_plan(p_org);
      IF v_plan IS NULL THEN RAISE EXCEPTION 'no_bigger_plan' USING ERRCODE = 'PB409'; END IF;
      SELECT 'Full upgrade, one time: everything in ' || name INTO v_title FROM public.plans WHERE code = v_plan;
      v_type := NULL; v_qty := NULL;
    ELSIF v_kind = 'partial_upgrade' THEN
      SELECT array_agg(pr.code ORDER BY pr.sort_order), string_agg(pr.name, ', ' ORDER BY pr.sort_order)
        INTO v_codes, v_names
      FROM public.products pr
      WHERE pr.code IN (SELECT jsonb_array_elements_text(p -> 'productCodes')) AND app.order_piece(pr);
      IF v_codes IS NULL OR cardinality(v_codes) <>
         (SELECT count(DISTINCT c) FROM jsonb_array_elements_text(p -> 'productCodes') c) THEN
        RAISE EXCEPTION 'unknown_product' USING ERRCODE = 'PB422';
      END IF;
      v_title := 'Partial upgrade: ' || v_names;
      IF length(v_title) > 300 THEN v_title := left(v_title, 299) || '…'; END IF;
      v_type := NULL; v_qty := NULL;
    ELSIF v_kind = 'merchandise' THEN
      IF v_type IS NULL OR v_qty IS NULL THEN RAISE EXCEPTION 'invalid_quantity' USING ERRCODE = 'PB422'; END IF;
      v_title := 'Merchandise: ' || v_qty || ' ' || CASE v_type
        WHEN 'shirts' THEN 'shirts' WHEN 'drinkware' THEN 'cups and tumblers'
        WHEN 'stickers' THEN 'stickers and labels' WHEN 'banners' THEN 'banners and signs'
        WHEN 'cards' THEN 'cards and flyers' ELSE 'of something else' END;
    ELSE
      RAISE EXCEPTION 'invalid_details' USING ERRCODE = 'PB422';
    END IF;
    INSERT INTO public.studio_orders (org_id, kind, title, plan_code, product_codes, merch_type, quantity, needed_on,
                                      details, requested_by)
    VALUES (p_org, v_kind, v_title, v_plan, v_codes, v_type, v_qty, v_need, btrim(coalesce(p ->> 'details', '')), app.me())
    RETURNING id INTO v_id;
    PERFORM app.write_audit(p_org, 'order.requested', 'studio_orders', v_id::text, NULL,
      jsonb_build_object('kind', v_kind, 'title', v_title));
    PERFORM app.enqueue_job('order.requested', p_org, jsonb_build_object('orderId', v_id), now(), 'order-requested:' || v_id);
    RETURN v_id;
  END
  $$;

-- Artwork for an order that hasn't been answered yet. A new file replaces the one before.
CREATE FUNCTION app.set_order_artwork(p_id uuid, p_key text, p_name text, p_type text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.studio_orders%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.studio_orders WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_manage(r.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(r.org_id);
    IF r.status NOT IN ('requested', 'priced') THEN RAISE EXCEPTION 'order_closed' USING ERRCODE = 'PB409'; END IF;
    UPDATE public.studio_orders SET artwork_key = p_key, artwork_name = p_name, artwork_type = p_type WHERE id = p_id;
  END
  $$;

-- The studio's price. It can be changed until the owner answers.
CREATE FUNCTION app.price_order(p_id uuid, p_price_cents integer, p_note text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.studio_orders%ROWTYPE;
  BEGIN
    PERFORM app.require_studio_admin();
    SELECT * INTO r FROM public.studio_orders WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF r.status NOT IN ('requested', 'priced') THEN RAISE EXCEPTION 'order_closed' USING ERRCODE = 'PB409'; END IF;
    IF p_price_cents IS NULL OR p_price_cents <= 0 THEN RAISE EXCEPTION 'price_required' USING ERRCODE = 'PB422'; END IF;
    UPDATE public.studio_orders SET status = 'priced', price_cents = p_price_cents, price_note = btrim(coalesce(p_note, '')),
      priced_by = app.me(), priced_at = now()
    WHERE id = p_id;
    PERFORM app.write_audit(r.org_id, 'order.priced', 'studio_orders', p_id::text, NULL,
      jsonb_build_object('priceCents', p_price_cents));
    PERFORM app.enqueue_job('order.priced', r.org_id, jsonb_build_object('orderId', p_id, 'priceCents', p_price_cents),
      now(), 'order-priced:' || p_id || ':' || p_price_cents);
  END
  $$;

-- The owner's answer. They approve the price they saw: if it changed since, they look again.
CREATE FUNCTION app.answer_order(p_id uuid, p_approve boolean, p_price_cents integer, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r     public.studio_orders%ROWTYPE;
    v_inv uuid;
    v_was text := current_setting('app.job_worker', true);
  BEGIN
    SELECT * INTO r FROM public.studio_orders WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_studio_work(r.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(r.org_id);
    -- Their own decision: never a manager's, and never the studio's for them.
    IF NOT app.has_role(r.org_id, '{owner}') THEN RAISE EXCEPTION 'owners_only' USING ERRCODE = 'PB403'; END IF;
    IF r.status <> 'priced' THEN RAISE EXCEPTION 'already_answered' USING ERRCODE = 'PB409'; END IF;
    IF NOT p_approve THEN
      UPDATE public.studio_orders SET status = 'declined', closed_reason = nullif(btrim(coalesce(p_reason, '')), '')
      WHERE id = p_id;
      PERFORM app.write_audit(r.org_id, 'order.declined', 'studio_orders', p_id::text, p_reason, '{}');
      RETURN jsonb_build_object('status', 'declined', 'invoiceId', NULL);
    END IF;
    IF p_price_cents IS DISTINCT FROM r.price_cents THEN RAISE EXCEPTION 'price_changed' USING ERRCODE = 'PB409'; END IF;
    -- The owner's approval issues the invoice, as it does for a product. Only for this call.
    PERFORM set_config('app.job_worker', 'on', true);
    v_inv := app.create_billing_invoice(r.org_id, NULL, 'addon', NULL, NULL, 0, app.today() + 7,
      jsonb_build_array(jsonb_build_object('description', r.title, 'unitCents', r.price_cents)));
    PERFORM set_config('app.job_worker', coalesce(v_was, ''), true);
    UPDATE public.studio_orders SET status = 'approved', approved_by = app.me(), approved_at = now(), invoice_id = v_inv
    WHERE id = p_id;
    PERFORM app.write_audit(r.org_id, 'order.approved', 'studio_orders', p_id::text, NULL,
      jsonb_build_object('priceCents', r.price_cents, 'invoiceId', v_inv));
    RETURN jsonb_build_object('status', 'approved', 'invoiceId', v_inv);
  END
  $$;

-- The studio starts (once paid), finishes or declines; the client cancels before approving.
CREATE FUNCTION app.set_order_status(p_id uuid, p_status text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.studio_orders%ROWTYPE; v_ok boolean;
  BEGIN
    SELECT * INTO r FROM public.studio_orders WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_studio_work(r.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF p_status = 'cancelled' THEN
      PERFORM app.require_org_context(r.org_id);
      IF NOT app.can_manage(r.org_id) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
      v_ok := r.status IN ('requested', 'priced');
    ELSE
      PERFORM app.require_studio_admin();
      v_ok := CASE p_status
        WHEN 'in_progress' THEN r.status = 'approved'
        WHEN 'done' THEN r.status = 'in_progress'
        WHEN 'declined' THEN r.status IN ('requested', 'priced')
        ELSE false END;
      IF p_status = 'declined' AND length(btrim(coalesce(p_reason, ''))) < 3 THEN
        RAISE EXCEPTION 'say_why' USING ERRCODE = 'PB422';
      END IF;
    END IF;
    IF NOT v_ok THEN RAISE EXCEPTION 'order_closed' USING ERRCODE = 'PB409'; END IF;
    IF p_status = 'in_progress' AND r.paid_at IS NULL THEN
      RAISE EXCEPTION 'order_not_paid' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.studio_orders SET status = p_status,
      closed_reason = CASE WHEN p_status IN ('declined', 'cancelled') THEN nullif(btrim(coalesce(p_reason, '')), '') END
    WHERE id = p_id;
    PERFORM app.write_audit(r.org_id, 'order.' || p_status, 'studio_orders', p_id::text, p_reason, '{}');
  END
  $$;

-- The order follows its invoice: paid, open again after a refund, or voided
-- (which closes the order, unless work already started).
CREATE FUNCTION app.billing_invoices_orders() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.status = 'void' AND OLD.status <> 'void' THEN
      UPDATE public.studio_orders SET status = 'cancelled', closed_reason = 'Invoice voided'
      WHERE invoice_id = NEW.id AND status = 'approved';
    END IF;
    IF (NEW.status = 'paid') <> (OLD.status = 'paid') THEN
      UPDATE public.studio_orders SET paid_at = CASE WHEN NEW.status = 'paid' THEN now() END
      WHERE invoice_id = NEW.id;
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER billing_invoices_orders AFTER UPDATE OF status ON billing_invoices
  FOR EACH ROW EXECUTE FUNCTION app.billing_invoices_orders();

-- For the emails (worker): who to tell, and about what.
CREATE FUNCTION app.order_details(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (SELECT jsonb_build_object(
        'title', r.title, 'status', r.status, 'priceCents', r.price_cents, 'priceNote', r.price_note,
        'neededOn', to_char(r.needed_on, 'YYYY-MM-DD'), 'orgName', o.name, 'orgSlug', o.slug,
        'owners', coalesce((SELECT jsonb_agg(u.email::text ORDER BY u.email) FROM public.memberships m
                            JOIN public.users u ON u.id = m.user_id
                            WHERE m.org_id = o.id AND m.role = 'owner' AND m.status <> 'removed'
                              AND u.disabled_at IS NULL), '[]'),
        'studio', coalesce((SELECT jsonb_agg(u.email::text ORDER BY u.email) FROM public.users u
                            WHERE u.platform_role = 'studio_admin' AND u.disabled_at IS NULL), '[]'))
      FROM public.studio_orders r JOIN public.organizations o ON o.id = r.org_id WHERE r.id = p_id);
  END
  $$;

-- Money received from an organization's own customers and donors, less refunds, by
-- month or year, in its time zone. Row security decides what the caller can count.
CREATE FUNCTION app.money_received(p_org uuid, p_by text) RETURNS TABLE (starts_on date, cents bigint)
  LANGUAGE sql STABLE SET search_path = pg_catalog, public
  AS $$
    WITH z AS (SELECT (now() AT TIME ZONE timezone)::date AS today, timezone FROM public.organizations WHERE id = p_org),
    spans AS (
      SELECT (date_trunc(CASE WHEN p_by = 'year' THEN 'year' ELSE 'month' END, z.today)
              - make_interval(months => n * CASE WHEN p_by = 'year' THEN 12 ELSE 1 END))::date AS d
      FROM z, generate_series(0, CASE WHEN p_by = 'year' THEN 3 ELSE 5 END) n),
    received AS (
      SELECT (p.succeeded_at AT TIME ZONE z.timezone)::date AS d, p.amount_cents - p.returned_cents AS cents
      FROM public.payments p, z
      WHERE p.org_id = p_org AND p.purpose = 'invoice' AND p.status IN ('succeeded', 'refunded')
        AND p.succeeded_at IS NOT NULL
      UNION ALL
      SELECT g.received_on, g.amount_cents - g.refunded_cents FROM public.donations g
      WHERE g.org_id = p_org AND g.status = 'succeeded')
    SELECT s.d, coalesce(sum(r.cents), 0)::bigint FROM spans s
    LEFT JOIN received r ON r.d >= s.d
      AND r.d < (s.d + make_interval(months => CASE WHEN p_by = 'year' THEN 12 ELSE 1 END))::date
    GROUP BY s.d ORDER BY s.d
  $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.next_plan(uuid)', 'app.place_order(uuid, jsonb)',
    'app.set_order_artwork(uuid, text, text, text)', 'app.price_order(uuid, integer, text)',
    'app.answer_order(uuid, boolean, integer, text)', 'app.set_order_status(uuid, text, text)',
    'app.billing_invoices_orders()', 'app.order_details(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION app.order_piece(public.products), app.money_received(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.order_piece(public.products) TO app_definer, app_user;
GRANT EXECUTE ON FUNCTION app.next_plan(uuid), app.place_order(uuid, jsonb), app.set_order_artwork(uuid, text, text, text),
  app.price_order(uuid, integer, text), app.answer_order(uuid, boolean, integer, text),
  app.set_order_status(uuid, text, text), app.order_details(uuid), app.money_received(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.can_manage(uuid) TO app_definer;
