-- 0008: Phase 3. Communication: consents, email suppressions and provider
-- events, templates, campaigns with owner approval, campaign sends, and one
-- message thread per contact (email and portal; SMS later).
--
-- Who sees what:
--   consents                 anyone who can see the contact (members their own). Written
--                            only through functions; never edited or deleted (it is a log)
--   templates, campaigns,    owners, managers and studio support. Only an owner approves
--   campaign sends           a campaign, and any edit after that sends it back to draft
--   suppressions, events     owners, managers and studio support read; written by the system
--   threads, messages        owners, managers, support and staff who can see the contact;
--                            members their own. Volunteers do not read client messages.
-- Every campaign send checks marketing consent and suppressions twice: when the
-- audience is fixed, and again just before each email goes out.

ALTER TABLE contacts DROP CONSTRAINT contacts_source_check;
ALTER TABLE contacts ADD CONSTRAINT contacts_source_check
  CHECK (source IN ('manual', 'form', 'import', 'portal', 'booking', 'event', 'newsletter'));

-- A consent checkbox on a form is for service email (replies about the request)
-- unless the organization marks it as marketing (newsletters and campaigns).
ALTER TABLE form_fields ADD COLUMN consent_purpose text NOT NULL DEFAULT 'service'
  CHECK (consent_purpose IN ('service', 'marketing'));

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

-- Append-only. The newest row per contact, channel and purpose is the current state.
CREATE TABLE consents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  contact_id         uuid NOT NULL,
  channel            text NOT NULL CHECK (channel IN ('email', 'sms')),
  purpose            text NOT NULL CHECK (purpose IN ('service', 'marketing')),
  status             text NOT NULL CHECK (status IN ('granted', 'revoked', 'pending')),
  -- The words the person saw, or what staff recorded about how they agreed.
  wording            text NOT NULL CHECK (length(btrim(wording)) BETWEEN 1 AND 1000),
  source             text NOT NULL CHECK (source IN ('form', 'booking', 'event', 'newsletter', 'portal',
                       'manual', 'import', 'unsubscribe', 'complaint', 'backfill')),
  source_ref         uuid,
  address            citext,
  confirm_token_hash text UNIQUE,
  recorded_by        uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  CHECK ((status = 'pending') = (confirm_token_hash IS NOT NULL))
);
CREATE INDEX consents_current ON consents (contact_id, channel, purpose, created_at DESC);
CREATE INDEX consents_org ON consents (org_id, created_at DESC);

CREATE TABLE email_suppressions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  email      citext NOT NULL,
  reason     text NOT NULL CHECK (reason IN ('bounce', 'complaint')),
  detail     text CHECK (length(detail) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, email)
);

-- Delivery events from the email provider. Kept small: no message bodies.
CREATE TABLE email_events (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id              uuid REFERENCES organizations(id),
  provider            text NOT NULL CHECK (provider ~ '^[a-z]{2,20}$'),
  provider_event_id   text NOT NULL UNIQUE CHECK (length(provider_event_id) <= 200),
  provider_message_id text CHECK (length(provider_message_id) <= 200),
  type                text NOT NULL CHECK (type IN ('sent', 'delivered', 'delayed', 'bounced', 'complained',
                        'opened', 'clicked', 'received', 'other')),
  detail              text CHECK (length(detail) <= 500),
  campaign_send_id    uuid,
  message_id          uuid,
  occurred_at         timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_events_org ON email_events (org_id, occurred_at DESC);

-- Blocks: [{"type":"heading","text":...}, {"type":"paragraph","text":...},
-- {"type":"button","text":...,"url":...}, {"type":"divider"}]. The API checks
-- their shape and renders the HTML itself; nobody pastes raw HTML.
CREATE TABLE templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  channel     text NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
  subject     text NOT NULL DEFAULT '' CHECK (length(subject) <= 200),
  preheader   text NOT NULL DEFAULT '' CHECK (length(preheader) <= 200),
  blocks      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(blocks) = 'array' AND jsonb_array_length(blocks) <= 60),
  archived_at timestamptz,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);
CREATE TRIGGER templates_touch BEFORE UPDATE ON templates FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE campaigns (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  template_id    uuid,
  subject        text NOT NULL DEFAULT '' CHECK (length(subject) <= 200),
  preheader      text NOT NULL DEFAULT '' CHECK (length(preheader) <= 200),
  blocks         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(blocks) = 'array' AND jsonb_array_length(blocks) <= 60),
  -- {"kind":"all"} | {"kind":"tags","tagIds":[...]} (any of them) | {"kind":"segment","segmentId":...}
  audience       jsonb NOT NULL DEFAULT '{"kind":"all"}' CHECK (jsonb_typeof(audience) = 'object'
                   AND audience ->> 'kind' IN ('all', 'tags', 'segment')),
  scheduled_for  timestamptz,
  status         text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft', 'pending_approval', 'scheduled', 'sending', 'sent', 'cancelled')),
  submitted_by   uuid REFERENCES users(id),
  submitted_at   timestamptz,
  approved_by    uuid REFERENCES users(id),
  approved_at    timestamptz,
  review_note    text CHECK (length(review_note) <= 1000),
  send_at        timestamptz,
  started_at     timestamptz,
  finished_at    timestamptz,
  cancelled_at   timestamptz,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, template_id) REFERENCES templates (org_id, id),
  CHECK (status NOT IN ('scheduled', 'sending', 'sent') OR (approved_at IS NOT NULL AND send_at IS NOT NULL))
);
CREATE INDEX campaigns_org ON campaigns (org_id, created_at DESC);
CREATE TRIGGER campaigns_touch BEFORE UPDATE ON campaigns FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE campaign_sends (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES organizations(id),
  campaign_id            uuid NOT NULL,
  contact_id             uuid NOT NULL,
  email                  citext,
  status                 text NOT NULL DEFAULT 'queued' CHECK (status IN
                           ('queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped')),
  skip_reason            text CHECK (skip_reason IN ('no_consent', 'suppressed', 'no_email', 'duplicate_email')),
  provider_message_id    text UNIQUE,
  unsubscribe_token_hash text UNIQUE,
  error                  text CHECK (length(error) <= 1000),
  sent_at                timestamptz,
  opened_at              timestamptz,
  clicked_at             timestamptz,
  unsubscribed_at        timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, contact_id),
  FOREIGN KEY (org_id, campaign_id) REFERENCES campaigns (org_id, id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  CHECK ((status = 'skipped') = (skip_reason IS NOT NULL))
);
CREATE INDEX campaign_sends_queue ON campaign_sends (campaign_id, status);
CREATE INDEX campaign_sends_contact ON campaign_sends (org_id, contact_id);
CREATE TRIGGER campaign_sends_touch BEFORE UPDATE ON campaign_sends FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE message_threads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  contact_id      uuid NOT NULL,
  -- The private part of this thread's reply address: reply+<key>@<reply domain>.
  reply_key       text NOT NULL UNIQUE
                  DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
                  CHECK (reply_key ~ '^[a-f0-9]{64}$'),
  last_message_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, contact_id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);

CREATE TABLE messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  thread_id           uuid NOT NULL,
  direction           text NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  channel             text NOT NULL CHECK (channel IN ('email', 'portal')),
  subject             text CHECK (length(subject) <= 200),
  body_text           text NOT NULL CHECK (length(btrim(body_text)) BETWEEN 1 AND 20000),
  author_user_id      uuid REFERENCES users(id),
  from_email          citext,
  -- Inbound email from an address other than the contact's: shown with a warning.
  sender_verified     boolean NOT NULL DEFAULT true,
  status              text NOT NULL CHECK (status IN ('queued', 'sent', 'delivered', 'bounced', 'failed', 'received')),
  provider_message_id text UNIQUE,
  error               text CHECK (length(error) <= 1000),
  read_at             timestamptz,
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (org_id, thread_id) REFERENCES message_threads (org_id, id) ON DELETE CASCADE
);
CREATE INDEX messages_thread ON messages (thread_id, created_at);
CREATE INDEX messages_unread ON messages (org_id, created_at) WHERE direction = 'inbound' AND read_at IS NULL;

------------------------------------------------------------------------------
-- Consents
------------------------------------------------------------------------------

CREATE FUNCTION app.consent_status(p_contact uuid, p_channel text, p_purpose text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT status FROM public.consents
    WHERE contact_id = p_contact AND channel = p_channel AND purpose = p_purpose
    ORDER BY created_at DESC, id DESC LIMIT 1
  $$;

-- Owners and managers (or support) record consent someone gave in person or on
-- paper; a member changes their own marketing choice in the portal.
CREATE FUNCTION app.record_consent(p_contact uuid, p_channel text, p_purpose text, p_status text,
                                   p_wording text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    c        public.contacts%ROWTYPE;
    v_source text;
    v_id     uuid;
  BEGIN
    SELECT * INTO c FROM public.contacts
    WHERE id = p_contact AND org_id = app.current_org_id() AND merged_into IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF app.can_manage(c.org_id) THEN
      v_source := 'manual';
    ELSIF app.acts_as(c.org_id, '{member}') AND c.portal_user_id = app.me() THEN
      v_source := 'portal';
    ELSE
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF p_status NOT IN ('granted', 'revoked') OR p_channel NOT IN ('email', 'sms')
       OR p_purpose NOT IN ('service', 'marketing') THEN
      RAISE EXCEPTION 'invalid_consent' USING ERRCODE = 'PB422';
    END IF;
    IF c.is_minor AND p_status = 'granted' THEN
      RAISE EXCEPTION 'minors_are_not_contacted' USING ERRCODE = 'PB422';
    END IF;
    IF p_channel = 'email' AND c.email IS NULL AND p_status = 'granted' THEN
      RAISE EXCEPTION 'no_email' USING ERRCODE = 'PB422';
    END IF;
    IF p_status = 'granted' AND length(btrim(coalesce(p_wording, ''))) < 5 THEN
      RAISE EXCEPTION 'missing_required:wording' USING ERRCODE = 'PB422';
    END IF;
    INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, address, recorded_by)
    VALUES (c.org_id, c.id, p_channel, p_purpose, p_status,
            coalesce(nullif(btrim(p_wording), ''), CASE WHEN p_status = 'revoked' THEN 'Asked us to stop.' END),
            v_source, CASE WHEN p_channel = 'email' THEN c.email ELSE c.phone::citext END, app.me())
    RETURNING id INTO v_id;
    PERFORM app.write_audit(c.org_id, 'consent.recorded', 'consents', v_id::text, NULL,
      jsonb_build_object('contact_id', c.id, 'channel', p_channel, 'purpose', p_purpose, 'status', p_status));
    RETURN jsonb_build_object('id', v_id, 'status', p_status);
  END
  $$;

-- Every signed-up checkbox on a form, booking or registration lands in the log.
CREATE FUNCTION app.copy_consents() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_contact uuid;
    v_source  text;
    k         jsonb;
    v_purpose text;
  BEGIN
    IF TG_TABLE_NAME = 'submissions' THEN
      v_contact := NEW.contact_id; v_source := 'form';
    ELSIF TG_TABLE_NAME = 'appointments' THEN
      v_contact := NEW.contact_id; v_source := 'booking';
    ELSE
      v_contact := NEW.registrant_contact_id; v_source := 'event';
    END IF;
    IF v_contact IS NULL OR jsonb_typeof(NEW.consents) IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
    FOR k IN SELECT * FROM jsonb_array_elements(NEW.consents) LOOP
      CONTINUE WHEN (k ->> 'granted') IS DISTINCT FROM 'true' OR k ->> 'channel' NOT IN ('email', 'sms');
      v_purpose := 'service';
      IF TG_TABLE_NAME = 'submissions' THEN
        SELECT f.consent_purpose INTO v_purpose FROM public.form_fields f
        WHERE f.form_id = NEW.form_id AND f.key = k ->> 'field';
        v_purpose := coalesce(v_purpose, 'service');
      END IF;
      INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, source_ref, address)
      SELECT NEW.org_id, v_contact, k ->> 'channel', v_purpose, 'granted',
             left(coalesce(nullif(btrim(k ->> 'wording'), ''), 'Agreed when sending this form.'), 1000),
             v_source, NEW.id, CASE WHEN k ->> 'channel' = 'email' THEN c.email ELSE c.phone::citext END
      FROM public.contacts c WHERE c.id = v_contact;
    END LOOP;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER submissions_consents AFTER INSERT ON submissions FOR EACH ROW EXECUTE FUNCTION app.copy_consents();
CREATE TRIGGER appointments_consents AFTER INSERT ON appointments FOR EACH ROW EXECUTE FUNCTION app.copy_consents();
CREATE TRIGGER registrations_consents AFTER INSERT ON registrations FOR EACH ROW EXECUTE FUNCTION app.copy_consents();

-- Backfill what Phases 1 and 2 kept on each row. All of it was for service email.
INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, source_ref, address, created_at)
SELECT s.org_id, s.contact_id, k ->> 'channel', 'service', 'granted',
       left(coalesce(nullif(btrim(k ->> 'wording'), ''), 'Agreed when sending this form.'), 1000),
       'backfill', s.id, CASE WHEN k ->> 'channel' = 'email' THEN c.email ELSE c.phone::citext END,
       coalesce((k ->> 'at')::timestamptz, s.created_at)
FROM submissions s
JOIN contacts c ON c.id = s.contact_id
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.consents) = 'array' THEN s.consents ELSE '[]' END) k
WHERE k ->> 'granted' = 'true' AND k ->> 'channel' IN ('email', 'sms');

INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, source_ref, address, created_at)
SELECT a.org_id, a.contact_id, 'email', 'service', 'granted',
       left(coalesce(nullif(btrim(k ->> 'wording'), ''), 'Agreed when booking.'), 1000),
       'backfill', a.id, c.email, coalesce((k ->> 'at')::timestamptz, a.created_at)
FROM appointments a
JOIN contacts c ON c.id = a.contact_id
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.consents) = 'array' THEN a.consents ELSE '[]' END) k
WHERE k ->> 'granted' = 'true' AND k ->> 'channel' = 'email';

INSERT INTO consents (org_id, contact_id, channel, purpose, status, wording, source, source_ref, address, created_at)
SELECT r.org_id, r.registrant_contact_id, 'email', 'service', 'granted',
       left(coalesce(nullif(btrim(k ->> 'wording'), ''), 'Agreed when registering.'), 1000),
       'backfill', r.id, c.email, coalesce((k ->> 'at')::timestamptz, r.created_at)
FROM registrations r
JOIN contacts c ON c.id = r.registrant_contact_id
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.consents) = 'array' THEN r.consents ELSE '[]' END) k
WHERE k ->> 'granted' = 'true' AND k ->> 'channel' = 'email';

------------------------------------------------------------------------------
-- Email settings and plan limits
------------------------------------------------------------------------------

-- Plan limit, with the organization's override winning. NULL means no limit set.
CREATE FUNCTION app.org_limit(p_org uuid, p_key text) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(
      CASE WHEN o.limit_overrides ->> p_key ~ '^[0-9]{1,6}$' THEN (o.limit_overrides ->> p_key)::integer END,
      CASE WHEN p.limits ->> p_key ~ '^[0-9]{1,6}$' THEN (p.limits ->> p_key)::integer END)
    FROM public.organizations o LEFT JOIN public.plans p ON p.code = o.plan_code
    WHERE o.id = p_org
  $$;

-- Campaigns already approved for the calendar month (in the org's timezone) of p_at.
CREATE FUNCTION app.campaigns_in_month(p_org uuid, p_at timestamptz, p_except uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT count(*)::integer FROM public.campaigns c JOIN public.organizations o ON o.id = c.org_id
    WHERE c.org_id = p_org AND c.status IN ('scheduled', 'sending', 'sent')
      AND c.id IS DISTINCT FROM p_except
      AND date_trunc('month', c.send_at AT TIME ZONE o.timezone) = date_trunc('month', p_at AT TIME ZONE o.timezone)
  $$;

-- Sender name, reply-to address and the postal address every campaign must carry.
CREATE FUNCTION app.set_email_settings(p_org uuid, p_from_name text, p_reply_to text, p_mailing_address text)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb;
  BEGIN
    IF NOT app.can_manage(p_org) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF length(btrim(coalesce(p_from_name, ''))) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION 'missing_required:from_name' USING ERRCODE = 'PB422';
    END IF;
    IF p_reply_to IS NOT NULL AND (p_reply_to !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR length(p_reply_to) > 254) THEN
      RAISE EXCEPTION 'invalid_reply_to' USING ERRCODE = 'PB422';
    END IF;
    IF length(btrim(coalesce(p_mailing_address, ''))) NOT BETWEEN 10 AND 300 THEN
      RAISE EXCEPTION 'missing_required:mailing_address' USING ERRCODE = 'PB422';
    END IF;
    v := jsonb_build_object('from_name', btrim(p_from_name), 'reply_to', lower(btrim(p_reply_to)),
                            'mailing_address', btrim(p_mailing_address));
    UPDATE public.organizations SET settings = jsonb_set(settings, '{email}', v) WHERE id = p_org;
    PERFORM app.write_audit(p_org, 'email.settings_changed', 'organizations', p_org::text, NULL, v);
    RETURN v;
  END
  $$;

------------------------------------------------------------------------------
-- Campaigns
------------------------------------------------------------------------------

-- Changing what was approved sends it back for approval. Sent mail is final.
CREATE FUNCTION app.campaigns_before_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
  BEGIN
    IF (NEW.name, NEW.subject, NEW.preheader, NEW.blocks, NEW.audience, NEW.scheduled_for, NEW.template_id)
       IS DISTINCT FROM
       (OLD.name, OLD.subject, OLD.preheader, OLD.blocks, OLD.audience, OLD.scheduled_for, OLD.template_id) THEN
      IF OLD.status IN ('sending', 'sent', 'cancelled') THEN
        RAISE EXCEPTION 'campaign_locked' USING ERRCODE = 'PB409';
      END IF;
      IF OLD.status IN ('pending_approval', 'scheduled') THEN
        NEW.status := 'draft';
        NEW.submitted_by := NULL; NEW.submitted_at := NULL;
        NEW.approved_by := NULL; NEW.approved_at := NULL; NEW.send_at := NULL;
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER campaigns_before_update BEFORE UPDATE ON campaigns
  FOR EACH ROW EXECUTE FUNCTION app.campaigns_before_update();

-- Contacts in an audience (before consent and suppressions are checked).
CREATE FUNCTION app.audience_contacts(p_org uuid, p_audience jsonb) RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    f       jsonb := '{}';
    v_owner uuid;
    v_tags  uuid[];
    v_like  text;
  BEGIN
    IF p_audience ->> 'kind' = 'segment' THEN
      SELECT s.filters, s.owner_user_id INTO f, v_owner FROM public.saved_segments s
      WHERE s.id = (p_audience ->> 'segmentId')::uuid AND s.org_id = p_org AND s.entity = 'contact';
      IF NOT FOUND THEN RETURN; END IF;
      v_tags := ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(f -> 'tags') = 'array'
                                                            THEN f -> 'tags' ELSE '[]' END)::uuid);
      v_like := CASE WHEN coalesce(f ->> 'q', '') <> ''
                     THEN '%' || regexp_replace(f ->> 'q', '([\\%_])', '\\\1', 'g') || '%' END;
      RETURN QUERY
      SELECT c.id FROM public.contacts c
      WHERE c.org_id = p_org AND c.merged_into IS NULL AND c.archived_at IS NULL
        AND (cardinality(v_tags) = 0 OR (SELECT count(DISTINCT ct.tag_id) FROM public.contact_tags ct
                                         WHERE ct.contact_id = c.id AND ct.tag_id = ANY (v_tags)) = cardinality(v_tags))
        AND (coalesce(f ->> 'type', '') = '' OR c.contact_type = f ->> 'type')
        AND (coalesce(f ->> 'assigned', '') = ''
             OR (f ->> 'assigned' = 'me' AND c.assigned_to = v_owner)
             OR (f ->> 'assigned' = 'none' AND c.assigned_to IS NULL)
             OR (f ->> 'assigned' ~ '^[0-9a-f-]{36}$' AND c.assigned_to = (f ->> 'assigned')::uuid))
        AND (v_like IS NULL OR c.first_name || ' ' || c.last_name ILIKE v_like
             OR c.organization_name ILIKE v_like OR c.email::text ILIKE v_like);
    ELSIF p_audience ->> 'kind' = 'tags' THEN
      v_tags := ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_audience -> 'tagIds') = 'array'
                                                            THEN p_audience -> 'tagIds' ELSE '[]' END)::uuid);
      RETURN QUERY
      SELECT c.id FROM public.contacts c
      WHERE c.org_id = p_org AND c.merged_into IS NULL AND c.archived_at IS NULL
        AND EXISTS (SELECT 1 FROM public.contact_tags ct WHERE ct.contact_id = c.id AND ct.tag_id = ANY (v_tags));
    ELSE
      RETURN QUERY
      SELECT c.id FROM public.contacts c
      WHERE c.org_id = p_org AND c.merged_into IS NULL AND c.archived_at IS NULL;
    END IF;
  END
  $$;

-- Why a contact would not get a campaign email, or NULL when they would.
CREATE FUNCTION app.campaign_skip_reason(p_contact uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT CASE
      WHEN c.email IS NULL OR c.is_minor THEN 'no_email'
      WHEN EXISTS (SELECT 1 FROM public.email_suppressions s WHERE s.org_id = c.org_id AND s.email = c.email)
        THEN 'suppressed'
      WHEN app.consent_status(c.id, 'email', 'marketing') IS DISTINCT FROM 'granted' THEN 'no_consent'
    END
    FROM public.contacts c WHERE c.id = p_contact
  $$;

-- Who an audience reaches, for the editor and the approval screen.
CREATE FUNCTION app.audience_summary(p_org uuid, p_audience jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v jsonb;
  BEGIN
    IF NOT app.can_manage(p_org) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    SELECT jsonb_build_object(
      'total', count(*),
      'reachable', count(*) FILTER (WHERE r IS NULL),
      'noConsent', count(*) FILTER (WHERE r = 'no_consent'),
      'suppressed', count(*) FILTER (WHERE r = 'suppressed'),
      'noEmail', count(*) FILTER (WHERE r = 'no_email'))
    INTO v
    FROM (SELECT app.campaign_skip_reason(id) AS r FROM app.audience_contacts(p_org, p_audience) id) x;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.campaign_for_change(p_id uuid) RETURNS public.campaigns
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE c public.campaigns%ROWTYPE;
  BEGIN
    SELECT * INTO c FROM public.campaigns WHERE id = p_id AND org_id = app.current_org_id() FOR UPDATE;
    IF NOT FOUND OR NOT app.can_manage(c.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF NOT app.has_module(c.org_id, 'email_campaigns') THEN
      RAISE EXCEPTION 'module_not_enabled' USING ERRCODE = 'PB403';
    END IF;
    RETURN c;
  END
  $$;

-- Drafted by managers, the studio, or Assist me; it then waits for the owner.
CREATE FUNCTION app.submit_campaign(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE c public.campaigns%ROWTYPE := app.campaign_for_change(p_id);
  BEGIN
    IF c.status <> 'draft' THEN RAISE EXCEPTION 'not_a_draft' USING ERRCODE = 'PB409'; END IF;
    IF btrim(c.subject) = '' THEN RAISE EXCEPTION 'missing_required:subject' USING ERRCODE = 'PB422'; END IF;
    IF jsonb_array_length(c.blocks) = 0 THEN RAISE EXCEPTION 'missing_required:content' USING ERRCODE = 'PB422'; END IF;
    IF c.scheduled_for IS NOT NULL AND c.scheduled_for < now() THEN
      RAISE EXCEPTION 'schedule_in_past' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.campaigns SET status = 'pending_approval', submitted_by = app.me(), submitted_at = now(),
      review_note = NULL
    WHERE id = c.id;
  END
  $$;

-- Only an owner approves. Checks the plan's monthly limit and the mailing address,
-- then queues the send for its time.
CREATE FUNCTION app.approve_campaign(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    c       public.campaigns%ROWTYPE := app.campaign_for_change(p_id);
    v_at    timestamptz;
    v_limit integer;
  BEGIN
    IF NOT app.acts_as(c.org_id, '{owner}') THEN RAISE EXCEPTION 'owner_approval_required' USING ERRCODE = 'PB403'; END IF;
    IF c.status <> 'pending_approval' THEN RAISE EXCEPTION 'not_waiting_for_approval' USING ERRCODE = 'PB409'; END IF;
    IF length(coalesce((SELECT settings #>> '{email,mailing_address}' FROM public.organizations WHERE id = c.org_id), '')) < 10 THEN
      RAISE EXCEPTION 'missing_mailing_address' USING ERRCODE = 'PB409';
    END IF;
    v_at := greatest(coalesce(c.scheduled_for, now()), now());
    v_limit := app.org_limit(c.org_id, 'email_campaigns_per_month');
    IF v_limit IS NOT NULL AND app.campaigns_in_month(c.org_id, v_at, c.id) >= v_limit THEN
      RAISE EXCEPTION 'monthly_campaign_limit' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.campaigns SET status = 'scheduled', approved_by = app.me(), approved_at = now(), send_at = v_at,
      review_note = NULL
    WHERE id = c.id;
    PERFORM app.enqueue_job('campaign.send', c.org_id, jsonb_build_object('campaignId', c.id), v_at,
                            'campaign:' || c.id);
    PERFORM app.write_audit(c.org_id, 'campaign.approved', 'campaigns', c.id::text, NULL,
      jsonb_build_object('send_at', v_at, 'audience', c.audience));
    RETURN jsonb_build_object('status', 'scheduled', 'sendAt', v_at);
  END
  $$;

-- The owner sends it back with a note.
CREATE FUNCTION app.return_campaign(p_id uuid, p_note text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE c public.campaigns%ROWTYPE := app.campaign_for_change(p_id);
  BEGIN
    IF NOT app.acts_as(c.org_id, '{owner}') THEN RAISE EXCEPTION 'owner_approval_required' USING ERRCODE = 'PB403'; END IF;
    IF c.status NOT IN ('pending_approval', 'scheduled') THEN
      RAISE EXCEPTION 'not_waiting_for_approval' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.campaigns SET status = 'draft', submitted_by = NULL, submitted_at = NULL, approved_by = NULL,
      approved_at = NULL, send_at = NULL, review_note = nullif(left(btrim(coalesce(p_note, '')), 1000), '')
    WHERE id = c.id;
  END
  $$;

CREATE FUNCTION app.cancel_campaign(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE c public.campaigns%ROWTYPE := app.campaign_for_change(p_id);
  BEGIN
    IF c.status NOT IN ('draft', 'pending_approval', 'scheduled') THEN
      RAISE EXCEPTION 'campaign_locked' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.campaigns SET status = 'cancelled', cancelled_at = now() WHERE id = c.id;
    IF c.status = 'scheduled' THEN
      PERFORM app.write_audit(c.org_id, 'campaign.cancelled', 'campaigns', c.id::text, NULL, '{}');
    END IF;
  END
  $$;

-- Worker: fixes the audience when a campaign's time comes. Returns whether to send.
CREATE FUNCTION app.start_campaign(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    c       public.campaigns%ROWTYPE;
    v_limit integer;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO c FROM public.campaigns WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR c.status IN ('draft', 'pending_approval', 'cancelled', 'sent') THEN
      RETURN jsonb_build_object('go', false, 'status', coalesce(c.status, 'missing'));
    END IF;
    IF c.status = 'sending' THEN RETURN jsonb_build_object('go', true, 'status', 'sending'); END IF;
    IF c.send_at > now() THEN RETURN jsonb_build_object('go', false, 'status', 'not_yet', 'sendAt', c.send_at); END IF;
    v_limit := app.org_limit(c.org_id, 'email_campaigns_per_month');
    IF NOT app.has_module(c.org_id, 'email_campaigns')
       OR (v_limit IS NOT NULL AND app.campaigns_in_month(c.org_id, c.send_at, c.id) >= v_limit) THEN
      UPDATE public.campaigns SET status = 'draft', approved_by = NULL, approved_at = NULL, send_at = NULL,
        review_note = 'This campaign could not go out: the plan no longer allows it this month.'
      WHERE id = c.id;
      RETURN jsonb_build_object('go', false, 'status', 'blocked');
    END IF;

    INSERT INTO public.campaign_sends (org_id, campaign_id, contact_id, email, status, skip_reason)
    SELECT c.org_id, c.id, x.id, x.email,
           CASE WHEN x.reason IS NULL AND x.n > 1 THEN 'skipped' WHEN x.reason IS NULL THEN 'queued' ELSE 'skipped' END,
           CASE WHEN x.reason IS NULL AND x.n > 1 THEN 'duplicate_email' ELSE x.reason END
    FROM (
      SELECT ct.id, ct.email, r.reason,
             CASE WHEN r.reason IS NULL
                  THEN row_number() OVER (PARTITION BY ct.email, r.reason IS NULL ORDER BY ct.created_at, ct.id) END AS n
      FROM app.audience_contacts(c.org_id, c.audience) a(id)
      JOIN public.contacts ct ON ct.id = a.id
      CROSS JOIN LATERAL (SELECT app.campaign_skip_reason(ct.id) AS reason) r
    ) x
    ON CONFLICT (campaign_id, contact_id) DO NOTHING;

    UPDATE public.campaigns SET status = 'sending', started_at = now() WHERE id = c.id;
    RETURN jsonb_build_object('go', true, 'status', 'sending');
  END
  $$;

-- Worker: what the email says and who it is from.
CREATE FUNCTION app.campaign_for_job(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (
      SELECT jsonb_build_object('id', c.id, 'orgId', c.org_id, 'status', c.status, 'subject', c.subject,
        'preheader', c.preheader, 'blocks', c.blocks, 'orgName', o.name, 'orgSlug', o.slug::text,
        'branding', o.branding, 'email', coalesce(o.settings -> 'email', '{}'))
      FROM public.campaigns c JOIN public.organizations o ON o.id = c.org_id WHERE c.id = p_id);
  END
  $$;

-- Worker: the next batch. Consent and suppressions are checked once more, and
-- each email gets its own unsubscribe token (only its hash is kept).
CREATE FUNCTION app.claim_campaign_sends(p_id uuid, p_limit integer)
  RETURNS TABLE (send_id uuid, email text, first_name text, last_name text, unsubscribe_token text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    s       record;
    v_token text;
    v_why   text;
  BEGIN
    PERFORM app.require_worker();
    IF (SELECT status FROM public.campaigns WHERE id = p_id) IS DISTINCT FROM 'sending' THEN RETURN; END IF;
    FOR s IN
      SELECT cs.id, cs.contact_id, c.email AS cur_email, c.first_name AS fn, c.last_name AS ln
      FROM public.campaign_sends cs JOIN public.contacts c ON c.id = cs.contact_id
      WHERE cs.campaign_id = p_id
        AND (cs.status = 'queued' OR (cs.status = 'sending' AND cs.updated_at < now() - interval '10 minutes'))
      ORDER BY cs.created_at, cs.id
      LIMIT least(greatest(p_limit, 1), 100)
      FOR UPDATE OF cs SKIP LOCKED
    LOOP
      v_why := app.campaign_skip_reason(s.contact_id);
      IF v_why IS NOT NULL THEN
        UPDATE public.campaign_sends SET status = 'skipped', skip_reason = v_why WHERE id = s.id;
        CONTINUE;
      END IF;
      v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
      UPDATE public.campaign_sends SET status = 'sending', email = s.cur_email,
        unsubscribe_token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex')
      WHERE id = s.id;
      send_id := s.id; email := s.cur_email::text; first_name := s.fn; last_name := s.ln;
      unsubscribe_token := v_token;
      RETURN NEXT;
    END LOOP;
  END
  $$;

CREATE FUNCTION app.record_campaign_send(p_send uuid, p_provider_id text, p_error text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.campaign_sends SET
      status = CASE WHEN p_error IS NULL THEN 'sent' ELSE 'failed' END,
      provider_message_id = left(p_provider_id, 200), error = left(p_error, 1000),
      sent_at = CASE WHEN p_error IS NULL THEN now() END
    WHERE id = p_send AND status = 'sending';
  END
  $$;

-- Worker: marks the campaign sent once nothing is left to send.
CREATE FUNCTION app.finish_campaign(p_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    IF EXISTS (SELECT 1 FROM public.campaign_sends WHERE campaign_id = p_id AND status IN ('queued', 'sending')) THEN
      RETURN false;
    END IF;
    UPDATE public.campaigns SET status = 'sent', finished_at = now() WHERE id = p_id AND status = 'sending';
    RETURN true;
  END
  $$;

CREATE FUNCTION app.campaign_results(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_org uuid;
  BEGIN
    SELECT org_id INTO v_org FROM public.campaigns WHERE id = p_id;
    IF v_org IS NULL OR NOT app.can_manage(v_org) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    RETURN (
      SELECT jsonb_build_object(
        'audience', count(*),
        'sent', count(*) FILTER (WHERE status IN ('sent', 'delivered', 'bounced', 'complained')),
        'delivered', count(*) FILTER (WHERE status = 'delivered'),
        'opened', count(*) FILTER (WHERE opened_at IS NOT NULL),
        'clicked', count(*) FILTER (WHERE clicked_at IS NOT NULL),
        'bounced', count(*) FILTER (WHERE status = 'bounced'),
        'complained', count(*) FILTER (WHERE status = 'complained'),
        'failed', count(*) FILTER (WHERE status = 'failed'),
        'unsubscribed', count(*) FILTER (WHERE unsubscribed_at IS NOT NULL),
        'waiting', count(*) FILTER (WHERE status IN ('queued', 'sending')),
        'skipped', jsonb_build_object(
          'noConsent', count(*) FILTER (WHERE skip_reason = 'no_consent'),
          'suppressed', count(*) FILTER (WHERE skip_reason = 'suppressed'),
          'noEmail', count(*) FILTER (WHERE skip_reason = 'no_email'),
          'duplicateEmail', count(*) FILTER (WHERE skip_reason = 'duplicate_email')))
      FROM public.campaign_sends WHERE campaign_id = p_id);
  END
  $$;

------------------------------------------------------------------------------
-- Unsubscribe (anyone holding the link from the email)
------------------------------------------------------------------------------

CREATE FUNCTION app.unsubscribe_info(p_token_hash text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'orgName', o.name, 'orgSlug', o.slug::text,
      'email', regexp_replace(cs.email::text, '^(.).*(@.*)$', '\1•••\2'),
      'unsubscribed', app.consent_status(cs.contact_id, 'email', 'marketing') IS DISTINCT FROM 'granted')
    FROM public.campaign_sends cs JOIN public.organizations o ON o.id = cs.org_id
    WHERE cs.unsubscribe_token_hash = p_token_hash
  $$;

CREATE FUNCTION app.unsubscribe(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE cs public.campaign_sends%ROWTYPE;
  BEGIN
    SELECT * INTO cs FROM public.campaign_sends WHERE unsubscribe_token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND OR p_token_hash IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF app.consent_status(cs.contact_id, 'email', 'marketing') IS DISTINCT FROM 'revoked' THEN
      INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, source_ref, address)
      VALUES (cs.org_id, cs.contact_id, 'email', 'marketing', 'revoked', 'Unsubscribed from an email.',
              'unsubscribe', cs.id, cs.email);
      INSERT INTO public.activities (org_id, contact_id, kind, visibility, body, metadata)
      VALUES (cs.org_id, cs.contact_id, 'system', 'internal', 'Unsubscribed from marketing email.',
              jsonb_build_object('campaign_id', cs.campaign_id));
    END IF;
    UPDATE public.campaign_sends SET unsubscribed_at = coalesce(unsubscribed_at, now()) WHERE id = cs.id;
    RETURN app.unsubscribe_info(p_token_hash);
  END
  $$;

------------------------------------------------------------------------------
-- Newsletter signup (double opt-in)
------------------------------------------------------------------------------

CREATE FUNCTION app.newsletter_wording(p_org public.organizations) RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$
    SELECT coalesce(nullif(btrim(p_org.settings #>> '{email,newsletter_wording}'), ''),
      'Yes, email me news and offers from ' || p_org.name || '. I can unsubscribe at any time.')
  $$;

CREATE FUNCTION app.public_newsletter(p_org_slug text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'email_campaigns');
  BEGIN
    RETURN jsonb_build_object('orgName', v.name, 'wording', app.newsletter_wording(v),
                              'branding', coalesce(v.branding, '{}'::jsonb));
  END
  $$;

-- Records a pending consent. The caller always shows "check your email", so the
-- answer never reveals whether the address was already on the list.
CREATE FUNCTION app.newsletter_signup(p_org_slug text, p_email text, p_first_name text, p_token_hash text)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org   public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'email_campaigns');
    v_email text := lower(btrim(coalesce(p_email, '')));
    v_first text := left(btrim(coalesce(p_first_name, '')), 100);
    v_c     public.contacts%ROWTYPE;
  BEGIN
    IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR length(v_email) > 254 THEN
      RAISE EXCEPTION 'invalid_email' USING ERRCODE = 'PB422';
    END IF;
    IF p_token_hash !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'invalid_token' USING ERRCODE = 'PB422'; END IF;
    SELECT * INTO v_c FROM public.contacts c
    WHERE c.org_id = v_org.id AND c.email = v_email::citext AND c.merged_into IS NULL AND NOT c.is_minor
    ORDER BY c.archived_at IS NULL DESC, c.created_at LIMIT 1;
    IF NOT FOUND THEN
      INSERT INTO public.contacts (org_id, first_name, email, source)
      VALUES (v_org.id, v_first, v_email, 'newsletter') RETURNING * INTO v_c;
    END IF;
    IF app.consent_status(v_c.id, 'email', 'marketing') = 'granted' THEN
      RETURN jsonb_build_object('send', false, 'orgName', v_org.name);
    END IF;
    IF EXISTS (SELECT 1 FROM public.email_suppressions s WHERE s.org_id = v_org.id AND s.email = v_email::citext
               AND s.reason = 'complaint') THEN
      RETURN jsonb_build_object('send', false, 'orgName', v_org.name);
    END IF;
    INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, address,
                                 confirm_token_hash)
    VALUES (v_org.id, v_c.id, 'email', 'marketing', 'pending', app.newsletter_wording(v_org), 'newsletter',
            v_email, p_token_hash);
    RETURN jsonb_build_object('send', true, 'orgName', v_org.name, 'orgSlug', v_org.slug::text,
      'email', v_email, 'firstName', coalesce(nullif(v_c.first_name, ''), nullif(v_first, '')),
      'branding', v_org.branding, 'replyTo', v_org.settings #>> '{email,reply_to}',
      'fromName', coalesce(v_org.settings #>> '{email,from_name}', v_org.name));
  END
  $$;

-- The link in the confirmation email. Good for seven days.
CREATE FUNCTION app.newsletter_confirm(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    p     public.consents%ROWTYPE;
    v_org public.organizations%ROWTYPE;
  BEGIN
    SELECT * INTO p FROM public.consents WHERE confirm_token_hash = p_token_hash;
    IF NOT FOUND OR p_token_hash IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    SELECT * INTO v_org FROM public.organizations WHERE id = p.org_id;
    IF EXISTS (SELECT 1 FROM public.consents x WHERE x.contact_id = p.contact_id AND x.channel = 'email'
               AND x.purpose = 'marketing' AND x.source = 'newsletter' AND x.status = 'granted'
               AND x.source_ref = p.id) THEN
      RETURN jsonb_build_object('status', 'confirmed', 'orgName', v_org.name, 'orgSlug', v_org.slug::text);
    END IF;
    IF p.created_at < now() - interval '7 days' THEN
      RAISE EXCEPTION 'link_expired' USING ERRCODE = 'PB409';
    END IF;
    INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, source_ref, address)
    VALUES (p.org_id, p.contact_id, 'email', 'marketing', 'granted', p.wording, 'newsletter', p.id, p.address);
    UPDATE public.contacts SET archived_at = NULL WHERE id = p.contact_id AND archived_at IS NOT NULL;
    INSERT INTO public.activities (org_id, contact_id, kind, visibility, body)
    VALUES (p.org_id, p.contact_id, 'system', 'internal', 'Joined the email list (confirmed by email).');
    RETURN jsonb_build_object('status', 'confirmed', 'orgName', v_org.name, 'orgSlug', v_org.slug::text);
  END
  $$;

------------------------------------------------------------------------------
-- Messaging
------------------------------------------------------------------------------

-- Works here (not a volunteer), and can see this contact.
CREATE FUNCTION app.can_message_contact(p_contact uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = p_contact AND app.in_org(c.org_id) AND app.has_module(c.org_id, 'messaging')
        AND (app.can_manage(c.org_id)
             OR (app.acts_as(c.org_id, '{staff}')
                 AND (c.assigned_to = app.me() OR app.assignee_sees_contact(c.id)))))
  $$;

CREATE FUNCTION app.thread_for(p_org uuid, p_contact uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v uuid;
  BEGIN
    INSERT INTO public.message_threads (org_id, contact_id) VALUES (p_org, p_contact)
    ON CONFLICT (org_id, contact_id) DO NOTHING;
    SELECT id INTO v FROM public.message_threads WHERE org_id = p_org AND contact_id = p_contact;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.message_json(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object('id', m.id, 'threadId', m.thread_id, 'direction', m.direction, 'channel', m.channel,
      'subject', m.subject, 'body', m.body_text, 'status', m.status, 'createdAt', m.created_at,
      'senderVerified', m.sender_verified,
      'author', CASE WHEN u.id IS NOT NULL THEN coalesce(nullif(u.name, ''), 'Team') END)
    FROM public.messages m LEFT JOIN public.users u ON u.id = m.author_user_id WHERE m.id = p_id
  $$;

-- Staff write to a contact: by email (queued for the worker) or in the portal.
CREATE FUNCTION app.send_message(p_contact uuid, p_channel text, p_subject text, p_body text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    c        public.contacts%ROWTYPE;
    v_thread uuid;
    v_id     uuid;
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
    ELSE
      RAISE EXCEPTION 'invalid_channel' USING ERRCODE = 'PB422';
    END IF;
    v_thread := app.thread_for(c.org_id, c.id);
    INSERT INTO public.messages (org_id, thread_id, direction, channel, subject, body_text, author_user_id, status)
    VALUES (c.org_id, v_thread, 'outbound', p_channel, nullif(left(btrim(coalesce(p_subject, '')), 200), ''),
            btrim(p_body), app.me(), CASE WHEN p_channel = 'email' THEN 'queued' ELSE 'sent' END)
    RETURNING id INTO v_id;
    UPDATE public.message_threads SET last_message_at = now() WHERE id = v_thread;
    -- Replying counts as reading what came before.
    UPDATE public.messages SET read_at = now() WHERE thread_id = v_thread AND direction = 'inbound' AND read_at IS NULL;
    IF p_channel = 'email' THEN
      PERFORM app.enqueue_job('message.send', c.org_id, jsonb_build_object('messageId', v_id), now(), NULL);
    END IF;
    RETURN app.message_json(v_id);
  END
  $$;

-- A member writes to the organization from the portal.
CREATE FUNCTION app.portal_send_message(p_body text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org    uuid := app.current_org_id();
    v_c      uuid;
    v_thread uuid;
    v_id     uuid;
  BEGIN
    IF NOT app.acts_as(v_org, '{member}') OR NOT app.has_module(v_org, 'messaging') THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    SELECT id INTO v_c FROM public.contacts WHERE org_id = v_org AND portal_user_id = app.me() AND merged_into IS NULL;
    IF v_c IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF length(btrim(coalesce(p_body, ''))) = 0 THEN RAISE EXCEPTION 'missing_required:body' USING ERRCODE = 'PB422'; END IF;
    IF NOT app.hit_rate_limit('portal_message:' || app.me(), 30, 3600) THEN
      RAISE EXCEPTION 'too_many_messages' USING ERRCODE = 'PB409';
    END IF;
    v_thread := app.thread_for(v_org, v_c);
    INSERT INTO public.messages (org_id, thread_id, direction, channel, body_text, author_user_id, status)
    VALUES (v_org, v_thread, 'inbound', 'portal', btrim(p_body), app.me(), 'received')
    RETURNING id INTO v_id;
    UPDATE public.message_threads SET last_message_at = now() WHERE id = v_thread;
    RETURN app.message_json(v_id);
  END
  $$;

CREATE FUNCTION app.mark_thread_read(p_thread uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_contact uuid;
  BEGIN
    SELECT contact_id INTO v_contact FROM public.message_threads WHERE id = p_thread;
    IF v_contact IS NULL OR NOT app.can_message_contact(v_contact) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    UPDATE public.messages SET read_at = now() WHERE thread_id = p_thread AND direction = 'inbound' AND read_at IS NULL;
  END
  $$;

-- Worker: everything needed to email one message.
CREATE FUNCTION app.message_for_job(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (
      SELECT jsonb_build_object('id', m.id, 'status', m.status, 'channel', m.channel, 'subject', m.subject,
        'body', m.body_text, 'to', c.email::text, 'firstName', c.first_name, 'replyKey', t.reply_key,
        'orgName', o.name, 'orgSlug', o.slug::text, 'branding', o.branding,
        'email', coalesce(o.settings -> 'email', '{}'),
        'suppressed', EXISTS (SELECT 1 FROM public.email_suppressions s WHERE s.org_id = o.id AND s.email = c.email),
        'authorName', (SELECT u.name FROM public.users u WHERE u.id = m.author_user_id))
      FROM public.messages m JOIN public.message_threads t ON t.id = m.thread_id
      JOIN public.contacts c ON c.id = t.contact_id JOIN public.organizations o ON o.id = m.org_id
      WHERE m.id = p_id);
  END
  $$;

CREATE FUNCTION app.record_message_send(p_id uuid, p_provider_id text, p_error text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.messages SET status = CASE WHEN p_error IS NULL THEN 'sent' ELSE 'failed' END,
      provider_message_id = left(p_provider_id, 200), error = left(p_error, 1000)
    WHERE id = p_id AND status = 'queued';
  END
  $$;

-- System (verified provider webhook): a reply to a thread's private address.
CREATE FUNCTION app.receive_email(p_reply_key text, p_from text, p_subject text, p_body text, p_provider_id text)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    t    public.message_threads%ROWTYPE;
    v_c  public.contacts%ROWTYPE;
    v_id uuid;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO t FROM public.message_threads WHERE reply_key = lower(p_reply_key);
    IF NOT FOUND THEN RETURN jsonb_build_object('stored', false, 'reason', 'unknown_address'); END IF;
    IF p_provider_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.messages WHERE provider_message_id = p_provider_id) THEN
      RETURN jsonb_build_object('stored', false, 'reason', 'duplicate');
    END IF;
    IF NOT app.has_module(t.org_id, 'messaging') THEN
      RETURN jsonb_build_object('stored', false, 'reason', 'module_off');
    END IF;
    SELECT * INTO v_c FROM public.contacts WHERE id = t.contact_id;
    INSERT INTO public.messages (org_id, thread_id, direction, channel, subject, body_text, from_email,
                                 sender_verified, status, provider_message_id)
    VALUES (t.org_id, t.id, 'inbound', 'email', nullif(left(btrim(coalesce(p_subject, '')), 200), ''),
            left(coalesce(nullif(btrim(p_body), ''), '(No message text)'), 20000),
            CASE WHEN p_from ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN lower(p_from) END,
            v_c.email IS NOT NULL AND lower(p_from) = lower(v_c.email::text), 'received', left(p_provider_id, 200))
    RETURNING id INTO v_id;
    UPDATE public.message_threads SET last_message_at = now() WHERE id = t.id;
    RETURN jsonb_build_object('stored', true, 'messageId', v_id, 'orgId', t.org_id);
  END
  $$;

------------------------------------------------------------------------------
-- Provider events (verified webhook, run as the system)
------------------------------------------------------------------------------

CREATE FUNCTION app.apply_email_event(p_provider text, p_event_id text, p_type text, p_message_id text,
                                      p_occurred_at timestamptz, p_detail text, p_permanent boolean)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    cs     public.campaign_sends%ROWTYPE;
    m      public.messages%ROWTYPE;
    v_org  uuid;
    v_mail citext;
    v_ev   bigint;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO cs FROM public.campaign_sends WHERE provider_message_id = p_message_id;
    IF cs.id IS NULL THEN
      SELECT * INTO m FROM public.messages WHERE provider_message_id = p_message_id AND direction = 'outbound';
    END IF;
    v_org := coalesce(cs.org_id, m.org_id);
    INSERT INTO public.email_events (org_id, provider, provider_event_id, provider_message_id, type, detail,
                                     campaign_send_id, message_id, occurred_at)
    VALUES (v_org, p_provider, p_event_id, left(p_message_id, 200),
            CASE WHEN p_type IN ('sent', 'delivered', 'delayed', 'bounced', 'complained', 'opened', 'clicked', 'received')
                 THEN p_type ELSE 'other' END,
            left(p_detail, 500), cs.id, m.id, coalesce(p_occurred_at, now()))
    ON CONFLICT (provider_event_id) DO NOTHING
    RETURNING id INTO v_ev;
    IF v_ev IS NULL THEN RETURN 'duplicate'; END IF;
    IF v_org IS NULL THEN RETURN 'unmatched'; END IF;

    IF cs.id IS NOT NULL THEN
      v_mail := cs.email;
      UPDATE public.campaign_sends SET
        status = CASE
          WHEN p_type = 'delivered' AND status = 'sent' THEN 'delivered'
          WHEN p_type = 'bounced' AND coalesce(p_permanent, true) THEN 'bounced'
          WHEN p_type = 'complained' THEN 'complained'
          ELSE status END,
        opened_at = CASE WHEN p_type IN ('opened', 'clicked') THEN coalesce(opened_at, p_occurred_at) ELSE opened_at END,
        clicked_at = CASE WHEN p_type = 'clicked' THEN coalesce(clicked_at, p_occurred_at) ELSE clicked_at END
      WHERE id = cs.id;
    ELSE
      SELECT c.email INTO v_mail FROM public.message_threads t JOIN public.contacts c ON c.id = t.contact_id
      WHERE t.id = m.thread_id;
      UPDATE public.messages SET status = CASE
          WHEN p_type = 'delivered' AND status = 'sent' THEN 'delivered'
          WHEN p_type = 'bounced' AND coalesce(p_permanent, true) THEN 'bounced'
          ELSE status END
      WHERE id = m.id;
    END IF;

    -- Hard bounces and complaints stop all email to the address; a complaint also
    -- withdraws marketing consent.
    IF v_mail IS NOT NULL AND (p_type = 'complained' OR (p_type = 'bounced' AND coalesce(p_permanent, true))) THEN
      INSERT INTO public.email_suppressions (org_id, email, reason, detail)
      VALUES (v_org, v_mail, CASE WHEN p_type = 'complained' THEN 'complaint' ELSE 'bounce' END, left(p_detail, 500))
      ON CONFLICT (org_id, email) DO UPDATE SET
        reason = CASE WHEN EXCLUDED.reason = 'complaint' THEN 'complaint' ELSE email_suppressions.reason END,
        detail = EXCLUDED.detail;
    END IF;
    IF p_type = 'complained' AND cs.id IS NOT NULL
       AND app.consent_status(cs.contact_id, 'email', 'marketing') IS DISTINCT FROM 'revoked' THEN
      INSERT INTO public.consents (org_id, contact_id, channel, purpose, status, wording, source, source_ref, address)
      VALUES (cs.org_id, cs.contact_id, 'email', 'marketing', 'revoked', 'Marked an email as spam.', 'complaint',
              cs.id, cs.email);
    END IF;
    RETURN 'applied';
  END
  $$;

------------------------------------------------------------------------------
-- Merging contacts moves consents, campaign history and the message thread.
------------------------------------------------------------------------------

CREATE FUNCTION app.contacts_merge_phase3() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_keep uuid; v_old uuid;
  BEGIN
    IF NEW.merged_into IS NOT NULL AND OLD.merged_into IS NULL THEN
      UPDATE public.consents SET contact_id = NEW.merged_into WHERE contact_id = NEW.id;
      UPDATE public.campaign_sends s SET contact_id = NEW.merged_into
      WHERE s.contact_id = NEW.id AND NOT EXISTS (
        SELECT 1 FROM public.campaign_sends x WHERE x.campaign_id = s.campaign_id AND x.contact_id = NEW.merged_into);
      SELECT id INTO v_old FROM public.message_threads WHERE contact_id = NEW.id;
      IF v_old IS NOT NULL THEN
        SELECT id INTO v_keep FROM public.message_threads WHERE contact_id = NEW.merged_into;
        IF v_keep IS NULL THEN
          UPDATE public.message_threads SET contact_id = NEW.merged_into WHERE id = v_old;
        ELSE
          UPDATE public.messages SET thread_id = v_keep WHERE thread_id = v_old;
          UPDATE public.message_threads SET last_message_at = (
            SELECT max(created_at) FROM public.messages WHERE thread_id = v_keep) WHERE id = v_keep;
          DELETE FROM public.message_threads WHERE id = v_old;
        END IF;
      END IF;
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER contacts_merge_phase3 AFTER UPDATE OF merged_into ON contacts
  FOR EACH ROW EXECUTE FUNCTION app.contacts_merge_phase3();

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['consents', 'email_suppressions', 'email_events', 'templates', 'campaigns',
    'campaign_sends', 'message_threads', 'messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;

-- Consents follow the contact: the contacts policies decide who sees whom.
CREATE POLICY consents_read ON consents FOR SELECT TO app_user
  USING (app.in_org(org_id) AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = consents.contact_id));

CREATE POLICY email_suppressions_read ON email_suppressions FOR SELECT TO app_user USING (app.can_manage(org_id));
-- A bounced address can be tried again once it is fixed; a spam complaint stays.
CREATE POLICY email_suppressions_delete ON email_suppressions FOR DELETE TO app_user
  USING (app.can_manage(org_id) AND reason = 'bounce');
CREATE POLICY email_events_read ON email_events FOR SELECT TO app_user USING (app.can_manage(org_id));

CREATE POLICY templates_manage ON templates FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY campaigns_read ON campaigns FOR SELECT TO app_user USING (app.can_manage(org_id));
CREATE POLICY campaigns_insert ON campaigns FOR INSERT TO app_user
  WITH CHECK (app.can_manage(org_id) AND app.has_module(org_id, 'email_campaigns') AND status = 'draft');
CREATE POLICY campaigns_update ON campaigns FOR UPDATE TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY campaign_sends_read ON campaign_sends FOR SELECT TO app_user USING (app.can_manage(org_id));

CREATE POLICY message_threads_staff_read ON message_threads FOR SELECT TO app_user
  USING (app.can_message_contact(contact_id));
CREATE POLICY message_threads_member_read ON message_threads FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND app.has_module(org_id, 'messaging')
         AND contact_id IN (SELECT app.my_contact_ids(org_id)));
CREATE POLICY messages_read ON messages FOR SELECT TO app_user
  USING (app.in_org(org_id) AND EXISTS (SELECT 1 FROM message_threads t WHERE t.id = messages.thread_id));

------------------------------------------------------------------------------
-- Grants and ownership
------------------------------------------------------------------------------

GRANT SELECT ON consents, email_suppressions, email_events, campaign_sends, message_threads, messages TO app_user;
GRANT DELETE ON email_suppressions TO app_user;
GRANT SELECT, DELETE ON templates TO app_user;
GRANT INSERT (org_id, name, subject, preheader, blocks, created_by) ON templates TO app_user;
GRANT UPDATE (name, subject, preheader, blocks, archived_at) ON templates TO app_user;
GRANT SELECT ON campaigns TO app_user;
GRANT INSERT (org_id, name, template_id, subject, preheader, blocks, audience, scheduled_for, created_by)
  ON campaigns TO app_user;
GRANT UPDATE (name, template_id, subject, preheader, blocks, audience, scheduled_for) ON campaigns TO app_user;
GRANT UPDATE (consent_purpose) ON form_fields TO app_user;
GRANT INSERT (consent_purpose) ON form_fields TO app_user;

GRANT SELECT ON public.consents, public.email_suppressions, public.campaigns, public.campaign_sends,
  public.message_threads, public.messages, public.templates, public.email_events
  TO app_definer;
GRANT INSERT ON public.consents, public.email_suppressions, public.email_events, public.campaign_sends,
  public.message_threads, public.messages
  TO app_definer;
GRANT UPDATE ON public.consents, public.email_suppressions, public.campaigns, public.campaign_sends,
  public.message_threads, public.messages
  TO app_definer;
GRANT DELETE ON public.message_threads TO app_definer;
GRANT SELECT ON public.form_fields, public.saved_segments, public.contact_tags TO app_definer;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.consent_status(uuid, text, text)', 'app.record_consent(uuid, text, text, text, text)',
    'app.copy_consents()', 'app.org_limit(uuid, text)', 'app.campaigns_in_month(uuid, timestamptz, uuid)',
    'app.set_email_settings(uuid, text, text, text)', 'app.audience_contacts(uuid, jsonb)',
    'app.campaign_skip_reason(uuid)', 'app.audience_summary(uuid, jsonb)', 'app.campaign_for_change(uuid)',
    'app.submit_campaign(uuid)', 'app.approve_campaign(uuid)', 'app.return_campaign(uuid, text)',
    'app.cancel_campaign(uuid)', 'app.start_campaign(uuid)', 'app.campaign_for_job(uuid)',
    'app.claim_campaign_sends(uuid, integer)', 'app.record_campaign_send(uuid, text, text)',
    'app.finish_campaign(uuid)', 'app.campaign_results(uuid)', 'app.unsubscribe_info(text)',
    'app.unsubscribe(text)', 'app.public_newsletter(text)',
    'app.newsletter_signup(text, text, text, text)', 'app.newsletter_confirm(text)',
    'app.can_message_contact(uuid)', 'app.thread_for(uuid, uuid)', 'app.message_json(uuid)',
    'app.send_message(uuid, text, text, text)', 'app.portal_send_message(text)', 'app.mark_thread_read(uuid)',
    'app.message_for_job(uuid)', 'app.record_message_send(uuid, text, text)',
    'app.receive_email(text, text, text, text, text)',
    'app.apply_email_event(text, text, text, text, timestamptz, text, boolean)',
    'app.contacts_merge_phase3()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.newsletter_wording(public.organizations), app.campaigns_before_update()
  TO app_definer, app_user;

-- Only what the API calls directly (and what policies call).
GRANT EXECUTE ON FUNCTION
  app.record_consent(uuid, text, text, text, text), app.set_email_settings(uuid, text, text, text), app.audience_summary(uuid, jsonb),
  app.submit_campaign(uuid), app.approve_campaign(uuid), app.return_campaign(uuid, text),
  app.cancel_campaign(uuid), app.start_campaign(uuid), app.campaign_for_job(uuid),
  app.claim_campaign_sends(uuid, integer), app.record_campaign_send(uuid, text, text),
  app.finish_campaign(uuid), app.campaign_results(uuid), app.unsubscribe_info(text), app.unsubscribe(text),
  app.public_newsletter(text), app.newsletter_signup(text, text, text, text), app.newsletter_confirm(text),
  app.can_message_contact(uuid), app.send_message(uuid, text, text, text),
  app.portal_send_message(text), app.mark_thread_read(uuid), app.message_for_job(uuid),
  app.record_message_send(uuid, text, text), app.receive_email(text, text, text, text, text),
  app.apply_email_event(text, text, text, text, timestamptz, text, boolean)
  TO app_user;
