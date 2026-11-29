-- The 5-minute health cron prunes old rows by age (src/health/heartbeat.ts), and the heat alert reads
-- the newest minutes of heartbeats across devices (src/health/alerts.ts). `heartbeats` is keyed
-- (device_id, at) and `sync_runs` by id, so without these indexes each of those reads every row.
CREATE INDEX heartbeats_at ON heartbeats (at);
CREATE INDEX sync_runs_started ON sync_runs (started_at);
