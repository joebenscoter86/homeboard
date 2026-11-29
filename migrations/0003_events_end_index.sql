-- The display state reads the events that end today or later on every 30 s poll (src/display/queries.ts).
-- Events are never pruned, so without this SQLite reads every event ever stored; `events_start` can only
-- bound the far end of the window.
CREATE INDEX events_end ON events (end);
