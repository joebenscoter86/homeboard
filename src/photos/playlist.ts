// The order the frame shows its photos in, for the display state. A pure function of the rows, the
// clock and the time zone, with no I/O and no `Math.random`, so the same inputs always give the same
// list: the display state's ETag holds, and the slideshow does not reshuffle on every poll.
import type { PhotoRow } from '../db/rows';
import { DEFAULT_SETTINGS } from '../db/settings';
import type { PhotoRef } from '../shared/types';
import { localDate } from '../time/tz';

const DAY_MS = 86_400_000;

/**
 * The photos for the frame to cycle through:
 * - hidden photos are left out;
 * - photos added in the last 24 hours come first, newest first;
 * - the rest follow in an order shuffled by the local date in `tz`, so it is the same all day and
 *   different tomorrow;
 * - at most `max` in all.
 *
 * Each older photo sorts on a number made from the date and its own id, rather than the whole list
 * being shuffled, so the order does not depend on the order the rows came in, and hiding, deleting
 * or adding a photo moves only that photo: the slideshow does not jump when someone hides one.
 */
export function buildPlaylist(photos: PhotoRow[], nowMs: number, max = 200, tz = DEFAULT_SETTINGS.timezone): PhotoRef[] {
  const since = nowMs - DAY_MS;
  const recent: { photo: PhotoRow; ms: number }[] = [];
  const older: PhotoRow[] = [];
  for (const photo of photos) {
    if (photo.hidden !== 0) continue;
    const ms = Date.parse(photo.addedAt);
    if (ms >= since) recent.push({ photo, ms });
    else older.push(photo); // includes an added time that cannot be read (NaN)
  }

  recent.sort((a, b) => b.ms - a.ms || compare(a.photo.id, b.photo.id));
  const day = localDate(nowMs, tz);
  const shuffled = older
    .map((photo) => ({ photo, key: mulberry32(fnv1a(`${day}|${photo.id}`))() }))
    .sort((a, b) => a.key - b.key || compare(a.photo.id, b.photo.id));

  return [...recent.map((r) => r.photo), ...shuffled.map((s) => s.photo)].slice(0, max).map(toRef);
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function toRef(photo: PhotoRow): PhotoRef {
  return { id: photo.id, url: `/api/display/photos/${photo.id}`, caption: captionFor(photo), width: photo.width, height: photo.height };
}

/** The sender's address up to the `@` for an emailed photo, so Grandma's photo is "grandma.pat"; never the whole address. */
function captionFor({ source, sender }: PhotoRow): string | null {
  if (source !== 'email' || !sender) return null;
  const at = sender.lastIndexOf('@');
  return at > 0 ? sender.slice(0, at) : null;
}

/** FNV-1a: a 32-bit hash of `text`, to seed the generator. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32: a small seeded generator. Its first output mixes the seed well, which is all the sort key needs. Range [0, 1). */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
