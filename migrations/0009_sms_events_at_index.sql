-- The health cron deletes handled text-event ids by age (src/db/prune.ts); this index lets it read
-- only the rows it deletes. (`sms_log` already has `sms_log_at`, from 0008.)
CREATE INDEX sms_events_at ON sms_events (at);
