-- The 5-minute health cron deletes old rows from these tables by age (src/db/prune.ts). Without these
-- indexes each delete reads every row of its table; with them it reads only the rows it deletes.
-- `alerts_resolved` also serves the alert check's read of the open alerts (resolved_at IS NULL).
CREATE INDEX notes_dismissed ON notes (dismissed_at);
CREATE INDEX notes_expires ON notes (expires_at);
CREATE INDEX photo_ingest_log_at ON photo_ingest_log (at);
CREATE INDEX fridge_adds_created ON fridge_adds (created_at);
CREATE INDEX alerts_resolved ON alerts (resolved_at);
