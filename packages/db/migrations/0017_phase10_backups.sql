-- 0017: Phase 10. Nightly backups to Backblaze B2 are recorded where System
-- health already looks: two more kinds of system event, and the health
-- reading gains the last backup and the last failed one.
--
-- Additive and backward compatible: the kind check only widens, and
-- system_health() returns everything it did before plus two keys. No new
-- table. The backup job writes these rows with the administrator connection
-- it already needs for pg_dump, as the restore drill does; the rows hold
-- sizes, counts, object names and short error messages, never client records.

ALTER TABLE system_events DROP CONSTRAINT system_events_kind_check;
ALTER TABLE system_events ADD CONSTRAINT system_events_kind_check CHECK (kind IN (
  'webhook_rejected', 'server_error', 'alert_sent', 'restore_tested', 'backup_completed', 'backup_failed'));

CREATE OR REPLACE FUNCTION app.system_health() RETURNS jsonb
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
      'lastBackup', (SELECT jsonb_build_object('at', at, 'detail', detail) FROM system_events
                     WHERE kind = 'backup_completed' ORDER BY at DESC LIMIT 1),
      'lastBackupFailure', (SELECT jsonb_build_object('at', at, 'detail', detail) FROM system_events
                            WHERE kind = 'backup_failed' ORDER BY at DESC LIMIT 1),
      'alertTo', coalesce((SELECT jsonb_agg(email::text ORDER BY email) FROM users
                           WHERE platform_role = 'studio_admin' AND disabled_at IS NULL), '[]')
    ) INTO v;
    RETURN v;
  END
  $$;
