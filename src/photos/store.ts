// Putting a photo in the bucket and the database. The upload route and the email module both store
// photos, and a photo must be stored the same way whichever way it came: `photos/<uuid>.jpg` in the
// bucket, one row beside it.

import type { PhotoRow } from '../db/rows';

const MAX_NAME_LENGTH = 100;

/** The first 100 characters of a client's file name (code points, so an emoji is not cut in half); '' for none. */
export const shortName = (name: string | null | undefined): string => [...(name ?? '')].slice(0, MAX_NAME_LENGTH).join('');

/** A picture ready to store: a JPEG that has already been checked, with the size read from it. */
export interface StorablePhoto {
  bytes: Uint8Array;
  width: number;
  height: number;
}

export interface PhotoOrigin {
  source: PhotoRow['source'];
  /** The bare address of whoever emailed it; null for an upload. */
  sender: string | null;
  /** When it was added, as an ISO timestamp. */
  at: string;
}

/** Puts the picture in the bucket and its row in the database; if the row cannot be saved, the picture goes again. */
export async function storePhoto(db: D1Database, bucket: R2Bucket, photo: StorablePhoto, { source, sender, at }: PhotoOrigin): Promise<void> {
  const id = crypto.randomUUID();
  const r2Key = `photos/${id}.jpg`;
  await bucket.put(r2Key, photo.bytes, { httpMetadata: { contentType: 'image/jpeg' } });
  try {
    await db
      .prepare('INSERT INTO photos (id, r2_key, source, sender, width, height, bytes, added_at, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)')
      .bind(id, r2Key, source, sender, photo.width, photo.height, photo.bytes.byteLength, at)
      .run();
  } catch (err) {
    await bucket.delete(r2Key).catch(() => {}); // best effort: the error that matters is the insert's
    throw err;
  }
}
