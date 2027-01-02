-- The account manager sends a temporary password. There is no "forgot password".

-- Checks who may send one to whom, writes it down, and returns where it goes.
-- Someone who also belongs to another organization is the studio's to help: one
-- client must not be able to end another client's sign-ins.
CREATE FUNCTION app.temp_password_for(p_membership uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_m public.memberships%ROWTYPE;
    v_u public.users%ROWTYPE;
  BEGIN
    SELECT * INTO v_m FROM public.memberships WHERE id = p_membership;
    IF NOT FOUND OR v_m.status = 'removed' OR v_m.org_id IS DISTINCT FROM app.current_org_id() THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    PERFORM app.require_org_context(v_m.org_id);
    SELECT * INTO v_u FROM public.users WHERE id = v_m.user_id;
    IF NOT app.can_assign_role(v_m.org_id, v_m.role)
       OR (v_u.platform_role = 'studio_admin' AND NOT app.is_studio_admin()) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF v_u.id = app.current_user_id() THEN
      RAISE EXCEPTION 'own_temp_password' USING ERRCODE = 'PB409';
    END IF;
    IF v_u.disabled_at IS NOT NULL THEN
      RAISE EXCEPTION 'user_disabled' USING ERRCODE = 'PB409';
    END IF;
    IF NOT app.is_studio_admin() AND EXISTS (
      SELECT 1 FROM public.memberships
      WHERE user_id = v_m.user_id AND org_id <> v_m.org_id AND status <> 'removed'
    ) THEN
      RAISE EXCEPTION 'belongs_elsewhere' USING ERRCODE = 'PB409';
    END IF;
    PERFORM app.write_audit(v_m.org_id, 'membership.temp_password_sent', 'memberships', v_m.id::text, NULL,
      jsonb_build_object('user_id', v_m.user_id, 'role', v_m.role));
    RETURN jsonb_build_object('userId', v_u.id, 'email', v_u.email::text, 'name', v_u.name, 'role', v_m.role);
  END
  $$;
ALTER FUNCTION app.temp_password_for(uuid) OWNER TO app_definer;
REVOKE ALL ON FUNCTION app.temp_password_for(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.temp_password_for(uuid) TO app_user;
