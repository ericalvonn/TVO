-- 0012: Phase 7. Texting (carrier registration, consent, STOP/HELP, quiet
-- hours, billed at cost plus 20%), the built-in automation recipes, the owner's
-- monthly report and the studio dashboard.
--
-- Who sees what:
--   sms_registrations     owners, managers and studio admins read; only studio admins change it
--   sms_messages          owners, managers and studio admins read; written by the system
--   automation_recipes    owners, managers and studio admins read; only studio admins change them
--   report_snapshots      owners, managers and studio admins read; written by the worker
-- Business texting stays off until the brand and the campaign are both approved
-- and a sending number is set. Texts go only to the number a person agreed on,
-- never to a minor, and never in the organization's quiet hours.

------------------------------------------------------------------------------
-- Helpers and changes to earlier tables
------------------------------------------------------------------------------

-- A phone number in E.164 form, or NULL. Ten-digit numbers are taken as US.
CREATE FUNCTION app.e164(p text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT CASE
      WHEN p IS NULL THEN NULL
      WHEN btrim(p) LIKE '+%' THEN
        CASE WHEN regexp_replace(p, '\D', '', 'g') ~ '^[1-9][0-9]{6,14}$'
             THEN '+' || regexp_replace(p, '\D', '', 'g') END
      WHEN regexp_replace(p, '\D', '', 'g') ~ '^[2-9][0-9]{9}$' THEN '+1' || regexp_replace(p, '\D', '', 'g')
      WHEN regexp_replace(p, '\D', '', 'g') ~ '^1[2-9][0-9]{9}$' THEN '+' || regexp_replace(p, '\D', '', 'g')
    END
  $$;

CREATE INDEX contacts_phone_e164 ON contacts (org_id, app.e164(phone)) WHERE phone IS NOT NULL;
CREATE INDEX consents_sms_address ON consents (org_id, app.e164(address::text)) WHERE channel = 'sms';

-- Texting STOP, START or HELP lands in the consent log too.
ALTER TABLE consents DROP CONSTRAINT consents_source_check;
ALTER TABLE consents ADD CONSTRAINT consents_source_check
  CHECK (source IN ('form', 'booking', 'event', 'newsletter', 'portal', 'manual', 'import', 'unsubscribe',
                    'complaint', 'backfill', 'donation', 'keyword'));

-- Texts appear in each contact's thread beside email and portal messages.
ALTER TABLE messages DROP CONSTRAINT messages_channel_check;
ALTER TABLE messages ADD CONSTRAINT messages_channel_check CHECK (channel IN ('email', 'portal', 'sms'));
-- Which built-in recipe sent it, if one did.
ALTER TABLE messages ADD COLUMN automation text
  CHECK (automation IN ('inquiry_follow_up', 'booking_reminders', 'registration_confirmation', 'case_feedback'));

-- Saved texts: a template on the sms channel holds plain text, no blocks.
ALTER TABLE templates DROP CONSTRAINT templates_channel_check;
ALTER TABLE templates ADD CONSTRAINT templates_channel_check CHECK (channel IN ('email', 'sms'));
ALTER TABLE templates ADD COLUMN sms_body text CHECK (length(btrim(sms_body)) BETWEEN 1 AND 640);
ALTER TABLE templates ADD CONSTRAINT templates_sms_body CHECK ((channel = 'sms') = (sms_body IS NOT NULL));

-- Texting is billed after the month it was used, at cost plus 20%.
ALTER TABLE billing_invoices DROP CONSTRAINT billing_invoices_kind_check;
ALTER TABLE billing_invoices ADD CONSTRAINT billing_invoices_kind_check
  CHECK (kind IN ('subscription', 'setup', 'cancellation', 'overage', 'usage', 'other'));

-- Texting comes with every platform plan (it carries Foundation's reminders).
UPDATE plans SET modules = array_append(modules, 'sms')
WHERE includes_platform AND NOT ('sms' = ANY (modules));

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

-- One per organization. The studio registers the brand and the campaign with
-- the carriers in the provider's console and records each step here.
CREATE TABLE sms_registrations (
  org_id                uuid PRIMARY KEY REFERENCES organizations(id),
  provider              text NOT NULL DEFAULT 'twilio' CHECK (provider ~ '^[a-z]{2,20}$'),
  brand_status          text NOT NULL DEFAULT 'not_started'
                        CHECK (brand_status IN ('not_started', 'submitted', 'approved', 'rejected')),
  brand_ref             text CHECK (length(brand_ref) <= 100),
  brand_submitted_on    date,
  brand_decided_on      date,
  campaign_status       text NOT NULL DEFAULT 'not_started'
                        CHECK (campaign_status IN ('not_started', 'submitted', 'approved', 'rejected')),
  campaign_ref          text CHECK (length(campaign_ref) <= 100),
  campaign_submitted_on date,
  campaign_decided_on   date,
  use_case              text NOT NULL
                        DEFAULT 'Appointment reminders and confirmations, and replies to people who opted in to texts.'
                        CHECK (length(btrim(use_case)) BETWEEN 10 AND 500),
  sending_number        text UNIQUE CHECK (sending_number ~ '^\+1[2-9][0-9]{9}$'),
  messaging_service_ref text CHECK (length(messaging_service_ref) <= 100),
  -- A phone number or email address given in the HELP reply.
  help_contact          text CHECK (length(btrim(help_contact)) BETWEEN 3 AND 120),
  quiet_start           time NOT NULL DEFAULT '21:00',
  quiet_end             time NOT NULL DEFAULT '08:00',
  rejection_note        text CHECK (length(rejection_note) <= 1000),
  notes                 text CHECK (length(notes) <= 2000),
  updated_by            uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (quiet_start <> quiet_end),
  CHECK (campaign_status IN ('not_started', 'rejected') OR brand_status = 'approved')
);
CREATE TRIGGER sms_registrations_touch BEFORE UPDATE ON sms_registrations
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Every text in or out. Bodies are kept so the thread and the log can show
-- them; the provider's cost is recorded once it is known.
CREATE TABLE sms_messages (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  contact_id         uuid,
  message_id         uuid REFERENCES messages(id) ON DELETE SET NULL,
  direction          text NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  purpose            text NOT NULL
                     CHECK (purpose IN ('reminder', 'confirmation', 'message', 'keyword_reply', 'reply')),
  to_number          text NOT NULL CHECK (to_number ~ '^\+[1-9][0-9]{6,14}$'),
  from_number        text NOT NULL CHECK (from_number ~ '^\+[1-9][0-9]{6,14}$'),
  body               text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 1600),
  status             text NOT NULL
                     CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'received', 'skipped')),
  skip_reason        text CHECK (skip_reason IN ('quiet_hours', 'opted_out', 'expired', 'not_ready')),
  keyword            text CHECK (keyword IN ('stop', 'start', 'help')),
  send_after         timestamptz,
  send_before        timestamptz,
  segments           integer CHECK (segments BETWEEN 1 AND 20),
  provider_ref       text UNIQUE CHECK (length(provider_ref) <= 100),
  cost_cents         numeric(10, 4) CHECK (cost_cents >= 0),
  priced_at          timestamptz,
  billing_invoice_id uuid REFERENCES billing_invoices(id),
  error              text CHECK (length(error) <= 1000),
  dedupe_key         text UNIQUE CHECK (length(dedupe_key) <= 300),
  sent_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)),
  CHECK ((direction = 'inbound') = (status = 'received'))
);
CREATE INDEX sms_messages_org ON sms_messages (org_id, created_at DESC);
CREATE INDEX sms_messages_to ON sms_messages (org_id, to_number, created_at DESC);
CREATE INDEX sms_messages_unpriced ON sms_messages (created_at) WHERE provider_ref IS NOT NULL AND cost_cents IS NULL;
CREATE INDEX sms_messages_unbilled ON sms_messages (org_id) WHERE cost_cents IS NOT NULL AND billing_invoice_id IS NULL;
CREATE TRIGGER sms_messages_touch BEFORE UPDATE ON sms_messages FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- The four built-in recipes. A missing row means the recipe's defaults.
CREATE TABLE automation_recipes (
  org_id     uuid NOT NULL REFERENCES organizations(id),
  recipe     text NOT NULL
             CHECK (recipe IN ('inquiry_follow_up', 'booking_reminders', 'registration_confirmation', 'case_feedback')),
  enabled    boolean NOT NULL,
  settings   jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  updated_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, recipe)
);
CREATE TRIGGER automation_recipes_touch BEFORE UPDATE ON automation_recipes
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Each month's report is fixed once it is made, so it reads the same later.
CREATE TABLE report_snapshots (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  month      date NOT NULL CHECK (extract(day FROM month) = 1),
  data       jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  emailed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, month)
);

------------------------------------------------------------------------------
-- Texting: registration and readiness
------------------------------------------------------------------------------

-- Ready to text: the module is on, the brand and campaign are approved, and a number is set.
CREATE FUNCTION app.sms_ready(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT app.has_module(p_org, 'sms') AND EXISTS (
      SELECT 1 FROM public.sms_registrations r
      WHERE r.org_id = p_org AND r.brand_status = 'approved' AND r.campaign_status = 'approved'
        AND r.sending_number IS NOT NULL)
  $$;

-- Where registration stands, for the checklist, the inbox and the studio.
CREATE FUNCTION app.sms_status(p_org uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.sms_registrations%ROWTYPE; v_full boolean;
  BEGIN
    IF NOT (app.is_worker_here(p_org) OR (app.in_org(p_org) AND app.is_studio_admin())) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    v_full := app.can_manage(p_org) OR app.is_studio_admin();
    SELECT * INTO r FROM public.sms_registrations WHERE org_id = p_org;
    RETURN jsonb_build_object(
      'module', app.has_module(p_org, 'sms'),
      'ready', app.sms_ready(p_org),
      'stage', CASE
        WHEN r.org_id IS NULL OR r.brand_status = 'not_started' THEN 'not_started'
        WHEN r.brand_status = 'rejected' OR r.campaign_status = 'rejected' THEN 'rejected'
        WHEN r.brand_status = 'submitted' THEN 'brand_review'
        WHEN r.campaign_status = 'not_started' THEN 'campaign_needed'
        WHEN r.campaign_status = 'submitted' THEN 'campaign_review'
        WHEN r.sending_number IS NULL THEN 'number_needed'
        ELSE 'approved' END,
      'sendingNumber', r.sending_number,
      'quietStart', to_char(coalesce(r.quiet_start, '21:00'), 'HH24:MI'),
      'quietEnd', to_char(coalesce(r.quiet_end, '08:00'), 'HH24:MI'),
      'registration', CASE WHEN v_full AND r.org_id IS NOT NULL THEN jsonb_build_object(
        'provider', r.provider, 'brandStatus', r.brand_status, 'brandRef', r.brand_ref,
        'brandSubmittedOn', r.brand_submitted_on, 'brandDecidedOn', r.brand_decided_on,
        'campaignStatus', r.campaign_status, 'campaignRef', r.campaign_ref,
        'campaignSubmittedOn', r.campaign_submitted_on, 'campaignDecidedOn', r.campaign_decided_on,
        'useCase', r.use_case, 'messagingServiceRef', r.messaging_service_ref, 'helpContact', r.help_contact,
        'rejectionNote', r.rejection_note, 'notes', r.notes, 'updatedAt', r.updated_at) END);
  END
  $$;

-- Studio admins record each registration step. Only keys present change.
CREATE FUNCTION app.set_sms_registration(p_org uuid, p jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r      public.sms_registrations%ROWTYPE;
    v_old  jsonb;
    k      text;
    v_txt  text;
  BEGIN
    IF NOT (app.in_org(p_org) AND app.is_studio_admin()) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'invalid_details' USING ERRCODE = 'PB422'; END IF;
    INSERT INTO public.sms_registrations (org_id, updated_by) VALUES (p_org, app.me()) ON CONFLICT (org_id) DO NOTHING;
    SELECT * INTO r FROM public.sms_registrations WHERE org_id = p_org FOR UPDATE;
    v_old := to_jsonb(r);

    FOREACH k IN ARRAY ARRAY['brand', 'campaign'] LOOP
      IF p ? (k || 'Status') THEN
        v_txt := p ->> (k || 'Status');
        IF v_txt NOT IN ('not_started', 'submitted', 'approved', 'rejected') THEN
          RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'PB422';
        END IF;
        IF k = 'brand' THEN
          IF v_txt IS DISTINCT FROM r.brand_status THEN
            r.brand_status := v_txt;
            r.brand_submitted_on := CASE WHEN v_txt = 'not_started' THEN NULL
                                         ELSE coalesce(r.brand_submitted_on, app.today()) END;
            r.brand_decided_on := CASE WHEN v_txt IN ('approved', 'rejected') THEN app.today() END;
          END IF;
        ELSIF v_txt IS DISTINCT FROM r.campaign_status THEN
          r.campaign_status := v_txt;
          r.campaign_submitted_on := CASE WHEN v_txt = 'not_started' THEN NULL
                                          ELSE coalesce(r.campaign_submitted_on, app.today()) END;
          r.campaign_decided_on := CASE WHEN v_txt IN ('approved', 'rejected') THEN app.today() END;
        END IF;
      END IF;
    END LOOP;
    -- A brand that is no longer approved takes the campaign back with it.
    IF r.brand_status <> 'approved' AND r.campaign_status IN ('submitted', 'approved') THEN
      RAISE EXCEPTION 'brand_not_approved' USING ERRCODE = 'PB422';
    END IF;
    IF p ? 'brandSubmittedOn' THEN r.brand_submitted_on := nullif(p ->> 'brandSubmittedOn', '')::date; END IF;
    IF p ? 'campaignSubmittedOn' THEN r.campaign_submitted_on := nullif(p ->> 'campaignSubmittedOn', '')::date; END IF;
    IF p ? 'brandRef' THEN r.brand_ref := nullif(btrim(p ->> 'brandRef'), ''); END IF;
    IF p ? 'campaignRef' THEN r.campaign_ref := nullif(btrim(p ->> 'campaignRef'), ''); END IF;
    IF p ? 'useCase' THEN r.use_case := btrim(p ->> 'useCase'); END IF;
    IF p ? 'messagingServiceRef' THEN r.messaging_service_ref := nullif(btrim(p ->> 'messagingServiceRef'), ''); END IF;
    IF p ? 'helpContact' THEN r.help_contact := nullif(btrim(p ->> 'helpContact'), ''); END IF;
    IF p ? 'rejectionNote' THEN r.rejection_note := nullif(btrim(p ->> 'rejectionNote'), ''); END IF;
    IF p ? 'notes' THEN r.notes := nullif(btrim(p ->> 'notes'), ''); END IF;
    IF p ? 'sendingNumber' THEN
      v_txt := nullif(btrim(coalesce(p ->> 'sendingNumber', '')), '');
      r.sending_number := app.e164(v_txt);
      IF v_txt IS NOT NULL AND (r.sending_number IS NULL OR r.sending_number !~ '^\+1') THEN
        RAISE EXCEPTION 'invalid_phone' USING ERRCODE = 'PB422';
      END IF;
    END IF;
    IF p ? 'quietStart' THEN r.quiet_start := (p ->> 'quietStart')::time; END IF;
    IF p ? 'quietEnd' THEN r.quiet_end := (p ->> 'quietEnd')::time; END IF;
    IF r.campaign_status = 'approved' AND r.help_contact IS NULL THEN
      RAISE EXCEPTION 'missing_required:helpContact' USING ERRCODE = 'PB422';
    END IF;

    BEGIN
      UPDATE public.sms_registrations SET
        brand_status = r.brand_status, brand_ref = r.brand_ref, brand_submitted_on = r.brand_submitted_on,
        brand_decided_on = r.brand_decided_on, campaign_status = r.campaign_status, campaign_ref = r.campaign_ref,
        campaign_submitted_on = r.campaign_submitted_on, campaign_decided_on = r.campaign_decided_on,
        use_case = r.use_case, sending_number = r.sending_number, messaging_service_ref = r.messaging_service_ref,
        help_contact = r.help_contact, quiet_start = r.quiet_start, quiet_end = r.quiet_end,
        rejection_note = r.rejection_note, notes = r.notes, updated_by = app.me()
      WHERE org_id = p_org;
    EXCEPTION
      WHEN unique_violation THEN RAISE EXCEPTION 'number_in_use' USING ERRCODE = 'PB409';
      WHEN check_violation THEN RAISE EXCEPTION 'invalid_registration' USING ERRCODE = 'PB422';
    END;
    PERFORM app.write_audit(p_org, 'sms_registration.updated', 'sms_registrations', p_org::text, NULL,
      jsonb_build_object('before', jsonb_build_object('brand', v_old ->> 'brand_status',
                           'campaign', v_old ->> 'campaign_status', 'number', v_old ->> 'sending_number'),
                         'after', jsonb_build_object('brand', r.brand_status, 'campaign', r.campaign_status,
                           'number', r.sending_number)));
    RETURN app.sms_status(p_org);
  END
  $$;

-- The wording a person sees beside the "text me" box. What is recorded is
-- this text, from the server, never words sent in by the browser.
CREATE FUNCTION app.sms_wording(p_org_name text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT 'Text me reminders and updates about this appointment from ' || p_org_name ||
           '. Up to 4 texts per appointment. Msg & data rates may apply. Reply STOP to stop, HELP for help.'
  $$;

------------------------------------------------------------------------------
-- Texting: consent, quiet hours, queueing
------------------------------------------------------------------------------

-- The number a contact agreed to get texts on, if their latest choice is yes.
CREATE FUNCTION app.sms_target(p_contact uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN k.status = 'granted' THEN app.e164(k.address::text) END
    FROM public.consents k
    WHERE k.contact_id = p_contact AND k.channel = 'sms' AND k.purpose = 'service'
    ORDER BY k.created_at DESC, k.id DESC LIMIT 1
  $$;

-- The first time at or after p_at outside the organization's quiet hours.
CREATE FUNCTION app.sms_window(p_org uuid, p_at timestamptz) RETURNS timestamptz
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_tz text; s time; e time; v_local timestamp; t time;
  BEGIN
    SELECT o.timezone, coalesce(r.quiet_start, '21:00'), coalesce(r.quiet_end, '08:00') INTO v_tz, s, e
    FROM public.organizations o LEFT JOIN public.sms_registrations r ON r.org_id = o.id WHERE o.id = p_org;
    v_local := p_at AT TIME ZONE v_tz;
    t := v_local::time;
    IF s > e THEN            -- overnight, e.g. 21:00 to 08:00
      IF t >= s THEN RETURN ((v_local::date + 1) + e) AT TIME ZONE v_tz; END IF;
      IF t < e THEN RETURN (v_local::date + e) AT TIME ZONE v_tz; END IF;
    ELSIF t >= s AND t < e THEN
      RETURN (v_local::date + e) AT TIME ZONE v_tz;
    END IF;
    RETURN p_at;
  END
  $$;

-- Queues one outbound text to a contact. Returns NULL when texting doesn't
-- apply (not ready, a minor, no yes on file); otherwise the row, which is
-- 'skipped' when quiet hours would push it past p_not_after.
CREATE FUNCTION app.enqueue_sms(p_org uuid, p_contact uuid, p_purpose text, p_body text,
                                p_not_before timestamptz, p_not_after timestamptz, p_dedupe text,
                                p_message uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r       public.sms_registrations%ROWTYPE;
    v_to    text;
    v_minor boolean;
    v_after timestamptz;
    v_id    uuid;
    v_row   public.sms_messages%ROWTYPE;
  BEGIN
    IF p_dedupe IS NOT NULL THEN
      SELECT * INTO v_row FROM public.sms_messages WHERE dedupe_key = p_dedupe;
      IF FOUND THEN
        RETURN jsonb_build_object('id', v_row.id, 'status', v_row.status, 'skipReason', v_row.skip_reason,
                                  'sendAfter', v_row.send_after);
      END IF;
    END IF;
    IF NOT app.sms_ready(p_org) THEN RETURN NULL; END IF;
    SELECT * INTO r FROM public.sms_registrations WHERE org_id = p_org;
    SELECT is_minor INTO v_minor FROM public.contacts WHERE id = p_contact AND org_id = p_org AND merged_into IS NULL;
    IF v_minor IS NULL OR v_minor THEN RETURN NULL; END IF;
    v_to := app.sms_target(p_contact);
    IF v_to IS NULL THEN RETURN NULL; END IF;
    v_after := app.sms_window(p_org, greatest(coalesce(p_not_before, now()), now()));
    INSERT INTO public.sms_messages (org_id, contact_id, message_id, direction, purpose, to_number, from_number, body,
                                     status, skip_reason, send_after, send_before, dedupe_key)
    VALUES (p_org, p_contact, p_message, 'outbound', p_purpose, v_to, r.sending_number, btrim(p_body),
            CASE WHEN p_not_after IS NOT NULL AND v_after > p_not_after THEN 'skipped' ELSE 'queued' END,
            CASE WHEN p_not_after IS NOT NULL AND v_after > p_not_after THEN 'quiet_hours' END,
            v_after, p_not_after, p_dedupe)
    RETURNING * INTO v_row;
    IF v_row.status = 'queued' THEN
      PERFORM app.enqueue_job('sms.send', p_org, jsonb_build_object('smsId', v_row.id), v_after, 'sms:' || v_row.id);
    END IF;
    RETURN jsonb_build_object('id', v_row.id, 'status', v_row.status, 'skipReason', v_row.skip_reason,
                              'sendAfter', v_row.send_after);
  END
  $$;

-- Worker: reminders and confirmations.
CREATE FUNCTION app.queue_sms(p_org uuid, p_contact uuid, p_purpose text, p_body text,
                              p_not_before timestamptz, p_not_after timestamptz, p_dedupe text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    IF p_purpose NOT IN ('reminder', 'confirmation') THEN RAISE EXCEPTION 'invalid_purpose' USING ERRCODE = 'PB422'; END IF;
    RETURN app.enqueue_sms(p_org, p_contact, p_purpose, p_body, p_not_before, p_not_after, p_dedupe, NULL);
  END
  $$;

-- Worker: everything needed to send one text, checked again right before it goes.
-- 'action' is send, wait (quiet hours began; try at 'at') or drop (no longer applies).
CREATE FUNCTION app.sms_for_job(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    m      public.sms_messages%ROWTYPE;
    r      public.sms_registrations%ROWTYPE;
    v_at   timestamptz;
    v_skip text;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO m FROM public.sms_messages WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR m.status <> 'queued' THEN RETURN jsonb_build_object('action', 'drop'); END IF;
    SELECT * INTO r FROM public.sms_registrations WHERE org_id = m.org_id;
    IF NOT app.sms_ready(m.org_id) THEN
      v_skip := 'not_ready';
    ELSIF m.purpose <> 'keyword_reply' AND (m.contact_id IS NULL OR app.sms_target(m.contact_id) IS DISTINCT FROM m.to_number) THEN
      v_skip := 'opted_out';
    ELSIF m.send_before IS NOT NULL AND now() > m.send_before THEN
      v_skip := 'expired';
    END IF;
    IF v_skip IS NULL AND m.purpose <> 'keyword_reply' THEN
      v_at := app.sms_window(m.org_id, now());
      IF v_at > now() THEN
        IF m.send_before IS NOT NULL AND v_at > m.send_before THEN
          v_skip := 'quiet_hours';
        ELSE
          UPDATE public.sms_messages SET send_after = v_at WHERE id = m.id;
          RETURN jsonb_build_object('action', 'wait', 'at', v_at);
        END IF;
      END IF;
    END IF;
    IF v_skip IS NOT NULL THEN
      UPDATE public.sms_messages SET status = 'skipped', skip_reason = v_skip WHERE id = m.id;
      UPDATE public.messages SET status = 'failed', error = 'Not sent: ' || replace(v_skip, '_', ' ')
      WHERE id = m.message_id AND status = 'queued';
      RETURN jsonb_build_object('action', 'drop', 'reason', v_skip);
    END IF;
    RETURN jsonb_build_object('action', 'send', 'id', m.id, 'to', m.to_number, 'from', m.from_number,
                              'body', m.body, 'messagingServiceRef', r.messaging_service_ref);
  END
  $$;

CREATE FUNCTION app.record_sms_send(p_id uuid, p_provider_ref text, p_segments integer, p_error text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_msg uuid;
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.sms_messages
    SET status = CASE WHEN p_error IS NULL THEN 'sent' ELSE 'failed' END,
        provider_ref = left(p_provider_ref, 100), segments = least(greatest(p_segments, 1), 20),
        error = left(p_error, 1000), sent_at = CASE WHEN p_error IS NULL THEN now() END
    WHERE id = p_id AND status = 'queued'
    RETURNING message_id INTO v_msg;
    UPDATE public.messages SET status = CASE WHEN p_error IS NULL THEN 'sent' ELSE 'failed' END,
      provider_message_id = left(p_provider_ref, 200), error = left(p_error, 1000)
    WHERE id = v_msg AND status = 'queued';
  END
  $$;

-- Webhook (verified): a delivery report from the provider.
CREATE FUNCTION app.apply_sms_status(p_provider_ref text, p_status text, p_error text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_msg uuid; v_status text;
  BEGIN
    PERFORM app.require_worker();
    v_status := CASE p_status WHEN 'delivered' THEN 'delivered' WHEN 'failed' THEN 'failed'
                              WHEN 'undelivered' THEN 'failed' WHEN 'sent' THEN 'sent' END;
    IF v_status IS NULL THEN RETURN false; END IF;
    UPDATE public.sms_messages SET status = v_status, error = coalesce(left(p_error, 1000), error)
    WHERE provider_ref = p_provider_ref AND direction = 'outbound' AND status IN ('sent', 'delivered', 'failed')
      -- Reports can arrive out of order: delivered or failed is final.
      AND NOT (status IN ('delivered', 'failed') AND v_status = 'sent')
    RETURNING message_id INTO v_msg;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE public.messages SET status = v_status, error = coalesce(left(p_error, 1000), error) WHERE id = v_msg;
    RETURN true;
  END
  $$;

-- Worker: texts whose cost the provider has not reported yet.
CREATE FUNCTION app.unpriced_sms(p_limit integer) RETURNS TABLE (id uuid, provider_ref text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN QUERY SELECT m.id, m.provider_ref FROM public.sms_messages m
      WHERE m.provider_ref IS NOT NULL AND m.cost_cents IS NULL
        AND m.created_at < now() - interval '2 minutes' AND m.created_at > now() - interval '35 days'
      ORDER BY m.created_at LIMIT least(greatest(p_limit, 1), 200);
  END
  $$;

CREATE FUNCTION app.record_sms_price(p_id uuid, p_cost_cents numeric) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.sms_messages SET cost_cents = abs(p_cost_cents), priced_at = now()
    WHERE id = p_id AND cost_cents IS NULL;
  END
  $$;

------------------------------------------------------------------------------
-- Texting: replies, STOP, START and HELP
------------------------------------------------------------------------------

CREATE FUNCTION app.sms_keyword(p_body text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT CASE
      WHEN k IN ('stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'revoke', 'optout', 'opt out') THEN 'stop'
      WHEN k IN ('start', 'unstop', 'yes', 'opt in', 'optin') THEN 'start'
      WHEN k IN ('help', 'info') THEN 'help'
    END
    FROM (SELECT lower(regexp_replace(btrim(coalesce(p_body, '')), '[[:space:][:punct:]]+$', '')) AS k) x
  $$;

-- Webhook (verified): a text to one of our numbers. Keywords change consent
-- for every contact with that number; anything else lands in the thread.
-- With p_reply, our own STOP/START/HELP answer is queued (providers that
-- answer keywords themselves pass false).
CREATE FUNCTION app.receive_sms(p_provider_ref text, p_to text, p_from text, p_body text, p_reply boolean)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r         public.sms_registrations%ROWTYPE;
    v_org     public.organizations%ROWTYPE;
    v_from    text := app.e164(p_from);
    v_kw      text;
    v_contact uuid;
    v_thread  uuid;
    v_msg     uuid;
    v_reply   text;
    v_row     uuid;
    c         uuid;
    v_count   integer := 0;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO r FROM public.sms_registrations WHERE sending_number = app.e164(p_to);
    IF NOT FOUND OR v_from IS NULL THEN RETURN jsonb_build_object('matched', false); END IF;
    IF EXISTS (SELECT 1 FROM public.sms_messages WHERE provider_ref = p_provider_ref) THEN
      RETURN jsonb_build_object('matched', true, 'duplicate', true);
    END IF;
    SELECT * INTO v_org FROM public.organizations WHERE id = r.org_id;
    v_kw := app.sms_keyword(p_body);

    -- Whose number is it: the contact we last texted there, else the oldest with it.
    SELECT m.contact_id INTO v_contact FROM public.sms_messages m
    WHERE m.org_id = r.org_id AND m.to_number = v_from AND m.contact_id IS NOT NULL
    ORDER BY m.created_at DESC LIMIT 1;
    IF v_contact IS NULL THEN
      SELECT c2.id INTO v_contact FROM public.contacts c2
      WHERE c2.org_id = r.org_id AND app.e164(c2.phone) = v_from AND c2.merged_into IS NULL AND NOT c2.is_minor
      ORDER BY c2.created_at LIMIT 1;
    END IF;

    IF v_kw IS NULL AND v_contact IS NOT NULL THEN
      v_thread := app.thread_for(r.org_id, v_contact);
      INSERT INTO public.messages (org_id, thread_id, direction, channel, body_text, status, provider_message_id)
      VALUES (r.org_id, v_thread, 'inbound', 'sms', left(btrim(p_body), 20000), 'received', left(p_provider_ref, 200))
      RETURNING id INTO v_msg;
      UPDATE public.message_threads SET last_message_at = now() WHERE id = v_thread;
    END IF;
    INSERT INTO public.sms_messages (org_id, contact_id, message_id, direction, purpose, to_number, from_number, body,
                                     status, keyword, provider_ref, sent_at)
    VALUES (r.org_id, v_contact, v_msg, 'inbound', 'reply', r.sending_number, v_from,
            coalesce(nullif(left(btrim(coalesce(p_body, '')), 1600), ''), '(empty)'), 'received', v_kw,
            left(p_provider_ref, 100), now());

    IF v_kw = 'stop' THEN
      FOR c IN
        SELECT DISTINCT x.id FROM public.contacts x
        WHERE x.org_id = r.org_id AND x.merged_into IS NULL
          AND (app.e164(x.phone) = v_from OR EXISTS (
                SELECT 1 FROM public.consents k WHERE k.contact_id = x.id AND k.channel = 'sms'
                  AND app.e164(k.address::text) = v_from))
      LOOP
        INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, address)
        SELECT r.org_id, c, 'sms', p.purpose, 'revoked', 'Texted ' || upper(left(btrim(p_body), 20)) || '.', 'keyword', v_from
        FROM (VALUES ('service'), ('marketing')) p (purpose);
        v_count := v_count + 1;
      END LOOP;
      UPDATE public.sms_messages SET status = 'skipped', skip_reason = 'opted_out'
      WHERE org_id = r.org_id AND to_number = v_from AND status = 'queued' AND direction = 'outbound'
        AND purpose <> 'keyword_reply';
      v_reply := v_org.name || ': You won''t get any more texts from us. Reply START to get them again.';
    ELSIF v_kw = 'start' THEN
      FOR c IN
        SELECT DISTINCT x.id FROM public.contacts x
        WHERE x.org_id = r.org_id AND x.merged_into IS NULL AND NOT x.is_minor
          AND (app.e164(x.phone) = v_from OR EXISTS (
                SELECT 1 FROM public.consents k WHERE k.contact_id = x.id AND k.channel = 'sms'
                  AND app.e164(k.address::text) = v_from))
      LOOP
        INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, address)
        VALUES (r.org_id, c, 'sms', 'service', 'granted',
                'Texted START to ' || r.sending_number || ' to get texts from ' || v_org.name || ' again.', 'keyword', v_from);
        v_count := v_count + 1;
      END LOOP;
      v_reply := v_org.name || ': You''ll get our texts again. Reply HELP for help, STOP to stop. Msg & data rates may apply.';
    ELSIF v_kw = 'help' THEN
      v_reply := v_org.name || ': Reply STOP to stop texts, START to get them again. Questions? ' ||
                 coalesce(r.help_contact, 'Reply here.') || ' Msg & data rates may apply.';
    END IF;

    IF v_reply IS NOT NULL AND p_reply THEN
      INSERT INTO public.sms_messages (org_id, contact_id, direction, purpose, to_number, from_number, body, status, send_after)
      VALUES (r.org_id, v_contact, 'outbound', 'keyword_reply', v_from, r.sending_number, v_reply, 'queued', now())
      RETURNING id INTO v_row;
      PERFORM app.enqueue_job('sms.send', r.org_id, jsonb_build_object('smsId', v_row), now(), 'sms:' || v_row);
    END IF;
    IF v_kw IN ('stop', 'start') THEN
      INSERT INTO public.audit_log (org_id, actor_kind, action, target_table, metadata)
      VALUES (r.org_id, 'system', 'consent.keyword', 'consents', jsonb_build_object('keyword', v_kw, 'contacts', v_count));
    END IF;
    RETURN jsonb_build_object('matched', true, 'orgId', r.org_id, 'keyword', v_kw, 'contactId', v_contact,
                              'messageId', v_msg, 'reply', v_reply, 'replyQueued', v_row IS NOT NULL);
  END
  $$;

-- Owners and managers (or support) see the text log.
CREATE FUNCTION app.sms_log(p_org uuid, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT (app.can_manage(p_org) OR (app.in_org(p_org) AND app.is_studio_admin())) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    RETURN jsonb_build_object(
      'month', (
        SELECT jsonb_build_object(
          'sent', count(*) FILTER (WHERE m.direction = 'outbound' AND m.status IN ('sent', 'delivered')),
          'failed', count(*) FILTER (WHERE m.status = 'failed'),
          'received', count(*) FILTER (WHERE m.direction = 'inbound'),
          'optOuts', count(*) FILTER (WHERE m.keyword = 'stop'),
          'segments', coalesce(sum(m.segments), 0),
          'costCents', coalesce(sum(m.cost_cents), 0))
        FROM public.sms_messages m
        WHERE m.org_id = p_org AND m.created_at >= date_trunc('month', now() AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago'),
      'messages', coalesce((
        SELECT jsonb_agg(x ORDER BY x.created_at DESC) FROM (
          SELECT m.id, m.direction, m.purpose, m.status, m.skip_reason AS "skipReason", m.keyword, m.body,
                 CASE WHEN m.direction = 'outbound' THEN m.to_number ELSE m.from_number END AS number,
                 m.segments, m.error, m.created_at, m.sent_at AS "sentAt", m.send_after AS "sendAfter",
                 CASE WHEN c.id IS NOT NULL THEN btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) END AS "contactName",
                 c.id AS "contactId"
          FROM public.sms_messages m LEFT JOIN public.contacts c ON c.id = m.contact_id
          WHERE m.org_id = p_org ORDER BY m.created_at DESC LIMIT least(greatest(p_limit, 1), 200)) x), '[]'));
  END
  $$;

-- Staff write to a contact by email, text or in the portal. Same rules as
-- before for email and portal; a text also needs registration and a yes.
CREATE OR REPLACE FUNCTION app.send_message(p_contact uuid, p_channel text, p_subject text, p_body text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    c        public.contacts%ROWTYPE;
    v_thread uuid;
    v_id     uuid;
    v_sms    jsonb;
  BEGIN
    SELECT * INTO c FROM public.contacts WHERE id = p_contact AND merged_into IS NULL;
    IF NOT FOUND OR NOT app.can_message_contact(p_contact) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF length(btrim(coalesce(p_body, ''))) = 0 THEN RAISE EXCEPTION 'missing_required:body' USING ERRCODE = 'PB422'; END IF;
    IF c.is_minor THEN RAISE EXCEPTION 'minors_are_not_contacted' USING ERRCODE = 'PB422'; END IF;
    IF p_channel = 'email' THEN
      IF c.email IS NULL THEN RAISE EXCEPTION 'no_email' USING ERRCODE = 'PB422'; END IF;
      IF EXISTS (SELECT 1 FROM public.email_suppressions s WHERE s.org_id = c.org_id AND s.email = c.email) THEN
        RAISE EXCEPTION 'email_suppressed' USING ERRCODE = 'PB409';
      END IF;
      IF app.consent_status(c.id, 'email', 'service') = 'revoked' THEN
        RAISE EXCEPTION 'no_email_consent' USING ERRCODE = 'PB409';
      END IF;
    ELSIF p_channel = 'portal' THEN
      IF c.portal_user_id IS NULL THEN RAISE EXCEPTION 'no_portal_account' USING ERRCODE = 'PB422'; END IF;
    ELSIF p_channel = 'sms' THEN
      IF NOT app.sms_ready(c.org_id) THEN RAISE EXCEPTION 'texting_not_ready' USING ERRCODE = 'PB409'; END IF;
      IF app.sms_target(c.id) IS NULL THEN RAISE EXCEPTION 'no_sms_consent' USING ERRCODE = 'PB409'; END IF;
      IF length(btrim(p_body)) > 640 THEN RAISE EXCEPTION 'text_too_long' USING ERRCODE = 'PB422'; END IF;
    ELSE
      RAISE EXCEPTION 'invalid_channel' USING ERRCODE = 'PB422';
    END IF;
    v_thread := app.thread_for(c.org_id, c.id);
    INSERT INTO public.messages (org_id, thread_id, direction, channel, subject, body_text, author_user_id, status)
    VALUES (c.org_id, v_thread, 'outbound', p_channel,
            CASE WHEN p_channel = 'sms' THEN NULL ELSE nullif(left(btrim(coalesce(p_subject, '')), 200), '') END,
            btrim(p_body), app.me(), CASE WHEN p_channel = 'portal' THEN 'sent' ELSE 'queued' END)
    RETURNING id INTO v_id;
    UPDATE public.message_threads SET last_message_at = now() WHERE id = v_thread;
    -- Replying counts as reading what came before.
    UPDATE public.messages SET read_at = now() WHERE thread_id = v_thread AND direction = 'inbound' AND read_at IS NULL;
    IF p_channel = 'email' THEN
      PERFORM app.enqueue_job('message.send', c.org_id, jsonb_build_object('messageId', v_id), now(), NULL);
    ELSIF p_channel = 'sms' THEN
      v_sms := app.enqueue_sms(c.org_id, c.id, 'message', btrim(p_body), now(), NULL, NULL, v_id);
      IF v_sms IS NULL THEN RAISE EXCEPTION 'no_sms_consent' USING ERRCODE = 'PB409'; END IF;
    END IF;
    RETURN app.message_json(v_id) || jsonb_build_object('sendAfter', v_sms ->> 'sendAfter');
  END
  $$;

-- A person ticks "text me" while booking. The caller proves it is their booking
-- with the manage token; the wording recorded is the server's own.
CREATE FUNCTION app.booking_text_opt_in(p_token_hash text, p_phone text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    a       public.appointments%ROWTYPE;
    v_org   public.organizations%ROWTYPE;
    v_phone text := app.e164(p_phone);
  BEGIN
    SELECT * INTO a FROM public.appointments WHERE manage_token_hash = p_token_hash;
    IF NOT FOUND OR a.created_at < now() - interval '30 minutes' THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    SELECT * INTO v_org FROM public.organizations WHERE id = a.org_id;
    IF NOT app.sms_ready(a.org_id) THEN RAISE EXCEPTION 'texting_not_ready' USING ERRCODE = 'PB409'; END IF;
    IF v_phone IS NULL THEN RAISE EXCEPTION 'invalid_phone' USING ERRCODE = 'PB422'; END IF;
    IF EXISTS (SELECT 1 FROM public.contacts WHERE id = a.contact_id AND is_minor) THEN
      RAISE EXCEPTION 'minors_are_not_contacted' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.contacts SET phone = v_phone WHERE id = a.contact_id AND phone IS NULL;
    INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, source_ref, address)
    VALUES (a.org_id, a.contact_id, 'sms', 'service', 'granted', app.sms_wording(v_org.name), 'booking', a.id, v_phone);
    RETURN jsonb_build_object('phone', v_phone);
  END
  $$;

-- What the booking widget shows beside the box, when texting is ready.
CREATE FUNCTION app.public_sms_wording(p_org_slug text) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'booking');
  BEGIN
    RETURN CASE WHEN app.sms_ready(v.id) THEN app.sms_wording(v.name) END;
  END
  $$;

------------------------------------------------------------------------------
-- Texting at cost plus 20%
------------------------------------------------------------------------------

-- Worker (daily billing run): one usage invoice per organization for texting
-- from earlier months, once it comes to a dollar or more.
CREATE FUNCTION app.bill_texting() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_month_start timestamptz := date_trunc('month', now() AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago';
    o       record;
    v_inv   uuid;
    v_n     integer := 0;
    v_cents integer;
  BEGIN
    PERFORM app.require_worker();
    FOR o IN
      SELECT m.org_id, count(*) AS texts, coalesce(sum(m.segments), count(*)) AS segments,
             sum(m.cost_cents) AS cost, min(m.created_at) AS first_at, max(m.created_at) AS last_at
      FROM public.sms_messages m
      WHERE m.cost_cents IS NOT NULL AND m.billing_invoice_id IS NULL AND m.created_at < v_month_start
      GROUP BY m.org_id
    LOOP
      v_cents := round(o.cost * 1.2)::integer;
      CONTINUE WHEN v_cents < 100;
      v_inv := app.create_billing_invoice(o.org_id, NULL, 'usage',
        (o.first_at AT TIME ZONE 'America/Chicago')::date, (o.last_at AT TIME ZONE 'America/Chicago')::date, 0,
        app.today() + 14,
        jsonb_build_array(jsonb_build_object(
          'description', 'Texting, ' || to_char(o.first_at AT TIME ZONE 'America/Chicago', 'Mon FMDD') || ' to ' ||
                         to_char(o.last_at AT TIME ZONE 'America/Chicago', 'Mon FMDD, YYYY') || ': ' || o.texts ||
                         ' texts (' || o.segments || ' parts), carrier cost ' || app.money_text(round(o.cost)::bigint) ||
                         ' plus 20%',
          'unitCents', v_cents)));
      UPDATE public.sms_messages SET billing_invoice_id = v_inv
      WHERE org_id = o.org_id AND cost_cents IS NOT NULL AND billing_invoice_id IS NULL AND created_at < v_month_start;
      v_n := v_n + 1;
    END LOOP;
    RETURN v_n;
  END
  $$;

------------------------------------------------------------------------------
-- Automation recipes
------------------------------------------------------------------------------

-- The recipes, the module each needs, and their defaults.
CREATE FUNCTION app.recipe_catalog() RETURNS jsonb
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT '{
      "inquiry_follow_up": {"module": "managed_automations", "enabled": false,
        "settings": {"delayHours": 24,
          "subject": "Thanks for reaching out to {org_name}",
          "message": "Hi {first_name}, thank you for contacting {org_name}. We have your request and will follow up soon. If it is urgent or anything has changed, just reply to this email."}},
      "booking_reminders": {"module": "reminders", "enabled": true, "settings": {"text": true}},
      "registration_confirmation": {"module": "events", "enabled": true, "settings": {"text": true, "note": ""}},
      "case_feedback": {"module": "managed_automations", "enabled": false,
        "settings": {"delayHours": 24,
          "subject": "How did we do?",
          "message": "Hi {first_name}, we have marked your request with {org_name} as resolved. How did we do? Reply to this email with a line or two. It helps us do better."}}
    }'::jsonb
  $$;

-- A recipe as it applies now: on only if its module is on and it is switched on.
CREATE FUNCTION app.recipe(p_org uuid, p_key text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'key', p_key,
      'available', app.has_module(p_org, d ->> 'module'),
      'enabled', app.has_module(p_org, d ->> 'module') AND coalesce(r.enabled, (d ->> 'enabled')::boolean),
      'switchedOn', coalesce(r.enabled, (d ->> 'enabled')::boolean),
      'module', d ->> 'module',
      'settings', (d -> 'settings') || coalesce(r.settings, '{}'),
      'updatedAt', r.updated_at)
    FROM (SELECT app.recipe_catalog() -> p_key AS d) x
    LEFT JOIN public.automation_recipes r ON r.org_id = p_org AND r.recipe = p_key
    WHERE x.d IS NOT NULL
  $$;

CREATE FUNCTION app.recipes(p_org uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT (app.can_manage(p_org) OR (app.in_org(p_org) AND app.is_studio_admin())) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    RETURN (
      SELECT jsonb_agg(app.recipe(p_org, k) || jsonb_build_object('sentLast30Days',
        CASE k
          WHEN 'booking_reminders' THEN (SELECT count(*) FROM public.sms_messages m WHERE m.org_id = p_org
                                         AND m.purpose = 'reminder' AND m.status IN ('sent', 'delivered')
                                         AND m.created_at > now() - interval '30 days')
          WHEN 'registration_confirmation' THEN (SELECT count(*) FROM public.sms_messages m WHERE m.org_id = p_org
                                         AND m.purpose = 'confirmation' AND m.status IN ('sent', 'delivered')
                                         AND m.created_at > now() - interval '30 days')
          ELSE (SELECT count(*) FROM public.messages m WHERE m.org_id = p_org AND m.automation = k
                AND m.created_at > now() - interval '30 days') END)
        ORDER BY ord)
      FROM unnest(ARRAY['inquiry_follow_up', 'booking_reminders', 'registration_confirmation', 'case_feedback'])
        WITH ORDINALITY AS t (k, ord));
  END
  $$;

-- Studio admins switch a recipe and set its wording and timing.
CREATE FUNCTION app.set_recipe(p_org uuid, p_key text, p_enabled boolean, p_settings jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    d      jsonb := app.recipe_catalog() -> p_key;
    v_cur  jsonb;
    v_new  jsonb;
    v_h    integer;
  BEGIN
    IF NOT (app.in_org(p_org) AND app.is_studio_admin()) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF d IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF p_settings IS NOT NULL AND jsonb_typeof(p_settings) <> 'object' THEN
      RAISE EXCEPTION 'invalid_settings' USING ERRCODE = 'PB422';
    END IF;
    v_cur := app.recipe(p_org, p_key);
    -- Keep only the keys this recipe has, with values of the right kind.
    SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}') INTO v_new
    FROM jsonb_each(coalesce(p_settings, '{}')) e
    WHERE (d -> 'settings') ? e.key AND jsonb_typeof(e.value) = jsonb_typeof(d -> 'settings' -> e.key);
    v_new := (v_cur -> 'settings') || v_new;
    IF v_new ? 'delayHours' THEN
      v_h := (v_new ->> 'delayHours')::numeric::integer;
      IF v_h NOT BETWEEN 1 AND 336 THEN RAISE EXCEPTION 'invalid_delay' USING ERRCODE = 'PB422'; END IF;
      v_new := jsonb_set(v_new, '{delayHours}', to_jsonb(v_h));
    END IF;
    IF v_new ? 'message' AND length(btrim(v_new ->> 'message')) NOT BETWEEN 10 AND 1000 THEN
      RAISE EXCEPTION 'missing_required:message' USING ERRCODE = 'PB422';
    END IF;
    IF v_new ? 'subject' AND length(btrim(v_new ->> 'subject')) NOT BETWEEN 3 AND 150 THEN
      RAISE EXCEPTION 'missing_required:subject' USING ERRCODE = 'PB422';
    END IF;
    IF v_new ? 'note' AND length(v_new ->> 'note') > 500 THEN
      RAISE EXCEPTION 'note_too_long' USING ERRCODE = 'PB422';
    END IF;
    -- Store only what differs from the defaults.
    SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}') INTO v_new
    FROM jsonb_each(v_new) e WHERE e.value IS DISTINCT FROM d -> 'settings' -> e.key;
    INSERT INTO public.automation_recipes (org_id, recipe, enabled, settings, updated_by)
    VALUES (p_org, p_key, coalesce(p_enabled, (v_cur ->> 'switchedOn')::boolean), v_new, app.me())
    ON CONFLICT (org_id, recipe) DO UPDATE SET enabled = EXCLUDED.enabled, settings = EXCLUDED.settings,
      updated_by = EXCLUDED.updated_by;
    PERFORM app.write_audit(p_org, 'automation.updated', 'automation_recipes', p_key, NULL,
      jsonb_build_object('was', v_cur -> 'switchedOn',
                         'enabled', coalesce(p_enabled, (v_cur ->> 'switchedOn')::boolean)));
    RETURN app.recipe(p_org, p_key);
  END
  $$;

CREATE FUNCTION app.fill_merge(p_text text, p_first text, p_org text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT replace(replace(p_text, '{first_name}', coalesce(nullif(btrim(p_first), ''), 'there')), '{org_name}', p_org)
  $$;

-- New inquiry: a follow-up email after the delay, unless someone has written since.
CREATE FUNCTION app.submissions_automation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb;
  BEGIN
    IF NEW.contact_id IS NULL THEN RETURN NULL; END IF;
    v := app.recipe(NEW.org_id, 'inquiry_follow_up');
    IF (v ->> 'enabled')::boolean THEN
      PERFORM app.enqueue_job('automation.inquiry', NEW.org_id, jsonb_build_object('submissionId', NEW.id),
        NEW.created_at + make_interval(hours => (v -> 'settings' ->> 'delayHours')::integer), 'inquiry:' || NEW.id);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER submissions_automation AFTER INSERT ON submissions
  FOR EACH ROW EXECUTE FUNCTION app.submissions_automation();

-- Case resolved: a feedback request after the delay.
CREATE FUNCTION app.items_automation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb; v_kind text; v_new text; v_old text;
  BEGIN
    IF NEW.contact_id IS NULL OR NEW.stage_id = OLD.stage_id THEN RETURN NULL; END IF;
    SELECT p.kind INTO v_kind FROM public.pipelines p WHERE p.id = NEW.pipeline_id;
    SELECT category INTO v_new FROM public.stages WHERE id = NEW.stage_id;
    SELECT category INTO v_old FROM public.stages WHERE id = OLD.stage_id;
    IF v_kind <> 'case' OR v_new NOT IN ('won', 'closed') OR v_old <> 'open' THEN RETURN NULL; END IF;
    v := app.recipe(NEW.org_id, 'case_feedback');
    IF (v ->> 'enabled')::boolean THEN
      PERFORM app.enqueue_job('automation.feedback', NEW.org_id, jsonb_build_object('itemId', NEW.id),
        now() + make_interval(hours => (v -> 'settings' ->> 'delayHours')::integer), 'feedback:' || NEW.id);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER items_automation AFTER UPDATE OF stage_id ON items
  FOR EACH ROW EXECUTE FUNCTION app.items_automation();

-- Registration: a confirmation text alongside the email.
CREATE FUNCTION app.registrations_automation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.status = 'confirmed' THEN
      PERFORM app.enqueue_job('automation.registration', NEW.org_id, jsonb_build_object('registrationId', NEW.id),
        now(), 'registration-text:' || NEW.id);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER registrations_automation AFTER INSERT ON registrations
  FOR EACH ROW EXECUTE FUNCTION app.registrations_automation();

-- Worker: write the recipe's email into the contact's thread and queue it.
-- Returns what happened, so a skipped one can be explained.
CREATE FUNCTION app.run_email_recipe(p_key text, p_ref uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v        jsonb;
    v_org    public.organizations%ROWTYPE;
    c        public.contacts%ROWTYPE;
    v_since  timestamptz;
    v_thread uuid;
    v_id     uuid;
    v_cat    text;
    v_item   public.items%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    IF p_key = 'inquiry_follow_up' THEN
      SELECT s.created_at, s.org_id INTO v_since, v_org.id FROM public.submissions s WHERE s.id = p_ref;
      SELECT * INTO c FROM public.contacts WHERE id = (SELECT contact_id FROM public.submissions WHERE id = p_ref);
    ELSIF p_key = 'case_feedback' THEN
      SELECT * INTO v_item FROM public.items WHERE id = p_ref;
      SELECT category INTO v_cat FROM public.stages WHERE id = v_item.stage_id;
      IF v_cat IS NULL OR v_cat NOT IN ('won', 'closed') THEN RETURN jsonb_build_object('sent', false, 'reason', 'reopened'); END IF;
      v_org.id := v_item.org_id;
      v_since := now() - interval '7 days';
      SELECT * INTO c FROM public.contacts WHERE id = v_item.contact_id;
    ELSE
      RAISE EXCEPTION 'invalid_recipe' USING ERRCODE = 'PB422';
    END IF;
    IF v_org.id IS NULL OR c.id IS NULL THEN RETURN jsonb_build_object('sent', false, 'reason', 'gone'); END IF;
    -- A merged contact's mail goes to the one it was merged into.
    IF c.merged_into IS NOT NULL THEN SELECT * INTO c FROM public.contacts WHERE id = c.merged_into; END IF;
    SELECT * INTO v_org FROM public.organizations WHERE id = v_org.id;
    v := app.recipe(v_org.id, p_key);
    IF NOT (v ->> 'enabled')::boolean OR NOT app.has_module(v_org.id, 'messaging') THEN
      RETURN jsonb_build_object('sent', false, 'reason', 'off');
    END IF;
    IF c.is_minor THEN RETURN jsonb_build_object('sent', false, 'reason', 'minor'); END IF;
    IF c.email IS NULL THEN RETURN jsonb_build_object('sent', false, 'reason', 'no_email'); END IF;
    IF app.consent_status(c.id, 'email', 'service') = 'revoked'
       OR EXISTS (SELECT 1 FROM public.email_suppressions s WHERE s.org_id = c.org_id AND s.email = c.email) THEN
      RETURN jsonb_build_object('sent', false, 'reason', 'no_consent');
    END IF;
    v_thread := app.thread_for(c.org_id, c.id);
    IF p_key = 'inquiry_follow_up' AND EXISTS (
      SELECT 1 FROM public.messages m WHERE m.thread_id = v_thread AND m.direction = 'outbound' AND m.created_at > v_since) THEN
      RETURN jsonb_build_object('sent', false, 'reason', 'already_answered');
    END IF;
    IF p_key = 'case_feedback' AND EXISTS (
      SELECT 1 FROM public.messages m WHERE m.thread_id = v_thread AND m.automation = 'case_feedback'
        AND m.created_at > v_since) THEN
      RETURN jsonb_build_object('sent', false, 'reason', 'asked_recently');
    END IF;
    INSERT INTO public.messages (org_id, thread_id, direction, channel, subject, body_text, status, automation)
    VALUES (c.org_id, v_thread, 'outbound', 'email',
            left(app.fill_merge(v -> 'settings' ->> 'subject', c.first_name, v_org.name), 200),
            app.fill_merge(v -> 'settings' ->> 'message', c.first_name, v_org.name), 'queued', p_key)
    RETURNING id INTO v_id;
    UPDATE public.message_threads SET last_message_at = now() WHERE id = v_thread;
    PERFORM app.enqueue_job('message.send', c.org_id, jsonb_build_object('messageId', v_id), now(), 'message:' || v_id);
    INSERT INTO public.activities (org_id, contact_id, kind, visibility, body, metadata)
    VALUES (c.org_id, c.id, 'system', 'internal',
            CASE p_key WHEN 'inquiry_follow_up' THEN 'Sent the automatic follow-up email.'
                       ELSE 'Sent the automatic feedback request.' END,
            jsonb_build_object('message_id', v_id, 'automation', p_key));
    RETURN jsonb_build_object('sent', true, 'messageId', v_id);
  END
  $$;

-- Worker: a registration and whether a confirmation text applies.
CREATE FUNCTION app.registration_text(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb; g public.registrations%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO g FROM public.registrations WHERE id = p_id;
    IF NOT FOUND OR g.status <> 'confirmed' THEN RETURN NULL; END IF;
    v := app.recipe(g.org_id, 'registration_confirmation');
    IF NOT (v ->> 'enabled')::boolean OR NOT (v -> 'settings' ->> 'text')::boolean THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('orgId', g.org_id, 'contactId', g.registrant_contact_id,
      'event', (SELECT jsonb_build_object('title', e.title, 'startsAt', e.starts_at, 'timezone', o.timezone,
                                          'orgName', o.name)
                FROM public.events e JOIN public.organizations o ON o.id = e.org_id WHERE e.id = g.event_id));
  END
  $$;

-- Worker: a reminder text applies when the recipe sends texts.
CREATE FUNCTION app.reminder_texts_on(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT (app.recipe(p_org, 'booking_reminders') ->> 'enabled')::boolean
       AND (app.recipe(p_org, 'booking_reminders') -> 'settings' ->> 'text')::boolean
  $$;

-- The note added to registration confirmation emails, if the studio set one.
CREATE FUNCTION app.registration_note(p_org uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN (v ->> 'enabled')::boolean THEN nullif(btrim(v -> 'settings' ->> 'note'), '') END
    FROM (SELECT app.recipe(p_org, 'registration_confirmation') AS v) x
  $$;

------------------------------------------------------------------------------
-- The owner's monthly report
------------------------------------------------------------------------------

-- Counts for one calendar month in the organization's timezone. Only for
-- modules the organization has; no names, notes or message text.
CREATE FUNCTION app.report_data(p_org uuid, p_month date) RETURNS jsonb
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
        'paidCents', (SELECT coalesce(sum(p.amount_cents), 0) FROM public.payments p WHERE p.org_id = p_org
                      AND p.purpose = 'invoice' AND p.status = 'succeeded'
                      AND p.succeeded_at >= v_from AND p.succeeded_at < v_to),
        'sent', (SELECT count(*) FROM public.invoices i WHERE i.org_id = p_org AND i.kind <> 'estimate'
                 AND i.sent_at >= v_from AND i.sent_at < v_to),
        'overdue', (SELECT count(*) FROM public.invoices i WHERE i.org_id = p_org AND i.status = 'sent'
                    AND i.kind <> 'estimate' AND i.due_on < (v_to AT TIME ZONE v_org.timezone)::date)));
    END IF;
    IF 'donations' = ANY (v_mod) AND v_org.type = 'nonprofit' THEN
      v := v || jsonb_build_object('donations', (
        SELECT jsonb_build_object('count', count(*), 'cents', coalesce(sum(d.amount_cents), 0),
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

-- Owners and managers (or the studio) see this month so far.
CREATE FUNCTION app.report_preview(p_org uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_tz text;
  BEGIN
    IF NOT (app.can_manage(p_org) OR (app.in_org(p_org) AND app.is_studio_admin()))
       OR NOT app.has_module(p_org, 'monthly_report') THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    SELECT timezone INTO v_tz FROM public.organizations WHERE id = p_org;
    RETURN app.report_data(p_org, date_trunc('month', now() AT TIME ZONE v_tz)::date);
  END
  $$;

-- Worker: on the first tick of each month, queue last month's report for every
-- organization with the module.
CREATE FUNCTION app.enqueue_reports_monthly() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE o record; n integer := 0; v_month date;
  BEGIN
    PERFORM app.require_worker();
    FOR o IN SELECT id, timezone FROM public.organizations WHERE type <> 'studio' AND status IN ('onboarding', 'active') LOOP
      CONTINUE WHEN NOT app.has_module(o.id, 'monthly_report');
      v_month := (date_trunc('month', now() AT TIME ZONE o.timezone) - interval '1 month')::date;
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.report_snapshots WHERE org_id = o.id AND month = v_month);
      PERFORM app.enqueue_job('report.build', o.id, jsonb_build_object('orgId', o.id, 'month', v_month), now(),
                              'report:' || o.id || ':' || v_month);
      n := n + 1;
    END LOOP;
    RETURN n;
  END
  $$;

-- Worker: fixes the month's report and returns who to email.
CREATE FUNCTION app.build_report(p_org uuid, p_month date) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_id uuid; v_emailed timestamptz; v_data jsonb; v_org public.organizations%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO v_org FROM public.organizations WHERE id = p_org;
    INSERT INTO public.report_snapshots (org_id, month, data)
    VALUES (p_org, date_trunc('month', p_month)::date, app.report_data(p_org, p_month))
    ON CONFLICT (org_id, month) DO NOTHING;
    SELECT id, emailed_at, data INTO v_id, v_emailed, v_data FROM public.report_snapshots
    WHERE org_id = p_org AND month = date_trunc('month', p_month)::date;
    RETURN jsonb_build_object('id', v_id, 'emailed', v_emailed IS NOT NULL, 'data', v_data,
      'orgName', v_org.name, 'orgSlug', v_org.slug::text,
      'owners', coalesce((SELECT jsonb_agg(u.email::text ORDER BY u.email) FROM public.memberships m
                          JOIN public.users u ON u.id = m.user_id
                          WHERE m.org_id = p_org AND m.role = 'owner' AND m.status = 'active'
                            AND u.disabled_at IS NULL), '[]'));
  END
  $$;

CREATE FUNCTION app.mark_report_emailed(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.report_snapshots SET emailed_at = now() WHERE id = p_id AND emailed_at IS NULL;
  END
  $$;

------------------------------------------------------------------------------
-- The studio dashboard
------------------------------------------------------------------------------

-- Studio admins: monthly revenue, plans, hours used and churn signals, for
-- every client organization. Counts and amounts only.
CREATE FUNCTION app.studio_dashboard() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_today date := app.today();
    v_orgs  jsonb;
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    SELECT coalesce(jsonb_agg(x ORDER BY x ->> 'risk' DESC, x ->> 'name'), '[]') INTO v_orgs FROM (
      SELECT jsonb_build_object(
        'slug', o.slug::text, 'name', o.name, 'type', o.type, 'status', o.status, 'plan', p.name, 'planCode', o.plan_code,
        -- Same rule as app.subscription_price, without its per-organization check.
        'monthlyCents', CASE WHEN s.id IS NOT NULL AND s.status = 'active' THEN
            (CASE WHEN s.founding_price_cents IS NOT NULL AND v_today <= s.founding_until
                  THEN s.founding_price_cents ELSE s.list_price_cents END)
            - round((CASE WHEN s.founding_price_cents IS NOT NULL AND v_today <= s.founding_until
                          THEN s.founding_price_cents ELSE s.list_price_cents END)
                    * coalesce((SELECT cp.percent_off FROM public.coupons cp
                                WHERE cp.code = s.coupon_code AND cp.applies_to = 'plans'), 0) / 100.0)::integer
            + s.extra_users * s.extra_user_price_cents
          ELSE 0 END,
        'billing', s.billing, 'termEndsOn', s.term_ends_on, 'cancelOn', s.cancel_effective_on,
        'hours', app.studio_period(o.id, (now() AT TIME ZONE o.timezone)::date),
        'pastDue', (SELECT count(*) FROM public.billing_invoices b WHERE b.org_id = o.id AND b.status = 'open'
                    AND b.due_on < v_today),
        'lastActivity', (SELECT max(t) FROM (
            SELECT max(created_at) AS t FROM public.contacts WHERE org_id = o.id
            UNION ALL SELECT max(updated_at) FROM public.items WHERE org_id = o.id
            UNION ALL SELECT max(created_at) FROM public.appointments WHERE org_id = o.id
            UNION ALL SELECT max(created_at) FROM public.messages WHERE org_id = o.id AND direction = 'outbound'
            UNION ALL SELECT max(created_at) FROM public.submissions WHERE org_id = o.id) a),
        'texting', CASE WHEN app.sms_ready(o.id) THEN 'ready'
                        WHEN r.org_id IS NULL OR r.brand_status = 'not_started' THEN 'not_started'
                        ELSE 'in_progress' END,
        'risk', 0) AS x
      FROM public.organizations o
      LEFT JOIN public.plans p ON p.code = o.plan_code
      LEFT JOIN LATERAL (SELECT * FROM public.subscriptions s1 WHERE s1.org_id = o.id AND s1.status IN ('active', 'cancelled')
                         ORDER BY s1.created_at DESC LIMIT 1) s ON true
      LEFT JOIN public.sms_registrations r ON r.org_id = o.id
      WHERE o.type <> 'studio' AND o.status <> 'archived') y (x);

    -- Churn signals, plain enough to act on.
    SELECT coalesce(jsonb_agg(o2 || jsonb_build_object('signals', sig, 'risk',
             CASE WHEN sig ?| ARRAY['past_due', 'cancelling'] THEN 2 WHEN jsonb_array_length(sig) > 0 THEN 1 ELSE 0 END)
             ORDER BY CASE WHEN sig ?| ARRAY['past_due', 'cancelling'] THEN 2 WHEN jsonb_array_length(sig) > 0 THEN 1 ELSE 0 END DESC,
                      o2 ->> 'name'), '[]')
    INTO v_orgs
    FROM jsonb_array_elements(v_orgs) o2,
    LATERAL (SELECT coalesce(jsonb_agg(sg), '[]') AS sig FROM (
      SELECT 'past_due' AS sg WHERE (o2 ->> 'pastDue')::integer > 0
      UNION ALL SELECT 'cancelling' WHERE o2 ->> 'cancelOn' IS NOT NULL
      UNION ALL SELECT 'quiet' WHERE o2 ->> 'lastActivity' IS NULL OR (o2 ->> 'lastActivity')::timestamptz < now() - interval '30 days'
      UNION ALL SELECT 'term_ending' WHERE o2 ->> 'termEndsOn' IS NOT NULL AND o2 ->> 'cancelOn' IS NULL
                     AND (o2 ->> 'termEndsOn')::date BETWEEN v_today AND v_today + 60
      UNION ALL SELECT 'over_hours' WHERE coalesce((o2 -> 'hours' ->> 'overageMinutes')::integer, 0) > 0
    ) z) q;

    RETURN jsonb_build_object(
      'mrrCents', (SELECT coalesce(sum((o3 ->> 'monthlyCents')::integer), 0) FROM jsonb_array_elements(v_orgs) o3),
      'clients', jsonb_array_length(v_orgs),
      'paying', (SELECT count(*) FROM jsonb_array_elements(v_orgs) o3 WHERE (o3 ->> 'monthlyCents')::integer > 0),
      'atRisk', (SELECT count(*) FROM jsonb_array_elements(v_orgs) o3 WHERE (o3 ->> 'risk')::integer > 0),
      'plans', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', pl.code, 'name', pl.name, 'count',
                  (SELECT count(*) FROM jsonb_array_elements(v_orgs) o3 WHERE o3 ->> 'planCode' = pl.code))
                  ORDER BY pl.sort_order), '[]') FROM public.plans pl WHERE pl.active),
      'hours', jsonb_build_object(
        'allowanceMinutes', (SELECT coalesce(sum((o3 -> 'hours' ->> 'allowanceMinutes')::integer), 0)
                             FROM jsonb_array_elements(v_orgs) o3 WHERE (o3 -> 'hours' ->> 'launched')::boolean),
        'usedMinutes', (SELECT coalesce(sum((o3 -> 'hours' ->> 'usedMinutes')::integer), 0) FROM jsonb_array_elements(v_orgs) o3),
        'overageMinutes', (SELECT coalesce(sum((o3 -> 'hours' ->> 'overageMinutes')::integer), 0) FROM jsonb_array_elements(v_orgs) o3)),
      'churned90Days', (SELECT count(*) FROM public.subscriptions s WHERE s.status = 'ended' AND s.ended_at > now() - interval '90 days'),
      'orgs', v_orgs);
  END
  $$;

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

ALTER TABLE sms_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sms_registrations FORCE ROW LEVEL SECURITY;
ALTER TABLE sms_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sms_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE automation_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE automation_recipes FORCE ROW LEVEL SECURITY;
ALTER TABLE report_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_snapshots FORCE ROW LEVEL SECURITY;

CREATE POLICY sms_registrations_read ON sms_registrations FOR SELECT TO app_user
  USING (app.can_manage(org_id) OR (app.in_org(org_id) AND app.is_studio_admin()));
CREATE POLICY sms_messages_read ON sms_messages FOR SELECT TO app_user
  USING (app.can_manage(org_id) OR (app.in_org(org_id) AND app.is_studio_admin()));
CREATE POLICY automation_recipes_read ON automation_recipes FOR SELECT TO app_user
  USING (app.can_manage(org_id) OR (app.in_org(org_id) AND app.is_studio_admin()));
CREATE POLICY report_snapshots_read ON report_snapshots FOR SELECT TO app_user
  USING ((app.can_manage(org_id) OR (app.in_org(org_id) AND app.is_studio_admin()))
         AND app.has_module(org_id, 'monthly_report'));

------------------------------------------------------------------------------
-- Grants
------------------------------------------------------------------------------

GRANT SELECT ON sms_registrations, sms_messages, automation_recipes, report_snapshots TO app_user;
GRANT INSERT (channel, sms_body) ON templates TO app_user;
GRANT UPDATE (sms_body) ON templates TO app_user;

GRANT SELECT, INSERT, UPDATE ON public.sms_registrations, public.sms_messages, public.automation_recipes,
  public.report_snapshots TO app_definer;
GRANT SELECT ON public.pipelines, public.stages, public.event_participants, public.campaign_sends,
  public.evidence_items, public.studio_time_entries TO app_definer;
GRANT UPDATE (phone) ON public.contacts TO app_definer;
GRANT INSERT ON public.audit_log TO app_definer;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.sms_ready(uuid)', 'app.sms_status(uuid)', 'app.set_sms_registration(uuid, jsonb)',
    'app.sms_target(uuid)', 'app.sms_window(uuid, timestamptz)',
    'app.enqueue_sms(uuid, uuid, text, text, timestamptz, timestamptz, text, uuid)',
    'app.queue_sms(uuid, uuid, text, text, timestamptz, timestamptz, text)', 'app.sms_for_job(uuid)',
    'app.record_sms_send(uuid, text, integer, text)', 'app.apply_sms_status(text, text, text)',
    'app.unpriced_sms(integer)', 'app.record_sms_price(uuid, numeric)',
    'app.receive_sms(text, text, text, text, boolean)', 'app.sms_log(uuid, integer)',
    'app.booking_text_opt_in(text, text)', 'app.public_sms_wording(text)', 'app.bill_texting()',
    'app.recipe(uuid, text)', 'app.recipes(uuid)', 'app.set_recipe(uuid, text, boolean, jsonb)',
    'app.submissions_automation()', 'app.items_automation()', 'app.registrations_automation()',
    'app.run_email_recipe(text, uuid)', 'app.registration_text(uuid)', 'app.reminder_texts_on(uuid)',
    'app.registration_note(uuid)', 'app.report_data(uuid, date)', 'app.report_preview(uuid)',
    'app.enqueue_reports_monthly()', 'app.build_report(uuid, date)', 'app.mark_report_emailed(uuid)',
    'app.studio_dashboard()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.e164(text), app.sms_keyword(text), app.sms_wording(text), app.recipe_catalog(),
  app.fill_merge(text, text, text)
  TO app_definer, app_user;

-- Only what the API calls directly. enqueue_sms, report_data and the
-- automation triggers stay internal.
GRANT EXECUTE ON FUNCTION
  app.sms_ready(uuid), app.sms_status(uuid), app.set_sms_registration(uuid, jsonb),
  app.queue_sms(uuid, uuid, text, text, timestamptz, timestamptz, text), app.sms_for_job(uuid),
  app.record_sms_send(uuid, text, integer, text), app.apply_sms_status(text, text, text), app.unpriced_sms(integer),
  app.record_sms_price(uuid, numeric), app.receive_sms(text, text, text, text, boolean), app.sms_log(uuid, integer),
  app.booking_text_opt_in(text, text), app.public_sms_wording(text), app.bill_texting(),
  app.recipe(uuid, text), app.recipes(uuid), app.set_recipe(uuid, text, boolean, jsonb),
  app.run_email_recipe(text, uuid), app.registration_text(uuid), app.reminder_texts_on(uuid), app.registration_note(uuid),
  app.report_preview(uuid), app.enqueue_reports_monthly(), app.build_report(uuid, date), app.mark_report_emailed(uuid),
  app.studio_dashboard()
  TO app_user;
REVOKE EXECUTE ON FUNCTION app.enqueue_sms(uuid, uuid, text, text, timestamptz, timestamptz, text, uuid),
  app.report_data(uuid, date), app.sms_target(uuid), app.sms_window(uuid, timestamptz) FROM PUBLIC;
