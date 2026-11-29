// Small text formatters for the phone page. Times are passed in as `now` (epoch ms) so they are testable.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** "5 min ago", "3 h ago", "2 d ago"; "never" for no time. A time a little ahead of `now` (a clock slightly off) is "just now". */
export function timeAgo(iso: string | null, now: number): string {
  if (iso === null) return 'never';
  const elapsed = now - Date.parse(iso);
  if (elapsed < MINUTE_MS) return 'just now';
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / HOUR_MS)} h ago`;
  return `${Math.floor(elapsed / DAY_MS)} d ago`;
}

/** Whole `value unit` parts joined, leaving out a part that is zero: "3 h 12 min", "3 h". */
const parts = (...pairs: [number, string][]): string =>
  pairs.filter(([n]) => n > 0).map(([n, unit]) => `${n} ${unit}`).join(' ');

/** A frame's uptime as its two largest units: "2 d 5 h", "3 h 12 min", "45 min". */
export function formatUptime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return 'under a minute';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return parts([days, 'd'], [hours, 'h']);
  return parts([hours, 'h'], [minutes % 60, 'min']);
}

/** How long until `untilIso`, as "3 h 12 min" with a part minute rounded up; null if there is no such time or it has passed. */
export function formatTimeLeft(untilIso: string | null, now: number): string | null {
  if (untilIso === null) return null;
  const left = Date.parse(untilIso) - now;
  if (!(left > 0)) return null;
  const minutes = Math.ceil(left / MINUTE_MS);
  return parts([Math.floor(minutes / 60), 'h'], [minutes % 60, 'min']);
}

/** "209 KB" or "1.5 MB". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
