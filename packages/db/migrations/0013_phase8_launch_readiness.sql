-- 0013: Phase 8. Monitoring for launch: a heartbeat from each background
-- worker, a short log of rejected webhooks, server errors, alerts sent and
-- restore tests, and the studio's system health view.
--
-- Who sees what:
--   system_heartbeats   nobody directly; the worker writes its own, studio admins read a summary
--   system_events       nobody directly; written by the API and the restore drill, studio admins read a summary
-- These tables hold no client records: worker names, webhook sources, route
-- patterns and counts only. Rows older than 90 days are pruned.

CREATE TABLE system_heartbeats (
  name    text PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 200),
  beat_at timestamptz NOT NULL DEFAULT now(),
  -- What the last tick did: jobs run, how long it took.
  detail  jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object')
);

CREATE TABLE system_events (
  id     bigserial PRIMARY KEY,
  kind   text NOT NULL CHECK (kind IN ('webhook_rejected', 'server_error', 'alert_sent', 'restore_tested')),
  -- Webhook source ("sms", "email", "payments"), route pattern, or alert key.
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 200),
  detail jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object' AND length(detail::text) <= 4000),
  at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX system_events_kind_at ON system_events (kind, at DESC);

ALTER TABLE system_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_heartbeats FORCE ROW LEVEL SECURITY;
ALTER TABLE system_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE system_events FORCE ROW LEVEL SECURITY;
-- No policies and no grants to app_user: only the functions below (owned by
-- app_definer, which bypasses row security) touch them.
GRANT SELECT, INSERT, UPDATE, DELETE ON system_heartbeats, system_events TO app_definer;
GRANT USAGE ON SEQUENCE system_events_id_seq TO app_definer;

------------------------------------------------------------------------------
-- Writing
------------------------------------------------------------------------------

-- The worker's heartbeat, once per tick. Also prunes old events.
CREATE FUNCTION app.worker_beat(p_name text, p_detail jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    INSERT INTO system_heartbeats (name, beat_at, detail) VALUES (left(p_name, 200), now(), coalesce(p_detail, '{}'))
      ON CONFLICT (name) DO UPDATE SET beat_at = now(), detail = excluded.detail;
    DELETE FROM system_heartbeats WHERE beat_at < now() - interval '7 days';
    DELETE FROM system_events WHERE at < now() - interval '90 days';
  END
  $$;

-- A rejected webhook or a server error, recorded by the API whoever made the
-- request. Capped per source and hour, so a flood can't fill the table.
CREATE FUNCTION app.record_system_event(p_kind text, p_source text, p_detail jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF p_kind NOT IN ('webhook_rejected', 'server_error') THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    IF (SELECT count(*) FROM system_events
        WHERE kind = p_kind AND source = left(p_source, 200) AND at > now() - interval '1 hour') >= 500 THEN
      RETURN;
    END IF;
    INSERT INTO system_events (kind, source, detail)
      VALUES (p_kind, left(p_source, 200), coalesce(p_detail, '{}'));
  END
  $$;

-- Claims the right to send one alert. False when the same alert went out
-- within the last p_minutes, so several API instances send it once.
CREATE FUNCTION app.claim_alert(p_key text, p_minutes integer, p_detail jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  BEGIN
    PERFORM app.require_worker();
    PERFORM pg_advisory_xact_lock(hashtext('alert:' || p_key));
    IF EXISTS (SELECT 1 FROM system_events WHERE kind = 'alert_sent' AND source = p_key
               AND at > now() - make_interval(mins => greatest(p_minutes, 1))) THEN
      RETURN false;
    END IF;
    INSERT INTO system_events (kind, source, detail) VALUES ('alert_sent', left(p_key, 200), coalesce(p_detail, '{}'));
    RETURN true;
  END
  $$;

------------------------------------------------------------------------------
-- Reading
------------------------------------------------------------------------------

-- Everything the monitor and the studio's System health page need.
CREATE FUNCTION app.system_health() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
  DECLARE
    v jsonb;
  BEGIN
    IF NOT (app.is_studio_admin() OR current_setting('app.job_worker', true) IS NOT DISTINCT FROM 'on') THEN
      RAISE EXCEPTION 'not_allowed' USING ERRCODE = 'PB403';
    END IF;
    SELECT jsonb_build_object(
      'checkedAt', now(),
      'workers', coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'beatAt', beat_at, 'detail', detail)
                                            ORDER BY beat_at DESC)
                           FROM system_heartbeats WHERE beat_at > now() - interval '1 day'), '[]'),
      'lastBeatAt', (SELECT max(beat_at) FROM system_heartbeats),
      'jobs', jsonb_build_object(
        'waiting', (SELECT count(*) FROM jobs WHERE done_at IS NULL AND failed_at IS NULL),
        -- Due more than 10 minutes ago and nobody working on it.
        'overdue', (SELECT count(*) FROM jobs WHERE done_at IS NULL AND failed_at IS NULL AND locked_at IS NULL
                    AND run_at < now() - interval '10 minutes'),
        'oldestOverdueAt', (SELECT min(run_at) FROM jobs WHERE done_at IS NULL AND failed_at IS NULL
                            AND locked_at IS NULL AND run_at < now() - interval '10 minutes'),
        'failedLastDay', (SELECT count(*) FROM jobs WHERE failed_at > now() - interval '1 day'),
        'retrying', (SELECT count(*) FROM jobs WHERE done_at IS NULL AND failed_at IS NULL AND attempts > 0),
        -- Kinds and errors only; payloads can name people.
        'recentFailures', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'attempts', attempts,
                                                                        'error', left(last_error, 300), 'failedAt', failed_at)
                                                     ORDER BY failed_at DESC)
                                    FROM (SELECT * FROM jobs WHERE failed_at > now() - interval '7 days'
                                          ORDER BY failed_at DESC LIMIT 20) f), '[]')),
      'webhooks', coalesce((SELECT jsonb_object_agg(source, n) FROM (
                              SELECT source, count(*) AS n FROM system_events
                              WHERE kind = 'webhook_rejected' AND at > now() - interval '1 hour' GROUP BY source) w), '{}'),
      'serverErrorsLastHour', (SELECT count(*) FROM system_events WHERE kind = 'server_error' AND at > now() - interval '1 hour'),
      'serverErrors', coalesce((SELECT jsonb_agg(jsonb_build_object('route', source, 'at', at, 'detail', detail) ORDER BY at DESC)
                                FROM (SELECT * FROM system_events WHERE kind = 'server_error'
                                      AND at > now() - interval '1 day' ORDER BY at DESC LIMIT 20) e), '[]'),
      'alerts', coalesce((SELECT jsonb_agg(jsonb_build_object('key', source, 'at', at, 'detail', detail) ORDER BY at DESC)
                          FROM (SELECT * FROM system_events WHERE kind = 'alert_sent'
                                AND at > now() - interval '7 days' ORDER BY at DESC LIMIT 20) a), '[]'),
      'lastRestoreTest', (SELECT jsonb_build_object('at', at, 'detail', detail) FROM system_events
                          WHERE kind = 'restore_tested' ORDER BY at DESC LIMIT 1),
      'alertTo', coalesce((SELECT jsonb_agg(email::text ORDER BY email) FROM users
                           WHERE platform_role = 'studio_admin' AND disabled_at IS NULL), '[]')
    ) INTO v;
    RETURN v;
  END
  $$;

-- What the public readiness check may say: no names, no counts beyond
-- whether each part is working.
CREATE FUNCTION app.readiness() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    SELECT jsonb_build_object(
      'workerBeatAt', (SELECT max(beat_at) FROM system_heartbeats),
      'jobsStuck', EXISTS (SELECT 1 FROM jobs WHERE done_at IS NULL AND failed_at IS NULL AND locked_at IS NULL
                           AND run_at < now() - interval '30 minutes'))
  $$;

ALTER FUNCTION app.worker_beat(text, jsonb) OWNER TO app_definer;
ALTER FUNCTION app.record_system_event(text, text, jsonb) OWNER TO app_definer;
ALTER FUNCTION app.claim_alert(text, integer, jsonb) OWNER TO app_definer;
ALTER FUNCTION app.system_health() OWNER TO app_definer;
ALTER FUNCTION app.readiness() OWNER TO app_definer;
GRANT EXECUTE ON FUNCTION app.worker_beat(text, jsonb), app.record_system_event(text, text, jsonb),
  app.claim_alert(text, integer, jsonb), app.system_health(), app.readiness()
  TO app_user;
