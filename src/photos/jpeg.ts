// What the Worker needs to know about a JPEG without decoding it: its size, and whether it is the
// kind the frame can show. A photo is judged by its bytes here, never by the name or type the client
// sent. The frame has 1 GB of RAM, so a photo must already fit within 1280×800 and be a baseline JPEG
// (PRD §7.3); the phone page resizes before it uploads, and this is the check that holds when it did not.

/** The most a stored photo may weigh: 2 MB, in the binary sense (2 × 1024 × 1024 bytes). */
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const MAX_PHOTO_WIDTH = 1280;
const MAX_PHOTO_HEIGHT = 800;

export interface JpegInfo {
  width: number;
  height: number;
  /** The file is progressive (a SOF2 frame) rather than baseline or extended sequential (SOF0, SOF1). */
  progressive: boolean;
}

const SOF0 = 0xc0;
const SOF1 = 0xc1;
const SOF2 = 0xc2;
const SOS = 0xda;
const EOI = 0xd9;

/** The other markers of 0xC0 to 0xCF are not frame headers: DHT (C4), JPG (C8) and DAC (CC). */
const isFrameMarker = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/** Markers that stand alone, with no length or payload: TEM, RSTn and SOI. */
const standalone = (marker: number): boolean => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);

/**
 * The size and kind of a JPEG, from its first frame header. It walks the segments by their stated
 * lengths, so bytes that look like a header inside another segment (a thumbnail in EXIF) are not
 * mistaken for the real one. Null when the bytes are not a JPEG this can read:
 * - no start of image, or no frame header before the image data starts or the file ends;
 * - a frame that is not 8-bit baseline, extended sequential or progressive Huffman (lossless,
 *   arithmetic-coded and 12-bit files are not something the frame can show);
 * - a width or height of 0 (a height a later DNL marker would give).
 */
export function jpegInfo(bytes: Uint8Array): JpegInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;

  let at = 2;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1; // fill byte before a marker
      continue;
    }
    if (standalone(marker)) {
      at += 2;
      continue;
    }
    if (marker === SOS || marker === EOI || marker === 0x00) return null;

    if (at + 3 >= bytes.length) return null;
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;

    if (isFrameMarker(marker)) {
      // Length, precision (1), height (2), width (2): at least 8 bytes counting the length itself.
      if ((marker !== SOF0 && marker !== SOF1 && marker !== SOF2) || length < 8 || at + 9 > bytes.length) return null;
      if (bytes[at + 4] !== 8) return null;
      const height = (bytes[at + 5]! << 8) | bytes[at + 6]!;
      const width = (bytes[at + 7]! << 8) | bytes[at + 8]!;
      if (width === 0 || height === 0) return null;
      return { width, height, progressive: marker === SOF2 };
    }
    // A length under 2 lands inside its own length bytes, which are never 0xFF, so the next pass returns null.
    at += 2 + length;
  }
  return null;
}

/** The size of a JPEG in pixels (the SOF0, SOF1 or SOF2 frame header), or null if `bytes` is not one. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  const info = jpegInfo(bytes);
  return info && { width: info.width, height: info.height };
}

export type PhotoCheck = { ok: true; width: number; height: number } | { ok: false; reason: string };

/**
 * Whether `bytes` may be stored as a photo, with its size if so, or else one short fixed reason the
 * phone page can show as it is. The size is checked first, so an oversize file is never read as an
 * image at all.
 */
export function checkPhoto(bytes: Uint8Array): PhotoCheck {
  if (bytes.byteLength > MAX_PHOTO_BYTES) return { ok: false, reason: 'larger than 2 MB' };
  const info = jpegInfo(bytes);
  if (!info) return { ok: false, reason: 'not a JPEG' };
  if (info.progressive) return { ok: false, reason: 'progressive JPEG' };
  if (info.width > MAX_PHOTO_WIDTH || info.height > MAX_PHOTO_HEIGHT) return { ok: false, reason: 'larger than 1280×800' };
  return { ok: true, width: info.width, height: info.height };
}
