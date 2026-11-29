// Alerts for Joe when the frame or the sync misbehaves. The 5-minute health cron calls
// `evaluateAlerts`, which looks for three conditions and keeps one row in `alerts` per incident:
//
// - `heartbeat`: a frame has been silent for more than 30 min while the family is awake;
// - `sync`: a calendar has been failing to sync for more than 15 min;
// - `heat`: a frame's SoC has been above 70 °C for the last 10 min.
//
// An incident opens when its condition starts, is notified once, and resolves when the condition
// clears. `notified_at` is set only when the send succeeded, so a failed send is retried on the next
// run. Messages say what is wrong, never which frame or calendar: ntfy is a third party's server.
import { fromDb, type AlertRow } from '../db/rows';
import type { Settings } from '../db/settings';
import type { AlertFn } from '../shell/alert';
import { localDate, localMinutes, zonedToUtc } from '../time/tz';
import { addDays, clockMinutes, inClockWindow } from './clock';

const MIN_MS = 60_000;
const HEARTBEAT_GAP_MS = 30 * MIN_MS;
const SYNC_FAILING_MS = 15 * MIN_MS;
const HEAT_WINDOW_MS = 10 * MIN_MS;
const HEAT_ABOVE_C = 70;
const HEAT_MIN_SAMPLES = 2;

export interface AlertDeps {
  db: D1Database;
  /** Epoch ms. Injected so tests can pick the time of day. */
  now: number;
  settings: Settings;
  alert: AlertFn;
}

/** A condition that holds right now. `subject` is what the incident is about: a device or a calendar id. */
interface Condition {
  subject: string;
  title: string;
  message: string;
}

/** What one check found: the conditions that hold, and the subjects whose open incidents have recovered. */
interface Verdict {
  active: Condition[];
  recovered: string[];
}

/** A check gets the subjects that have an open incident of its kind. */
type Check = (deps: AlertDeps, open: ReadonlySet<string>) => Promise<Verdict>;

const minutes = (ms: number): number => Math.floor(ms / MIN_MS);

/** Incidents that hold no longer: the open subjects the check did not find still active. */
const clearedOf = (open: ReadonlySet<string>, active: Condition[]): string[] => {
  const still = new Set(active.map((c) => c.subject));
  return [...open].filter((subject) => !still.has(subject));
};

/**
 * When today's alert window opened, as an instant, if `now` is inside the window; otherwise null.
 * A window that runs past midnight and is entered before it opened today opened yesterday.
 */
function windowOpenedAt(now: number, window: Settings['alertWindow'], tz: string): number | null {
  const minute = localMinutes(now, tz);
  const from = clockMinutes(window.from);
  if (!inClockWindow(minute, from, clockMinutes(window.to))) return null;
  const today = localDate(now, tz);
  return Date.parse(zonedToUtc(minute >= from ? today : addDays(today, -1), window.from, tz));
}

interface DeviceBeat {
  id: string;
  created_at: string;
  revoked_at: string | null;
  last_beat: string | null;
}

/**
 * A frame is silent when its gap clock passes 30 min inside the alert window. The clock starts at the
 * later of its last heartbeat (or its pairing, if it has sent none) and the moment the window opened:
 * a frame that sleeps overnight, and so sends nothing, is not late at 06:00. Outside the window nothing
 * is opened. Open incidents recover when the frame has sent a heartbeat in the last 30 min, or is revoked.
 */
const checkHeartbeats: Check = async ({ db, now, settings }, open) => {
  const { results } = await db
    .prepare(
      `SELECT d.id, d.created_at, d.revoked_at, (SELECT MAX(at) FROM heartbeats WHERE device_id = d.id) AS last_beat
       FROM devices d`,
    )
    .all<DeviceBeat>();
  const openedAt = windowOpenedAt(now, settings.alertWindow, settings.timezone);

  const active: Condition[] = [];
  const recovered: string[] = [];
  const live = new Set<string>();
  for (const device of results) {
    if (device.revoked_at) continue; // its open incident, if any, recovers below
    live.add(device.id);
    const lastBeat = device.last_beat === null ? null : Date.parse(device.last_beat);
    if (lastBeat !== null && now - lastBeat <= HEARTBEAT_GAP_MS) {
      if (open.has(device.id)) recovered.push(device.id);
      continue;
    }
    if (openedAt === null) continue;
    const gapStart = Math.max(lastBeat ?? Date.parse(device.created_at), openedAt);
    if (now - gapStart > HEARTBEAT_GAP_MS) {
      active.push({
        subject: device.id,
        title: 'Homeboard: frame offline',
        message: `No heartbeat for ${minutes(now - gapStart)} min.`,
      });
    }
  }
  for (const subject of open) if (!live.has(subject)) recovered.push(subject); // revoked, or gone
  return { active, recovered };
};

interface FailingCalendar {
  id: string;
  failing_since: string;
  last_error: string | null;
}

/** The failure as sync.ts records it: an HTTP status, or a fixed word such as `timeout`. Anything else is left out. */
function describeFailure(lastError: string | null): string {
  if (lastError !== null && /^\d{3}$/.test(lastError)) return ` (status ${lastError})`;
  if (lastError !== null && /^[a-z-]{1,20}$/.test(lastError)) return ` (${lastError})`;
  return '';
}

/** A calendar that is shown and has been failing for more than 15 min. The alert window does not apply. */
const checkSync: Check = async ({ db, now }, open) => {
  const { results } = await db
    .prepare("SELECT id, failing_since, last_error FROM calendars WHERE display_mode != 'hidden' AND failing_since IS NOT NULL")
    .all<FailingCalendar>();

  const active = results
    .filter((cal) => now - Date.parse(cal.failing_since) > SYNC_FAILING_MS)
    .map((cal) => ({
      subject: cal.id,
      title: 'Homeboard: calendar sync failing',
      message: `A calendar has failed to sync for ${minutes(now - Date.parse(cal.failing_since))} min${describeFailure(cal.last_error)}.`,
    }));
  return { active, recovered: clearedOf(open, active) };
};

/**
 * A frame is hot when it sent at least two heartbeats in the last 10 min and every one reads above
 * 70 °C. A beat with no reading is not hot. The alert window does not apply: heat does not wait for morning.
 */
const checkHeat: Check = async ({ db, now }, open) => {
  const { results } = await db
    .prepare('SELECT device_id, soc_temp_c FROM heartbeats WHERE at >= ? ORDER BY at')
    .bind(new Date(now - HEAT_WINDOW_MS).toISOString())
    .all<{ device_id: string; soc_temp_c: number | null }>();

  const byDevice = new Map<string, (number | null)[]>();
  for (const row of results) {
    const temps = byDevice.get(row.device_id) ?? [];
    temps.push(row.soc_temp_c);
    byDevice.set(row.device_id, temps);
  }

  const active: Condition[] = [];
  for (const [subject, temps] of byDevice) {
    const hot = temps.filter((t): t is number => t !== null && t > HEAT_ABOVE_C);
    if (temps.length < HEAT_MIN_SAMPLES || hot.length !== temps.length) continue;
    active.push({
      subject,
      title: 'Homeboard: frame running hot',
      message: `Temperature has stayed above ${HEAT_ABOVE_C} °C for ${minutes(HEAT_WINDOW_MS)} min (now ${Math.round(hot.at(-1)!)} °C).`,
    });
  }
  return { active, recovered: clearedOf(open, active) };
};

/** In the order they are checked, and the order `evaluateAlerts` reports them. */
const CHECKS: readonly (readonly [kind: string, check: Check])[] = [
  ['heartbeat', checkHeartbeats],
  ['sync', checkSync],
  ['heat', checkHeat],
];

/** Sends one message. A send that fails, or throws, counts as not sent; only the error's name is logged. */
async function send(alert: AlertFn, title: string, message: string): Promise<boolean> {
  try {
    return await alert(title, message);
  } catch (err) {
    console.error('Alert send failed:', err instanceof Error ? err.name : 'unknown error');
    return false;
  }
}

/**
 * Opens an incident for each condition that has started and resolves the ones that have cleared,
 * and notifies each incident that has not yet been told. Returns the kinds of incident notified in
 * this run, each once, in check order.
 */
export async function evaluateAlerts(deps: AlertDeps): Promise<string[]> {
  const { db, now } = deps;
  const nowIso = new Date(now).toISOString();
  const { results } = await db.prepare('SELECT * FROM alerts WHERE resolved_at IS NULL').all<Record<string, unknown>>();
  const openRows = results.map((raw) => fromDb<AlertRow>(raw));

  const notified: string[] = [];
  for (const [kind, check] of CHECKS) {
    const incidents = new Map(openRows.filter((row) => row.kind === kind).map((row) => [row.subject, row]));
    const { active, recovered } = await check(deps, new Set(incidents.keys()));

    for (const subject of recovered) {
      await db
        .prepare('UPDATE alerts SET resolved_at = ? WHERE kind = ? AND subject = ? AND resolved_at IS NULL')
        .bind(nowIso, kind, subject)
        .run();
    }

    for (const condition of active) {
      const existing = incidents.get(condition.subject);
      if (existing?.notifiedAt) continue; // told already: once per incident
      let openedAt = existing?.openedAt;
      if (openedAt === undefined) {
        openedAt = nowIso;
        await db.prepare('INSERT INTO alerts (kind, subject, opened_at) VALUES (?, ?, ?)').bind(kind, condition.subject, openedAt).run();
      }
      if (!(await send(deps.alert, condition.title, condition.message))) continue;
      await db
        .prepare('UPDATE alerts SET notified_at = ? WHERE kind = ? AND subject = ? AND opened_at = ?')
        .bind(nowIso, kind, condition.subject, openedAt)
        .run();
      if (!notified.includes(kind)) notified.push(kind);
    }
  }
  return notified;
}
