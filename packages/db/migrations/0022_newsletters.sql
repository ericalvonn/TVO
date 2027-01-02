-- 0022: Custom newsletters. The client sends their information, the studio designs
-- it by hand and uploads it, the owner approves it, and it goes out through the
-- same path as every group email: same consent checks, same unsubscribe, same
-- monthly limit. A newsletter's campaign holds who gets it and when; this table
-- holds what it says.
--
--  writing:   the client is still filling it in. Only they see it.
--  requested: sent to the studio, who designs it.
--  ready:     the studio sent it for approval; its campaign says the rest.

CREATE TABLE newsletters (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  issue        text NOT NULL CHECK (length(btrim(issue)) BETWEEN 1 AND 120),
  -- What they filled in; the API checks its shape.
  brief        jsonb NOT NULL DEFAULT '{}'
               CHECK (jsonb_typeof(brief) = 'object' AND length(brief::text) <= 60000),
  status       text NOT NULL DEFAULT 'writing' CHECK (status IN ('writing', 'requested', 'ready')),
  sent_in_by   uuid REFERENCES users(id),
  sent_in_at   timestamptz,
  subject      text NOT NULL DEFAULT '' CHECK (length(subject) <= 200),
  preheader    text NOT NULL DEFAULT '' CHECK (length(preheader) <= 200),
  -- The studio's design, checked and with its pictures hosted here.
  html         text CHECK (length(html) <= 600000),
  plain        text NOT NULL DEFAULT '' CHECK (length(plain) <= 200000),
  checks       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(checks) = 'array'),
  uploaded_by  uuid REFERENCES users(id),
  uploaded_at  timestamptz,
  -- When this design went to the client. A new upload clears it.
  delivered_at timestamptz,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CHECK (status <> 'requested' OR sent_in_at IS NOT NULL OR uploaded_at IS NOT NULL),
  CHECK (delivered_at IS NULL OR (html IS NOT NULL AND subject <> ''))
);
CREATE INDEX newsletters_org ON newsletters (org_id, created_at DESC);
CREATE INDEX newsletters_sent_in_by ON newsletters (sent_in_by);
CREATE INDEX newsletters_uploaded_by ON newsletters (uploaded_by);
CREATE INDEX newsletters_created_by ON newsletters (created_by);
CREATE TRIGGER newsletters_touch BEFORE UPDATE ON newsletters FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE newsletter_files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  newsletter_id uuid NOT NULL,
  -- brief: what the client sent (private). picture: shown inside the finished
  -- email, so anyone holding its address can see it, like any picture in an email.
  role          text NOT NULL CHECK (role IN ('brief', 'picture')),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 255),
  content_type  text NOT NULL CHECK (length(content_type) BETWEEN 1 AND 100),
  bytes         integer NOT NULL CHECK (bytes BETWEEN 1 AND 10485760),
  storage_key   text NOT NULL UNIQUE CHECK (storage_key LIKE 'orgs/' || org_id::text || '/%'),
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, newsletter_id) REFERENCES newsletters (org_id, id) ON DELETE CASCADE,
  CHECK (role <> 'picture' OR content_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp'))
);
CREATE INDEX newsletter_files_newsletter ON newsletter_files (newsletter_id, role);
CREATE INDEX newsletter_files_created_by ON newsletter_files (created_by);

ALTER TABLE campaigns ADD COLUMN newsletter_id uuid;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_newsletter_fk
  FOREIGN KEY (org_id, newsletter_id) REFERENCES newsletters (org_id, id);
CREATE UNIQUE INDEX campaigns_newsletter ON campaigns (newsletter_id) WHERE status <> 'cancelled';

ALTER TABLE newsletters ENABLE ROW LEVEL SECURITY;
ALTER TABLE newsletters FORCE ROW LEVEL SECURITY;
ALTER TABLE newsletter_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE newsletter_files FORCE ROW LEVEL SECURITY;

-- Their owners and managers; the studio once it's sent in (drafts stay theirs).
CREATE POLICY newsletters_read ON newsletters FOR SELECT TO app_user
  USING (((SELECT app.is_studio_admin()) AND status <> 'writing') OR
         (org_id = (SELECT app.current_org_id()) AND (SELECT app.can_manage((SELECT app.current_org_id())))));
CREATE POLICY newsletters_add ON newsletters FOR INSERT TO app_user
  WITH CHECK (org_id = (SELECT app.current_org_id()) AND (SELECT app.can_manage((SELECT app.current_org_id())))
              AND (SELECT app.has_module((SELECT app.current_org_id()), 'email_campaigns')));
CREATE POLICY newsletters_change ON newsletters FOR UPDATE TO app_user
  USING (org_id = (SELECT app.current_org_id()) AND (SELECT app.can_manage((SELECT app.current_org_id())))
         AND status IN ('writing', 'requested'))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY newsletters_remove ON newsletters FOR DELETE TO app_user
  USING (org_id = (SELECT app.current_org_id()) AND (SELECT app.can_manage((SELECT app.current_org_id())))
         AND status = 'writing');
GRANT SELECT, DELETE ON newsletters TO app_user;
GRANT INSERT (org_id, issue, brief, created_by), UPDATE (issue, brief) ON newsletters TO app_user;

CREATE POLICY newsletter_files_read ON newsletter_files FOR SELECT TO app_user
  USING (EXISTS (SELECT 1 FROM newsletters n WHERE n.id = newsletter_files.newsletter_id));
CREATE POLICY newsletter_files_add ON newsletter_files FOR INSERT TO app_user
  WITH CHECK (role = 'brief' AND org_id = (SELECT app.current_org_id())
              AND (SELECT app.can_manage((SELECT app.current_org_id())))
              AND EXISTS (SELECT 1 FROM newsletters n WHERE n.id = newsletter_files.newsletter_id
                          AND n.status IN ('writing', 'requested')));
CREATE POLICY newsletter_files_remove ON newsletter_files FOR DELETE TO app_user
  USING (role = 'brief' AND org_id = (SELECT app.current_org_id())
         AND (SELECT app.can_manage((SELECT app.current_org_id())))
         AND EXISTS (SELECT 1 FROM newsletters n WHERE n.id = newsletter_files.newsletter_id
                     AND n.status IN ('writing', 'requested')));
GRANT SELECT, DELETE ON newsletter_files TO app_user;
GRANT INSERT (id, org_id, newsletter_id, role, name, content_type, bytes, storage_key, created_by)
  ON newsletter_files TO app_user;
GRANT SELECT, INSERT, UPDATE ON public.newsletters TO app_definer;
GRANT SELECT, INSERT, DELETE ON public.newsletter_files TO app_definer;
GRANT INSERT ON public.campaigns TO app_definer;

-- The client sends it to the studio.
CREATE FUNCTION app.send_newsletter_brief(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE n public.newsletters%ROWTYPE;
  BEGIN
    SELECT * INTO n FROM public.newsletters WHERE id = p_id AND org_id = app.current_org_id() FOR UPDATE;
    IF NOT FOUND OR NOT app.can_manage(n.org_id) THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF n.status <> 'writing' THEN RAISE EXCEPTION 'newsletter_sent_in' USING ERRCODE = 'PB409'; END IF;
    UPDATE public.newsletters SET status = 'requested', sent_in_by = app.me(), sent_in_at = now() WHERE id = n.id;
    PERFORM app.write_audit(n.org_id, 'newsletter.sent_in', 'newsletters', n.id::text, NULL,
      jsonb_build_object('issue', n.issue));
    PERFORM app.enqueue_job('newsletter.sent_in', n.org_id, jsonb_build_object('newsletterId', n.id), now(),
      'newsletter-sent-in:' || n.id);
  END
  $$;

-- The studio saves a design. Nobody at the client sees it until it's delivered.
-- Returns the newsletter and the storage keys of the pictures it replaced.
CREATE FUNCTION app.save_newsletter_design(p_org uuid, p_id uuid, p_issue text, p_subject text, p_preheader text,
                                           p_html text, p_plain text, p_checks jsonb, p_pictures jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    n     public.newsletters%ROWTYPE;
    v_id  uuid := p_id;
    v_old jsonb;
  BEGIN
    PERFORM app.require_studio_admin();
    PERFORM app.require_org_context(p_org);
    IF NOT app.has_module(p_org, 'email_campaigns') THEN RAISE EXCEPTION 'module_not_enabled' USING ERRCODE = 'PB403'; END IF;
    IF v_id IS NULL THEN
      INSERT INTO public.newsletters (org_id, issue, status, uploaded_by, uploaded_at, created_by)
      VALUES (p_org, btrim(p_issue), 'requested', app.me(), now(), app.me()) RETURNING id INTO v_id;
    END IF;
    SELECT * INTO n FROM public.newsletters WHERE id = v_id AND org_id = p_org AND status <> 'writing' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF EXISTS (SELECT 1 FROM public.campaigns WHERE newsletter_id = v_id AND status IN ('sending', 'sent')) THEN
      RAISE EXCEPTION 'campaign_locked' USING ERRCODE = 'PB409';
    END IF;
    -- What was waiting for approval isn't this any more.
    UPDATE public.campaigns SET status = 'draft', submitted_by = NULL, submitted_at = NULL, approved_by = NULL,
      approved_at = NULL, send_at = NULL
    WHERE newsletter_id = v_id AND status IN ('pending_approval', 'scheduled');
    WITH gone AS (DELETE FROM public.newsletter_files WHERE newsletter_id = v_id AND role = 'picture' RETURNING storage_key)
      SELECT coalesce(jsonb_agg(storage_key), '[]') INTO v_old FROM gone;
    INSERT INTO public.newsletter_files (id, org_id, newsletter_id, role, name, content_type, bytes, storage_key, created_by)
    SELECT (f ->> 'id')::uuid, p_org, v_id, 'picture', f ->> 'name', f ->> 'type', (f ->> 'bytes')::integer, f ->> 'key', app.me()
    FROM jsonb_array_elements(p_pictures) f;
    UPDATE public.newsletters SET issue = btrim(p_issue), subject = btrim(p_subject), preheader = btrim(p_preheader),
      html = p_html, plain = p_plain, checks = p_checks, uploaded_by = app.me(), uploaded_at = now(), delivered_at = NULL,
      status = 'requested'
    WHERE id = v_id;
    PERFORM app.write_audit(p_org, 'newsletter.uploaded', 'newsletters', v_id::text, NULL,
      jsonb_build_object('issue', btrim(p_issue)));
    RETURN jsonb_build_object('id', v_id, 'replaced', v_old);
  END
  $$;

-- The studio sends the design to the client. Only the owner's approval sends it on.
CREATE FUNCTION app.deliver_newsletter(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE n public.newsletters%ROWTYPE; v_c uuid; v_status text;
  BEGIN
    PERFORM app.require_studio_admin();
    SELECT * INTO n FROM public.newsletters WHERE id = p_id AND status <> 'writing' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    PERFORM app.require_org_context(n.org_id);
    IF n.html IS NULL THEN RAISE EXCEPTION 'newsletter_not_ready' USING ERRCODE = 'PB409'; END IF;
    IF n.subject = '' THEN RAISE EXCEPTION 'missing_required:subject' USING ERRCODE = 'PB422'; END IF;
    SELECT id, status INTO v_c, v_status FROM public.campaigns
    WHERE newsletter_id = n.id AND status <> 'cancelled' FOR UPDATE;
    IF v_status IN ('sending', 'sent') THEN RAISE EXCEPTION 'campaign_locked' USING ERRCODE = 'PB409'; END IF;
    IF v_c IS NULL THEN
      INSERT INTO public.campaigns (org_id, name, subject, preheader, newsletter_id, created_by)
      VALUES (n.org_id, n.issue, n.subject, n.preheader, n.id, app.me()) RETURNING id INTO v_c;
    ELSE
      UPDATE public.campaigns SET name = n.issue, subject = n.subject, preheader = n.preheader WHERE id = v_c;
    END IF;
    UPDATE public.newsletters SET status = 'ready', delivered_at = now() WHERE id = n.id;
    UPDATE public.campaigns SET status = 'pending_approval', submitted_by = app.me(), submitted_at = now(),
      approved_by = NULL, approved_at = NULL, send_at = NULL, review_note = NULL,
      scheduled_for = CASE WHEN scheduled_for > now() THEN scheduled_for END
    WHERE id = v_c AND status = 'draft';
    PERFORM app.write_audit(n.org_id, 'newsletter.delivered', 'newsletters', n.id::text, NULL,
      jsonb_build_object('campaignId', v_c));
    PERFORM app.enqueue_job('newsletter.ready', n.org_id, jsonb_build_object('newsletterId', n.id), now(),
      'newsletter-ready:' || n.id);
    RETURN v_c;
  END
  $$;

-- A newsletter has a design in place of blocks, and only one the studio delivered can be approved.
CREATE OR REPLACE FUNCTION app.submit_campaign(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE c public.campaigns%ROWTYPE := app.campaign_for_change(p_id);
  BEGIN
    IF c.status <> 'draft' THEN RAISE EXCEPTION 'not_a_draft' USING ERRCODE = 'PB409'; END IF;
    IF btrim(c.subject) = '' THEN RAISE EXCEPTION 'missing_required:subject' USING ERRCODE = 'PB422'; END IF;
    IF c.newsletter_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.newsletters WHERE id = c.newsletter_id AND delivered_at IS NOT NULL) THEN
        RAISE EXCEPTION 'newsletter_not_ready' USING ERRCODE = 'PB409';
      END IF;
    ELSIF jsonb_array_length(c.blocks) = 0 THEN
      RAISE EXCEPTION 'missing_required:content' USING ERRCODE = 'PB422';
    END IF;
    IF c.scheduled_for IS NOT NULL AND c.scheduled_for < now() THEN
      RAISE EXCEPTION 'schedule_in_past' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.campaigns SET status = 'pending_approval', submitted_by = app.me(), submitted_at = now(),
      review_note = NULL
    WHERE id = c.id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.campaign_for_job(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (
      SELECT jsonb_build_object('id', c.id, 'orgId', c.org_id, 'status', c.status, 'subject', c.subject,
        'preheader', c.preheader, 'blocks', c.blocks, 'orgName', o.name, 'orgSlug', o.slug::text,
        'branding', o.branding, 'email', coalesce(o.settings -> 'email', '{}'),
        'newsletter', (SELECT jsonb_build_object('html', n.html, 'plain', n.plain) FROM public.newsletters n
                       WHERE n.id = c.newsletter_id))
      FROM public.campaigns c JOIN public.organizations o ON o.id = c.org_id WHERE c.id = p_id);
  END
  $$;

-- The owner asked for a change: the studio hears about it.
CREATE FUNCTION app.campaigns_newsletter_changes() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.enqueue_job('newsletter.changes', NEW.org_id,
      jsonb_build_object('newsletterId', NEW.newsletter_id), now(), 'newsletter-changes:' || NEW.newsletter_id);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER campaigns_newsletter_changes AFTER UPDATE OF status ON campaigns FOR EACH ROW
  WHEN (NEW.newsletter_id IS NOT NULL AND NEW.status = 'draft' AND OLD.status IN ('pending_approval', 'scheduled')
        AND NEW.review_note IS NOT NULL)
  EXECUTE FUNCTION app.campaigns_newsletter_changes();

-- The studio's list. Counts only: never who is on a client's list.
CREATE FUNCTION app.studio_newsletters() RETURNS TABLE (
    id uuid, slug text, org_name text, issue text, status text, title text, campaign_status text, review_note text,
    sent_in_at timestamptz, uploaded_at timestamptz, delivered_at timestamptz, send_at timestamptz, sent integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_studio_admin();
    RETURN QUERY
    SELECT n.id, o.slug::text, o.name, n.issue, n.status, coalesce(n.brief ->> 'title', ''), c.status, c.review_note,
           n.sent_in_at, n.uploaded_at, n.delivered_at, c.send_at,
           (SELECT count(*)::integer FROM public.campaign_sends s
            WHERE s.campaign_id = c.id AND s.status IN ('sent', 'delivered', 'bounced', 'complained'))
    FROM public.newsletters n JOIN public.organizations o ON o.id = n.org_id
    LEFT JOIN public.campaigns c ON c.newsletter_id = n.id AND c.status <> 'cancelled'
    WHERE n.status <> 'writing' ORDER BY n.updated_at DESC LIMIT 300;
  END
  $$;

-- For the emails (worker): who to tell, and about what.
CREATE FUNCTION app.newsletter_details(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (SELECT jsonb_build_object(
        'issue', n.issue, 'status', n.status, 'delivered', n.delivered_at IS NOT NULL, 'campaignId', c.id,
        'campaignStatus', c.status, 'note', c.review_note, 'orgName', o.name, 'orgSlug', o.slug,
        'owners', coalesce((SELECT jsonb_agg(u.email::text ORDER BY u.email) FROM public.memberships m
                            JOIN public.users u ON u.id = m.user_id
                            WHERE m.org_id = o.id AND m.role = 'owner' AND m.status <> 'removed'
                              AND u.disabled_at IS NULL), '[]'),
        'studio', coalesce((SELECT jsonb_agg(u.email::text ORDER BY u.email) FROM public.users u
                            WHERE u.platform_role = 'studio_admin' AND u.disabled_at IS NULL), '[]'))
      FROM public.newsletters n JOIN public.organizations o ON o.id = n.org_id
      LEFT JOIN public.campaigns c ON c.newsletter_id = n.id AND c.status <> 'cancelled' WHERE n.id = p_id);
  END
  $$;

-- A picture in an email: anyone with its address. Never a file the client sent in.
CREATE FUNCTION app.newsletter_picture(p_id uuid) RETURNS TABLE (storage_key text, content_type text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ SELECT f.storage_key, f.content_type FROM public.newsletter_files f WHERE f.id = p_id AND f.role = 'picture' $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.send_newsletter_brief(uuid)',
    'app.save_newsletter_design(uuid, uuid, text, text, text, text, text, jsonb, jsonb)', 'app.deliver_newsletter(uuid)',
    'app.campaigns_newsletter_changes()', 'app.studio_newsletters()', 'app.newsletter_details(uuid)',
    'app.newsletter_picture(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app.send_newsletter_brief(uuid),
  app.save_newsletter_design(uuid, uuid, text, text, text, text, text, jsonb, jsonb), app.deliver_newsletter(uuid),
  app.studio_newsletters(), app.newsletter_details(uuid), app.newsletter_picture(uuid) TO app_user;
