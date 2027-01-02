-- 0025: Changing a website's words and photos from the dashboard. The site stays
-- where it is hosted. The studio marks the spots a client may change; a small
-- script on the site asks for what's published here and puts it in those spots.
--
-- Owners and managers publish. What staff change waits for one of them.

CREATE TABLE sites (
  org_id            uuid PRIMARY KEY REFERENCES organizations(id),
  url               text NOT NULL CHECK (url ~ '^https?://[^/\s]+$' AND length(url) <= 300),
  -- Off: the client can't change it, and the site shows its own words.
  is_on             boolean NOT NULL DEFAULT false,
  staff_can_suggest boolean NOT NULL DEFAULT true,
  -- The message across the top of every page. Null is none.
  notice            jsonb CHECK (jsonb_typeof(notice) = 'object' AND length(notice::text) <= 4000),
  created_by        uuid REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sites_created_by ON sites (created_by);
CREATE TRIGGER sites_touch BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE site_pages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES sites(org_id),
  path       text NOT NULL CHECK (path ~ '^/' AND length(path) <= 300),
  title      text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  -- The page's file as the studio uploaded it, to find the spots in.
  source     text CHECK (length(source) <= 2000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, path)
);
CREATE TRIGGER site_pages_touch BEFORE UPDATE ON site_pages FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE site_fields (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  page_id    uuid NOT NULL,
  -- What marks the spot on the site: data-pb-edit="key", or the class pb-edit-key.
  key        text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  kind       text NOT NULL CHECK (kind IN ('words', 'button', 'photo', 'gallery')),
  label      text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  -- Which element of the uploaded file it is. Null when marked by hand.
  spot       integer,
  position   integer NOT NULL DEFAULT 0,
  -- What the site says by itself, and what's published over it (null: nothing).
  original   jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(original) = 'object' AND length(original::text) <= 60000),
  live       jsonb CHECK (jsonb_typeof(live) = 'object' AND length(live::text) <= 60000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, key),
  FOREIGN KEY (org_id, page_id) REFERENCES site_pages (org_id, id) ON DELETE CASCADE
);
CREATE INDEX site_fields_page ON site_fields (page_id, position);

CREATE TABLE site_changes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  -- Null is the message across the top.
  page_id    uuid REFERENCES site_pages(id) ON DELETE SET NULL,
  what       text NOT NULL CHECK (length(what) <= 120),
  status     text NOT NULL CHECK (status IN ('waiting', 'published', 'declined')),
  -- [{field, label, kind, from, to}]
  edits      jsonb NOT NULL CHECK (jsonb_typeof(edits) = 'array' AND length(edits::text) <= 400000),
  note       text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  undid      uuid REFERENCES site_changes(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz
);
CREATE INDEX site_changes_org ON site_changes (org_id, created_at DESC);
CREATE INDEX site_changes_page ON site_changes (page_id);
CREATE INDEX site_changes_undid ON site_changes (undid);
CREATE INDEX site_changes_created_by ON site_changes (created_by);
CREATE INDEX site_changes_decided_by ON site_changes (decided_by);

CREATE TABLE site_photos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 255),
  content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  bytes        integer NOT NULL CHECK (bytes BETWEEN 1 AND 10485760),
  storage_key  text NOT NULL UNIQUE CHECK (storage_key LIKE 'orgs/' || org_id::text || '/%'),
  -- Anyone can see it once it has been published, never before.
  is_public    boolean NOT NULL DEFAULT false,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_photos_org ON site_photos (org_id, created_at);
CREATE INDEX site_photos_created_by ON site_photos (created_by);

-- Owner, manager or staff, or the studio with support access.
CREATE FUNCTION app.can_edit_site(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT app.can_manage(p_org) OR app.acts_as(p_org, '{staff}') $$;
REVOKE ALL ON FUNCTION app.can_edit_site(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.can_edit_site(uuid) TO app_user, app_definer;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sites', 'site_pages', 'site_fields', 'site_changes', 'site_photos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_user USING (org_id = (SELECT app.current_org_id())
      AND ((SELECT app.can_edit_site((SELECT app.current_org_id()))) OR (SELECT app.is_studio_admin())))', t || '_read', t);
    EXECUTE format('GRANT SELECT ON %I TO app_user', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO app_definer', t);
  END LOOP;
  -- The studio sets a site up: its address, its pages and the spots.
  FOREACH t IN ARRAY ARRAY['sites', 'site_pages', 'site_fields'] LOOP
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_user
      USING (org_id = (SELECT app.current_org_id()) AND (SELECT app.is_studio_admin()))
      WITH CHECK (org_id = (SELECT app.current_org_id()) AND (SELECT app.is_studio_admin()))', t || '_studio', t);
  END LOOP;
END
$$;
GRANT INSERT (org_id, url, is_on, created_by), UPDATE (url, is_on) ON sites TO app_user;
GRANT INSERT (org_id, path, title, source), UPDATE (path, title, source), DELETE ON site_pages TO app_user;
GRANT INSERT (org_id, page_id, key, kind, label, spot, position, original),
      UPDATE (label, spot, position, original), DELETE ON site_fields TO app_user;
CREATE POLICY site_photos_add ON site_photos FOR INSERT TO app_user
  WITH CHECK (org_id = (SELECT app.current_org_id()) AND NOT is_public AND created_by = (SELECT app.me())
              AND (SELECT app.can_edit_site((SELECT app.current_org_id()))));
GRANT INSERT (id, org_id, name, content_type, bytes, storage_key, created_by) ON site_photos TO app_user;

-- Puts a change on the site. Records what each spot said just before.
CREATE FUNCTION app.publish_site_change(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    c       public.site_changes%ROWTYPE;
    e       jsonb;
    v_from  jsonb;
    v_edits jsonb := '[]';
  BEGIN
    SELECT * INTO c FROM public.site_changes WHERE id = p_id;
    PERFORM 1 FROM public.sites WHERE org_id = c.org_id FOR UPDATE;
    FOR e IN SELECT * FROM jsonb_array_elements(c.edits) LOOP
      IF e ->> 'kind' = 'notice' THEN
        SELECT coalesce(notice, '{}') INTO v_from FROM public.sites WHERE org_id = c.org_id;
        UPDATE public.sites SET notice = nullif(e -> 'to', '{}') WHERE org_id = c.org_id;
      ELSE
        SELECT coalesce(live, original) INTO v_from FROM public.site_fields
        WHERE id = (e ->> 'field')::uuid AND org_id = c.org_id;
        -- The studio took the spot away since.
        CONTINUE WHEN NOT FOUND;
        -- Back to what the site says by itself: nothing to put over it.
        UPDATE public.site_fields SET live = CASE WHEN e -> 'to' = original THEN NULL ELSE e -> 'to' END
        WHERE id = (e ->> 'field')::uuid;
      END IF;
      v_edits := v_edits || jsonb_build_array(e || jsonb_build_object('from', v_from));
    END LOOP;
    UPDATE public.site_changes SET status = 'published', edits = v_edits, decided_by = app.me(), decided_at = now()
    WHERE id = c.id;
    UPDATE public.site_photos p SET is_public = true
    WHERE p.org_id = c.org_id AND NOT p.is_public
      AND p.id::text IN (SELECT x #>> '{}' FROM jsonb_path_query(v_edits, '$[*].to.**.photo') x);
    PERFORM app.write_audit(c.org_id, 'website.published', 'site_changes', c.id::text, NULL,
      jsonb_build_object('what', c.what));
  END
  $$;

-- Saves a change: published at once for owners and managers, waiting for staff.
-- p_edits: [{field, to}]; p_page null is the message across the top, [{to}].
CREATE FUNCTION app.save_site_change(p_page uuid, p_edits jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org   uuid := app.current_org_id();
    s       public.sites%ROWTYPE;
    v_what  text := 'Message across the top';
    v_edits jsonb;
    v_id    uuid;
    v_now   boolean := app.can_manage(v_org);
  BEGIN
    IF NOT app.can_edit_site(v_org) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    SELECT * INTO s FROM public.sites WHERE org_id = v_org;
    IF NOT FOUND OR NOT s.is_on THEN RAISE EXCEPTION 'website_off' USING ERRCODE = 'PB409'; END IF;
    IF NOT v_now AND NOT s.staff_can_suggest THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF p_page IS NULL THEN
      SELECT jsonb_agg(jsonb_build_object('kind', 'notice', 'label', v_what, 'from', coalesce(s.notice, '{}'),
                                          'to', e -> 'to'))
      INTO v_edits FROM jsonb_array_elements(p_edits) e WHERE e -> 'to' IS DISTINCT FROM coalesce(s.notice, '{}');
    ELSE
      SELECT title INTO v_what FROM public.site_pages WHERE id = p_page AND org_id = v_org;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
      SELECT jsonb_agg(jsonb_build_object('field', f.id, 'kind', f.kind, 'label', f.label,
                                          'from', coalesce(f.live, f.original), 'to', e -> 'to') ORDER BY f.position)
      INTO v_edits
      FROM jsonb_array_elements(p_edits) e JOIN public.site_fields f ON f.id = (e ->> 'field')::uuid
      WHERE f.page_id = p_page AND f.org_id = v_org AND e -> 'to' IS DISTINCT FROM coalesce(f.live, f.original);
    END IF;
    IF v_edits IS NULL THEN RAISE EXCEPTION 'nothing_changed' USING ERRCODE = 'PB422'; END IF;
    IF NOT v_now AND (SELECT count(*) FROM public.site_changes WHERE org_id = v_org AND status = 'waiting') >= 50 THEN
      RAISE EXCEPTION 'changes_waiting' USING ERRCODE = 'PB422';
    END IF;
    INSERT INTO public.site_changes (org_id, page_id, what, status, edits, created_by)
    VALUES (v_org, p_page, v_what, 'waiting', v_edits, app.me()) RETURNING id INTO v_id;
    IF v_now THEN
      PERFORM app.publish_site_change(v_id);
    ELSE
      PERFORM app.write_audit(v_org, 'website.suggested', 'site_changes', v_id::text, NULL,
        jsonb_build_object('what', v_what));
      PERFORM app.enqueue_job('website.waiting', v_org, jsonb_build_object('changeId', v_id), now(),
        'website-waiting:' || v_id);
    END IF;
    RETURN jsonb_build_object('id', v_id, 'published', v_now);
  END
  $$;

CREATE FUNCTION app.decide_site_change(p_id uuid, p_ok boolean, p_note text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE c public.site_changes%ROWTYPE;
  BEGIN
    IF NOT app.can_manage(app.current_org_id()) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    SELECT * INTO c FROM public.site_changes WHERE id = p_id AND org_id = app.current_org_id() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF c.status <> 'waiting' THEN RAISE EXCEPTION 'already_decided' USING ERRCODE = 'PB409'; END IF;
    UPDATE public.site_changes SET note = left(btrim(coalesce(p_note, '')), 1000) WHERE id = c.id;
    IF p_ok THEN
      PERFORM app.publish_site_change(c.id);
    ELSE
      UPDATE public.site_changes SET status = 'declined', decided_by = app.me(), decided_at = now() WHERE id = c.id;
      PERFORM app.write_audit(c.org_id, 'website.declined', 'site_changes', c.id::text, NULL,
        jsonb_build_object('what', c.what));
    END IF;
  END
  $$;

-- Puts back what was there before a change. A spot someone has changed since is left alone.
CREATE FUNCTION app.undo_site_change(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    c       public.site_changes%ROWTYPE;
    v_edits jsonb;
    v_id    uuid;
  BEGIN
    IF NOT app.can_manage(app.current_org_id()) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    SELECT * INTO c FROM public.site_changes WHERE id = p_id AND org_id = app.current_org_id() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF c.status <> 'published' THEN RAISE EXCEPTION 'not_published' USING ERRCODE = 'PB409'; END IF;
    SELECT jsonb_agg(e || jsonb_build_object('from', e -> 'to', 'to', e -> 'from')) INTO v_edits
    FROM jsonb_array_elements(c.edits) e
    WHERE e -> 'from' <> e -> 'to' AND e -> 'to' = CASE WHEN e ->> 'kind' = 'notice'
      THEN (SELECT coalesce(s.notice, '{}') FROM public.sites s WHERE s.org_id = c.org_id)
      ELSE (SELECT coalesce(f.live, f.original) FROM public.site_fields f
            WHERE f.id = (e ->> 'field')::uuid AND f.org_id = c.org_id) END;
    IF v_edits IS NULL THEN RAISE EXCEPTION 'changed_since' USING ERRCODE = 'PB409'; END IF;
    INSERT INTO public.site_changes (org_id, page_id, what, status, edits, undid, created_by)
    VALUES (c.org_id, c.page_id, c.what, 'waiting', v_edits, c.id, app.me()) RETURNING id INTO v_id;
    PERFORM app.publish_site_change(v_id);
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.set_site_staff(p_on boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT app.can_manage(app.current_org_id()) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    UPDATE public.sites SET staff_can_suggest = p_on WHERE org_id = app.current_org_id();
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
  END
  $$;

-- What a page on the website shows over its own words. Published content only.
CREATE FUNCTION app.public_site(p_slug text, p_path text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'notice', CASE WHEN nullif(s.notice ->> 'until', '') < to_char(now() AT TIME ZONE o.timezone, 'YYYY-MM-DD')
                     THEN NULL ELSE s.notice END,
      'fields', coalesce((SELECT jsonb_object_agg(f.key, f.live || jsonb_build_object('kind', f.kind))
                          FROM public.site_fields f JOIN public.site_pages p ON p.id = f.page_id
                          WHERE f.org_id = s.org_id AND p.path = p_path AND f.live IS NOT NULL), '{}'))
    FROM public.sites s JOIN public.organizations o ON o.id = s.org_id
    WHERE o.slug = p_slug::citext AND s.is_on AND o.status <> 'archived'
  $$;
CREATE FUNCTION app.public_site_photo(p_id uuid) RETURNS TABLE (storage_key text, content_type text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ SELECT p.storage_key, p.content_type FROM public.site_photos p WHERE p.id = p_id AND p.is_public $$;

-- For the email to owners and managers (worker).
CREATE FUNCTION app.site_change_details(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (SELECT jsonb_build_object('status', c.status, 'what', c.what, 'orgName', o.name, 'orgSlug', o.slug,
        'by', coalesce(nullif(u.name, ''), 'Someone on your team'),
        'to', coalesce((SELECT jsonb_agg(x.email::text ORDER BY x.email) FROM public.memberships m
                        JOIN public.users x ON x.id = m.user_id
                        WHERE m.org_id = o.id AND m.role IN ('owner', 'manager') AND m.status <> 'removed'
                          AND x.disabled_at IS NULL), '[]'))
      FROM public.site_changes c JOIN public.organizations o ON o.id = c.org_id
      LEFT JOIN public.users u ON u.id = c.created_by WHERE c.id = p_id);
  END
  $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.publish_site_change(uuid)', 'app.save_site_change(uuid, jsonb)',
    'app.decide_site_change(uuid, boolean, text)', 'app.undo_site_change(uuid)', 'app.set_site_staff(boolean)',
    'app.public_site(text, text)', 'app.public_site_photo(uuid)', 'app.site_change_details(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app.save_site_change(uuid, jsonb), app.decide_site_change(uuid, boolean, text),
  app.undo_site_change(uuid), app.set_site_staff(boolean), app.public_site(text, text),
  app.public_site_photo(uuid), app.site_change_details(uuid) TO app_user;
