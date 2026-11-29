// The soak summary: what plan 02 reads to decide whether the frame survived its week on the fridge
// (`GET /api/app/devices/:id/soak?days=N`, contract in the overview plan). `summarizeSoak` is pure,
// so the rules are tested without a database; `loadSoak` reads the rows and calls it.
import { fromDb, type HeartbeatRow, type SyncRunRow } from '../db/rows';
import type { Settings } from '../db/settings';
import type { SoakSummary } from '../shared/types';
import { localDate, zonedToUtc } from '../time/tz';
import { addDays } from './clock';

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
/** A stretch with no successful sync counts once it is longer than this. */
const STALE_MS = 10 * MIN_MS;
/** The page reloads itself at 03:00 and is back within ten minutes; a heartbeat gap in there is planned. */
const RELOAD = { from: '03:00', to: '03:10' };

export interface SoakWindow {
  /** Epoch ms. */
  from: number;
  to: number;
}

export interface SoakOptions {
  tz: string;
  /** The night, as clock times that may run past midnight (22:30 to 06:00). Excluded for a screen-sleep frame. */
  nightWindow?: { from: string; to: string };
  /** The device's id, for the summary of a device with no heartbeats; otherwise the rows' own is used. */
  deviceId?: string;
  /**
   * When the device was paired (epoch ms). With no heartbeat from before the window, the time before
   * pairing is not the frame's silence. Without it, the frame is taken to have been there from the window's start.
   */
  pairedAt?: number;
}

/** [start, end) in epoch ms. */
type Interval = readonly [start: number, end: number];

/**
 * The planned reload of each local day the window touches (and the day before it, whose night runs
 * into the window), and, when `night` is given, each of those days' nights. Placed with `zonedToUtc`,
 * so a day with a clock change puts them at the right instants. Sorted by start.
 */
function plannedIntervals(window: SoakWindow, tz: string, night?: { from: string; to: string }): Interval[] {
  const intervals: Interval[] = [];
  const last = localDate(window.to, tz);
  for (let date = addDays(localDate(window.from, tz), -1); date <= last; date = addDays(date, 1)) {
    intervals.push([Date.parse(zonedToUtc(date, RELOAD.from, tz)), Date.parse(zonedToUtc(date, RELOAD.to, tz))]);
    if (night) {
      const endDate = night.from < night.to ? date : addDays(date, 1);
      intervals.push([Date.parse(zonedToUtc(date, night.from, tz)), Date.parse(zonedToUtc(endDate, night.to, tz))]);
    }
  }
  return intervals.sort((a, b) => a[0] - b[0]);
}

/** How much of [start, end) the intervals cover, counting any stretch covered twice once. */
function coveredMs(start: number, end: number, intervals: readonly Interval[]): number {
  let covered = 0;
  let cursor = start;
  for (const [from, to] of intervals) {
    if (from >= end) break;
    const lo = Math.max(from, cursor);
    const hi = Math.min(to, end);
    if (hi > lo) {
      covered += hi - lo;
      cursor = hi;
    }
  }
  return covered;
}

/**
 * Stretches of more than 10 min with no successful sync that end inside the window. A run is successful
 * when it finished with no failed calendar. A stretch that began before the window is measured in full,
 * from the newest success before it (the loader passes it in `runs`), so one that straddles the window's
 * start counts in the window it ends in; older successes are ignored. With no success before the window,
 * counting starts at the first run on record (a young deployment, or history already pruned, did not
 * fail to sync), or at the window's start if there is none. It runs on to the end of the window, so a
 * sync that has stopped counts.
 */
function staleStretches(runs: readonly SyncRunRow[], window: SoakWindow): number {
  const finishes = runs
    .filter((run) => run.finishedAt !== null && run.failedCalendars === 0)
    .map((run) => Date.parse(run.finishedAt!));
  const lastBefore = finishes.filter((ms) => ms < window.from).reduce<number | undefined>((a, b) => (a === undefined ? b : Math.max(a, b)), undefined);
  const inWindow = finishes.filter((ms) => ms >= window.from && ms <= window.to).sort((a, b) => a - b);

  const starts = runs.map((run) => Date.parse(run.startedAt)).filter((ms) => ms <= window.to);
  let previous = lastBefore ?? (starts.length > 0 ? starts.reduce((a, b) => Math.min(a, b)) : window.from);

  let count = 0;
  for (const ms of [...inWindow, window.to]) {
    if (ms - previous > STALE_MS) count++;
    previous = ms;
  }
  return count;
}

/**
 * Summarizes one device's heartbeats (`rows`, in any order) and the server's sync runs over the window.
 * Only heartbeats inside the window are counted, but `rows` should also hold the newest one from before it
 * (see `loadSoak`), and `syncRuns` the newest run from before it.
 *
 * `maxGapMin` is the longest time without a heartbeat that ends inside the window. Each gap runs from one
 * heartbeat to the next, and the last runs to the end of the window, so a frame that has fallen silent
 * shows. The first starts at the newest heartbeat from before the window, so a gap that straddles the
 * window's start counts in full, in the window it ends in. With no heartbeat from before the window it
 * starts at the window's start, but never before `opts.pairedAt`; with no heartbeat in the window at all,
 * the last gap runs to the window's end. A frame that was already silent when the window opened reads as
 * silent. Gaps leave out the 03:00 to 03:10 reload and, for a gap that starts at a heartbeat reporting
 * `screen-sleep` (the page is paused all night), the night window.
 */
export function summarizeSoak(
  rows: readonly HeartbeatRow[], syncRuns: readonly SyncRunRow[], window: SoakWindow, opts: SoakOptions,
): SoakSummary {
  const sorted = rows
    .map((row) => ({ row, ms: Date.parse(row.at) }))
    .filter(({ ms }) => Number.isFinite(ms))
    .sort((a, b) => a.ms - b.ms);
  const beats = sorted.filter(({ ms }) => ms >= window.from && ms <= window.to);
  const before = sorted.filter(({ ms }) => ms < window.from).at(-1);

  // The gap that opens the window, as if a heartbeat were sent at its start. It is as long as the
  // window when nothing was sent, and empty (negative) if the device was paired after the first beat.
  const openedAt = before?.ms ?? window.from;
  const opening = { ms: Math.max(openedAt, opts.pairedAt ?? openedAt), darkStrategy: before?.row.darkStrategy ?? null };

  const span = { from: Math.min(window.from, opening.ms), to: window.to }; // the opening gap may start before the window
  const reloads = plannedIntervals(span, opts.tz);
  const withNights = opts.nightWindow ? plannedIntervals(span, opts.tz, opts.nightWindow) : reloads;
  let maxGapMs = 0;
  const gapStarts = [opening, ...beats.map(({ row, ms }) => ({ ms, darkStrategy: row.darkStrategy }))];
  gapStarts.forEach(({ ms, darkStrategy }, i) => {
    const end = gapStarts[i + 1]?.ms ?? window.to;
    if (end - ms <= maxGapMs) return; // exclusions only shorten a gap, so this one cannot be the longest
    const planned = darkStrategy === 'screen-sleep' ? withNights : reloads;
    maxGapMs = Math.max(maxGapMs, end - ms - coveredMs(ms, end, planned));
  });

  let uptimeResets = 0;
  let previousUptime: number | null = null;
  for (const { row } of beats) {
    if (row.uptimeS === null) continue;
    if (previousUptime !== null && row.uptimeS < previousUptime) uptimeResets++;
    previousUptime = row.uptimeS;
  }

  const temps = beats.flatMap(({ row }) => (row.socTempC === null ? [] : [row.socTempC]));

  return {
    deviceId: opts.deviceId ?? rows[0]?.deviceId ?? '',
    from: new Date(window.from).toISOString(),
    to: new Date(window.to).toISOString(),
    heartbeats: beats.length,
    maxGapMin: Math.round((maxGapMs / MIN_MS) * 10) / 10,
    maxSocTempC: temps.length > 0 ? temps.reduce((a, b) => Math.max(a, b)) : null,
    uptimeResets,
    staleStretches: staleStretches(syncRuns, window),
  };
}

/**
 * The summary of the last `days` days up to `now` for one device, or null if there is no such device
 * (a revoked one still has its history). The night window is the brightness setting's, from `darkFrom` to `dayFrom`.
 *
 * Besides what the window holds it reads the newest heartbeat from before it, the newest sync run and the
 * newest successful one, and when the device was paired: without them the start of the window would be
 * blind, and a frame or a sync that was already dead when it opened would read as a pass.
 */
export async function loadSoak(
  db: D1Database, deviceId: string, { days, now, settings }: { days: number; now: number; settings: Settings },
): Promise<SoakSummary | null> {
  const device = await db.prepare('SELECT created_at FROM devices WHERE id = ?').bind(deviceId).first<{ created_at: string }>();
  if (!device) return null;
  const window = { from: now - days * DAY_MS, to: now };
  const [fromIso, toIso] = [new Date(window.from).toISOString(), new Date(window.to).toISOString()];

  const [previousBeat, beats, previousRun, previousSuccess, runs] = await Promise.all([
    db
      .prepare('SELECT * FROM heartbeats WHERE device_id = ? AND at < ? ORDER BY at DESC LIMIT 1')
      .bind(deviceId, fromIso)
      .all<Record<string, unknown>>(),
    db
      .prepare('SELECT * FROM heartbeats WHERE device_id = ? AND at >= ? AND at <= ? ORDER BY at')
      .bind(deviceId, fromIso, toIso)
      .all<Record<string, unknown>>(),
    db
      .prepare('SELECT * FROM sync_runs WHERE started_at < ? ORDER BY started_at DESC LIMIT 1')
      .bind(fromIso)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        'SELECT * FROM sync_runs WHERE started_at < ? AND finished_at IS NOT NULL AND failed_calendars = 0 ORDER BY started_at DESC LIMIT 1',
      )
      .bind(fromIso)
      .all<Record<string, unknown>>(),
    db
      .prepare('SELECT * FROM sync_runs WHERE started_at >= ? AND started_at <= ?')
      .bind(fromIso, toIso)
      .all<Record<string, unknown>>(),
  ]);
  return summarizeSoak(
    [...previousBeat.results, ...beats.results].map((raw) => fromDb<HeartbeatRow>(raw)),
    [...previousRun.results, ...previousSuccess.results, ...runs.results].map((raw) => fromDb<SyncRunRow>(raw)),
    window,
    {
      tz: settings.timezone,
      nightWindow: { from: settings.brightness.darkFrom, to: settings.brightness.dayFrom },
      deviceId,
      pairedAt: Date.parse(device.created_at),
    },
  );
}
