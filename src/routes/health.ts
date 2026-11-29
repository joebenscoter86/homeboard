// Frame health. The frame posts a heartbeat every minute (behind `deviceAuth`); the phone page reads
// a device's soak summary (behind Access). The rules live in ../health.
import { Hono } from 'hono';
import { getSettings } from '../db/settings';
import type { AppEnv } from '../env';
import { parseHeartbeat, storeHeartbeat } from '../health/heartbeat';
import { loadSoak } from '../health/soak';
import { readJson } from './input';

const DEFAULT_SOAK_DAYS = 7;
const MAX_SOAK_DAYS = 30;

/** `days` from the query: a whole number from 1 to 30, 7 if absent. Null for anything else. */
function parseDays(text: string | undefined): number | null {
  if (text === undefined) return DEFAULT_SOAK_DAYS;
  if (!/^\d+$/.test(text)) return null;
  const days = Number(text);
  return days >= 1 && days <= MAX_SOAK_DAYS ? days : null;
}

export const displayHealthRoutes = new Hono<AppEnv>();

/**
 * `{ appVersion, kiosk }` in, sent as application/json; 204 out. A malformed body is a 400 and
 * stores nothing. A beat that comes within 30 s of the last stored one is answered 204 and not
 * stored (the frame beats every 60 s), so a stolen cookie cannot grow the table by the second.
 */
displayHealthRoutes.post('/heartbeat', async (c) => {
  const beat = parseHeartbeat(await readJson(c));
  if (!beat) return c.json({ error: 'malformed heartbeat' }, 400);
  await storeHeartbeat(c.env.DB, c.var.deviceId, beat, new Date().toISOString());
  return c.body(null, 204);
});

export const appHealthRoutes = new Hono<AppEnv>();

/** The soak summary of the last `days` days (default 7, at most 30). 404 for an unknown device. */
appHealthRoutes.get('/devices/:id/soak', async (c) => {
  const days = parseDays(c.req.query('days'));
  if (days === null) return c.json({ error: `days must be a whole number from 1 to ${MAX_SOAK_DAYS}` }, 400);
  const settings = await getSettings(c.env.DB);
  const summary = await loadSoak(c.env.DB, c.req.param('id'), { days, now: Date.now(), settings });
  if (!summary) return c.json({ error: 'unknown device' }, 404);
  return c.json(summary);
});
