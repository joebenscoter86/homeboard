import { describe, expect, it } from 'vitest';
import { fromDb, type PhotoRow } from '../src/db/rows';
import { shortName, storePhoto } from '../src/photos/store';
import { makeD1 } from './helpers/d1';
import { fixture } from './helpers/jpeg';
import { makeR2 } from './helpers/r2';

const AT = '2026-10-22T21:10:00.000Z';
const bytes = fixture('1280x800.jpg');
const photo = { bytes, width: 1280, height: 800 };

const rows = async (db: D1Database): Promise<PhotoRow[]> => {
  const { results } = await db.prepare('SELECT * FROM photos').all<Record<string, unknown>>();
  return results.map((raw) => fromDb<PhotoRow>(raw));
};

/** `db` with its photo inserts failing, as a D1 outage would. */
const failingInserts = (db: D1Database): D1Database =>
  ({
    prepare: (sql: string) => {
      if (sql.startsWith('INSERT INTO photos')) throw new Error('D1 is down');
      return db.prepare(sql);
    },
  }) as unknown as D1Database;

describe('storePhoto', () => {
  it.each([
    ['an upload', { source: 'upload', sender: null }],
    ['an emailed photo', { source: 'email', sender: 'alex@example.com' }],
  ] as const)('puts %s in the bucket under photos/<uuid>.jpg with its row beside it', async (_what, origin) => {
    const db = makeD1();
    const r2 = makeR2();

    await storePhoto(db, r2.bucket, photo, { ...origin, at: AT });

    const [row] = await rows(db);
    expect(row).toMatchObject({ r2Key: `photos/${row!.id}.jpg`, ...origin, width: 1280, height: 800, bytes: bytes.byteLength, addedAt: AT, hidden: 0 });
    expect(r2.objects.get(row!.r2Key)).toEqual({ bytes, contentType: 'image/jpeg' });
  });

  it('takes the picture out of the bucket again when its row cannot be saved, and lets that error out', async () => {
    const db = makeD1();
    const r2 = makeR2();

    await expect(storePhoto(failingInserts(db), r2.bucket, photo, { source: 'upload', sender: null, at: AT })).rejects.toThrow('D1 is down');

    expect(r2.objects.size).toBe(0);
    expect(await rows(db)).toEqual([]);
  });

  it('lets the insert error out even when the bucket cannot delete the picture either', async () => {
    const db = makeD1();
    const r2 = makeR2();
    r2.failDeletes(true);

    await expect(storePhoto(failingInserts(db), r2.bucket, photo, { source: 'upload', sender: null, at: AT })).rejects.toThrow('D1 is down');
  });
});

describe('shortName', () => {
  it('cuts to 100 characters without splitting an emoji, and reads no name as empty', () => {
    expect(shortName('x'.repeat(150))).toBe('x'.repeat(100));
    expect(shortName('😀'.repeat(150))).toBe('😀'.repeat(100));
    expect(shortName('park.jpg')).toBe('park.jpg');
    expect(shortName(null)).toBe('');
    expect(shortName(undefined)).toBe('');
  });
});
