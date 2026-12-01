// What the frame may write, and how fast: the Origin check on /api/display writes (M6), the cap of
// 30 added events per device per hour (M5) and the heartbeat's one-per-30-seconds limit (M5).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCalendar, createNote, createPerson } from '../src/db/repos';
import { storeHeartbeat } from '../src/health/heartbeat';
import { MAX_ADDS_PER_HOUR } from '../src/routes/displayEvents';
import { createApp } from '../src/worker';
import { accessEnv, makeAccess, PAGE_ORIGIN } from './helpers/access';
import { makeD1 } from './helpers/d1';
import { addDevice, type TestDevice } from './helpers/device';

const T0 = Date.UTC(2026, 9, 22, 21, 10);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const BEAT = { appVersion: '0.1.0', kiosk: null };

/**
 * The headers WebView 106 (Chrome 106) sends for a same-origin `fetch` POST from the display page
 * with `credentials: 'same-origin'`: the page's `Origin`, `Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: cors`,
 * `Sec-Fetch-Dest: empty`, and the device cookie.
 */
const webview = (cookie: string, extra: Record<string, string> = {}): Record<string, string> => ({
  Origin: PAGE_ORIGIN,
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
  Accept: '*/*',
  cookie,
  ...extra,
});

let db: D1Database;
let frame: TestDevice;
let googleCalls: number;
const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
  googleCalls++;
  const event = JSON.parse(String(init?.body)) as Record<string, unknown>;
  return new Response(JSON.stringify({ ...event, status: 'confirmed' }), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;
const app = createApp({ googleToken: async () => 'tok', fetchImpl });
const env = () => accessEnv(db);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  googleCalls = 0;
  db = makeD1();
  frame = await addDevice(db);
  await createPerson(db, { id: 'p-alex', name: 'Alex', initial: 'A', color: '#e63946' });
  await createCalendar(db, { id: 'cal-family', kind: 'google', source: 'family@example.com', label: 'Family', writable: 1 });
});

afterEach(() => {
  vi.useRealTimers();
});

const addBody = (key: string) => ({
  idempotencyKey: key, title: 'Soccer', date: '2026-10-24', allDay: true, people: ['p-alex'],
});
const postJson = (path: string, body: unknown, headers: Record<string, string>) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }, env());
const add = (key: string, device: TestDevice = frame) => postJson('/api/display/events', addBody(key), webview(device.cookie));
const beat = (device: TestDevice = frame) => postJson('/api/display/heartbeat', BEAT, webview(device.cookie));
const count = async (table: string, where = '1'): Promise<number> =>
  (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<{ n: number }>())!.n;

// ---- M6: Origin check ----

describe('the Origin check on writes to /api/display', () => {
  it('lets the display page in: the headers WebView 106 sends for a same-origin POST', async () => {
    const note = await createNote(db, { id: 'n1', text: 'Milk', author: 'alex', createdAt: new Date(T0).toISOString(), expiresAt: null });
    expect((await beat()).status).toBe(204);
    expect((await add('k-ok')).status).toBe(201);
    const dismiss = await app.request(`/api/display/notes/${note.id}/dismiss`, { method: 'POST', headers: webview(frame.cookie) }, env());
    expect(dismiss.status).toBe(204);
    expect(await count('heartbeats')).toBe(1);
    expect(await count('fridge_adds')).toBe(1);
  });

  it('refuses a POST with no Origin, a foreign one, or null, writing nothing and calling no one', async () => {
    const note = await createNote(db, { id: 'n1', text: 'Milk', author: 'alex', createdAt: new Date(T0).toISOString(), expiresAt: null });
    const attempts: Record<string, string>[] = [
      { cookie: frame.cookie },
      { cookie: frame.cookie, Origin: 'https://evil.example.com' },
      { cookie: frame.cookie, Origin: 'null' },
      { cookie: frame.cookie, Origin: 'http://localhost.evil.example.com', 'Sec-Fetch-Site': 'cross-site' },
    ];
    for (const headers of attempts) {
      for (const [path, body] of [['/api/display/heartbeat', BEAT], ['/api/display/events', addBody('k1')]] as const) {
        const res = await postJson(path, body, headers);
        expect(res.status, `${path} ${JSON.stringify(headers)}`).toBe(403);
        expect(await res.json()).toEqual({ error: 'cross-site request refused' });
      }
      const dismiss = await app.request(`/api/display/notes/${note.id}/dismiss`, { method: 'POST', headers }, env());
      expect(dismiss.status).toBe(403);
    }
    expect(await count('heartbeats')).toBe(0);
    expect(await count('fridge_adds')).toBe(0);
    expect(await count('notes', 'done_at IS NOT NULL')).toBe(0);
    expect(googleCalls).toBe(0);
  });

  it('still answers an unpaired request 401, so the frame goes to the pairing screen', async () => {
    const res = await postJson('/api/display/heartbeat', BEAT, { Origin: PAGE_ORIGIN });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unpaired' });
  });

  it('does not touch reads: the state poll needs no Origin', async () => {
    const res = await app.request('/api/display/state', { headers: { cookie: frame.cookie } }, env());
    expect(res.status).toBe(200);
  });

  it('refuses a text/plain body, as a cross-site form could send it, even from the right origin', async () => {
    const hb = await app.request(
      '/api/display/heartbeat',
      { method: 'POST', headers: webview(frame.cookie, { 'content-type': 'text/plain;charset=UTF-8' }), body: JSON.stringify(BEAT) },
      env(),
    );
    expect(hb.status).toBe(400);
    const ev = await app.request(
      '/api/display/events',
      { method: 'POST', headers: webview(frame.cookie, { 'content-type': 'text/plain' }), body: JSON.stringify(addBody('k-plain')) },
      env(),
    );
    expect(ev.status).toBe(400);
    const none = await app.request('/api/display/events', { method: 'POST', headers: webview(frame.cookie), body: JSON.stringify(addBody('k-none')) }, env());
    expect(none.status).toBe(400);
    expect(await count('heartbeats')).toBe(0);
    expect(await count('fridge_adds')).toBe(0);
    expect(googleCalls).toBe(0);
  });
});

// ---- M5: events cap ----

describe('POST /api/display/events: 30 per device per hour', () => {
  it('answers 201 for the first 30 and 429 for the 31st, without calling Google or storing it', async () => {
    for (let i = 0; i < MAX_ADDS_PER_HOUR; i++) expect((await add(`k${i}`)).status, `add ${i}`).toBe(201);
    expect(googleCalls).toBe(MAX_ADDS_PER_HOUR);

    const over = await add('k-over');
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ error: 'too many events added; try again later' });
    expect(googleCalls).toBe(MAX_ADDS_PER_HOUR);
    expect(await count('fridge_adds')).toBe(MAX_ADDS_PER_HOUR);
    expect(await count('events')).toBe(MAX_ADDS_PER_HOUR);
  });

  it('is 30, in the constant the brief names', () => {
    expect(MAX_ADDS_PER_HOUR).toBe(30);
  });

  it('still answers a repeat of a finished key (200, the first event), even at the limit', async () => {
    const first = await add('k0');
    const { eventId } = (await first.json()) as { eventId: string };
    for (let i = 1; i < MAX_ADDS_PER_HOUR; i++) await add(`k${i}`);
    expect((await add('k-over')).status).toBe(429);

    const again = await add('k0');
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ eventId });
  });

  it('counts per device: another frame is not held back by the first', async () => {
    const other = await addDevice(db);
    for (let i = 0; i < MAX_ADDS_PER_HOUR; i++) await add(`a${i}`);
    expect((await add('a-over')).status).toBe(429);
    expect((await add('b0', other)).status).toBe(201);
  });

  it('counts the last hour only: an add of an hour ago no longer counts', async () => {
    for (let i = 0; i < MAX_ADDS_PER_HOUR; i++) await add(`k${i}`);
    expect((await add('k-over')).status).toBe(429);

    vi.setSystemTime(T0 + HOUR + SECOND);
    expect((await add('k-later')).status).toBe(201);
    // Just under the hour is still inside it, for the ones made at T0.
    vi.setSystemTime(T0 + 2 * HOUR);
    for (let i = 0; i < MAX_ADDS_PER_HOUR - 1; i++) expect((await add(`m${i}`)).status).toBe(201);
    expect((await add('m-over')).status).toBe(429);
  });

  it('a failed add (Google down) frees its claim and does not use up the allowance', async () => {
    const failing = createApp({ googleToken: async () => 'tok', fetchImpl: (async () => new Response('{}', { status: 500 })) as typeof fetch });
    for (let i = 0; i < MAX_ADDS_PER_HOUR + 5; i++) {
      const res = await failing.request('/api/display/events', {
        method: 'POST', headers: { 'content-type': 'application/json', ...webview(frame.cookie) }, body: JSON.stringify(addBody(`f${i}`)),
      }, env());
      expect(res.status).toBe(502);
    }
    expect(await count('fridge_adds')).toBe(0);
    expect((await add('fine')).status).toBe(201);
  });

  it('holds when requests arrive together: 40 at once make exactly 30', async () => {
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => add(`c${i}`)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(MAX_ADDS_PER_HOUR);
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
    expect(await count('fridge_adds')).toBe(MAX_ADDS_PER_HOUR);
  });

  it('records which device made each add', async () => {
    await add('k1');
    expect(await db.prepare('SELECT device_id FROM fridge_adds').first()).toEqual({ device_id: frame.id });
  });
});

// ---- M5: heartbeats ----

describe('POST /api/display/heartbeat: one stored per device per 30 s', () => {
  it('stores the first, answers 204 to one within 30 s and does not store it', async () => {
    expect((await beat()).status).toBe(204);
    vi.setSystemTime(T0 + 5 * SECOND);
    const extra = await beat();
    expect(extra.status).toBe(204);
    expect(await extra.text()).toBe('');
    vi.setSystemTime(T0 + 29 * SECOND + 999);
    expect((await beat()).status).toBe(204);
    expect(await count('heartbeats')).toBe(1);
  });

  it('stores the next once 30 s have passed since the last stored one (not since the last one tried)', async () => {
    await beat();
    vi.setSystemTime(T0 + 20 * SECOND);
    await beat(); // dropped, and does not push the window on
    vi.setSystemTime(T0 + 30 * SECOND);
    await beat();
    expect(await count('heartbeats')).toBe(2);
    vi.setSystemTime(T0 + 60 * SECOND);
    await beat();
    expect(await count('heartbeats')).toBe(3);
  });

  it('keeps a frame beating every 60 s unaffected', async () => {
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(T0 + i * MINUTE);
      expect((await beat()).status).toBe(204);
    }
    expect(await count('heartbeats')).toBe(5);
  });

  it('limits each device on its own', async () => {
    const other = await addDevice(db);
    await beat();
    await beat(other);
    expect(await count('heartbeats')).toBe(2);
  });

  it('a dropped beat does not change the device row either', async () => {
    await beat();
    vi.setSystemTime(T0 + SECOND);
    await postJson('/api/display/heartbeat', { appVersion: '9.9.9', kiosk: null }, webview(frame.cookie));
    expect(await db.prepare('SELECT app_version FROM devices WHERE id = ?').bind(frame.id).first()).toEqual({ app_version: '0.1.0' });
  });

  it('still answers 400 to a malformed body, stored or not', async () => {
    await beat();
    const res = await postJson('/api/display/heartbeat', { nope: true }, webview(frame.cookie));
    expect(res.status).toBe(400);
  });

  it('simultaneous beats store one', async () => {
    await Promise.all(Array.from({ length: 10 }, () => beat()));
    expect(await count('heartbeats')).toBe(1);
  });

  it('storeHeartbeat says whether it stored', async () => {
    const at = new Date(T0).toISOString();
    expect(await storeHeartbeat(db, frame.id, BEAT, at)).toBe(true);
    expect(await storeHeartbeat(db, frame.id, BEAT, at)).toBe(false);
    expect(await storeHeartbeat(db, frame.id, BEAT, new Date(T0 + 29 * SECOND).toISOString())).toBe(false);
    expect(await storeHeartbeat(db, frame.id, BEAT, new Date(T0 + 30 * SECOND).toISOString())).toBe(true);
  });
});

describe('migration 0007', () => {
  it('adds fridge_adds.device_id, null for older rows, and they still answer a retry', async () => {
    const old = makeD1({ until: '0006' });
    await old.prepare("INSERT INTO fridge_adds (idempotency_key, event_id, created_at) VALUES ('k-old', 'ev1', ?)").bind(new Date(T0).toISOString()).run();
    const { applyMigration } = await import('./helpers/d1');
    await applyMigration(old, '0007_fridge_add_device.sql');
    expect(await old.prepare('SELECT idempotency_key, device_id FROM fridge_adds').all().then((r) => r.results)).toEqual([
      { idempotency_key: 'k-old', device_id: null },
    ]);
    db = old;
    const dev = await addDevice(db);
    await createPerson(db, { id: 'p-alex', name: 'Alex', initial: 'A', color: '#e63946' });
    const res = await add('k-old', dev);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ eventId: 'ev1' });
  });
});

describe('GET /api/display/notes-rev', () => {
  it('answers the notes revision, and moves when the phone page posts a note', async () => {
    const read = async () => {
      const res = await app.request('/api/display/notes-rev', { headers: { cookie: frame.cookie } }, env());
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      return res.json();
    };
    expect(await read()).toEqual({ rev: 0 });

    const access = await makeAccess();
    const phone = createApp({ accessKey: access.getKey });
    const post = await phone.request(
      '/api/app/notes',
      { method: 'POST', headers: { 'content-type': 'application/json', ...(await access.headers()) }, body: JSON.stringify({ text: 'Milk' }) },
      env(),
    );
    expect(post.status).toBe(201);

    expect(await read()).toEqual({ rev: 1 });
  });

  it('needs a paired frame', async () => {
    const res = await app.request('/api/display/notes-rev', {}, env());
    expect(res.status).toBe(401);
  });
});

describe('POST /api/display/notes/:id/done, /undone and /dismiss', () => {
  const note = (expiresAt: string | null = null) =>
    createNote(db, { id: 'n1', text: 'Milk', author: 'alex', createdAt: new Date(T0).toISOString(), expiresAt });
  const fridge = (action: string, id = 'n1', cookie: string | null = frame.cookie) =>
    app.request(`/api/display/notes/${id}/${action}`, { method: 'POST', headers: cookie ? webview(cookie) : { Origin: PAGE_ORIGIN } }, env());
  const row = () => db.prepare('SELECT done_at, done_by, dismissed_at FROM notes WHERE id = ?').bind('n1')
    .first<{ done_at: string | null; done_by: string | null; dismissed_at: string | null }>();
  const rev = async () => (await (await app.request('/api/display/notes-rev', { headers: { cookie: frame.cookie } }, env())).json() as { rev: number }).rev;

  it('/done marks the note done with no name, answers 204 and moves the revision', async () => {
    await note();
    const before = await rev();
    const res = await fridge('done');
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(await row()).toEqual({ done_at: new Date(T0).toISOString(), done_by: null, dismissed_at: null });
    expect(await rev()).toBe(before + 1);
  });

  it('/undone reverses it', async () => {
    await note();
    await fridge('done');
    const before = await rev();
    expect((await fridge('undone')).status).toBe(204);
    expect(await row()).toEqual({ done_at: null, done_by: null, dismissed_at: null });
    expect(await rev()).toBe(before + 1);
  });

  it('/dismiss behaves like /done', async () => {
    await note();
    expect((await fridge('dismiss')).status).toBe(204);
    expect(await row()).toEqual({ done_at: new Date(T0).toISOString(), done_by: null, dismissed_at: null });
  });

  it.each(['done', 'undone', 'dismiss'])('/%s answers 404 for an unknown note and for an expired one', async (action) => {
    expect((await fridge(action, 'nothing')).status).toBe(404);
    await note(new Date(T0 - HOUR).toISOString());
    const res = await fridge(action);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'unknown note' });
  });

  it.each(['done', 'undone', 'dismiss'])('/%s answers 401 without the device cookie', async (action) => {
    await note();
    expect((await fridge(action, 'n1', null)).status).toBe(401);
    expect(await count('notes', 'done_at IS NOT NULL')).toBe(0);
  });
});
