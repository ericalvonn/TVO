-- 0006: Phase 2. Booking (services, staff, availability, blackout dates,
-- appointments), calendar connections and busy times, events with
-- registrations and participants (guardians register minors), check-in, and
-- an in-house background job queue.
--
-- Who sees what:
--   services, staff, hours        everyone in the workspace reads; owners/managers edit;
--                                 staff edit their own hours and days off
--   appointments                  owners/managers all; staff their own; members theirs
--   calendar connections          the person who connected it; owners/managers see
--                                 that it exists (never the tokens)
--   events                        workspace reads; owners/managers edit; members read published
--   registrations, participants   owners/managers; members their own. Staff and volunteers
--                                 see the roster only through app.event_roster (audited)
--   jobs                          nobody directly; only the worker functions
-- Times are stored in UTC (timestamptz); each row keeps the organization's
-- timezone so local times survive daylight saving changes.

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE contacts DROP CONSTRAINT contacts_source_check;
ALTER TABLE contacts ADD CONSTRAINT contacts_source_check
  CHECK (source IN ('manual', 'form', 'import', 'portal', 'booking', 'event'));

------------------------------------------------------------------------------
-- Helpers
------------------------------------------------------------------------------

-- Mirrors resolveEntitlements(): plan modules, plus overrides set true, minus overrides set false.
CREATE FUNCTION app.has_module(p_org uuid, p_key text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.organizations o LEFT JOIN public.plans p ON p.code = o.plan_code
      WHERE o.id = p_org
        AND (p_key = ANY (coalesce(p.modules, '{}')) OR o.module_overrides ->> p_key = 'true')
        AND (o.module_overrides ->> p_key) IS DISTINCT FROM 'false')
  $$;

-- Owners, managers and staff take bookings. Volunteers do not.
CREATE FUNCTION app.is_bookable_staff(p_org uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
      WHERE m.org_id = p_org AND m.user_id = p_user AND m.status <> 'removed'
        AND u.disabled_at IS NULL AND m.role IN ('owner', 'manager', 'staff'))
  $$;

-- Someone who works here, or a studio admin with support access.
CREATE FUNCTION app.is_worker_here(p_org uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$
    SELECT app.in_org(p_org)
       AND (app.is_org_worker(p_org, app.me()) OR app.has_support_access(p_org))
  $$;

-- Job functions refuse to run unless the background worker marked its transaction.
-- This keeps request handlers from calling them by mistake; it is not a boundary
-- against the API itself, which already holds the keys to decrypt tokens.
CREATE FUNCTION app.require_worker() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog
  AS $$
  BEGIN
    IF current_setting('app.job_worker', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
  END
  $$;

CREATE FUNCTION app.local_label(p_at timestamptz, p_tz text) RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT to_char(p_at AT TIME ZONE p_tz, 'FMDay, FMMonth FMDD "at" FMHH12:MI AM') $$;

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

CREATE TABLE services (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES organizations(id),
  slug                  citext NOT NULL
                        CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 2 AND 63),
  name                  text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description           text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  duration_minutes      integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 720),
  buffer_before_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_before_minutes BETWEEN 0 AND 240),
  buffer_after_minutes  integer NOT NULL DEFAULT 0 CHECK (buffer_after_minutes BETWEEN 0 AND 240),
  travel_minutes        integer NOT NULL DEFAULT 0 CHECK (travel_minutes BETWEEN 0 AND 240),
  price_cents           integer CHECK (price_cents IS NULL OR price_cents BETWEEN 0 AND 10000000),
  location_type         text NOT NULL DEFAULT 'in_person'
                        CHECK (location_type IN ('in_person', 'video', 'phone', 'travel')),
  location_details      text NOT NULL DEFAULT '' CHECK (length(location_details) <= 500),
  min_notice_minutes    integer NOT NULL DEFAULT 120 CHECK (min_notice_minutes BETWEEN 0 AND 43200),
  max_days_ahead        integer NOT NULL DEFAULT 60 CHECK (max_days_ahead BETWEEN 1 AND 365),
  slot_step_minutes     integer NOT NULL DEFAULT 30
                        CHECK (slot_step_minutes IN (5, 10, 15, 20, 30, 45, 60, 90, 120)),
  is_public             boolean NOT NULL DEFAULT true,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, slug),
  CONSTRAINT services_travel_only_when_travelling CHECK (travel_minutes = 0 OR location_type = 'travel')
);
CREATE TRIGGER services_touch BEFORE UPDATE ON services FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Who can be booked for a service.
CREATE TABLE service_staff (
  org_id     uuid NOT NULL REFERENCES organizations(id),
  service_id uuid NOT NULL,
  user_id    uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service_id, user_id),
  FOREIGN KEY (org_id, service_id) REFERENCES services (org_id, id) ON DELETE CASCADE
);
CREATE INDEX service_staff_user ON service_staff (org_id, user_id);

-- Weekly hours, in the organization's local time. weekday: 0 = Sunday.
CREATE TABLE availability_rules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  weekday    smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time   time NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_time > start_time)
);
CREATE INDEX availability_rules_user ON availability_rules (org_id, user_id, weekday);

-- Days off, in local dates. A null user closes booking for the whole organization.
CREATE TABLE blackout_dates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  user_id    uuid REFERENCES users(id),
  starts_on  date NOT NULL,
  ends_on    date NOT NULL,
  reason     text NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);
CREATE INDEX blackout_dates_org ON blackout_dates (org_id, starts_on);

-- One calendar per person per organization. Tokens arrive already encrypted by
-- the API (AES-256-GCM); the database only ever holds ciphertext.
CREATE TABLE calendar_connections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  user_id          uuid NOT NULL REFERENCES users(id),
  provider         text NOT NULL CHECK (provider IN ('google', 'microsoft', 'memory')),
  account_email    text CHECK (length(account_email) <= 254),
  tokens_encrypted text NOT NULL CHECK (tokens_encrypted ~ '^v1\.[A-Za-z0-9]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  calendar_id      text NOT NULL DEFAULT 'primary' CHECK (length(calendar_id) <= 300),
  -- Reserved for incremental event sync; busy times are read by window today.
  sync_cursor      text CHECK (length(sync_cursor) <= 2000),
  status           text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'error')),
  last_synced_at   timestamptz,
  last_error       text CHECK (length(last_error) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, user_id)
);
CREATE TRIGGER calendar_connections_touch BEFORE UPDATE ON calendar_connections
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Busy times read from a connected calendar. Times only: no titles or attendees.
CREATE TABLE calendar_busy_blocks (
  id            bigserial PRIMARY KEY,
  org_id        uuid NOT NULL REFERENCES organizations(id),
  user_id       uuid NOT NULL REFERENCES users(id),
  connection_id uuid NOT NULL,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  CHECK (ends_at > starts_at),
  FOREIGN KEY (org_id, connection_id) REFERENCES calendar_connections (org_id, id) ON DELETE CASCADE
);
CREATE INDEX calendar_busy_blocks_user ON calendar_busy_blocks (org_id, user_id, starts_at);

CREATE TABLE appointments (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES organizations(id),
  service_id             uuid NOT NULL,
  staff_user_id          uuid NOT NULL REFERENCES users(id),
  contact_id             uuid NOT NULL,
  starts_at              timestamptz NOT NULL,
  ends_at                timestamptz NOT NULL,
  -- The time held on the staff member's calendar: buffers and travel included.
  blocked_from           timestamptz NOT NULL,
  blocked_until          timestamptz NOT NULL,
  timezone               text NOT NULL CHECK (app.is_valid_timezone(timezone)),
  status                 text NOT NULL DEFAULT 'booked'
                         CHECK (status IN ('booked', 'cancelled', 'completed', 'no_show')),
  location               text NOT NULL DEFAULT '' CHECK (length(location) <= 500),
  notes                  text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  source                 text NOT NULL CHECK (source IN ('widget', 'portal', 'staff')),
  consents               jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(consents) = 'array'),
  manage_token_hash      text NOT NULL UNIQUE CHECK (manage_token_hash ~ '^[0-9a-f]{64}$'),
  -- Null only for seeded rows made without the API's key; their emails link to the portal.
  manage_token_enc       text,
  calendar_connection_id uuid,
  calendar_event_id      text CHECK (length(calendar_event_id) <= 1024),
  reschedule_count       integer NOT NULL DEFAULT 0,
  cancelled_at           timestamptz,
  cancelled_by           text CHECK (cancelled_by IN ('client', 'staff')),
  cancel_reason          text CHECK (length(cancel_reason) <= 500),
  created_by             uuid REFERENCES users(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, service_id) REFERENCES services (org_id, id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  CHECK (ends_at > starts_at AND blocked_from <= starts_at AND blocked_until >= ends_at),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  -- Nobody is booked twice: two live appointments for one person never overlap.
  CONSTRAINT appointments_no_double_booking EXCLUDE USING gist (
    org_id WITH =, staff_user_id WITH =, tstzrange(blocked_from, blocked_until, '[)') WITH &&
  ) WHERE (status = 'booked')
);
CREATE INDEX appointments_org_time ON appointments (org_id, starts_at);
CREATE INDEX appointments_contact ON appointments (org_id, contact_id, starts_at);
CREATE INDEX appointments_staff ON appointments (org_id, staff_user_id, starts_at);
CREATE TRIGGER appointments_touch BEFORE UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

CREATE TABLE events (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES organizations(id),
  slug                   citext NOT NULL
                         CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) BETWEEN 2 AND 63),
  title                  text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  description            text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  starts_at              timestamptz NOT NULL,
  ends_at                timestamptz NOT NULL,
  timezone               text NOT NULL CHECK (app.is_valid_timezone(timezone)),
  location               text NOT NULL DEFAULT '' CHECK (length(location) <= 300),
  capacity               integer CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 100000),
  waitlist_enabled       boolean NOT NULL DEFAULT true,
  -- youth: participants are minors registered by a parent or guardian.
  audience               text NOT NULL DEFAULT 'all' CHECK (audience IN ('youth', 'adults', 'all')),
  min_age                integer CHECK (min_age BETWEEN 0 AND 120),
  max_age                integer CHECK (max_age BETWEEN 0 AND 120),
  price_cents            integer CHECK (price_cents IS NULL OR price_cents BETWEEN 0 AND 10000000),
  collect_medical_notes  boolean NOT NULL DEFAULT false,
  collect_pickup         boolean NOT NULL DEFAULT false,
  status                 text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled')),
  registration_closes_at timestamptz,
  created_by             uuid REFERENCES users(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, slug),
  CHECK (ends_at > starts_at),
  CHECK (min_age IS NULL OR max_age IS NULL OR max_age >= min_age),
  CONSTRAINT events_pickup_for_youth CHECK (audience = 'youth' OR NOT collect_pickup),
  CONSTRAINT events_youth_are_minors CHECK (audience <> 'youth' OR max_age IS NULL OR max_age < 18)
);
CREATE INDEX events_org_time ON events (org_id, starts_at);
CREATE TRIGGER events_touch BEFORE UPDATE ON events FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- A registration is made by one adult (the guardian, for a youth event).
CREATE TABLE registrations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES organizations(id),
  event_id              uuid NOT NULL,
  registrant_contact_id uuid NOT NULL,
  status                text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'waitlisted', 'cancelled')),
  pickup_name           text CHECK (length(btrim(pickup_name)) BETWEEN 1 AND 120),
  pickup_phone          text CHECK (pickup_phone ~ '^\+?[0-9 ().-]{7,25}$'),
  guardian_attested_at  timestamptz,
  payment_status        text NOT NULL DEFAULT 'not_required'
                        CHECK (payment_status IN ('not_required', 'due', 'paid', 'waived')),
  consents              jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(consents) = 'array'),
  source                text NOT NULL CHECK (source IN ('widget', 'portal', 'staff')),
  manage_token_hash     text NOT NULL UNIQUE CHECK (manage_token_hash ~ '^[0-9a-f]{64}$'),
  manage_token_enc      text,
  submitted_by_user_id  uuid REFERENCES users(id),
  cancelled_at          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, event_id) REFERENCES events (org_id, id),
  FOREIGN KEY (org_id, registrant_contact_id) REFERENCES contacts (org_id, id)
);
CREATE INDEX registrations_event ON registrations (org_id, event_id, created_at);
CREATE INDEX registrations_registrant ON registrations (org_id, registrant_contact_id);
CREATE TRIGGER registrations_touch BEFORE UPDATE ON registrations FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Who attends. For a youth event each participant is a minor contact; otherwise
-- the registrant attends. Youth fields are the minimum the event needs.
CREATE TABLE event_participants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  event_id        uuid NOT NULL,
  registration_id uuid NOT NULL,
  contact_id      uuid NOT NULL,
  age_or_grade    text CHECK (length(btrim(age_or_grade)) BETWEEN 1 AND 20),
  medical_notes   text CHECK (length(medical_notes) <= 500),
  status          text NOT NULL CHECK (status IN ('confirmed', 'waitlisted', 'cancelled')),
  checked_in_at   timestamptz,
  checked_in_by   uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, event_id) REFERENCES events (org_id, id),
  FOREIGN KEY (org_id, registration_id) REFERENCES registrations (org_id, id),
  FOREIGN KEY (org_id, contact_id) REFERENCES contacts (org_id, id),
  CONSTRAINT event_participants_checkin_confirmed CHECK (checked_in_at IS NULL OR status = 'confirmed')
);
CREATE UNIQUE INDEX event_participants_once ON event_participants (event_id, contact_id) WHERE status <> 'cancelled';
CREATE INDEX event_participants_registration ON event_participants (registration_id);
CREATE INDEX event_participants_contact ON event_participants (org_id, contact_id);
CREATE TRIGGER event_participants_touch BEFORE UPDATE ON event_participants
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Background work: reminders, calendar writes and syncs, waitlist emails.
-- Claimed with FOR UPDATE SKIP LOCKED by the worker inside the API service.
CREATE TABLE jobs (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL CHECK (kind ~ '^[a-z]+(\.[a-z_]+)*$'),
  org_id       uuid REFERENCES organizations(id),
  payload      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload) = 'object'),
  run_at       timestamptz NOT NULL DEFAULT now(),
  attempts     integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  locked_at    timestamptz,
  locked_by    text,
  last_error   text CHECK (length(last_error) <= 1000),
  done_at      timestamptz,
  failed_at    timestamptz,
  dedupe_key   text CHECK (length(dedupe_key) <= 300),
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- One waiting job per key; a running job frees its key so a newer change can queue behind it.
CREATE UNIQUE INDEX jobs_dedupe ON jobs (dedupe_key)
  WHERE done_at IS NULL AND failed_at IS NULL AND locked_at IS NULL;
CREATE INDEX jobs_due ON jobs (run_at) WHERE done_at IS NULL AND failed_at IS NULL;

------------------------------------------------------------------------------
-- Staff now see the contacts they have appointments with.
------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.assignee_sees_contact(p_contact uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.contacts c
      WHERE c.id = p_contact AND c.org_id = app.current_org_id()
        AND (c.assigned_to = app.me()
             OR EXISTS (SELECT 1 FROM public.items i
                        WHERE i.contact_id = c.id AND i.org_id = c.org_id AND i.assigned_to = app.me())
             OR EXISTS (SELECT 1 FROM public.appointments a
                        WHERE a.contact_id = c.id AND a.org_id = c.org_id AND a.staff_user_id = app.me())))
  $$;

------------------------------------------------------------------------------
-- Guards
------------------------------------------------------------------------------

CREATE FUNCTION app.bookable_user_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.user_id IS NOT NULL AND NOT app.is_bookable_staff(NEW.org_id, NEW.user_id) THEN
      RAISE EXCEPTION 'not_bookable_staff' USING ERRCODE = 'PB422';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER service_staff_guard BEFORE INSERT OR UPDATE ON service_staff
  FOR EACH ROW EXECUTE FUNCTION app.bookable_user_guard();
CREATE TRIGGER availability_rules_guard BEFORE INSERT OR UPDATE ON availability_rules
  FOR EACH ROW EXECUTE FUNCTION app.bookable_user_guard();
CREATE TRIGGER blackout_dates_guard BEFORE INSERT OR UPDATE ON blackout_dates
  FOR EACH ROW EXECUTE FUNCTION app.bookable_user_guard();

------------------------------------------------------------------------------
-- Jobs
------------------------------------------------------------------------------

CREATE FUNCTION app.enqueue_job(p_kind text, p_org uuid, p_payload jsonb, p_run_at timestamptz, p_dedupe text)
  RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    INSERT INTO public.jobs AS j (kind, org_id, payload, run_at, dedupe_key)
    VALUES (p_kind, p_org, p_payload, coalesce(p_run_at, now()), p_dedupe)
    ON CONFLICT (dedupe_key) WHERE done_at IS NULL AND failed_at IS NULL AND locked_at IS NULL
    DO UPDATE SET run_at = least(j.run_at, EXCLUDED.run_at), payload = EXCLUDED.payload
  $$;

-- Takes up to p_limit due jobs. A job locked for over five minutes is presumed
-- abandoned (the worker died) and is taken again.
CREATE FUNCTION app.claim_jobs(p_worker text, p_limit integer)
  RETURNS TABLE (id bigint, kind text, org_id uuid, payload jsonb, attempts integer)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  #variable_conflict use_column
  BEGIN
    PERFORM app.require_worker();
    RETURN QUERY
    UPDATE public.jobs j SET locked_at = now(), locked_by = p_worker, attempts = j.attempts + 1
    WHERE j.id IN (
      SELECT x.id FROM public.jobs x
      WHERE x.done_at IS NULL AND x.failed_at IS NULL AND x.run_at <= now()
        AND (x.locked_at IS NULL OR x.locked_at < now() - interval '5 minutes')
      ORDER BY x.run_at, x.id
      LIMIT least(greatest(p_limit, 1), 50)
      FOR UPDATE SKIP LOCKED)
    RETURNING j.id, j.kind, j.org_id, j.payload, j.attempts;
  END
  $$;

-- Marks a job done, or schedules a retry with backoff (1, 4, 9, 16... minutes).
CREATE FUNCTION app.finish_job(p_id bigint, p_error text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE j public.jobs%ROWTYPE;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO j FROM public.jobs WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    IF p_error IS NULL THEN
      UPDATE public.jobs SET done_at = now(), locked_at = NULL, last_error = NULL WHERE id = p_id;
    ELSIF j.attempts >= j.max_attempts THEN
      UPDATE public.jobs SET failed_at = now(), locked_at = NULL, last_error = left(p_error, 1000) WHERE id = p_id;
    ELSIF j.dedupe_key IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.jobs x WHERE x.dedupe_key = j.dedupe_key AND x.id <> j.id
              AND x.done_at IS NULL AND x.failed_at IS NULL AND x.locked_at IS NULL) THEN
      -- A newer copy is already waiting; let it do the work.
      UPDATE public.jobs SET done_at = now(), locked_at = NULL, last_error = 'superseded' WHERE id = p_id;
    ELSE
      UPDATE public.jobs SET locked_at = NULL, last_error = left(p_error, 1000),
        run_at = now() + make_interval(mins => j.attempts * j.attempts)
      WHERE id = p_id;
    END IF;
  END
  $$;

-- Each worker tick: queue a busy-time sync for calendars not read lately, and
-- clear out finished jobs older than 30 days.
CREATE FUNCTION app.enqueue_calendar_syncs(p_every_minutes integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE c record; n integer := 0;
  BEGIN
    PERFORM app.require_worker();
    FOR c IN SELECT id, org_id FROM public.calendar_connections
             WHERE last_synced_at IS NULL OR last_synced_at < now() - make_interval(mins => p_every_minutes) LOOP
      PERFORM app.enqueue_job('calendar.sync', c.org_id, jsonb_build_object('connectionId', c.id), now(),
                              'calendar-sync:' || c.id);
      n := n + 1;
    END LOOP;
    DELETE FROM public.jobs WHERE done_at < now() - interval '30 days';
    RETURN n;
  END
  $$;

------------------------------------------------------------------------------
-- Booking
------------------------------------------------------------------------------

-- Every open start time for a service between two instants, per bookable person.
-- Steps through each local working window so daylight saving changes land right,
-- then drops times inside minimum notice or past the booking horizon, on days
-- off, or overlapping (with buffers and travel) a booking or calendar busy time.
-- Busy times that match one of our own calendar entries are ignored.
CREATE FUNCTION app.open_slots(p_service uuid, p_from timestamptz, p_to timestamptz, p_staff uuid, p_ignore uuid)
  RETURNS TABLE (slot_start timestamptz, staff_user_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    WITH s AS (
      SELECT sv.id, sv.org_id, sv.slot_step_minutes, sv.duration_minutes, o.timezone AS tz,
             make_interval(mins => sv.duration_minutes) AS dur,
             make_interval(mins => sv.buffer_before_minutes + sv.travel_minutes) AS pre,
             make_interval(mins => sv.buffer_after_minutes + sv.travel_minutes) AS post,
             greatest(p_from, now() + make_interval(mins => sv.min_notice_minutes)) AS lo,
             least(p_to, now() + make_interval(days => sv.max_days_ahead)) AS hi
      FROM public.services sv JOIN public.organizations o ON o.id = sv.org_id
      WHERE sv.id = p_service AND sv.status = 'active'),
    staff AS (
      SELECT ss.user_id FROM public.service_staff ss JOIN s ON ss.service_id = s.id
      WHERE app.is_bookable_staff(s.org_id, ss.user_id) AND (p_staff IS NULL OR ss.user_id = p_staff)),
    days AS (
      SELECT d::date AS day FROM s,
        generate_series(((s.lo AT TIME ZONE s.tz)::date)::timestamp, ((s.hi AT TIME ZONE s.tz)::date)::timestamp,
                        interval '1 day') d
      WHERE s.lo < s.hi),
    candidates AS (
      SELECT st.user_id,
             ((dy.day + r.start_time) + n * make_interval(mins => s.slot_step_minutes)) AT TIME ZONE s.tz AS start_at
      FROM s CROSS JOIN staff st CROSS JOIN days dy
      JOIN public.availability_rules r
        ON r.org_id = s.org_id AND r.user_id = st.user_id AND r.weekday = extract(dow FROM dy.day)
      CROSS JOIN LATERAL generate_series(0,
        floor((extract(epoch FROM (r.end_time - r.start_time)) - s.duration_minutes * 60)
              / (s.slot_step_minutes * 60))::integer) n
      WHERE NOT EXISTS (
        SELECT 1 FROM public.blackout_dates b
        WHERE b.org_id = s.org_id AND (b.user_id IS NULL OR b.user_id = st.user_id)
          AND dy.day BETWEEN b.starts_on AND b.ends_on))
    SELECT DISTINCT c.start_at, c.user_id
    FROM candidates c CROSS JOIN s
    WHERE c.start_at >= s.lo AND c.start_at < s.hi
      AND NOT EXISTS (
        SELECT 1 FROM public.appointments a
        WHERE a.org_id = s.org_id AND a.staff_user_id = c.user_id AND a.status = 'booked'
          AND a.id IS DISTINCT FROM p_ignore
          AND tstzrange(a.blocked_from, a.blocked_until, '[)')
              && tstzrange(c.start_at - s.pre, c.start_at + s.dur + s.post, '[)'))
      AND NOT EXISTS (
        SELECT 1 FROM public.calendar_busy_blocks b
        WHERE b.org_id = s.org_id AND b.user_id = c.user_id
          AND tstzrange(b.starts_at, b.ends_at, '[)')
              && tstzrange(c.start_at - s.pre, c.start_at + s.dur + s.post, '[)')
          AND NOT EXISTS (
            SELECT 1 FROM public.appointments own
            WHERE own.org_id = b.org_id AND own.staff_user_id = b.user_id
              AND own.calendar_event_id IS NOT NULL
              AND own.starts_at = b.starts_at AND own.ends_at = b.ends_at))
    ORDER BY 1, 2
  $$;

-- The organization behind a public booking or event page, if it takes them.
CREATE FUNCTION app.public_org_for(p_org_slug text, p_module text) RETURNS public.organizations
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.organizations%ROWTYPE;
  BEGIN
    SELECT * INTO v FROM public.organizations
    WHERE slug = p_org_slug::citext AND status IN ('onboarding', 'active');
    IF NOT FOUND OR NOT app.has_module(v.id, p_module) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.service_json(p_service uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'slug', sv.slug::text, 'name', sv.name, 'description', sv.description,
      'durationMinutes', sv.duration_minutes, 'priceCents', sv.price_cents,
      'locationType', sv.location_type,
      'locationDetails', CASE WHEN sv.location_type = 'travel' THEN '' ELSE sv.location_details END,
      'minNoticeMinutes', sv.min_notice_minutes, 'maxDaysAhead', sv.max_days_ahead)
    FROM public.services sv WHERE sv.id = p_service
  $$;

-- What a booking widget shows first: the organization and its public services.
CREATE FUNCTION app.public_booking(p_org_slug text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'booking');
  BEGIN
    RETURN jsonb_build_object(
      'org', jsonb_build_object('slug', v.slug::text, 'name', v.name, 'timezone', v.timezone, 'branding', v.branding),
      'services', coalesce((
        SELECT jsonb_agg(app.service_json(sv.id) ORDER BY sv.name)
        FROM public.services sv
        WHERE sv.org_id = v.id AND sv.status = 'active' AND sv.is_public
          AND EXISTS (SELECT 1 FROM public.service_staff ss WHERE ss.service_id = sv.id)), '[]'::jsonb));
  END
  $$;

-- Open times for a service over local dates [p_from, p_to] (at most 42 days).
-- The public sees times only, never who they would be booked with.
CREATE FUNCTION app.public_slots(p_org_slug text, p_service_slug text, p_from date, p_to date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v   public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'booking');
    svc public.services%ROWTYPE;
    v_worker boolean := app.is_worker_here(v.id);
  BEGIN
    SELECT * INTO svc FROM public.services
    WHERE org_id = v.id AND slug = p_service_slug::citext AND status = 'active' AND (is_public OR v_worker);
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF p_to < p_from OR p_to - p_from > 42 THEN RAISE EXCEPTION 'invalid_range' USING ERRCODE = 'PB422'; END IF;
    RETURN jsonb_build_object(
      'timezone', v.timezone,
      'service', app.service_json(svc.id),
      'slots', coalesce((
        SELECT jsonb_agg(t ORDER BY t) FROM (
          SELECT DISTINCT o.slot_start AS t
          FROM app.open_slots(svc.id, (p_from::timestamp) AT TIME ZONE v.timezone,
                              ((p_to + 1)::timestamp) AT TIME ZONE v.timezone, NULL, NULL) o) x), '[]'::jsonb));
  END
  $$;

-- Everything the API needs to confirm, remind about or sync an appointment.
-- manageTokenEnc lets the API rebuild the manage link; the API never sends it on.
CREATE FUNCTION app.appointment_json(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'id', a.id, 'status', a.status, 'startsAt', a.starts_at, 'endsAt', a.ends_at, 'timezone', a.timezone,
      'location', a.location, 'notes', a.notes, 'source', a.source,
      -- Calendar invite revision: rises with each move, and once more when cancelled.
      'sequence', a.reschedule_count + CASE WHEN a.status = 'cancelled' THEN 1 ELSE 0 END,
      'canChange', a.status = 'booked' AND a.starts_at > now(),
      'service', app.service_json(a.service_id),
      'org', jsonb_build_object('id', o.id, 'slug', o.slug::text, 'name', o.name, 'branding', o.branding),
      'staff', jsonb_build_object('id', u.id, 'name', u.name, 'email', u.email::text),
      'contact', jsonb_build_object('id', c.id, 'firstName', c.first_name, 'lastName', c.last_name,
                                    'email', c.email::text),
      'calendarConnectionId', a.calendar_connection_id, 'calendarEventId', a.calendar_event_id,
      'manageTokenEnc', a.manage_token_enc)
    FROM public.appointments a
    JOIN public.organizations o ON o.id = a.org_id
    JOIN public.users u ON u.id = a.staff_user_id
    JOIN public.contacts c ON c.id = a.contact_id
    WHERE a.id = p_id
  $$;

-- (Re)queues reminders and the calendar write for an appointment. Reminder
-- offsets come from settings.booking.reminder_minutes (default 24 hours and 2 hours).
CREATE FUNCTION app.queue_appointment_jobs(p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE a public.appointments%ROWTYPE; v_offsets jsonb; m integer;
  BEGIN
    SELECT * INTO a FROM public.appointments WHERE id = p_id;
    UPDATE public.jobs SET done_at = now(), last_error = 'superseded'
    WHERE kind = 'appointment.reminder' AND payload ->> 'appointmentId' = p_id::text
      AND done_at IS NULL AND failed_at IS NULL AND locked_at IS NULL;
    IF a.status = 'booked' THEN
      SELECT coalesce(o.settings -> 'booking' -> 'reminder_minutes', '[1440, 120]'::jsonb) INTO v_offsets
      FROM public.organizations o WHERE o.id = a.org_id;
      IF jsonb_typeof(v_offsets) <> 'array' THEN v_offsets := '[1440, 120]'; END IF;
      FOR m IN SELECT DISTINCT (x #>> '{}')::integer FROM jsonb_array_elements(v_offsets) x
               WHERE jsonb_typeof(x) = 'number' AND (x #>> '{}')::numeric BETWEEN 5 AND 20160 LOOP
        IF a.starts_at - make_interval(mins => m) > now() THEN
          PERFORM app.enqueue_job('appointment.reminder', a.org_id,
            jsonb_build_object('appointmentId', a.id, 'startsAt', a.starts_at, 'minutesBefore', m),
            a.starts_at - make_interval(mins => m),
            'appt-reminder:' || a.id || ':' || m || ':' || extract(epoch FROM a.starts_at)::bigint);
        END IF;
      END LOOP;
    END IF;
    PERFORM app.enqueue_job('calendar.push', a.org_id, jsonb_build_object('appointmentId', a.id), now(),
                            'calendar-push:' || a.id);
  END
  $$;

-- Books a time for the public (widget), a signed-in member (portal) or someone
-- who works here (on a client's behalf). The API makes the manage token and
-- passes its sha256 hash and its encrypted form.
--   p_details: first_name, last_name, email, phone, notes, address (travel services),
--              and for workers: contact_id, staff_user_id
CREATE FUNCTION app.book_appointment(p_org_slug text, p_service_slug text, p_starts_at timestamptz,
                                     p_details jsonb, p_token_hash text, p_token_enc text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org     public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'booking');
    v_svc     public.services%ROWTYPE;
    v_user    uuid := app.me();
    v_worker  boolean;
    v_member  boolean := false;
    v_staff   uuid;
    v_want    uuid;
    v_contact uuid;
    v_email   text;
    v_first   text;
    v_loc     text;
    v_id      uuid;
    v_source  text;
  BEGIN
    v_worker := app.is_worker_here(v_org.id);
    IF NOT v_worker AND v_user IS NOT NULL AND app.in_org(v_org.id) THEN
      v_member := app.has_role(v_org.id, '{member}');
    END IF;
    IF jsonb_typeof(p_details) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'invalid_details' USING ERRCODE = 'PB422';
    END IF;
    SELECT * INTO v_svc FROM public.services
    WHERE org_id = v_org.id AND slug = p_service_slug::citext AND status = 'active' AND (is_public OR v_worker);
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;

    IF v_worker AND nullif(p_details ->> 'staff_user_id', '') IS NOT NULL THEN
      v_want := (p_details ->> 'staff_user_id')::uuid;
    END IF;
    -- The least-booked free person that day takes it.
    SELECT o.staff_user_id INTO v_staff
    FROM app.open_slots(v_svc.id, p_starts_at, p_starts_at + interval '1 second', v_want, NULL) o
    WHERE o.slot_start = p_starts_at
    ORDER BY (SELECT count(*) FROM public.appointments a
              WHERE a.org_id = v_org.id AND a.staff_user_id = o.staff_user_id AND a.status = 'booked'
                AND (a.starts_at AT TIME ZONE v_org.timezone)::date = (p_starts_at AT TIME ZONE v_org.timezone)::date),
             o.staff_user_id
    LIMIT 1;
    IF v_staff IS NULL THEN RAISE EXCEPTION 'slot_unavailable' USING ERRCODE = 'PB409'; END IF;

    IF v_worker AND nullif(p_details ->> 'contact_id', '') IS NOT NULL THEN
      SELECT c.id INTO v_contact FROM public.contacts c
      WHERE c.id = (p_details ->> 'contact_id')::uuid AND c.org_id = v_org.id AND c.merged_into IS NULL
        AND NOT c.is_minor AND (app.can_manage(v_org.id) OR app.assignee_sees_contact(c.id));
      IF v_contact IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
      v_source := 'staff';
    ELSIF v_member THEN
      SELECT c.id INTO v_contact FROM public.contacts c
      WHERE c.org_id = v_org.id AND c.portal_user_id = v_user AND c.merged_into IS NULL;
      IF v_contact IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
      v_source := 'portal';
    ELSE
      v_email := lower(btrim(coalesce(p_details ->> 'email', '')));
      v_first := btrim(coalesce(p_details ->> 'first_name', ''));
      IF v_email = '' OR v_first = '' THEN
        RAISE EXCEPTION 'missing_contact_details' USING ERRCODE = 'PB422';
      END IF;
      SELECT c.id INTO v_contact FROM public.contacts c
      WHERE c.org_id = v_org.id AND c.email = v_email::citext AND c.merged_into IS NULL
        AND c.archived_at IS NULL AND NOT c.is_minor
      ORDER BY c.created_at LIMIT 1;
      IF v_contact IS NULL THEN
        INSERT INTO public.contacts (org_id, first_name, last_name, email, phone, source)
        VALUES (v_org.id, left(v_first, 100), left(btrim(coalesce(p_details ->> 'last_name', '')), 100),
                v_email, nullif(btrim(coalesce(p_details ->> 'phone', '')), ''), 'booking')
        RETURNING id INTO v_contact;
      END IF;
      v_source := CASE WHEN v_worker THEN 'staff' ELSE 'widget' END;
    END IF;

    IF v_svc.location_type = 'travel' THEN
      v_loc := btrim(coalesce(p_details ->> 'address', ''));
      IF v_loc = '' THEN RAISE EXCEPTION 'missing_required:address' USING ERRCODE = 'PB422'; END IF;
    ELSE
      v_loc := v_svc.location_details;
    END IF;

    BEGIN
      INSERT INTO public.appointments (org_id, service_id, staff_user_id, contact_id, starts_at, ends_at,
                                       blocked_from, blocked_until, timezone, location, notes, source, consents,
                                       manage_token_hash, manage_token_enc, created_by)
      VALUES (v_org.id, v_svc.id, v_staff, v_contact, p_starts_at,
              p_starts_at + make_interval(mins => v_svc.duration_minutes),
              p_starts_at - make_interval(mins => v_svc.buffer_before_minutes + v_svc.travel_minutes),
              p_starts_at + make_interval(mins => v_svc.duration_minutes + v_svc.buffer_after_minutes + v_svc.travel_minutes),
              v_org.timezone, left(v_loc, 500), left(btrim(coalesce(p_details ->> 'notes', '')), 2000), v_source,
              jsonb_build_array(jsonb_build_object(
                'channel', 'email', 'purpose', 'appointment', 'granted', true, 'at', now(),
                'wording', 'We email your confirmation, reminders and any changes to this appointment.')),
              p_token_hash, p_token_enc, v_user)
      RETURNING id INTO v_id;
    EXCEPTION WHEN exclusion_violation THEN
      RAISE EXCEPTION 'slot_unavailable' USING ERRCODE = 'PB409';
    END;

    INSERT INTO public.activities (org_id, contact_id, kind, visibility, body, metadata, created_by)
    VALUES (v_org.id, v_contact, 'system', 'shared',
            'Booked ' || v_svc.name || ' for ' || app.local_label(p_starts_at, v_org.timezone) || '.',
            jsonb_build_object('appointment_id', v_id), v_user);
    PERFORM app.queue_appointment_jobs(v_id);
    RETURN app.appointment_json(v_id);
  END
  $$;

-- May the caller change this appointment? Token holders, owners/managers, the
-- person booked for it, and the member it belongs to.
CREATE FUNCTION app.appointment_for_change(p_id uuid, p_token_hash text) RETURNS public.appointments
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE a public.appointments%ROWTYPE;
  BEGIN
    IF p_token_hash IS NOT NULL THEN
      SELECT * INTO a FROM public.appointments WHERE manage_token_hash = p_token_hash FOR UPDATE;
    ELSE
      SELECT * INTO a FROM public.appointments
      WHERE id = p_id AND app.in_org(org_id)
        AND (app.can_manage(org_id) OR staff_user_id = app.me()
             OR contact_id IN (SELECT app.my_contact_ids(org_id)))
      FOR UPDATE;
    END IF;
    IF NOT FOUND OR (p_id IS NOT NULL AND a.id <> p_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    RETURN a;
  END
  $$;

CREATE FUNCTION app.appointment_by_token(p_token_hash text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT app.appointment_json(a.id) FROM public.appointments a WHERE a.manage_token_hash = p_token_hash
  $$;

CREATE FUNCTION app.cancel_appointment(p_id uuid, p_token_hash text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    a public.appointments%ROWTYPE := app.appointment_for_change(p_id, p_token_hash);
    v_by text := CASE WHEN p_token_hash IS NULL AND app.is_worker_here(a.org_id) THEN 'staff' ELSE 'client' END;
  BEGIN
    IF a.status <> 'booked' THEN RAISE EXCEPTION 'not_booked' USING ERRCODE = 'PB409'; END IF;
    IF a.starts_at <= now() AND v_by = 'client' THEN
      RAISE EXCEPTION 'already_started' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.appointments SET status = 'cancelled', cancelled_at = now(), cancelled_by = v_by,
      cancel_reason = nullif(left(btrim(coalesce(p_reason, '')), 500), '')
    WHERE id = a.id;
    INSERT INTO public.activities (org_id, contact_id, kind, visibility, body, metadata, created_by)
    VALUES (a.org_id, a.contact_id, 'system', 'shared',
            'Cancelled the appointment on ' || app.local_label(a.starts_at, a.timezone) || '.',
            jsonb_build_object('appointment_id', a.id, 'by', v_by), app.me());
    PERFORM app.queue_appointment_jobs(a.id);
    RETURN app.appointment_json(a.id);
  END
  $$;

-- Moves an appointment to another open time, keeping the same person when they are free.
CREATE FUNCTION app.reschedule_appointment(p_id uuid, p_token_hash text, p_starts_at timestamptz) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    a     public.appointments%ROWTYPE := app.appointment_for_change(p_id, p_token_hash);
    svc   public.services%ROWTYPE;
    v_staff uuid;
    v_from timestamptz := a.starts_at;
  BEGIN
    IF a.status <> 'booked' OR a.starts_at <= now() THEN
      RAISE EXCEPTION 'not_booked' USING ERRCODE = 'PB409';
    END IF;
    SELECT * INTO svc FROM public.services WHERE id = a.service_id;
    SELECT o.staff_user_id INTO v_staff
    FROM app.open_slots(svc.id, p_starts_at, p_starts_at + interval '1 second', NULL, a.id) o
    WHERE o.slot_start = p_starts_at
    ORDER BY (o.staff_user_id = a.staff_user_id) DESC, o.staff_user_id LIMIT 1;
    IF v_staff IS NULL THEN RAISE EXCEPTION 'slot_unavailable' USING ERRCODE = 'PB409'; END IF;
    BEGIN
      UPDATE public.appointments SET
        staff_user_id = v_staff, starts_at = p_starts_at,
        ends_at = p_starts_at + make_interval(mins => svc.duration_minutes),
        blocked_from = p_starts_at - make_interval(mins => svc.buffer_before_minutes + svc.travel_minutes),
        blocked_until = p_starts_at + make_interval(mins => svc.duration_minutes + svc.buffer_after_minutes + svc.travel_minutes),
        reschedule_count = reschedule_count + 1
      WHERE id = a.id;
    EXCEPTION WHEN exclusion_violation THEN
      RAISE EXCEPTION 'slot_unavailable' USING ERRCODE = 'PB409';
    END;
    INSERT INTO public.activities (org_id, contact_id, kind, visibility, body, metadata, created_by)
    VALUES (a.org_id, a.contact_id, 'system', 'shared',
            'Moved the appointment from ' || app.local_label(v_from, a.timezone) || ' to '
              || app.local_label(p_starts_at, a.timezone) || '.',
            jsonb_build_object('appointment_id', a.id), app.me());
    PERFORM app.queue_appointment_jobs(a.id);
    RETURN app.appointment_json(a.id) || jsonb_build_object('previousStartsAt', v_from);
  END
  $$;

-- After the time: kept or missed. Owners/managers and the person booked.
CREATE FUNCTION app.set_appointment_outcome(p_id uuid, p_status text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE a public.appointments%ROWTYPE;
  BEGIN
    SELECT * INTO a FROM public.appointments
    WHERE id = p_id AND app.in_org(org_id) AND (app.can_manage(org_id) OR staff_user_id = app.me()) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF p_status NOT IN ('completed', 'no_show') OR a.status NOT IN ('booked', 'completed', 'no_show')
       OR a.starts_at > now() THEN
      RAISE EXCEPTION 'cannot_set_outcome' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.appointments SET status = p_status WHERE id = p_id;
  END
  $$;

-- Owners/managers set booking preferences: reminder offsets in minutes before the start.
CREATE FUNCTION app.set_booking_settings(p_org uuid, p_reminder_minutes integer[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT app.can_manage(p_org) THEN RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403'; END IF;
    IF cardinality(p_reminder_minutes) > 4 OR EXISTS (
         SELECT 1 FROM unnest(p_reminder_minutes) m WHERE m IS NULL OR m NOT BETWEEN 5 AND 20160) THEN
      RAISE EXCEPTION 'invalid_reminders' USING ERRCODE = 'PB422';
    END IF;
    UPDATE public.organizations
    SET settings = jsonb_set(settings, '{booking}',
                             coalesce(settings -> 'booking', '{}') || jsonb_build_object(
                               'reminder_minutes', to_jsonb(ARRAY(SELECT DISTINCT m FROM unnest(p_reminder_minutes) m
                                                                  ORDER BY m DESC)))
                  )
    WHERE id = p_org;
    PERFORM app.write_audit(p_org, 'booking.settings_changed', 'organizations', p_org::text, NULL,
                            jsonb_build_object('reminder_minutes', p_reminder_minutes));
  END
  $$;

------------------------------------------------------------------------------
-- Calendar connections (the API encrypts tokens; the worker reads them back)
------------------------------------------------------------------------------

CREATE FUNCTION app.save_calendar_connection(p_org uuid, p_provider text, p_account_email text, p_tokens_enc text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_id uuid; v_user uuid := app.me(); v_appt uuid;
  BEGIN
    IF NOT app.in_org(p_org) OR NOT app.is_bookable_staff(p_org, v_user) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF NOT app.has_module(p_org, 'calendar_sync') THEN RAISE EXCEPTION 'module_off' USING ERRCODE = 'PB403'; END IF;
    DELETE FROM public.calendar_connections WHERE org_id = p_org AND user_id = v_user;
    INSERT INTO public.calendar_connections (org_id, user_id, provider, account_email, tokens_encrypted)
    VALUES (p_org, v_user, p_provider, left(p_account_email, 254), p_tokens_enc)
    RETURNING id INTO v_id;
    PERFORM app.write_audit(p_org, 'calendar.connected', 'calendar_connections', v_id::text, NULL,
                            jsonb_build_object('provider', p_provider));
    PERFORM app.enqueue_job('calendar.sync', p_org, jsonb_build_object('connectionId', v_id), now(),
                            'calendar-sync:' || v_id);
    -- Bookings already made land on the new calendar too.
    FOR v_appt IN SELECT id FROM public.appointments
                  WHERE org_id = p_org AND staff_user_id = v_user AND status = 'booked' AND ends_at > now() LOOP
      PERFORM app.enqueue_job('calendar.push', p_org, jsonb_build_object('appointmentId', v_appt), now(),
                              'calendar-push:' || v_appt);
    END LOOP;
    RETURN v_id;
  END
  $$;

-- Disconnects the caller's calendar, or (owners/managers) a team member's.
CREATE FUNCTION app.disconnect_calendar(p_org uuid, p_user uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v_target uuid := coalesce(p_user, app.me()); v_id uuid;
  BEGIN
    IF NOT app.in_org(p_org) OR (v_target <> app.me() AND NOT app.can_manage(p_org)) THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    DELETE FROM public.calendar_connections WHERE org_id = p_org AND user_id = v_target RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    UPDATE public.appointments SET calendar_connection_id = NULL, calendar_event_id = NULL
    WHERE org_id = p_org AND calendar_connection_id = v_id;
    PERFORM app.write_audit(p_org, 'calendar.disconnected', 'calendar_connections', v_id::text, NULL,
                            jsonb_build_object('user_id', v_target));
  END
  $$;

CREATE FUNCTION app.job_appointment(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ BEGIN PERFORM app.require_worker(); RETURN app.appointment_json(p_id); END $$;

-- A connection with its ciphertext, by id or by (org, user).
CREATE FUNCTION app.job_calendar_connection(p_id uuid, p_org uuid, p_user uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    RETURN (
      SELECT jsonb_build_object('id', c.id, 'orgId', c.org_id, 'userId', c.user_id, 'provider', c.provider,
                                'calendarId', c.calendar_id, 'tokensEnc', c.tokens_encrypted,
                                'horizonDays', coalesce((SELECT max(sv.max_days_ahead) FROM public.services sv
                                                         WHERE sv.org_id = c.org_id AND sv.status = 'active'), 60))
      FROM public.calendar_connections c
      WHERE (p_id IS NOT NULL AND c.id = p_id) OR (p_id IS NULL AND c.org_id = p_org AND c.user_id = p_user));
  END
  $$;

CREATE FUNCTION app.update_calendar_tokens(p_id uuid, p_tokens_enc text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.calendar_connections SET tokens_encrypted = p_tokens_enc WHERE id = p_id;
  END
  $$;

-- Replaces busy times in [p_from, p_to) with what the calendar reported.
CREATE FUNCTION app.replace_busy_blocks(p_id uuid, p_from timestamptz, p_to timestamptz, p_blocks jsonb,
                                        p_account_email text) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE c public.calendar_connections%ROWTYPE; n integer;
  BEGIN
    PERFORM app.require_worker();
    SELECT * INTO c FROM public.calendar_connections WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RETURN 0; END IF;
    DELETE FROM public.calendar_busy_blocks
    WHERE connection_id = p_id AND (ends_at <= now() - interval '1 day' OR (starts_at < p_to AND ends_at > p_from));
    INSERT INTO public.calendar_busy_blocks (org_id, user_id, connection_id, starts_at, ends_at)
    SELECT c.org_id, c.user_id, c.id, (b ->> 'start')::timestamptz, (b ->> 'end')::timestamptz
    FROM jsonb_array_elements(coalesce(p_blocks, '[]')) b
    WHERE (b ->> 'end')::timestamptz > (b ->> 'start')::timestamptz;
    GET DIAGNOSTICS n = ROW_COUNT;
    UPDATE public.calendar_connections SET last_synced_at = now(), status = 'connected', last_error = NULL,
      account_email = coalesce(nullif(left(p_account_email, 254), ''), account_email)
    WHERE id = p_id;
    RETURN n;
  END
  $$;

CREATE FUNCTION app.mark_calendar_error(p_id uuid, p_error text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.calendar_connections SET status = 'error', last_error = left(p_error, 500) WHERE id = p_id;
  END
  $$;

CREATE FUNCTION app.set_appointment_calendar_event(p_id uuid, p_connection uuid, p_event_id text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    UPDATE public.appointments SET calendar_connection_id = p_connection, calendar_event_id = p_event_id
    WHERE id = p_id;
  END
  $$;

------------------------------------------------------------------------------
-- Events and registrations
------------------------------------------------------------------------------

CREATE FUNCTION app.event_json(p_id uuid, p_full boolean) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'slug', e.slug::text, 'title', e.title, 'startsAt', e.starts_at, 'endsAt', e.ends_at,
      'timezone', e.timezone, 'location', e.location, 'audience', e.audience,
      'minAge', e.min_age, 'maxAge', e.max_age, 'priceCents', e.price_cents, 'status', e.status,
      'capacity', e.capacity, 'waitlistEnabled', e.waitlist_enabled,
      'spotsLeft', CASE WHEN e.capacity IS NULL THEN NULL
                        ELSE greatest(e.capacity - (SELECT count(*) FROM public.event_participants p
                                                    WHERE p.event_id = e.id AND p.status = 'confirmed'), 0) END,
      'open', e.status = 'published' AND e.starts_at > now()
              AND (e.registration_closes_at IS NULL OR e.registration_closes_at > now()))
      || CASE WHEN p_full THEN jsonb_build_object(
           'description', e.description, 'collectMedicalNotes', e.collect_medical_notes,
           'collectPickup', e.collect_pickup, 'registrationClosesAt', e.registration_closes_at)
         ELSE '{}'::jsonb END
    FROM public.events e WHERE e.id = p_id
  $$;

CREATE FUNCTION app.public_events(p_org_slug text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'events');
  BEGIN
    RETURN jsonb_build_object(
      'org', jsonb_build_object('slug', v.slug::text, 'name', v.name, 'timezone', v.timezone, 'branding', v.branding),
      'events', coalesce((SELECT jsonb_agg(app.event_json(e.id, false) ORDER BY e.starts_at)
                          FROM public.events e
                          WHERE e.org_id = v.id AND e.status = 'published' AND e.ends_at > now()), '[]'::jsonb));
  END
  $$;

CREATE FUNCTION app.public_event(p_org_slug text, p_event_slug text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE v public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'events'); v_id uuid;
  BEGIN
    SELECT id INTO v_id FROM public.events
    WHERE org_id = v.id AND slug = p_event_slug::citext AND status IN ('published', 'cancelled');
    IF v_id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    RETURN jsonb_build_object(
      'org', jsonb_build_object('slug', v.slug::text, 'name', v.name, 'timezone', v.timezone, 'branding', v.branding),
      'event', app.event_json(v_id, true));
  END
  $$;

CREATE FUNCTION app.registration_json(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'id', r.id, 'status', r.status, 'paymentStatus', r.payment_status,
      'canChange', r.status <> 'cancelled' AND e.starts_at > now(),
      'event', app.event_json(e.id, false),
      'org', jsonb_build_object('id', o.id, 'slug', o.slug::text, 'name', o.name, 'branding', o.branding),
      'registrant', jsonb_build_object('firstName', c.first_name, 'lastName', c.last_name, 'email', c.email::text),
      'participants', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', p.id, 'firstName', pc.first_name, 'lastName', pc.last_name,
                                            'status', p.status) ORDER BY p.created_at)
        FROM public.event_participants p JOIN public.contacts pc ON pc.id = p.contact_id
        WHERE p.registration_id = r.id), '[]'::jsonb),
      'manageTokenEnc', r.manage_token_enc)
    FROM public.registrations r
    JOIN public.events e ON e.id = r.event_id
    JOIN public.organizations o ON o.id = r.org_id
    JOIN public.contacts c ON c.id = r.registrant_contact_id
    WHERE r.id = p_id
  $$;

-- A registration's status follows its participants.
CREATE FUNCTION app.refresh_registration_status(p_id uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    UPDATE public.registrations r SET
      status = CASE
        WHEN EXISTS (SELECT 1 FROM public.event_participants p WHERE p.registration_id = r.id AND p.status = 'confirmed')
          THEN 'confirmed'
        WHEN EXISTS (SELECT 1 FROM public.event_participants p WHERE p.registration_id = r.id AND p.status = 'waitlisted')
          THEN 'waitlisted'
        ELSE 'cancelled' END,
      cancelled_at = CASE WHEN NOT EXISTS (SELECT 1 FROM public.event_participants p
                                           WHERE p.registration_id = r.id AND p.status <> 'cancelled')
                          THEN coalesce(r.cancelled_at, now()) ELSE NULL END
    WHERE r.id = p_id
  $$;

-- Fills open seats from the waitlist, first come first served. A family stays
-- together: a registration moves up only when all of its waitlisted people fit.
CREATE FUNCTION app.promote_waitlist(p_event uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE e public.events%ROWTYPE; v_taken integer; r record; n integer := 0;
  BEGIN
    SELECT * INTO e FROM public.events WHERE id = p_event FOR UPDATE;
    IF e.status <> 'published' OR e.starts_at <= now() THEN RETURN 0; END IF;
    SELECT count(*) INTO v_taken FROM public.event_participants WHERE event_id = e.id AND status = 'confirmed';
    FOR r IN SELECT p.registration_id, count(*) AS waiting, min(p.created_at) AS since
             FROM public.event_participants p WHERE p.event_id = e.id AND p.status = 'waitlisted'
             GROUP BY p.registration_id ORDER BY since LOOP
      EXIT WHEN e.capacity IS NOT NULL AND v_taken + r.waiting > e.capacity;
      UPDATE public.event_participants SET status = 'confirmed'
      WHERE registration_id = r.registration_id AND status = 'waitlisted';
      PERFORM app.refresh_registration_status(r.registration_id);
      PERFORM app.enqueue_job('registration.promoted', e.org_id,
                              jsonb_build_object('registrationId', r.registration_id), now(),
                              'registration-promoted:' || r.registration_id);
      v_taken := v_taken + r.waiting;
      n := n + 1;
    END LOOP;
    RETURN n;
  END
  $$;

CREATE FUNCTION app.events_after_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.capacity IS DISTINCT FROM OLD.capacity OR NEW.status IS DISTINCT FROM OLD.status THEN
      PERFORM app.promote_waitlist(NEW.id);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER events_after_update AFTER UPDATE OF capacity, status ON events
  FOR EACH ROW EXECUTE FUNCTION app.events_after_update();

-- Registers for an event from the widget, the portal, or on someone's behalf.
--   p_payload: registrant {first_name, last_name, email, phone} (public only),
--              contact_id (workers), participants [{first_name, last_name, age_or_grade,
--              medical_notes}] (youth events), pickup {name, phone}, guardian_confirmed
-- Youth events: the registrant is the parent or guardian; each child becomes a
-- minor contact linked to them, with no contact details and no account.
CREATE FUNCTION app.register_for_event(p_org_slug text, p_event_slug text, p_payload jsonb,
                                       p_token_hash text, p_token_enc text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v_org     public.organizations%ROWTYPE := app.public_org_for(p_org_slug, 'events');
    e         public.events%ROWTYPE;
    v_user    uuid := app.me();
    v_worker  boolean;
    v_member  boolean := false;
    v_reg_c   uuid;
    v_reg     uuid;
    v_email   text;
    v_first   text;
    v_last    text;
    v_kids    jsonb := '[]';
    k         jsonb;
    v_kid     uuid;
    v_age     text;
    v_n       integer;
    v_taken   integer;
    v_status  text;
    v_source  text;
    v_pickup_name text;
    v_pickup_phone text;
    v_ids     uuid[] := '{}';
  BEGIN
    v_worker := app.is_worker_here(v_org.id);
    IF NOT v_worker AND v_user IS NOT NULL AND app.in_org(v_org.id) THEN
      v_member := app.has_role(v_org.id, '{member}');
    END IF;
    IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'invalid_details' USING ERRCODE = 'PB422';
    END IF;
    SELECT * INTO e FROM public.events WHERE org_id = v_org.id AND slug = p_event_slug::citext FOR UPDATE;
    IF NOT FOUND OR e.status = 'draft' THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
    IF e.status <> 'published' OR e.starts_at <= now()
       OR (e.registration_closes_at IS NOT NULL AND e.registration_closes_at <= now()) THEN
      RAISE EXCEPTION 'registration_closed' USING ERRCODE = 'PB409';
    END IF;

    -- Who is registering (always an adult).
    IF v_worker AND nullif(p_payload ->> 'contact_id', '') IS NOT NULL THEN
      SELECT c.id INTO v_reg_c FROM public.contacts c
      WHERE c.id = (p_payload ->> 'contact_id')::uuid AND c.org_id = v_org.id AND c.merged_into IS NULL
        AND NOT c.is_minor AND (app.can_manage(v_org.id) OR app.assignee_sees_contact(c.id));
      IF v_reg_c IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
      v_source := 'staff';
    ELSIF v_member THEN
      SELECT c.id INTO v_reg_c FROM public.contacts c
      WHERE c.org_id = v_org.id AND c.portal_user_id = v_user AND c.merged_into IS NULL;
      IF v_reg_c IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404'; END IF;
      v_source := 'portal';
    ELSE
      v_email := lower(btrim(coalesce(p_payload #>> '{registrant,email}', '')));
      v_first := btrim(coalesce(p_payload #>> '{registrant,first_name}', ''));
      IF v_email = '' OR v_first = '' THEN
        RAISE EXCEPTION 'missing_contact_details' USING ERRCODE = 'PB422';
      END IF;
      SELECT c.id INTO v_reg_c FROM public.contacts c
      WHERE c.org_id = v_org.id AND c.email = v_email::citext AND c.merged_into IS NULL
        AND c.archived_at IS NULL AND NOT c.is_minor
      ORDER BY c.created_at LIMIT 1;
      IF v_reg_c IS NULL THEN
        INSERT INTO public.contacts (org_id, first_name, last_name, email, phone, source,
                                     contact_type)
        VALUES (v_org.id, left(v_first, 100), left(btrim(coalesce(p_payload #>> '{registrant,last_name}', '')), 100),
                v_email, nullif(btrim(coalesce(p_payload #>> '{registrant,phone}', '')), ''), 'event',
                CASE WHEN e.audience = 'youth' THEN 'guardian' ELSE 'client' END)
        RETURNING id INTO v_reg_c;
      END IF;
      v_source := CASE WHEN v_worker THEN 'staff' ELSE 'widget' END;
    END IF;
    SELECT last_name INTO v_last FROM public.contacts WHERE id = v_reg_c;

    IF e.audience = 'youth' THEN
      IF coalesce(p_payload ->> 'guardian_confirmed', 'false') <> 'true' THEN
        RAISE EXCEPTION 'guardian_required' USING ERRCODE = 'PB422';
      END IF;
      IF jsonb_typeof(p_payload -> 'participants') IS DISTINCT FROM 'array'
         OR jsonb_array_length(p_payload -> 'participants') NOT BETWEEN 1 AND 6 THEN
        RAISE EXCEPTION 'missing_required:participants' USING ERRCODE = 'PB422';
      END IF;
      IF e.collect_pickup THEN
        v_pickup_name := nullif(btrim(coalesce(p_payload #>> '{pickup,name}', '')), '');
        v_pickup_phone := nullif(btrim(coalesce(p_payload #>> '{pickup,phone}', '')), '');
        IF v_pickup_name IS NULL OR v_pickup_phone IS NULL THEN
          RAISE EXCEPTION 'missing_required:pickup' USING ERRCODE = 'PB422';
        END IF;
      END IF;
      FOR k IN SELECT * FROM jsonb_array_elements(p_payload -> 'participants') LOOP
        v_first := btrim(coalesce(k ->> 'first_name', ''));
        v_age := btrim(coalesce(k ->> 'age_or_grade', ''));
        IF v_first = '' THEN RAISE EXCEPTION 'missing_required:participant_name' USING ERRCODE = 'PB422'; END IF;
        IF v_age = '' THEN RAISE EXCEPTION 'missing_required:age_or_grade' USING ERRCODE = 'PB422'; END IF;
        IF v_age ~ '^[0-9]{1,2}$' AND ((e.min_age IS NOT NULL AND v_age::integer < e.min_age)
                                       OR (e.max_age IS NOT NULL AND v_age::integer > e.max_age)) THEN
          RAISE EXCEPTION 'age_out_of_range' USING ERRCODE = 'PB422';
        END IF;
        -- The same child, registered by the same guardian before.
        SELECT c.id INTO v_kid FROM public.contacts c
        JOIN public.contact_relationships r ON r.related_contact_id = c.id AND r.kind = 'guardian'
        WHERE r.contact_id = v_reg_c AND c.org_id = v_org.id AND c.is_minor AND c.merged_into IS NULL
          AND lower(c.first_name) = lower(v_first)
          AND lower(c.last_name) = lower(coalesce(nullif(btrim(k ->> 'last_name'), ''), v_last))
        LIMIT 1;
        IF v_kid IS NULL THEN
          INSERT INTO public.contacts (org_id, first_name, last_name, is_minor, contact_type, source)
          VALUES (v_org.id, left(v_first, 100), left(coalesce(nullif(btrim(k ->> 'last_name'), ''), v_last), 100),
                  true, 'youth', 'event')
          RETURNING id INTO v_kid;
          INSERT INTO public.contact_relationships (org_id, contact_id, related_contact_id, kind)
          VALUES (v_org.id, v_reg_c, v_kid, 'guardian');
        END IF;
        v_kids := v_kids || jsonb_build_array(jsonb_build_object(
          'contact', v_kid, 'age', left(v_age, 20),
          'notes', CASE WHEN e.collect_medical_notes
                        THEN nullif(left(btrim(coalesce(k ->> 'medical_notes', '')), 500), '') END));
      END LOOP;
    ELSE
      v_kids := jsonb_build_array(jsonb_build_object('contact', v_reg_c, 'age', NULL, 'notes', NULL));
    END IF;

    v_n := jsonb_array_length(v_kids);
    SELECT count(*) INTO v_taken FROM public.event_participants WHERE event_id = e.id AND status = 'confirmed';
    IF e.capacity IS NULL OR v_taken + v_n <= e.capacity THEN
      v_status := 'confirmed';
    ELSIF e.waitlist_enabled THEN
      v_status := 'waitlisted';
    ELSE
      RAISE EXCEPTION 'event_full' USING ERRCODE = 'PB409';
    END IF;

    INSERT INTO public.registrations (org_id, event_id, registrant_contact_id, status, pickup_name, pickup_phone,
                                      guardian_attested_at, payment_status, consents, source,
                                      manage_token_hash, manage_token_enc, submitted_by_user_id)
    VALUES (v_org.id, e.id, v_reg_c, v_status, v_pickup_name, v_pickup_phone,
            CASE WHEN e.audience = 'youth' THEN now() END,
            CASE WHEN coalesce(e.price_cents, 0) > 0 THEN 'due' ELSE 'not_required' END,
            jsonb_build_array(jsonb_build_object(
              'channel', 'email', 'purpose', 'registration', 'granted', true, 'at', now(),
              'wording', 'We email your confirmation and any changes to this event.')),
            v_source, p_token_hash, p_token_enc, v_user)
    RETURNING id INTO v_reg;

    BEGIN
      FOR k IN SELECT * FROM jsonb_array_elements(v_kids) LOOP
        INSERT INTO public.event_participants (org_id, event_id, registration_id, contact_id, age_or_grade,
                                               medical_notes, status)
        VALUES (v_org.id, e.id, v_reg, (k ->> 'contact')::uuid, k ->> 'age', k ->> 'notes', v_status);
      END LOOP;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'already_registered' USING ERRCODE = 'PB409';
    END;

    INSERT INTO public.activities (org_id, contact_id, kind, visibility, body, metadata, created_by)
    VALUES (v_org.id, v_reg_c, 'system', 'shared',
            CASE WHEN v_status = 'confirmed' THEN 'Registered for ' ELSE 'Joined the waitlist for ' END
              || e.title || ' (' || app.local_label(e.starts_at, e.timezone) || ').',
            jsonb_build_object('registration_id', v_reg, 'event_id', e.id), v_user);
    RETURN app.registration_json(v_reg);
  END
  $$;

CREATE FUNCTION app.registration_by_token(p_token_hash text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT app.registration_json(r.id) FROM public.registrations r WHERE r.manage_token_hash = p_token_hash
  $$;

-- Cancels a whole registration, or one participant on it. Token holders, the
-- member who registered, and owners/managers. Open seats go to the waitlist.
CREATE FUNCTION app.cancel_registration(p_id uuid, p_token_hash text, p_participant uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE r public.registrations%ROWTYPE; e public.events%ROWTYPE; v_n integer;
  BEGIN
    IF p_token_hash IS NOT NULL THEN
      SELECT * INTO r FROM public.registrations WHERE manage_token_hash = p_token_hash FOR UPDATE;
    ELSE
      SELECT * INTO r FROM public.registrations
      WHERE id = p_id AND app.in_org(org_id)
        AND (app.can_manage(org_id) OR registrant_contact_id IN (SELECT app.my_contact_ids(org_id)))
      FOR UPDATE;
    END IF;
    IF NOT FOUND OR (p_id IS NOT NULL AND r.id <> p_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    SELECT * INTO e FROM public.events WHERE id = r.event_id;
    IF e.starts_at <= now() AND NOT app.can_manage(r.org_id) THEN
      RAISE EXCEPTION 'already_started' USING ERRCODE = 'PB409';
    END IF;
    UPDATE public.event_participants SET status = 'cancelled', checked_in_at = NULL, checked_in_by = NULL
    WHERE registration_id = r.id AND status <> 'cancelled' AND (p_participant IS NULL OR id = p_participant);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN RAISE EXCEPTION 'not_registered' USING ERRCODE = 'PB409'; END IF;
    PERFORM app.refresh_registration_status(r.id);
    INSERT INTO public.activities (org_id, contact_id, kind, visibility, body, metadata, created_by)
    VALUES (r.org_id, r.registrant_contact_id, 'system', 'shared',
            'Cancelled ' || CASE WHEN p_participant IS NULL THEN 'the registration' ELSE 'one place' END
              || ' for ' || e.title || '.',
            jsonb_build_object('registration_id', r.id), app.me());
    PERFORM app.promote_waitlist(e.id);
    RETURN app.registration_json(r.id);
  END
  $$;

-- The roster, for anyone working the event. Viewing it is audited because it
-- holds children's names and any medical notes.
CREATE FUNCTION app.event_roster(p_event uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE e public.events%ROWTYPE;
  BEGIN
    SELECT * INTO e FROM public.events WHERE id = p_event AND app.in_org(org_id);
    IF NOT FOUND OR NOT app.is_worker_here(e.org_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    PERFORM app.write_audit(e.org_id, 'event.roster_viewed', 'events', e.id::text, NULL, '{}'::jsonb);
    RETURN jsonb_build_object(
      'event', app.event_json(e.id, true) || jsonb_build_object('id', e.id),
      'participants', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', p.id, 'firstName', c.first_name, 'lastName', c.last_name, 'isMinor', c.is_minor,
          'ageOrGrade', p.age_or_grade,
          'medicalNotes', CASE WHEN e.collect_medical_notes THEN p.medical_notes END,
          'status', p.status, 'checkedInAt', p.checked_in_at,
          'registrationId', r.id,
          'registrant', trim(rc.first_name || ' ' || rc.last_name),
          'pickupName', r.pickup_name, 'pickupPhone', r.pickup_phone,
          'paymentStatus', r.payment_status)
          ORDER BY (p.status = 'cancelled'), (p.status = 'waitlisted'), c.last_name, c.first_name)
        FROM public.event_participants p
        JOIN public.contacts c ON c.id = p.contact_id
        JOIN public.registrations r ON r.id = p.registration_id
        JOIN public.contacts rc ON rc.id = r.registrant_contact_id
        WHERE p.event_id = e.id), '[]'::jsonb));
  END
  $$;

-- Check in (or undo) a confirmed participant. Any role working the event, volunteers included.
CREATE FUNCTION app.check_in(p_participant uuid, p_checked boolean) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE p public.event_participants%ROWTYPE;
  BEGIN
    SELECT * INTO p FROM public.event_participants WHERE id = p_participant AND app.in_org(org_id) FOR UPDATE;
    IF NOT FOUND OR NOT app.is_worker_here(p.org_id) THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'PB404';
    END IF;
    IF p.status <> 'confirmed' THEN RAISE EXCEPTION 'not_confirmed' USING ERRCODE = 'PB409'; END IF;
    UPDATE public.event_participants SET
      checked_in_at = CASE WHEN p_checked THEN coalesce(checked_in_at, now()) END,
      checked_in_by = CASE WHEN p_checked THEN coalesce(checked_in_by, app.me()) END
    WHERE id = p.id
    RETURNING * INTO p;
    RETURN jsonb_build_object('id', p.id, 'checkedInAt', p.checked_in_at);
  END
  $$;

CREATE FUNCTION app.job_registration(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$ BEGIN PERFORM app.require_worker(); RETURN app.registration_json(p_id); END $$;

------------------------------------------------------------------------------
-- Merging contacts moves their bookings and registrations too.
------------------------------------------------------------------------------

CREATE FUNCTION app.contacts_merge_phase2() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NEW.merged_into IS NOT NULL AND OLD.merged_into IS NULL THEN
      UPDATE public.appointments SET contact_id = NEW.merged_into WHERE contact_id = NEW.id;
      UPDATE public.registrations SET registrant_contact_id = NEW.merged_into WHERE registrant_contact_id = NEW.id;
      -- A participant already on the same event under the kept record stays there.
      UPDATE public.event_participants p SET status = 'cancelled'
      WHERE p.contact_id = NEW.id AND p.status <> 'cancelled' AND EXISTS (
        SELECT 1 FROM public.event_participants x
        WHERE x.event_id = p.event_id AND x.contact_id = NEW.merged_into AND x.status <> 'cancelled');
      UPDATE public.event_participants SET contact_id = NEW.merged_into WHERE contact_id = NEW.id;
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER contacts_merge_phase2 AFTER UPDATE OF merged_into ON contacts
  FOR EACH ROW EXECUTE FUNCTION app.contacts_merge_phase2();

------------------------------------------------------------------------------
-- Row-level security
------------------------------------------------------------------------------

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['services', 'service_staff', 'availability_rules', 'blackout_dates',
    'calendar_connections', 'calendar_busy_blocks', 'appointments', 'events', 'registrations',
    'event_participants', 'jobs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END
$$;
-- jobs: no grants, and a policy that matches nothing; only the job functions touch it.
CREATE POLICY jobs_no_direct_access ON jobs FOR ALL TO app_user USING (false) WITH CHECK (false);

CREATE POLICY services_read ON services FOR SELECT TO app_user
  USING (app.can_access_workspace(org_id) OR app.acts_as(org_id, '{member}'));
CREATE POLICY services_manage ON services FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id) AND app.has_module(org_id, 'booking'));

CREATE POLICY service_staff_read ON service_staff FOR SELECT TO app_user USING (app.can_access_workspace(org_id));
CREATE POLICY service_staff_manage ON service_staff FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));

CREATE POLICY availability_rules_read ON availability_rules FOR SELECT TO app_user
  USING (app.can_access_workspace(org_id));
CREATE POLICY availability_rules_manage ON availability_rules FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY availability_rules_own ON availability_rules FOR ALL TO app_user
  USING (app.in_org(org_id) AND user_id = app.me() AND app.is_bookable_staff(org_id, app.me()))
  WITH CHECK (app.in_org(org_id) AND user_id = app.me() AND app.is_bookable_staff(org_id, app.me()));

CREATE POLICY blackout_dates_read ON blackout_dates FOR SELECT TO app_user USING (app.can_access_workspace(org_id));
CREATE POLICY blackout_dates_manage ON blackout_dates FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id));
CREATE POLICY blackout_dates_own ON blackout_dates FOR ALL TO app_user
  USING (app.in_org(org_id) AND user_id = app.me() AND app.is_bookable_staff(org_id, app.me()))
  WITH CHECK (app.in_org(org_id) AND user_id = app.me() AND app.is_bookable_staff(org_id, app.me()));

CREATE POLICY calendar_connections_read ON calendar_connections FOR SELECT TO app_user
  USING (app.can_manage(org_id) OR (app.in_org(org_id) AND user_id = app.me()));
CREATE POLICY calendar_busy_blocks_read ON calendar_busy_blocks FOR SELECT TO app_user
  USING (app.can_manage(org_id) OR (app.in_org(org_id) AND user_id = app.me()));

CREATE POLICY appointments_manage_read ON appointments FOR SELECT TO app_user USING (app.can_manage(org_id));
CREATE POLICY appointments_staff_read ON appointments FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{staff,volunteer}') AND staff_user_id = app.me());
CREATE POLICY appointments_member_read ON appointments FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND contact_id IN (SELECT app.my_contact_ids(org_id)));

CREATE POLICY events_read ON events FOR SELECT TO app_user USING (app.can_access_workspace(org_id));
CREATE POLICY events_member_read ON events FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND status <> 'draft');
CREATE POLICY events_manage ON events FOR ALL TO app_user
  USING (app.can_manage(org_id)) WITH CHECK (app.can_manage(org_id) AND app.has_module(org_id, 'events'));

CREATE POLICY registrations_manage_read ON registrations FOR SELECT TO app_user USING (app.can_manage(org_id));
CREATE POLICY registrations_member_read ON registrations FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND registrant_contact_id IN (SELECT app.my_contact_ids(org_id)));
CREATE POLICY event_participants_manage_read ON event_participants FOR SELECT TO app_user
  USING (app.can_manage(org_id));
CREATE POLICY event_participants_member_read ON event_participants FOR SELECT TO app_user
  USING (app.acts_as(org_id, '{member}') AND contact_id IN (SELECT app.my_contact_ids(org_id)));

------------------------------------------------------------------------------
-- Grants
------------------------------------------------------------------------------

GRANT SELECT, DELETE ON services TO app_user;
GRANT INSERT (org_id, slug, name, description, duration_minutes, buffer_before_minutes, buffer_after_minutes,
              travel_minutes, price_cents, location_type, location_details, min_notice_minutes, max_days_ahead,
              slot_step_minutes, is_public, status) ON services TO app_user;
GRANT UPDATE (name, description, duration_minutes, buffer_before_minutes, buffer_after_minutes, travel_minutes,
              price_cents, location_type, location_details, min_notice_minutes, max_days_ahead, slot_step_minutes,
              is_public, status) ON services TO app_user;
GRANT SELECT, INSERT, DELETE ON service_staff TO app_user;
GRANT SELECT, DELETE ON availability_rules, blackout_dates TO app_user;
GRANT INSERT (org_id, user_id, weekday, start_time, end_time) ON availability_rules TO app_user;
GRANT INSERT (org_id, user_id, starts_on, ends_on, reason, created_by) ON blackout_dates TO app_user;
GRANT SELECT (id, org_id, user_id, provider, account_email, calendar_id, status, last_synced_at, last_error,
              created_at, updated_at) ON calendar_connections TO app_user;
GRANT SELECT ON calendar_busy_blocks TO app_user;
GRANT SELECT (id, org_id, service_id, staff_user_id, contact_id, starts_at, ends_at, timezone, status, location,
              notes, source, reschedule_count, cancelled_at, cancelled_by, cancel_reason, calendar_event_id,
              created_by, created_at, updated_at) ON appointments TO app_user;
GRANT SELECT ON events TO app_user;
GRANT INSERT (org_id, slug, title, description, starts_at, ends_at, timezone, location, capacity, waitlist_enabled,
              audience, min_age, max_age, price_cents, collect_medical_notes, collect_pickup, status,
              registration_closes_at, created_by) ON events TO app_user;
GRANT UPDATE (title, description, starts_at, ends_at, location, capacity, waitlist_enabled, audience, min_age,
              max_age, price_cents, collect_medical_notes, collect_pickup, status, registration_closes_at)
  ON events TO app_user;
GRANT SELECT (id, org_id, event_id, registrant_contact_id, status, pickup_name, pickup_phone, guardian_attested_at,
              payment_status, source, cancelled_at, created_at, updated_at) ON registrations TO app_user;
GRANT SELECT ON event_participants TO app_user;

-- What the definer functions touch.
GRANT SELECT ON public.services, public.service_staff, public.availability_rules, public.blackout_dates,
  public.calendar_connections, public.calendar_busy_blocks, public.appointments, public.events,
  public.registrations, public.event_participants, public.jobs, public.memberships, public.users,
  public.organizations
  TO app_definer;
GRANT INSERT ON public.appointments, public.calendar_connections, public.calendar_busy_blocks, public.jobs,
  public.registrations, public.event_participants, public.contact_relationships
  TO app_definer;
GRANT UPDATE ON public.appointments, public.calendar_connections, public.jobs, public.registrations,
  public.event_participants, public.events, public.organizations
  TO app_definer;
GRANT DELETE ON public.calendar_connections, public.calendar_busy_blocks, public.jobs TO app_definer;
GRANT USAGE ON SEQUENCE public.jobs_id_seq, public.calendar_busy_blocks_id_seq TO app_definer;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.has_module(uuid, text)', 'app.is_bookable_staff(uuid, uuid)', 'app.assignee_sees_contact(uuid)',
    'app.bookable_user_guard()', 'app.enqueue_job(text, uuid, jsonb, timestamptz, text)',
    'app.claim_jobs(text, integer)', 'app.finish_job(bigint, text)', 'app.enqueue_calendar_syncs(integer)',
    'app.open_slots(uuid, timestamptz, timestamptz, uuid, uuid)', 'app.public_org_for(text, text)',
    'app.service_json(uuid)', 'app.public_booking(text)', 'app.public_slots(text, text, date, date)',
    'app.appointment_json(uuid)', 'app.queue_appointment_jobs(uuid)',
    'app.book_appointment(text, text, timestamptz, jsonb, text, text)',
    'app.appointment_for_change(uuid, text)', 'app.appointment_by_token(text)',
    'app.cancel_appointment(uuid, text, text)', 'app.reschedule_appointment(uuid, text, timestamptz)',
    'app.set_appointment_outcome(uuid, text)', 'app.set_booking_settings(uuid, integer[])',
    'app.save_calendar_connection(uuid, text, text, text)',
    'app.disconnect_calendar(uuid, uuid)', 'app.job_appointment(uuid)',
    'app.job_calendar_connection(uuid, uuid, uuid)', 'app.update_calendar_tokens(uuid, text)',
    'app.replace_busy_blocks(uuid, timestamptz, timestamptz, jsonb, text)', 'app.mark_calendar_error(uuid, text)',
    'app.set_appointment_calendar_event(uuid, uuid, text)', 'app.event_json(uuid, boolean)',
    'app.public_events(text)', 'app.public_event(text, text)', 'app.registration_json(uuid)',
    'app.refresh_registration_status(uuid)', 'app.promote_waitlist(uuid)', 'app.events_after_update()',
    'app.register_for_event(text, text, jsonb, text, text)', 'app.registration_by_token(text)',
    'app.cancel_registration(uuid, text, uuid)', 'app.event_roster(uuid)', 'app.check_in(uuid, boolean)',
    'app.job_registration(uuid)', 'app.contacts_merge_phase2()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
  END LOOP;
END
$$;

GRANT EXECUTE ON FUNCTION app.is_worker_here(uuid), app.require_worker(), app.local_label(timestamptz, text),
  app.has_module(uuid, text), app.is_bookable_staff(uuid, uuid)
  TO app_definer;

-- Only what the API calls directly (and what policies call).
GRANT EXECUTE ON FUNCTION
  app.has_module(uuid, text), app.is_bookable_staff(uuid, uuid), app.is_worker_here(uuid),
  app.require_worker(), app.local_label(timestamptz, text),
  app.claim_jobs(text, integer), app.finish_job(bigint, text), app.enqueue_calendar_syncs(integer),
  app.public_booking(text), app.public_slots(text, text, date, date),
  app.book_appointment(text, text, timestamptz, jsonb, text, text), app.appointment_by_token(text),
  app.cancel_appointment(uuid, text, text), app.reschedule_appointment(uuid, text, timestamptz),
  app.set_appointment_outcome(uuid, text), app.set_booking_settings(uuid, integer[]),
  app.save_calendar_connection(uuid, text, text, text), app.disconnect_calendar(uuid, uuid), app.job_appointment(uuid), app.job_calendar_connection(uuid, uuid, uuid),
  app.update_calendar_tokens(uuid, text), app.replace_busy_blocks(uuid, timestamptz, timestamptz, jsonb, text),
  app.mark_calendar_error(uuid, text), app.set_appointment_calendar_event(uuid, uuid, text),
  app.public_events(text), app.public_event(text, text), app.register_for_event(text, text, jsonb, text, text),
  app.registration_by_token(text), app.cancel_registration(uuid, text, uuid), app.event_roster(uuid),
  app.check_in(uuid, boolean), app.job_registration(uuid)
  TO app_user;
