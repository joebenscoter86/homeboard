// The frame's heartbeat: the display page posts `{ appVersion, kiosk }` every 60 s (the contract is
// in the overview plan and in shared/types.ts). This module checks the body and stores it. The alert
// check (alerts.ts) and the soak summary (soak.ts) read what is stored here, and the health cron
// prunes it (db/prune.ts).
import { isDarkStrategy, isPirState } from '../shared/kiosk';
import type { HeartbeatBody, KioskHealth } from '../shared/types';

/** A version string is a few characters; this only stops a bad client from filling the table. */
const MAX_VERSION_LENGTH = 64;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isVersion = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_VERSION_LENGTH;

/** A fresh object holding exactly the contract's fields, or undefined if any is missing or the wrong type. */
function parseKiosk(raw: unknown): KioskHealth | undefined {
  if (!isRecord(raw)) return undefined;
  const { socTempC, freeMemMb, uptimeS, kioskVersion, pir, darkStrategy } = raw;
  if (socTempC !== null && !isFiniteNumber(socTempC)) return undefined;
  if (!isFiniteNumber(freeMemMb) || !isFiniteNumber(uptimeS) || !isVersion(kioskVersion)) return undefined;
  if (!isPirState(pir) || !isDarkStrategy(darkStrategy)) return undefined;
  return { socTempC, freeMemMb, uptimeS, kioskVersion, pir, darkStrategy };
}

/**
 * The heartbeat in `body`, checked strictly against the contract, or null if it is malformed. Keys the
 * contract does not name are dropped, and `kiosk` must be present, as an object or as null.
 */
export function parseHeartbeat(body: unknown): HeartbeatBody | null {
  if (!isRecord(body) || !isVersion(body.appVersion) || !Object.hasOwn(body, 'kiosk')) return null;
  if (body.kiosk === null) return { appVersion: body.appVersion, kiosk: null };
  const kiosk = parseKiosk(body.kiosk);
  return kiosk ? { appVersion: body.appVersion, kiosk } : null;
}

/** The shortest gap between two stored beats from one device. The frame beats every 60 s, so a beat closer than this is not its own. */
export const HEARTBEAT_MIN_GAP_MS = 30_000;

/**
 * Stores the heartbeat as of `at` (an ISO timestamp, the server's clock) and records the versions on the
 * device. `kiosk_version` is only changed by a beat that has a kiosk. A beat less than
 * `HEARTBEAT_MIN_GAP_MS` after the device's last stored one changes nothing (this includes two in the
 * same millisecond; a beat older than the stored ones, which the server's own clock never makes, is judged against the beats before it), and the answer is false; otherwise true. The check and the writes are one batch,
 * so simultaneous beats cannot both be stored.
 */
export async function storeHeartbeat(db: D1Database, deviceId: string, beat: HeartbeatBody, at: string): Promise<boolean> {
  const { kiosk } = beat;
  const tooSoon = new Date(Date.parse(at) - HEARTBEAT_MIN_GAP_MS).toISOString();
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO heartbeats (device_id, at, uptime_s, soc_temp_c, free_mem_mb, dark_strategy, pir, app_version)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM heartbeats WHERE device_id = ? AND at > ? AND at <= ?)
         ON CONFLICT (device_id, at) DO NOTHING`,
      )
      .bind(
        deviceId, at, kiosk?.uptimeS ?? null, kiosk?.socTempC ?? null, kiosk?.freeMemMb ?? null,
        kiosk?.darkStrategy ?? null, kiosk?.pir ?? null, beat.appVersion, deviceId, tooSoon, at,
      ),
    db
      .prepare(
        `UPDATE devices SET app_version = ?, kiosk_version = COALESCE(?, kiosk_version) WHERE id = ?
         AND EXISTS (SELECT 1 FROM heartbeats WHERE device_id = ? AND at = ?)`,
      )
      .bind(beat.appVersion, kiosk?.kioskVersion ?? null, deviceId, deviceId, at),
  ]);
  return (inserted?.meta.changes ?? 0) > 0;
}
