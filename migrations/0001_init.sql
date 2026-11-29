-- Homeboard schema v1. Row types for these tables live in src/db/rows.ts (columns in camelCase);
-- keep the two in step. Timestamps are ISO 8601 text; flags are INTEGER 0/1.
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);           -- JSON values
CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT NOT NULL, initial TEXT NOT NULL, color TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE calendars (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('google','ics')), source TEXT NOT NULL,
  label TEXT NOT NULL, person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  role TEXT NOT NULL DEFAULT 'events' CHECK (role IN ('events','filming')),
  writable INTEGER NOT NULL DEFAULT 0,
  display_mode TEXT NOT NULL DEFAULT 'full' CHECK (display_mode IN ('full','busy','hidden')),
  last_ok_at TEXT, failing_since TEXT, last_error TEXT);
CREATE TABLE events (
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE, event_id TEXT NOT NULL,
  start TEXT NOT NULL, end TEXT NOT NULL, all_day INTEGER NOT NULL, title TEXT, location TEXT,
  busy INTEGER NOT NULL DEFAULT 0, people TEXT NOT NULL DEFAULT '[]', pending INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL, PRIMARY KEY (calendar_id, event_id));
CREATE INDEX events_start ON events(start);
CREATE TABLE sync_runs (id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT, ok INTEGER, failed_calendars INTEGER, error TEXT);
CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen_at TEXT, app_version TEXT, kiosk_version TEXT, revoked_at TEXT);
CREATE TABLE pairings (pair_id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, device_id TEXT, token TEXT);
CREATE TABLE heartbeats (device_id TEXT NOT NULL, at TEXT NOT NULL, uptime_s INTEGER, soc_temp_c REAL, free_mem_mb INTEGER, dark_strategy TEXT, pir TEXT, app_version TEXT, PRIMARY KEY (device_id, at));
CREATE TABLE photos (id TEXT PRIMARY KEY, r2_key TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('upload','email','demo')), sender TEXT, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, added_at TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE photo_ingest_log (id INTEGER PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL, sender TEXT, outcome TEXT NOT NULL, detail TEXT);
CREATE TABLE notes (id TEXT PRIMARY KEY, text TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT, dismissed_at TEXT);
CREATE TABLE fridge_adds (idempotency_key TEXT PRIMARY KEY, event_id TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE alerts (kind TEXT NOT NULL, subject TEXT NOT NULL, opened_at TEXT NOT NULL, notified_at TEXT, resolved_at TEXT, PRIMARY KEY (kind, subject, opened_at));
CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at TEXT NOT NULL);
