-- 0019: Phase 10 part 6. Branded portal domains (5.17).
--
-- An organization's portal can answer on its own address, such as
-- portal.example.org. The address is only a way in: every page and request is
-- still checked against the signed-in person and the organization's row security.
--
--  pending:  waiting for the DNS record that proves the organization controls it.
--  verified: the record is there; the portal answers on it and sign-in trusts it.
--  live:     we reached the portal through it, so links in emails use it.
--
-- Additive: one new table and new functions.

CREATE TABLE org_domains (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- One address per organization, and one organization per address.
  org_id          uuid NOT NULL UNIQUE REFERENCES organizations(id),
  -- A subdomain: an address of two parts can't hold the CNAME record this needs.
  hostname        text NOT NULL UNIQUE
                  CHECK (length(hostname) <= 200
                         AND hostname ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z][a-z0-9-]*[a-z0-9]$'),
  verify_token    text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '') CHECK (verify_token ~ '^[0-9a-f]{32}$'),
  -- What Railway gives for the address, kept to hand to whoever runs the client's DNS.
  cname_target    text CHECK (length(cname_target) BETWEEN 4 AND 253),
  railway_verify  text CHECK (length(railway_verify) BETWEEN 4 AND 300),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'live')),
  verified_at     timestamptz,
  last_checked_at timestamptz,
  -- Checks in a row that found the proof, or the portal, missing.
  missed_proof    integer NOT NULL DEFAULT 0 CHECK (missed_proof >= 0),
  missed_portal   integer NOT NULL DEFAULT 0 CHECK (missed_portal >= 0),
  last_problem    text CHECK (last_problem IN ('no_record', 'wrong_record', 'dns_unavailable', 'portal_unreachable')),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'pending') = (verified_at IS NULL))
);
CREATE TRIGGER org_domains_touch BEFORE UPDATE ON org_domains FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE org_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_domains FORCE ROW LEVEL SECURITY;
-- The studio sets these up; nobody else sees them.
CREATE POLICY org_domains_read ON org_domains FOR SELECT TO app_user USING ((SELECT app.is_studio_admin()));
CREATE POLICY org_domains_insert ON org_domains FOR INSERT TO app_user
  WITH CHECK (org_id = (SELECT app.current_org_id()) AND (SELECT app.is_studio_admin()));
CREATE POLICY org_domains_update ON org_domains FOR UPDATE TO app_user
  USING (org_id = (SELECT app.current_org_id()) AND (SELECT app.is_studio_admin()))
  WITH CHECK (org_id = (SELECT app.current_org_id()) AND (SELECT app.is_studio_admin()));
CREATE POLICY org_domains_delete ON org_domains FOR DELETE TO app_user
  USING (org_id = (SELECT app.current_org_id()) AND (SELECT app.is_studio_admin()));
-- Never the status, the token or the address once added: a new address is a new proof.
GRANT SELECT, DELETE ON org_domains TO app_user;
GRANT INSERT (org_id, hostname, cname_target, railway_verify, created_by) ON org_domains TO app_user;
GRANT UPDATE (cname_target, railway_verify) ON org_domains TO app_user;
GRANT SELECT, UPDATE ON public.org_domains TO app_definer;

-- Addresses the portal answers on now (worker). Not for an archived
-- organization or one whose plan has no portal.
CREATE FUNCTION app.portal_domains() RETURNS TABLE (hostname text, slug text, live boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  #variable_conflict use_column
  BEGIN
    PERFORM app.require_worker();
    RETURN QUERY SELECT d.hostname, o.slug::text, d.status = 'live'
      FROM public.org_domains d JOIN public.organizations o ON o.id = d.org_id
      WHERE d.status <> 'pending' AND o.status <> 'archived' AND app.has_module(o.id, 'portal');
  END
  $$;

-- Addresses due a check (worker): every five minutes in the first week while
-- it's being set up, otherwise hourly.
CREATE FUNCTION app.domains_due() RETURNS TABLE (id uuid, hostname text, verify_token text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  #variable_conflict use_column
  BEGIN
    PERFORM app.require_worker();
    RETURN QUERY SELECT d.id, d.hostname, d.verify_token
      FROM public.org_domains d JOIN public.organizations o ON o.id = d.org_id
      WHERE o.status <> 'archived' AND (d.last_checked_at IS NULL OR d.last_checked_at < now() -
        CASE WHEN d.status <> 'live' AND d.created_at > now() - interval '7 days'
             THEN interval '5 minutes' ELSE interval '1 hour' END)
      ORDER BY d.last_checked_at NULLS FIRST LIMIT 5;
  END
  $$;

-- What a check found (worker). p_proof: 'ok', 'no_record', 'wrong_record' or
-- 'dns_unavailable' (we couldn't ask, so nothing changes). One bad check doesn't
-- take an address down; three in a row do.
CREATE FUNCTION app.record_domain_check(p_id uuid, p_proof text, p_reached boolean) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE d public.org_domains%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO d FROM public.org_domains WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    d.last_checked_at := now();
    IF p_proof = 'ok' THEN
      d.missed_proof := 0;
      d.verified_at := coalesce(d.verified_at, now());
      d.missed_portal := CASE WHEN p_reached THEN 0 ELSE d.missed_portal + 1 END;
      d.status := CASE WHEN p_reached THEN 'live'
                       WHEN d.status = 'live' AND d.missed_portal < 3 THEN 'live' ELSE 'verified' END;
      d.last_problem := CASE WHEN p_reached THEN NULL ELSE 'portal_unreachable' END;
    ELSIF p_proof IN ('no_record', 'wrong_record') THEN
      d.missed_proof := d.missed_proof + 1;
      d.last_problem := p_proof;
      IF d.missed_proof >= 3 THEN
        d.status := 'pending';
        d.verified_at := NULL;
      END IF;
    ELSE
      d.last_problem := 'dns_unavailable';
    END IF;
    UPDATE public.org_domains SET last_checked_at = d.last_checked_at, missed_proof = d.missed_proof,
      missed_portal = d.missed_portal, status = d.status, verified_at = d.verified_at, last_problem = d.last_problem
    WHERE id = p_id;
    RETURN d.status;
  END
  $$;

-- Whether a sign-in link for this person may open on this address (the sign-in
-- service). Whoever controls the address could read a link that opens there, so
-- only for someone whose whole account is being that organization's customer.
-- Everyone else, studio admins above all, gets a link to our own address.
CREATE FUNCTION app.portal_sign_in_allowed(p_slug text, p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.users u JOIN public.memberships m ON m.user_id = u.id
      JOIN public.organizations o ON o.id = m.org_id
      WHERE u.email = p_email::citext AND u.platform_role IS NULL AND u.disabled_at IS NULL
        AND o.slug = p_slug::citext AND m.role = 'member' AND m.status <> 'removed'
        AND NOT EXISTS (SELECT 1 FROM public.memberships x
                        WHERE x.user_id = u.id AND x.org_id <> o.id AND x.status <> 'removed'))
  $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app.portal_domains()', 'app.domains_due()', 'app.record_domain_check(uuid, text, boolean)',
                           'app.portal_sign_in_allowed(text, text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app.portal_domains(), app.domains_due(), app.record_domain_check(uuid, text, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.portal_sign_in_allowed(text, text) TO app_auth;
