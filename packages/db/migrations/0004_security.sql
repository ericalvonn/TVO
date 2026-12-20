-- 0004: permission helpers, row-level security policies, grants and the
-- permission-checked functions that are the only way to change memberships,
-- support sessions and the audit log.
--
-- Errors use custom SQLSTATEs the API maps to HTTP statuses:
--   PB401 not signed in, PB403 not allowed, PB404 not found,
--   PB409 conflict, PB422 invalid input.

------------------------------------------------------------------------------
-- Helpers. SECURITY DEFINER (owned by app_definer, which bypasses RLS) so that
-- policies can look up memberships without recursing into their own policies.
------------------------------------------------------------------------------

-- The signed-in user's id, or NULL if there is none or the account is disabled.
CREATE FUNCTION app.me() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT u.id FROM public.users u WHERE u.id = app.current_user_id() AND u.disabled_at IS NULL
  $$;

CREATE FUNCTION app.is_studio_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = app.current_user_id()
        AND u.platform_role = 'studio_admin'
        AND u.disabled_at IS NULL)
  $$;

CREATE FUNCTION app.has_role(p_org uuid, p_roles member_role[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      WHERE m.org_id = p_org
        AND m.user_id = app.current_user_id()
        AND m.status <> 'removed'
        AND u.disabled_at IS NULL
        AND m.role = ANY (p_roles))
  $$;

CREATE FUNCTION app.is_member(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.has_role(p_org, '{owner,manager,staff,volunteer,member}') $$;

-- Workspace roles: everyone except portal members/customers.
CREATE FUNCTION app.is_workspace_member(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.has_role(p_org, '{owner,manager,staff,volunteer}') $$;

CREATE FUNCTION app.current_support_session_id(p_org uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT s.id FROM public.support_sessions s
    WHERE s.org_id = p_org
      AND s.admin_user_id = app.current_user_id()
      AND s.ended_at IS NULL
      AND s.expires_at > now()
      AND app.is_studio_admin()
    ORDER BY s.started_at DESC
    LIMIT 1
  $$;

CREATE FUNCTION app.has_support_access(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.current_support_session_id(p_org) IS NOT NULL $$;

-- The standard rule for client records: the row's organization must be the
-- request's organization, and the user must work there or hold support access.
CREATE FUNCTION app.can_access_workspace(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$
    SELECT p_org IS NOT NULL
       AND p_org = app.current_org_id()
       AND (app.is_workspace_member(p_org) OR app.has_support_access(p_org))
  $$;

CREATE FUNCTION app.can_see_user(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT p_user = app.me()
        OR app.is_studio_admin()
        OR (app.has_role(app.current_org_id(), '{owner,manager}')
            AND EXISTS (
              SELECT 1 FROM public.memberships m
              WHERE m.user_id = p_user
                AND m.org_id = app.current_org_id()
                AND m.status <> 'removed'))
  $$;

-- Who may give (or take away) a role in an organization.
CREATE FUNCTION app.can_assign_role(p_org uuid, p_role member_role) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$
    SELECT app.is_studio_admin()
        OR app.has_role(p_org, '{owner}')
        OR (app.has_role(p_org, '{manager}') AND p_role IN ('staff', 'volunteer', 'member'))
  $$;

CREATE FUNCTION app.require_org_context(p_org uuid) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog
  AS $$
  BEGIN
    IF app.current_user_id() IS NULL THEN
      RAISE EXCEPTION 'not_signed_in' USING ERRCODE = 'PB401';
    END IF;
    IF p_org IS NULL OR p_org IS DISTINCT FROM app.current_org_id() THEN
      RAISE EXCEPTION 'org_context_mismatch' USING ERRCODE = 'PB403';
    END IF;
  END
  $$;

-- Installs the standard client-record policy on a table with an org_id column.
-- Later migrations call this for contacts, items, files and so on, then add
-- narrower per-role policies where the permission table requires them.
CREATE FUNCTION app.enable_org_rls(p_table regclass) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
  BEGIN
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
    EXECUTE format(
      'CREATE POLICY org_workspace_access ON %s FOR ALL TO app_user '
      'USING (app.can_access_workspace(org_id)) WITH CHECK (app.can_access_workspace(org_id))',
      p_table);
  END
  $$;

------------------------------------------------------------------------------
-- Audit log writer. The only way app_user can add an entry.
------------------------------------------------------------------------------

CREATE FUNCTION app.write_audit(
  p_org uuid, p_action text, p_target_table text, p_target_id text,
  p_reason text, p_metadata jsonb
) RETURNS bigint
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_user    uuid := app.current_user_id();
    v_kind    text;
    v_support uuid;
    v_ip      text := nullif(current_setting('app.ip', true), '');
    v_id      bigint;
  BEGIN
    IF v_user IS NULL THEN
      RAISE EXCEPTION 'not_signed_in' USING ERRCODE = 'PB401';
    END IF;
    IF p_org IS NULL THEN
      IF NOT app.is_studio_admin() THEN
        RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
      END IF;
      v_kind := 'studio_admin';
    ELSE
      PERFORM app.require_org_context(p_org);
      IF app.is_member(p_org) THEN
        v_kind := 'user';
      ELSIF app.is_studio_admin() THEN
        v_kind := 'studio_admin';
        v_support := app.current_support_session_id(p_org);
      ELSE
        RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
      END IF;
    END IF;

    INSERT INTO public.audit_log
      (org_id, actor_user_id, actor_kind, action, target_table, target_id, reason,
       support_session_id, metadata, ip, user_agent)
    VALUES
      (p_org, v_user, v_kind, p_action, p_target_table, p_target_id, p_reason,
       v_support, coalesce(p_metadata, '{}'),
       CASE WHEN v_ip ~ '^[0-9a-fA-F:.]+$' THEN v_ip::inet END,
       left(nullif(current_setting('app.user_agent', true), ''), 500))
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

------------------------------------------------------------------------------
-- Memberships: invite, change role, remove.
------------------------------------------------------------------------------

CREATE FUNCTION app.active_owner_count(p_org uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
    WHERE m.org_id = p_org AND m.role = 'owner' AND m.status <> 'removed' AND u.disabled_at IS NULL
  $$;

CREATE FUNCTION app.invite_member(p_org uuid, p_email text, p_name text, p_role member_role)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_email    text := lower(btrim(coalesce(p_email, '')));
    v_user     public.users%ROWTYPE;
    v_existing public.memberships%ROWTYPE;
    v_id       uuid;
  BEGIN
    PERFORM app.require_org_context(p_org);
    IF NOT app.can_assign_role(p_org, p_role) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RAISE EXCEPTION 'invalid_email' USING ERRCODE = 'PB422';
    END IF;

    -- Serialise membership changes per organization.
    PERFORM 1 FROM public.organizations WHERE id = p_org FOR UPDATE;

    INSERT INTO public.users (email, name)
    VALUES (v_email, left(coalesce(btrim(p_name), ''), 200))
    ON CONFLICT (email) DO NOTHING;
    SELECT * INTO v_user FROM public.users WHERE email = v_email;
    IF v_user.disabled_at IS NOT NULL THEN
      RAISE EXCEPTION 'user_disabled' USING ERRCODE = 'PB409';
    END IF;

    SELECT * INTO v_existing FROM public.memberships
    WHERE org_id = p_org AND user_id = v_user.id FOR UPDATE;
    IF FOUND THEN
      IF v_existing.status <> 'removed' THEN
        RAISE EXCEPTION 'already_member' USING ERRCODE = 'PB409';
      END IF;
      UPDATE public.memberships
      SET role = p_role, status = 'invited', invited_by = app.current_user_id()
      WHERE id = v_existing.id
      RETURNING id INTO v_id;
    ELSE
      INSERT INTO public.memberships (org_id, user_id, role, status, invited_by)
      VALUES (p_org, v_user.id, p_role, 'invited', app.current_user_id())
      RETURNING id INTO v_id;
    END IF;

    PERFORM app.write_audit(p_org, 'membership.invited', 'memberships', v_id::text, NULL,
      jsonb_build_object('user_id', v_user.id, 'email', v_email, 'role', p_role));
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.change_member_role(p_membership uuid, p_role member_role) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_m public.memberships%ROWTYPE;
  BEGIN
    SELECT * INTO v_m FROM public.memberships WHERE id = p_membership;
    IF NOT FOUND OR v_m.status = 'removed' OR v_m.org_id IS DISTINCT FROM app.current_org_id() THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    PERFORM app.require_org_context(v_m.org_id);
    IF NOT (app.can_assign_role(v_m.org_id, v_m.role) AND app.can_assign_role(v_m.org_id, p_role)) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF v_m.role = p_role THEN
      RETURN;
    END IF;

    PERFORM 1 FROM public.organizations WHERE id = v_m.org_id FOR UPDATE;
    IF v_m.role = 'owner' AND app.active_owner_count(v_m.org_id) <= 1 THEN
      RAISE EXCEPTION 'last_owner' USING ERRCODE = 'PB409';
    END IF;

    UPDATE public.memberships SET role = p_role WHERE id = v_m.id;
    PERFORM app.write_audit(v_m.org_id, 'membership.role_changed', 'memberships', v_m.id::text, NULL,
      jsonb_build_object('user_id', v_m.user_id, 'from', v_m.role, 'to', p_role));
  END
  $$;

CREATE FUNCTION app.remove_member(p_membership uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_m public.memberships%ROWTYPE;
  BEGIN
    SELECT * INTO v_m FROM public.memberships WHERE id = p_membership;
    IF NOT FOUND OR v_m.status = 'removed' OR v_m.org_id IS DISTINCT FROM app.current_org_id() THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    PERFORM app.require_org_context(v_m.org_id);
    IF NOT app.can_assign_role(v_m.org_id, v_m.role) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;

    PERFORM 1 FROM public.organizations WHERE id = v_m.org_id FOR UPDATE;
    IF v_m.role = 'owner' AND app.active_owner_count(v_m.org_id) <= 1 THEN
      RAISE EXCEPTION 'last_owner' USING ERRCODE = 'PB409';
    END IF;

    UPDATE public.memberships SET status = 'removed' WHERE id = v_m.id;
    PERFORM app.write_audit(v_m.org_id, 'membership.removed', 'memberships', v_m.id::text, NULL,
      jsonb_build_object('user_id', v_m.user_id, 'role', v_m.role));
  END
  $$;

------------------------------------------------------------------------------
-- Support access.
------------------------------------------------------------------------------

CREATE FUNCTION app.start_support_session(p_org uuid, p_reason text, p_minutes integer DEFAULT 60)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_org_context(p_org);
    IF NOT app.is_studio_admin() THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF length(btrim(coalesce(p_reason, ''))) < 10 THEN
      RAISE EXCEPTION 'reason_required' USING ERRCODE = 'PB422';
    END IF;
    IF p_minutes IS NULL OR p_minutes NOT BETWEEN 5 AND 480 THEN
      RAISE EXCEPTION 'invalid_duration' USING ERRCODE = 'PB422';
    END IF;

    UPDATE public.support_sessions SET ended_at = now()
    WHERE admin_user_id = app.current_user_id() AND org_id = p_org AND ended_at IS NULL;

    INSERT INTO public.support_sessions (org_id, admin_user_id, reason, expires_at)
    VALUES (p_org, app.current_user_id(), btrim(p_reason), now() + make_interval(mins => p_minutes))
    RETURNING id INTO v_id;

    PERFORM app.write_audit(p_org, 'support.started', 'support_sessions', v_id::text, btrim(p_reason),
      jsonb_build_object('minutes', p_minutes));
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.end_support_session(p_session uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_s public.support_sessions%ROWTYPE;
  BEGIN
    SELECT * INTO v_s FROM public.support_sessions WHERE id = p_session;
    IF NOT FOUND OR NOT app.is_studio_admin() THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    PERFORM app.require_org_context(v_s.org_id);
    IF v_s.ended_at IS NOT NULL THEN
      RETURN;
    END IF;
    UPDATE public.support_sessions SET ended_at = now() WHERE id = v_s.id;
    PERFORM app.write_audit(v_s.org_id, 'support.ended', 'support_sessions', v_s.id::text, NULL, '{}');
  END
  $$;

------------------------------------------------------------------------------
-- Public and sign-in helpers.
------------------------------------------------------------------------------

-- What a portal or widget may show before anyone signs in.
CREATE FUNCTION app.public_org_profile(p_slug text)
  RETURNS TABLE (slug text, name text, type org_type, branding jsonb, labels jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT o.slug::text, o.name, o.type, o.branding, o.labels
    FROM public.organizations o
    WHERE o.slug = p_slug::citext AND o.status <> 'archived'
  $$;

CREATE FUNCTION app.activate_memberships(p_user uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    UPDATE public.memberships SET status = 'active' WHERE user_id = p_user AND status = 'invited'
  $$;

CREATE FUNCTION app.user_requires_two_factor(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.users WHERE id = p_user AND platform_role = 'studio_admin')
        OR EXISTS (SELECT 1 FROM public.memberships
                   WHERE user_id = p_user AND status <> 'removed' AND role IN ('owner', 'manager'))
  $$;

-- Sign-in events (sign-ins, two-factor changes), written by the sign-in service.
CREATE FUNCTION app.write_auth_audit(p_user uuid, p_action text, p_metadata jsonb, p_ip text, p_user_agent text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF p_action !~ '^auth\.[a-z_]+$' THEN
      RAISE EXCEPTION 'invalid_action' USING ERRCODE = 'PB422';
    END IF;
    INSERT INTO public.audit_log (org_id, actor_user_id, actor_kind, action, metadata, ip, user_agent)
    VALUES (NULL, p_user, 'user', p_action, coalesce(p_metadata, '{}'),
            CASE WHEN p_ip ~ '^[0-9a-fA-F:.]+$' THEN p_ip::inet END, left(p_user_agent, 500));
  END
  $$;

------------------------------------------------------------------------------
-- Guard on users: only a studio admin can disable someone else; nobody can
-- grant platform roles through the API (that is done by an operator script).
------------------------------------------------------------------------------

CREATE FUNCTION app.users_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
  BEGIN
    IF current_user IN ('app_user', 'app_auth') THEN
      IF NEW.platform_role IS DISTINCT FROM OLD.platform_role OR NEW.email IS DISTINCT FROM OLD.email THEN
        RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
      END IF;
      IF NEW.disabled_at IS DISTINCT FROM OLD.disabled_at
         AND NOT (current_user = 'app_user' AND app.is_studio_admin() AND NEW.id <> app.current_user_id()) THEN
        RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER users_guard BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION app.users_guard();

------------------------------------------------------------------------------
-- Ownership of definer functions, and their privileges.
------------------------------------------------------------------------------

ALTER FUNCTION app.me() OWNER TO app_definer;
ALTER FUNCTION app.is_studio_admin() OWNER TO app_definer;
ALTER FUNCTION app.has_role(uuid, member_role[]) OWNER TO app_definer;
ALTER FUNCTION app.current_support_session_id(uuid) OWNER TO app_definer;
ALTER FUNCTION app.can_see_user(uuid) OWNER TO app_definer;
ALTER FUNCTION app.write_audit(uuid, text, text, text, text, jsonb) OWNER TO app_definer;
ALTER FUNCTION app.active_owner_count(uuid) OWNER TO app_definer;
ALTER FUNCTION app.invite_member(uuid, text, text, member_role) OWNER TO app_definer;
ALTER FUNCTION app.change_member_role(uuid, member_role) OWNER TO app_definer;
ALTER FUNCTION app.remove_member(uuid) OWNER TO app_definer;
ALTER FUNCTION app.start_support_session(uuid, text, integer) OWNER TO app_definer;
ALTER FUNCTION app.end_support_session(uuid) OWNER TO app_definer;
ALTER FUNCTION app.public_org_profile(text) OWNER TO app_definer;
ALTER FUNCTION app.activate_memberships(uuid) OWNER TO app_definer;
ALTER FUNCTION app.user_requires_two_factor(uuid) OWNER TO app_definer;
ALTER FUNCTION app.write_auth_audit(uuid, text, jsonb, text, text) OWNER TO app_definer;

GRANT EXECUTE ON FUNCTION app.current_user_id(), app.current_org_id() TO app_definer;
GRANT EXECUTE ON FUNCTION
  app.is_member(uuid), app.is_workspace_member(uuid), app.has_support_access(uuid),
  app.can_access_workspace(uuid), app.can_assign_role(uuid, member_role),
  app.require_org_context(uuid)
  TO app_definer;

GRANT SELECT ON public.users, public.memberships, public.organizations, public.support_sessions, public.audit_log
  TO app_definer;
GRANT INSERT ON public.users, public.memberships, public.support_sessions, public.audit_log
  TO app_definer;
GRANT UPDATE ON public.memberships, public.support_sessions, public.organizations TO app_definer;

-- What the API (app_user) may call.
GRANT EXECUTE ON FUNCTION
  app.me(), app.is_studio_admin(), app.has_role(uuid, member_role[]), app.is_member(uuid),
  app.is_workspace_member(uuid), app.current_support_session_id(uuid),
  app.has_support_access(uuid), app.can_access_workspace(uuid), app.can_see_user(uuid),
  app.can_assign_role(uuid, member_role), app.require_org_context(uuid),
  app.write_audit(uuid, text, text, text, text, jsonb),
  app.invite_member(uuid, text, text, member_role), app.change_member_role(uuid, member_role),
  app.remove_member(uuid), app.start_support_session(uuid, text, integer),
  app.end_support_session(uuid), app.public_org_profile(text)
  TO app_user;

-- What the sign-in service (app_auth) may call.
GRANT EXECUTE ON FUNCTION app.activate_memberships(uuid), app.user_requires_two_factor(uuid),
  app.is_studio_admin(), app.write_auth_audit(uuid, text, jsonb, text, text)
  TO app_auth;

------------------------------------------------------------------------------
-- Row-level security.
------------------------------------------------------------------------------

ALTER TABLE plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE plans FORCE ROW LEVEL SECURITY;
CREATE POLICY plans_read ON plans FOR SELECT TO app_user USING (app.current_user_id() IS NOT NULL);
GRANT SELECT ON plans TO app_user;

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY organizations_read ON organizations FOR SELECT TO app_user
  USING (app.is_studio_admin() OR app.is_member(id));
CREATE POLICY organizations_create ON organizations FOR INSERT TO app_user
  WITH CHECK (app.is_studio_admin());
CREATE POLICY organizations_update ON organizations FOR UPDATE TO app_user
  USING (app.is_studio_admin()) WITH CHECK (app.is_studio_admin());
GRANT SELECT, INSERT, UPDATE ON organizations TO app_user;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_read ON users FOR SELECT TO app_user USING (app.can_see_user(id));
CREATE POLICY users_update ON users FOR UPDATE TO app_user
  USING (id = app.me() OR app.is_studio_admin())
  WITH CHECK (id = app.me() OR app.is_studio_admin());
CREATE POLICY users_auth_read ON users FOR SELECT TO app_auth USING (true);
CREATE POLICY users_auth_update ON users FOR UPDATE TO app_auth USING (true) WITH CHECK (true);
GRANT SELECT ON users TO app_user, app_auth;
GRANT UPDATE (name, disabled_at) ON users TO app_user;
GRANT UPDATE (name, email_verified, image, two_factor_enabled, updated_at) ON users TO app_auth;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY memberships_read ON memberships FOR SELECT TO app_user
  USING (user_id = app.me()
         OR app.is_studio_admin()
         OR (org_id = app.current_org_id() AND app.has_role(org_id, '{owner,manager}')));
GRANT SELECT ON memberships TO app_user;

ALTER TABLE support_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY support_sessions_read ON support_sessions FOR SELECT TO app_user
  USING (admin_user_id = app.me()
         OR app.is_studio_admin()
         OR (org_id = app.current_org_id() AND app.has_role(org_id, '{owner}')));
GRANT SELECT ON support_sessions TO app_user;

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_log_read ON audit_log FOR SELECT TO app_user
  USING (app.is_studio_admin()
         OR (org_id = app.current_org_id() AND app.has_role(org_id, '{owner}')));
GRANT SELECT ON audit_log TO app_user;
