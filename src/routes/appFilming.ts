// The phone page's Filming switch. Filming mode (PRD F12) swaps the display to camera-safe data;
// buildDisplayState does the swapping, this only sets or clears `filmingUntil`.
import { Hono } from 'hono';
import { setSetting } from '../db/settings';
import { FILMING_MS } from '../display/state';
import type { AppEnv } from '../env';
import { readJson } from './input';

export const appFilmingRoutes = new Hono<AppEnv>();

/**
 * `{ on: boolean }` in, `{ filmingUntil }` out. On sets `filmingUntil` four hours ahead (on again
 * starts the four hours over); off clears it. Anything but a boolean `on` is a 400.
 */
appFilmingRoutes.post('/', async (c) => {
  const body = (await readJson(c)) ?? {};
  const { on } = body as Record<string, unknown>;
  if (typeof on !== 'boolean') return c.json({ error: 'on must be true or false' }, 400);

  const filmingUntil = on ? new Date(Date.now() + FILMING_MS).toISOString() : null;
  await setSetting(c.env.DB, 'filmingUntil', filmingUntil);
  return c.json({ filmingUntil });
});
