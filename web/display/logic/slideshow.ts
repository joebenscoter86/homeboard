// The photo slideshow's bookkeeping. Two `<img>` elements are stacked and crossfade: one shows (the
// front) while the other loads the next photo, and when that has loaded the two swap. This holds
// which photo is in which, and the rules around it: a photo that fails to load is skipped, a playlist
// that changes under it does not restart it, and the one on screen is never replaced by itself.
// Pure, so those rules are tested without images; views/Board.tsx draws it.
import type { PhotoRef } from '@shared/types';

export interface Slideshow {
  /** The photo each of the two images holds. A slot that is null shows nothing. */
  slots: readonly [PhotoRef | null, PhotoRef | null];
  /** The slot that is on screen. */
  front: 0 | 1;
  /** The slot that is loading the next photo and takes over when it has, or null. */
  pending: 0 | 1 | null;
  /** What failed to load since the last time the slideshow chose a photo by itself, so a run of failures ends. */
  failed: readonly string[];
}

const other = (slot: 0 | 1): 0 | 1 => (slot === 0 ? 1 : 0);

const withSlot = (slots: Slideshow['slots'], slot: 0 | 1, photo: PhotoRef | null): Slideshow['slots'] =>
  slot === 0 ? [photo, slots[1]] : [slots[0], photo];

/** The first photo, on screen, with nothing waiting. */
export function start(photos: readonly PhotoRef[]): Slideshow {
  return { slots: [photos[0] ?? null, null], front: 0, pending: null, failed: [] };
}

/**
 * The photo after `afterId` in the playlist, going round to the top, that is not in `exclude`. When
 * `afterId` is not in the playlist (or is null) it is the first one that is allowed.
 */
function nextAfter(photos: readonly PhotoRef[], afterId: string | null, exclude: ReadonlySet<string>): PhotoRef | null {
  const count = photos.length;
  const at = afterId === null ? -1 : photos.findIndex((photo) => photo.id === afterId);
  for (let step = 1; step <= count; step++) {
    const photo = photos[(at + step + count) % count]!;
    if (!exclude.has(photo.id)) return photo;
  }
  return null;
}

/**
 * Starts the next photo after `afterId` loading in the back slot, if there is one that is neither
 * failed nor on screen. If the back slot already holds it (with two photos, each is in one image
 * for good), it has loaded: an image does not load again for the same address, so waiting for it
 * would never end, and it takes over at once.
 */
function loadNext(s: Slideshow, photos: readonly PhotoRef[], afterId: string | null): Slideshow {
  const onScreen = s.slots[s.front]?.id;
  const exclude = new Set(s.failed);
  if (onScreen !== undefined) exclude.add(onScreen);
  const next = nextAfter(photos, afterId, exclude);
  if (next === null) return { ...s, pending: null };
  const back = other(s.front);
  if (s.slots[back]?.id === next.id) return { ...s, front: back, pending: null, failed: [] };
  return { ...s, slots: withSlot(s.slots, back, next), pending: back };
}

/**
 * Time for the next photo (every 30 s). If the last one is still loading, it has had its time, so it
 * counts as failed and the one after it is tried. With nothing else to show, nothing changes.
 */
export function advance(s: Slideshow, photos: readonly PhotoRef[]): Slideshow {
  if (s.pending !== null) return failed(s, s.pending, photos);
  const next = loadNext({ ...s, failed: [] }, photos, s.slots[s.front]?.id ?? null);
  return next.pending === null && next.front === s.front ? s : next;
}

/** The image in `slot` has loaded: if it was the one waited for, it is now the one on screen. */
export function loaded(s: Slideshow, slot: 0 | 1): Slideshow {
  return slot === s.pending ? { ...s, front: slot, pending: null, failed: [] } : s;
}

/**
 * The image in `slot` could not be loaded. A photo that was only waiting is dropped and the next is
 * tried. One that is on screen is taken off it (an empty image is better than a broken one) and the
 * next is tried, unless one is already on its way. When no photo is left to try, the slideshow waits
 * for the next time, which starts again.
 */
export function failed(s: Slideshow, slot: 0 | 1, photos: readonly PhotoRef[]): Slideshow {
  const photo = s.slots[slot];
  if (!photo || (slot !== s.pending && slot !== s.front)) return s;
  const next: Slideshow = { ...s, slots: withSlot(s.slots, slot, null), failed: [...s.failed, photo.id] };
  if (slot === s.front && s.pending !== null) return next; // the one on its way takes over when it is there
  return loadNext({ ...next, pending: null }, photos, photo.id);
}

/**
 * The playlist is new (a poll brought a state with a different one). A photo that has left it is
 * taken off at once, wherever it is: on screen, fading out, or loading. It was hidden on the phone,
 * or Filming mode has replaced the family's photos, and it must not stay up until its successor has
 * loaded (which may be never). The screen then shows nothing, or the other image's photo if that is
 * the next, until the next one has loaded.
 *
 * A photo that stays is not disturbed, and the next is still the one after it in the new order, so
 * the slideshow carries on and does not start again. With nothing on screen and nothing on its way
 * it tries to find something to show. Unchanged when there is nothing to do, so the caller can tell.
 */
export function sync(s: Slideshow, photos: readonly PhotoRef[]): Slideshow {
  const listed = new Set(photos.map((photo) => photo.id));
  const kept = (photo: PhotoRef | null): PhotoRef | null => (photo && listed.has(photo.id) ? photo : null);
  const slots: Slideshow['slots'] = [kept(s.slots[0]), kept(s.slots[1])];
  const dropped = slots[0] !== s.slots[0] || slots[1] !== s.slots[1];
  const pendingLeft = s.pending !== null && slots[s.pending] === null;

  const next: Slideshow = dropped ? { ...s, slots, pending: pendingLeft ? null : s.pending } : s;
  if (next.pending !== null) return next;
  // Nothing on its way: if what was loading has left, or nothing is on screen, start the next.
  if (pendingLeft || (next.slots[next.front] === null && photos.length > 0)) {
    return loadNext({ ...next, failed: [] }, photos, next.slots[next.front]?.id ?? null);
  }
  return next;
}
