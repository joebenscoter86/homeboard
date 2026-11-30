import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SettingsValidationError, getSettings, setSetting } from '../src/db/settings';
import { makeD1 } from './helpers/d1';

const storedCount = async (db: D1Database): Promise<unknown> =>
  db.prepare('SELECT COUNT(*) AS n FROM settings').first('n');

describe('getSettings', () => {
  it('defaults when empty', async () => {
    const settings = await getSettings(makeD1());
    // Pinned literally, so a change to a default shows up here (the brightness schedule and idle
    // timings come from the plan's global constraints).
    expect(settings).toEqual({
      timezone: 'America/Los_Angeles',
      location: { lat: null, lon: null },
      filmingUntil: null,
      filmingNames: [],
      photoSenders: [],
      photoAddress: null,
      smsNumber: null,
      smsSenders: [],
      pairingArmedUntil: null,
      idle: { homeAfterMs: 120_000, photoAfterMs: 300_000 },
      brightness: {
        dayFrom: '06:00', eveningFrom: '21:00', darkFrom: '22:30',
        day: 255, evening: 80, nightWake: 40, nightWakeMs: 60_000,
      },
      alertWindow: { from: '06:00', to: '22:30' },
    });
  });

  it('saves a location rounded to 2 decimals', async () => {
    const db = makeD1();
    await setSetting(db, 'location', { lat: 47.60621, lon: -122.33207 });
    expect((await getSettings(db)).location).toEqual({ lat: 47.61, lon: -122.33 });
    const row = await db.prepare("SELECT value FROM settings WHERE key = 'location'").first<{ value: string }>();
    expect(JSON.parse(row!.value)).toEqual({ lat: 47.61, lon: -122.33 });
    // A tiny negative rounds to 0, not -0, and nulls stay null.
    await setSetting(db, 'location', { lat: -0.001, lon: 0.004 });
    expect(JSON.stringify((await getSettings(db)).location)).toBe('{"lat":0,"lon":0}');
    await setSetting(db, 'location', { lat: null, lon: null });
    expect((await getSettings(db)).location).toEqual({ lat: null, lon: null });
  });

  it('stored values merge over defaults', async () => {
    const db = makeD1();
    await setSetting(db, 'timezone', 'America/New_York');
    await setSetting(db, 'idle', { homeAfterMs: 60_000, photoAfterMs: 90_000 });
    await setSetting(db, 'location', { lat: 12.5, lon: -45.25 });
    await setSetting(db, 'photoSenders', ['alex@example.com']);

    const settings = await getSettings(db);
    expect(settings.timezone).toBe('America/New_York');
    expect(settings.idle).toEqual({ homeAfterMs: 60_000, photoAfterMs: 90_000 });
    expect(settings.location).toEqual({ lat: 12.5, lon: -45.25 });
    expect(settings.photoSenders).toEqual(['alex@example.com']);
    // Keys nobody stored keep their defaults.
    expect(settings.brightness).toEqual(DEFAULT_SETTINGS.brightness);
    expect(settings.alertWindow).toEqual(DEFAULT_SETTINGS.alertWindow);
    expect(settings.filmingUntil).toBeNull();
  });

  it('a partly stored object still has every field', async () => {
    const db = makeD1();
    await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
      .bind('brightness', JSON.stringify({ day: 200, nightWake: 10 })).run();

    const { brightness } = await getSettings(db);
    expect(brightness).toEqual({ ...DEFAULT_SETTINGS.brightness, day: 200, nightWake: 10 });
  });

  it('ignores stored keys it does not know and fields a key does not have', async () => {
    const db = makeD1();
    await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?), (?, ?)')
      .bind('retired', '"x"', 'alertWindow', JSON.stringify({ from: '07:00', retired: true })).run();

    const settings = await getSettings(db);
    expect(settings).not.toHaveProperty('retired');
    expect(settings.alertWindow).toEqual({ from: '07:00', to: DEFAULT_SETTINGS.alertWindow.to });
  });

  it.each([
    ['not JSON', 'idle', '{oops'],
    ['the wrong type', 'timezone', '42'],
    ['a field of the wrong type', 'idle', JSON.stringify({ homeAfterMs: '2m' })],
  ])('falls back to the default when a stored value is %s', async (_why, key, json) => {
    const db = makeD1();
    await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').bind(key, json).run();

    const settings = await getSettings(db);
    expect(settings[key as keyof typeof settings]).toEqual(DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS]);
  });

  it('returns a copy, so callers cannot change the defaults', async () => {
    const db = makeD1();
    const first = await getSettings(db);
    first.idle.homeAfterMs = 1;
    first.filmingNames.push('Alex');

    const second = await getSettings(db);
    expect(second.idle.homeAfterMs).toBe(120_000);
    expect(second.filmingNames).toEqual([]);
    expect(DEFAULT_SETTINGS.filmingNames).toEqual([]);
  });
});

describe('setSetting', () => {
  it('setSetting rejects wrong types', async () => {
    const db = makeD1();

    const bad = setSetting(db, 'idle', { homeAfterMs: '2m', photoAfterMs: 300_000 });
    await expect(bad).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(bad).rejects.toThrow('idle.homeAfterMs must be a number');
    expect(await storedCount(db)).toBe(0);
  });

  it.each([
    ['an unknown key', 'nope', 1],
    ['a key that is on Object.prototype', 'toString', 'x'],
    ['__proto__', '__proto__', {}],
    ['a number for the time zone', 'timezone', 5],
    ['an empty time zone', 'timezone', ''],
    ['a time zone that does not exist', 'timezone', 'Mars/Olympus_Mons'],
    ['a string latitude', 'location', { lat: '12.5', lon: 3 }],
    ['a location missing a field', 'location', { lat: 12.5 }],
    ['a location with an extra field', 'location', { lat: 1, lon: 2, alt: 3 }],
    ['a null location', 'location', null],
    ['an array for an object', 'idle', []],
    ['NaN', 'idle', { homeAfterMs: Number.NaN, photoAfterMs: 1 }],
    ['Infinity', 'idle', { homeAfterMs: Number.POSITIVE_INFINITY, photoAfterMs: 1 }],
    ['filmingUntil as a number', 'filmingUntil', Date.now()],
    ['filmingUntil that is not an ISO time', 'filmingUntil', 'tomorrow'],
    ['filmingUntil that is a bare number string', 'filmingUntil', '5'],
    ['filmingUntil without a UTC offset', 'filmingUntil', '2026-10-22T12:00:00'],
    ['undefined for filmingUntil', 'filmingUntil', undefined],
    ['pairingArmedUntil that is not an ISO time', 'pairingArmedUntil', 'in ten minutes'],
    ['a string for a list', 'filmingNames', 'Alex'],
    ['a list with a non-string', 'photoSenders', ['alex@example.com', 7]],
    ['a list with null', 'photoSenders', [null]],
    ['a number for the photo address', 'photoAddress', 5],
    ['an empty photo address', 'photoAddress', ''],
    ['a photo address that is not an address', 'photoAddress', 'fridge-k3x9q2m7ab'],
    ['a photo address with a display name', 'photoAddress', 'Fridge <fridge-k3x9q2m7ab@example.com>'],
    ['a photo address with a space in it', 'photoAddress', ' fridge-k3x9q2m7ab@example.com'],
    ['two photo addresses', 'photoAddress', 'a@example.com,b@example.com'],
    ['undefined for the photo address', 'photoAddress', undefined],
    ['a clock time that is not HH:MM', 'alertWindow', { from: '6am', to: '22:30' }],
    ['an hour past 23', 'alertWindow', { from: '06:00', to: '24:00' }],
    ['a string brightness level', 'brightness', { ...DEFAULT_SETTINGS.brightness, day: '255' }],
  ])('rejects %s', async (_what, key, value) => {
    const db = makeD1();
    await expect(setSetting(db, key, value)).rejects.toBeInstanceOf(SettingsValidationError);
    expect(await storedCount(db)).toBe(0);
  });

  it.each([
    ['a location of nulls', 'location', { lat: null, lon: null }],
    ['a location of numbers', 'location', { lat: -33.5, lon: 151.25 }],
    ['filmingUntil in UTC', 'filmingUntil', '2026-10-22T20:30:00.000Z'],
    ['filmingUntil with an offset', 'filmingUntil', '2026-10-22T13:30:00-07:00'],
    ['filmingUntil cleared', 'filmingUntil', null],
    ['pairingArmedUntil in UTC', 'pairingArmedUntil', '2026-10-22T20:30:00.000Z'],
    ['empty lists', 'filmingNames', []],
    ['a list of strings', 'photoSenders', ['alex@example.com', 'sam@example.com']],
    ['a photo address', 'photoAddress', 'fridge-k3x9q2m7ab@example.com'],
    ['a photo address in capitals', 'photoAddress', 'Fridge-K3X9Q2M7AB@Example.com'],
    ['the photo address cleared', 'photoAddress', null],
    ['the whole brightness object', 'brightness', { ...DEFAULT_SETTINGS.brightness, evening: 60 }],
    ['UTC as the time zone', 'timezone', 'UTC'],
  ])('accepts %s', async (_what, key, value) => {
    const db = makeD1();
    await setSetting(db, key, value);
    const settings = await getSettings(db);
    expect(settings[key as keyof typeof settings]).toEqual(value);
  });

  it('replaces the stored value on a second write', async () => {
    const db = makeD1();
    await setSetting(db, 'filmingNames', ['Alex']);
    await setSetting(db, 'filmingNames', ['Sam']);

    expect((await getSettings(db)).filmingNames).toEqual(['Sam']);
    expect(await storedCount(db)).toBe(1);
  });
});

describe('sms settings', () => {
  const alex = { phone: '+15550100001', name: 'Alex' };

  it('saves the senders and the number', async () => {
    const db = makeD1();
    await setSetting(db, 'smsSenders', [alex]);
    await setSetting(db, 'smsNumber', '+15550100099');
    const settings = await getSettings(db);
    expect(settings.smsSenders).toEqual([alex]);
    expect(settings.smsNumber).toBe('+15550100099');
    await setSetting(db, 'smsNumber', null);
    expect((await getSettings(db)).smsNumber).toBeNull();
  });

  it.each([
    ['a phone that is not E.164', [{ phone: '555-010-0001', name: 'Alex' }]],
    ['an empty name', [{ phone: '+15550100001', name: '' }]],
    ['a name over 20 characters', [{ phone: '+15550100001', name: 'x'.repeat(21) }]],
    ['a duplicate phone', [alex, { phone: '+15550100001', name: 'Sam' }]],
    ['a duplicate name, in any case', [alex, { phone: '+15550100002', name: ' alex ' }]],
    ['more than 10 senders', Array.from({ length: 11 }, (_, i) => ({ phone: `+155501000${String(i).padStart(2, '0')}`, name: `P${i}` }))],
    ['an extra field', [{ ...alex, extra: 1 }]],
    ['a non-list', alex],
  ])('refuses %s', async (_label, value) => {
    const db = makeD1();
    await expect(setSetting(db, 'smsSenders', value)).rejects.toBeInstanceOf(SettingsValidationError);
    expect(await storedCount(db)).toBe(0);
  });

  it('refuses a number that is not E.164', async () => {
    await expect(setSetting(makeD1(), 'smsNumber', '555-010-0099')).rejects.toBeInstanceOf(SettingsValidationError);
  });
});
