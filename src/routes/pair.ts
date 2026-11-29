// Pairing, as seen from the frame: it asks for a code, shows it, and polls until Joe approves that
// code on his phone (routes/appDevices.ts). Neither route needs a login, because the frame has none
// yet; the code is only useful to someone who can approve it behind Access.
//
// A frame can start pairing only while a parent has armed it from the phone ("Pair a frame" on the
// Devices page opens a 10-minute window, and approving a code closes it). Outside the window `start`
// answers 403, so nobody on the internet can fill the open slots or mint codes to phish with. Inside
// it, a sixth start evicts the oldest unapproved pairing rather than being refused, so a real frame
// that retries always gets a code; an approved pairing waiting for its poll is never evicted.
import type { Context } from 'hono';
import { Hono } from 'hono';
import { deviceCookie, newPairingCode } from '../auth/device';
import { getSettings } from '../db/settings';
import type { AppEnv } from '../env';

const PAIRING_TTL_MS = 10 * 60_000;
const MAX_OPEN_PAIRINGS = 5;
/** Network names are shown on the phone as text; anything longer is cut. */
const MAX_NETWORK_LENGTH = 100;

export const pairRoutes = new Hono<AppEnv>();

// The status response carries the device's token.
pairRoutes.use(async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

/**
 * Where a request came from, as Cloudflare saw it: the two-letter country (`cf.country`) and the
 * network (`cf.asOrganization`, else `AS<asn>`). Null for what Cloudflare did not give (local dev has
 * no `cf`) or gave in a shape that is not expected.
 */
export function requestOrigin(c: Context<AppEnv>): { country: string | null; network: string | null } {
  const cf = (c.req.raw as { cf?: Record<string, unknown> }).cf;
  const country = typeof cf?.country === 'string' && /^[A-Z0-9]{2}$/.test(cf.country) ? cf.country : null;
  const org = typeof cf?.asOrganization === 'string' ? cf.asOrganization.trim().slice(0, MAX_NETWORK_LENGTH) : '';
  const asn = typeof cf?.asn === 'number' && Number.isInteger(cf.asn) && cf.asn > 0 ? `AS${cf.asn}` : null;
  return { country, network: org || asn };
}

/**
 * Opens a pairing: `{ pairId, code, expiresAt }`. 403 `{ error: 'pairing not armed' }` unless a parent
 * has armed pairing from the phone in the last 10 minutes. With 5 already open, the oldest one not yet
 * approved makes way; 429 only if all 5 are approved and waiting for their frames' polls.
 */
pairRoutes.post('/start', async (c) => {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const { pairingArmedUntil } = await getSettings(c.env.DB);
  if (pairingArmedUntil === null || !(Date.parse(pairingArmedUntil) > now)) {
    return c.json({ error: 'pairing not armed' }, 403);
  }

  const pairId = crypto.randomUUID();
  const code = newPairingCode();
  const expiresAt = new Date(now + PAIRING_TTL_MS).toISOString();
  const { country, network } = requestOrigin(c);
  const db = c.env.DB;

  // One batch, which D1 runs as a transaction, so the cap holds when several starts arrive together.
  // The window is tested again inside it (the setting is a JSON string, which json_extract unquotes;
  // ISO times compare as text), so a start that raced an approval closing the window inserts nothing
  // and evicts nothing. The test above only spares the database the work when it is plainly shut.
  const armed = `(SELECT json_extract(value, '$') FROM settings WHERE key = 'pairingArmedUntil') > ?`;
  const [, , insert] = await db.batch([
    db.prepare('DELETE FROM pairings WHERE expires_at <= ?').bind(nowIso),
    // As many of the oldest unapproved pairings as it takes to leave room for one more (none below the cap).
    db
      .prepare(
        `DELETE FROM pairings WHERE pair_id IN (
           SELECT pair_id FROM pairings WHERE device_id IS NULL AND expires_at > ? ORDER BY created_at, pair_id
           LIMIT MAX(0, (SELECT COUNT(*) FROM pairings WHERE expires_at > ?) - ?))
         AND ${armed}`,
      )
      .bind(nowIso, nowIso, MAX_OPEN_PAIRINGS - 1, nowIso),
    db
      .prepare(
        `INSERT INTO pairings (pair_id, code, created_at, expires_at, country, network)
         SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM pairings WHERE expires_at > ?) < ? AND ${armed}`,
      )
      .bind(pairId, code, nowIso, expiresAt, country, network, nowIso, MAX_OPEN_PAIRINGS, nowIso),
  ]);
  if (insert!.meta.changes === 0) {
    // Refused either by the cap or because the window closed since the check above.
    const { pairingArmedUntil: still } = await getSettings(db);
    return still !== null && Date.parse(still) > now
      ? c.json({ error: 'too many open pairings' }, 429)
      : c.json({ error: 'pairing not armed' }, 403);
  }
  return c.json({ pairId, code, expiresAt });
});

/**
 * `{ status }` for the frame's polling. The first poll after approval also sets the device cookie,
 * and clears the stored token so it is handed out once; later polls say `approved` with no cookie.
 */
pairRoutes.get('/status', async (c) => {
  const pairId = c.req.query('pairId');
  if (!pairId) return c.json({ error: 'pairId is required' }, 400);
  const pairing = await c.env.DB
    .prepare('SELECT device_id, expires_at, token FROM pairings WHERE pair_id = ?')
    .bind(pairId)
    .first<{ device_id: string | null; expires_at: string; token: string | null }>();
  if (!pairing) return c.json({ error: 'unknown pairing' }, 404);

  if (!pairing.device_id) {
    return c.json({ status: pairing.expires_at <= new Date().toISOString() ? 'expired' : 'pending' });
  }
  if (pairing.token) {
    // Two polls can both have read the token; only the one whose clear changes the row hands it out.
    const { meta } = await c.env.DB
      .prepare('UPDATE pairings SET token = NULL WHERE pair_id = ? AND token IS NOT NULL')
      .bind(pairId)
      .run();
    if (meta.changes > 0) c.header('Set-Cookie', deviceCookie(pairing.token));
  }
  return c.json({ status: 'approved' });
});
