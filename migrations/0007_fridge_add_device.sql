-- Which frame made each fridge add, so POST /api/display/events can cap a device at 30 adds per
-- hour (src/routes/displayEvents.ts). Null on rows made before this: they are not counted, and
-- they age out with the rest of the history. Additive: existing rows keep working.
ALTER TABLE fridge_adds ADD COLUMN device_id TEXT;
CREATE INDEX fridge_adds_device ON fridge_adds (device_id, created_at);
