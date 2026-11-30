import { Hono, type Handler } from 'hono';
import type { JWTVerifyGetKey } from 'jose';
import { accessAuth } from './auth/access';
import { deviceAuth } from './auth/device';
import { sameOriginOnly } from './auth/sameOrigin';
import { CRON_HEALTH, CRON_SYNC } from './crons';
import { pruneHistory } from './db/prune';
import { getSettings } from './db/settings';
import { ingestEmail } from './email/ingest';
import type { AppEnv, Env } from './env';
import { makeTokenSource } from './google/auth';
import { withTimeout } from './google/fetch';
import { evaluateAlerts } from './health/alerts';
import { appCalendarsRoutes } from './routes/appCalendars';
import { appDevicesRoutes } from './routes/appDevices';
import { appFilmingRoutes } from './routes/appFilming';
import { appPeopleRoutes } from './routes/appPeople';
import { appSettingsRoutes } from './routes/appSettings';
import { displayRoutes } from './routes/display';
import { displayEventsRoutes } from './routes/displayEvents';
import { appHealthRoutes, displayHealthRoutes } from './routes/health';
import { appNotesRoutes, displayNotesRoutes } from './routes/notes';
import { pairRoutes } from './routes/pair';
import { appPhotosRoutes, displayPhotosRoutes } from './routes/photos';
import { smsRoutes } from './routes/sms';
import { makeAlert } from './shell/alert';
import { syncAll, type SyncDeps } from './sync/sync';
import { getWeather } from './weather/openMeteo';

const GOOGLE_SCOPES = ['https://www.googleapis.com/auth/calendar.events'];

/** Longest the cron waits for Open-Meteo. The next run is two minutes away, and it tries again then. */
const WEATHER_TIMEOUT_MS = 5_000;

// Built on first use and kept at module level, so one isolate reuses its cached access token
// across cron runs and "Sync now" taps instead of asking Google for a new one each time.
let tokenSource: (() => Promise<string>) | undefined;

function googleToken(env: Env): Promise<string> {
  tokenSource ??= makeTokenSource(env.GOOGLE_SA_KEY_JSON, GOOGLE_SCOPES, {
    fetchImpl: withTimeout((input, init) => fetch(input, init)),
  });
  return tokenSource();
}

// The Google Calendar calls the fridge's adds make: `fetch` with a time limit, as sync uses.
const googleFetch = withTimeout((input, init) => fetch(input, init));

const syncDeps = (env: Env): SyncDeps => ({ db: env.DB, token: () => googleToken(env), now: Date.now });

/**
 * Refreshes the cached weather for the location in the settings (a request goes out only when the
 * cache is more than 30 minutes old). The display reads the cache and never asks Open-Meteo itself.
 * Weather is a nicety, so nothing here may reject: the calendar sync runs beside it.
 */
async function refreshWeather(env: Env): Promise<void> {
  try {
    const { location, timezone } = await getSettings(env.DB);
    await getWeather(env.DB, location, timezone, { timeoutMs: WEATHER_TIMEOUT_MS });
  } catch (err) {
    // A failed request is answered from the cache, so this is a database error. Name only: no message.
    console.error('Weather refresh failed:', err instanceof Error ? err.name : 'unknown error');
  }
}

/**
 * The health cron: raises and resolves the frame and sync alerts, then deletes the history that has
 * aged out (see db/prune.ts). The two are independent, so one failing does not stop the other, and
 * nothing here may reject. Only an error's name is logged: its message could quote a row.
 */
async function checkHealth(env: Env): Promise<void> {
  const now = Date.now();
  try {
    const settings = await getSettings(env.DB);
    await evaluateAlerts({ db: env.DB, now, settings, alert: makeAlert({ ntfyTopic: env.ALERT_NTFY_TOPIC }) });
  } catch (err) {
    console.error('Alert check failed:', err instanceof Error ? err.name : 'unknown error');
  }
  try {
    await pruneHistory(env.DB, now);
  } catch (err) {
    console.error('Pruning failed:', err instanceof Error ? err.name : 'unknown error');
  }
}

/** "Sync now": answers at once and runs the sync after the response is sent. */
export const startSync: Handler<AppEnv> = (c) => {
  c.executionCtx.waitUntil(syncAll(syncDeps(c.env)));
  return c.json({ started: true }, 202);
};

export interface AppOptions {
  /** Stands in for Cloudflare Access's signing keys, so tests can sign their own JWTs. */
  accessKey?: JWTVerifyGetKey;
  /** Stands in for the service account's access token, so tests can add events without Google. */
  googleToken?: (env: Env) => Promise<string>;
  /** Stands in for the `fetch` that reaches Google Calendar when the fridge adds an event. */
  fetchImpl?: typeof fetch;
}

/** Builds the app with no side effects, so tests can call it with a stub env. */
export function createApp(options: AppOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/api/health', (c) => c.json({ ok: true, version: c.env.APP_VERSION }));
  // The frame reaches pairing before it has a cookie.
  app.route('/api/pair', pairRoutes);
  // Notes by text: Telnyx cannot log in, so the webhook checks Telnyx's signature itself (routes/sms.ts).
  app.route('/api/sms', smsRoutes);
  // The frame's own routes: everything under /api/display needs its device cookie. Register routes after this line.
  app.use('/api/display/*', deviceAuth());
  // The frame's cookie is SameSite=Lax, which stops a cross-site POST in a browser, but a write is
  // still accepted only from the page's own origin: the display page is same-origin, so it passes.
  app.use('/api/display/*', sameOriginOnly());
  app.route('/api/display', displayRoutes);
  app.route(
    '/api/display',
    displayEventsRoutes({ token: options.googleToken ?? googleToken, fetchImpl: options.fetchImpl ?? googleFetch }),
  );
  app.route('/api/display', displayPhotosRoutes);
  app.route('/api/display', displayHealthRoutes);
  app.route('/api/display', displayNotesRoutes);
  // The phone page: everything under /api/app sits behind Access, and only the page's own origin may
  // change anything (see auth/sameOrigin.ts). Register routes after these lines.
  app.use('/api/app/*', sameOriginOnly());
  app.use('/api/app/*', accessAuth({ getKey: options.accessKey }));
  app.post('/api/app/sync', startSync);
  app.route('/api/app/devices', appDevicesRoutes);
  app.route('/api/app/filming', appFilmingRoutes);
  app.route('/api/app/people', appPeopleRoutes);
  app.route('/api/app/calendars', appCalendarsRoutes);
  app.route('/api/app/settings', appSettingsRoutes);
  app.route('/api/app/notes', appNotesRoutes);
  app.route('/api/app', appPhotosRoutes);
  app.route('/api/app', appHealthRoutes);
  return app;
}

const app = createApp();

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),

  async scheduled(controller, env, ctx) {
    switch (controller.cron) {
      case CRON_SYNC:
        ctx.waitUntil(syncAll(syncDeps(env)));
        ctx.waitUntil(refreshWeather(env));
        break;
      case CRON_HEALTH:
        ctx.waitUntil(checkHealth(env));
        break;
      default:
        throw new Error(`Unknown cron: ${controller.cron}`);
    }
  },

  // Photos by email: accepted only for the secret address from an allowed sender (see email/ingest.ts).
  // With no photoAddress set, which is how a fresh install starts, every message is refused.
  async email(message, env) {
    await ingestEmail(message, { db: env.DB, photos: env.PHOTOS, images: env.IMAGES, now: Date.now() });
  },
} satisfies ExportedHandler<Env>;
