// Photos. The phone page (behind Access) uploads them, lists them, hides, deletes and marks them as
// demo; the frame (behind deviceAuth) fetches the pictures. Which photos the frame plays, and in what
// order, is buildPlaylist's job (photos/playlist.ts), used by the display state.
import { Hono, type Context } from 'hono';
import { fromDb, type PhotoIngestLogRow, type PhotoRow } from '../db/rows';
import type { AppEnv } from '../env';
import { checkPhoto } from '../photos/jpeg';
import { shortName, storePhoto } from '../photos/store';
import { readJson } from './input';

const INGEST_LOG_LIMIT = 100;

/** The phone page may keep a picture for 5 minutes, in its own browser only. */
const PHONE_PICTURE_CACHE = 'private, max-age=300';

/** Photo ids are UUIDs, but a seeded demo photo may have a plainer one; anything else is not a photo id. */
const PHOTO_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A photo as the phone page sees it. The bucket key stays on the server, and the flag is a boolean at this edge. */
type PhotoItem = Omit<PhotoRow, 'r2Key' | 'hidden'> & { hidden: boolean };

function photoItem({ r2Key: _r2Key, hidden, ...rest }: PhotoRow): PhotoItem {
  return { ...rest, hidden: hidden !== 0 };
}

async function findPhoto(db: D1Database, id: string): Promise<PhotoRow | null> {
  if (!PHOTO_ID.test(id)) return null;
  const raw = await db.prepare('SELECT * FROM photos WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return raw ? fromDb<PhotoRow>(raw) : null;
}

/**
 * The picture from the bucket. `cacheControl` says who may keep it: the phone page's own browser
 * for a few minutes, and nobody for the frame, whose service worker is its cache (and is pruned to
 * the photos still in the playlist), so a deleted or hidden photo is not left behind by an HTTP cache.
 */
async function sendPicture(c: Context<AppEnv>, r2Key: string, cacheControl: string): Promise<Response> {
  const object = await c.env.PHOTOS.get(r2Key);
  if (!object) return c.json({ error: 'unknown photo' }, 404);
  return c.body(object.body, 200, {
    'Content-Type': 'image/jpeg',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': cacheControl,
  });
}

/** `{ hidden?, demo? }` with at least one of them and nothing else, each a boolean; otherwise null. */
function parseChanges(body: unknown): { hidden?: boolean; demo?: boolean } | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const entries = Object.entries(body);
  if (entries.length === 0) return null;
  const changes: { hidden?: boolean; demo?: boolean } = {};
  for (const [key, value] of entries) {
    if ((key !== 'hidden' && key !== 'demo') || typeof value !== 'boolean') return null;
    changes[key] = value;
  }
  return changes;
}

// ---- the phone page: mounted at /api/app, behind Access ----

export const appPhotosRoutes = new Hono<AppEnv>();

/**
 * Every file in the `file` fields of a multipart body is checked by its bytes (see `checkPhoto`) and
 * stored if it passes. `201 { added, rejected: [{ name, reason }] }`, where `name` is the client's
 * file name cut to 100 characters. The status is 201 even if every file was refused: the request
 * was fine, and `rejected` says what became of each file. 400 for a body that is not multipart or
 * has no `file` field at all.
 */
appPhotosRoutes.post('/photos', async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'expected a multipart/form-data upload' }, 400);
  const files = form.getAll('file');
  if (files.length === 0) return c.json({ error: 'expected one or more files in the "file" field' }, 400);

  let added = 0;
  const rejected: { name: string; reason: string }[] = [];
  for (const file of files) {
    if (typeof file === 'string') {
      rejected.push({ name: '', reason: 'not a JPEG' });
      continue;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const check = checkPhoto(bytes);
    if (!check.ok) {
      rejected.push({ name: shortName(file.name), reason: check.reason });
      continue;
    }
    await storePhoto(c.env.DB, c.env.PHOTOS, { bytes, width: check.width, height: check.height }, { source: 'upload', sender: null, at: new Date().toISOString() });
    added++;
  }
  return c.json({ added, rejected }, 201);
});

/** Every photo, hidden ones too, newest first. `sender` is here because this is behind Access. */
appPhotosRoutes.get('/photos', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM photos ORDER BY added_at DESC, id').all<Record<string, unknown>>();
  return c.json({ photos: results.map((raw) => photoItem(fromDb<PhotoRow>(raw))) });
});

/** The picture itself, hidden or not, for the phone page's grid. The frame has its own route. */
appPhotosRoutes.get('/photos/:id/file', async (c) => {
  const photo = await findPhoto(c.env.DB, c.req.param('id'));
  if (!photo) return c.json({ error: 'unknown photo' }, 404);
  return sendPicture(c, photo.r2Key, PHONE_PICTURE_CACHE);
});

/**
 * `{ hidden?: boolean, demo?: boolean }`. `demo: true` makes an uploaded photo a demo one (the
 * only kind Filming mode shows) and `demo: false` makes it an ordinary upload again; an emailed
 * photo cannot become a demo one (409, and nothing in the request is applied). 400 for anything
 * else in the body, 404 for an unknown photo. Answers with the photo as it now is.
 */
appPhotosRoutes.patch('/photos/:id', async (c) => {
  const changes = parseChanges(await readJson(c));
  if (!changes) return c.json({ error: 'send hidden and/or demo, each true or false' }, 400);
  const photo = await findPhoto(c.env.DB, c.req.param('id'));
  if (!photo) return c.json({ error: 'unknown photo' }, 404);

  let source = photo.source;
  if (changes.demo === true) {
    if (source === 'email') return c.json({ error: 'a photo that came by email cannot be a demo photo' }, 409);
    source = 'demo';
  } else if (changes.demo === false && source === 'demo') {
    source = 'upload';
  }
  const hidden = changes.hidden === undefined ? photo.hidden : Number(changes.hidden);

  await c.env.DB.prepare('UPDATE photos SET hidden = ?, source = ? WHERE id = ?').bind(hidden, source, photo.id).run();
  return c.json({ photo: photoItem({ ...photo, hidden, source }) });
});

/** Deletes the picture, then the row, so a bucket failure leaves a row to try again from. */
appPhotosRoutes.delete('/photos/:id', async (c) => {
  const photo = await findPhoto(c.env.DB, c.req.param('id'));
  if (!photo) return c.json({ error: 'unknown photo' }, 404);
  await c.env.PHOTOS.delete(photo.r2Key);
  await c.env.DB.prepare('DELETE FROM photos WHERE id = ?').bind(photo.id).run();
  return c.json({ deleted: true });
});

/** The latest 100 attempts to add a photo by email, newest first. */
appPhotosRoutes.get('/photo-ingest-log', async (c) => {
  const { results } = await c.env.DB
    .prepare('SELECT * FROM photo_ingest_log ORDER BY at DESC, id DESC LIMIT ?')
    .bind(INGEST_LOG_LIMIT)
    .all<Record<string, unknown>>();
  return c.json({ entries: results.map((raw) => fromDb<PhotoIngestLogRow>(raw)) });
});

// ---- the frame: mounted at /api/display, behind deviceAuth ----

export const displayPhotosRoutes = new Hono<AppEnv>();

/** A photo the display state lists. 404 for an unknown or hidden one: a hidden photo is no longer the frame's to show. */
displayPhotosRoutes.get('/photos/:id', async (c) => {
  const photo = await findPhoto(c.env.DB, c.req.param('id'));
  if (!photo || photo.hidden !== 0) return c.json({ error: 'unknown photo' }, 404);
  return sendPicture(c, photo.r2Key, 'no-store');
});
