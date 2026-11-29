import { describe, expect, it } from 'vitest';
import type { PhotoRef } from '@shared/types';
import { advance, failed, loaded, start, sync, type Slideshow } from '../../web/display/logic/slideshow';

const photo = (id: string): PhotoRef => ({ id, url: `/api/display/photos/${id}`, caption: null, width: 1280, height: 800 });
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(photo) as [PhotoRef, PhotoRef, PhotoRef, PhotoRef];

/** The id each slot holds, and which one shows: what the screen would draw. */
const shape = (s: Slideshow) => ({ slots: s.slots.map((p) => p?.id ?? null), front: s.front, pending: s.pending });

describe('slideshow', () => {
  it('starts on the first photo, with nothing waiting', () => {
    expect(shape(start([a, b, c]))).toEqual({ slots: ['a', null], front: 0, pending: null });
    expect(shape(start([]))).toEqual({ slots: [null, null], front: 0, pending: null });
  });

  it('puts the next photo in the other slot, and shows it once it has loaded', () => {
    const waiting = advance(start([a, b, c]), [a, b, c]);
    expect(shape(waiting)).toEqual({ slots: ['a', 'b'], front: 0, pending: 1 });

    const shown = loaded(waiting, 1);
    expect(shape(shown)).toEqual({ slots: ['a', 'b'], front: 1, pending: null });

    // The next one goes back into the slot that has just faded out.
    expect(shape(advance(shown, [a, b, c]))).toEqual({ slots: ['c', 'b'], front: 1, pending: 0 });
  });

  it('goes round to the first after the last', () => {
    let s = start([a, b, c]);
    for (const id of ['b', 'c', 'a', 'b']) {
      s = advance(s, [a, b, c]);
      s = loaded(s, s.pending!);
      expect(s.slots[s.front]?.id).toBe(id);
    }
  });

  it('swaps at once to a photo the other image already holds, since it would never load again', () => {
    let s = loaded(advance(start([a, b]), [a, b]), 1);
    expect(shape(s)).toEqual({ slots: ['a', 'b'], front: 1, pending: null });

    s = advance(s, [a, b]);
    expect(shape(s)).toEqual({ slots: ['a', 'b'], front: 0, pending: null });
    s = advance(s, [a, b]);
    expect(shape(s)).toEqual({ slots: ['a', 'b'], front: 1, pending: null });
  });

  it('has nothing to do with one photo, and shows none with no photos', () => {
    const one = start([a]);
    expect(advance(one, [a])).toBe(one);
    const none = start([]);
    expect(advance(none, [])).toBe(none);
  });

  it('skips a photo that fails to load, and shows the one after it', () => {
    const waiting = advance(start([a, b, c]), [a, b, c]);
    const skipped = failed(waiting, 1, [a, b, c]);
    expect(shape(skipped)).toEqual({ slots: ['a', 'c'], front: 0, pending: 1 });
    expect(shape(loaded(skipped, 1))).toEqual({ slots: ['a', 'c'], front: 1, pending: null });
  });

  it('gives up for now when every other photo has failed, and keeps the one on screen', () => {
    let s = advance(start([a, b, c]), [a, b, c]);
    s = failed(s, 1, [a, b, c]); // b fails, c is tried
    s = failed(s, 1, [a, b, c]); // c fails, nothing is left
    expect(shape(s)).toEqual({ slots: ['a', null], front: 0, pending: null });
    // The next tick starts over from the beginning of the list.
    expect(shape(advance(s, [a, b, c]))).toEqual({ slots: ['a', 'b'], front: 0, pending: 1 });
  });

  it('replaces the photo on screen when that is the one that fails', () => {
    const s = failed(start([a, b, c]), 0, [a, b, c]);
    expect(shape(s)).toEqual({ slots: [null, 'b'], front: 0, pending: 1 });
    expect(shape(loaded(s, 1))).toEqual({ slots: [null, 'b'], front: 1, pending: null });
  });

  it('is not about to show a photo that fails when it is the only one', () => {
    expect(shape(failed(start([a]), 0, [a]))).toEqual({ slots: [null, null], front: 0, pending: null });
  });

  it('keeps waiting for a slow photo, but gives up on it at the next tick', () => {
    const waiting = advance(start([a, b, c]), [a, b, c]);
    expect(shape(advance(waiting, [a, b, c]))).toEqual({ slots: ['a', 'c'], front: 0, pending: 1 });
  });

  it('ignores a load or an error that is not about the slot being waited for', () => {
    const s = start([a, b]);
    expect(loaded(s, 0)).toBe(s);
    expect(loaded(s, 1)).toBe(s);
    expect(failed(s, 1, [a, b])).toBe(s);
  });

  describe('when the playlist changes under it', () => {
    it('carries on from where the photo on screen now is, instead of starting again', () => {
      let s = advance(start([a, b, c, d]), [a, b, c, d]);
      s = loaded(s, 1); // showing b
      // A new state puts the list in another order (b is third); c follows b no more.
      const reshuffled = [d, a, b, c];
      expect(sync(s, reshuffled)).toBe(s);
      expect(shape(advance(s, reshuffled))).toEqual({ slots: ['c', 'b'], front: 1, pending: 0 });
    });

    it('does not interrupt the photo on screen when a new one is added', () => {
      const s = loaded(advance(start([a, b]), [a, b]), 1);
      expect(sync(s, [c, a, b])).toBe(s);
    });

    it('takes the photo on screen off at once when it has left the list, and moves on', () => {
      const s = loaded(advance(start([a, b, c]), [a, b, c]), 1); // showing b
      // b is gone. Where it was is not known any more, so it goes on from the top of the list, to a,
      // which the other image still holds and so shows at once; b is not in any image.
      expect(shape(sync(s, [a, c]))).toEqual({ slots: ['a', null], front: 0, pending: null });
      // Were a not there, c has to load, and nothing shows until it has.
      expect(shape(sync(s, [c, d]))).toEqual({ slots: ['c', null], front: 1, pending: 0 });
    });

    it('takes a delisted photo out of the image that is fading out too', () => {
      const s = loaded(advance(start([a, b, c]), [a, b, c]), 1); // a is behind, b in front
      expect(shape(sync(s, [b, c]))).toEqual({ slots: [null, 'b'], front: 1, pending: null });
    });

    it('takes every photo off when the whole playlist is replaced (Filming mode), and starts the new first one', () => {
      const s = loaded(advance(start([a, b]), [a, b]), 1);
      expect(shape(sync(s, [c, d]))).toEqual({ slots: ['c', null], front: 1, pending: 0 });
    });

    it('shows nothing, and waits for the next playlist, when it is empty', () => {
      const s = loaded(advance(start([a, b]), [a, b]), 1);
      expect(shape(sync(s, []))).toEqual({ slots: [null, null], front: 1, pending: null });
    });

    it('tries to show something when it had nothing and photos arrive', () => {
      const s = start([]);
      expect(shape(sync(s, [a, b]))).toEqual({ slots: [null, 'a'], front: 0, pending: 1 });
    });

    it('picks up again when every photo had failed and a new list arrives', () => {
      let s = failed(advance(start([a, b]), [a, b]), 1, [a, b]); // b fails; only a is left, on screen
      s = failed(s, 0, [a, b]); // then a fails too
      expect(shape(s)).toEqual({ slots: [null, null], front: 0, pending: null });
      expect(shape(sync(s, [c, d]))).toEqual({ slots: [null, 'c'], front: 0, pending: 1 });
    });
  });
});
