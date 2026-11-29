// Device management for the phone page (behind Access): arm pairing, see who is asking to pair,
// approve a frame's pairing code, list the frames, revoke one.
import { Hono } from 'hono';
import { hashToken, newDeviceToken } from '../auth/device';
import { fromDb, type DeviceRow } from '../db/rows';
import { getSettings, setSetting } from '../db/settings';
import type { AppEnv } from '../env';
import { readJson } from './input';

const MAX_NAME_LENGTH = 40;
/** How long "Pair a frame" lets frames start pairing (routes/pair.ts). */
export const PAIRING_WINDOW_MS = 10 * 60_000;

/** A device as the phone page sees it: the row without its token hash, and its newest heartbeat (null before the first). */
type DeviceItem = Omit<DeviceRow, 'tokenHash'> & {
  lastHeartbeat: { at: string; socTempC: number | null; uptimeS: number | null } | null;
};

/** The heartbeat columns come back as `hb_*` beside the device's own; they fold into `lastHeartbeat`. */
function deviceItem(raw: Record<string, unknown>): DeviceItem {
  const { hbAt, hbSocTempC, hbUptimeS, ...device } = fromDb<
    Omit<DeviceRow, 'tokenHash'> & { hbAt: string | null; hbSocTempC: number | null; hbUptimeS: number | null }
  >(raw);
  return { ...device, lastHeartbeat: hbAt === null ? null : { at: hbAt, socTempC: hbSocTempC, uptimeS: hbUptimeS } };
}

/** The code uppercased and the name trimmed, or null if either is missing or the name is not 1–40 characters. */
function parseApproval(body: unknown): { code: string; name: string } | null {
  const { code, name } = (body ?? {}) as Record<string, unknown>;
  if (typeof code !== 'string' || typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!code.trim() || trimmed.length < 1 || trimmed.length > MAX_NAME_LENGTH) return null;
  return { code: code.trim().toUpperCase(), name: trimmed };
}

export const appDevicesRoutes = new Hono<AppEnv>();

/**
 * Every device, revoked ones included (`revokedAt` set), each with its newest heartbeat (`lastHeartbeat`:
 * when, and the SoC temperature and uptime if it came from a kiosk). The token hash never leaves the database.
 */
appDevicesRoutes.get('/', async (c) => {
  // The subquery reads the newest `at` of the device off the (device_id, at) primary key.
  const { results } = await c.env.DB
    .prepare(
      `SELECT d.id, d.name, d.created_at, d.last_seen_at, d.app_version, d.kiosk_version, d.revoked_at,
              h.at AS hb_at, h.soc_temp_c AS hb_soc_temp_c, h.uptime_s AS hb_uptime_s
       FROM devices d
       LEFT JOIN heartbeats h ON h.device_id = d.id AND h.at = (SELECT MAX(at) FROM heartbeats WHERE device_id = d.id)
       ORDER BY d.created_at, d.id`,
    )
    .all<Record<string, unknown>>();
  return c.json({ devices: results.map(deviceItem) });
});

/**
 * Opens the pairing window: for the next 10 minutes a frame may start pairing (routes/pair.ts).
 * Arming again moves the end to 10 minutes from now. `{ armedUntil }`.
 */
appDevicesRoutes.post('/arm', async (c) => {
  const armedUntil = new Date(Date.now() + PAIRING_WINDOW_MS).toISOString();
  await setSetting(c.env.DB, 'pairingArmedUntil', armedUntil);
  return c.json({ armedUntil });
});

/** A pairing waiting for its code to be typed in, as the Devices page shows it. Never its code. */
interface PendingPairing {
  createdAt: string;
  expiresAt: string;
  country: string | null;
  network: string | null;
}

/**
 * The pairing window and the frames asking to pair: `{ armedUntil, pending }`. `armedUntil` is null
 * once the window has closed. `pending` lists the unexpired pairings that are not approved yet, oldest
 * first, with where each start came from, so a parent can spot one that is not their own frame. The
 * codes are left out on purpose: the parent has to read the code off the frame and type it.
 */
appDevicesRoutes.get('/pairing', async (c) => {
  const now = Date.now();
  const { pairingArmedUntil } = await getSettings(c.env.DB);
  const armedUntil = pairingArmedUntil !== null && Date.parse(pairingArmedUntil) > now ? pairingArmedUntil : null;
  const { results } = await c.env.DB
    .prepare(
      `SELECT created_at, expires_at, country, network FROM pairings
       WHERE device_id IS NULL AND expires_at > ? ORDER BY created_at, pair_id`,
    )
    .bind(new Date(now).toISOString())
    .all<Record<string, unknown>>();
  return c.json({ armedUntil, pending: results.map((row) => fromDb<PendingPairing>(row)) });
});

/**
 * Approves a pairing code: creates the device and leaves its token in the pairing for the frame's
 * next status poll to collect. 404 for an unknown, expired or already approved code.
 *
 * An approval also closes the pairing window and drops every other pairing still waiting for a
 * code, so one arming pairs one frame: any other frame has to start again, which needs a new arming.
 */
appDevicesRoutes.post('/approve', async (c) => {
  const input = parseApproval(await readJson(c));
  if (!input) return c.json({ error: `code and a name of 1 to ${MAX_NAME_LENGTH} characters are required` }, 400);

  const now = new Date().toISOString();
  const deviceId = crypto.randomUUID();
  const token = newDeviceToken();
  // The pairing is claimed first, and the rest happens only if that claim took, all in one batch, so
  // a code approved twice at once makes one device and a failure leaves none of it done.
  const claimed = 'EXISTS (SELECT 1 FROM pairings WHERE code = ? AND device_id = ?)';
  const [claim] = await c.env.DB.batch([
    c.env.DB
      .prepare('UPDATE pairings SET device_id = ?, token = ? WHERE code = ? AND device_id IS NULL AND expires_at > ?')
      .bind(deviceId, token, input.code, now),
    c.env.DB
      .prepare(`INSERT INTO devices (id, name, token_hash, created_at) SELECT ?, ?, ?, ? WHERE ${claimed}`)
      .bind(deviceId, input.name, await hashToken(token), now, input.code, deviceId),
    // Close the window (the value is the setting's JSON) and drop the other codes still waiting.
    c.env.DB
      .prepare(
        `INSERT INTO settings (key, value) SELECT 'pairingArmedUntil', ? WHERE ${claimed}
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(JSON.stringify(now), input.code, deviceId),
    c.env.DB.prepare(`DELETE FROM pairings WHERE device_id IS NULL AND ${claimed}`).bind(input.code, deviceId),
  ]);
  if (claim.meta.changes === 0) return c.json({ error: 'unknown or expired code' }, 404);
  return c.json({ deviceId });
});

/** Cuts a device off at its next request. Revoking again keeps the first time. */
appDevicesRoutes.post('/:id/revoke', async (c) => {
  const { meta } = await c.env.DB
    .prepare('UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?')
    .bind(new Date().toISOString(), c.req.param('id'))
    .run();
  if (meta.changes === 0) return c.json({ error: 'unknown device' }, 404);
  return c.json({ revoked: true });
});
