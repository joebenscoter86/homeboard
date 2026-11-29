import { afterEach, describe, expect, it, vi } from 'vitest';
import { getWeather, readCachedWeather } from '../src/weather/openMeteo';
import { makeD1 } from './helpers/d1';

const LA = 'America/Los_Angeles';
// Made-up coordinates: the real ones live in the `location` setting.
const LOC = { lat: 12.34, lon: 56.78 };
const MINUTE = 60_000;
// 2026-10-22 14:10 in Los Angeles (PDT, UTC-7).
const NOW = Date.UTC(2026, 9, 22, 21, 10);

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface ForecastOptions {
  /** The local calendar day the forecast is for. */
  date?: string;
  temp?: number;
  code?: number;
  high?: number;
  low?: number;
  /** Hour of the day to [precipitation probability, WMO code]; every other hour is 0% and overcast. */
  hours?: Record<number, [number, number]>;
}

/** An Open-Meteo reply for one day, with the fields getWeather asks for. */
function forecast({ date = '2026-10-22', temp = 58.4, code = 3, high = 63.2, low = 51.1, hours = {} }: ForecastOptions = {}) {
  const hourOf = (h: number): [number, number] => hours[h] ?? [0, 3];
  const all = Array.from({ length: 24 }, (_, h) => h);
  return {
    current: { time: `${date}T14:00`, interval: 900, temperature_2m: temp, weather_code: code },
    daily: { time: [date], temperature_2m_max: [high], temperature_2m_min: [low] },
    hourly: {
      time: all.map((h) => `${date}T${String(h).padStart(2, '0')}:00`),
      precipitation_probability: all.map((h) => hourOf(h)[0]),
      weather_code: all.map((h) => hourOf(h)[1]),
    },
  };
}

/** A fetch stub that answers each call with the next response, in order. */
function stubFetch(...responses: (Response | Error)[]) {
  const queue = [...responses];
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const next = queue.shift();
    if (!next) throw new Error('unexpected extra fetch call');
    if (next instanceof Error) throw next;
    return next;
  });
}

/** getWeather on a fresh database, answering with `body`. */
async function weatherFor(body: unknown, opts: { tz?: string; now?: number } = {}) {
  return getWeather(makeD1(), LOC, opts.tz ?? LA, { fetchImpl: stubFetch(jsonResponse(body)), now: () => opts.now ?? NOW });
}

describe('coordinates are rounded to 2 decimals', () => {
  const PRECISE = { lat: 12.34567, lon: -56.78912 };

  it('sends the rounded place to Open-Meteo, never the stored digits', async () => {
    const fetchImpl = stubFetch(jsonResponse(forecast()));
    await getWeather(makeD1(), PRECISE, LA, { fetchImpl, now: () => NOW });
    const url = String(fetchImpl.mock.calls[0]![0]);
    expect(url).toContain('latitude=12.35&longitude=-56.79&');
    expect(url).not.toContain('12.345');
    expect(url).not.toContain('56.789');
  });

  it('serves the cache for the same rounded place, however many digits are stored', async () => {
    const db = makeD1();
    const fetchImpl = stubFetch(jsonResponse(forecast()));
    const first = await getWeather(db, PRECISE, LA, { fetchImpl, now: () => NOW });
    expect(await readCachedWeather(db, { lat: 12.35, lon: -56.79 }, LA)).toEqual(first);
    expect(await readCachedWeather(db, { lat: 12.3501, lon: -56.7899 }, LA)).toEqual(first);
    const again = await getWeather(db, { lat: 12.3512, lon: -56.7888 }, LA, { fetchImpl, now: () => NOW + MINUTE });
    expect(again).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('getWeather request', () => {
  it('builds the url', async () => {
    const fetchImpl = stubFetch(jsonResponse(forecast()));

    await getWeather(makeD1(), LOC, LA, { fetchImpl, now: () => NOW });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [input, init] = fetchImpl.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latitude: '12.34',
      longitude: '56.78',
      current: 'temperature_2m,weather_code',
      daily: 'temperature_2m_max,temperature_2m_min',
      hourly: 'precipitation_probability,weather_code',
      temperature_unit: 'fahrenheit',
      timezone: LA,
      forecast_days: '1',
    });
    // The call is cut off after a time limit, so a hung Open-Meteo cannot hang the caller.
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('null without location', async () => {
    const fetchImpl = stubFetch();

    for (const loc of [{ lat: null, lon: null }, { lat: 12.34, lon: null }, { lat: null, lon: 56.78 }]) {
      expect(await getWeather(makeD1(), loc, LA, { fetchImpl, now: () => NOW })).toBeNull();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('getWeather result', () => {
  it('reads the temperatures, rounded, and stamps the time', async () => {
    const weather = await weatherFor(forecast({ temp: 58.4, high: 63.5, low: 51.1, code: 3 }));

    expect(weather).toEqual({
      tempF: 58, code: 3, label: 'Cloudy', icon: 'cloudy',
      highF: 64, lowF: 51,
      precipNote: null,
      fetchedAt: '2026-10-22T21:10:00.000Z',
    });
  });

  it('shows a temperature that rounds to zero as 0, not -0', async () => {
    const weather = await weatherFor(forecast({ temp: -0.4, low: -0.2 }));

    expect(Object.is(weather?.tempF, 0)).toBe(true);
    expect(Object.is(weather?.lowF, 0)).toBe(true);
  });

  it.each([
    [0, 'clear', 'Clear'],
    [1, 'clear', 'Clear'],
    [2, 'partly', 'Partly cloudy'],
    [3, 'cloudy', 'Cloudy'],
    [45, 'fog', 'Fog'],
    [48, 'fog', 'Fog'],
    [51, 'drizzle', 'Drizzle'],
    [57, 'drizzle', 'Drizzle'],
    [61, 'rain', 'Rain'],
    [67, 'rain', 'Rain'],
    [80, 'rain', 'Rain'],
    [82, 'rain', 'Rain'],
    [71, 'snow', 'Snow'],
    [77, 'snow', 'Snow'],
    [86, 'snow', 'Snow'],
    [95, 'storm', 'Storms'],
    [99, 'storm', 'Storms'],
    [4, 'cloudy', 'Cloudy'], // not a code Open-Meteo sends: the neutral icon
  ])('maps WMO codes to icons: %i is %s', async (code, icon, label) => {
    const weather = await weatherFor(forecast({ code }));

    expect(weather).toMatchObject({ code, icon, label });
  });
});

describe('precipNote', () => {
  it('precipNote picks first hour ≥ 50', async () => {
    // Hour 12 is already over at 14:10, and 18 is under the threshold; 15 is the first that counts.
    const weather = await weatherFor(forecast({ hours: { 12: [90, 61], 15: [60, 61], 16: [80, 63], 18: [49, 61] } }));

    expect(weather?.precipNote).toBe('Rain after 3pm');
  });

  it('counts the current hour and a probability of exactly 50', async () => {
    const weather = await weatherFor(forecast({ hours: { 14: [50, 61] } }));

    expect(weather?.precipNote).toBe('Rain after 2pm');
  });

  it('is null when no hour from now to midnight reaches 50', async () => {
    const weather = await weatherFor(forecast({ hours: { 9: [100, 61], 20: [49, 61] } }));

    expect(weather?.precipNote).toBeNull();
  });

  it.each([
    [0, '12am'],
    [11, '11am'],
    [12, '12pm'],
    [13, '1pm'],
    [23, '11pm'],
  ])('writes hour %i as %s', async (hour, text) => {
    // Early in the day, so every hour is still ahead.
    const weather = await weatherFor(forecast({ hours: { [hour]: [70, 61] } }), { now: Date.UTC(2026, 9, 22, 7, 0) });

    expect(weather?.precipNote).toBe(`Rain after ${text}`);
  });

  it.each([
    [51, 'Drizzle'],
    [61, 'Rain'],
    [80, 'Rain'],
    [71, 'Snow'],
    [85, 'Snow'],
    [95, 'Storms'],
    [3, 'Rain'], // an hour that is only "likely wet" by probability: rain, the common case
  ])('names the kind from that hour\'s code: %i is %s', async (code, kind) => {
    const weather = await weatherFor(forecast({ hours: { 15: [60, code] } }));

    expect(weather?.precipNote).toBe(`${kind} after 3pm`);
  });

  it('reads "now" in the requested time zone', async () => {
    // 21:10Z on the 22nd is already 06:10 on the 23rd in Tokyo.
    const body = forecast({ date: '2026-10-23', hours: { 5: [90, 61], 7: [60, 71] } });

    const weather = await weatherFor(body, { tz: 'Asia/Tokyo' });

    expect(weather?.precipNote).toBe('Snow after 7am');
  });

  it('ignores hours that are not on the local day', async () => {
    const body = forecast({ date: '2026-10-23', hours: { 15: [90, 61] } });

    const weather = await weatherFor(body); // still the 22nd in Los Angeles

    expect(weather?.precipNote).toBeNull();
  });
});

describe('cache', () => {
  it('serves cache within 30 min', async () => {
    const db = makeD1();
    const fetchImpl = stubFetch(jsonResponse(forecast({ temp: 58 })), jsonResponse(forecast({ temp: 70 })));

    const first = await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW });
    const later = await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW + 29 * MINUTE + 59_000 });

    expect(later).toEqual(first);
    expect(first?.tempF).toBe(58);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const refreshed = await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW + 30 * MINUTE });

    expect(refreshed?.tempF).toBe(70);
    expect(refreshed?.fetchedAt).toBe(new Date(NOW + 30 * MINUTE).toISOString());
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('keeps one row, under the key "weather", that is fresh for 30 minutes', async () => {
    const db = makeD1();
    const fetchImpl = stubFetch(jsonResponse(forecast()), jsonResponse(forecast()));

    await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW });
    await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW + 31 * MINUTE });

    const { results } = await db.prepare('SELECT key, expires_at FROM cache').all();
    expect(results).toEqual([{ key: 'weather', expires_at: new Date(NOW + 61 * MINUTE).toISOString() }]);
  });

  describe('when Open-Meteo cannot be read', () => {
    const failures: [string, () => Response | Error][] = [
      ['a network error', () => new Error('fetch failed')],
      ['an HTTP 503', () => jsonResponse({ error: true, reason: 'down' }, 503)],
      ['a reply that is not JSON', () => new Response('<html>oops</html>', { status: 200 })],
      ['a reply without the current temperature', () => jsonResponse({ ...forecast(), current: {} })],
      ['a reply without the daily high', () => jsonResponse({ ...forecast(), daily: { temperature_2m_min: [50] } })],
      ['a reply without hourly data', () => jsonResponse({ ...forecast(), hourly: undefined })],
    ];

    it.each(failures)('serves the last cached weather on %s', async (_name, failure) => {
      const db = makeD1();
      const fetchImpl = stubFetch(jsonResponse(forecast({ temp: 58 })), failure());
      const first = await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW });

      const later = await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW + 31 * MINUTE });

      expect(later).toEqual(first);
      expect(later?.fetchedAt).toBe(new Date(NOW).toISOString());
    });

    it.each(failures)('is null on %s when nothing is cached', async (_name, failure) => {
      const weather = await getWeather(makeD1(), LOC, LA, { fetchImpl: stubFetch(failure()), now: () => NOW });

      expect(weather).toBeNull();
    });

    it('tries again on the next call, and then replaces the old weather', async () => {
      const db = makeD1();
      const fetchImpl = stubFetch(jsonResponse(forecast({ temp: 58 })), new Error('fetch failed'), jsonResponse(forecast({ temp: 61 })));
      await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW });
      await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW + 31 * MINUTE });

      const recovered = await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW + 32 * MINUTE });

      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(recovered?.tempF).toBe(61);
    });
  });

  describe('for a different place', () => {
    it('refetches rather than serving another location\'s weather', async () => {
      const db = makeD1();
      const fetchImpl = stubFetch(jsonResponse(forecast({ temp: 58 })), jsonResponse(forecast({ temp: 40 })));
      await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW });

      const moved = await getWeather(db, { lat: 22.22, lon: 33.33 }, LA, { fetchImpl, now: () => NOW + MINUTE });

      expect(moved?.tempF).toBe(40);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('refetches when the time zone changes, since "today" is a different day', async () => {
      const db = makeD1();
      const fetchImpl = stubFetch(jsonResponse(forecast({ temp: 58 })), jsonResponse(forecast({ temp: 40, date: '2026-10-23' })));
      await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW });

      const other = await getWeather(db, LOC, 'Asia/Tokyo', { fetchImpl, now: () => NOW + MINUTE });

      expect(other?.tempF).toBe(40);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('is null on an error, not the old place\'s weather', async () => {
      const db = makeD1();
      const fetchImpl = stubFetch(jsonResponse(forecast()), new Error('fetch failed'));
      await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW });

      const moved = await getWeather(db, { lat: 22.22, lon: 33.33 }, LA, { fetchImpl, now: () => NOW + 31 * MINUTE });

      expect(moved).toBeNull();
    });
  });

  describe('with a cache row it cannot use', () => {
    const store = (db: D1Database, value: string) =>
      db.prepare('INSERT INTO cache (key, value, expires_at) VALUES (?, ?, ?)')
        .bind('weather', value, new Date(NOW + 10 * MINUTE).toISOString())
        .run();

    it.each([
      ['text that is not JSON', 'not json'],
      ['JSON of the wrong shape', '[1, 2, 3]'],
      ['a weather missing a field', JSON.stringify({ lat: 12.34, lon: 56.78, tz: LA, weather: { tempF: 58 } })],
    ])('treats %s as no cache', async (_name, value) => {
      const db = makeD1();
      await store(db, value);
      const fetchImpl = stubFetch(jsonResponse(forecast({ temp: 61 })));

      const weather = await getWeather(db, LOC, LA, { fetchImpl, now: () => NOW });

      expect(weather?.tempF).toBe(61);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });
});

describe('getWeather time limit', () => {
  it('gives up on a request that outlasts the limit it was given, and serves the cache or null', async () => {
    // A fetch that never answers, and fails the way a real one does when its signal fires.
    const hang = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
        }),
    );

    const weather = await getWeather(makeD1(), LOC, LA, { fetchImpl: hang, now: () => NOW, timeoutMs: 20 });

    expect(weather).toBeNull();
    expect(hang).toHaveBeenCalledTimes(1);
  });
});

describe('readCachedWeather', () => {
  const seed = async (db: D1Database, temp = 58) => {
    await getWeather(db, LOC, LA, { fetchImpl: stubFetch(jsonResponse(forecast({ temp }))), now: () => NOW });
  };
  /** A fetch that fails the test if anything calls it. */
  const noFetch = () => vi.stubGlobal('fetch', vi.fn(() => { throw new Error('readCachedWeather must not fetch'); }));

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the cached forecast for the place, however old, without fetching', async () => {
    const db = makeD1();
    await seed(db);
    noFetch();

    const fresh = await readCachedWeather(db, LOC, LA);
    await db.prepare('UPDATE cache SET expires_at = ?').bind(new Date(NOW - 24 * 60 * MINUTE).toISOString()).run();
    const stale = await readCachedWeather(db, LOC, LA);

    expect(fresh?.tempF).toBe(58);
    expect(stale).toEqual(fresh);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('is null when the location is not set, nothing is cached, or the cache is for another place', async () => {
    const db = makeD1();
    expect(await readCachedWeather(db, LOC, LA)).toBeNull();

    await seed(db);
    expect(await readCachedWeather(db, { lat: null, lon: null }, LA)).toBeNull();
    expect(await readCachedWeather(db, { lat: 12.34, lon: null }, LA)).toBeNull();
    expect(await readCachedWeather(db, { lat: 22.22, lon: 33.33 }, LA)).toBeNull();
    expect(await readCachedWeather(db, LOC, 'Asia/Tokyo')).toBeNull();
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['JSON of the wrong shape', '[1, 2, 3]'],
    ['a weather missing a field', JSON.stringify({ lat: 12.34, lon: 56.78, tz: LA, weather: { tempF: 58 } })],
  ])('is null for %s', async (_name, value) => {
    const db = makeD1();
    await db.prepare('INSERT INTO cache (key, value, expires_at) VALUES (?, ?, ?)').bind('weather', value, new Date(NOW).toISOString()).run();

    expect(await readCachedWeather(db, LOC, LA)).toBeNull();
  });

  it('is null, and does not throw, when the database fails', async () => {
    const broken = {
      prepare: () => {
        throw new Error('D1_ERROR: database is down');
      },
    } as unknown as D1Database;

    await expect(readCachedWeather(broken, LOC, LA)).resolves.toBeNull();
  });
});
