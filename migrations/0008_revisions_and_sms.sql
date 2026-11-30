-- A revision counter per kind of data, so the fridge can ask "did anything change?" with one row
-- read. `notes` is the only name today: every write to the notes table bumps it.
CREATE TABLE revisions (
  name TEXT PRIMARY KEY,
  rev INTEGER NOT NULL
);

-- Texted notes. `sms_events` holds the ids of the webhook events already handled, so a retried
-- delivery adds no second note.
CREATE TABLE sms_events (
  event_id TEXT PRIMARY KEY,
  at TEXT NOT NULL
);

-- One row per text received. `sender` is the sender's display name when the text was accepted, or
-- the masked number (last two digits, e.g. "…01") when it was dropped. Never holds a dropped
-- message's text.
CREATE TABLE sms_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  sender TEXT,
  outcome TEXT NOT NULL,
  detail TEXT
);

CREATE INDEX sms_log_at ON sms_log (at);
-- The per-sender hourly rate limit counts accepted rows by sender and time.
CREATE INDEX sms_log_sender_outcome_at ON sms_log (sender, outcome, at);
