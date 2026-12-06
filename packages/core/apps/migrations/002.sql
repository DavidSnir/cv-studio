-- studio.sqlite3 schema 2: every application starts with a dated "created" status. Never edit a shipped migration.
-- The date alone (not a time) keeps it sorting before any status the user logs the same day.
CREATE TRIGGER application_created AFTER INSERT ON applications
BEGIN
  INSERT OR IGNORE INTO application_events(application_id,status,at,note,source)
  VALUES (NEW.id,'created',substr(NEW.created_at,1,10),NULL,'system');
END;
INSERT OR IGNORE INTO application_events(application_id,status,at,note,source)
  SELECT id,'created',substr(created_at,1,10),NULL,'system' FROM applications;
