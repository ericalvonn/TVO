-- 0015: Phase 8 performance pass. Row security checks once per query, not once per row.
--
-- Policies called role checks such as app.can_manage(org_id) for every row.
-- Those functions set search_path, so Postgres can't inline them, and each call
-- looks up the person's membership: about 0.17 ms a row, or 3.5 seconds to list
-- 20,000 notes. The rewrite below gives the same answers:
--
--   * Each function rewritten here is true only when its organization is the
--     current one (it begins with app.in_org), so f(org_id) equals
--     org_id = current_org AND f(current_org). The second half has no row in
--     it, so Postgres works it out once per query (an InitPlan).
--   * Calls with no arguments (app.me(), app.is_studio_admin(), ...) are wrapped
--     in a scalar subquery for the same reason.
--   * Functions that can be true for other organizations (has_role,
--     has_module, has_support_access, can_see_studio_work) are left as they are.
--
-- Every policy's meaning is unchanged; the RLS matrix tests prove it, and a
-- catalog test keeps new policies in this form.

DO $$
DECLARE
  p record;
  q text;
  c text;
  guarded constant text :=
    'can_manage|in_org|proof_editor|proof_viewer|can_access_workspace|money_manager|billing_viewer|can_work_task';
BEGIN
  FOR p IN
    SELECT pol.polname, pol.polrelid::regclass AS rel,
           pg_get_expr(pol.polqual, pol.polrelid) AS qual,
           pg_get_expr(pol.polwithcheck, pol.polrelid) AS chk
    FROM pg_policy pol
    JOIN pg_class cl ON cl.oid = pol.polrelid
    WHERE cl.relnamespace IN ('public'::regnamespace, 'auth'::regnamespace)
  LOOP
    q := p.qual;
    c := p.chk;
    -- 1. Calls with no arguments.
    q := regexp_replace(q, 'app\.(me|is_studio_admin|current_org_id|current_user_id)\(\)', '(SELECT app.\1())', 'g');
    c := regexp_replace(c, 'app\.(me|is_studio_admin|current_org_id|current_user_id)\(\)', '(SELECT app.\1())', 'g');
    -- 2. Guarded checks on the row's organization.
    q := regexp_replace(q, 'app\.(' || guarded || ')\(org_id\)',
      '((org_id = (SELECT app.current_org_id())) AND (SELECT app.\1((SELECT app.current_org_id()))))', 'g');
    c := regexp_replace(c, 'app\.(' || guarded || ')\(org_id\)',
      '((org_id = (SELECT app.current_org_id())) AND (SELECT app.\1((SELECT app.current_org_id()))))', 'g');
    q := regexp_replace(q, 'app\.acts_as\(org_id, (''[^'']*''::member_role\[\])\)',
      '((org_id = (SELECT app.current_org_id())) AND (SELECT app.acts_as((SELECT app.current_org_id()), \1)))', 'g');
    c := regexp_replace(c, 'app\.acts_as\(org_id, (''[^'']*''::member_role\[\])\)',
      '((org_id = (SELECT app.current_org_id())) AND (SELECT app.acts_as((SELECT app.current_org_id()), \1)))', 'g');

    IF q IS DISTINCT FROM p.qual THEN
      EXECUTE format('ALTER POLICY %I ON %s USING (%s)', p.polname, p.rel, q);
    END IF;
    IF c IS DISTINCT FROM p.chk THEN
      EXECUTE format('ALTER POLICY %I ON %s WITH CHECK (%s)', p.polname, p.rel, c);
    END IF;
  END LOOP;
END
$$;

-- Staff and volunteers see the contacts and cases they work on. Policies asked
-- "does this person work with this contact?" (app.assignee_sees_contact) and
-- "is this case theirs?" (app.is_my_item) once per row. These two functions
-- return the whole set instead, which Postgres works out once per query and
-- checks with a hash. A case's or appointment's contact is always in the same
-- organization (foreign keys on org_id, contact_id), so the sets hold exactly
-- the rows the old checks allowed.
CREATE FUNCTION app.assignee_contact_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT c.id FROM public.contacts c
    WHERE c.org_id = app.current_org_id() AND c.assigned_to = app.me()
    UNION
    SELECT i.contact_id FROM public.items i
    WHERE i.org_id = app.current_org_id() AND i.assigned_to = app.me() AND i.contact_id IS NOT NULL
    UNION
    SELECT a.contact_id FROM public.appointments a
    WHERE a.org_id = app.current_org_id() AND a.staff_user_id = app.me() AND a.contact_id IS NOT NULL
  $$;

CREATE FUNCTION app.my_item_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    SELECT i.id FROM public.items i WHERE i.org_id = app.current_org_id() AND i.assigned_to = app.me()
  $$;

ALTER FUNCTION app.assignee_contact_ids() OWNER TO app_definer;
ALTER FUNCTION app.my_item_ids() OWNER TO app_definer;
GRANT EXECUTE ON FUNCTION app.assignee_contact_ids(), app.my_item_ids() TO app_user;

DO $$
DECLARE
  p record;
  q text;
  c text;
BEGIN
  FOR p IN
    SELECT pol.polname, pol.polrelid::regclass AS rel,
           pg_get_expr(pol.polqual, pol.polrelid) AS qual,
           pg_get_expr(pol.polwithcheck, pol.polrelid) AS chk
    FROM pg_policy pol
    JOIN pg_class cl ON cl.oid = pol.polrelid
    WHERE cl.relnamespace = 'public'::regnamespace
  LOOP
    q := regexp_replace(p.qual, 'app\.assignee_sees_contact\(([a-z_]+)\)', '(\1 IN (SELECT app.assignee_contact_ids()))', 'g');
    c := regexp_replace(p.chk, 'app\.assignee_sees_contact\(([a-z_]+)\)', '(\1 IN (SELECT app.assignee_contact_ids()))', 'g');
    q := regexp_replace(q, 'app\.is_my_item\(([a-z_]+)\)', '(\1 IN (SELECT app.my_item_ids()))', 'g');
    c := regexp_replace(c, 'app\.is_my_item\(([a-z_]+)\)', '(\1 IN (SELECT app.my_item_ids()))', 'g');
    IF q IS DISTINCT FROM p.qual THEN
      EXECUTE format('ALTER POLICY %I ON %s USING (%s)', p.polname, p.rel, q);
    END IF;
    IF c IS DISTINCT FROM p.chk THEN
      EXECUTE format('ALTER POLICY %I ON %s WITH CHECK (%s)', p.polname, p.rel, c);
    END IF;
  END LOOP;
END
$$;

-- Message threads: app.can_message_contact(contact_id) looked up the contact,
-- the plan's modules and the person's role for every thread, and again for
-- every message (messages are visible through their thread). A thread's contact
-- is always in the thread's organization (foreign key on org_id, contact_id), so
-- the same answer is: the organization checks once, then owners and managers
-- see every thread and staff see their contacts' threads.
ALTER POLICY message_threads_staff_read ON message_threads USING (
  (org_id = (SELECT app.current_org_id()))
  AND (SELECT app.has_module((SELECT app.current_org_id()), 'messaging'))
  AND ((SELECT app.can_manage((SELECT app.current_org_id())))
       OR ((SELECT app.acts_as((SELECT app.current_org_id()), '{staff}'))
           AND contact_id IN (SELECT app.assignee_contact_ids())))
);
