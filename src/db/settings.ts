// Settings live in the `settings` table, one JSON value per top-level key. DEFAULT_SETTINGS says
// which keys exist and what shape each has; CHECKS (below) holds the matching validation. The
// compiler requires one check per key, so adding a setting means adding it in both places.
import { isE164 } from '../shared/phone';

export const DEFAULT_SETTINGS = {
  timezone: 'America/Los_Angeles',
  location: { lat: null as number | null, lon: null as number | null },
  filmingUntil: null as string | null,
  filmingNames: [] as string[],          // person names allowed on screen in filming mode
  photoSenders: [] as string[],          // email allowlist (lowercased)
  photoAddress: null as string | null,   // the secret address photos are emailed to; null = email-in is off
  smsNumber: null as string | null,      // the number notes are texted to (E.164); null = texting is off
  smsSenders: [] as { phone: string; name: string }[], // who may text a note: E.164 phone and a short name
  pairingArmedUntil: null as string | null, // a frame may start pairing until then (POST /api/app/devices/arm)
  idle: { homeAfterMs: 120_000, photoAfterMs: 300_000 },
  brightness: { dayFrom: '06:00', eveningFrom: '21:00', darkFrom: '22:30', day: 255, evening: 80, nightWake: 40, nightWakeMs: 60_000 },
  alertWindow: { from: '06:00', to: '22:30' },
};

export type Settings = typeof DEFAULT_SETTINGS;

/** `setSetting` was given an unknown key or a value of the wrong shape. The HTTP layer maps it to a 400. */
export class SettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsValidationError';
  }
}

/** Throws unless `value` is acceptable. `path` names it in the message, e.g. "idle.homeAfterMs". */
type Check = (value: unknown, path: string) => void;

function reject(message: string): never {
  throw new SettingsValidationError(message);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
// A full ISO 8601 timestamp with a UTC offset. Date.parse alone is too lenient: V8 reads "5" as a date.
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const num: Check = (v, path) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) reject(`${path} must be a number`);
};

const clock: Check = (v, path) => {
  if (typeof v !== 'string' || !CLOCK.test(v)) reject(`${path} must be a time of day as HH:MM`);
};

const iso: Check = (v, path) => {
  if (typeof v !== 'string' || !ISO_TIMESTAMP.test(v) || Number.isNaN(Date.parse(v))) {
    reject(`${path} must be an ISO 8601 timestamp with a UTC offset`);
  }
};

// A bad zone would throw a RangeError in every date calculation, so refuse it here.
const zone: Check = (v, path) => {
  if (typeof v !== 'string' || v === '') reject(`${path} must be an IANA time zone name`);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v });
  } catch {
    reject(`${path} must be an IANA time zone name`);
  }
};

/**
 * One plain address: no display name, no angle brackets, no spaces, no list. Case is free (addresses
 * are matched case-insensitively), so Fridge-X@Example.com is as good as the lowercase one. The email
 * module reads envelope addresses with the same shape.
 */
export const MAILBOX = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+$/;
const MAX_ADDRESS_LENGTH = 254;

const mailbox: Check = (v, path) => {
  if (typeof v !== 'string' || v.length > MAX_ADDRESS_LENGTH || !MAILBOX.test(v)) reject(`${path} must be one email address`);
};

const strings: Check = (v, path) => {
  if (!Array.isArray(v) || v.some((item) => typeof item !== 'string')) reject(`${path} must be an array of strings`);
};

const phone: Check = (v, path) => {
  if (typeof v !== 'string' || !isE164(v)) reject(`${path} must be a phone number in E.164 form, such as +15550100001`);
};

const MAX_SMS_SENDERS = 10;
const MAX_SENDER_NAME = 20;

const smsName: Check = (v, path) => {
  if (typeof v !== 'string' || v.trim() === '' || [...v].length > MAX_SENDER_NAME) {
    reject(`${path} must be 1 to ${MAX_SENDER_NAME} characters`);
  }
};

const smsSender = shape<Settings['smsSenders'][number]>({ phone, name: smsName });

const smsSenders: Check = (v, path) => {
  if (!Array.isArray(v)) reject(`${path} must be an array`);
  if (v.length > MAX_SMS_SENDERS) reject(`${path} can hold at most ${MAX_SMS_SENDERS} senders`);
  const phones = new Set<string>();
  const names = new Set<string>();
  v.forEach((sender, i) => {
    smsSender(sender, `${path}[${i}]`);
    const { phone: number, name } = sender as { phone: string; name: string };
    if (phones.has(number)) reject(`${path}[${i}].phone is listed twice`);
    phones.add(number);
    const key = name.trim().toLowerCase();
    if (names.has(key)) reject(`${path}[${i}].name is used twice`);
    names.add(key);
  });
};

const nullable =
  (check: Check): Check =>
  (v, path) => {
    if (v !== null) check(v, path);
  };

/** An object with exactly these fields: none missing, none extra. Name `T` so the compiler lists every field. */
function shape<T>(fields: { [K in keyof T]: Check }): Check {
  return (v, path) => {
    if (!isRecord(v)) reject(`${path} must be an object`);
    for (const name of Object.keys(v)) {
      if (!Object.hasOwn(fields, name)) reject(`${path}.${name} is not a known field`);
    }
    for (const [name, check] of Object.entries<Check>(fields)) {
      if (!Object.hasOwn(v, name)) reject(`${path}.${name} is required`);
      check(v[name], `${path}.${name}`);
    }
  };
}

const CHECKS: { [K in keyof Settings]: Check } = {
  timezone: zone,
  location: shape<Settings['location']>({ lat: nullable(num), lon: nullable(num) }),
  filmingUntil: nullable(iso),
  filmingNames: strings,
  photoSenders: strings,
  photoAddress: nullable(mailbox),
  smsNumber: nullable(phone),
  smsSenders,
  pairingArmedUntil: nullable(iso),
  idle: shape<Settings['idle']>({ homeAfterMs: num, photoAfterMs: num }),
  brightness: shape<Settings['brightness']>({
    dayFrom: clock, eveningFrom: clock, darkFrom: clock,
    day: num, evening: num, nightWake: num, nightWakeMs: num,
  }),
  alertWindow: shape<Settings['alertWindow']>({ from: clock, to: clock }),
};

// Object.hasOwn, not `in`: "toString" and "__proto__" are not settings.
const isSettingKey = (key: string): key is keyof Settings => Object.hasOwn(CHECKS, key);

/**
 * A latitude or longitude to 2 decimals, about a kilometre: plenty for a forecast, and the house's
 * exact spot never gets stored or sent to Open-Meteo. (`+ 0` turns a rounded -0 into 0.)
 */
export const roundCoordinate = (degrees: number): number => Math.round(degrees * 100) / 100 + 0;

/** The location with both coordinates rounded (see `roundCoordinate`); anything that is not a plain location is returned as it is, for the check to refuse. */
export function tidyLocation(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const { lat, lon } = value;
  const round = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? roundCoordinate(v) : v);
  return { ...value, lat: round(lat), lon: round(lon) };
}

/** Stored fields laid over the default's fields, so a partly stored object still has every field. */
function overlay(base: unknown, stored: unknown): unknown {
  if (!isRecord(base) || !isRecord(stored)) return stored;
  return Object.fromEntries(
    Object.entries(base).map(([name, value]) => [name, Object.hasOwn(stored, name) ? overlay(value, stored[name]) : value]),
  );
}

/** The stored JSON merged over the default, or undefined when it cannot be used (hand-edited, say). */
function readStored(key: keyof Settings, json: string): unknown {
  try {
    const merged = overlay(DEFAULT_SETTINGS[key], JSON.parse(json));
    CHECKS[key](merged, key);
    return merged;
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof SettingsValidationError) return undefined;
    throw err;
  }
}

/**
 * Every setting: each stored key laid over its default, field by field. A stored row that is not
 * valid JSON, has the wrong type, or has an unknown key is ignored, so a bad hand edit costs one
 * setting its default rather than the display its state.
 */
export async function getSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const settings = structuredClone(DEFAULT_SETTINGS) as Record<string, unknown>;
  for (const { key, value } of results) {
    if (!isSettingKey(key)) continue;
    const stored = readStored(key, value);
    if (stored !== undefined) settings[key] = stored;
  }
  return settings as Settings;
}

/**
 * Replaces one setting. `value` is the whole value for the key (all fields of an object), and it
 * must match the default's shape; a location is saved with its coordinates rounded to 2 decimals. Throws SettingsValidationError, and stores nothing, otherwise.
 */
export async function setSetting(db: D1Database, key: string, value: unknown): Promise<void> {
  if (!isSettingKey(key)) reject(`Unknown setting: ${key}`);
  CHECKS[key](value, key);
  const stored = key === 'location' ? tidyLocation(value) : value;
  await db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(stored))
    .run();
}
