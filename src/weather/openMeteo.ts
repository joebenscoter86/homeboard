// Weather from Open-Meteo (no API key), cached in D1. The sync cron keeps the cache fresh with
// `getWeather` (one request per 30 minutes); the display's polls only read it, with
// `readCachedWeather`, and never wait on Open-Meteo. The cache row is kept after it stops being
// fresh: when Open-Meteo cannot be read, the last forecast is served rather than none. Plain
// `fetch`, D1 and `Intl` only.
import { roundCoordinate } from '../db/settings';
import { withTimeout } from '../google/fetch';
import type { Weather } from '../shared/types';
import { localDate, localMinutes } from '../time/tz';

type Icon = Weather['icon'];

const CACHE_KEY = 'weather';
/** How long a fetched forecast is served without asking Open-Meteo again. */
const FRESH_MS = 30 * 60_000;
/** An hour with at least this chance of precipitation is worth a note. */
const PRECIP_NOTE_PERCENT = 50;

const LABELS: Record<Icon, string> = {
  clear: 'Clear', partly: 'Partly cloudy', cloudy: 'Cloudy', fog: 'Fog',
  drizzle: 'Drizzle', rain: 'Rain', snow: 'Snow', storm: 'Storms',
};

// The WMO weather codes Open-Meteo sends, by icon family. Showers go with rain or snow, and
// freezing rain and drizzle with rain and drizzle.
const CODES: Record<Icon, number[]> = {
  clear: [0, 1],
  partly: [2],
  cloudy: [3],
  fog: [45, 48],
  drizzle: [51, 53, 55, 56, 57],
  rain: [61, 63, 65, 66, 67, 80, 81, 82],
  snow: [71, 73, 75, 77, 85, 86],
  storm: [95, 96, 99],
};
const ICON_BY_CODE = new Map<number, Icon>(
  (Object.keys(CODES) as Icon[]).flatMap((icon) => CODES[icon].map((code): [number, Icon] => [code, icon])),
);

/** A code that is not in the table gets the neutral icon. */
const iconFor = (code: number): Icon => ICON_BY_CODE.get(code) ?? 'cloudy';

const PRECIPITATION: ReadonlySet<Icon> = new Set<Icon>(['drizzle', 'rain', 'snow', 'storm']);

/** What falls, for "Rain after 3pm": the family's label if it is precipitation, otherwise "Rain". */
function kindFor(code: number): string {
  const icon = iconFor(code);
  return PRECIPITATION.has(icon) ? LABELS[icon] : 'Rain';
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const prop = (obj: unknown, key: string): unknown =>
  typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>)[key] : undefined;

/** `Math.round` that never gives -0 (JSON would print it as 0, but `Object.is` and `toEqual` tell them apart). */
const round = (n: number): number => Math.round(n) + 0;

/** "12am", "3pm": hour 0 to 23 on a 12-hour clock. */
const hourLabel = (hour: number): string => `${hour % 12 || 12}${hour < 12 ? 'am' : 'pm'}`;

/**
 * "Rain after 3pm": the first hour from the current local hour to the end of local today with
 * `PRECIP_NOTE_PERCENT` or more chance of precipitation, or null. Open-Meteo's hourly times are
 * local to the requested zone (`2026-10-22T15:00`), so they compare directly with `now` read in it.
 */
function precipNote(hourly: unknown, nowMs: number, tz: string): string | null {
  const times = prop(hourly, 'time');
  const chances = prop(hourly, 'precipitation_probability');
  const codes = prop(hourly, 'weather_code');
  if (!Array.isArray(times) || !Array.isArray(chances) || !Array.isArray(codes)) {
    throw new Error('Open-Meteo reply has no hourly data');
  }
  const today = localDate(nowMs, tz);
  const nowHour = Math.floor(localMinutes(nowMs, tz) / 60);
  for (const [i, time] of times.entries()) {
    if (!isStr(time) || !time.startsWith(today)) continue;
    const hour = Number(time.slice(11, 13));
    if (hour < nowHour || !(isNum(chances[i]) && chances[i] >= PRECIP_NOTE_PERCENT)) continue;
    return `${kindFor(isNum(codes[i]) ? codes[i] : NaN)} after ${hourLabel(hour)}`;
  }
  return null;
}

/** Throws if the reply is not the shape asked for, so a bad reply is handled like a failed request. */
function toWeather(body: unknown, tz: string, nowMs: number): Weather {
  const current = prop(body, 'current');
  const daily = prop(body, 'daily');
  const tempF = prop(current, 'temperature_2m');
  const code = prop(current, 'weather_code');
  const high = prop(prop(daily, 'temperature_2m_max'), '0');
  const low = prop(prop(daily, 'temperature_2m_min'), '0');
  if (!isNum(tempF) || !isNum(code) || !isNum(high) || !isNum(low)) {
    throw new Error('Open-Meteo reply is missing a temperature or weather code');
  }
  const icon = iconFor(code);
  return {
    tempF: round(tempF), code, label: LABELS[icon], icon,
    highF: round(high), lowF: round(low),
    precipNote: precipNote(prop(body, 'hourly'), nowMs, tz),
    fetchedAt: new Date(nowMs).toISOString(),
  };
}

function forecastUrl(lat: number, lon: number, tz: string): string {
  return (
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min' +
    '&hourly=precipitation_probability,weather_code&temperature_unit=fahrenheit' +
    `&timezone=${encodeURIComponent(tz)}&forecast_days=1`
  );
}

// A cached forecast is only good for the place and time zone it was fetched for.
interface Place { lat: number; lon: number; tz: string }
interface CacheValue extends Place { weather: Weather }

// One check per field, so adding a field to Weather means adding it here (the compiler insists). A
// row cached by an older build then reads as no cache instead of as a Weather missing a field.
const WEATHER_FIELDS: { [K in keyof Weather]: (v: unknown) => boolean } = {
  tempF: isNum, code: isNum, label: isStr,
  icon: (v) => isStr(v) && Object.hasOwn(LABELS, v),
  highF: isNum, lowF: isNum,
  precipNote: (v) => v === null || isStr(v),
  fetchedAt: isStr,
};

const isWeather = (v: unknown): v is Weather =>
  typeof v === 'object' && v !== null && Object.entries(WEATHER_FIELDS).every(([name, ok]) => ok(prop(v, name)));

/** The cached forecast for `place` and the time it stops being fresh (ms), or undefined if there is none. */
async function readCache(
  db: D1Database,
  place: Place,
): Promise<{ weather: Weather; freshUntil: number } | undefined> {
  const row = await db
    .prepare('SELECT value, expires_at FROM cache WHERE key = ?')
    .bind(CACHE_KEY)
    .first<{ value: string; expires_at: string }>();
  if (!row) return undefined;
  let stored: unknown;
  try {
    stored = JSON.parse(row.value);
  } catch {
    return undefined; // hand-edited or cut off: as if nothing were cached
  }
  const found: Partial<CacheValue> = typeof stored === 'object' && stored !== null ? stored : {};
  if (found.lat !== place.lat || found.lon !== place.lon || found.tz !== place.tz) return undefined;
  if (!isWeather(found.weather)) return undefined;
  return { weather: found.weather, freshUntil: Date.parse(row.expires_at) };
}

/**
 * `expires_at` is when the forecast stops being fresh, not when the row may go: the stale row is
 * the fallback, so nothing should purge `cache` rows by `expires_at` without sparing this one.
 */
async function writeCache(db: D1Database, place: Place, weather: Weather, nowMs: number): Promise<void> {
  const value: CacheValue = { ...place, weather };
  await db
    .prepare(
      `INSERT INTO cache (key, value, expires_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
    )
    .bind(CACHE_KEY, JSON.stringify(value), new Date(nowMs + FRESH_MS).toISOString())
    .run();
}

/**
 * The last forecast cached for `loc` in `tz`, however old, or null when there is none or the
 * location is not set. Never makes a request and never throws (a database error reads as no
 * cache), so the display's polls cannot be slowed or failed by weather; `getWeather`, run from the
 * cron, is what keeps the cache fresh.
 */
export async function readCachedWeather(
  db: D1Database,
  loc: { lat: number | null; lon: number | null },
  tz: string,
): Promise<Weather | null> {
  if (loc.lat === null || loc.lon === null) return null;
  const lat = roundCoordinate(loc.lat);
  const lon = roundCoordinate(loc.lon);
  try {
    return (await readCache(db, { lat, lon, tz }))?.weather ?? null;
  } catch {
    return null;
  }
}

/**
 * Current weather and today's outlook for `loc`, in the time zone `tz`. Within 30 minutes of the
 * last fetch it comes from the cache. After that it is fetched again; if that fails (no answer, an
 * HTTP error, an unreadable reply, or no answer within `timeoutMs`) the last cached forecast for
 * the same place is returned, and null when there is none. Also null when the location is not set.
 * Only a database failure throws.
 */
export async function getWeather(
  db: D1Database,
  loc: { lat: number | null; lon: number | null },
  tz: string,
  deps: {
    fetchImpl?: typeof fetch;
    now?: () => number;
    /** Time limit for the request, in ms. Defaults to the one `withTimeout` applies. */
    timeoutMs?: number;
  } = {},
): Promise<Weather | null> {
  if (loc.lat === null || loc.lon === null) return null;
  // To 2 decimals, whatever is stored: the request never names the house more closely than that.
  const lat = roundCoordinate(loc.lat);
  const lon = roundCoordinate(loc.lon);
  const place: Place = { lat, lon, tz };
  const nowMs = (deps.now ?? Date.now)();

  const cached = await readCache(db, place);
  if (cached && cached.freshUntil > nowMs) return cached.weather;

  const fetchImpl = withTimeout(deps.fetchImpl ?? ((input, init) => fetch(input, init)), deps.timeoutMs);
  let weather: Weather;
  try {
    const res = await fetchImpl(forecastUrl(lat, lon, tz));
    if (!res.ok) throw new Error(`Open-Meteo answered ${res.status}`);
    weather = toWeather(await res.json(), tz, nowMs);
  } catch {
    return cached?.weather ?? null;
  }
  await writeCache(db, place, weather, nowMs);
  return weather;
}
