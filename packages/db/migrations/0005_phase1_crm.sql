-- 0005: Phase 1. Operating profile, contacts (tags, custom fields, relationships,
-- saved segments), pipelines and items, the activity timeline, forms and
-- submissions, files, service requests and the studio time ledger.
--
-- Who sees what (the permission table, enforced here):
--   owner, manager, studio admin with support access   every record in the org
--   staff                                              records assigned to them; may create and update those
--   volunteer                                          records assigned to them; may add internal notes only
--   member (portal)                                    their own contact, their dependents (guardian), their
--                                                      items, and activities/files explicitly shared with them
-- These tables do not use app.enable_org_rls (which lets every workspace role see
-- every row); each has its own narrower policies.

ALTER TABLE organizations ADD COLUMN launched_at timestamptz;

------------------------------------------------------------------------------
-- Helpers
------------------------------------------------------------------------------

CREATE FUNCTION app.in_org(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT p_org IS NOT NULL AND p_org = app.current_org_id() $$;

-- Owner, manager, or a studio admin holding support access: sees everything in the org.
CREATE FUNCTION app.can_manage(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$
    SELECT app.in_org(p_org)
       AND (app.has_role(p_org, '{owner,manager}') OR app.has_support_access(p_org))
  $$;

-- The caller holds one of these roles in the org in context.
CREATE FUNCTION app.acts_as(p_org uuid, p_roles member_role[]) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.in_org(p_org) AND app.has_role(p_org, p_roles) $$;

-- Rejects field names and labels that would collect what the platform must never hold.
CREATE FUNCTION app.is_forbidden_field(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$
    SELECT replace(lower(coalesce(p_text, '')), '_', ' ') ~
      '(social security|\mssn|\mitin\M|tax return|bank account|routing number|card number|credit card|debit card|\mcvv|\mcvc\M|card security code)'
  $$;

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

CREATE TABLE operating_profiles (
  org_id       uuid PRIMARY KEY REFERENCES organizations(id),
  answers      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(answers) = 'object'),
  current_step text,
  completed_at timestamptz,
  applied_at   timestamptz,
  updated_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER operating_profiles_touch BEFORE UPDATE ON operating_profiles
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE contacts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id),
  kind              text NOT NULL DEFAULT 'person' CHECK (kind IN ('person', 'organization')),
  contact_type      text NOT NULL DEFAULT 'client' CHECK (contact_type ~ '^[a-z][a-z0-9_]{0,39}$'),
  first_name        text NOT NULL DEFAULT '' CHECK (length(first_name) <= 100),
  last_name         text NOT NULL DEFAULT '' CHECK (length(last_name) <= 100),
  organization_name text NOT NULL DEFAULT '' CHECK (length(organization_name) <= 200),
  email             citext CHECK (email IS NULL OR (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length(email) <= 254)),
  phone             text CHECK (phone IS NULL OR phone ~ '^\+?[0-9 ().-]{7,25}$'),
  address_line1     text CHECK (length(address_line1) <= 200),
  address_line2     text CHECK (length(address_line2) <= 200),
  city              text CHECK (length(city) <= 100),
  region            text CHECK (length(region) <= 100),
  postal_code       text CHECK (length(postal_code) <= 20),
  preferred_language text CHECK (length(preferred_language) <= 40),
  is_minor          boolean NOT NULL DEFAULT false,
  custom_fields     jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields) = 'object'),
  assigned_to       uuid REFERENCES users(id),
  portal_user_id    uuid REFERENCES users(id),
  source            text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'form', 'import', 'portal')),
  merged_into       uuid,
  archived_at       timestamptz,
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, portal_user_id),
  FOREIGN KEY (org_id, merged_into) REFERENCES contacts (org_id, id),
  CONSTRAINT contacts_named CHECK (btrim(first_name || last_name || organization_name) <> '' OR email IS NOT NULL),
  -- Youth data: guardians register minors; children never get accounts; minimum fields only.
  CONSTRAINT contacts_minor_minimum CHECK (NOT is_minor OR (
    email IS NULL AND phone IS NULL AND address_line1 IS NULL AND address_line2 IS NULL
    AND portal_user_id IS NULL)),
  CONSTRAINT contacts_not_merged_into_self CHECK (merged_into IS DISTINCT FROM id)
);
CREATE INDEX contacts_org_email ON contacts (org_id, email);
CREATE INDEX contacts_org_name ON contacts (org_id, last_name, first_name);
CREATE INDEX contacts_org_assigned ON contacts (org_id, assigned_to);
CREATE TRIGGER contacts_touch BEFORE UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- contact_id is <kind> of related_contact_id: "Pat is guardian of Jamie".
CREATE TABLE contact_relationships (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  contact_id         uuid NOT NULL,
  related_contact_id uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('guardian', 'household', 'emergency_contact', 'other')),
  note               text CHECK (length(note) <= 200),
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, related_contact_id) REFERENCES contacts (org_id, id),
  CHECK (contact_id <> related_contact_id),
  UNIQUE (contact_id, related_contact_id, kind)
);
CREATE INDEX contact_relationships_related ON contact_relationships (related_contact_id);

CREATE TABLE tags (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  name       citext NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 50),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, name)
);

CREATE TABLE contact_tags (
  org_id     uuid NOT NULL REFERENCES organizations(id),
  contact_id uuid NOT NULL,
  tag_id     uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contact_id, tag_id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, tag_id) REFERENCES tags (org_id, id) ON DELETE CASCADE
);
CREATE INDEX contact_tags_tag ON contact_tags (tag_id);

CREATE TABLE custom_fields (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  entity     text NOT NULL CHECK (entity IN ('contact', 'item')),
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label      text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 80),
  field_type text NOT NULL CHECK (field_type IN ('text', 'long_text', 'number', 'date', 'select', 'checkbox')),
  options    text[] NOT NULL DEFAULT '{}',
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, entity, key),
  CHECK (NOT app.is_forbidden_field(key) AND NOT app.is_forbidden_field(label))
);

CREATE TABLE saved_segments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  owner_user_id uuid NOT NULL REFERENCES users(id),
  entity        text NOT NULL DEFAULT 'contact' CHECK (entity IN ('contact', 'item')),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  filters       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(filters) = 'object'),
  shared        boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER saved_segments_touch BEFORE UPDATE ON saved_segments FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE pipelines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  key         text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  kind        text NOT NULL CHECK (kind IN ('case', 'sales', 'job')),
  is_default  boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, key)
);
CREATE UNIQUE INDEX pipelines_one_default ON pipelines (org_id) WHERE is_default;

CREATE TABLE stages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  pipeline_id    uuid NOT NULL,
  key            text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  -- What the member sees in the portal and in status emails.
  portal_label   text NOT NULL CHECK (length(btrim(portal_label)) BETWEEN 1 AND 60),
  category       text NOT NULL DEFAULT 'open' CHECK (category IN ('open', 'won', 'lost', 'closed')),
  notify_contact boolean NOT NULL DEFAULT false,
  sort_order     integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, pipeline_id) REFERENCES pipelines (org_id, id),
  UNIQUE (pipeline_id, id),
  UNIQUE (pipeline_id, key)
);

CREATE TABLE items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  number           integer NOT NULL,
  pipeline_id      uuid NOT NULL,
  stage_id         uuid NOT NULL,
  title            text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description      text CHECK (length(description) <= 10000),
  contact_id       uuid,
  assigned_to      uuid REFERENCES users(id),
  priority         text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  value_cents      integer CHECK (value_cents >= 0),
  due_on           date,
  custom_fields    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields) = 'object'),
  source           text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'form', 'import', 'portal')),
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  closed_at        timestamptz,
  archived_at      timestamptz,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, number),
  FOREIGN KEY (org_id, pipeline_id) REFERENCES pipelines (org_id, id),
  FOREIGN KEY (pipeline_id, stage_id) REFERENCES stages (pipeline_id, id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX items_org_stage ON items (org_id, stage_id);
CREATE INDEX items_org_assigned ON items (org_id, assigned_to);
CREATE INDEX items_org_contact ON items (org_id, contact_id);
CREATE TRIGGER items_touch BEFORE UPDATE ON items FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- The timeline. Notes default to internal; sensitive notes can never be shared.
CREATE TABLE activities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  contact_id uuid,
  item_id    uuid,
  kind       text NOT NULL CHECK (kind IN ('note', 'status_change', 'email', 'submission', 'system', 'merge', 'file')),
  visibility text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal', 'shared')),
  sensitive  boolean NOT NULL DEFAULT false,
  body       text NOT NULL DEFAULT '' CHECK (length(body) <= 10000),
  metadata   jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, item_id) REFERENCES items (org_id, id),
  CHECK (contact_id IS NOT NULL OR item_id IS NOT NULL),
  CONSTRAINT activities_sensitive_internal CHECK (NOT sensitive OR visibility = 'internal')
);
CREATE INDEX activities_item ON activities (org_id, item_id, created_at);
CREATE INDEX activities_contact ON activities (org_id, contact_id, created_at);

CREATE TABLE forms (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  slug            citext NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 63),
  title           text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  intro           text NOT NULL DEFAULT '' CHECK (length(intro) <= 2000),
  submit_label    text NOT NULL DEFAULT 'Send my request' CHECK (length(btrim(submit_label)) BETWEEN 1 AND 40
                  AND lower(btrim(submit_label)) <> 'submit'),
  success_message text NOT NULL DEFAULT 'Thanks. We have your request and will be in touch.'
                  CHECK (length(success_message) <= 1000),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  creates_item    boolean NOT NULL DEFAULT true,
  pipeline_id     uuid,
  contact_type    text NOT NULL DEFAULT 'client' CHECK (contact_type ~ '^[a-z][a-z0-9_]{0,39}$'),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, slug),
  FOREIGN KEY (org_id, pipeline_id) REFERENCES pipelines (org_id, id)
);
CREATE TRIGGER forms_touch BEFORE UPDATE ON forms FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE form_fields (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  form_id         uuid NOT NULL,
  key             text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label           text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 500),
  help            text NOT NULL DEFAULT '' CHECK (length(help) <= 500),
  field_type      text NOT NULL CHECK (field_type IN
                    ('text', 'long_text', 'email', 'phone', 'number', 'date', 'select', 'multi_select',
                     'checkbox', 'consent')),
  maps_to         text CHECK (maps_to IN ('first_name', 'last_name', 'organization_name', 'email', 'phone',
                    'address_line1', 'city', 'region', 'postal_code', 'preferred_language',
                    'item_title', 'item_description')),
  consent_channel text CHECK (consent_channel IN ('email', 'sms')),
  required        boolean NOT NULL DEFAULT false,
  options         text[] NOT NULL DEFAULT '{}',
  -- Show this field only when another field has a given answer: {"field": "need", "equals": "Rent"}.
  show_if         jsonb CHECK (show_if IS NULL OR (jsonb_typeof(show_if) = 'object' AND show_if ? 'field' AND show_if ? 'equals')),
  sort_order      integer NOT NULL DEFAULT 0,
  FOREIGN KEY (org_id, form_id) REFERENCES forms (org_id, id) ON DELETE CASCADE,
  UNIQUE (form_id, key),
  CHECK ((field_type = 'consent') = (consent_channel IS NOT NULL)),
  CHECK (field_type <> 'consent' OR maps_to IS NULL),
  CHECK (NOT app.is_forbidden_field(key) AND NOT app.is_forbidden_field(label))
);

-- Consent (wording shown, answer, time) is kept on each submission until the
-- Phase 3 consents table exists; it is then copied over.
CREATE TABLE submissions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid NOT NULL REFERENCES organizations(id),
  form_id              uuid NOT NULL,
  contact_id           uuid,
  item_id              uuid,
  answers              jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  consents             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(consents) = 'array'),
  submitted_by_user_id uuid REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, form_id) REFERENCES forms (org_id, id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, item_id) REFERENCES items (org_id, id)
);
CREATE INDEX submissions_org_time ON submissions (org_id, created_at DESC);
CREATE INDEX submissions_contact ON submissions (org_id, contact_id, created_at DESC);

CREATE TABLE files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  storage_key  text NOT NULL UNIQUE,
  filename     text NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 255),
  content_type text NOT NULL CHECK (length(content_type) <= 100),
  size_bytes   integer NOT NULL CHECK (size_bytes >= 0),
  contact_id   uuid,
  item_id      uuid,
  visibility   text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal', 'shared')),
  uploaded_by  uuid REFERENCES users(id),
  deleted_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  FOREIGN KEY (org_id, item_id) REFERENCES items (org_id, id),
  CHECK (storage_key LIKE 'orgs/' || org_id::text || '/%')
);
CREATE INDEX files_item ON files (org_id, item_id);
CREATE INDEX files_contact ON files (org_id, contact_id);

-- Work an organization asks the studio to do.
CREATE TABLE service_requests (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                    uuid NOT NULL REFERENCES organizations(id),
  title                     text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  details                   text NOT NULL DEFAULT '' CHECK (length(details) <= 5000),
  status                    text NOT NULL DEFAULT 'requested' CHECK (status IN
                              ('requested', 'awaiting_approval', 'approved', 'in_progress', 'done', 'declined', 'cancelled')),
  requested_by              uuid REFERENCES users(id),
  estimate_minutes          integer CHECK (estimate_minutes > 0),
  scope_note                text CHECK (length(scope_note) <= 2000),
  estimated_overage_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_overage_minutes >= 0),
  overage_rate_cents_per_hour integer CHECK (overage_rate_cents_per_hour >= 0),
  approved_overage_minutes  integer NOT NULL DEFAULT 0 CHECK (approved_overage_minutes >= 0),
  approval_kind             text CHECK (approval_kind IN ('within_allowance', 'onboarding', 'written')),
  approval_text             text CHECK (length(approval_text) <= 2000),
  approved_by               uuid REFERENCES users(id),
  approved_at               timestamptz,
  closed_reason             text CHECK (length(closed_reason) <= 1000),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);
CREATE INDEX service_requests_org ON service_requests (org_id, created_at DESC);
CREATE TRIGGER service_requests_touch BEFORE UPDATE ON service_requests FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE studio_time_entries (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  service_request_id uuid,
  work_date          date NOT NULL,
  minutes            integer NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  category           text NOT NULL CHECK (category IN ('onboarding', 'plan')),
  allowance_minutes  integer NOT NULL CHECK (allowance_minutes >= 0),
  overage_minutes    integer NOT NULL CHECK (overage_minutes >= 0),
  period_start       date,
  description        text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 1000),
  created_by         uuid REFERENCES users(id),
  voided_at          timestamptz,
  void_reason        text CHECK (length(void_reason) <= 500),
  created_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, service_request_id) REFERENCES service_requests (org_id, id),
  CHECK (allowance_minutes + overage_minutes = minutes),
  CHECK (category = 'plan' OR overage_minutes = 0)
);
CREATE INDEX studio_time_org_period ON studio_time_entries (org_id, period_start);

-- Public form throttling. Keys are hashes; no raw IP addresses are stored.
CREATE TABLE form_rate_limits (
  key          text PRIMARY KEY CHECK (length(key) <= 200),
  window_start timestamptz NOT NULL,
  hits         integer NOT NULL
);

------------------------------------------------------------------------------
-- Definer helpers used by policies (they read rows the caller may not see, so
-- policies do not recurse into each other).
------------------------------------------------------------------------------

CREATE FUNCTION app.is_org_worker(p_org uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
      WHERE m.org_id = p_org AND m.user_id = p_user AND m.status <> 'removed'
        AND u.disabled_at IS NULL AND m.role IN ('owner', 'manager', 'staff', 'volunteer'))
  $$;

-- An item in the org in context that is assigned to the caller.
CREATE FUNCTION app.is_my_item(p_item uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.items i
      WHERE i.id = p_item AND i.org_id = app.current_org_id() AND i.assigned_to = app.me())
  $$;

-- A contact the caller is assigned to, or who has an item assigned to the caller.
CREATE FUNCTION app.assignee_sees_contact(p_contact uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = p_contact AND c.org_id = app.current_org_id()
        AND (c.assigned_to = app.me()
             OR EXISTS (SELECT 1 FROM public.items i
                        WHERE i.contact_id = c.id AND i.org_id = c.org_id AND i.assigned_to = app.me())))
  $$;

-- A portal member's own contact record(s) plus the people they are guardian of.
CREATE FUNCTION app.my_contact_ids(p_org uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    WITH mine AS (
      SELECT c.id FROM public.contacts c
      WHERE c.org_id = p_org AND app.in_org(p_org) AND app.me() IS NOT NULL
        AND c.portal_user_id = app.me() AND c.merged_into IS NULL AND c.archived_at IS NULL)
    SELECT id FROM mine
    UNION
    SELECT r.related_contact_id FROM public.contact_relationships r
    JOIN mine ON r.contact_id = mine.id
    JOIN public.contacts d ON d.id = r.related_contact_id AND d.merged_into IS NULL AND d.archived_at IS NULL
    WHERE r.kind = 'guardian' AND r.org_id = p_org
  $$;

CREATE FUNCTION app.member_owns_item(p_item uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.items i
      WHERE i.id = p_item AND i.org_id = app.current_org_id() AND i.archived_at IS NULL
        AND i.contact_id IN (SELECT app.my_contact_ids(i.org_id)))
  $$;

------------------------------------------------------------------------------
-- Triggers
------------------------------------------------------------------------------

-- Runs as the caller (not a definer) so it can tell the API apart from the
-- permission-checked functions, which run as app_definer.
CREATE FUNCTION app.contacts_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.assigned_to IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to)
       AND NOT app.is_org_worker(NEW.org_id, NEW.assigned_to) THEN
      RAISE EXCEPTION 'assignee_not_in_org' USING ERRCODE = 'PB422';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF NEW.org_id <> OLD.org_id THEN
        RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
      END IF;
      -- Only owners and managers reassign.
      IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
         AND current_user = 'app_user' AND NOT app.can_manage(NEW.org_id) THEN
        RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
      END IF;
    END IF;
    IF NEW.portal_user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.portal_user_id IS DISTINCT FROM OLD.portal_user_id)
       AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.org_id = NEW.org_id
                       AND m.user_id = NEW.portal_user_id AND m.role = 'member' AND m.status <> 'removed') THEN
      RAISE EXCEPTION 'portal_user_not_member' USING ERRCODE = 'PB422';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER contacts_guard BEFORE INSERT OR UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION app.contacts_guard();

-- A guardian must be an adult record.
CREATE FUNCTION app.relationships_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.kind = 'guardian' AND EXISTS (SELECT 1 FROM public.contacts WHERE id = NEW.contact_id AND is_minor) THEN
      RAISE EXCEPTION 'guardian_is_minor' USING ERRCODE = 'PB422';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER relationships_guard BEFORE INSERT OR UPDATE ON contact_relationships
  FOR EACH ROW EXECUTE FUNCTION app.relationships_guard();

-- Item numbers are per organization (R-1, R-2, ...) and assigned here, never by the caller.
CREATE FUNCTION app.items_before() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_category text;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      PERFORM pg_advisory_xact_lock(hashtext('items:' || NEW.org_id::text));
      SELECT coalesce(max(number), 0) + 1 INTO NEW.number FROM public.items WHERE org_id = NEW.org_id;
      NEW.stage_changed_at := now();
    ELSE
      IF NEW.org_id <> OLD.org_id OR NEW.number <> OLD.number THEN
        RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
      END IF;
      IF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
        NEW.stage_changed_at := now();
      END IF;
    END IF;
    IF NEW.assigned_to IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to)
       AND NOT app.is_org_worker(NEW.org_id, NEW.assigned_to) THEN
      RAISE EXCEPTION 'assignee_not_in_org' USING ERRCODE = 'PB422';
    END IF;
    SELECT category INTO v_category FROM public.stages WHERE id = NEW.stage_id;
    IF v_category = 'open' THEN
      NEW.closed_at := NULL;
    ELSIF TG_OP = 'INSERT' OR NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
      NEW.closed_at := now();
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER items_before BEFORE INSERT OR UPDATE ON items FOR EACH ROW EXECUTE FUNCTION app.items_before();

-- Every stage change goes on the timeline, shared, so members can follow their status.
CREATE FUNCTION app.items_after_stage() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_from public.stages%ROWTYPE; v_to public.stages%ROWTYPE;
  BEGIN
    SELECT * INTO v_from FROM public.stages WHERE id = OLD.stage_id;
    SELECT * INTO v_to FROM public.stages WHERE id = NEW.stage_id;
    INSERT INTO public.activities (org_id, contact_id, item_id, kind, visibility, body, metadata, created_by)
    VALUES (NEW.org_id, NEW.contact_id, NEW.id, 'status_change', 'shared', v_to.portal_label,
            jsonb_build_object('from_stage', v_from.key, 'to_stage', v_to.key,
                               'from_name', v_from.name, 'to_name', v_to.name),
            app.me());
    RETURN NULL;
  END
  $$;
CREATE TRIGGER items_after_stage AFTER UPDATE OF stage_id ON items
  FOR EACH ROW WHEN (OLD.stage_id IS DISTINCT FROM NEW.stage_id) EXECUTE FUNCTION app.items_after_stage();

-- Activities on an item always carry the item's contact.
CREATE FUNCTION app.activities_before() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.item_id IS NOT NULL THEN
      SELECT contact_id INTO NEW.contact_id FROM public.items WHERE id = NEW.item_id AND org_id = NEW.org_id;
      IF NEW.contact_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.items WHERE id = NEW.item_id AND org_id = NEW.org_id) THEN
        RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER activities_before BEFORE INSERT ON activities FOR EACH ROW EXECUTE FUNCTION app.activities_before();

-- New organizations get a default pipeline that fits their type.
CREATE FUNCTION app.provision_org_defaults(p_org uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_type org_type; v_pipeline uuid;
  BEGIN
    SELECT type INTO v_type FROM public.organizations WHERE id = p_org;
    IF v_type IS NULL OR v_type = 'studio' OR EXISTS (SELECT 1 FROM public.pipelines WHERE org_id = p_org) THEN
      RETURN;
    END IF;
    IF v_type = 'nonprofit' THEN
      INSERT INTO public.pipelines (org_id, key, name, kind, is_default)
      VALUES (p_org, 'requests', 'Requests', 'case', true) RETURNING id INTO v_pipeline;
      INSERT INTO public.stages (org_id, pipeline_id, key, name, portal_label, category, notify_contact, sort_order) VALUES
        (p_org, v_pipeline, 'submitted',   'Submitted',   'Received',     'open',   true, 1),
        (p_org, v_pipeline, 'reviewing',   'Reviewing',   'Under review', 'open',   true, 2),
        (p_org, v_pipeline, 'in_progress', 'In progress', 'In progress',  'open',   true, 3),
        (p_org, v_pipeline, 'resolved',    'Resolved',    'Resolved',     'closed', true, 4);
    ELSE
      INSERT INTO public.pipelines (org_id, key, name, kind, is_default)
      VALUES (p_org, 'sales', 'Sales', 'sales', true) RETURNING id INTO v_pipeline;
      INSERT INTO public.stages (org_id, pipeline_id, key, name, portal_label, category, notify_contact, sort_order) VALUES
        (p_org, v_pipeline, 'new_lead',  'New lead',  'Received',        'open', false, 1),
        (p_org, v_pipeline, 'contacted', 'Contacted', 'In conversation', 'open', false, 2),
        (p_org, v_pipeline, 'proposal',  'Proposal',  'Proposal sent',   'open', false, 3),
        (p_org, v_pipeline, 'won',       'Won',       'Confirmed',       'won',  false, 4),
        (p_org, v_pipeline, 'lost',      'Lost',      'Closed',          'lost', false, 5);
    END IF;
  END
  $$;

CREATE FUNCTION app.organizations_after_insert() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ BEGIN PERFORM app.provision_org_defaults(NEW.id); RETURN NULL; END $$;
CREATE TRIGGER organizations_defaults AFTER INSERT ON organizations
  FOR EACH ROW EXECUTE FUNCTION app.organizations_after_insert();

------------------------------------------------------------------------------
-- Permission-checked actions
------------------------------------------------------------------------------

-- Throttle: true if this hit is within the limit.
CREATE FUNCTION app.hit_rate_limit(p_key text, p_max integer, p_window_seconds integer) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_hits integer;
  BEGIN
    INSERT INTO public.form_rate_limits AS r (key, window_start, hits) VALUES (p_key, now(), 1)
    ON CONFLICT (key) DO UPDATE SET
      hits = CASE WHEN r.window_start < now() - make_interval(secs => p_window_seconds) THEN 1 ELSE r.hits + 1 END,
      window_start = CASE WHEN r.window_start < now() - make_interval(secs => p_window_seconds) THEN now() ELSE r.window_start END
    RETURNING hits INTO v_hits;
    DELETE FROM public.form_rate_limits WHERE window_start < now() - interval '1 day';
    RETURN v_hits <= p_max;
  END
  $$;

-- A published form, as the public (or a portal member) may see it.
CREATE FUNCTION app.public_form(p_org_slug text, p_form_slug text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'slug', f.slug::text, 'title', f.title, 'intro', f.intro, 'submitLabel', f.submit_label,
      'fields', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'key', ff.key, 'label', ff.label, 'help', ff.help, 'type', ff.field_type,
          'required', ff.required, 'options', to_jsonb(ff.options), 'showIf', ff.show_if,
          'consentChannel', ff.consent_channel) ORDER BY ff.sort_order, ff.key)
        FROM public.form_fields ff WHERE ff.form_id = f.id), '[]'::jsonb))
    FROM public.forms f JOIN public.organizations o ON o.id = f.org_id
    WHERE o.slug = p_org_slug::citext AND o.status IN ('onboarding', 'active') AND o.type <> 'studio'
      AND f.slug = p_form_slug::citext AND f.status = 'published'
  $$;

CREATE FUNCTION app.public_forms(p_org_slug text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('slug', f.slug::text, 'title', f.title, 'intro', f.intro)
                              ORDER BY f.title), '[]'::jsonb)
    FROM public.forms f JOIN public.organizations o ON o.id = f.org_id
    WHERE o.slug = p_org_slug::citext AND o.status IN ('onboarding', 'active') AND o.type <> 'studio'
      AND f.status = 'published'
  $$;

-- Origins allowed to embed this organization's widgets (set by the studio).
CREATE FUNCTION app.widget_origins(p_org_slug text) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT coalesce(ARRAY(SELECT jsonb_array_elements_text(o.settings -> 'widget_origins')), '{}')
    FROM public.organizations o
    WHERE o.slug = p_org_slug::citext AND jsonb_typeof(o.settings -> 'widget_origins') = 'array'
  $$;

-- Takes a form submission from the public or a signed-in portal member.
-- Links to an existing contact by portal account or email (never overwriting
-- what is on file), otherwise creates one; opens an item if the form does so.
CREATE FUNCTION app.submit_form(p_org_slug text, p_form_slug text, p_answers jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org      public.organizations%ROWTYPE;
    v_form     public.forms%ROWTYPE;
    f          public.form_fields%ROWTYPE;
    v_val      jsonb;
    v_text     text;
    v_clean    jsonb := '{}';
    v_consents jsonb := '[]';
    v_map      jsonb := '{}';
    v_user     uuid := app.me();
    v_contact  uuid;
    v_item     uuid;
    v_number   integer;
    v_pipeline uuid;
    v_stage    uuid;
    v_sub      uuid;
    v_email    text;
    v_first    text;
  BEGIN
    SELECT * INTO v_org FROM public.organizations
    WHERE slug = p_org_slug::citext AND status IN ('onboarding', 'active') AND type <> 'studio';
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    SELECT * INTO v_form FROM public.forms
    WHERE org_id = v_org.id AND slug = p_form_slug::citext AND status = 'published';
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'invalid_answers' USING ERRCODE = 'PB422';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_answers) k
               WHERE k NOT IN (SELECT key FROM public.form_fields WHERE form_id = v_form.id)) THEN
      RAISE EXCEPTION 'unknown_field' USING ERRCODE = 'PB422';
    END IF;

    FOR f IN SELECT * FROM public.form_fields WHERE form_id = v_form.id ORDER BY sort_order, key LOOP
      v_val := p_answers -> f.key;
      IF f.show_if IS NOT NULL
         AND (p_answers -> (f.show_if ->> 'field')) IS DISTINCT FROM (f.show_if -> 'equals') THEN
        CONTINUE;  -- hidden by its condition: neither required nor kept
      END IF;
      IF f.field_type = 'consent' THEN
        IF f.required AND v_val IS DISTINCT FROM 'true'::jsonb THEN
          RAISE EXCEPTION 'missing_required:%', f.key USING ERRCODE = 'PB422';
        END IF;
        v_consents := v_consents || jsonb_build_array(jsonb_build_object(
          'channel', f.consent_channel, 'wording', f.label, 'field', f.key,
          'granted', v_val IS NOT DISTINCT FROM 'true'::jsonb, 'at', now()));
        CONTINUE;
      END IF;
      IF v_val IS NULL OR v_val = 'null'::jsonb OR v_val = '""'::jsonb OR v_val = '[]'::jsonb
         OR v_val = 'false'::jsonb AND f.field_type = 'checkbox' AND f.required THEN
        IF f.required THEN
          RAISE EXCEPTION 'missing_required:%', f.key USING ERRCODE = 'PB422';
        END IF;
        CONTINUE;
      END IF;
      v_clean := v_clean || jsonb_build_object(f.key, v_val);
      IF f.maps_to IS NOT NULL AND jsonb_typeof(v_val) = 'string' THEN
        v_text := btrim(v_val #>> '{}');
        v_map := v_map || jsonb_build_object(f.maps_to, v_text);
      END IF;
    END LOOP;

    v_email := lower(nullif(v_map ->> 'email', ''));

    IF v_user IS NOT NULL THEN
      SELECT c.id INTO v_contact FROM public.contacts c
      WHERE c.org_id = v_org.id AND c.portal_user_id = v_user AND c.merged_into IS NULL;
    END IF;
    IF v_contact IS NULL AND v_email IS NOT NULL THEN
      SELECT c.id INTO v_contact FROM public.contacts c
      WHERE c.org_id = v_org.id AND c.email = v_email::citext AND c.merged_into IS NULL
        AND c.archived_at IS NULL
      ORDER BY c.created_at LIMIT 1;
    END IF;
    IF v_contact IS NULL THEN
      IF coalesce(v_map ->> 'first_name', '') || coalesce(v_map ->> 'last_name', '')
         || coalesce(v_map ->> 'organization_name', '') = '' AND v_email IS NULL THEN
        RAISE EXCEPTION 'missing_contact_details' USING ERRCODE = 'PB422';
      END IF;
      INSERT INTO public.contacts (org_id, contact_type, first_name, last_name, organization_name, email, phone,
                                   address_line1, city, region, postal_code, preferred_language, source,
                                   kind)
      VALUES (v_org.id, v_form.contact_type, coalesce(v_map ->> 'first_name', ''),
              coalesce(v_map ->> 'last_name', ''), coalesce(v_map ->> 'organization_name', ''),
              v_email, nullif(v_map ->> 'phone', ''), nullif(v_map ->> 'address_line1', ''),
              nullif(v_map ->> 'city', ''), nullif(v_map ->> 'region', ''),
              nullif(v_map ->> 'postal_code', ''), nullif(v_map ->> 'preferred_language', ''),
              CASE WHEN v_user IS NULL THEN 'form' ELSE 'portal' END,
              CASE WHEN coalesce(v_map ->> 'first_name', '') || coalesce(v_map ->> 'last_name', '') = ''
                        AND coalesce(v_map ->> 'organization_name', '') <> '' THEN 'organization' ELSE 'person' END)
      RETURNING id INTO v_contact;
    END IF;

    IF v_form.creates_item THEN
      v_pipeline := coalesce(v_form.pipeline_id,
        (SELECT id FROM public.pipelines WHERE org_id = v_org.id AND is_default));
      SELECT id INTO v_stage FROM public.stages WHERE pipeline_id = v_pipeline ORDER BY sort_order LIMIT 1;
      IF v_stage IS NULL THEN RAISE EXCEPTION 'no_pipeline' USING ERRCODE = 'PB409'; END IF;
      INSERT INTO public.items (org_id, pipeline_id, stage_id, title, description, contact_id, source)
      VALUES (v_org.id, v_pipeline, v_stage,
              left(coalesce(nullif(v_map ->> 'item_title', ''), v_form.title), 200),
              nullif(v_map ->> 'item_description', ''), v_contact,
              CASE WHEN v_user IS NULL THEN 'form' ELSE 'portal' END)
      RETURNING id, number INTO v_item, v_number;
    END IF;

    INSERT INTO public.submissions (org_id, form_id, contact_id, item_id, answers, consents, submitted_by_user_id)
    VALUES (v_org.id, v_form.id, v_contact, v_item, v_clean, v_consents, v_user)
    RETURNING id INTO v_sub;

    INSERT INTO public.activities (org_id, contact_id, item_id, kind, visibility, body, metadata, created_by)
    VALUES (v_org.id, v_contact, v_item, 'submission', 'internal', 'Sent the "' || v_form.title || '" form.',
            jsonb_build_object('submission_id', v_sub, 'form', v_form.slug::text), v_user);
    IF v_item IS NOT NULL THEN
      INSERT INTO public.activities (org_id, contact_id, item_id, kind, visibility, body, created_by)
      VALUES (v_org.id, v_contact, v_item, 'system', 'shared', 'We received your request.', v_user);
    END IF;

    SELECT coalesce(nullif(first_name, ''), organization_name) INTO v_first FROM public.contacts WHERE id = v_contact;
    RETURN jsonb_build_object(
      'submissionId', v_sub, 'itemNumber', v_number, 'email', v_email, 'firstName', v_first,
      'orgName', v_org.name, 'orgSlug', v_org.slug::text, 'formTitle', v_form.title,
      'successMessage', v_form.success_message);
  END
  $$;

-- Owners and managers (or support) give a contact portal access. Never automatic.
CREATE FUNCTION app.invite_contact_to_portal(p_contact uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_c   public.contacts%ROWTYPE;
    v_mid uuid;
    v_uid uuid;
  BEGIN
    SELECT * INTO v_c FROM public.contacts WHERE id = p_contact AND org_id = app.current_org_id();
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF NOT app.can_manage(v_c.org_id) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF v_c.is_minor THEN RAISE EXCEPTION 'minors_have_no_accounts' USING ERRCODE = 'PB422'; END IF;
    IF v_c.email IS NULL THEN RAISE EXCEPTION 'contact_has_no_email' USING ERRCODE = 'PB422'; END IF;
    IF v_c.merged_into IS NOT NULL OR v_c.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'contact_archived' USING ERRCODE = 'PB409';
    END IF;
    IF v_c.portal_user_id IS NOT NULL THEN RAISE EXCEPTION 'already_invited' USING ERRCODE = 'PB409'; END IF;

    v_mid := app.invite_member(v_c.org_id, v_c.email::text,
                               btrim(v_c.first_name || ' ' || v_c.last_name), 'member');
    SELECT user_id INTO v_uid FROM public.memberships WHERE id = v_mid;
    IF EXISTS (SELECT 1 FROM public.contacts WHERE org_id = v_c.org_id AND portal_user_id = v_uid) THEN
      RAISE EXCEPTION 'account_linked_to_another_contact' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.contacts SET portal_user_id = v_uid WHERE id = v_c.id;
    PERFORM app.write_audit(v_c.org_id, 'contact.portal_invited', 'contacts', v_c.id::text, NULL,
                            jsonb_build_object('user_id', v_uid));
    RETURN jsonb_build_object('membershipId', v_mid, 'userId', v_uid, 'email', v_c.email::text);
  END
  $$;

-- Merges p_merge into p_keep: moves everything, fills blanks, keeps an audit trail.
CREATE FUNCTION app.merge_contacts(p_keep uuid, p_merge uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    k public.contacts%ROWTYPE;
    m public.contacts%ROWTYPE;
  BEGIN
    SELECT * INTO k FROM public.contacts WHERE id = p_keep AND org_id = app.current_org_id() FOR UPDATE;
    SELECT * INTO m FROM public.contacts WHERE id = p_merge AND org_id = app.current_org_id() FOR UPDATE;
    IF k.id IS NULL OR m.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF NOT app.can_manage(k.org_id) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF k.id = m.id OR k.merged_into IS NOT NULL OR m.merged_into IS NOT NULL THEN
      RAISE EXCEPTION 'cannot_merge' USING ERRCODE = 'PB409';
    END IF;
    IF k.is_minor <> m.is_minor THEN RAISE EXCEPTION 'cannot_merge_minor_and_adult' USING ERRCODE = 'PB409'; END IF;
    IF k.portal_user_id IS NOT NULL AND m.portal_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'both_have_portal_accounts' USING ERRCODE = 'PB409';
    END IF;

    UPDATE public.items SET contact_id = k.id WHERE contact_id = m.id;
    UPDATE public.activities SET contact_id = k.id WHERE contact_id = m.id;
    UPDATE public.files SET contact_id = k.id WHERE contact_id = m.id;
    UPDATE public.submissions SET contact_id = k.id WHERE contact_id = m.id;
    INSERT INTO public.contact_tags (org_id, contact_id, tag_id)
      SELECT org_id, k.id, tag_id FROM public.contact_tags WHERE contact_id = m.id
      ON CONFLICT DO NOTHING;
    DELETE FROM public.contact_tags WHERE contact_id = m.id;
    -- Relationships: repoint, then drop self-links and duplicates.
    DELETE FROM public.contact_relationships r
      WHERE (r.contact_id = m.id AND (r.related_contact_id = k.id OR EXISTS (
               SELECT 1 FROM public.contact_relationships x WHERE x.contact_id = k.id
               AND x.related_contact_id = r.related_contact_id AND x.kind = r.kind)))
         OR (r.related_contact_id = m.id AND (r.contact_id = k.id OR EXISTS (
               SELECT 1 FROM public.contact_relationships x WHERE x.related_contact_id = k.id
               AND x.contact_id = r.contact_id AND x.kind = r.kind)));
    UPDATE public.contact_relationships SET contact_id = k.id WHERE contact_id = m.id;
    UPDATE public.contact_relationships SET related_contact_id = k.id WHERE related_contact_id = m.id;

    UPDATE public.contacts SET portal_user_id = NULL, merged_into = k.id, archived_at = now() WHERE id = m.id;
    UPDATE public.contacts SET
      first_name = CASE WHEN first_name = '' THEN m.first_name ELSE first_name END,
      last_name = CASE WHEN last_name = '' THEN m.last_name ELSE last_name END,
      organization_name = CASE WHEN organization_name = '' THEN m.organization_name ELSE organization_name END,
      email = coalesce(email, m.email),
      phone = coalesce(phone, m.phone),
      address_line1 = coalesce(address_line1, m.address_line1),
      address_line2 = coalesce(address_line2, m.address_line2),
      city = coalesce(city, m.city),
      region = coalesce(region, m.region),
      postal_code = coalesce(postal_code, m.postal_code),
      preferred_language = coalesce(preferred_language, m.preferred_language),
      custom_fields = m.custom_fields || custom_fields,
      assigned_to = coalesce(assigned_to, m.assigned_to),
      portal_user_id = coalesce(portal_user_id, m.portal_user_id)
    WHERE id = k.id;

    INSERT INTO public.activities (org_id, contact_id, kind, visibility, body, metadata, created_by)
    VALUES (k.org_id, k.id, 'merge', 'internal', 'Merged a duplicate record into this one.',
            jsonb_build_object('merged_contact_id', m.id), app.me());
    PERFORM app.write_audit(k.org_id, 'contact.merged', 'contacts', k.id::text, NULL,
                            jsonb_build_object('merged_contact_id', m.id));
  END
  $$;

-- Applies a finished Operating Profile: labels and profile settings on the organization.
CREATE FUNCTION app.apply_operating_profile(p_org uuid, p_labels jsonb, p_settings jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT app.can_manage(p_org) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF jsonb_typeof(p_labels) <> 'object' OR jsonb_typeof(p_settings) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_each(p_labels) e
                  WHERE e.key NOT IN ('contact', 'contacts', 'item', 'items')
                     OR jsonb_typeof(e.value) <> 'string' OR length(e.value #>> '{}') NOT BETWEEN 1 AND 40) THEN
      RAISE EXCEPTION 'invalid_profile' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.organizations
    SET labels = labels || p_labels, settings = settings || jsonb_build_object('profile', p_settings)
    WHERE id = p_org;
    UPDATE public.operating_profiles SET applied_at = now() WHERE org_id = p_org;
    PERFORM app.write_audit(p_org, 'profile.applied', 'organizations', p_org::text, NULL,
                            jsonb_build_object('labels', p_labels));
  END
  $$;

------------------------------------------------------------------------------
-- Studio time: allowance, approvals and the ledger.
--
-- The monthly allowance (plans.studio_minutes) starts at launch. Periods run
-- from the launch date to the same day next month, in the org's time zone.
-- Unused minutes do not roll over. Work before launch is onboarding and does
-- not count. Time beyond the allowance is overage, billed at the plan's
-- overage rate, and only allowed once the client has approved it in writing.
------------------------------------------------------------------------------

CREATE FUNCTION app.can_see_studio_work(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.is_studio_admin() OR app.acts_as(p_org, '{owner,manager}') $$;

CREATE FUNCTION app.studio_period(p_org uuid, p_on date) RETURNS jsonb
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
    SELECT coalesce(studio_minutes, 0), coalesce((limits ->> 'overage_cents_per_hour')::integer, 10000)
      INTO v_allow, v_rate FROM public.plans WHERE code = v_org.plan_code;
    v_allow := coalesce(v_allow, 0);
    v_rate := coalesce(v_rate, 10000);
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

CREATE FUNCTION app.studio_time_summary(p_org uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_tz text;
  BEGIN
    IF NOT app.can_see_studio_work(p_org) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    SELECT timezone INTO v_tz FROM public.organizations WHERE id = p_org;
    RETURN app.studio_period(p_org, (now() AT TIME ZONE v_tz)::date);
  END
  $$;

-- The studio estimates a request. Within the allowance (or before launch) it is
-- approved as part of the plan; otherwise it waits for the client's written approval.
CREATE FUNCTION app.scope_service_request(p_id uuid, p_estimate_minutes integer, p_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    r        public.service_requests%ROWTYPE;
    v_period jsonb;
    v_tz     text;
    v_over   integer;
    v_kind   text;
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    SELECT * INTO r FROM public.service_requests WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF r.status NOT IN ('requested', 'awaiting_approval') THEN
      RAISE EXCEPTION 'already_scoped' USING ERRCODE = 'PB409';
    END IF;
    IF p_estimate_minutes IS NULL OR p_estimate_minutes < 1 OR p_estimate_minutes > 100000 THEN
      RAISE EXCEPTION 'invalid_estimate' USING ERRCODE = 'PB422';
    END IF;
    SELECT timezone INTO v_tz FROM public.organizations WHERE id = r.org_id;
    v_period := app.studio_period(r.org_id, (now() AT TIME ZONE v_tz)::date);
    IF NOT (v_period ->> 'launched')::boolean OR coalesce((v_period ->> 'beforeLaunch')::boolean, false) THEN
      v_over := 0; v_kind := 'onboarding';
    ELSE
      v_over := greatest(p_estimate_minutes - (v_period ->> 'remainingMinutes')::integer, 0);
      v_kind := CASE WHEN v_over = 0 THEN 'within_allowance' END;
    END IF;
    UPDATE public.service_requests SET
      estimate_minutes = p_estimate_minutes,
      scope_note = nullif(btrim(coalesce(p_note, '')), ''),
      estimated_overage_minutes = v_over,
      overage_rate_cents_per_hour = (v_period ->> 'overageCentsPerHour')::integer,
      status = CASE WHEN v_over = 0 THEN 'approved' ELSE 'awaiting_approval' END,
      approval_kind = v_kind,
      approved_at = CASE WHEN v_over = 0 THEN now() END,
      approved_by = NULL, approval_text = NULL, approved_overage_minutes = 0
    WHERE id = r.id;
    PERFORM set_config('app.org_id', r.org_id::text, true);
    PERFORM app.write_audit(r.org_id, 'service_request.scoped', 'service_requests', r.id::text, NULL,
      jsonb_build_object('estimate_minutes', p_estimate_minutes, 'overage_minutes', v_over));
    RETURN jsonb_build_object('status', CASE WHEN v_over = 0 THEN 'approved' ELSE 'awaiting_approval' END,
                              'overageMinutes', v_over, 'orgId', r.org_id);
  END
  $$;

-- The client's written approval of extra (overage) time, before work starts.
CREATE FUNCTION app.approve_service_request(p_id uuid, p_signed_name text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.service_requests%ROWTYPE; v_text text;
  BEGIN
    SELECT * INTO r FROM public.service_requests WHERE id = p_id AND org_id = app.current_org_id() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF NOT app.acts_as(r.org_id, '{owner,manager}') THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF r.status <> 'awaiting_approval' THEN RAISE EXCEPTION 'not_awaiting_approval' USING ERRCODE = 'PB409'; END IF;
    IF length(btrim(coalesce(p_signed_name, ''))) < 2 THEN
      RAISE EXCEPTION 'signature_required' USING ERRCODE = 'PB422';
    END IF;
    v_text := format('I, %s, approve up to %s minutes of studio time beyond our plan for "%s", at $%s per hour (up to $%s).',
                     left(btrim(p_signed_name), 200), r.estimated_overage_minutes, r.title,
                     to_char(r.overage_rate_cents_per_hour / 100.0, 'FM999990.00'),
                     to_char(ceil(r.estimated_overage_minutes * r.overage_rate_cents_per_hour / 60.0) / 100.0, 'FM999999990.00'));
    UPDATE public.service_requests SET status = 'approved', approval_kind = 'written', approval_text = v_text,
      approved_by = app.me(), approved_at = now(), approved_overage_minutes = r.estimated_overage_minutes
    WHERE id = r.id;
    PERFORM app.write_audit(r.org_id, 'service_request.approved', 'service_requests', r.id::text, NULL,
      jsonb_build_object('approval_text', v_text, 'overage_minutes', r.estimated_overage_minutes));
  END
  $$;

-- Clients cancel their own requests; the studio declines or moves work along.
CREATE FUNCTION app.set_service_request_status(p_id uuid, p_status text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.service_requests%ROWTYPE; v_ok boolean := false;
  BEGIN
    SELECT * INTO r FROM public.service_requests WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_studio_work(r.org_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF app.is_studio_admin() THEN
      v_ok := (p_status = 'in_progress' AND r.status = 'approved')
           OR (p_status = 'done' AND r.status IN ('approved', 'in_progress'))
           OR (p_status = 'declined' AND r.status IN ('requested', 'awaiting_approval', 'approved'));
    END IF;
    IF NOT v_ok AND app.acts_as(r.org_id, '{owner,manager}') THEN
      v_ok := p_status = 'cancelled' AND r.status IN ('requested', 'awaiting_approval', 'approved');
    END IF;
    IF NOT v_ok THEN RAISE EXCEPTION 'invalid_transition' USING ERRCODE = 'PB409'; END IF;
    UPDATE public.service_requests SET status = p_status,
      closed_reason = CASE WHEN p_status IN ('declined', 'cancelled') THEN nullif(btrim(coalesce(p_reason, '')), '') ELSE closed_reason END
    WHERE id = r.id;
    PERFORM set_config('app.org_id', r.org_id::text, true);
    PERFORM app.write_audit(r.org_id, 'service_request.' || p_status, 'service_requests', r.id::text,
                            nullif(btrim(coalesce(p_reason, '')), ''), '{}');
  END
  $$;

CREATE FUNCTION app.log_studio_time(p_org uuid, p_request uuid, p_minutes integer, p_work_date date, p_description text)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_period   jsonb;
    v_req      public.service_requests%ROWTYPE;
    v_cat      text;
    v_allow    integer := 0;
    v_over     integer := 0;
    v_used_req integer;
    v_start    date;
    v_id       uuid;
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF p_minutes IS NULL OR p_minutes < 1 OR p_minutes > 1440 THEN
      RAISE EXCEPTION 'invalid_minutes' USING ERRCODE = 'PB422';
    END IF;
    IF p_work_date IS NULL OR p_work_date > current_date + 1 THEN
      RAISE EXCEPTION 'invalid_date' USING ERRCODE = 'PB422';
    END IF;
    -- One ledger writer per organization at a time.
    PERFORM 1 FROM public.organizations WHERE id = p_org FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF p_request IS NOT NULL THEN
      SELECT * INTO v_req FROM public.service_requests WHERE id = p_request AND org_id = p_org;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
      IF v_req.status NOT IN ('approved', 'in_progress', 'done') THEN
        RAISE EXCEPTION 'request_not_approved' USING ERRCODE = 'PB409';
      END IF;
    END IF;

    v_period := app.studio_period(p_org, p_work_date);
    IF NOT (v_period ->> 'launched')::boolean OR coalesce((v_period ->> 'beforeLaunch')::boolean, false) THEN
      v_cat := 'onboarding'; v_allow := p_minutes;
    ELSE
      v_cat := 'plan';
      v_start := (v_period ->> 'periodStart')::date;
      v_allow := least(p_minutes, (v_period ->> 'remainingMinutes')::integer);
      v_over := p_minutes - v_allow;
      IF v_over > 0 THEN
        IF p_request IS NULL THEN RAISE EXCEPTION 'overage_not_approved' USING ERRCODE = 'PB409'; END IF;
        SELECT coalesce(sum(overage_minutes), 0) INTO v_used_req FROM public.studio_time_entries
        WHERE service_request_id = p_request AND voided_at IS NULL;
        IF v_used_req + v_over > v_req.approved_overage_minutes THEN
          RAISE EXCEPTION 'overage_not_approved' USING ERRCODE = 'PB409';
        END IF;
      END IF;
    END IF;

    INSERT INTO public.studio_time_entries (org_id, service_request_id, work_date, minutes, category,
      allowance_minutes, overage_minutes, period_start, description, created_by)
    VALUES (p_org, p_request, p_work_date, p_minutes, v_cat, v_allow, v_over, v_start,
            btrim(coalesce(p_description, '')), app.me())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'category', v_cat, 'allowanceMinutes', v_allow, 'overageMinutes', v_over);
  END
  $$;

CREATE FUNCTION app.void_studio_time(p_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_org uuid;
  BEGIN
    IF NOT app.is_studio_admin() THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF length(btrim(coalesce(p_reason, ''))) < 5 THEN RAISE EXCEPTION 'reason_required' USING ERRCODE = 'PB422'; END IF;
    UPDATE public.studio_time_entries SET voided_at = now(), void_reason = btrim(p_reason)
    WHERE id = p_id AND voided_at IS NULL RETURNING org_id INTO v_org;
    IF v_org IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM set_config('app.org_id', v_org::text, true);
    PERFORM app.write_audit(v_org, 'studio_time.voided', 'studio_time_entries', p_id::text, btrim(p_reason), '{}');
  END
  $$;

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['operating_profiles', 'contacts', 'contact_relationships', 'tags', 'contact_tags',
    'custom_fields', 'saved_segments', 'pipelines', 'stages', 'items', 'activities', 'forms', 'form_fields',
    'submissions', 'files', 'service_requests', 'studio_time_entries', 'form_rate_limits'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;
-- form_rate_limits: no policies; only app.hit_rate_limit touches it.

-- Operating profile: everyone in the workspace reads (it drives guidance); owners/managers edit.
CREATE POLICY operating_profiles_read ON operating_profiles FOR SELECT TO app_user
  USING (app.can_access_workspace(org_id));
CREATE POLICY operating_profiles_write ON operating_profiles FOR INSERT TO app_user
  WITH CHECK (app.can_manage(org_id));
CREATE POLICY operating_profiles_update ON operating_profiles FOR UPDATE TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));

-- Contacts
CREATE POLICY contacts_manage ON contacts FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY contacts_assignee_read ON contacts FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{staff,volunteer}') AND (assigned_to = app.me() OR app.assignee_sees_contact(id)));
CREATE POLICY contacts_staff_insert ON contacts FOR INSERT TO app_user
  WITH CHECK (app.acts_as(org_id, '{staff}') AND assigned_to = app.me());
CREATE POLICY contacts_staff_update ON contacts FOR UPDATE TO app_user
  USING (app.acts_as(org_id, '{staff}') AND (assigned_to = app.me() OR app.assignee_sees_contact(id)))
  WITH CHECK (app.acts_as(org_id, '{staff}') AND (assigned_to = app.me() OR app.assignee_sees_contact(id)));
CREATE POLICY contacts_member_read ON contacts FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND id IN (SELECT app.my_contact_ids(org_id)));

-- Relationships and tags follow the contact.
CREATE POLICY contact_relationships_manage ON contact_relationships FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY contact_relationships_assignee_read ON contact_relationships FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{staff,volunteer}')
         AND (app.assignee_sees_contact(contact_id) OR app.assignee_sees_contact(related_contact_id)));
CREATE POLICY contact_relationships_member_read ON contact_relationships FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND contact_id IN (SELECT app.my_contact_ids(org_id))
         AND related_contact_id IN (SELECT app.my_contact_ids(org_id)));

CREATE POLICY tags_read ON tags FOR SELECT TO app_user USING (app.can_access_workspace(org_id));
CREATE POLICY tags_manage ON tags FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));

CREATE POLICY contact_tags_manage ON contact_tags FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY contact_tags_assignee_read ON contact_tags FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{staff,volunteer}') AND app.assignee_sees_contact(contact_id));
CREATE POLICY contact_tags_staff_insert ON contact_tags FOR INSERT TO app_user
  WITH CHECK (app.acts_as(org_id, '{staff}') AND app.assignee_sees_contact(contact_id));
CREATE POLICY contact_tags_staff_delete ON contact_tags FOR DELETE TO app_user
  USING (app.acts_as(org_id, '{staff}') AND app.assignee_sees_contact(contact_id));

CREATE POLICY custom_fields_read ON custom_fields FOR SELECT TO app_user USING (app.can_access_workspace(org_id));
CREATE POLICY custom_fields_manage ON custom_fields FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));

-- Saved segments: your own, plus ones shared with the workspace.
CREATE POLICY saved_segments_read ON saved_segments FOR SELECT TO app_user
  USING (app.can_access_workspace(org_id) AND (shared OR owner_user_id = app.me()));
CREATE POLICY saved_segments_insert ON saved_segments FOR INSERT TO app_user
  WITH CHECK (app.can_access_workspace(org_id) AND owner_user_id = app.me()
              AND (NOT shared OR app.can_manage(org_id)));
CREATE POLICY saved_segments_update ON saved_segments FOR UPDATE TO app_user
  USING (app.can_access_workspace(org_id) AND owner_user_id = app.me())
  WITH CHECK (app.can_access_workspace(org_id) AND owner_user_id = app.me()
              AND (NOT shared OR app.can_manage(org_id)));
CREATE POLICY saved_segments_delete ON saved_segments FOR DELETE TO app_user
  USING (app.can_access_workspace(org_id) AND (owner_user_id = app.me() OR app.can_manage(org_id)));

-- Pipelines and stages: the workspace reads; members read stage labels; owners/managers configure.
CREATE POLICY pipelines_read ON pipelines FOR SELECT TO app_user
  USING (app.can_access_workspace(org_id) OR app.acts_as(org_id, '{member}'));
CREATE POLICY pipelines_manage ON pipelines FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY stages_read ON stages FOR SELECT TO app_user
  USING (app.can_access_workspace(org_id) OR app.acts_as(org_id, '{member}'));
CREATE POLICY stages_manage ON stages FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));

-- Items
CREATE POLICY items_manage ON items FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY items_assignee_read ON items FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{staff,volunteer}') AND assigned_to = app.me());
CREATE POLICY items_staff_insert ON items FOR INSERT TO app_user
  WITH CHECK (app.acts_as(org_id, '{staff}') AND assigned_to = app.me()
              AND (contact_id IS NULL OR app.assignee_sees_contact(contact_id)));
CREATE POLICY items_staff_update ON items FOR UPDATE TO app_user
  USING (app.acts_as(org_id, '{staff}') AND assigned_to = app.me())
  WITH CHECK (app.acts_as(org_id, '{staff}') AND assigned_to = app.me()
              AND (contact_id IS NULL OR app.assignee_sees_contact(contact_id)));
CREATE POLICY items_member_read ON items FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND archived_at IS NULL
         AND contact_id IN (SELECT app.my_contact_ids(org_id)));

-- Activities. Only notes are written directly; everything else comes from triggers and functions.
CREATE POLICY activities_manage_read ON activities FOR SELECT TO app_user USING (app.can_manage(org_id));
CREATE POLICY activities_manage_insert ON activities FOR INSERT TO app_user
  WITH CHECK (app.can_manage(org_id) AND kind = 'note' AND created_by = app.me());
CREATE POLICY activities_manage_update ON activities FOR UPDATE TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY activities_assignee_read ON activities FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{staff,volunteer}')
         AND CASE WHEN item_id IS NOT NULL THEN app.is_my_item(item_id)
                  ELSE app.assignee_sees_contact(contact_id) END);
CREATE POLICY activities_staff_insert ON activities FOR INSERT TO app_user
  WITH CHECK (app.acts_as(org_id, '{staff}') AND kind = 'note' AND created_by = app.me()
              AND CASE WHEN item_id IS NOT NULL THEN app.is_my_item(item_id)
                       ELSE app.assignee_sees_contact(contact_id) END);
CREATE POLICY activities_volunteer_insert ON activities FOR INSERT TO app_user
  WITH CHECK (app.acts_as(org_id, '{volunteer}') AND kind = 'note' AND visibility = 'internal'
              AND created_by = app.me() AND item_id IS NOT NULL AND app.is_my_item(item_id));
CREATE POLICY activities_member_read ON activities FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND visibility = 'shared' AND NOT sensitive
         AND CASE WHEN item_id IS NOT NULL THEN app.member_owns_item(item_id)
                  ELSE contact_id IN (SELECT app.my_contact_ids(org_id)) END);

-- Forms are built by the studio (under support access); the workspace reads them.
CREATE POLICY forms_read ON forms FOR SELECT TO app_user USING (app.can_access_workspace(org_id));
CREATE POLICY forms_studio_write ON forms FOR ALL TO app_user
  USING (app.in_org(org_id) AND app.has_support_access(org_id))
  WITH CHECK (app.in_org(org_id) AND app.has_support_access(org_id));
CREATE POLICY form_fields_read ON form_fields FOR SELECT TO app_user USING (app.can_access_workspace(org_id));
CREATE POLICY form_fields_studio_write ON form_fields FOR ALL TO app_user
  USING (app.in_org(org_id) AND app.has_support_access(org_id))
  WITH CHECK (app.in_org(org_id) AND app.has_support_access(org_id));

-- Submissions arrive only through app.submit_form.
CREATE POLICY submissions_manage_read ON submissions FOR SELECT TO app_user USING (app.can_manage(org_id));
CREATE POLICY submissions_assignee_read ON submissions FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{staff,volunteer}') AND item_id IS NOT NULL AND app.is_my_item(item_id));

-- Files
CREATE POLICY files_manage_read ON files FOR SELECT TO app_user USING (app.can_manage(org_id));
CREATE POLICY files_manage_insert ON files FOR INSERT TO app_user
  WITH CHECK (app.can_manage(org_id) AND uploaded_by = app.me());
CREATE POLICY files_manage_update ON files FOR UPDATE TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY files_assignee_read ON files FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{staff,volunteer}') AND deleted_at IS NULL
         AND CASE WHEN item_id IS NOT NULL THEN app.is_my_item(item_id)
                  ELSE app.assignee_sees_contact(contact_id) END);
CREATE POLICY files_staff_insert ON files FOR INSERT TO app_user
  WITH CHECK (app.acts_as(org_id, '{staff}') AND uploaded_by = app.me()
              AND CASE WHEN item_id IS NOT NULL THEN app.is_my_item(item_id)
                       WHEN contact_id IS NOT NULL THEN app.assignee_sees_contact(contact_id)
                       ELSE false END);
CREATE POLICY files_member_read ON files FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND visibility = 'shared' AND deleted_at IS NULL
         AND CASE WHEN item_id IS NOT NULL THEN app.member_owns_item(item_id)
                  ELSE contact_id IN (SELECT app.my_contact_ids(org_id)) END);

-- Service requests: the client's owners/managers and studio admins. Status
-- changes go through the functions above.
CREATE POLICY service_requests_read ON service_requests FOR SELECT TO app_user
  USING (app.can_see_studio_work(org_id));
CREATE POLICY service_requests_insert ON service_requests FOR INSERT TO app_user
  WITH CHECK ((app.acts_as(org_id, '{owner,manager}') OR (app.in_org(org_id) AND app.is_studio_admin()))
              AND requested_by = app.me() AND status = 'requested' AND estimate_minutes IS NULL
              AND approved_overage_minutes = 0 AND approval_kind IS NULL AND approved_at IS NULL);
CREATE POLICY service_requests_edit ON service_requests FOR UPDATE TO app_user
  USING (app.acts_as(org_id, '{owner,manager}') AND status = 'requested')
  WITH CHECK (app.acts_as(org_id, '{owner,manager}') AND status = 'requested');

CREATE POLICY studio_time_read ON studio_time_entries FOR SELECT TO app_user
  USING (app.can_see_studio_work(org_id));

------------------------------------------------------------------------------
-- Grants
------------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON operating_profiles TO app_user;
GRANT SELECT, DELETE ON contacts TO app_user;
GRANT INSERT (org_id, kind, contact_type, first_name, last_name, organization_name, email, phone,
              address_line1, address_line2, city, region, postal_code, preferred_language, is_minor,
              custom_fields, assigned_to, source, created_by)
  ON contacts TO app_user;
GRANT UPDATE (kind, contact_type, first_name, last_name, organization_name, email, phone, address_line1,
              address_line2, city, region, postal_code, preferred_language, is_minor, custom_fields,
              assigned_to, archived_at)
  ON contacts TO app_user;
GRANT SELECT, INSERT, DELETE ON contact_relationships TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON tags, custom_fields, saved_segments, pipelines, stages TO app_user;
GRANT SELECT, INSERT, DELETE ON contact_tags TO app_user;
GRANT SELECT, DELETE ON items TO app_user;
GRANT INSERT (org_id, pipeline_id, stage_id, title, description, contact_id, assigned_to, priority, value_cents,
              due_on, custom_fields, source, created_by)
  ON items TO app_user;
GRANT UPDATE (pipeline_id, stage_id, title, description, contact_id, assigned_to, priority, value_cents, due_on,
              custom_fields, archived_at)
  ON items TO app_user;
GRANT SELECT ON activities TO app_user;
GRANT INSERT (org_id, contact_id, item_id, kind, visibility, sensitive, body, created_by) ON activities TO app_user;
GRANT UPDATE (visibility, sensitive) ON activities TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON forms, form_fields TO app_user;
GRANT SELECT ON submissions TO app_user;
GRANT SELECT ON files TO app_user;
GRANT INSERT (id, org_id, storage_key, filename, content_type, size_bytes, contact_id, item_id, visibility, uploaded_by)
  ON files TO app_user;
GRANT UPDATE (visibility, deleted_at) ON files TO app_user;
GRANT SELECT ON service_requests TO app_user;
GRANT INSERT (org_id, title, details, requested_by) ON service_requests TO app_user;
GRANT UPDATE (title, details) ON service_requests TO app_user;
GRANT SELECT ON studio_time_entries TO app_user;

-- What the definer functions touch.
GRANT SELECT ON public.plans, public.contacts, public.contact_relationships, public.items, public.stages,
  public.pipelines, public.forms, public.form_fields, public.service_requests, public.studio_time_entries,
  public.contact_tags, public.form_rate_limits, public.operating_profiles, public.submissions,
  public.activities, public.files, public.tags
  TO app_definer;
GRANT INSERT ON public.contacts, public.items, public.activities, public.submissions, public.contact_tags,
  public.pipelines, public.stages, public.studio_time_entries, public.form_rate_limits
  TO app_definer;
GRANT UPDATE ON public.contacts, public.items, public.activities, public.files, public.submissions,
  public.contact_relationships, public.service_requests, public.studio_time_entries, public.form_rate_limits,
  public.operating_profiles
  TO app_definer;
GRANT DELETE ON public.contact_tags, public.contact_relationships, public.form_rate_limits TO app_definer;

ALTER FUNCTION app.is_org_worker(uuid, uuid) OWNER TO app_definer;
ALTER FUNCTION app.is_my_item(uuid) OWNER TO app_definer;
ALTER FUNCTION app.assignee_sees_contact(uuid) OWNER TO app_definer;
ALTER FUNCTION app.my_contact_ids(uuid) OWNER TO app_definer;
ALTER FUNCTION app.member_owns_item(uuid) OWNER TO app_definer;
ALTER FUNCTION app.relationships_guard() OWNER TO app_definer;
ALTER FUNCTION app.items_before() OWNER TO app_definer;
ALTER FUNCTION app.items_after_stage() OWNER TO app_definer;
ALTER FUNCTION app.activities_before() OWNER TO app_definer;
ALTER FUNCTION app.provision_org_defaults(uuid) OWNER TO app_definer;
ALTER FUNCTION app.organizations_after_insert() OWNER TO app_definer;
ALTER FUNCTION app.hit_rate_limit(text, integer, integer) OWNER TO app_definer;
ALTER FUNCTION app.public_form(text, text) OWNER TO app_definer;
ALTER FUNCTION app.public_forms(text) OWNER TO app_definer;
ALTER FUNCTION app.widget_origins(text) OWNER TO app_definer;
ALTER FUNCTION app.submit_form(text, text, jsonb) OWNER TO app_definer;
ALTER FUNCTION app.invite_contact_to_portal(uuid) OWNER TO app_definer;
ALTER FUNCTION app.merge_contacts(uuid, uuid) OWNER TO app_definer;
ALTER FUNCTION app.apply_operating_profile(uuid, jsonb, jsonb) OWNER TO app_definer;
ALTER FUNCTION app.studio_period(uuid, date) OWNER TO app_definer;
ALTER FUNCTION app.studio_time_summary(uuid) OWNER TO app_definer;
ALTER FUNCTION app.scope_service_request(uuid, integer, text) OWNER TO app_definer;
ALTER FUNCTION app.approve_service_request(uuid, text) OWNER TO app_definer;
ALTER FUNCTION app.set_service_request_status(uuid, text, text) OWNER TO app_definer;
ALTER FUNCTION app.log_studio_time(uuid, uuid, integer, date, text) OWNER TO app_definer;
ALTER FUNCTION app.void_studio_time(uuid, text) OWNER TO app_definer;

GRANT EXECUTE ON FUNCTION app.in_org(uuid), app.can_manage(uuid), app.acts_as(uuid, member_role[]),
  app.is_forbidden_field(text), app.can_see_studio_work(uuid)
  TO app_definer;

GRANT EXECUTE ON FUNCTION
  app.in_org(uuid), app.can_manage(uuid), app.acts_as(uuid, member_role[]), app.is_forbidden_field(text),
  app.is_org_worker(uuid, uuid), app.is_my_item(uuid), app.assignee_sees_contact(uuid),
  app.my_contact_ids(uuid), app.member_owns_item(uuid), app.can_see_studio_work(uuid),
  app.hit_rate_limit(text, integer, integer), app.public_form(text, text), app.public_forms(text),
  app.widget_origins(text), app.submit_form(text, text, jsonb), app.invite_contact_to_portal(uuid),
  app.merge_contacts(uuid, uuid), app.apply_operating_profile(uuid, jsonb, jsonb),
  app.studio_time_summary(uuid), app.scope_service_request(uuid, integer, text),
  app.approve_service_request(uuid, text), app.set_service_request_status(uuid, text, text),
  app.log_studio_time(uuid, uuid, integer, date, text), app.void_studio_time(uuid, text)
  TO app_user;

-- Organizations created before this migration get their default pipeline.
SELECT app.provision_org_defaults(id) FROM organizations;
