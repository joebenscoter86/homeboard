// What stands in front of every phone route (/api/app/*): Cloudflare Access, and the rule that only the
// phone page's own origin may change anything. Access sets its cookie SameSite=None unless told
// otherwise, so a page on another site can make the phone's browser send a "simple" request (a form
// post, a `no-cors` fetch) that Access lets through with a valid JWT. JSON bodies must also be sent as
// `application/json`, which no such request can be.
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/worker';
import { accessEnv, makeAccess, PAGE_ORIGIN, type TestAccess } from './helpers/access';
import { makeD1 } from './helpers/d1';
import { addDevice } from './helpers/device';
import { fixture } from './helpers/jpeg';
import { makeR2 } from './helpers/r2';

const ATTACKER = 'https://attacker.example';
const REFUSED = { error: 'cross-site request refused' };
const VITE = 'http://localhost:5173';

let access: TestAccess;
beforeAll(async () => {
  access = await makeAccess();
});

/** A response body read as JSON. Tests name the fields they look at, so this is typed loosely. */
const json = async (res: Response): Promise<any> => res.json();

async function setup(extraEnv: Record<string, string> = {}) {
  const db = makeD1();
  const r2 = makeR2();
  const env = accessEnv(db, { PHOTOS: r2.bucket, APP_VERSION: '9.9.9-test', ...extraEnv });
  const app = createApp({ accessKey: access.getKey });

  /**
   * A request with a valid Access JWT. `headers` are laid over the phone page's own (its `Origin`
   * among them), and a header set to null is left out. `url` may be a full URL, for the dev bypass.
   */
  const send = async (
    method: string, url: string, body?: BodyInit, headers: Record<string, string | null> = {},
  ): Promise<Response> => {
    const merged = { ...(await access.headers()), ...headers };
    const sent = Object.fromEntries(Object.entries(merged).filter((entry): entry is [string, string] => entry[1] !== null));
    return app.request(url, { method, body, headers: sent }, env);
  };
  /** The same, as JSON. */
  const sendJson = (method: string, url: string, body: unknown, headers: Record<string, string | null> = {}) =>
    send(method, url, JSON.stringify(body), { 'Content-Type': 'application/json', ...headers });

  const count = async (table: string): Promise<number> =>
    (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
  /** A parent taps "Pair a frame", and the frame starts pairing. */
  const startPairing = async (): Promise<{ pairId: string; code: string }> => {
    expect((await send('POST', '/api/app/devices/arm')).status).toBe(200);
    return json(await app.request('/api/pair/start', { method: 'POST' }, env));
  };
  const pairingStatus = async (pairId: string) => json(await app.request(`/api/pair/status?pairId=${pairId}`, {}, env));

  return { db, r2, env, app, send, sendJson, count, startPairing, pairingStatus };
}

describe('a cross-site request to the phone API', () => {
  it('cannot approve a pairing with a text/plain post, so no device is made and the frame stays unpaired', async () => {
    // The attack: start a pairing, then have the phone's browser post the code from another site.
    const { send, count, startPairing, pairingStatus } = await setup();
    const { pairId, code } = await startPairing();

    const res = await send('POST', '/api/app/devices/approve', JSON.stringify({ code, name: 'Kitchen' }), {
      Origin: ATTACKER, 'Content-Type': 'text/plain;charset=UTF-8',
    });

    expect(res.status).toBe(403);
    expect(await json(res)).toEqual(REFUSED);
    expect(await count('devices')).toBe(0);
    expect(await pairingStatus(pairId)).toEqual({ status: 'pending' });
  });

  it('cannot upload a photo with a multipart post', async () => {
    const { send, count, r2 } = await setup();
    const form = new FormData();
    form.append('file', new File([fixture('1280x800.jpg')], 'a.jpg', { type: 'image/jpeg' }));

    const res = await send('POST', '/api/app/photos', form, { Origin: ATTACKER });

    expect(res.status).toBe(403);
    expect(await json(res)).toEqual(REFUSED);
    expect(await count('photos')).toBe(0);
    expect(r2.objects.size).toBe(0);
  });

  it('cannot post a note, switch Filming on or delete anything, even as JSON', async () => {
    const { db, send, sendJson, count } = await setup();
    await db.prepare("INSERT INTO people (id, name, initial, color) VALUES ('p1', 'Alex', 'A', '#e8590c')").run();

    expect((await sendJson('POST', '/api/app/notes', { text: 'Hi' }, { Origin: ATTACKER })).status).toBe(403);
    expect((await send('POST', '/api/app/filming', '{"on":true}', { Origin: ATTACKER, 'Content-Type': 'text/plain' })).status).toBe(403);
    expect((await send('DELETE', '/api/app/people/p1', undefined, { Origin: ATTACKER })).status).toBe(403);

    expect(await count('notes')).toBe(0);
    expect(await count('settings')).toBe(0);
    expect(await count('people')).toBe(1);
  });

  it.each([
    ['no Origin at all', null],
    ['Origin "null" (a sandboxed frame, a data: URL)', 'null'],
    ['a look-alike host', 'http://localhost.attacker.example'],
    ['another scheme', 'https://localhost'],
    ['another port', 'http://localhost:8080'],
    ['a malformed Origin', 'localhost'],
  ])('refuses a write with %s', async (_what, origin) => {
    const { sendJson, count } = await setup();

    const res = await sendJson('POST', '/api/app/notes', { text: 'Hi' }, { Origin: origin });

    expect(res.status).toBe(403);
    expect(await json(res)).toEqual(REFUSED);
    expect(await count('notes')).toBe(0);
  });

  it('can still read: a GET is not refused for its Origin (the browser keeps the answer from the other site)', async () => {
    const { send } = await setup();

    const res = await send('GET', '/api/app/people', undefined, { Origin: ATTACKER });

    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ people: [] });
  });
});

describe('a same-origin request to the phone API', () => {
  it('writes as before when it is JSON from the page', async () => {
    const { sendJson, count } = await setup();

    const res = await sendJson('POST', '/api/app/notes', { text: 'Hi' }, { Origin: PAGE_ORIGIN });

    expect(res.status).toBe(201);
    expect(await count('notes')).toBe(1);
  });

  /** Every table a JSON route below could change, so a refusal can be shown to change none of them. */
  const snapshot = async (db: D1Database) => {
    const tables = ['people', 'calendars', 'settings', 'notes', 'devices', 'pairings', 'photos'];
    return Object.fromEntries(
      await Promise.all(tables.map(async (table) => [table, (await db.prepare(`SELECT * FROM ${table}`).all()).results])),
    );
  };

  it.each([
    ['POST', '/api/app/devices/approve', (code: string) => ({ code, name: 'Kitchen' })],
    ['POST', '/api/app/filming', () => ({ on: true })],
    ['POST', '/api/app/notes', () => ({ text: 'Hi' })],
    ['POST', '/api/app/people', () => ({ name: 'Sam', initial: 'S', color: '#1971c2' })],
    ['PUT', '/api/app/people/p1', () => ({ name: 'Alexa' })],
    ['POST', '/api/app/calendars', () => ({ kind: 'ics', source: 'https://example.com/a.ics', label: 'School' })],
    ['PUT', '/api/app/calendars/c1', () => ({ label: 'Renamed' })],
    ['PUT', '/api/app/settings/timezone', () => ({ value: 'America/New_York' })],
    ['POST', '/api/app/settings/photo-address', () => ({ domain: 'example.com' })],
    ['PATCH', '/api/app/photos/ph1', () => ({ hidden: true })],
  ])('%s %s needs Content-Type application/json: 400 for text/plain, and nothing changes', async (method, path, body) => {
    const { db, send, startPairing } = await setup();
    await db.prepare("INSERT INTO people (id, name, initial, color) VALUES ('p1', 'Alex', 'A', '#e8590c')").run();
    await db.prepare("INSERT INTO calendars (id, kind, source, label) VALUES ('c1', 'ics', 'https://example.com/b.ics', 'Feed')").run();
    await db
      .prepare("INSERT INTO photos (id, r2_key, source, width, height, bytes, added_at) VALUES ('ph1', 'photos/ph1.jpg', 'upload', 1280, 800, 1, ?)")
      .bind('2026-10-01T00:00:00.000Z')
      .run();
    const { code } = await startPairing();
    const text = JSON.stringify(body(code));
    const before = await snapshot(db);

    for (const type of ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', null]) {
      const res = await send(method, path, text, { 'Content-Type': type });
      expect(res.status, String(type)).toBe(400);
    }
    expect(await snapshot(db)).toEqual(before);

    // The same body as JSON (with a charset, as some clients send it) goes through.
    const ok = await send(method, path, text, { 'Content-Type': 'application/json; charset=utf-8' });
    expect(ok.status).toBeLessThan(300);
  });
});

describe('the local dev bypass', () => {
  const bypass = { DEV_BYPASS_ACCESS: '1' };
  const NOTES = 'http://localhost:8787/api/app/notes';

  it.each([VITE, 'http://127.0.0.1:5173', 'http://localhost:8787'])('also lets the Vite dev page write from %s', async (origin) => {
    const { sendJson, count } = await setup(bypass);

    const res = await sendJson('POST', NOTES, { text: 'Hi' }, { Origin: origin, 'Cf-Access-Jwt-Assertion': null });

    expect(res.status).toBe(201);
    expect(await count('notes')).toBe(1);
  });

  it('still refuses another site', async () => {
    const { sendJson, count } = await setup(bypass);

    const res = await sendJson('POST', NOTES, { text: 'Hi' }, { Origin: ATTACKER, 'Cf-Access-Jwt-Assertion': null });

    expect(res.status).toBe(403);
    expect(await count('notes')).toBe(0);
  });

  it('allows no dev origin without the bypass', async () => {
    const { sendJson, count } = await setup();

    const res = await sendJson('POST', NOTES, { text: 'Hi' }, { Origin: VITE });

    expect(res.status).toBe(403);
    expect(await count('notes')).toBe(0);
  });

  it('allows no dev origin on a request that is not local, bypass or not', async () => {
    const { sendJson, count } = await setup(bypass);
    const deployed = 'https://homeboard.example.com/api/app/notes';

    expect((await sendJson('POST', deployed, { text: 'Hi' }, { Origin: VITE })).status).toBe(403);
    expect(await count('notes')).toBe(0);
    expect((await sendJson('POST', deployed, { text: 'Hi' }, { Origin: 'https://homeboard.example.com' })).status).toBe(201);
  });
});

// Every route the app registers under /api/app, read from the app itself, so a new route cannot
// skip either guard unnoticed. Route parameters are filled in with "x".
const PHONE_ROUTES = createApp()
  .routes.filter((route) => route.path.startsWith('/api/app/') && route.method !== 'ALL')
  .map((route) => ({ method: route.method, path: route.path.replace(/:\w+/g, 'x') }));
const UNSAFE = PHONE_ROUTES.filter((route) => !['GET', 'HEAD', 'OPTIONS'].includes(route.method));

describe('every phone route', () => {
  it('is found by reading the app', () => {
    const names = PHONE_ROUTES.map((route) => `${route.method} ${route.path}`);
    for (const route of [
      'GET /api/app/people', 'POST /api/app/sync', 'POST /api/app/devices/approve', 'POST /api/app/devices/x/revoke',
      'POST /api/app/filming', 'POST /api/app/photos', 'PATCH /api/app/photos/x', 'GET /api/app/devices/x/soak',
      'PUT /api/app/settings/x', 'DELETE /api/app/notes/x',
    ]) {
      expect(names).toContain(route);
    }
  });

  it.each(PHONE_ROUTES)('$method $path answers 401 without an Access login, and a frame cookie is not one', async ({ method, path }) => {
    const { app, env, db } = await setup();
    const frame = await addDevice(db);

    expect((await app.request(path, { method, headers: { Origin: PAGE_ORIGIN } }, env)).status).toBe(401);
    expect((await app.request(path, { method, headers: { Origin: PAGE_ORIGIN, cookie: frame.cookie } }, env)).status).toBe(401);
  });

  it.each(UNSAFE)('$method $path refuses another site with 403, with an Access login or without', async ({ method, path }) => {
    const { app, env } = await setup();

    const withLogin = await app.request(path, { method, headers: { ...(await access.headers()), Origin: ATTACKER } }, env);
    expect(withLogin.status).toBe(403);
    expect(await json(withLogin)).toEqual(REFUSED);
    expect((await app.request(path, { method, headers: { Origin: ATTACKER } }, env)).status).toBe(403);
  });
});
