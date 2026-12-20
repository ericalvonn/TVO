-- 0002: plans, organizations, users, memberships, support sessions, audit log.

CREATE TYPE org_type AS ENUM ('nonprofit', 'business', 'studio');
CREATE TYPE member_role AS ENUM ('owner', 'manager', 'staff', 'volunteer', 'member');
CREATE TYPE membership_status AS ENUM ('invited', 'active', 'removed');
CREATE TYPE platform_role AS ENUM ('studio_admin');

-- Plans are data, not code: prices, hours and modules change without a deploy.
CREATE TABLE plans (
  code                text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]*$'),
  name                text NOT NULL,
  monthly_price_cents integer NOT NULL CHECK (monthly_price_cents >= 0),
  price_is_minimum    boolean NOT NULL DEFAULT false,   -- "from $2,000"
  studio_minutes      integer NOT NULL CHECK (studio_minutes >= 0),
  website_pages       integer NOT NULL DEFAULT 0 CHECK (website_pages >= 0),
  includes_platform   boolean NOT NULL DEFAULT true,
  modules             text[] NOT NULL DEFAULT '{}',
  limits              jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(limits) = 'object'),
  sort_order          integer NOT NULL DEFAULT 0,
  active              boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER plans_touch BEFORE UPDATE ON plans FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE organizations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug             citext NOT NULL UNIQUE
                   CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 2 AND 63),
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  type             org_type NOT NULL,
  timezone         text NOT NULL DEFAULT 'America/Chicago' CHECK (app.is_valid_timezone(timezone)),
  plan_code        text REFERENCES plans(code),
  module_overrides jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(module_overrides) = 'object'),
  limit_overrides  jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(limit_overrides) = 'object'),
  branding         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(branding) = 'object'),
  labels           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(labels) = 'object'),
  settings         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  status           text NOT NULL DEFAULT 'onboarding'
                   CHECK (status IN ('onboarding', 'active', 'paused', 'archived')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
-- Proof & Batter itself is the one studio organization.
CREATE UNIQUE INDEX organizations_one_studio ON organizations ((true)) WHERE type = 'studio';
CREATE TRIGGER organizations_touch BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Login identity. Also Better Auth's user model (see apps/api/src/auth).
CREATE TABLE users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email              citext NOT NULL UNIQUE CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  name               text NOT NULL DEFAULT '',
  email_verified     boolean NOT NULL DEFAULT false,
  image              text,
  platform_role      platform_role,
  two_factor_enabled boolean NOT NULL DEFAULT false,
  disabled_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE memberships (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  role       member_role NOT NULL,
  status     membership_status NOT NULL DEFAULT 'invited',
  invited_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);
CREATE INDEX memberships_user ON memberships (user_id);
CREATE TRIGGER memberships_touch BEFORE UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- A studio admin may open an organization's client records only inside one of these.
CREATE TABLE support_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  admin_user_id uuid NOT NULL REFERENCES users(id),
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  started_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL DEFAULT now() + interval '60 minutes',
  ended_at      timestamptz,
  CHECK (expires_at > started_at AND expires_at <= started_at + interval '8 hours')
);
CREATE INDEX support_sessions_lookup ON support_sessions (admin_user_id, org_id) WHERE ended_at IS NULL;

CREATE TABLE audit_log (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id             uuid REFERENCES organizations(id),
  actor_user_id      uuid REFERENCES users(id),
  actor_kind         text NOT NULL CHECK (actor_kind IN ('user', 'studio_admin', 'system', 'automation')),
  action             text NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  target_table       text,
  target_id          text,
  reason             text,
  support_session_id uuid REFERENCES support_sessions(id),
  metadata           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  ip                 inet,
  user_agent         text,
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX audit_log_org_time ON audit_log (org_id, created_at DESC);

-- Append-only, for everyone including the table owner.
CREATE FUNCTION app.audit_log_is_append_only() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$ BEGIN RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'PB403'; END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.audit_log_is_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_log_is_append_only();
