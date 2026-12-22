-- Phase 2 fix: the workspace event list.
--
-- The list needs each event's spots left, which counts participants that
-- volunteers and staff can't read row by row. This returns the counts for the
-- current organization's events only, to people who work there. (Calling
-- app.event_json directly would let any caller read another organization's
-- event by id, so it stays private to definer functions.)

CREATE FUNCTION app.workspace_events() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_org uuid := app.current_org_id();
  BEGIN
    IF v_org IS NULL OR NOT app.is_worker_here(v_org) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(app.event_json(e.id, false) || jsonb_build_object('id', e.id) ORDER BY e.starts_at DESC)
      FROM public.events e WHERE e.org_id = v_org), '[]'::jsonb);
  END
  $$;

ALTER FUNCTION app.workspace_events() OWNER TO app_definer;
REVOKE ALL ON FUNCTION app.workspace_events() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.workspace_events() TO app_user;
