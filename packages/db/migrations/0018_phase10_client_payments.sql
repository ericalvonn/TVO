-- 0018: Phase 10 part 5. Client payments, finished (5.18).
--
--  - Partial refunds are recorded against the payment. The invoice, gift or plan
--    invoice shows what was refunded; only a full refund reopens an invoice.
--  - Disputes: open, won or lost. A lost one counts as money returned.
--  - Disconnecting a payment account closes its open payment pages, and says
--    when and why. Archiving an organization disconnects its account.
--
-- Additive and backward compatible: new columns with defaults, and replaced
-- functions that take and return everything they did. No new table.

ALTER TABLE payments
  -- What the processor says was refunded so far.
  ADD COLUMN refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  ADD COLUMN dispute_status text CHECK (dispute_status IN ('open', 'won', 'lost')),
  ADD COLUMN dispute_ref text CHECK (length(dispute_ref) BETWEEN 1 AND 200),
  ADD COLUMN dispute_cents integer NOT NULL DEFAULT 0 CHECK (dispute_cents >= 0),
  ADD COLUMN disputed_at timestamptz,
  ADD COLUMN dispute_respond_by timestamptz,
  ADD CONSTRAINT payments_dispute CHECK ((dispute_status IS NULL) = (dispute_ref IS NULL));
UPDATE payments SET refunded_cents = amount_cents WHERE status = 'refunded';
-- Money that went back: refunds, and a dispute the customer won.
ALTER TABLE payments ADD COLUMN returned_cents integer NOT NULL GENERATED ALWAYS AS (
  least(amount_cents, refunded_cents + CASE WHEN dispute_status = 'lost' THEN dispute_cents ELSE 0 END)) STORED;

-- Of what is counted as paid, how much went back. A payment returned in full
-- stops counting as paid, so it isn't in here.
ALTER TABLE invoices ADD COLUMN refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0);
ALTER TABLE donations ADD COLUMN refunded_cents integer NOT NULL DEFAULT 0
  CHECK (refunded_cents >= 0 AND refunded_cents <= amount_cents);
ALTER TABLE billing_invoices ADD COLUMN refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0);
UPDATE donations SET refunded_cents = amount_cents WHERE status = 'refunded';

ALTER TABLE processor_accounts
  ADD COLUMN disconnected_at timestamptz,
  -- owner: in the dashboard. processor: at the processor. offboarded: the organization was archived.
  ADD COLUMN disconnect_reason text CHECK (disconnect_reason IN ('owner', 'processor', 'offboarded'));
UPDATE processor_accounts SET disconnected_at = updated_at, disconnect_reason = 'owner' WHERE status = 'disconnected';
ALTER TABLE processor_accounts ADD CONSTRAINT processor_accounts_disconnected
  CHECK ((status = 'disconnected') = (disconnected_at IS NOT NULL) AND (disconnected_at IS NULL) = (disconnect_reason IS NULL));

------------------------------------------------------------------------------
-- Refunds and disputes
------------------------------------------------------------------------------

-- Carries a payment's returned money to what it paid for. A payment that came
-- back in full reopens an invoice; a part never does. p_before is what had
-- come back until now. Called only by the two functions below.
CREATE FUNCTION app.apply_returned(p_payment uuid, p_before integer) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
    v_full boolean;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO p FROM public.payments WHERE id = p_payment;
    v_full := p.returned_cents = p.amount_cents AND p_before < p.amount_cents;
    IF v_full THEN UPDATE public.payments SET status = 'refunded' WHERE id = p.id; END IF;
    IF p.purpose = 'invoice' THEN
      UPDATE public.invoices SET
        refunded_cents = (SELECT coalesce(sum(x.returned_cents), 0) FROM public.payments x
                          WHERE x.invoice_id = p.invoice_id AND x.status = 'succeeded')
      WHERE id = p.invoice_id;
      IF v_full THEN
        UPDATE public.invoices SET amount_paid_cents = greatest(amount_paid_cents - p.amount_cents, 0),
          status = CASE WHEN status = 'paid' THEN 'sent' ELSE status END, paid_at = NULL
        WHERE id = p.invoice_id;
      END IF;
    ELSIF p.purpose = 'donation' THEN
      UPDATE public.donations SET refunded_cents = p.returned_cents,
        status = CASE WHEN v_full THEN 'refunded' ELSE status END
      WHERE id = p.donation_id;
    ELSE
      UPDATE public.billing_invoices SET
        refunded_cents = (SELECT coalesce(sum(x.returned_cents), 0) FROM public.payments x
                          WHERE x.billing_invoice_id = p.billing_invoice_id AND x.status = 'succeeded')
      WHERE id = p.billing_invoice_id;
      IF v_full THEN
        -- The client gets a week, so a refund never makes them look late.
        UPDATE public.billing_invoices SET status = 'open', paid_on = NULL, paid_at = NULL, payment_ref = NULL,
          due_on = greatest(due_on, app.today() + 7)
        WHERE id = p.billing_invoice_id AND status = 'paid' AND payment_ref = p.provider_ref;
      END IF;
    END IF;
  END
  $$;

-- The processor refunded part or all of a payment (worker). p_total is
-- everything refunded so far, so repeats and late arrivals change nothing.
CREATE FUNCTION app.record_refund(p_provider text, p_ref text, p_total integer) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE p public.payments%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO p FROM public.payments WHERE provider = p_provider AND provider_ref = p_ref FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('result', 'unknown_payment'); END IF;
    -- Before the payment itself was recorded: ask for it again.
    IF p.status = 'pending' THEN RETURN jsonb_build_object('result', 'retry_later'); END IF;
    IF p_total IS NULL OR p_total <= p.refunded_cents OR p.status = 'failed' THEN
      RETURN jsonb_build_object('result', 'already_recorded');
    END IF;
    UPDATE public.payments SET refunded_cents = least(p_total, amount_cents) WHERE id = p.id;
    PERFORM app.apply_returned(p.id, p.returned_cents);
    RETURN jsonb_build_object('result', 'recorded', 'purpose', p.purpose, 'paymentId', p.id, 'orgId', p.org_id,
      'targetId', coalesce(p.invoice_id, p.donation_id, p.billing_invoice_id), 'status', 'refunded');
  END
  $$;

-- A customer disputed a payment with their bank, or the bank decided (worker).
CREATE FUNCTION app.record_dispute(p_provider text, p_ref text, p_dispute text, p_status text, p_amount integer,
                                   p_respond_by timestamptz) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE p public.payments%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    IF p_status NOT IN ('open', 'won', 'lost') THEN RAISE EXCEPTION 'invalid_input' USING ERRCODE = 'PB422'; END IF;
    SELECT * INTO p FROM public.payments WHERE provider = p_provider AND provider_ref = p_ref FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('result', 'unknown_payment'); END IF;
    IF p.status = 'pending' THEN RETURN jsonb_build_object('result', 'retry_later'); END IF;
    -- Said before, or an old "opened" arriving after the decision.
    IF p.dispute_ref = p_dispute AND (p.dispute_status = p_status OR p.dispute_status <> 'open') THEN
      RETURN jsonb_build_object('result', 'already_recorded');
    END IF;
    -- A second dispute on a payment already lost in one changes nothing we show.
    IF p.dispute_ref <> p_dispute AND p.dispute_status = 'lost' THEN
      RETURN jsonb_build_object('result', 'ignored');
    END IF;
    UPDATE public.payments SET dispute_ref = p_dispute, dispute_status = p_status,
      dispute_cents = least(greatest(coalesce(p_amount, 0), 0), amount_cents),
      disputed_at = CASE WHEN dispute_ref IS NOT DISTINCT FROM p_dispute THEN disputed_at ELSE now() END,
      dispute_respond_by = CASE WHEN p_status = 'open' THEN p_respond_by END
    WHERE id = p.id;
    IF p_status = 'lost' THEN PERFORM app.apply_returned(p.id, p.returned_cents); END IF;
    PERFORM app.enqueue_job('dispute.notice', p.org_id, jsonb_build_object('paymentId', p.id, 'stage', p_status),
      now(), 'dispute:' || p.id || ':' || p_dispute || ':' || p_status);
    RETURN jsonb_build_object('result', 'recorded', 'purpose', p.purpose, 'paymentId', p.id, 'orgId', p.org_id,
      'targetId', coalesce(p.invoice_id, p.donation_id, p.billing_invoice_id), 'status', p_status);
  END
  $$;

-- What a dispute email says, and who gets it (worker). No customer names: the
-- studio gets these too.
CREATE FUNCTION app.dispute_details(p_payment uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (SELECT jsonb_build_object('purpose', p.purpose, 'status', p.dispute_status, 'disputeCents', p.dispute_cents,
        'full', p.status = 'refunded', 'respondBy', p.dispute_respond_by, 'orgName', o.name, 'orgSlug', o.slug,
        'number', coalesce(i.number, b.number, d.receipt_number), 'targetId', coalesce(p.invoice_id, p.donation_id, p.billing_invoice_id),
        'owners', coalesce((SELECT jsonb_agg(u.email::text ORDER BY u.email) FROM public.memberships m
                            JOIN public.users u ON u.id = m.user_id
                            WHERE m.org_id = o.id AND m.role = 'owner' AND m.status = 'active' AND u.disabled_at IS NULL), '[]'),
        'studio', coalesce((SELECT jsonb_agg(u.email::text ORDER BY u.email) FROM public.users u
                            WHERE u.platform_role = 'studio_admin' AND u.disabled_at IS NULL), '[]'))
      FROM public.payments p JOIN public.organizations o ON o.id = p.org_id
      LEFT JOIN public.invoices i ON i.id = p.invoice_id
      LEFT JOIN public.billing_invoices b ON b.id = p.billing_invoice_id
      LEFT JOIN public.donations d ON d.id = p.donation_id
      WHERE p.id = p_payment);
  END
  $$;

-- The processor says a payment succeeded, failed or was refunded. Idempotent.
-- Returns what to send: a receipt for invoices and gifts.
CREATE OR REPLACE FUNCTION app.record_payment(p_provider text, p_ref text, p_status text, p_amount integer) RETURNS jsonb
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
    -- Refunds arrive as the total refunded so far, in one part or several.
    IF p_status = 'refunded' THEN RETURN app.record_refund(p_provider, p_ref, p_amount); END IF;
    IF p.status = p_status THEN RETURN jsonb_build_object('result', 'already_recorded'); END IF;
    IF p.status <> 'pending' THEN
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
-- Disconnecting
------------------------------------------------------------------------------

CREATE FUNCTION app.processor_accounts_before() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.status = 'disconnected' AND OLD.status <> 'disconnected' THEN
      NEW.charges_enabled := false;
      NEW.disconnected_at := now();
      NEW.disconnect_reason := coalesce(nullif(current_setting('app.disconnect_reason', true), ''), 'owner');
      -- Payment pages already open are closed at the processor.
      PERFORM app.enqueue_job('payments.close', NEW.org_id,
        jsonb_build_object('provider', OLD.provider, 'account', OLD.account_ref), now(), 'payments-close:' || NEW.org_id);
    ELSIF NEW.status <> 'disconnected' THEN
      NEW.disconnected_at := NULL;
      NEW.disconnect_reason := NULL;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER processor_accounts_before BEFORE UPDATE ON processor_accounts
  FOR EACH ROW EXECUTE FUNCTION app.processor_accounts_before();

-- The organization cut the connection at the processor (worker).
CREATE FUNCTION app.processor_disconnected(p_provider text, p_ref text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    PERFORM set_config('app.disconnect_reason', 'processor', true);
    UPDATE public.processor_accounts SET status = 'disconnected'
    WHERE provider = p_provider AND account_ref = p_ref AND status <> 'disconnected';
    PERFORM set_config('app.disconnect_reason', '', true);
  END
  $$;

CREATE FUNCTION app.organizations_offboard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM set_config('app.disconnect_reason', 'offboarded', true);
    UPDATE public.processor_accounts SET status = 'disconnected' WHERE org_id = NEW.id AND status <> 'disconnected';
    PERFORM set_config('app.disconnect_reason', '', true);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER organizations_offboard AFTER UPDATE OF status ON organizations
  FOR EACH ROW WHEN (NEW.status = 'archived' AND OLD.status <> 'archived') EXECUTE FUNCTION app.organizations_offboard();

-- Payment pages a customer could still have open (worker). The processor closes
-- them by itself after a day. Plan invoices are paid to the studio: not these.
CREATE FUNCTION app.payments_to_close(p_org uuid, p_provider text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'ref', x.ref)), '[]') FROM (
      SELECT 'payment' AS kind, provider_ref AS ref FROM public.payments
      WHERE org_id = p_org AND provider = p_provider AND purpose <> 'billing' AND status = 'pending'
        AND created_at > now() - interval '25 hours'
      UNION ALL
      SELECT 'monthly', provider_ref FROM public.recurring_donations
      WHERE org_id = p_org AND provider = p_provider AND provider_ref IS NOT NULL AND status = 'pending'
        AND created_at > now() - interval '25 hours') x);
  END
  $$;

-- Whose account a monthly gift is charged in, for stopping it: also after the
-- organization switched payments off here, because the gift goes on there.
CREATE FUNCTION app.recurring_gift_account(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object('account', a.account_ref, 'reachable', a.disconnect_reason IS DISTINCT FROM 'processor')
    FROM public.recurring_donations r JOIN public.processor_accounts a ON a.org_id = r.org_id AND a.provider = r.provider
    WHERE r.id = p_id AND app.money_manager(r.org_id)
  $$;

-- Which money modules the organization has, and whether it can take payments.
CREATE OR REPLACE FUNCTION app.money_status(p_org uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'invoices', app.has_module(p_org, 'invoices'),
      'donations', app.has_module(p_org, 'donations') AND o.type = 'nonprofit',
      'account', CASE WHEN a.org_id IS NULL THEN NULL ELSE jsonb_build_object(
        'provider', a.provider, 'status', a.status, 'chargesEnabled', a.charges_enabled,
        'detailsSubmitted', a.details_submitted,
        'disconnectedAt', a.disconnected_at, 'disconnectReason', a.disconnect_reason,
        -- Monthly gifts run in the organization's own account, so they outlast a disconnect.
        'monthlyGifts', (SELECT count(*) FROM public.recurring_donations r WHERE r.org_id = o.id AND r.status = 'active')) END)
    FROM public.organizations o LEFT JOIN public.processor_accounts a ON a.org_id = o.id
    WHERE o.id = p_org AND app.in_org(p_org) AND (app.is_member(p_org) OR app.is_studio_admin())
  $$;

------------------------------------------------------------------------------
-- Where refunds show
------------------------------------------------------------------------------

-- What the customer's signed invoice link shows (worker): the invoice, its lines
-- and the organization. Drafts are never shown.
CREATE OR REPLACE FUNCTION app.invoice_public(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb;
  BEGIN
    PERFORM app.require_worker();
    SELECT jsonb_build_object(
      'id', i.id, 'orgId', o.id, 'orgName', o.name, 'orgSlug', o.slug, 'branding', o.branding,
      'kind', i.kind, 'number', i.number, 'title', i.title, 'memo', i.memo, 'status', i.status,
      'discountPercent', i.discount_percent, 'subtotalCents', i.subtotal_cents, 'discountCents', i.discount_cents,
      'totalCents', i.total_cents, 'amountPaidCents', i.amount_paid_cents, 'refundedCents', i.refunded_cents, 'issuedOn', i.issued_on, 'dueOn', i.due_on, 'paidAt', i.paid_at,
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

-- The monthly report's numbers, now less what was refunded.
CREATE OR REPLACE FUNCTION app.report_data(p_org uuid, p_month date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org  public.organizations%ROWTYPE;
    v_from timestamptz;
    v_to   timestamptz;
    v      jsonb;
    v_mod  text[];
    v_time jsonb;
  BEGIN
    SELECT * INTO v_org FROM public.organizations WHERE id = p_org;
    v_from := (date_trunc('month', p_month)::date)::timestamp AT TIME ZONE v_org.timezone;
    v_to := ((date_trunc('month', p_month) + interval '1 month')::date)::timestamp AT TIME ZONE v_org.timezone;
    SELECT array_agg(k) INTO v_mod FROM unnest(ARRAY['crm', 'pipeline', 'forms', 'booking', 'events', 'messaging',
      'email_campaigns', 'sms', 'invoices', 'donations', 'proof_room_vault']) k WHERE app.has_module(p_org, k);
    v := jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'orgName', v_org.name, 'orgType', v_org.type,
                            'modules', to_jsonb(coalesce(v_mod, '{}')), 'complete', v_to <= now());
    IF 'crm' = ANY (v_mod) THEN
      v := v || jsonb_build_object('contacts', jsonb_build_object(
        'new', (SELECT count(*) FROM public.contacts WHERE org_id = p_org AND created_at >= v_from AND created_at < v_to
                AND merged_into IS NULL),
        'total', (SELECT count(*) FROM public.contacts WHERE org_id = p_org AND created_at < v_to
                  AND merged_into IS NULL AND archived_at IS NULL)));
    END IF;
    IF 'pipeline' = ANY (v_mod) OR 'forms' = ANY (v_mod) THEN
      v := v || jsonb_build_object('requests', jsonb_build_object(
        'submitted', (SELECT count(*) FROM public.submissions WHERE org_id = p_org AND created_at >= v_from AND created_at < v_to),
        'opened', (SELECT count(*) FROM public.items WHERE org_id = p_org AND created_at >= v_from AND created_at < v_to),
        'resolved', (SELECT count(*) FROM public.items WHERE org_id = p_org AND closed_at >= v_from AND closed_at < v_to),
        'open', (SELECT count(*) FROM public.items i JOIN public.stages s ON s.id = i.stage_id
                 WHERE i.org_id = p_org AND s.category = 'open' AND i.created_at < v_to)));
    END IF;
    IF 'booking' = ANY (v_mod) THEN
      v := v || jsonb_build_object('appointments', (
        SELECT jsonb_build_object(
          'booked', count(*) FILTER (WHERE a.created_at >= v_from AND a.created_at < v_to),
          'held', count(*) FILTER (WHERE a.starts_at >= v_from AND a.starts_at < v_to AND a.status IN ('booked', 'completed')
                                   AND a.starts_at < now()),
          'noShows', count(*) FILTER (WHERE a.starts_at >= v_from AND a.starts_at < v_to AND a.status = 'no_show'),
          'cancelled', count(*) FILTER (WHERE a.starts_at >= v_from AND a.starts_at < v_to AND a.status = 'cancelled'))
        FROM public.appointments a WHERE a.org_id = p_org));
    END IF;
    IF 'events' = ANY (v_mod) THEN
      v := v || jsonb_build_object('events', jsonb_build_object(
        'held', (SELECT count(*) FROM public.events e WHERE e.org_id = p_org AND e.status = 'published'
                 AND e.starts_at >= v_from AND e.starts_at < v_to AND e.starts_at < now()),
        'registrations', (SELECT count(*) FROM public.registrations g WHERE g.org_id = p_org AND g.status = 'confirmed'
                          AND g.created_at >= v_from AND g.created_at < v_to),
        'checkedIn', (SELECT count(*) FROM public.event_participants p WHERE p.org_id = p_org
                      AND p.checked_in_at >= v_from AND p.checked_in_at < v_to)));
    END IF;
    IF 'messaging' = ANY (v_mod) THEN
      v := v || jsonb_build_object('messages', (
        SELECT jsonb_build_object(
          'received', count(*) FILTER (WHERE m.direction = 'inbound'),
          'sent', count(*) FILTER (WHERE m.direction = 'outbound' AND m.automation IS NULL),
          'automatic', count(*) FILTER (WHERE m.direction = 'outbound' AND m.automation IS NOT NULL))
        FROM public.messages m WHERE m.org_id = p_org AND m.created_at >= v_from AND m.created_at < v_to));
    END IF;
    IF 'email_campaigns' = ANY (v_mod) THEN
      v := v || jsonb_build_object('campaigns', jsonb_build_object(
        'sent', (SELECT count(*) FROM public.campaigns WHERE org_id = p_org AND status = 'sent'
                 AND finished_at >= v_from AND finished_at < v_to),
        'emails', (SELECT count(*) FROM public.campaign_sends s JOIN public.campaigns c ON c.id = s.campaign_id
                   WHERE c.org_id = p_org AND s.status IN ('sent', 'delivered')
                     AND c.finished_at >= v_from AND c.finished_at < v_to),
        'unsubscribes', (SELECT count(*) FROM public.consents k WHERE k.org_id = p_org AND k.channel = 'email'
                         AND k.purpose = 'marketing' AND k.status = 'revoked'
                         AND k.created_at >= v_from AND k.created_at < v_to)));
    END IF;
    IF 'sms' = ANY (v_mod) THEN
      v := v || jsonb_build_object('texts', (
        SELECT jsonb_build_object(
          'sent', count(*) FILTER (WHERE m.direction = 'outbound' AND m.status IN ('sent', 'delivered')),
          'reminders', count(*) FILTER (WHERE m.purpose = 'reminder' AND m.status IN ('sent', 'delivered')),
          'received', count(*) FILTER (WHERE m.direction = 'inbound'),
          'optOuts', count(*) FILTER (WHERE m.keyword = 'stop'))
        FROM public.sms_messages m WHERE m.org_id = p_org AND m.created_at >= v_from AND m.created_at < v_to));
    END IF;
    IF 'invoices' = ANY (v_mod) THEN
      v := v || jsonb_build_object('invoices', jsonb_build_object(
        'paidCents', (SELECT coalesce(sum(p.amount_cents - p.returned_cents), 0) FROM public.payments p WHERE p.org_id = p_org
                      AND p.purpose = 'invoice' AND p.status = 'succeeded'
                      AND p.succeeded_at >= v_from AND p.succeeded_at < v_to),
        'sent', (SELECT count(*) FROM public.invoices i WHERE i.org_id = p_org AND i.kind <> 'estimate'
                 AND i.sent_at >= v_from AND i.sent_at < v_to),
        'overdue', (SELECT count(*) FROM public.invoices i WHERE i.org_id = p_org AND i.status = 'sent'
                    AND i.kind <> 'estimate' AND i.due_on < (v_to AT TIME ZONE v_org.timezone)::date)));
    END IF;
    IF 'donations' = ANY (v_mod) AND v_org.type = 'nonprofit' THEN
      v := v || jsonb_build_object('donations', (
        SELECT jsonb_build_object('count', count(*), 'cents', coalesce(sum(d.amount_cents - d.refunded_cents), 0),
                                  'donors', count(DISTINCT d.contact_id),
                                  'monthly', count(*) FILTER (WHERE d.recurring_id IS NOT NULL))
        FROM public.donations d WHERE d.org_id = p_org AND d.status = 'succeeded'
          AND coalesce(d.received_on::timestamp AT TIME ZONE v_org.timezone, d.created_at) >= v_from
          AND coalesce(d.received_on::timestamp AT TIME ZONE v_org.timezone, d.created_at) < v_to));
    END IF;
    IF 'proof_room_vault' = ANY (v_mod) THEN
      v := v || jsonb_build_object('proof', jsonb_build_object(
        'added', (SELECT count(*) FROM public.evidence_items WHERE org_id = p_org AND created_at >= v_from AND created_at < v_to)));
    END IF;
    v_time := app.studio_period(p_org, (date_trunc('month', p_month))::date);
    IF (v_time ->> 'launched')::boolean AND NOT coalesce((v_time ->> 'beforeLaunch')::boolean, false) THEN
      v := v || jsonb_build_object('studioTime', jsonb_build_object(
        'allowanceMinutes', (v_time ->> 'allowanceMinutes')::integer,
        'usedMinutes', (SELECT coalesce(sum(t.minutes), 0) FROM public.studio_time_entries t
                        WHERE t.org_id = p_org AND t.category = 'plan' AND t.voided_at IS NULL
                          AND t.work_date >= date_trunc('month', p_month)::date
                          AND t.work_date < (date_trunc('month', p_month) + interval '1 month')::date)));
    END IF;
    RETURN v;
  END
  $$;

------------------------------------------------------------------------------
-- Ownership and grants
------------------------------------------------------------------------------

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.apply_returned(uuid, integer)', 'app.record_refund(text, text, integer)',
    'app.record_dispute(text, text, text, text, integer, timestamptz)', 'app.dispute_details(uuid)',
    'app.processor_accounts_before()', 'app.processor_disconnected(text, text)', 'app.organizations_offboard()',
    'app.payments_to_close(uuid, text)', 'app.recurring_gift_account(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;

-- Only what the API calls directly. Each checks the caller: the worker's
-- setting, or for recurring_gift_account an owner or manager.
GRANT EXECUTE ON FUNCTION app.record_dispute(text, text, text, text, integer, timestamptz), app.dispute_details(uuid),
  app.processor_disconnected(text, text), app.payments_to_close(uuid, text), app.recurring_gift_account(uuid) TO app_user;
