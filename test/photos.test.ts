import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromDb, type PhotoIngestLogRow, type PhotoRow } from '../src/db/rows';
import { MAX_CANDIDATES } from '../src/display/queries';
import { MAX_PHOTO_BYTES } from '../src/photos/jpeg';
import { buildPlaylist } from '../src/photos/playlist';
import type { DisplayState } from '../src/shared/types';
import { createApp } from '../src/worker';
import { accessEnv, makeAccess, PAGE_ORIGIN, type TestAccess } from './helpers/access';
import { makeD1 } from './helpers/d1';
import { addDevice } from './helpers/device';
import { fixture, padTo, withFrame } from './helpers/jpeg';
import { makeR2 } from './helpers/r2';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 2026-10-22 14:10 in Los Angeles (PDT).
const T0 = Date.UTC(2026, 9, 22, 21, 10);
const iso = (ms: number): string => new Date(ms).toISOString();

const LANDSCAPE = fixture('1280x800.jpg');
const PORTRAIT = fixture('portrait-600x800.jpg');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let access: TestAccess;
beforeAll(async () => {
  access = await makeAccess();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Upload {
  name: string;
  bytes: Uint8Array<ArrayBuffer>;
  type?: string;
}

/** A fresh database and bucket, a paired frame, and the app wired to them. */
async function setup() {
  const db = makeD1();
  const r2 = makeR2();
  const env = accessEnv(db, { PHOTOS: r2.bucket, APP_VERSION: '9.9.9-test' });
  const app = createApp({ accessKey: access.getKey });
  const frame = await addDevice(db);

  const form = (files: Upload[], field = 'file'): FormData => {
    const body = new FormData();
    for (const { name, bytes, type } of files) body.append(field, new File([bytes], name, { type: type ?? 'image/jpeg' }));
    return body;
  };
  /** A request from the phone: behind Access. */
  const asPhone = async (path: string, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { ...(await access.headers()), ...(init.headers as Record<string, string>) } }, env);
  const upload = (files: Upload[], field = 'file') => asPhone('/api/app/photos', { method: 'POST', body: form(files, field) });
  const patch = (id: string, body: unknown) =>
    asPhone(`/api/app/photos/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  /** A request from the frame: behind its device cookie. */
  const asFrame = (path: string, cookie: string | null = frame.cookie) =>
    app.request(path, cookie ? { headers: { cookie } } : {}, env);
  const state = async (): Promise<DisplayState> => (await asFrame('/api/display/state')).json() as Promise<DisplayState>;

  return { db, r2, env, app, frame, form, asPhone, upload, patch, asFrame, state };
}

/** A photo row, and (unless `object` is false) its picture in the bucket. */
async function addPhoto(
  ctx: { db: D1Database; r2: ReturnType<typeof makeR2> },
  id: string,
  over: Partial<PhotoRow> = {},
  object: Uint8Array | false = LANDSCAPE,
): Promise<PhotoRow> {
  const row: PhotoRow = {
    id, r2Key: `photos/${id}.jpg`, source: 'upload', sender: null, width: 1280, height: 800, bytes: LANDSCAPE.byteLength,
    addedAt: iso(T0 - 5 * DAY), hidden: 0,
    ...over,
  };
  await ctx.db
    .prepare('INSERT INTO photos (id, r2_key, source, sender, width, height, bytes, added_at, hidden) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(row.id, row.r2Key, row.source, row.sender, row.width, row.height, row.bytes, row.addedAt, row.hidden)
    .run();
  if (object) await ctx.r2.bucket.put(row.r2Key, object);
  return row;
}

async function photoRows(db: D1Database): Promise<PhotoRow[]> {
  const { results } = await db.prepare('SELECT * FROM photos ORDER BY added_at, id').all<Record<string, unknown>>();
  return results.map((raw) => fromDb<PhotoRow>(raw));
}

const bytesOf = async (res: Response): Promise<Uint8Array> => new Uint8Array(await res.arrayBuffer());

// ---- POST /api/app/photos ----

describe('POST /api/app/photos', () => {
  it('upload accepts a fitted jpeg', async () => {
    const { db, r2, upload } = await setup();

    const res = await upload([
      { name: 'kitchen.jpg', bytes: LANDSCAPE },
      { name: 'garden.jpg', bytes: PORTRAIT },
    ]);

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ added: 2, rejected: [] });
    const rows = await photoRows(db);
    expect(rows.map(({ id: _id, r2Key: _key, ...rest }) => rest).sort((a, b) => a.width - b.width)).toEqual([
      { source: 'upload', sender: null, width: 600, height: 800, bytes: PORTRAIT.byteLength, addedAt: iso(T0), hidden: 0 },
      { source: 'upload', sender: null, width: 1280, height: 800, bytes: LANDSCAPE.byteLength, addedAt: iso(T0), hidden: 0 },
    ]);
    for (const row of rows) {
      expect(row.id).toMatch(UUID);
      expect(row.r2Key).toBe(`photos/${row.id}.jpg`);
      expect(r2.objects.get(row.r2Key)?.contentType).toBe('image/jpeg');
      expect(r2.objects.get(row.r2Key)?.bytes).toEqual(row.width === 600 ? PORTRAIT : LANDSCAPE);
    }
    expect(r2.objects.size).toBe(2);
  });

  it('upload rejects png, a 2.1 MB file and a 1600x1200 jpeg', async () => {
    const { db, r2, upload } = await setup();

    const res = await upload([
      { name: 'holiday.png', bytes: fixture('notjpeg.png'), type: 'image/png' },
      { name: 'big.jpg', bytes: padTo(LANDSCAPE, Math.round(2.1 * 1024 * 1024)) },
      { name: 'huge.jpg', bytes: withFrame(LANDSCAPE, { width: 1600, height: 1200 }) },
      { name: 'fine.jpg', bytes: LANDSCAPE },
    ]);

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      added: 1,
      rejected: [
        { name: 'holiday.png', reason: 'not a JPEG' },
        { name: 'big.jpg', reason: 'larger than 2 MB' },
        { name: 'huge.jpg', reason: 'larger than 1280×800' },
      ],
    });
    expect(await photoRows(db)).toHaveLength(1);
    expect(r2.objects.size).toBe(1);
  });

  it('refuses a progressive jpeg, which the frame is not meant to decode', async () => {
    const { db, r2, upload } = await setup();

    const res = await upload([{ name: 'p.jpg', bytes: fixture('progressive-64x48.jpg') }]);

    expect(await res.json()).toEqual({ added: 0, rejected: [{ name: 'p.jpg', reason: 'progressive JPEG' }] });
    expect(await photoRows(db)).toEqual([]);
    expect(r2.objects.size).toBe(0);
  });

  it('takes a file of exactly 2 MB and refuses one byte more', async () => {
    const { upload } = await setup();

    const res = await upload([
      { name: 'exact.jpg', bytes: padTo(LANDSCAPE, MAX_PHOTO_BYTES) },
      { name: 'over.jpg', bytes: padTo(LANDSCAPE, MAX_PHOTO_BYTES + 1) },
    ]);

    expect(await res.json()).toEqual({ added: 1, rejected: [{ name: 'over.jpg', reason: 'larger than 2 MB' }] });
  });

  it('judges a file by what is in it, not by the name or type the client sent', async () => {
    const { r2, upload } = await setup();

    const res = await upload([
      { name: 'a.jpg', bytes: fixture('notjpeg.png'), type: 'image/jpeg' },
      { name: 'page.jpeg', bytes: new TextEncoder().encode('<script>alert(1)</script>'), type: 'image/jpeg' },
      { name: 'b.png', bytes: LANDSCAPE, type: 'text/plain' },
      { name: 'noext', bytes: PORTRAIT, type: '' },
    ]);

    expect(await res.json()).toEqual({
      added: 2,
      rejected: [{ name: 'a.jpg', reason: 'not a JPEG' }, { name: 'page.jpeg', reason: 'not a JPEG' }],
    });
    expect([...r2.objects.values()].every((o) => o.contentType === 'image/jpeg')).toBe(true);
  });

  it('shortens a long file name to 100 characters in the answer, without splitting an emoji', async () => {
    const { upload } = await setup();

    const res = await upload([
      { name: `${'x'.repeat(150)}.png`, bytes: fixture('notjpeg.png') },
      { name: '😀'.repeat(120), bytes: fixture('notjpeg.png') },
    ]);

    const { rejected } = (await res.json()) as { rejected: { name: string }[] };
    expect(rejected[0]!.name).toBe('x'.repeat(100));
    expect(rejected[1]!.name).toBe('😀'.repeat(100));
  });

  it('answers 201 with nothing added when every file is refused', async () => {
    const { upload } = await setup();

    const res = await upload([{ name: 'a.png', bytes: fixture('notjpeg.png') }]);

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ added: 0, rejected: [{ name: 'a.png', reason: 'not a JPEG' }] });
  });

  it('refuses a file field that is plain text', async () => {
    const { asPhone } = await setup();
    const body = new FormData();
    body.append('file', 'just words');

    const res = await asPhone('/api/app/photos', { method: 'POST', body });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ added: 0, rejected: [{ name: '', reason: 'not a JPEG' }] });
  });

  it('is a 400 without a multipart body or without a file field', async () => {
    const { asPhone, form, db } = await setup();

    const json = await asPhone('/api/app/photos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"file":1}' });
    const empty = await asPhone('/api/app/photos', { method: 'POST' });
    const otherField = await asPhone('/api/app/photos', { method: 'POST', body: form([{ name: 'a.jpg', bytes: LANDSCAPE }], 'photo') });
    const noParts = await asPhone('/api/app/photos', { method: 'POST', body: new FormData() });

    for (const res of [json, empty, otherField, noParts]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: expect.any(String) });
    }
    expect(await photoRows(db)).toEqual([]);
  });

  it('needs Access', async () => {
    const { app, env, form, db, r2 } = await setup();

    const res = await app.request('/api/app/photos', { method: 'POST', headers: { Origin: PAGE_ORIGIN }, body: form([{ name: 'a.jpg', bytes: LANDSCAPE }]) }, env);

    expect(res.status).toBe(401);
    expect(await photoRows(db)).toEqual([]);
    expect(r2.objects.size).toBe(0);
  });

  it('does not take uploads from the frame, which is not the phone', async () => {
    const { app, env, form, frame } = await setup();

    const res = await app.request(
      '/api/app/photos',
      { method: 'POST', headers: { cookie: frame.cookie, Origin: PAGE_ORIGIN }, body: form([{ name: 'a.jpg', bytes: LANDSCAPE }]) },
      env,
    );

    expect(res.status).toBe(401);
  });

  it('takes the picture back out of the bucket when the row cannot be saved', async () => {
    const ctx = await setup();
    const failing = new Proxy(ctx.db, {
      get: (target, prop) =>
        prop === 'prepare'
          ? (sql: string) => {
              if (sql.includes('INSERT INTO photos')) throw new Error('D1 is down');
              return target.prepare(sql);
            }
          : Reflect.get(target, prop),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await ctx.app.request(
      '/api/app/photos',
      { method: 'POST', headers: await access.headers(), body: ctx.form([{ name: 'a.jpg', bytes: LANDSCAPE }]) },
      { ...ctx.env, DB: failing },
    );

    expect(res.status).toBe(500);
    expect(log).toHaveBeenCalled();
    expect(ctx.r2.objects.size).toBe(0);
    expect(await photoRows(ctx.db)).toEqual([]);
  });
});

// ---- GET /api/app/photos, and the picture behind each ----

describe('GET /api/app/photos', () => {
  it('lists the photos newest first, in camelCase, with hidden as a boolean and no bucket key', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'old', { addedAt: iso(T0 - 3 * DAY), width: 800, height: 600, bytes: 5000 });
    await addPhoto(ctx, 'mail', { addedAt: iso(T0 - HOUR), source: 'email', sender: 'sam@example.com' });
    await addPhoto(ctx, 'hid', { addedAt: iso(T0 - 2 * HOUR), hidden: 1, source: 'demo' });

    const res = await ctx.asPhone('/api/app/photos');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      photos: [
        { id: 'mail', source: 'email', sender: 'sam@example.com', width: 1280, height: 800, bytes: LANDSCAPE.byteLength, addedAt: iso(T0 - HOUR), hidden: false },
        { id: 'hid', source: 'demo', sender: null, width: 1280, height: 800, bytes: LANDSCAPE.byteLength, addedAt: iso(T0 - 2 * HOUR), hidden: true },
        { id: 'old', source: 'upload', sender: null, width: 800, height: 600, bytes: 5000, addedAt: iso(T0 - 3 * DAY), hidden: false },
      ],
    });
  });

  it('is an empty list when there are no photos', async () => {
    const { asPhone } = await setup();

    expect(await (await asPhone('/api/app/photos')).json()).toEqual({ photos: [] });
  });

  it('needs Access', async () => {
    const { app, env, frame } = await setup();

    expect((await app.request('/api/app/photos', {}, env)).status).toBe(401);
    expect((await app.request('/api/app/photos', { headers: { cookie: frame.cookie } }, env)).status).toBe(401);
  });
});

describe('GET /api/app/photos/:id/file', () => {
  it('sends the picture, hidden ones too, so the phone can show the grid', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'shown', {}, PORTRAIT);
    await addPhoto(ctx, 'hid', { hidden: 1 }, LANDSCAPE);

    const shown = await ctx.asPhone('/api/app/photos/shown/file');
    const hidden = await ctx.asPhone('/api/app/photos/hid/file');

    expect(shown.status).toBe(200);
    expect(shown.headers.get('content-type')).toBe('image/jpeg');
    expect(shown.headers.get('x-content-type-options')).toBe('nosniff');
    // The phone's own browser may keep it for 5 minutes, and nothing shared may keep it at all.
    expect(shown.headers.get('cache-control')).toBe('private, max-age=300');
    expect(hidden.headers.get('cache-control')).toBe('private, max-age=300');
    expect(await bytesOf(shown)).toEqual(PORTRAIT);
    expect(hidden.status).toBe(200);
    expect(await bytesOf(hidden)).toEqual(LANDSCAPE);
  });

  it('is a 404 for an unknown or malformed id, without asking the bucket', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'real');

    for (const id of ['nope', '..%2F..%2Fsecret', 'a%20b', 'real.jpg', 'x'.repeat(65)]) {
      const res = await ctx.asPhone(`/api/app/photos/${id}/file`);
      expect(res.status, id).toBe(404);
    }
    expect(ctx.r2.gets).toEqual([]);
  });

  it('is a 404 when the row is there and the picture is not', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'lost', {}, false);

    expect((await ctx.asPhone('/api/app/photos/lost/file')).status).toBe(404);
  });

  it('needs Access', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'one');

    expect((await ctx.app.request('/api/app/photos/one/file', {}, ctx.env)).status).toBe(401);
    expect((await ctx.app.request('/api/app/photos/one/file', { headers: { cookie: ctx.frame.cookie } }, ctx.env)).status).toBe(401);
  });
});

// ---- PATCH /api/app/photos/:id ----

describe('PATCH /api/app/photos/:id', () => {
  it('hides a photo and brings it back', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'one');

    const hide = await ctx.patch('one', { hidden: true });
    expect(hide.status).toBe(200);
    expect(await hide.json()).toEqual({
      photo: { id: 'one', source: 'upload', sender: null, width: 1280, height: 800, bytes: LANDSCAPE.byteLength, addedAt: iso(T0 - 5 * DAY), hidden: true },
    });
    expect((await photoRows(ctx.db))[0]!.hidden).toBe(1);

    const show = await ctx.patch('one', { hidden: false });
    expect(((await show.json()) as { photo: { hidden: boolean } }).photo.hidden).toBe(false);
    expect((await photoRows(ctx.db))[0]!.hidden).toBe(0);
  });

  it('demo toggle flips source and refuses email photos', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'mine');
    await addPhoto(ctx, 'mail', { source: 'email', sender: 'sam@example.com' });
    const sourceOf = async (id: string) => (await photoRows(ctx.db)).find((r) => r.id === id)!.source;

    const on = await ctx.patch('mine', { demo: true });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { photo: { source: string } }).photo.source).toBe('demo');
    expect(await sourceOf('mine')).toBe('demo');

    expect((await ctx.patch('mine', { demo: true })).status).toBe(200); // already demo: nothing to do
    expect(await sourceOf('mine')).toBe('demo');

    const off = await ctx.patch('mine', { demo: false });
    expect(((await off.json()) as { photo: { source: string } }).photo.source).toBe('upload');
    expect(await sourceOf('mine')).toBe('upload');
    expect((await ctx.patch('mine', { demo: false })).status).toBe(200); // not demo: nothing to do
    expect(await sourceOf('mine')).toBe('upload');

    const refused = await ctx.patch('mail', { demo: true });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: expect.any(String) });
    expect(await sourceOf('mail')).toBe('email');

    // Saying an emailed photo is not demo is true already, so it is fine and changes nothing.
    expect((await ctx.patch('mail', { demo: false })).status).toBe(200);
    expect(await sourceOf('mail')).toBe('email');
  });

  it('changes nothing at all when one half of the request is refused', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'mail', { source: 'email', sender: 'sam@example.com' });

    expect((await ctx.patch('mail', { hidden: true, demo: true })).status).toBe(409);

    const [row] = await photoRows(ctx.db);
    expect([row!.hidden, row!.source]).toEqual([0, 'email']);
  });

  it('can hide and mark as demo in one request', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'one');

    await ctx.patch('one', { hidden: true, demo: true });

    const [row] = await photoRows(ctx.db);
    expect([row!.hidden, row!.source]).toEqual([1, 'demo']);
  });

  it('leaves what it was not asked about alone', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'shown-demo', { source: 'demo', hidden: 0 });
    await addPhoto(ctx, 'hidden-demo', { source: 'demo', hidden: 1 });
    const row = async (id: string) => (await photoRows(ctx.db)).find((r) => r.id === id)!;

    await ctx.patch('shown-demo', { hidden: true });
    expect(await row('shown-demo')).toMatchObject({ hidden: 1, source: 'demo' });

    await ctx.patch('hidden-demo', { demo: false });
    expect(await row('hidden-demo')).toMatchObject({ hidden: 1, source: 'upload' });

    await ctx.patch('hidden-demo', { hidden: false });
    expect(await row('hidden-demo')).toMatchObject({ hidden: 0, source: 'upload' });
  });

  it.each<[string, unknown]>([
    ['an empty object', {}],
    ['hidden as a string', { hidden: 'yes' }],
    ['hidden as a number', { hidden: 1 }],
    ['demo as null', { demo: null }],
    ['demo as a string', { demo: 'true' }],
    ['a field it does not take', { source: 'demo' }],
    ['a field it does not take, whatever its value', { locked: true }],
    ['a field it does not take, beside a good one', { hidden: true, locked: true }],
    ['an array', [{ hidden: true }]],
    ['null', null],
    ['a string', '"hidden"'],
    ['text that is not JSON', '{hidden: true'],
    ['no body', ''],
  ])('is a 400 for %s', async (_what, body) => {
    const ctx = await setup();
    await addPhoto(ctx, 'one');
    const before = await photoRows(ctx.db);

    const res = await ctx.patch('one', body);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(await photoRows(ctx.db)).toEqual(before);
  });

  it('is a 404 for an unknown or malformed id', async () => {
    const ctx = await setup();

    for (const id of ['nope', '..%2Fx', 'x'.repeat(65)]) {
      expect((await ctx.patch(id, { hidden: true })).status, id).toBe(404);
    }
  });

  it('needs Access', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'one');

    const res = await ctx.app.request(
      '/api/app/photos/one',
      { method: 'PATCH', headers: { 'content-type': 'application/json', Origin: PAGE_ORIGIN }, body: '{"hidden":true}' },
      ctx.env,
    );

    expect(res.status).toBe(401);
    expect((await photoRows(ctx.db))[0]!.hidden).toBe(0);
  });
});

// ---- DELETE /api/app/photos/:id ----

describe('DELETE /api/app/photos/:id', () => {
  it('removes the picture and the row', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'gone');
    await addPhoto(ctx, 'kept');

    const res = await ctx.asPhone('/api/app/photos/gone', { method: 'DELETE' });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect((await photoRows(ctx.db)).map((r) => r.id)).toEqual(['kept']);
    expect([...ctx.r2.objects.keys()]).toEqual(['photos/kept.jpg']);
    expect((await ctx.asPhone('/api/app/photos/gone', { method: 'DELETE' })).status).toBe(404);
  });

  it('is a 404 for an unknown or malformed id', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'kept');

    for (const id of ['nope', '..%2Fx']) {
      expect((await ctx.asPhone(`/api/app/photos/${id}`, { method: 'DELETE' })).status, id).toBe(404);
    }
    expect(await photoRows(ctx.db)).toHaveLength(1);
  });

  it('keeps the row when the bucket cannot delete, so the delete can be tried again', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'stuck');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    ctx.r2.failDeletes(true);

    const failed = await ctx.asPhone('/api/app/photos/stuck', { method: 'DELETE' });

    expect(failed.status).toBe(500);
    expect(log).toHaveBeenCalled();
    expect(await photoRows(ctx.db)).toHaveLength(1);
    expect(ctx.r2.objects.size).toBe(1);

    ctx.r2.failDeletes(false);
    expect((await ctx.asPhone('/api/app/photos/stuck', { method: 'DELETE' })).status).toBe(200);
    expect(await photoRows(ctx.db)).toEqual([]);
    expect(ctx.r2.objects.size).toBe(0);
  });

  it('deletes by the bucket key the row holds, not one made from the id', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'odd', { r2Key: 'photos/some-other-name.jpg' });

    await ctx.asPhone('/api/app/photos/odd', { method: 'DELETE' });

    expect(ctx.r2.objects.size).toBe(0);
  });

  it('needs Access', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'one');

    expect((await ctx.app.request('/api/app/photos/one', { method: 'DELETE', headers: { Origin: PAGE_ORIGIN } }, ctx.env)).status).toBe(401);
    expect(await photoRows(ctx.db)).toHaveLength(1);
  });
});

// ---- GET /api/app/photo-ingest-log ----

describe('GET /api/app/photo-ingest-log', () => {
  const addEntry = (db: D1Database, i: number, at: string, over: { sender?: string | null; detail?: string | null } = {}) =>
    db
      .prepare('INSERT INTO photo_ingest_log (id, at, source, sender, outcome, detail) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(i, at, 'email', over.sender ?? null, i % 2 ? 'accepted' : 'rejected', over.detail ?? null)
      .run();

  it('returns the latest 100 entries, newest first, in camelCase', async () => {
    const { db, asPhone } = await setup();
    for (let i = 1; i <= 120; i++) await addEntry(db, i, iso(T0 - (121 - i) * 60_000), { sender: 'sam@example.com', detail: `note ${i}` });

    const res = await asPhone('/api/app/photo-ingest-log');

    expect(res.status).toBe(200);
    const { entries } = (await res.json()) as { entries: PhotoIngestLogRow[] };
    expect(entries).toHaveLength(100);
    expect(entries[0]).toEqual({ id: 120, at: iso(T0 - 60_000), source: 'email', sender: 'sam@example.com', outcome: 'rejected', detail: 'note 120' });
    expect(entries[99]!.id).toBe(21);
    expect(entries.map((e) => e.id)).toEqual(Array.from({ length: 100 }, (_, i) => 120 - i));
  });

  it('puts later entries first when two share a time, and reads null fields as null', async () => {
    const { db, asPhone } = await setup();
    await addEntry(db, 1, iso(T0));
    await addEntry(db, 2, iso(T0));

    const { entries } = (await (await asPhone('/api/app/photo-ingest-log')).json()) as { entries: PhotoIngestLogRow[] };

    expect(entries.map((e) => e.id)).toEqual([2, 1]);
    expect(entries[0]).toMatchObject({ sender: null, detail: null });
  });

  it('is empty when nothing has been ingested, and needs Access', async () => {
    const { asPhone, app, env } = await setup();

    expect(await (await asPhone('/api/app/photo-ingest-log')).json()).toEqual({ entries: [] });
    expect((await app.request('/api/app/photo-ingest-log', {}, env)).status).toBe(401);
  });
});

// ---- GET /api/display/photos/:id ----

describe('GET /api/display/photos/:id', () => {
  it('display photo route requires a device cookie', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'one');
    const revoked = await addDevice(ctx.db, { revokedAt: iso(T0 - HOUR) });

    const none = await ctx.asFrame('/api/display/photos/one', null);
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual({ error: 'unpaired' });
    expect((await ctx.asFrame('/api/display/photos/one', 'hb_device=not-a-real-token')).status).toBe(401);
    expect((await ctx.asFrame('/api/display/photos/one', revoked.cookie)).status).toBe(401);
    // The phone's Access login is not the frame's credential.
    expect((await ctx.app.request('/api/display/photos/one', { headers: await access.headers() }, ctx.env)).status).toBe(401);
    expect(ctx.r2.gets).toEqual([]);

    expect((await ctx.asFrame('/api/display/photos/one')).status).toBe(200);
  });

  it('streams the picture, and tells the HTTP cache to keep nothing (the service worker is the frame\'s cache)', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'one', {}, PORTRAIT);

    const res = await ctx.asFrame('/api/display/photos/one');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await bytesOf(res)).toEqual(PORTRAIT);
    expect(ctx.r2.gets).toEqual(['photos/one.jpg']);
  });

  it('asks the bucket for the key the row holds, not one made from the id', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'odd', { r2Key: 'photos/some-other-name.jpg' }, PORTRAIT);

    const res = await ctx.asFrame('/api/display/photos/odd');

    expect(await bytesOf(res)).toEqual(PORTRAIT);
  });

  it('is a 404 for a hidden photo', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'hid', { hidden: 1 });

    expect((await ctx.asFrame('/api/display/photos/hid')).status).toBe(404);
    expect(ctx.r2.gets).toEqual([]);

    await ctx.patch('hid', { hidden: false });
    expect((await ctx.asFrame('/api/display/photos/hid')).status).toBe(200);
  });

  it('is a 404 for an unknown or malformed id, without asking the bucket', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'real');

    for (const id of ['nope', '..%2F..%2Fsecret', 'a%20b', 'real.jpg', 'real%00', 'x'.repeat(65)]) {
      const res = await ctx.asFrame(`/api/display/photos/${id}`);
      expect(res.status, id).toBe(404);
      expect(await res.json()).toEqual({ error: expect.any(String) });
    }
    expect(ctx.r2.gets).toEqual([]);
  });

  it('is a 404 when the row is there and the picture is not', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'lost', {}, false);

    expect((await ctx.asFrame('/api/display/photos/lost')).status).toBe(404);
  });

  it('does not reach a photo whose id is not of the plain shape, however it got into the table', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'has.dot');
    await addPhoto(ctx, 'fine');

    expect((await ctx.asFrame('/api/display/photos/has.dot')).status).toBe(404);
    expect((await ctx.asPhone('/api/app/photos/has.dot/file')).status).toBe(404);
    expect((await ctx.patch('has.dot', { hidden: true })).status).toBe(404);
    expect((await ctx.asPhone('/api/app/photos/has.dot', { method: 'DELETE' })).status).toBe(404);
    expect(ctx.r2.gets).toEqual([]);
    expect((await ctx.asFrame('/api/display/photos/fine')).status).toBe(200);
  });

  it('keeps sending the device cookie along, as every display route does', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'one');

    const res = await ctx.asFrame('/api/display/photos/one');

    expect(res.headers.get('set-cookie')).toContain(ctx.frame.token);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
  });
});

// ---- the playlist in the display state ----

describe('the playlist the frame is sent', () => {
  it('leads with the last 24 hours, then the shuffled rest, and leaves hidden photos out', async () => {
    const ctx = await setup();
    const rows: PhotoRow[] = [];
    rows.push(await addPhoto(ctx, 'hour', { addedAt: iso(T0 - HOUR) }));
    rows.push(await addPhoto(ctx, 'mail', { addedAt: iso(T0 - 2 * HOUR), source: 'email', sender: 'grandma.pat@example.com' }));
    rows.push(await addPhoto(ctx, 'hid-new', { addedAt: iso(T0 - 3 * HOUR), hidden: 1 }));
    rows.push(await addPhoto(ctx, 'hid-old', { addedAt: iso(T0 - 9 * DAY), hidden: 1 }));
    for (let i = 0; i < 12; i++) rows.push(await addPhoto(ctx, `old${String(i).padStart(2, '0')}`, { addedAt: iso(T0 - (2 + i) * DAY) }));

    const { photos } = await ctx.state();

    expect(photos.slice(0, 2).map((p) => p.id)).toEqual(['hour', 'mail']);
    expect(photos.map((p) => p.id)).not.toContain('hid-new');
    expect(photos.map((p) => p.id)).not.toContain('hid-old');
    expect(photos).toHaveLength(14);
    expect(photos).toEqual(buildPlaylist(rows, T0, 200, 'America/Los_Angeles'));
    expect(photos[0]).toEqual({ id: 'hour', url: '/api/display/photos/hour', caption: null, width: 1280, height: 800 });
    expect(photos[1]!.caption).toBe('grandma.pat');
  });

  it('never puts an email address in the state', async () => {
    const ctx = await setup();
    await addPhoto(ctx, 'mail', { source: 'email', sender: 'grandma.pat@example.com' });

    const text = JSON.stringify((await ctx.state()).photos);

    expect(text).toContain('grandma.pat');
    expect(text).not.toContain('example.com');
    expect(text).not.toContain('@');
  });

  it('keeps its order, and so its ETag, through the day, and changes both when the local day does', async () => {
    const ctx = await setup();
    for (let i = 0; i < 15; i++) await addPhoto(ctx, `old${String(i).padStart(2, '0')}`, { addedAt: iso(T0 - (3 + i) * DAY) });
    const poll = async () => {
      const res = await ctx.asFrame('/api/display/state');
      return { etag: res.headers.get('etag'), photos: ((await res.json()) as DisplayState).photos.map((p) => p.id) };
    };

    const morning = await poll();
    vi.setSystemTime(T0 + 3 * HOUR); // 17:10 on the same local day
    const evening = await poll();
    vi.setSystemTime(Date.UTC(2026, 9, 23, 7, 5)); // 00:05 the next local day
    const nextDay = await poll();

    expect(evening).toEqual(morning);
    expect(nextDay.photos).not.toEqual(morning.photos);
    expect(nextDay.etag).not.toBe(morning.etag);
  });

  it('reads the day in the time zone of the settings', async () => {
    const ctx = await setup();
    for (let i = 0; i < 15; i++) await addPhoto(ctx, `old${String(i).padStart(2, '0')}`, { addedAt: iso(T0 - (3 + i) * DAY) });
    const before = (await ctx.state()).photos.map((p) => p.id);

    await ctx.db.prepare("INSERT INTO settings (key, value) VALUES ('timezone', '\"Pacific/Auckland\"')").run();

    // It is already the 23rd in Auckland, so a different day's order.
    expect((await ctx.state()).photos.map((p) => p.id)).not.toEqual(before);
  });

  it('draws on the newest 400 photos at most', async () => {
    const ctx = await setup();
    await ctx.db.batch(
      Array.from({ length: MAX_CANDIDATES + 5 }, (_, i) =>
        ctx.db
          .prepare('INSERT INTO photos (id, r2_key, source, width, height, bytes, added_at) VALUES (?, ?, ?, 1280, 800, 1, ?)')
          .bind(`m${String(i).padStart(4, '0')}`, `photos/m${i}.jpg`, 'upload', iso(T0 - 2 * DAY - i * 60_000)),
      ),
    );
    const never = new Set(['m0400', 'm0401', 'm0402', 'm0403', 'm0404']); // the five oldest

    for (let day = 0; day < 4; day++) {
      vi.setSystemTime(T0 + day * DAY);
      const { photos } = await ctx.state();
      expect(photos).toHaveLength(200);
      expect(photos.some((p) => never.has(p.id))).toBe(false);
    }
  });

  it('in Filming mode holds only demo photos, however many family ones are newer', async () => {
    const ctx = await setup();
    // More family photos than the playlist reads, all newer than the two demo ones.
    await ctx.db.batch(
      Array.from({ length: MAX_CANDIDATES + 5 }, (_, i) =>
        ctx.db
          .prepare('INSERT INTO photos (id, r2_key, source, sender, width, height, bytes, added_at) VALUES (?, ?, ?, ?, 1280, 800, 1, ?)')
          .bind(`fam${i}`, `photos/fam${i}.jpg`, i % 2 ? 'email' : 'upload', i % 2 ? 'sam@example.com' : null, iso(T0 - HOUR - i * 60_000)),
      ),
    );
    await addPhoto(ctx, 'demo-a', { source: 'demo', addedAt: iso(T0 - 40 * DAY) });
    await addPhoto(ctx, 'demo-b', { source: 'demo', addedAt: iso(T0 - 50 * DAY) });
    await ctx.db.prepare("INSERT INTO settings (key, value) VALUES ('filmingUntil', ?)").bind(JSON.stringify(iso(T0 + HOUR))).run();

    const { photos } = await ctx.state();

    expect(photos.map((p) => p.id).sort()).toEqual(['demo-a', 'demo-b']);
    expect(photos.every((p) => p.caption === null)).toBe(true);
  });
});
