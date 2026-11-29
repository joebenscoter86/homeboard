// The fridge frame's credential: a random token in an HttpOnly cookie, of which D1 keeps only the
// SHA-256 (hex). The token is 256 random bits, so a plain hash is enough: there is nothing to guess
// or brute-force, and no pepper is needed. Pairing hands the token over (routes/pair.ts); `deviceAuth`
// checks it on every display request.
import { getCookie } from 'hono/cookie';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env';

const DEVICE_COOKIE = 'hb_device';
// Ten years. Chrome, and so the frame's WebView, cuts any cookie's life to 400 days from when it was
// set, so deviceAuth re-sends the cookie from time to time; a frame in use never has to pair again.
const DEVICE_COOKIE_MAX_AGE_S = 315_360_000;

/** No 0, 1, I or O, which are easy to misread off a screen. There are 32, so `byte & 31` is unbiased. */
export const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIRING_CODE_LENGTH = 6;

/** `last_seen_at` is rewritten only when the stored value is older than this; the display polls every 30 s. */
const LAST_SEEN_EVERY_MS = 60_000;

const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** 32 random bytes as 43 base64url characters. */
export const newDeviceToken = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** Lowercase hex SHA-256: the form stored in `devices.token_hash`. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** One alphabet character per byte, from its low 5 bits. */
export const codeFromBytes = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => PAIRING_ALPHABET[b & 31]).join('');

export const newPairingCode = (): string => codeFromBytes(crypto.getRandomValues(new Uint8Array(PAIRING_CODE_LENGTH)));

/** The `Set-Cookie` value that gives a frame its token. */
export const deviceCookie = (token: string): string =>
  `${DEVICE_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_S}`;

/**
 * Guards a display route: the `hb_device` cookie must match an unrevoked device. Sets
 * `c.var.deviceId`; otherwise 401 `{ error: 'unpaired' }`, which tells the frame to show the pairing
 * screen. Not for `/api/pair/*`, which a frame reaches before it has a cookie.
 *
 * Each time it writes `last_seen_at` (at most once a minute) it also re-sends the same cookie, so the
 * browser's 400-day limit counts from the last use. The token is never rotated, and a 401 never renews.
 */
export function deviceAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = getCookie(c, DEVICE_COOKIE);
    if (!token) return c.json({ error: 'unpaired' }, 401);
    const device = await c.env.DB
      .prepare('SELECT id, last_seen_at FROM devices WHERE token_hash = ? AND revoked_at IS NULL')
      .bind(await hashToken(token))
      .first<{ id: string; last_seen_at: string | null }>();
    if (!device) return c.json({ error: 'unpaired' }, 401);

    const now = Date.now();
    const touch = !device.last_seen_at || device.last_seen_at < new Date(now - LAST_SEEN_EVERY_MS).toISOString();
    if (touch) {
      await c.env.DB.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').bind(new Date(now).toISOString(), device.id).run();
    }
    c.set('deviceId', device.id);
    await next();
    // Set after the handler so it cannot be lost, and appended so it keeps a cookie the handler sets.
    if (touch) c.header('Set-Cookie', deviceCookie(token), { append: true });
  };
}
