-- A fridge note can be marked done: it stays up, struck through, for 24 hours, then leaves.
-- done_by is the person who ticked it, or NULL when the fridge did (no one is signed in there).
ALTER TABLE notes ADD COLUMN done_at TEXT;
ALTER TABLE notes ADD COLUMN done_by TEXT;
-- Answers the prune of old done notes.
CREATE INDEX notes_done ON notes (done_at);
