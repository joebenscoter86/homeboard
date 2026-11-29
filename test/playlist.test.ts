import { describe, expect, it } from 'vitest';
import type { PhotoRow } from '../src/db/rows';
import { buildPlaylist } from '../src/photos/playlist';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 2026-10-22 14:10 in Los Angeles (PDT, UTC-7), the default zone.
const NOW = Date.UTC(2026, 9, 22, 21, 10);
const iso = (ms: number): string => new Date(ms).toISOString();

const photo = (id: string, over: Partial<PhotoRow> = {}): PhotoRow => ({
  id, r2Key: `photos/${id}.jpg`, source: 'upload', sender: null, width: 1280, height: 800, bytes: 100_000,
  addedAt: iso(NOW - 5 * DAY), hidden: 0,
  ...over,
});

const ids = (photos: { id: string }[]): string[] => photos.map((p) => p.id);

/** Thirty photos, all older than a day, with ids that sort in the order they were added. */
const library = (): PhotoRow[] =>
  Array.from({ length: 30 }, (_, i) => photo(`p${String(i).padStart(2, '0')}`, { addedAt: iso(NOW - (2 + i) * DAY) }));

describe('buildPlaylist', () => {
  it('hidden photos are not in the playlist', () => {
    const photos = [
      photo('seen-old'),
      photo('hidden-old', { hidden: 1 }),
      photo('seen-new', { addedAt: iso(NOW - HOUR) }),
      photo('hidden-new', { addedAt: iso(NOW - HOUR), hidden: 1 }),
    ];

    expect(ids(buildPlaylist(photos, NOW)).sort()).toEqual(['seen-new', 'seen-old']);
  });

  it('last-24h photos lead', () => {
    const photos = [
      photo('old-3d', { addedAt: iso(NOW - 3 * DAY) }),
      photo('new-1h', { addedAt: iso(NOW - HOUR) }),
      photo('old-25h', { addedAt: iso(NOW - 25 * HOUR) }),
      photo('new-23h', { addedAt: iso(NOW - 23 * HOUR) }),
      photo('new-5m', { addedAt: iso(NOW - 5 * 60_000) }),
      photo('old-10d', { addedAt: iso(NOW - 10 * DAY) }),
    ];

    const playlist = ids(buildPlaylist(photos, NOW));

    expect(playlist.slice(0, 3)).toEqual(['new-5m', 'new-1h', 'new-23h']);
    expect(playlist.slice(3).sort()).toEqual(['old-10d', 'old-25h', 'old-3d']);
  });

  it('counts exactly 24 hours ago as recent, and a millisecond earlier as not', () => {
    const photos = [
      photo('hour', { addedAt: iso(NOW - HOUR) }),
      photo('edge', { addedAt: iso(NOW - DAY) }),
      photo('just-over', { addedAt: iso(NOW - DAY - 1) }),
      ...library().slice(0, 8),
    ];

    // Recent photos come first, so the third place goes to a shuffled one, which is not `just-over`
    // (the shuffle is fixed for the day, so this does not vary from run to run).
    const top = ids(buildPlaylist(photos, NOW, 3));

    expect(top.slice(0, 2)).toEqual(['hour', 'edge']);
    expect(top[2]).not.toBe('just-over');
  });

  it('order stable within a day and different the next day', () => {
    const photos = library();
    const at = (utc: string): number => Date.parse(utc);

    // 2026-10-22 in Los Angeles runs from 07:00Z that day to 06:59:59.999Z the next.
    const day1 = ['2026-10-22T07:00:00Z', '2026-10-22T21:10:00Z', '2026-10-23T06:59:59.999Z'].map((t) => ids(buildPlaylist(photos, at(t))));
    expect(day1[1]).toEqual(day1[0]);
    expect(day1[2]).toEqual(day1[0]);
    expect(ids(buildPlaylist([...photos].reverse(), NOW))).toEqual(day1[0]);

    const day2 = ['2026-10-23T07:00:00Z', '2026-10-23T20:00:00Z'].map((t) => ids(buildPlaylist(photos, at(t))));
    expect(day2[1]).toEqual(day2[0]);
    expect(day2[0]).not.toEqual(day1[0]);
    expect([...day2[0]!].sort()).toEqual([...day1[0]!].sort());
  });

  it('starts a new day at midnight in the time zone it is given, not at midnight UTC', () => {
    const photos = library();
    const order = (t: number, tz?: string) => ids(buildPlaylist(photos, t, 200, tz));

    const lateEvening = Date.UTC(2026, 9, 22, 0, 1); // 17:01 on the 21st in Los Angeles
    const justBeforeMidnight = Date.UTC(2026, 9, 22, 6, 59); // 23:59 on the 21st
    const justAfterMidnight = Date.UTC(2026, 9, 22, 7, 1); // 00:01 on the 22nd
    expect(order(justBeforeMidnight)).toEqual(order(lateEvening));
    expect(order(justAfterMidnight)).not.toEqual(order(justBeforeMidnight));

    // At NOW it is the 22nd in Los Angeles and already the 23rd in Auckland.
    expect(order(NOW, 'Pacific/Auckland')).not.toEqual(order(NOW, 'America/Los_Angeles'));
    expect(order(NOW)).toEqual(order(NOW, 'America/Los_Angeles'));
  });

  it('really mixes the library: the first photo changes from day to day and the order is not by id or age', () => {
    const photos = library();
    const firsts = new Set<string>();
    for (let day = 0; day < 20; day++) firsts.add(buildPlaylist(photos, NOW + day * DAY)[0]!.id);
    expect(firsts.size).toBeGreaterThanOrEqual(8);

    const today = ids(buildPlaylist(photos, NOW));
    const byId = ids(photos);
    expect(today).not.toEqual(byId);
    expect(today).not.toEqual([...byId].reverse());
  });

  it('hiding or adding a photo leaves the others in the order they were in', () => {
    const photos = library();
    const before = ids(buildPlaylist(photos, NOW));

    const withoutOne = photos.map((p) => (p.id === 'p07' ? { ...p, hidden: 1 } : p));
    expect(ids(buildPlaylist(withoutOne, NOW))).toEqual(before.filter((id) => id !== 'p07'));

    const withNew = [...photos, photo('p99', { addedAt: iso(NOW - 40 * DAY) })];
    expect(ids(buildPlaylist(withNew, NOW)).filter((id) => id !== 'p99')).toEqual(before);
  });

  it('lists every shown photo once', () => {
    const photos = [...library(), photo('new-a', { addedAt: iso(NOW - HOUR) }), photo('new-b', { addedAt: iso(NOW - 2 * HOUR) })];

    const playlist = ids(buildPlaylist(photos, NOW));

    expect(playlist).toHaveLength(32);
    expect(new Set(playlist).size).toBe(32);
  });

  it('stops at max, keeping the newest photos ahead of the shuffled ones', () => {
    const recent = Array.from({ length: 10 }, (_, i) => photo(`new${i}`, { addedAt: iso(NOW - (i + 1) * HOUR) }));
    const photos = [...library(), ...recent];

    const fifteen = ids(buildPlaylist(photos, NOW, 15));
    expect(fifteen).toHaveLength(15);
    expect(fifteen.slice(0, 10)).toEqual(ids(recent));

    expect(ids(buildPlaylist(photos, NOW, 4))).toEqual(['new0', 'new1', 'new2', 'new3']);
    expect(ids(buildPlaylist(photos, NOW, 0))).toEqual([]);
  });

  it('sends 200 at most unless asked for more', () => {
    const many = Array.from({ length: 250 }, (_, i) => photo(`m${i}`, { addedAt: iso(NOW - (2 + i) * HOUR - DAY) }));

    expect(buildPlaylist(many, NOW)).toHaveLength(200);
    expect(buildPlaylist(many, NOW, 250)).toHaveLength(250);
  });

  it('gives the frame an id, a url on this server, the size, and a caption', () => {
    const [ref] = buildPlaylist([photo('abc-123', { width: 600, height: 800 })], NOW);

    expect(ref).toEqual({ id: 'abc-123', url: '/api/display/photos/abc-123', caption: null, width: 600, height: 800 });
  });

  it('captions an emailed photo with the local part of the sender, never the address', () => {
    const photos = [
      photo('mail', { source: 'email', sender: 'grandma.pat@example.com' }),
      photo('mail-odd', { source: 'email', sender: 'a@b@example.com' }),
    ];

    const playlist = buildPlaylist(photos, NOW);

    expect(Object.fromEntries(playlist.map((p) => [p.id, p.caption]))).toEqual({ mail: 'grandma.pat', 'mail-odd': 'a@b' });
    expect(JSON.stringify(playlist)).not.toContain('example.com');
  });

  it.each<[string, Partial<PhotoRow>]>([
    ['an upload', { source: 'upload', sender: 'alex@example.com' }],
    ['a demo photo', { source: 'demo', sender: 'alex@example.com' }],
    ['an email with no sender', { source: 'email', sender: null }],
    ['an email whose sender is empty', { source: 'email', sender: '' }],
    ['an email whose sender is not an address', { source: 'email', sender: 'no-at-sign' }],
    ['an email whose sender starts with @', { source: 'email', sender: '@example.com' }],
  ])('has no caption for %s', (_what, over) => {
    expect(buildPlaylist([photo('x', over)], NOW)[0]!.caption).toBeNull();
  });

  it('leaves the list it is given alone', () => {
    const photos = [...library(), photo('new', { addedAt: iso(NOW - HOUR) })];
    const copy = structuredClone(photos);

    buildPlaylist(photos, NOW);

    expect(photos).toEqual(copy);
  });

  it('keeps a photo whose added time cannot be read, among the older ones', () => {
    const photos = [photo('broken', { addedAt: 'not a time' }), photo('new', { addedAt: iso(NOW - HOUR) })];

    expect(ids(buildPlaylist(photos, NOW))).toEqual(['new', 'broken']);
  });

  it('is empty when there is nothing to show', () => {
    expect(buildPlaylist([], NOW)).toEqual([]);
    expect(buildPlaylist([photo('a', { hidden: 1 })], NOW)).toEqual([]);
  });
});
