-- The display state reads the newest visible photos on every 30 s poll (src/display/queries.ts).
-- With this index SQLite walks them already in order and stops at the limit, instead of scanning
-- and sorting every photo, hidden ones included.
CREATE INDEX photos_playlist ON photos (hidden, added_at DESC, id);
