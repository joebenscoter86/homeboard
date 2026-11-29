-- Where each pairing request came from, as Cloudflare saw it at POST /api/pair/start: the country
-- code (`cf.country`) and the network (`cf.asOrganization`, or `AS<number>`). The Devices page shows
-- them beside a pending pairing, so a parent can spot a code that did not come from their kitchen.
-- Both may be null (no `cf` object, as in local dev). Additive: existing rows keep working.
ALTER TABLE pairings ADD COLUMN country TEXT;
ALTER TABLE pairings ADD COLUMN network TEXT;
