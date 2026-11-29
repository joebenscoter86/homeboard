import { hashToken, newDeviceToken } from '../../src/auth/device';

export interface TestDevice {
  id: string;
  token: string;
  /** The `Cookie` request header value that authenticates as this device. */
  cookie: string;
}

/** A paired frame without going through pairing: a device row, and the cookie that `deviceAuth` accepts. */
export async function addDevice(
  db: D1Database,
  opts: { id?: string; lastSeenAt?: string | null; revokedAt?: string | null } = {},
): Promise<TestDevice> {
  const token = newDeviceToken();
  const id = opts.id ?? crypto.randomUUID();
  await db
    .prepare('INSERT INTO devices (id, name, token_hash, created_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, 'Kitchen', await hashToken(token), '2026-01-01T00:00:00.000Z', opts.lastSeenAt ?? null, opts.revokedAt ?? null)
    .run();
  return { id, token, cookie: `hb_device=${token}` };
}
