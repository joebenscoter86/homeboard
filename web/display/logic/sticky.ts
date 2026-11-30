// How a sticky note looks: its paper and tilt come from a hash of the note id (so the same note
// looks the same on every screen and every reload), and its text steps down in size to fit.

/** FNV-1a over UTF-16 code units; stable and spreads short ids well. */
function hash(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export interface StickyLook {
  paper: 0 | 1 | 2 | 3;
  /** Degrees, in [-4, 4]. */
  tiltDeg: number;
}

export function stickyLook(id: string): StickyLook {
  const h = hash(id);
  const paper = (h % 4) as StickyLook['paper'];
  // 801 steps of 0.01 degree across [-4, 4].
  const tiltDeg = ((h >>> 8) % 801) / 100 - 4;
  return { paper, tiltDeg };
}

export type TextSizeClass = 'sticky-l' | 'sticky-m' | 'sticky-s';

/** By code point, so an emoji counts once. Sized so 140 characters fit the board's paper. */
export function textSizeClass(text: string): TextSizeClass {
  let length = 0;
  for (const _ of text) length++;
  if (length <= 40) return 'sticky-l';
  if (length <= 90) return 'sticky-m';
  return 'sticky-s';
}
