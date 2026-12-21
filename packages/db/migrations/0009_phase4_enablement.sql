-- Phase 4: diagnostic, leads, roadmap, tasks and guidance.
--
-- The diagnostic's questions are data the studio can edit. A public diagnostic
-- is stored only when the person asks for their roadmap and agrees to be
-- contacted; until then the answers are scored and thrown away. Roadmap items
-- start as drafts (written by Claude or the studio) that only the studio sees;
-- the studio approves them before the client does. Approved items become tasks
-- on the client's briefing, each with Guide me / Assist me / Handle it for me.

------------------------------------------------------------------------------
-- Vocabulary
------------------------------------------------------------------------------

-- The five areas and five barriers the diagnostic measures.
CREATE FUNCTION app.is_diagnostic_area(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p IN ('strategy', 'brand', 'systems', 'marketing', 'proof') $$;

CREATE FUNCTION app.is_barrier(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p IN ('knowledge', 'time', 'capability', 'resources', 'clarity') $$;

CREATE FUNCTION app.is_lifecycle_stage(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p IN ('start', 'steady', 'grow', 'scale') $$;

-- A relative workspace path the "Assist me" button can open, like "booking" or "contacts/import".
CREATE FUNCTION app.is_workspace_path(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p ~ '^[a-z0-9-]+(/[a-z0-9-]+){0,3}$' $$;

-- Answer options: [{value, label, labelNonprofit?, score 0-3}], 2 to 6 of them, values unique.
CREATE FUNCTION app.valid_diagnostic_options(p jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT jsonb_typeof(p) = 'array'
       AND jsonb_array_length(p) BETWEEN 2 AND 6
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(p) o
         WHERE jsonb_typeof(o) <> 'object'
            OR coalesce(o->>'value', '') !~ '^[a-z0-9_]{1,40}$'
            OR length(btrim(coalesce(o->>'label', ''))) NOT BETWEEN 1 AND 200
            OR (o ? 'labelNonprofit' AND length(btrim(coalesce(o->>'labelNonprofit', ''))) NOT BETWEEN 1 AND 200)
            OR jsonb_typeof(o->'score') <> 'number'
            OR (o->>'score')::numeric NOT IN (0, 1, 2, 3))
       AND (SELECT count(DISTINCT o->>'value') FROM jsonb_array_elements(p) o) = jsonb_array_length(p)
  $$;

-- Evidence behind a recommendation: [{label, value, source}], at most 12.
CREATE FUNCTION app.valid_evidence(p jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT jsonb_typeof(p) = 'array'
       AND jsonb_array_length(p) <= 12
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(p) e
         WHERE jsonb_typeof(e) <> 'object'
            OR length(btrim(coalesce(e->>'label', ''))) NOT BETWEEN 1 AND 200
            OR length(coalesce(e->>'value', '')) > 500
            OR length(coalesce(e->>'source', '')) > 200)
  $$;

-- Adds working days (Monday to Friday). Holidays are not counted.
CREATE FUNCTION app.add_business_days(p_from date, p_days integer) RETURNS date
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
  AS $$
  DECLARE d date := p_from; n integer := 0;
  BEGIN
    WHILE n < p_days LOOP
      d := d + 1;
      IF extract(isodow FROM d) < 6 THEN n := n + 1; END IF;
    END LOOP;
    RETURN d;
  END
  $$;

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

CREATE TABLE diagnostic_questions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position         integer NOT NULL CHECK (position BETWEEN 1 AND 100),
  area             text NOT NULL CHECK (app.is_diagnostic_area(area)),
  barrier          text NOT NULL CHECK (app.is_barrier(barrier)),
  prompt           text NOT NULL CHECK (length(btrim(prompt)) BETWEEN 1 AND 300),
  prompt_nonprofit text CHECK (length(btrim(prompt_nonprofit)) BETWEEN 1 AND 300),
  help             text NOT NULL DEFAULT '' CHECK (length(help) <= 500),
  options          jsonb NOT NULL CHECK (app.valid_diagnostic_options(options)),
  active           boolean NOT NULL DEFAULT true,
  version          integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX diagnostic_questions_position ON diagnostic_questions (position) WHERE active;
CREATE TRIGGER diagnostic_questions_touch BEFORE UPDATE ON diagnostic_questions
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE leads (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  email             citext NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length(email) <= 254),
  business_name     text NOT NULL DEFAULT '' CHECK (length(business_name) <= 200),
  org_type          org_type NOT NULL CHECK (org_type IN ('business', 'nonprofit')),
  consent_wording   text NOT NULL CHECK (length(btrim(consent_wording)) BETWEEN 5 AND 1000),
  consented_at      timestamptz NOT NULL DEFAULT now(),
  status            text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted', 'closed')),
  roadmap_due_on    date NOT NULL,
  roadmap_sent_at   timestamptz,
  studio_note       text NOT NULL DEFAULT '' CHECK (length(studio_note) <= 4000),
  closed_reason     text CHECK (length(closed_reason) <= 1000),
  converted_org_id  uuid REFERENCES organizations(id),
  converted_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'converted') = (converted_org_id IS NOT NULL)),
  CHECK (status <> 'closed' OR closed_reason IS NOT NULL)
);
CREATE INDEX leads_open ON leads (roadmap_due_on) WHERE status IN ('new', 'contacted');
CREATE INDEX leads_email ON leads (email);
CREATE TRIGGER leads_touch BEFORE UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE diagnostics (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid REFERENCES organizations(id),
  lead_id        uuid REFERENCES leads(id),
  source         text NOT NULL CHECK (source IN ('public', 'in_app')),
  org_type       org_type NOT NULL CHECK (org_type IN ('business', 'nonprofit')),
  taken_by       uuid REFERENCES users(id),
  answers        jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'array'),
  area_scores    jsonb NOT NULL CHECK (jsonb_typeof(area_scores) = 'object'),
  barrier_scores jsonb NOT NULL CHECK (jsonb_typeof(barrier_scores) = 'object'),
  overall        integer NOT NULL CHECK (overall BETWEEN 0 AND 100),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (org_id IS NOT NULL OR lead_id IS NOT NULL),
  CHECK (source = 'public' OR (org_id IS NOT NULL AND taken_by IS NOT NULL))
);
CREATE INDEX diagnostics_org ON diagnostics (org_id, created_at DESC);
CREATE INDEX diagnostics_lead ON diagnostics (lead_id, created_at DESC);

CREATE TABLE knowledge_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 80),
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  summary         text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 300),
  body            text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 8000),
  area            text CHECK (app.is_diagnostic_area(area)),
  lifecycle_stage text CHECK (app.is_lifecycle_stage(lifecycle_stage)),
  minutes         integer NOT NULL DEFAULT 5 CHECK (minutes BETWEEN 1 AND 240),
  active          boolean NOT NULL DEFAULT true,
  updated_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER knowledge_items_touch BEFORE UPDATE ON knowledge_items
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE roadmap_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid REFERENCES organizations(id),
  lead_id         uuid REFERENCES leads(id),
  diagnostic_id   uuid REFERENCES diagnostics(id),
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  why             text NOT NULL CHECK (length(btrim(why)) BETWEEN 1 AND 1200),
  evidence        jsonb NOT NULL DEFAULT '[]' CHECK (app.valid_evidence(evidence)),
  area            text CHECK (app.is_diagnostic_area(area)),
  barrier         text CHECK (app.is_barrier(barrier)),
  lifecycle_stage text CHECK (app.is_lifecycle_stage(lifecycle_stage)),
  suggested_mode  text NOT NULL DEFAULT 'guide' CHECK (suggested_mode IN ('guide', 'assist', 'handle')),
  knowledge_slug  text REFERENCES knowledge_items(slug) ON UPDATE CASCADE,
  assist_href     text CHECK (app.is_workspace_path(assist_href)),
  position        integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 1000),
  status          text NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'approved', 'in_progress', 'done', 'dismissed')),
  drafted_by      text NOT NULL CHECK (drafted_by IN ('ai', 'studio')),
  model           text CHECK (length(model) <= 100),
  approved_by     uuid REFERENCES users(id),
  approved_at     timestamptz,
  completed_at    timestamptz,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (org_id IS NOT NULL OR lead_id IS NOT NULL),
  CHECK (status = 'draft' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL)),
  CHECK (drafted_by = 'studio' OR model IS NOT NULL),
  UNIQUE (org_id, id)
);
CREATE INDEX roadmap_items_org ON roadmap_items (org_id, status, position);
CREATE INDEX roadmap_items_lead ON roadmap_items (lead_id, status, position);
CREATE TRIGGER roadmap_items_touch BEFORE UPDATE ON roadmap_items
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE tasks (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  roadmap_item_id    uuid,
  title              text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  detail             text NOT NULL DEFAULT '' CHECK (length(detail) <= 2000),
  kind               text NOT NULL CHECK (kind IN ('handled', 'decision', 'next_step')),
  mode               text CHECK (mode IN ('guide', 'assist', 'handle')),
  suggested_mode     text NOT NULL DEFAULT 'guide' CHECK (suggested_mode IN ('guide', 'assist', 'handle')),
  performer          text NOT NULL DEFAULT 'client' CHECK (performer IN ('client', 'automation', 'studio')),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  knowledge_slug     text REFERENCES knowledge_items(slug) ON UPDATE CASCADE,
  assist_href        text CHECK (app.is_workspace_path(assist_href)),
  service_request_id uuid,
  due_on             date,
  completed_at       timestamptz,
  completed_by       uuid REFERENCES users(id),
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, roadmap_item_id) REFERENCES roadmap_items (org_id, id),
  FOREIGN KEY (org_id, service_request_id) REFERENCES service_requests (org_id, id),
  CHECK ((status = 'open') = (completed_at IS NULL)),
  CHECK (mode IS DISTINCT FROM 'handle' OR (service_request_id IS NOT NULL AND performer = 'studio')),
  CHECK (kind <> 'handled' OR performer <> 'client')
);
CREATE INDEX tasks_org_open ON tasks (org_id, status, created_at);
CREATE UNIQUE INDEX tasks_one_per_roadmap_item ON tasks (roadmap_item_id) WHERE roadmap_item_id IS NOT NULL;
CREATE TRIGGER tasks_touch BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

------------------------------------------------------------------------------
-- Questions and scoring
------------------------------------------------------------------------------

-- Any change to what a question asks or how it scores gets a new version.
CREATE FUNCTION app.diagnostic_questions_version() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
  BEGIN
    IF (NEW.prompt, NEW.prompt_nonprofit, NEW.options, NEW.area, NEW.barrier)
       IS DISTINCT FROM (OLD.prompt, OLD.prompt_nonprofit, OLD.options, OLD.area, OLD.barrier) THEN
      NEW.version := OLD.version + 1;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER diagnostic_questions_version BEFORE UPDATE ON diagnostic_questions
  FOR EACH ROW EXECUTE FUNCTION app.diagnostic_questions_version();

-- The current questions, worded for the organization type. Public: no personal data.
CREATE FUNCTION app.diagnostic_questions_for(p_type text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', q.id, 'position', q.position, 'area', q.area,
      'prompt', CASE WHEN p_type = 'nonprofit' THEN coalesce(q.prompt_nonprofit, q.prompt) ELSE q.prompt END,
      'help', q.help,
      'options', (SELECT jsonb_agg(jsonb_build_object('value', o->>'value',
                    'label', CASE WHEN p_type = 'nonprofit' THEN coalesce(o->>'labelNonprofit', o->>'label')
                                  ELSE o->>'label' END) ORDER BY ord)
                  FROM jsonb_array_elements(q.options) WITH ORDINALITY AS x(o, ord)))
      ORDER BY q.position), '[]'::jsonb)
    FROM public.diagnostic_questions q
    WHERE q.active
  $$;

-- Scores a full set of answers ({questionId: value}). Returns a snapshot of
-- every question as asked, so a result still reads correctly after the
-- questions change. Scores are percentages: higher means stronger.
CREATE FUNCTION app.score_diagnostic(p_type text, p_answers jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    q        public.diagnostic_questions%ROWTYPE;
    v_value  text;
    v_opt    jsonb;
    v_max    integer;
    v_score  integer;
    v_snap   jsonb := '[]';
    v_area   jsonb := '{}';
    v_bar    jsonb := '{}';
    v_total  integer := 0;
    v_tmax   integer := 0;
    k        text;
    v_areas  jsonb := '{}';
    v_bars   jsonb := '{}';
  BEGIN
    IF p_type NOT IN ('business', 'nonprofit') THEN
      RAISE EXCEPTION 'invalid_type' USING ERRCODE = 'PB422';
    END IF;
    IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'missing_answer' USING ERRCODE = 'PB422';
    END IF;
    FOR q IN SELECT * FROM public.diagnostic_questions WHERE active ORDER BY position LOOP
      v_value := p_answers->>(q.id::text);
      SELECT o INTO v_opt FROM jsonb_array_elements(q.options) o WHERE o->>'value' = v_value;
      IF v_opt IS NULL THEN
        RAISE EXCEPTION 'missing_answer' USING ERRCODE = 'PB422', DETAIL = q.id::text;
      END IF;
      SELECT max((o->>'score')::integer) INTO v_max FROM jsonb_array_elements(q.options) o;
      v_score := (v_opt->>'score')::integer;
      v_snap := v_snap || jsonb_build_array(jsonb_build_object(
        'questionId', q.id, 'version', q.version, 'area', q.area, 'barrier', q.barrier,
        'prompt', CASE WHEN p_type = 'nonprofit' THEN coalesce(q.prompt_nonprofit, q.prompt) ELSE q.prompt END,
        'value', v_value,
        'label', CASE WHEN p_type = 'nonprofit' THEN coalesce(v_opt->>'labelNonprofit', v_opt->>'label')
                      ELSE v_opt->>'label' END,
        'score', v_score, 'max', v_max));
      v_area := jsonb_set(v_area, ARRAY[q.area], jsonb_build_array(
        coalesce((v_area->q.area->>0)::integer, 0) + v_score, coalesce((v_area->q.area->>1)::integer, 0) + v_max));
      v_bar := jsonb_set(v_bar, ARRAY[q.barrier], jsonb_build_array(
        coalesce((v_bar->q.barrier->>0)::integer, 0) + v_score, coalesce((v_bar->q.barrier->>1)::integer, 0) + v_max));
      v_total := v_total + v_score;
      v_tmax := v_tmax + v_max;
    END LOOP;
    IF v_tmax = 0 THEN
      RAISE EXCEPTION 'no_questions' USING ERRCODE = 'PB409';
    END IF;
    FOR k IN SELECT jsonb_object_keys(v_area) LOOP
      v_areas := v_areas || jsonb_build_object(k,
        CASE WHEN (v_area->k->>1)::integer = 0 THEN 0
             ELSE round(100.0 * (v_area->k->>0)::integer / (v_area->k->>1)::integer)::integer END);
    END LOOP;
    FOR k IN SELECT jsonb_object_keys(v_bar) LOOP
      v_bars := v_bars || jsonb_build_object(k,
        CASE WHEN (v_bar->k->>1)::integer = 0 THEN 0
             ELSE round(100.0 * (v_bar->k->>0)::integer / (v_bar->k->>1)::integer)::integer END);
    END LOOP;
    RETURN jsonb_build_object('answers', v_snap, 'areaScores', v_areas, 'barrierScores', v_bars,
      'overall', round(100.0 * v_total / v_tmax)::integer);
  END
  $$;

------------------------------------------------------------------------------
-- Roadmap drafting (queued for the worker)
------------------------------------------------------------------------------

-- Queues a draft. Drafting is capped per day so a flood of public signups
-- can't run up the bill; past the cap the studio drafts by hand.
CREATE FUNCTION app.queue_roadmap_draft(p_lead uuid, p_org uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF (p_lead IS NULL) = (p_org IS NULL) THEN
      RAISE EXCEPTION 'invalid_subject' USING ERRCODE = 'PB422';
    END IF;
    PERFORM app.enqueue_job('roadmap.draft', p_org,
      jsonb_build_object('leadId', p_lead, 'orgId', p_org), now(),
      'roadmap:' || coalesce(p_lead, p_org)::text);
    RETURN true;
  END
  $$;

-- Studio: ask for a (new) draft for a lead or an organization.
CREATE FUNCTION app.request_roadmap_draft(p_lead uuid, p_org uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF p_lead IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.leads WHERE id = p_lead AND status <> 'converted') THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF p_org IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org AND type <> 'studio') THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    RETURN app.queue_roadmap_draft(p_lead, p_org);
  END
  $$;

-- Whether a draft is on its way, and how the last one went.
CREATE FUNCTION app.roadmap_draft_state(p_lead uuid, p_org uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT CASE WHEN NOT app.is_studio_admin() THEN NULL ELSE jsonb_build_object(
      'pending', EXISTS (SELECT 1 FROM public.jobs j WHERE j.kind = 'roadmap.draft'
                           AND j.dedupe_key = 'roadmap:' || coalesce(p_lead, p_org)::text
                           AND j.done_at IS NULL AND j.failed_at IS NULL),
      'lastError', (SELECT j.last_error FROM public.jobs j WHERE j.kind = 'roadmap.draft'
                      AND j.dedupe_key = 'roadmap:' || coalesce(p_lead, p_org)::text
                    ORDER BY j.id DESC LIMIT 1),
      'lastDraftedAt', (SELECT max(r.created_at) FROM public.roadmap_items r
                        WHERE r.drafted_by = 'ai'
                          AND (r.lead_id = p_lead OR (p_lead IS NULL AND r.org_id = p_org))))
    END
  $$;

-- Worker: how many drafts ran in the last day (for the daily cap).
CREATE FUNCTION app.roadmap_drafts_today() RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (SELECT count(*) FROM public.jobs WHERE kind = 'roadmap.draft' AND done_at > now() - interval '1 day');
  END
  $$;

-- Worker: everything a draft may be based on. Never names, contact details,
-- notes or files: only answers, the profile, plan, counts and guidance titles.
CREATE FUNCTION app.roadmap_inputs(p_lead uuid, p_org uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_lead public.leads%ROWTYPE;
    v_org  public.organizations%ROWTYPE;
    v_diag public.diagnostics%ROWTYPE;
    v_profile jsonb;
    v_activity jsonb;
    v_modules text[];
    v_since timestamptz := now() - interval '90 days';
  BEGIN
    PERFORM app.require_worker();
    IF p_lead IS NOT NULL THEN
      SELECT * INTO v_lead FROM public.leads WHERE id = p_lead;
      IF NOT FOUND OR v_lead.status = 'converted' THEN RETURN NULL; END IF;
      SELECT * INTO v_diag FROM public.diagnostics WHERE lead_id = p_lead ORDER BY created_at DESC LIMIT 1;
    ELSE
      SELECT * INTO v_org FROM public.organizations WHERE id = p_org AND type <> 'studio';
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT * INTO v_diag FROM public.diagnostics WHERE org_id = p_org ORDER BY created_at DESC LIMIT 1;
      SELECT p.answers INTO v_profile FROM public.operating_profiles p WHERE p.org_id = p_org;
      -- Free-text profile answers the draft may use; everything else is a choice from a list.
      v_profile := (SELECT coalesce(jsonb_object_agg(key, value), '{}') FROM jsonb_each(coalesce(v_profile, '{}'))
                    WHERE key IN ('mission', 'audience', 'channels', 'time_sinks', 'serves_minors',
                                  'team_size', 'first_win'));
      v_modules := (SELECT coalesce(array_agg(m ORDER BY m), '{}') FROM unnest(
                      (SELECT coalesce(pl.modules, '{}') FROM public.plans pl WHERE pl.code = v_org.plan_code)) m
                    WHERE app.has_module(p_org, m));
      v_activity := jsonb_build_object(
        'contacts', (SELECT count(*) FROM public.contacts c WHERE c.org_id = p_org AND c.archived_at IS NULL AND c.merged_into IS NULL),
        'contactsAddedLast90Days', (SELECT count(*) FROM public.contacts c WHERE c.org_id = p_org AND c.created_at > v_since),
        'openItems', (SELECT count(*) FROM public.items i JOIN public.stages s ON s.id = i.stage_id
                      WHERE i.org_id = p_org AND s.category = 'open' AND i.archived_at IS NULL),
        'itemsResolvedLast90Days', (SELECT count(*) FROM public.items i JOIN public.stages s ON s.id = i.stage_id
                      WHERE i.org_id = p_org AND s.category <> 'open' AND i.stage_changed_at > v_since),
        'publishedForms', (SELECT count(*) FROM public.forms f WHERE f.org_id = p_org AND f.status = 'published'),
        'submissionsLast90Days', (SELECT count(*) FROM public.submissions s WHERE s.org_id = p_org AND s.created_at > v_since),
        'bookableServices', (SELECT count(*) FROM public.services s WHERE s.org_id = p_org AND s.status = 'active'),
        'appointmentsLast90Days', (SELECT count(*) FROM public.appointments a WHERE a.org_id = p_org AND a.starts_at > v_since AND a.starts_at <= now()),
        'calendarConnected', EXISTS (SELECT 1 FROM public.calendar_connections cc WHERE cc.org_id = p_org AND cc.status = 'connected'),
        'eventsLast90Days', (SELECT count(*) FROM public.events e WHERE e.org_id = p_org AND e.starts_at > v_since),
        'portalMembers', (SELECT count(*) FROM public.contacts c WHERE c.org_id = p_org AND c.portal_user_id IS NOT NULL),
        'emailListSize', (SELECT count(*) FROM public.contacts c WHERE c.org_id = p_org
                          AND app.consent_status(c.id, 'email', 'marketing') = 'granted'),
        'campaignsSentLast90Days', (SELECT count(*) FROM public.campaigns m WHERE m.org_id = p_org AND m.status = 'sent' AND m.finished_at > v_since),
        'openStudioRequests', (SELECT count(*) FROM public.service_requests r WHERE r.org_id = p_org
                               AND r.status IN ('requested', 'awaiting_approval', 'approved', 'in_progress')));
    END IF;
    RETURN jsonb_build_object(
      'subject', jsonb_build_object(
        'kind', CASE WHEN p_lead IS NOT NULL THEN 'lead' ELSE 'organization' END,
        'orgType', coalesce(v_org.type::text, v_lead.org_type::text),
        'plan', v_org.plan_code,
        'modules', to_jsonb(v_modules)),
      'diagnostic', CASE WHEN v_diag.id IS NULL THEN NULL ELSE jsonb_build_object(
        'id', v_diag.id, 'takenAt', v_diag.created_at, 'answers', v_diag.answers,
        'areaScores', v_diag.area_scores, 'barrierScores', v_diag.barrier_scores, 'overall', v_diag.overall) END,
      'profile', v_profile,
      'activity', v_activity,
      'existing', (SELECT coalesce(jsonb_agg(jsonb_build_object('title', r.title, 'status', r.status)), '[]')
                   FROM public.roadmap_items r
                   WHERE r.status <> 'draft'
                     AND (r.lead_id = p_lead OR (p_lead IS NULL AND r.org_id = p_org))),
      'knowledge', (SELECT coalesce(jsonb_agg(jsonb_build_object('slug', k.slug, 'title', k.title,
                      'summary', k.summary, 'area', k.area) ORDER BY k.slug), '[]')
                    FROM public.knowledge_items k WHERE k.active));
  END
  $$;

-- Worker: replaces the earlier machine drafts with new ones. Drafts the studio
-- wrote, and anything already approved, are kept.
CREATE FUNCTION app.save_roadmap_drafts(p_lead uuid, p_org uuid, p_diagnostic uuid, p_items jsonb, p_model text)
  RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE it jsonb; n integer := 0; v_base integer;
  BEGIN
    PERFORM app.require_worker();
    IF (p_lead IS NULL) = (p_org IS NULL) OR jsonb_typeof(p_items) <> 'array' THEN
      RAISE EXCEPTION 'invalid_subject' USING ERRCODE = 'PB422';
    END IF;
    DELETE FROM public.roadmap_items r
    WHERE r.status = 'draft' AND r.drafted_by = 'ai'
      AND (r.lead_id = p_lead OR (p_lead IS NULL AND r.org_id = p_org AND r.lead_id IS NULL));
    SELECT coalesce(max(position), 0) INTO v_base FROM public.roadmap_items r
    WHERE r.lead_id = p_lead OR (p_lead IS NULL AND r.org_id = p_org);
    FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
      n := n + 1;
      INSERT INTO public.roadmap_items (org_id, lead_id, diagnostic_id, title, why, evidence, area, barrier,
        lifecycle_stage, suggested_mode, knowledge_slug, assist_href, position, drafted_by, model)
      VALUES (p_org, p_lead, p_diagnostic, it->>'title', it->>'why', coalesce(it->'evidence', '[]'),
        it->>'area', it->>'barrier', it->>'lifecycleStage', coalesce(it->>'mode', 'guide'),
        (SELECT k.slug FROM public.knowledge_items k WHERE k.slug = it->>'knowledgeSlug' AND k.active),
        CASE WHEN app.is_workspace_path(it->>'assistHref') THEN it->>'assistHref' END,
        v_base + n, 'ai', p_model);
    END LOOP;
    RETURN n;
  END
  $$;

------------------------------------------------------------------------------
-- Public diagnostic: store it, with the lead, only when they ask for a roadmap
------------------------------------------------------------------------------

CREATE FUNCTION app.submit_public_diagnostic(
  p_type text, p_answers jsonb, p_name text, p_email text, p_business text, p_consent text
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_scored jsonb := app.score_diagnostic(p_type, p_answers);
    v_email  text := lower(btrim(coalesce(p_email, '')));
    v_lead   public.leads%ROWTYPE;
    v_diag   uuid;
  BEGIN
    IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR length(v_email) > 254 THEN
      RAISE EXCEPTION 'invalid_email' USING ERRCODE = 'PB422';
    END IF;
    IF length(btrim(coalesce(p_name, ''))) = 0 THEN
      RAISE EXCEPTION 'name_required' USING ERRCODE = 'PB422';
    END IF;
    IF length(btrim(coalesce(p_consent, ''))) < 5 THEN
      RAISE EXCEPTION 'consent_required' USING ERRCODE = 'PB422';
    END IF;
    IF NOT app.hit_rate_limit('diagnostic-email:' || md5(v_email), 5, 86400) THEN
      RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'PB429';
    END IF;
    -- Someone who takes it again while their lead is open keeps one lead.
    SELECT * INTO v_lead FROM public.leads
    WHERE email = v_email::citext AND status IN ('new', 'contacted')
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      UPDATE public.leads SET name = left(btrim(p_name), 200),
        business_name = left(btrim(coalesce(p_business, '')), 200), org_type = p_type::org_type,
        consent_wording = p_consent, consented_at = now()
      WHERE id = v_lead.id RETURNING * INTO v_lead;
    ELSE
      INSERT INTO public.leads (name, email, business_name, org_type, consent_wording, roadmap_due_on)
      VALUES (left(btrim(p_name), 200), v_email, left(btrim(coalesce(p_business, '')), 200), p_type::org_type,
              p_consent, app.add_business_days((now() AT TIME ZONE 'America/Chicago')::date, 7))
      RETURNING * INTO v_lead;
    END IF;
    INSERT INTO public.diagnostics (lead_id, source, org_type, answers, area_scores, barrier_scores, overall)
    VALUES (v_lead.id, 'public', p_type::org_type, v_scored->'answers', v_scored->'areaScores',
            v_scored->'barrierScores', (v_scored->>'overall')::integer)
    RETURNING id INTO v_diag;
    PERFORM app.queue_roadmap_draft(v_lead.id, NULL);
    RETURN v_scored - 'answers' || jsonb_build_object('roadmapDueOn', v_lead.roadmap_due_on,
      'name', v_lead.name, 'email', v_lead.email::text);
  END
  $$;

------------------------------------------------------------------------------
-- In-app diagnostic (owners and managers)
------------------------------------------------------------------------------

CREATE FUNCTION app.submit_org_diagnostic(p_org uuid, p_answers jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_org public.organizations%ROWTYPE; v_scored jsonb; v_id uuid;
  BEGIN
    PERFORM app.require_org_context(p_org);
    IF NOT app.acts_as(p_org, '{owner,manager}') THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    SELECT * INTO v_org FROM public.organizations WHERE id = p_org;
    IF v_org.type NOT IN ('business', 'nonprofit') THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF NOT app.hit_rate_limit('diagnostic:' || p_org::text, 10, 86400) THEN
      RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'PB429';
    END IF;
    v_scored := app.score_diagnostic(v_org.type::text, p_answers);
    INSERT INTO public.diagnostics (org_id, source, org_type, taken_by, answers, area_scores, barrier_scores, overall)
    VALUES (p_org, 'in_app', v_org.type, app.me(), v_scored->'answers', v_scored->'areaScores',
            v_scored->'barrierScores', (v_scored->>'overall')::integer)
    RETURNING id INTO v_id;
    PERFORM app.queue_roadmap_draft(NULL, p_org);
    RETURN v_scored - 'answers' || jsonb_build_object('id', v_id);
  END
  $$;

------------------------------------------------------------------------------
-- Roadmap review (studio) and progress (client)
------------------------------------------------------------------------------

-- Makes the task that puts an approved item on the client's briefing.
CREATE FUNCTION app.task_for_roadmap_item(p_item uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.roadmap_items%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.roadmap_items WHERE id = p_item;
    IF r.org_id IS NULL OR r.status = 'draft' THEN RETURN; END IF;
    INSERT INTO public.tasks (org_id, roadmap_item_id, title, detail, kind, suggested_mode, performer,
      status, knowledge_slug, assist_href, completed_at, created_by)
    VALUES (r.org_id, r.id, r.title, r.why, 'next_step', r.suggested_mode, 'client',
      CASE r.status WHEN 'done' THEN 'done' WHEN 'dismissed' THEN 'dismissed' ELSE 'open' END,
      r.knowledge_slug, r.assist_href,
      CASE WHEN r.status IN ('done', 'dismissed') THEN coalesce(r.completed_at, now()) END,
      r.approved_by)
    ON CONFLICT (roadmap_item_id) WHERE roadmap_item_id IS NOT NULL DO NOTHING;
  END
  $$;

CREATE FUNCTION app.approve_roadmap_items(p_ids uuid[]) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.roadmap_items%ROWTYPE; n integer := 0;
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    FOR r IN SELECT * FROM public.roadmap_items WHERE id = ANY (p_ids) AND status = 'draft' FOR UPDATE LOOP
      IF r.org_id IS NOT NULL THEN PERFORM app.require_org_context(r.org_id); END IF;
      UPDATE public.roadmap_items SET status = 'approved', approved_by = app.me(), approved_at = now()
      WHERE id = r.id;
      PERFORM app.task_for_roadmap_item(r.id);
      PERFORM app.write_audit(r.org_id, 'roadmap.approved', 'roadmap_items', r.id::text, NULL,
        jsonb_build_object('title', r.title, 'lead_id', r.lead_id, 'drafted_by', r.drafted_by));
      n := n + 1;
    END LOOP;
    RETURN n;
  END
  $$;

-- The client marks progress on an approved item. Its task follows.
CREATE FUNCTION app.set_roadmap_status(p_item uuid, p_status text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.roadmap_items%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.roadmap_items WHERE id = p_item FOR UPDATE;
    IF NOT FOUND OR r.org_id IS NULL OR r.status = 'draft'
       OR NOT (app.acts_as(r.org_id, '{owner,manager}') OR (app.in_org(r.org_id) AND app.is_studio_admin())) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF p_status NOT IN ('approved', 'in_progress', 'done', 'dismissed') THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.roadmap_items SET status = p_status,
      completed_at = CASE WHEN p_status IN ('done', 'dismissed') THEN coalesce(completed_at, now()) END
    WHERE id = r.id;
    UPDATE public.tasks SET
      status = CASE p_status WHEN 'done' THEN 'done' WHEN 'dismissed' THEN 'dismissed' ELSE 'open' END,
      completed_at = CASE WHEN p_status IN ('done', 'dismissed') THEN coalesce(completed_at, now()) END,
      completed_by = CASE WHEN p_status IN ('done', 'dismissed') THEN app.me() END
    WHERE roadmap_item_id = r.id
      AND status IS DISTINCT FROM CASE p_status WHEN 'done' THEN 'done' WHEN 'dismissed' THEN 'dismissed' ELSE 'open' END;
  END
  $$;

-- The studio emailed an approved roadmap to a lead.
CREATE FUNCTION app.mark_roadmap_sent(p_lead uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    UPDATE public.leads SET roadmap_sent_at = now(),
      status = CASE WHEN status = 'new' THEN 'contacted' ELSE status END
    WHERE id = p_lead AND status <> 'converted';
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.write_audit(NULL, 'lead.roadmap_sent', 'leads', p_lead::text, NULL, '{}');
  END
  $$;

-- The studio turns a lead into the organization it just created: their
-- diagnostic and roadmap move over, and approved items land on the briefing.
CREATE FUNCTION app.convert_lead(p_lead uuid, p_org uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_lead public.leads%ROWTYPE; r record;
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    PERFORM app.require_org_context(p_org);
    SELECT * INTO v_lead FROM public.leads WHERE id = p_lead FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF v_lead.status = 'converted' THEN RAISE EXCEPTION 'already_converted' USING ERRCODE = 'PB409'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_org AND type = v_lead.org_type) THEN
      RAISE EXCEPTION 'type_mismatch' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.diagnostics SET org_id = p_org WHERE lead_id = p_lead;
    UPDATE public.roadmap_items SET org_id = p_org WHERE lead_id = p_lead AND org_id IS NULL;
    FOR r IN SELECT id FROM public.roadmap_items WHERE lead_id = p_lead AND status <> 'draft' LOOP
      PERFORM app.task_for_roadmap_item(r.id);
    END LOOP;
    UPDATE public.leads SET status = 'converted', converted_org_id = p_org, converted_at = now()
    WHERE id = p_lead;
    PERFORM app.write_audit(p_org, 'lead.converted', 'leads', p_lead::text, NULL,
      jsonb_build_object('email', v_lead.email::text));
  END
  $$;

------------------------------------------------------------------------------
-- Tasks: Guide me / Assist me / Handle it for me
------------------------------------------------------------------------------

CREATE FUNCTION app.can_work_task(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.acts_as(p_org, '{owner,manager}') OR (app.in_org(p_org) AND app.is_studio_admin()) $$;

-- Picks how a task gets done. "Handle it for me" becomes a studio work request.
CREATE FUNCTION app.start_task(p_task uuid, p_mode text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE t public.tasks%ROWTYPE; v_sr uuid;
  BEGIN
    SELECT * INTO t FROM public.tasks WHERE id = p_task FOR UPDATE;
    IF NOT FOUND OR NOT app.can_work_task(t.org_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF t.status <> 'open' THEN RAISE EXCEPTION 'task_closed' USING ERRCODE = 'PB409'; END IF;
    IF p_mode NOT IN ('guide', 'assist', 'handle') THEN
      RAISE EXCEPTION 'invalid_mode' USING ERRCODE = 'PB422';
    END IF;
    IF t.mode = 'handle' THEN
      RAISE EXCEPTION 'already_requested' USING ERRCODE = 'PB409';
    END IF;
    IF p_mode = 'handle' THEN
      IF NOT app.acts_as(t.org_id, '{owner,manager}') THEN
        RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
      END IF;
      INSERT INTO public.service_requests (org_id, title, details, requested_by)
      VALUES (t.org_id, left(t.title, 200),
              left(t.detail || E'\n\nFrom your roadmap: please handle this for us.', 5000), app.me())
      RETURNING id INTO v_sr;
      UPDATE public.tasks SET mode = 'handle', performer = 'studio', service_request_id = v_sr WHERE id = t.id;
      IF t.roadmap_item_id IS NOT NULL THEN
        UPDATE public.roadmap_items SET status = 'in_progress' WHERE id = t.roadmap_item_id AND status = 'approved';
      END IF;
      PERFORM app.write_audit(t.org_id, 'task.handed_to_studio', 'tasks', t.id::text, NULL,
        jsonb_build_object('service_request_id', v_sr));
      RETURN jsonb_build_object('mode', 'handle', 'serviceRequestId', v_sr);
    END IF;
    UPDATE public.tasks SET mode = p_mode, performer = 'client' WHERE id = t.id;
    RETURN jsonb_build_object('mode', p_mode, 'knowledgeSlug', t.knowledge_slug, 'assistHref', t.assist_href);
  END
  $$;

CREATE FUNCTION app.close_task(p_task uuid, p_status text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE t public.tasks%ROWTYPE;
  BEGIN
    SELECT * INTO t FROM public.tasks WHERE id = p_task FOR UPDATE;
    IF NOT FOUND OR NOT app.can_work_task(t.org_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF p_status NOT IN ('open', 'done', 'dismissed') THEN
      RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.tasks SET status = p_status,
      completed_at = CASE WHEN p_status = 'open' THEN NULL ELSE now() END,
      completed_by = CASE WHEN p_status = 'open' THEN NULL ELSE app.me() END
    WHERE id = t.id;
    IF t.roadmap_item_id IS NOT NULL THEN
      UPDATE public.roadmap_items SET
        status = CASE p_status WHEN 'open' THEN 'approved' ELSE p_status END,
        completed_at = CASE WHEN p_status = 'open' THEN NULL ELSE now() END
      WHERE id = t.roadmap_item_id AND status <> 'draft';
    END IF;
  END
  $$;

-- When the studio finishes (or turns down) the work request behind a task.
CREATE FUNCTION app.tasks_follow_service_request() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.status = OLD.status THEN RETURN NEW; END IF;
    IF NEW.status = 'done' THEN
      UPDATE public.tasks SET status = 'done', completed_at = now(), completed_by = app.current_user_id()
      WHERE service_request_id = NEW.id AND status = 'open';
      UPDATE public.roadmap_items r SET status = 'done', completed_at = now()
      FROM public.tasks t
      WHERE t.service_request_id = NEW.id AND r.id = t.roadmap_item_id AND r.status IN ('approved', 'in_progress');
    ELSIF NEW.status IN ('declined', 'cancelled') THEN
      UPDATE public.roadmap_items r SET status = 'approved'
      FROM public.tasks t
      WHERE t.service_request_id = NEW.id AND r.id = t.roadmap_item_id AND r.status = 'in_progress';
      UPDATE public.tasks SET mode = NULL, performer = 'client', service_request_id = NULL
      WHERE service_request_id = NEW.id AND status = 'open';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER service_requests_tasks AFTER UPDATE OF status ON service_requests
  FOR EACH ROW EXECUTE FUNCTION app.tasks_follow_service_request();

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

ALTER TABLE diagnostic_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE diagnostic_questions FORCE ROW LEVEL SECURITY;
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads FORCE ROW LEVEL SECURITY;
ALTER TABLE diagnostics ENABLE ROW LEVEL SECURITY;
ALTER TABLE diagnostics FORCE ROW LEVEL SECURITY;
ALTER TABLE knowledge_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_items FORCE ROW LEVEL SECURITY;
ALTER TABLE roadmap_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE roadmap_items FORCE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks FORCE ROW LEVEL SECURITY;

-- The public reads questions through app.diagnostic_questions_for; signed-in
-- users read active ones directly; only the studio edits them.
CREATE POLICY diagnostic_questions_read ON diagnostic_questions FOR SELECT TO app_user
  USING ((active AND app.me() IS NOT NULL) OR app.is_studio_admin());
CREATE POLICY diagnostic_questions_insert ON diagnostic_questions FOR INSERT TO app_user
  WITH CHECK (app.is_studio_admin() AND updated_by = app.me());
CREATE POLICY diagnostic_questions_edit ON diagnostic_questions FOR UPDATE TO app_user
  USING (app.is_studio_admin()) WITH CHECK (app.is_studio_admin() AND updated_by = app.me());

-- Leads are the studio's own prospects.
CREATE POLICY leads_studio_read ON leads FOR SELECT TO app_user USING (app.is_studio_admin());
CREATE POLICY leads_studio_edit ON leads FOR UPDATE TO app_user
  USING (app.is_studio_admin() AND status <> 'converted')
  WITH CHECK (app.is_studio_admin() AND status IN ('new', 'contacted', 'closed'));

-- Diagnostics: the studio, and the organization's owners and managers.
CREATE POLICY diagnostics_read ON diagnostics FOR SELECT TO app_user
  USING (app.is_studio_admin() OR (org_id IS NOT NULL AND app.acts_as(org_id, '{owner,manager}')));

-- Guidance is general advice: anyone signed in reads it; the studio writes it.
CREATE POLICY knowledge_read ON knowledge_items FOR SELECT TO app_user
  USING ((active AND app.me() IS NOT NULL) OR app.is_studio_admin());
CREATE POLICY knowledge_insert ON knowledge_items FOR INSERT TO app_user
  WITH CHECK (app.is_studio_admin() AND updated_by = app.me());
CREATE POLICY knowledge_edit ON knowledge_items FOR UPDATE TO app_user
  USING (app.is_studio_admin()) WITH CHECK (app.is_studio_admin() AND updated_by = app.me());

-- Roadmap: drafts are the studio's alone. Owners and managers see what was approved.
CREATE POLICY roadmap_read ON roadmap_items FOR SELECT TO app_user
  USING (app.is_studio_admin()
         OR (org_id IS NOT NULL AND status <> 'draft' AND app.acts_as(org_id, '{owner,manager}')));
CREATE POLICY roadmap_studio_insert ON roadmap_items FOR INSERT TO app_user
  WITH CHECK (app.is_studio_admin() AND status = 'draft' AND drafted_by = 'studio' AND model IS NULL
              AND created_by = app.me() AND approved_at IS NULL
              AND (org_id IS NULL OR app.in_org(org_id)));
CREATE POLICY roadmap_studio_edit ON roadmap_items FOR UPDATE TO app_user
  USING (app.is_studio_admin() AND (org_id IS NULL OR app.in_org(org_id)))
  WITH CHECK (app.is_studio_admin() AND (org_id IS NULL OR app.in_org(org_id)));
CREATE POLICY roadmap_studio_delete ON roadmap_items FOR DELETE TO app_user
  USING (app.is_studio_admin() AND status = 'draft');

-- Tasks: owners and managers (and the studio) see and add them; changes go through functions.
CREATE POLICY tasks_read ON tasks FOR SELECT TO app_user
  USING (app.is_studio_admin() OR app.acts_as(org_id, '{owner,manager}'));
CREATE POLICY tasks_client_insert ON tasks FOR INSERT TO app_user
  WITH CHECK (app.acts_as(org_id, '{owner,manager}') AND kind = 'next_step' AND performer = 'client'
              AND created_by = app.me() AND roadmap_item_id IS NULL AND service_request_id IS NULL
              AND status = 'open' AND mode IS NULL);
CREATE POLICY tasks_studio_insert ON tasks FOR INSERT TO app_user
  WITH CHECK (app.in_org(org_id) AND app.is_studio_admin() AND created_by = app.me()
              AND roadmap_item_id IS NULL AND service_request_id IS NULL AND mode IS NULL);
CREATE POLICY tasks_edit ON tasks FOR UPDATE TO app_user
  USING (app.can_work_task(org_id) AND status = 'open')
  WITH CHECK (app.can_work_task(org_id));

------------------------------------------------------------------------------
-- Grants and ownership
------------------------------------------------------------------------------

GRANT SELECT ON diagnostic_questions, leads, diagnostics, knowledge_items, roadmap_items, tasks TO app_user;
GRANT INSERT (position, area, barrier, prompt, prompt_nonprofit, help, options, active, updated_by)
  ON diagnostic_questions TO app_user;
GRANT UPDATE (position, area, barrier, prompt, prompt_nonprofit, help, options, active, updated_by)
  ON diagnostic_questions TO app_user;
GRANT UPDATE (status, studio_note, closed_reason) ON leads TO app_user;
GRANT INSERT (slug, title, summary, body, area, lifecycle_stage, minutes, active, updated_by)
  ON knowledge_items TO app_user;
GRANT UPDATE (title, summary, body, area, lifecycle_stage, minutes, active, updated_by)
  ON knowledge_items TO app_user;
GRANT INSERT (org_id, lead_id, diagnostic_id, title, why, evidence, area, barrier, lifecycle_stage,
  suggested_mode, knowledge_slug, assist_href, position, drafted_by, created_by)
  ON roadmap_items TO app_user;
GRANT UPDATE (title, why, evidence, area, barrier, lifecycle_stage, suggested_mode, knowledge_slug,
  assist_href, position)
  ON roadmap_items TO app_user;
GRANT DELETE ON roadmap_items TO app_user;
GRANT INSERT (org_id, title, detail, kind, suggested_mode, performer, knowledge_slug, assist_href, due_on, created_by)
  ON tasks TO app_user;
GRANT UPDATE (title, detail, due_on) ON tasks TO app_user;

GRANT SELECT ON public.diagnostic_questions, public.leads, public.diagnostics, public.knowledge_items,
  public.roadmap_items, public.tasks TO app_definer;
GRANT INSERT ON public.leads, public.diagnostics, public.roadmap_items, public.tasks TO app_definer;
GRANT UPDATE ON public.leads, public.diagnostics, public.roadmap_items, public.tasks TO app_definer;
GRANT DELETE ON public.roadmap_items TO app_definer;
GRANT INSERT ON public.service_requests TO app_definer;
GRANT SELECT ON public.services, public.calendar_connections, public.events, public.submissions,
  public.appointments, public.campaigns, public.service_requests, public.plans TO app_definer;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.diagnostic_questions_for(text)', 'app.score_diagnostic(text, jsonb)',
    'app.queue_roadmap_draft(uuid, uuid)', 'app.request_roadmap_draft(uuid, uuid)',
    'app.roadmap_draft_state(uuid, uuid)', 'app.roadmap_drafts_today()', 'app.roadmap_inputs(uuid, uuid)',
    'app.save_roadmap_drafts(uuid, uuid, uuid, jsonb, text)',
    'app.submit_public_diagnostic(text, jsonb, text, text, text, text)',
    'app.submit_org_diagnostic(uuid, jsonb)', 'app.task_for_roadmap_item(uuid)',
    'app.approve_roadmap_items(uuid[])', 'app.set_roadmap_status(uuid, text)', 'app.mark_roadmap_sent(uuid)',
    'app.convert_lead(uuid, uuid)', 'app.start_task(uuid, text)', 'app.close_task(uuid, text)',
    'app.tasks_follow_service_request()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.is_diagnostic_area(text), app.is_barrier(text), app.is_lifecycle_stage(text),
  app.is_workspace_path(text), app.valid_diagnostic_options(jsonb), app.valid_evidence(jsonb),
  app.add_business_days(date, integer), app.can_work_task(uuid), app.diagnostic_questions_version()
  TO app_definer, app_user;

-- Only what the API calls directly (and what policies call).
GRANT EXECUTE ON FUNCTION
  app.diagnostic_questions_for(text), app.score_diagnostic(text, jsonb),
  app.request_roadmap_draft(uuid, uuid), app.roadmap_draft_state(uuid, uuid), app.roadmap_drafts_today(),
  app.roadmap_inputs(uuid, uuid), app.save_roadmap_drafts(uuid, uuid, uuid, jsonb, text),
  app.submit_public_diagnostic(text, jsonb, text, text, text, text), app.submit_org_diagnostic(uuid, jsonb),
  app.approve_roadmap_items(uuid[]), app.set_roadmap_status(uuid, text), app.mark_roadmap_sent(uuid),
  app.convert_lead(uuid, uuid), app.start_task(uuid, text), app.close_task(uuid, text)
  TO app_user;
