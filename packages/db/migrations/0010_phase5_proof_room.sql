-- Phase 5: The Proof Room.
--
-- The evidence vault holds what an organization can prove: outcomes, figures,
-- documents, licenses, insurance, testimonials, case studies and photos. Some
-- figures count themselves from platform activity (cases resolved, people
-- served, attendance, appointments kept); each keeps a sentence saying how it
-- was counted and stays editable. Applications group a funder's or buyer's
-- checklist (requirements, matched against the vault) and its questions
-- (responses). A response is a list of statements, and every statement cites
-- vault items; nothing leaves draft until an owner or manager approves it.
-- Portfolios gather evidence for a purpose and export as a PDF. The credit
-- tracker keeps the D-U-N-S number, bureau file status, scores the client
-- enters, and tradelines. No credit pulls, and no account or card numbers.
--
-- Who: the studio, owners and managers edit; staff view; nobody else sees it.

------------------------------------------------------------------------------
-- Helpers and vocabulary
------------------------------------------------------------------------------

CREATE FUNCTION app.proof_editor(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.acts_as(p_org, '{owner,manager}') OR (app.in_org(p_org) AND app.is_studio_admin()) $$;

CREATE FUNCTION app.proof_viewer(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.proof_editor(p_org) OR app.acts_as(p_org, '{staff}') $$;

CREATE FUNCTION app.is_evidence_kind(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p IN ('outcome', 'metric', 'document', 'certification', 'license', 'insurance',
                     'testimonial', 'case_study', 'photo') $$;

CREATE FUNCTION app.is_auto_metric(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p IN ('cases_resolved', 'people_served', 'event_attendance', 'appointments_kept') $$;

-- Free text that looks like a card or account number (a run of 9+ digits,
-- spaces and dashes allowed between them). Such numbers never belong here.
CREATE FUNCTION app.has_account_number(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT coalesce(p, '') ~ '\d([ -]?\d){12,}' $$;

------------------------------------------------------------------------------
-- Evidence vault
------------------------------------------------------------------------------

-- files has no (org_id, id) key yet; evidence points at files within its organization.
ALTER TABLE files ADD CONSTRAINT files_org_id_key UNIQUE (org_id, id);

CREATE TABLE evidence_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  kind          text NOT NULL CHECK (app.is_evidence_kind(kind)),
  title         text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description   text NOT NULL DEFAULT '' CHECK (length(description) <= 5000),
  -- A figure, like 412 (people) or 87 (percent).
  value         numeric CHECK (value IS NULL OR abs(value) < 1e12),
  unit          text NOT NULL DEFAULT '' CHECK (length(unit) <= 40),
  occurred_on   date,
  period_start  date,
  period_end    date,
  source        text NOT NULL DEFAULT '' CHECK (length(source) <= 300),
  program       text NOT NULL DEFAULT '' CHECK (length(program) <= 120),
  verified      boolean NOT NULL DEFAULT false,
  verified_by   uuid REFERENCES users(id),
  verified_at   timestamptz,
  expires_on    date,
  file_id       uuid,
  -- Figures that count themselves from platform activity.
  auto_metric   text CHECK (auto_metric IS NULL OR app.is_auto_metric(auto_metric)),
  auto_value    numeric,
  auto_source   text NOT NULL DEFAULT '' CHECK (length(auto_source) <= 600),
  value_edited  boolean NOT NULL DEFAULT false,
  refreshed_at  timestamptz,
  expiry_warned_on date,
  expired_noted_on date,
  archived_at   timestamptz,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, file_id) REFERENCES files (org_id, id),
  CHECK (period_end IS NULL OR period_start IS NULL OR period_end >= period_start),
  CHECK (auto_metric IS NULL OR (period_start IS NOT NULL AND period_end IS NOT NULL)),
  CHECK (NOT app.has_account_number(description) AND NOT app.has_account_number(title)
         AND NOT app.has_account_number(source))
);
CREATE INDEX evidence_items_org ON evidence_items (org_id, kind) WHERE archived_at IS NULL;
CREATE INDEX evidence_items_expiry ON evidence_items (expires_on) WHERE expires_on IS NOT NULL AND archived_at IS NULL;
CREATE TRIGGER evidence_items_touch BEFORE UPDATE ON evidence_items FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Ties evidence to what it is evidence of. For a figure that counts itself,
-- the links choose what is counted (only these pipelines, events or services).
CREATE TABLE evidence_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  evidence_id  uuid NOT NULL,
  target_type  text NOT NULL CHECK (target_type IN ('pipeline', 'event', 'service', 'form')),
  target_id    uuid NOT NULL,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, evidence_id) REFERENCES evidence_items (org_id, id) ON DELETE CASCADE,
  UNIQUE (evidence_id, target_type, target_id)
);
CREATE INDEX evidence_links_target ON evidence_links (org_id, target_type, target_id);

CREATE FUNCTION app.evidence_links_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE ok boolean;
  BEGIN
    ok := CASE NEW.target_type
      WHEN 'pipeline' THEN EXISTS (SELECT 1 FROM public.pipelines WHERE id = NEW.target_id AND org_id = NEW.org_id)
      WHEN 'event' THEN EXISTS (SELECT 1 FROM public.events WHERE id = NEW.target_id AND org_id = NEW.org_id)
      WHEN 'service' THEN EXISTS (SELECT 1 FROM public.services WHERE id = NEW.target_id AND org_id = NEW.org_id)
      WHEN 'form' THEN EXISTS (SELECT 1 FROM public.forms WHERE id = NEW.target_id AND org_id = NEW.org_id)
      ELSE false END;
    IF NOT ok THEN
      RAISE EXCEPTION 'link_target_not_found' USING ERRCODE = 'PB422';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER evidence_links_guard BEFORE INSERT OR UPDATE ON evidence_links
  FOR EACH ROW EXECUTE FUNCTION app.evidence_links_guard();

-- Keeps who verified an item, and marks a counted figure as edited by hand.
CREATE FUNCTION app.evidence_items_before() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NEW.verified AND (TG_OP = 'INSERT' OR NOT OLD.verified) THEN
      NEW.verified_by := app.me();
      NEW.verified_at := now();
    ELSIF NOT NEW.verified THEN
      NEW.verified_by := NULL;
      NEW.verified_at := NULL;
    END IF;
    IF NEW.auto_metric IS NOT NULL AND NEW.auto_value IS NOT NULL THEN
      NEW.value_edited := NEW.value IS DISTINCT FROM NEW.auto_value;
    ELSIF NEW.auto_metric IS NULL THEN
      NEW.value_edited := false;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.expires_on IS DISTINCT FROM OLD.expires_on THEN
      NEW.expiry_warned_on := NULL;
      NEW.expired_noted_on := NULL;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER evidence_items_before BEFORE INSERT OR UPDATE ON evidence_items
  FOR EACH ROW EXECUTE FUNCTION app.evidence_items_before();

-- Counts one figure from platform activity, within its period and its links,
-- and says in a sentence how it was counted. Only counts leave this function.
CREATE FUNCTION app.count_evidence(p_item uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    e public.evidence_items%ROWTYPE;
    v_from timestamptz; v_to timestamptz;
    v_pipes uuid[]; v_events uuid[]; v_services uuid[];
    v_any boolean;
    n bigint;
    v_where text;
    v_period text;
  BEGIN
    SELECT * INTO e FROM public.evidence_items WHERE id = p_item;
    IF NOT FOUND OR e.auto_metric IS NULL THEN RETURN NULL; END IF;
    v_from := (e.period_start::timestamp AT TIME ZONE 'America/Chicago');
    v_to := ((e.period_end + 1)::timestamp AT TIME ZONE 'America/Chicago');
    SELECT array_agg(target_id) FILTER (WHERE target_type = 'pipeline'),
           array_agg(target_id) FILTER (WHERE target_type = 'event'),
           array_agg(target_id) FILTER (WHERE target_type = 'service'),
           count(*) > 0
      INTO v_pipes, v_events, v_services, v_any
      FROM public.evidence_links WHERE evidence_id = e.id;
    v_period := to_char(e.period_start, 'FMMon FMDD, YYYY') || ' and ' || to_char(e.period_end, 'FMMon FMDD, YYYY');

    IF e.auto_metric = 'cases_resolved' THEN
      SELECT count(*) INTO n FROM public.items i JOIN public.stages s ON s.id = i.stage_id
      WHERE i.org_id = e.org_id AND i.archived_at IS NULL AND s.category IN ('won', 'closed')
        AND i.closed_at >= v_from AND i.closed_at < v_to
        AND (v_pipes IS NULL OR i.pipeline_id = ANY (v_pipes));
      v_where := CASE WHEN v_pipes IS NULL THEN 'all pipelines'
        ELSE (SELECT string_agg(name, ', ' ORDER BY name) FROM public.pipelines WHERE id = ANY (v_pipes)) END;
      RETURN jsonb_build_object('value', n, 'source', format(
        'Counted from %s %s closed as resolved or won in %s between %s.', n,
        CASE WHEN n = 1 THEN 'case' ELSE 'cases' END, v_where, v_period));

    ELSIF e.auto_metric = 'event_attendance' THEN
      SELECT count(*) INTO n FROM public.event_participants p JOIN public.events ev ON ev.id = p.event_id
      WHERE p.org_id = e.org_id AND p.status = 'confirmed' AND p.checked_in_at IS NOT NULL
        AND ev.starts_at >= v_from AND ev.starts_at < v_to
        AND (v_events IS NULL OR ev.id = ANY (v_events));
      v_where := CASE WHEN v_events IS NULL THEN 'all events'
        ELSE (SELECT string_agg(title, ', ' ORDER BY title) FROM public.events WHERE id = ANY (v_events)) END;
      RETURN jsonb_build_object('value', n, 'source', format(
        'Counted from %s check-ins at %s between %s.', n, v_where, v_period));

    ELSIF e.auto_metric = 'appointments_kept' THEN
      SELECT count(*) INTO n FROM public.appointments a
      WHERE a.org_id = e.org_id AND a.status = 'completed'
        AND a.starts_at >= v_from AND a.starts_at < v_to
        AND (v_services IS NULL OR a.service_id = ANY (v_services));
      v_where := CASE WHEN v_services IS NULL THEN 'all services'
        ELSE (SELECT string_agg(name, ', ' ORDER BY name) FROM public.services WHERE id = ANY (v_services)) END;
      RETURN jsonb_build_object('value', n, 'source', format(
        'Counted from %s %s marked completed for %s between %s.', n,
        CASE WHEN n = 1 THEN 'appointment' ELSE 'appointments' END, v_where, v_period));

    ELSE -- people_served: different people helped, across cases, events and appointments.
      SELECT count(DISTINCT c) INTO n FROM (
        SELECT i.contact_id AS c FROM public.items i JOIN public.stages s ON s.id = i.stage_id
        WHERE i.org_id = e.org_id AND i.archived_at IS NULL AND i.contact_id IS NOT NULL
          AND s.category IN ('won', 'closed') AND i.closed_at >= v_from AND i.closed_at < v_to
          AND (CASE WHEN v_any THEN i.pipeline_id = ANY (coalesce(v_pipes, '{}')) ELSE true END)
        UNION ALL
        SELECT p.contact_id FROM public.event_participants p JOIN public.events ev ON ev.id = p.event_id
        WHERE p.org_id = e.org_id AND p.status = 'confirmed' AND p.checked_in_at IS NOT NULL
          AND ev.starts_at >= v_from AND ev.starts_at < v_to
          AND (CASE WHEN v_any THEN ev.id = ANY (coalesce(v_events, '{}')) ELSE true END)
        UNION ALL
        SELECT a.contact_id FROM public.appointments a
        WHERE a.org_id = e.org_id AND a.status = 'completed' AND a.starts_at >= v_from AND a.starts_at < v_to
          AND (CASE WHEN v_any THEN a.service_id = ANY (coalesce(v_services, '{}')) ELSE true END)
      ) x;
      v_where := CASE WHEN NOT v_any THEN 'resolved cases, event check-ins and completed appointments'
        ELSE concat_ws('; ',
          (SELECT 'cases in ' || string_agg(name, ', ' ORDER BY name) FROM public.pipelines WHERE id = ANY (v_pipes)),
          (SELECT 'check-ins at ' || string_agg(title, ', ' ORDER BY title) FROM public.events WHERE id = ANY (v_events)),
          (SELECT 'appointments for ' || string_agg(name, ', ' ORDER BY name) FROM public.services WHERE id = ANY (v_services)))
        END;
      RETURN jsonb_build_object('value', n, 'source', format(
        'Counted from %s different %s across %s between %s. Each person counts once.', n,
        CASE WHEN n = 1 THEN 'person' ELSE 'people' END, v_where, v_period));
    END IF;
  END
  $$;

-- Recounts figures: one item (an editor, in context) or every item in an
-- organization (the worker). A figure edited by hand keeps its value; its
-- count and how-it-was-counted still update so the difference shows.
CREATE FUNCTION app.refresh_evidence(p_org uuid, p_item uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r record; c jsonb; n integer := 0;
  BEGIN
    IF current_setting('app.job_worker', true) = 'on' THEN
      NULL;
    ELSIF NOT app.proof_editor(p_org) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    FOR r IN SELECT id, value_edited FROM public.evidence_items
             WHERE org_id = p_org AND auto_metric IS NOT NULL AND archived_at IS NULL
               AND (p_item IS NULL OR id = p_item) LOOP
      c := app.count_evidence(r.id);
      UPDATE public.evidence_items SET
        auto_value = (c ->> 'value')::numeric,
        auto_source = c ->> 'source',
        value = CASE WHEN r.value_edited THEN value ELSE (c ->> 'value')::numeric END,
        refreshed_at = now()
      WHERE id = r.id;
      n := n + 1;
    END LOOP;
    RETURN n;
  END
  $$;

-- Puts a hand-edited figure back to its count.
CREATE FUNCTION app.reset_evidence_value(p_item uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_org uuid;
  BEGIN
    SELECT org_id INTO v_org FROM public.evidence_items WHERE id = p_item AND auto_metric IS NOT NULL;
    IF v_org IS NULL OR NOT app.proof_editor(v_org) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    UPDATE public.evidence_items SET value = auto_value WHERE id = p_item AND auto_value IS NOT NULL;
    PERFORM app.refresh_evidence(v_org, p_item);
  END
  $$;

-- Worker: once a day per organization, recount figures and find licenses and
-- insurance expiring within 30 days (or expired). Returns what to tell people
-- and marks it told, so each warning goes out once.
CREATE FUNCTION app.enqueue_proof_room_daily() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE o record; n integer := 0; v_key text;
  BEGIN
    PERFORM app.require_worker();
    FOR o IN SELECT DISTINCT org_id FROM public.evidence_items WHERE archived_at IS NULL LOOP
      v_key := 'proof-daily:' || o.org_id || ':' || (now() AT TIME ZONE 'America/Chicago')::date;
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.jobs WHERE dedupe_key = v_key);
      PERFORM app.enqueue_job('proof.daily', o.org_id, jsonb_build_object('orgId', o.org_id), now(), v_key);
      n := n + 1;
    END LOOP;
    RETURN n;
  END
  $$;

CREATE FUNCTION app.proof_room_daily(p_org uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
    v_soon jsonb; v_expired jsonb; v_people jsonb;
  BEGIN
    PERFORM app.require_worker();
    PERFORM app.refresh_evidence(p_org, NULL);
    WITH s AS (
      UPDATE public.evidence_items SET expiry_warned_on = v_today
      WHERE org_id = p_org AND archived_at IS NULL AND expires_on IS NOT NULL
        AND expires_on >= v_today AND expires_on <= v_today + 30 AND expiry_warned_on IS NULL
      RETURNING title, kind, expires_on)
    SELECT coalesce(jsonb_agg(jsonb_build_object('title', title, 'kind', kind, 'expiresOn', expires_on)
                              ORDER BY expires_on), '[]') INTO v_soon FROM s;
    WITH x AS (
      UPDATE public.evidence_items SET expired_noted_on = v_today
      WHERE org_id = p_org AND archived_at IS NULL AND expires_on IS NOT NULL
        AND expires_on < v_today AND expired_noted_on IS NULL
      RETURNING title, kind, expires_on)
    SELECT coalesce(jsonb_agg(jsonb_build_object('title', title, 'kind', kind, 'expiresOn', expires_on)
                              ORDER BY expires_on), '[]') INTO v_expired FROM x;
    IF v_soon = '[]' AND v_expired = '[]' THEN
      RETURN jsonb_build_object('soon', v_soon, 'expired', v_expired, 'people', '[]'::jsonb);
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('email', u.email, 'name', u.name)), '[]') INTO v_people
    FROM public.memberships m JOIN public.users u ON u.id = m.user_id
    WHERE m.org_id = p_org AND m.status = 'active' AND m.role IN ('owner', 'manager');
    RETURN jsonb_build_object(
      'org', (SELECT jsonb_build_object('id', id, 'name', name, 'slug', slug) FROM public.organizations WHERE id = p_org),
      'soon', v_soon, 'expired', v_expired, 'people', v_people);
  END
  $$;

------------------------------------------------------------------------------
-- Applications, requirements and responses
------------------------------------------------------------------------------

CREATE TABLE applications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  funder      text NOT NULL DEFAULT '' CHECK (length(funder) <= 200),
  kind        text NOT NULL DEFAULT 'grant' CHECK (kind IN ('grant', 'bid', 'other')),
  due_on      date,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted', 'awarded', 'declined', 'withdrawn')),
  notes       text NOT NULL DEFAULT '' CHECK (length(notes) <= 5000),
  service_request_id uuid,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, service_request_id) REFERENCES service_requests (org_id, id)
);
CREATE INDEX applications_org ON applications (org_id, status);
CREATE TRIGGER applications_touch BEFORE UPDATE ON applications FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- A uuid[] of evidence must all be live items in the same organization.
CREATE FUNCTION app.evidence_ids_ok(p_org uuid, p_ids uuid[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(cardinality(p_ids), 0) <= 20
       AND NOT EXISTS (
         SELECT 1 FROM unnest(coalesce(p_ids, '{}')) x(id)
         WHERE NOT EXISTS (SELECT 1 FROM public.evidence_items e
                           WHERE e.id = x.id AND e.org_id = p_org AND e.archived_at IS NULL))
  $$;

-- One line of the funder's or buyer's checklist, and the vault items that meet it.
CREATE TABLE requirements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  application_id uuid NOT NULL,
  position       integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  text           text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 1000),
  evidence_ids   uuid[] NOT NULL DEFAULT '{}',
  not_applicable boolean NOT NULL DEFAULT false,
  note           text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, application_id) REFERENCES applications (org_id, id) ON DELETE CASCADE
);
CREATE INDEX requirements_app ON requirements (application_id, position);
CREATE TRIGGER requirements_touch BEFORE UPDATE ON requirements FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- An application question and its answer. The answer is a list of statements,
-- [{text, evidenceIds}], and every statement must cite the vault to be approved.
CREATE FUNCTION app.valid_statements(p jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT jsonb_typeof(p) = 'array'
       AND jsonb_array_length(p) <= 40
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(p) s
         WHERE jsonb_typeof(s) <> 'object'
            OR length(btrim(coalesce(s ->> 'text', ''))) NOT BETWEEN 1 AND 2000
            OR jsonb_typeof(s -> 'evidenceIds') IS DISTINCT FROM 'array'
            OR jsonb_array_length(s -> 'evidenceIds') > 8
            OR EXISTS (SELECT 1 FROM jsonb_array_elements(s -> 'evidenceIds') i
                       WHERE jsonb_typeof(i) <> 'string'
                          OR i #>> '{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
  $$;

CREATE FUNCTION app.statement_evidence_ids(p jsonb) RETURNS uuid[]
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT coalesce(array_agg(DISTINCT (i #>> '{}')::uuid), '{}')
    FROM jsonb_array_elements(coalesce(p, '[]')) s, jsonb_array_elements(s -> 'evidenceIds') i
  $$;

CREATE TABLE responses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  application_id uuid NOT NULL,
  position       integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  question       text NOT NULL CHECK (length(btrim(question)) BETWEEN 1 AND 2000),
  word_limit     integer CHECK (word_limit IS NULL OR word_limit BETWEEN 10 AND 5000),
  statements     jsonb NOT NULL DEFAULT '[]' CHECK (app.valid_statements(statements)),
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  mode           text CHECK (mode IS NULL OR mode IN ('guide', 'assist', 'handle')),
  drafted_by     text CHECK (drafted_by IS NULL OR drafted_by IN ('ai', 'person', 'studio')),
  model          text CHECK (length(model) <= 100),
  draft_note     text NOT NULL DEFAULT '' CHECK (length(draft_note) <= 1000),
  approved_by    uuid REFERENCES users(id),
  approved_at    timestamptz,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, application_id) REFERENCES applications (org_id, id) ON DELETE CASCADE,
  CHECK ((status = 'approved') = (approved_at IS NOT NULL))
);
CREATE INDEX responses_app ON responses (application_id, position);
CREATE TRIGGER responses_touch BEFORE UPDATE ON responses FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Cited evidence must be the organization's own. Changing the question or the
-- answer of an approved response sends it back to draft.
CREATE FUNCTION app.responses_before() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT app.evidence_ids_ok(NEW.org_id, app.statement_evidence_ids(NEW.statements)) THEN
      RAISE EXCEPTION 'unknown_evidence' USING ERRCODE = 'PB422';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'approved' AND NEW.status = 'approved'
       AND (NEW.statements IS DISTINCT FROM OLD.statements OR NEW.question IS DISTINCT FROM OLD.question
            OR NEW.word_limit IS DISTINCT FROM OLD.word_limit) THEN
      NEW.status := 'draft';
      NEW.approved_by := NULL;
      NEW.approved_at := NULL;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.statements IS DISTINCT FROM OLD.statements
       AND current_setting('app.job_worker', true) IS DISTINCT FROM 'on' THEN
      NEW.drafted_by := CASE WHEN app.is_studio_admin() THEN 'studio' ELSE 'person' END;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER responses_before BEFORE INSERT OR UPDATE ON responses
  FOR EACH ROW EXECUTE FUNCTION app.responses_before();

CREATE FUNCTION app.requirements_before() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT app.evidence_ids_ok(NEW.org_id, NEW.evidence_ids) THEN
      RAISE EXCEPTION 'unknown_evidence' USING ERRCODE = 'PB422';
    END IF;
    NEW.evidence_ids := ARRAY(SELECT DISTINCT unnest(NEW.evidence_ids));
    RETURN NEW;
  END
  $$;
CREATE TRIGGER requirements_before BEFORE INSERT OR UPDATE ON requirements
  FOR EACH ROW EXECUTE FUNCTION app.requirements_before();

-- Suggests vault items for a requirement or question, best match first.
CREATE FUNCTION app.match_evidence(p_org uuid, p_text text, p_limit integer DEFAULT 5)
  RETURNS TABLE (evidence_id uuid, rank real)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    WITH q AS (
      SELECT to_tsquery('english', string_agg(lexeme, ' | ')) AS q
      FROM unnest(to_tsvector('english', coalesce(p_text, ''))) )
    SELECT e.id, ts_rank(
             setweight(to_tsvector('english', e.title), 'A')
          || setweight(to_tsvector('english', replace(e.kind, '_', ' ') || ' ' || e.program), 'B')
          || setweight(to_tsvector('english', e.description || ' ' || e.unit), 'C'), q.q) AS r
    FROM public.evidence_items e, q
    WHERE app.proof_viewer(p_org) AND e.org_id = p_org AND e.archived_at IS NULL AND q.q IS NOT NULL
      AND (setweight(to_tsvector('english', e.title), 'A')
          || to_tsvector('english', replace(e.kind, '_', ' ') || ' ' || e.program || ' ' || e.description || ' ' || e.unit)) @@ q.q
    ORDER BY r DESC, e.created_at
    LIMIT greatest(1, least(p_limit, 20))
  $$;

-- Approves answers. Every statement must cite at least one live vault item.
CREATE FUNCTION app.approve_response(p_response uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.responses%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.responses WHERE id = p_response FOR UPDATE;
    IF NOT FOUND OR NOT app.acts_as(r.org_id, '{owner,manager}') THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF r.status = 'approved' THEN RAISE EXCEPTION 'answer_approved' USING ERRCODE = 'PB409'; END IF;
    IF jsonb_array_length(r.statements) = 0 THEN
      RAISE EXCEPTION 'empty_answer' USING ERRCODE = 'PB422';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(r.statements) s WHERE jsonb_array_length(s -> 'evidenceIds') = 0) THEN
      RAISE EXCEPTION 'uncited_statement' USING ERRCODE = 'PB422';
    END IF;
    IF NOT app.evidence_ids_ok(r.org_id, app.statement_evidence_ids(r.statements)) THEN
      RAISE EXCEPTION 'unknown_evidence' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.responses SET status = 'approved', approved_by = app.me(), approved_at = now() WHERE id = r.id;
    PERFORM app.write_audit(r.org_id, 'response.approved', 'responses', r.id::text, NULL,
      jsonb_build_object('application_id', r.application_id,
                         'evidence_ids', to_jsonb(app.statement_evidence_ids(r.statements))));
  END
  $$;

CREATE FUNCTION app.reopen_response(p_response uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.responses%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.responses WHERE id = p_response FOR UPDATE;
    IF NOT FOUND OR NOT app.proof_editor(r.org_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    UPDATE public.responses SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = r.id;
  END
  $$;

-- Assist me: queue a draft of one answer from the vault.
CREATE FUNCTION app.request_response_draft(p_response uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.responses%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.responses WHERE id = p_response FOR UPDATE;
    IF NOT FOUND OR NOT app.proof_editor(r.org_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF r.status = 'approved' THEN RAISE EXCEPTION 'answer_approved' USING ERRCODE = 'PB409'; END IF;
    IF NOT app.hit_rate_limit('response-draft:' || r.org_id, 60, 86400) THEN
      RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'PB429';
    END IF;
    UPDATE public.responses SET mode = 'assist', draft_note = '' WHERE id = r.id;
    PERFORM app.enqueue_job('response.draft', r.org_id, jsonb_build_object('responseId', r.id), now(),
      'response:' || r.id);
  END
  $$;

CREATE FUNCTION app.response_draft_state(p_response uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM public.responses r WHERE r.id = p_response AND app.proof_viewer(r.org_id))
      THEN NULL ELSE jsonb_build_object(
      'pending', EXISTS (SELECT 1 FROM public.jobs j WHERE j.kind = 'response.draft'
                           AND j.dedupe_key = 'response:' || p_response
                           AND j.done_at IS NULL AND j.failed_at IS NULL),
      'lastError', (SELECT j.last_error FROM public.jobs j WHERE j.kind = 'response.draft'
                      AND j.dedupe_key = 'response:' || p_response ORDER BY j.id DESC LIMIT 1))
    END
  $$;

-- Worker: the question and the organization's vault. Nothing else: no
-- contacts, cases, notes or files leave the platform for a draft.
CREATE FUNCTION app.response_inputs(p_response uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.responses%ROWTYPE; a public.applications%ROWTYPE; o public.organizations%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO r FROM public.responses WHERE id = p_response;
    IF NOT FOUND OR r.status <> 'draft' THEN RETURN NULL; END IF;
    SELECT * INTO a FROM public.applications WHERE id = r.application_id;
    SELECT * INTO o FROM public.organizations WHERE id = r.org_id;
    RETURN jsonb_build_object(
      'responseId', r.id,
      'question', r.question,
      'wordLimit', r.word_limit,
      'application', jsonb_build_object('title', a.title, 'funder', a.funder, 'kind', a.kind),
      'organization', jsonb_build_object('name', o.name, 'type', o.type),
      'evidence', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', e.id, 'kind', e.kind, 'title', e.title, 'description', e.description,
          'value', e.value, 'unit', e.unit, 'occurredOn', e.occurred_on,
          'periodStart', e.period_start, 'periodEnd', e.period_end,
          'source', CASE WHEN e.auto_metric IS NOT NULL AND NOT e.value_edited THEN e.auto_source ELSE e.source END,
          'program', e.program, 'verified', e.verified, 'expiresOn', e.expires_on) ORDER BY e.created_at)
        FROM public.evidence_items e
        WHERE e.org_id = r.org_id AND e.archived_at IS NULL
          AND (e.expires_on IS NULL OR e.expires_on >= (now() AT TIME ZONE 'America/Chicago')::date)), '[]'));
  END
  $$;

-- Worker: saves a drafted answer, if nobody approved it meanwhile. With no
-- statements (the draft found nothing it could back up), only the note is saved.
CREATE FUNCTION app.save_response_draft(p_response uuid, p_statements jsonb, p_model text, p_note text)
  RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.responses SET
      statements = coalesce(p_statements, statements),
      drafted_by = CASE WHEN p_statements IS NULL THEN drafted_by ELSE 'ai' END,
      model = CASE WHEN p_statements IS NULL THEN model ELSE left(p_model, 100) END,
      draft_note = left(coalesce(p_note, ''), 1000)
    WHERE id = p_response AND status = 'draft';
    RETURN FOUND;
  END
  $$;

-- Handle it for me: the studio writes this application's answers. Managed
-- plans include one a quarter; past that the studio scopes the extra time.
CREATE FUNCTION app.handle_application(p_application uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE a public.applications%ROWTYPE; v_sr uuid; v_used integer; v_included boolean;
  BEGIN
    SELECT * INTO a FROM public.applications WHERE id = p_application FOR UPDATE;
    IF NOT FOUND OR NOT app.acts_as(a.org_id, '{owner,manager}') THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF NOT app.has_module(a.org_id, 'grant_responses') THEN
      RAISE EXCEPTION 'module_off' USING ERRCODE = 'PB403';
    END IF;
    IF a.service_request_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.service_requests WHERE id = a.service_request_id
                   AND status NOT IN ('declined', 'cancelled')) THEN
      RAISE EXCEPTION 'already_requested' USING ERRCODE = 'PB409';
    END IF;
    SELECT count(*) INTO v_used FROM public.applications x JOIN public.service_requests s ON s.id = x.service_request_id
    WHERE x.org_id = a.org_id AND s.status NOT IN ('declined', 'cancelled')
      AND s.created_at >= date_trunc('quarter', now() AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago';
    v_included := v_used = 0;
    INSERT INTO public.service_requests (org_id, title, details, requested_by)
    VALUES (a.org_id, left('Write our answers: ' || a.title, 200),
            left(concat_ws(E'\n\n',
              CASE WHEN a.funder <> '' THEN 'For: ' || a.funder END,
              CASE WHEN a.due_on IS NOT NULL THEN 'Due: ' || to_char(a.due_on, 'FMMonth FMDD, YYYY') END,
              (SELECT count(*) || ' questions' FROM public.responses WHERE application_id = a.id),
              CASE WHEN v_included THEN 'This is the grant or bid response included in our plan this quarter.'
                   ELSE 'We have already used this quarter''s included response; please scope the extra time.' END),
              5000), app.me())
    RETURNING id INTO v_sr;
    UPDATE public.applications SET service_request_id = v_sr WHERE id = a.id;
    UPDATE public.responses SET mode = 'handle' WHERE application_id = a.id AND status = 'draft';
    PERFORM app.write_audit(a.org_id, 'application.handed_to_studio', 'applications', a.id::text, NULL,
      jsonb_build_object('service_request_id', v_sr, 'included', v_included));
    RETURN jsonb_build_object('serviceRequestId', v_sr, 'included', v_included);
  END
  $$;

------------------------------------------------------------------------------
-- Portfolios
------------------------------------------------------------------------------

CREATE TABLE portfolios (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  purpose     text NOT NULL DEFAULT 'funding' CHECK (purpose IN ('funding', 'capability', 'bid', 'other')),
  audience    text NOT NULL DEFAULT '' CHECK (length(audience) <= 200),
  summary     text NOT NULL DEFAULT '' CHECK (length(summary) <= 3000),
  archived_at timestamptz,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);
CREATE TRIGGER portfolios_touch BEFORE UPDATE ON portfolios FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE portfolio_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  portfolio_id uuid NOT NULL,
  evidence_id  uuid NOT NULL,
  position     integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, portfolio_id) REFERENCES portfolios (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, evidence_id) REFERENCES evidence_items (org_id, id),
  UNIQUE (portfolio_id, evidence_id)
);
CREATE INDEX portfolio_items_portfolio ON portfolio_items (portfolio_id, position);

-- Records a PDF export (the API builds the file).
CREATE FUNCTION app.record_portfolio_export(p_portfolio uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_org uuid;
  BEGIN
    SELECT org_id INTO v_org FROM public.portfolios WHERE id = p_portfolio;
    IF v_org IS NULL OR NOT app.proof_viewer(v_org) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    PERFORM app.write_audit(v_org, 'portfolio.exported', 'portfolios', p_portfolio::text, NULL, '{}'::jsonb);
  END
  $$;

------------------------------------------------------------------------------
-- Business credit tracker
------------------------------------------------------------------------------

CREATE TABLE credit_profiles (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL UNIQUE REFERENCES organizations(id),
  duns_number       text CHECK (duns_number IS NULL OR duns_number ~ '^[0-9]{9}$'),
  duns_status       text NOT NULL DEFAULT 'none' CHECK (duns_status IN ('none', 'applied', 'assigned')),
  dnb_file          text NOT NULL DEFAULT 'unknown' CHECK (dnb_file IN ('unknown', 'none', 'open')),
  experian_file     text NOT NULL DEFAULT 'unknown' CHECK (experian_file IN ('unknown', 'none', 'open')),
  equifax_file      text NOT NULL DEFAULT 'unknown' CHECK (equifax_file IN ('unknown', 'none', 'open')),
  -- Scores the client reads off their own reports and types in. We never pull them.
  paydex            integer CHECK (paydex BETWEEN 0 AND 100),
  paydex_on         date,
  intelliscore      integer CHECK (intelliscore BETWEEN 0 AND 100),
  intelliscore_on   date,
  equifax_score     integer CHECK (equifax_score BETWEEN 101 AND 992),
  equifax_score_on  date,
  last_reviewed_on  date,
  next_review_on    date,
  notes             text NOT NULL DEFAULT '' CHECK (length(notes) <= 3000 AND NOT app.has_account_number(notes)),
  updated_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((duns_number IS NULL) OR duns_status = 'assigned')
);
CREATE TRIGGER credit_profiles_touch BEFORE UPDATE ON credit_profiles FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- An account with a supplier that reports payments to the business bureaus.
CREATE TABLE tradelines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  vendor           text NOT NULL CHECK (length(btrim(vendor)) BETWEEN 1 AND 120 AND NOT app.has_account_number(vendor)),
  kind             text NOT NULL DEFAULT 'net_terms'
                   CHECK (kind IN ('net_terms', 'store_card', 'fleet', 'business_card', 'loan', 'lease', 'other')),
  reports_to       text[] NOT NULL DEFAULT '{}' CHECK (reports_to <@ ARRAY['dnb', 'experian', 'equifax']),
  terms            text NOT NULL DEFAULT '' CHECK (length(terms) <= 60 AND NOT app.has_account_number(terms)),
  credit_limit_cents bigint CHECK (credit_limit_cents >= 0),
  opened_on        date,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('applied', 'open', 'closed')),
  payments_on_time integer NOT NULL DEFAULT 0 CHECK (payments_on_time >= 0),
  payments_late    integer NOT NULL DEFAULT 0 CHECK (payments_late >= 0),
  last_reported_on date,
  notes            text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000 AND NOT app.has_account_number(notes)),
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tradelines_org ON tradelines (org_id, status);
CREATE TRIGGER tradelines_touch BEFORE UPDATE ON tradelines FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Progress toward a D&B score: at least three open tradelines reporting to
-- D&B, from at least two different suppliers. Also the next steps to take.
CREATE FUNCTION app.credit_progress(p_org uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    p public.credit_profiles%ROWTYPE;
    v_lines integer; v_vendors integer; v_late integer;
    v_steps jsonb := '[]';
  BEGIN
    IF NOT app.proof_viewer(p_org) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    SELECT * INTO p FROM public.credit_profiles WHERE org_id = p_org;
    SELECT count(*), count(DISTINCT lower(btrim(vendor))), coalesce(sum(payments_late), 0)
      INTO v_lines, v_vendors, v_late
      FROM public.tradelines WHERE org_id = p_org AND status = 'open' AND 'dnb' = ANY (reports_to);
    IF p.id IS NULL OR p.duns_status = 'none' THEN
      v_steps := v_steps || jsonb_build_array('Get a free D-U-N-S number from Dun & Bradstreet.');
    ELSIF p.duns_status = 'applied' THEN
      v_steps := v_steps || jsonb_build_array('Watch for your D-U-N-S number, then add it here.');
    END IF;
    IF v_lines < 3 THEN
      v_steps := v_steps || jsonb_build_array(format(
        'Open %s more %s with suppliers that report to D&B.', 3 - v_lines,
        CASE WHEN 3 - v_lines = 1 THEN 'account' ELSE 'accounts' END));
    END IF;
    IF v_lines >= 2 AND v_vendors < 2 THEN
      v_steps := v_steps || jsonb_build_array('Add an account with a second supplier; D&B needs at least two.');
    END IF;
    IF v_late > 0 THEN
      v_steps := v_steps || jsonb_build_array('Pay every account on or before its due date; early payments raise a PAYDEX score.');
    END IF;
    IF p.next_review_on IS NULL OR p.next_review_on < (now() AT TIME ZONE 'America/Chicago')::date THEN
      v_steps := v_steps || jsonb_build_array('Check your business credit reports and enter your latest scores.');
    END IF;
    RETURN jsonb_build_object(
      'dnbTradelines', v_lines, 'dnbSuppliers', v_vendors,
      'goalTradelines', 3, 'goalSuppliers', 2,
      'ready', v_lines >= 3 AND v_vendors >= 2,
      'nextSteps', v_steps);
  END
  $$;

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['evidence_items', 'evidence_links', 'applications', 'requirements', 'responses',
                           'portfolios', 'portfolio_items', 'credit_profiles', 'tradelines'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (app.proof_viewer(org_id))',
                   t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO app_user WITH CHECK (app.proof_editor(org_id))',
                   t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO app_user USING (app.proof_editor(org_id)) '
                   'WITH CHECK (app.proof_editor(org_id))', t || '_edit', t);
  END LOOP;
  -- Evidence and applications are archived or closed, never deleted, so what was cited stays.
  FOREACH t IN ARRAY ARRAY['evidence_links', 'requirements', 'responses', 'portfolio_items', 'tradelines',
                           'portfolios'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO app_user USING (app.proof_editor(org_id))',
                   t || '_delete', t);
  END LOOP;
END
$$;

-- An approved answer is deleted only after it is reopened.
CREATE POLICY responses_delete_draft ON responses AS RESTRICTIVE FOR DELETE TO app_user USING (status = 'draft');

------------------------------------------------------------------------------
-- Grants and ownership
------------------------------------------------------------------------------

GRANT SELECT ON evidence_items, evidence_links, applications, requirements, responses, portfolios,
  portfolio_items, credit_profiles, tradelines TO app_user;

GRANT INSERT (org_id, kind, title, description, value, unit, occurred_on, period_start, period_end, source,
              program, verified, expires_on, file_id, auto_metric, created_by) ON evidence_items TO app_user;
GRANT UPDATE (kind, title, description, value, unit, occurred_on, period_start, period_end, source, program,
              verified, expires_on, file_id, archived_at) ON evidence_items TO app_user;
GRANT INSERT (org_id, evidence_id, target_type, target_id, created_by) ON evidence_links TO app_user;
GRANT DELETE ON evidence_links TO app_user;

GRANT INSERT (org_id, title, funder, kind, due_on, status, notes, created_by) ON applications TO app_user;
GRANT UPDATE (title, funder, kind, due_on, status, notes) ON applications TO app_user;
GRANT INSERT (org_id, application_id, position, text, evidence_ids, not_applicable, note) ON requirements TO app_user;
GRANT UPDATE (position, text, evidence_ids, not_applicable, note) ON requirements TO app_user;
GRANT DELETE ON requirements TO app_user;
GRANT INSERT (org_id, application_id, position, question, word_limit, statements, created_by) ON responses TO app_user;
GRANT UPDATE (position, question, word_limit, statements, mode) ON responses TO app_user;
GRANT DELETE ON responses TO app_user;

GRANT INSERT (org_id, title, purpose, audience, summary, created_by) ON portfolios TO app_user;
GRANT UPDATE (title, purpose, audience, summary, archived_at) ON portfolios TO app_user;
GRANT DELETE ON portfolios TO app_user;
GRANT INSERT (org_id, portfolio_id, evidence_id, position, note) ON portfolio_items TO app_user;
GRANT UPDATE (position, note) ON portfolio_items TO app_user;
GRANT DELETE ON portfolio_items TO app_user;

GRANT INSERT (org_id, duns_number, duns_status, dnb_file, experian_file, equifax_file, paydex, paydex_on,
              intelliscore, intelliscore_on, equifax_score, equifax_score_on, last_reviewed_on, next_review_on,
              notes, updated_by) ON credit_profiles TO app_user;
GRANT UPDATE (duns_number, duns_status, dnb_file, experian_file, equifax_file, paydex, paydex_on,
              intelliscore, intelliscore_on, equifax_score, equifax_score_on, last_reviewed_on, next_review_on,
              notes, updated_by) ON credit_profiles TO app_user;
GRANT INSERT (org_id, vendor, kind, reports_to, terms, credit_limit_cents, opened_on, status, payments_on_time,
              payments_late, last_reported_on, notes, created_by) ON tradelines TO app_user;
GRANT UPDATE (vendor, kind, reports_to, terms, credit_limit_cents, opened_on, status, payments_on_time,
              payments_late, last_reported_on, notes) ON tradelines TO app_user;
GRANT DELETE ON tradelines TO app_user;

GRANT SELECT, UPDATE ON public.evidence_items, public.responses, public.applications TO app_definer;
GRANT SELECT ON public.evidence_links, public.requirements, public.portfolios, public.portfolio_items,
  public.credit_profiles, public.tradelines, public.pipelines, public.stages, public.items, public.events,
  public.event_participants, public.appointments, public.services, public.forms, public.memberships,
  public.users, public.organizations, public.jobs, public.service_requests TO app_definer;
GRANT INSERT ON public.service_requests TO app_definer;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.evidence_links_guard()', 'app.count_evidence(uuid)', 'app.refresh_evidence(uuid, uuid)',
    'app.reset_evidence_value(uuid)', 'app.enqueue_proof_room_daily()', 'app.proof_room_daily(uuid)',
    'app.evidence_ids_ok(uuid, uuid[])', 'app.responses_before()', 'app.requirements_before()',
    'app.match_evidence(uuid, text, integer)', 'app.approve_response(uuid)', 'app.reopen_response(uuid)',
    'app.request_response_draft(uuid)', 'app.response_draft_state(uuid)', 'app.response_inputs(uuid)',
    'app.save_response_draft(uuid, jsonb, text, text)', 'app.handle_application(uuid)',
    'app.record_portfolio_export(uuid)', 'app.credit_progress(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.proof_editor(uuid), app.proof_viewer(uuid), app.is_evidence_kind(text),
  app.is_auto_metric(text), app.has_account_number(text), app.valid_statements(jsonb),
  app.statement_evidence_ids(jsonb), app.evidence_items_before(), app.evidence_ids_ok(uuid, uuid[])
  TO app_definer, app_user;

-- Only what the API calls directly.
GRANT EXECUTE ON FUNCTION
  app.refresh_evidence(uuid, uuid), app.reset_evidence_value(uuid), app.enqueue_proof_room_daily(),
  app.proof_room_daily(uuid), app.match_evidence(uuid, text, integer), app.approve_response(uuid),
  app.reopen_response(uuid), app.request_response_draft(uuid), app.response_draft_state(uuid),
  app.response_inputs(uuid), app.save_response_draft(uuid, jsonb, text, text), app.handle_application(uuid),
  app.record_portfolio_export(uuid), app.credit_progress(uuid)
  TO app_user;
