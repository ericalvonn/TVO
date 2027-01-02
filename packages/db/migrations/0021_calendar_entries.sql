-- 0021: Things a team adds to its own calendar: bills, deadlines, anything that
-- isn't an appointment, an event or a due date the app already knows about.
-- Owners, managers and staff see and add them. Managers can change any; staff
-- change their own.

CREATE TABLE calendar_entries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  kind       text NOT NULL CHECK (kind IN ('bill', 'other')),
  title      text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  -- Local to the organization: a day, and times when it has them.
  on_date    date NOT NULL CHECK (on_date BETWEEN '2000-01-01' AND '2100-12-31'),
  start_time time,
  end_time   time,
  note       text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CHECK (end_time IS NULL OR (start_time IS NOT NULL AND end_time > start_time))
);
CREATE INDEX calendar_entries_org_day ON calendar_entries (org_id, on_date);
CREATE INDEX calendar_entries_created_by ON calendar_entries (created_by);
CREATE TRIGGER calendar_entries_touch BEFORE UPDATE ON calendar_entries
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE calendar_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY calendar_entries_read ON calendar_entries FOR SELECT TO app_user
  USING (org_id = (SELECT app.current_org_id()) AND
         ((SELECT app.can_manage((SELECT app.current_org_id())))
          OR (SELECT app.has_role((SELECT app.current_org_id()), '{staff}'))));
CREATE POLICY calendar_entries_add ON calendar_entries FOR INSERT TO app_user
  WITH CHECK (org_id = (SELECT app.current_org_id()) AND created_by = (SELECT app.me()) AND
              ((SELECT app.can_manage((SELECT app.current_org_id())))
               OR (SELECT app.has_role((SELECT app.current_org_id()), '{staff}'))));
CREATE POLICY calendar_entries_change ON calendar_entries FOR UPDATE TO app_user
  USING (org_id = (SELECT app.current_org_id()) AND
         ((SELECT app.can_manage((SELECT app.current_org_id())))
          OR (created_by = (SELECT app.me()) AND (SELECT app.has_role((SELECT app.current_org_id()), '{staff}')))))
  WITH CHECK (org_id = (SELECT app.current_org_id()));
CREATE POLICY calendar_entries_remove ON calendar_entries FOR DELETE TO app_user
  USING (org_id = (SELECT app.current_org_id()) AND
         ((SELECT app.can_manage((SELECT app.current_org_id())))
          OR (created_by = (SELECT app.me()) AND (SELECT app.has_role((SELECT app.current_org_id()), '{staff}')))));
GRANT SELECT, DELETE ON calendar_entries TO app_user;
GRANT INSERT (org_id, kind, title, on_date, start_time, end_time, note, created_by) ON calendar_entries TO app_user;
GRANT UPDATE (kind, title, on_date, start_time, end_time, note) ON calendar_entries TO app_user;
