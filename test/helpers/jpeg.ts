// Helpers for the photo tests. The fixtures in test/fixtures are synthetic gradients, never a real
// photo; the awkward cases (too big, progressive, oversize) are made from them here rather than
// committed.
import { readFileSync } from 'node:fs';

type Bytes = Uint8Array<ArrayBuffer>;

export const fixture = (name: string): Bytes =>
  new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));

/** `bytes` with its first start-of-frame header rewritten. A header-only edit: the pixels are not touched. */
export function withFrame(bytes: Uint8Array, change: { marker?: number; width?: number; height?: number; precision?: number }): Bytes {
  const at = frameAt(bytes);
  const out = new Uint8Array(bytes);
  if (change.marker !== undefined) out[at + 1] = change.marker;
  if (change.precision !== undefined) out[at + 4] = change.precision;
  if (change.height !== undefined) out.set([change.height >> 8, change.height & 0xff], at + 5);
  if (change.width !== undefined) out.set([change.width >> 8, change.width & 0xff], at + 7);
  return out;
}

/** Where the first `FF C0|C1|C2 00 11 08` (a three-component frame header) starts. */
export function frameAt(bytes: Uint8Array): number {
  for (let i = 0; i + 5 < bytes.length; i++) {
    if (bytes[i] === 0xff && bytes[i + 1]! >= 0xc0 && bytes[i + 1]! <= 0xc2 && bytes[i + 2] === 0x00 && bytes[i + 3] === 0x11 && bytes[i + 4] === 0x08) return i;
  }
  throw new Error('no frame header in the fixture');
}

/** `bytes` followed by zeros up to `size` bytes in all. A decoder stops at the end-of-image marker, so it is still the same picture. */
export function padTo(bytes: Uint8Array, size: number): Bytes {
  const out = new Uint8Array(size);
  out.set(bytes);
  return out;
}

/** A JPEG made of the given segments, each as [marker byte, payload]: SOI, the segments, then EOI. */
export function jpegOf(...segments: [marker: number, payload: number[]][]): Bytes {
  const out = [0xff, 0xd8];
  for (const [marker, payload] of segments) out.push(0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload);
  out.push(0xff, 0xd9);
  return new Uint8Array(out);
}

/** A start-of-frame payload for an 8-bit, three-component image of this size. */
export const frame = (width: number, height: number, precision = 8): number[] => [
  precision, height >> 8, height & 0xff, width >> 8, width & 0xff,
  3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
];
