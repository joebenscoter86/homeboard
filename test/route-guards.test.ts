// Every route the app registers, read from the app itself, against the two wildcard middlewares that
// all authorization rests on: `/api/app/*` (the same-origin check, then Access) and `/api/display/*`
// (the device cookie). Hono has shipped a router that skipped wildcard middleware for some route sets
// and for paths with an encoded line terminator (GHSA-h7mg-cq63-vhpq, fixed in 4.13.16), so each route
// is also sent with %0A, %0D, U+2028 and U+2029 inside and after each parameter. The database, the
// bucket and the Images binding throw when touched, so a request that got past a guard to a handler
// comes back as a 500, never as a pass.
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { createApp } from '../src/worker';
import { AUD, PAGE_ORIGIN, TEAM } from './helpers/access';

/** Encoded LF, CR, LINE SEPARATOR and PARAGRAPH SEPARATOR. */
const TERMINATORS = ['%0A', '%0D', '%E2%80%A8', '%E2%80%A9'];

/**
 * The routes that need no login: the health check; pairing, which a frame reaches before it has a
 * cookie; and the Telnyx webhook, which Telnyx cannot log in to and which checks its own signature.
 */
const PUBLIC_ROUTES = ['GET /api/health', 'POST /api/pair/start', 'GET /api/pair/status', 'POST /api/sms/telnyx'];

const untouchable = (name: string): unknown =>
  new Proxy({}, {
    get: (_target, prop) => {
      throw new Error(`${name}.${String(prop)} was reached without credentials`);
    },
  });

const env = {
  DB: untouchable('DB'), PHOTOS: untouchable('PHOTOS'), IMAGES: untouchable('IMAGES'),
  ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, APP_VERSION: 'test',
} as unknown as Env;

const app = createApp();
const ROUTES = app.routes
  .filter((route) => route.method !== 'ALL') // the middlewares themselves
  .map((route) => ({ method: route.method, path: route.path }));

/** `path` with its parameters filled in: parameter `n` (counting from 0) gets `fill(n)`. */
const filled = (path: string, fill: (n: number) => string): string => {
  let n = 0;
  return path.replace(/:\w+/g, () => fill(n++));
};

/**
 * The paths a request for `path` is tried at: the plain one; each terminator inside and after each
 * parameter, and at the very end; and the plain one with a trailing slash and with a doubled slash.
 */
function variants(path: string): string[] {
  const params = path.match(/:\w+/g)?.length ?? 0;
  const plain = filled(path, () => 'x');
  const out = [plain, `${plain}/`, plain.replace(/^(\/api\/\w+)\//, '$1//')];
  for (const t of TERMINATORS) {
    for (let p = 0; p < params; p++) {
      out.push(filled(path, (n) => (n === p ? `x${t}x` : 'x')));
      out.push(filled(path, (n) => (n === p ? `x${t}` : 'x')));
    }
    out.push(`${plain}${t}`);
  }
  return [...new Set(out)];
}

const send = (method: string, path: string, headers: Record<string, string> = {}) =>
  app.request(path, { method, headers }, env);

const PHONE = ROUTES.filter((route) => route.path.startsWith('/api/app/'));
const DISPLAY = ROUTES.filter((route) => route.path.startsWith('/api/display/'));

describe('the route walk', () => {
  it('finds the phone and display routes', () => {
    const names = ROUTES.map((route) => `${route.method} ${route.path}`);
    for (const route of [
      'GET /api/app/settings', 'PUT /api/app/settings/:key', 'POST /api/app/devices/:id/revoke', 'GET /api/app/photos/:id/file',
      'GET /api/display/state', 'GET /api/display/photos/:id', 'POST /api/display/notes/:id/dismiss',
    ]) {
      expect(names).toContain(route);
    }
    expect(PHONE.length).toBeGreaterThan(20);
    expect(DISPLAY.length).toBeGreaterThanOrEqual(5);
  });

  it('finds no route outside the two guarded prefixes except the public ones', () => {
    const unguarded = ROUTES.filter((route) => !PHONE.includes(route) && !DISPLAY.includes(route)).map(
      (route) => `${route.method} ${route.path}`,
    );
    expect(unguarded.sort()).toEqual([...PUBLIC_ROUTES].sort());
  });

  it('tries each terminator inside and after a parameter', () => {
    expect(variants('/api/app/photos/:id/file')).toEqual(expect.arrayContaining([
      '/api/app/photos/x/file', '/api/app/photos/x%0Ax/file', '/api/app/photos/x%0A/file', '/api/app/photos/x/file%E2%80%A9',
    ]));
  });
});

describe('every phone route (/api/app/*)', () => {
  it.each(PHONE)('$method $path answers 401 or 403 without credentials, at every variant of its path', async ({ method, path }) => {
    for (const url of variants(path)) {
      // No Origin: a write is refused by the same-origin check (403), a read by Access (401).
      expect([401, 403], `${method} ${url}`).toContain((await send(method, url)).status);
      // The page's own Origin passes the same-origin check, so Access is what answers.
      expect((await send(method, url, { Origin: PAGE_ORIGIN })).status, `${method} ${url} with Origin`).toBe(401);
    }
  });
});

describe('every display route (/api/display/*)', () => {
  it.each(DISPLAY)('$method $path answers 401 without a device cookie, at every variant of its path', async ({ method, path }) => {
    for (const url of variants(path)) {
      const res = await send(method, url);
      expect(res.status, `${method} ${url}`).toBe(401);
      expect(await res.json()).toEqual({ error: 'unpaired' });
    }
  });
});
