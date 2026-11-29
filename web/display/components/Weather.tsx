import type { ComponentChildren } from 'preact';
import type { Weather as WeatherData } from '@shared/types';

/**
 * The server keeps serving the last forecast it has when Open-Meteo cannot be reached, and says when
 * it was fetched. Past this age the temperature and "Rain after 3pm" are more likely wrong than
 * useful, so the weather is left off rather than shown as current.
 */
const WEATHER_MAX_AGE_MS = 3 * 3_600_000;

const CLOUD = 'M14 30a9 9 0 0 1 1.6-17.9A12 12 0 0 1 38 16a7 7 0 0 1-1 14H14z';
const RAYS = [0, 45, 90, 135, 180, 225, 270, 315].map((angle) => {
  const rad = (angle * Math.PI) / 180;
  const at = (r: number) => `${(24 + r * Math.cos(rad)).toFixed(1)} ${(24 + r * Math.sin(rad)).toFixed(1)}`;
  return `M${at(13)}L${at(18)}`;
});

// Still pictures, drawn here: the display asks no one but its own Worker for anything, and an
// animated icon is a bad idea on this hardware (PRD 7.4).
const cloud = (fill = '#c9ced4') => <path d={CLOUD} fill={fill} />;
const strokes = (d: string, color: string, width: number) => (
  <path d={d} stroke={color} stroke-width={width} stroke-linecap="round" fill="none" />
);
const SUN = '#f2c14e';
const RAIN = '#7fb2e5';

// Functions, so each render builds its own elements.
const ICONS: Record<WeatherData['icon'], () => ComponentChildren> = {
  clear: () => (
    <>
      <circle cx="24" cy="24" r="8" fill={SUN} />
      {strokes(RAYS.join(''), SUN, 3)}
    </>
  ),
  partly: () => (
    <>
      <circle cx="16" cy="16" r="7" fill={SUN} />
      {strokes('M16 4v3M4 16h3M7.5 7.5l2 2M24.5 7.5l-2 2', SUN, 2.5)}
      <g transform="translate(6 10) scale(.85)">{cloud()}</g>
    </>
  ),
  cloudy: () => cloud(),
  fog: () => (
    <>
      {cloud()}
      {strokes('M12 36h24M16 42h16', '#9aa1a9', 3)}
    </>
  ),
  drizzle: () => (
    <>
      {cloud()}
      {strokes('M17 36l-1 3M25 36l-1 3M33 36l-1 3', RAIN, 3)}
    </>
  ),
  rain: () => (
    <>
      {cloud()}
      {strokes('M17 35l-2 6M25 35l-2 6M33 35l-2 6', RAIN, 3)}
    </>
  ),
  snow: () => (
    <>
      {cloud()}
      <circle cx="16" cy="38" r="2.2" fill="#e6f0fa" />
      <circle cx="24" cy="42" r="2.2" fill="#e6f0fa" />
      <circle cx="32" cy="38" r="2.2" fill="#e6f0fa" />
    </>
  ),
  storm: () => (
    <>
      {cloud('#9aa1a9')}
      <path d="M26 31l-7 10h5l-2 7 9-12h-5z" fill={SUN} />
    </>
  ),
};

/** The forecast, or null when there is none or it is too old to be believed (see `WEATHER_MAX_AGE_MS`). */
export function freshWeather(weather: WeatherData | null, nowMs: number): WeatherData | null {
  if (weather === null) return null;
  const fetched = Date.parse(weather.fetchedAt);
  return Number.isFinite(fetched) && nowMs - fetched <= WEATHER_MAX_AGE_MS ? weather : null;
}

/** The current temperature, a picture, the rain note (or what it is like) and today's high and low. Null: nothing shown. */
export function Weather({ weather: forecast, nowMs }: { weather: WeatherData | null; nowMs: number }) {
  const weather = freshWeather(forecast, nowMs);
  if (weather === null) return null;
  return (
    <div class="weather">
      <svg viewBox="0 0 48 48" aria-hidden="true">{(ICONS[weather.icon] ?? ICONS.cloudy)()}</svg>
      <b>{`${weather.tempF}°`}</b>
      <span>{`${weather.precipNote ?? weather.label} · H ${weather.highF} · L ${weather.lowF}`}</span>
    </div>
  );
}
