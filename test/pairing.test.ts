import { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  codeFromBytes, deviceAuth, hashToken, newDeviceToken, newPairingCode, PAIRING_ALPHABET,
} from '../src/auth/device';
import { getSettings, setSetting } from '../src/db/settings';
import type { AppEnv } from '../src/env';
import { storeHeartbeat } from '../src/health/heartbeat';
import type { KioskHealth } from '../src/shared/types';
import { createApp } from '../src/worker';
import { accessEnv, makeAccess, PAGE_ORIGIN, type TestAccess } from './helpers/access';
import { applyMigration, makeD1 } from './helpers/d1';
import { addDevice } from './helpers/device';

let access: TestAccess;
beforeAll(async () => {
  access = await makeAccess();
});

const IN_THE_PAST = '2020-01-01T00:00:00.000Z';

/** A fresh database, the app wired with the test Access key, and a probe route behind `deviceAuth`. */
function setup() {
  const db = makeD1();
  const env = accessEnv(db);
  const app = createApp({ accessKey: access.getKey });
  const probe = new Hono<AppEnv>()
    .get('/whoami', deviceAuth(), (c) => c.json({ deviceId: c.var.deviceId }))
    .get('/sets-a-cookie', deviceAuth(), (c) => {
      c.header('Set-Cookie', 'theme=dark; Path=/', { append: true });
      return c.json({ ok: true });
    });

  /** "Pair a frame" on the phone: opens the 10-minute window in which a frame may start pairing. */
  const arm = async () => app.request('/api/app/devices/arm', { method: 'POST', headers: await access.headers() }, env);
  /** A frame's start, armed or not. `cf` stands in for what Cloudflare adds to a real request. */
  const startRaw = (cf?: Record<string, unknown>) => {
    const req = new Request('http://localhost/api/pair/start', { method: 'POST' });
    if (cf) Object.defineProperty(req, 'cf', { value: cf });
    return app.request(req, undefined, env);
  };
  /** A parent arms pairing and the frame starts: how pairing begins. */
  const start = async () => {
    await arm();
    return startRaw();
  };
  const status = (pairId: string) => app.request(`/api/pair/status?pairId=${pairId}`, {}, env);
  const pairingState = async () =>
    (await (await app.request('/api/app/devices/pairing', { headers: await access.headers() }, env)).json()) as {
      armedUntil: string | null;
      pending: Record<string, unknown>[];
    };
  const approveBody = async (body: object) =>
    app.request(
      '/api/app/devices/approve',
      { method: 'POST', headers: { ...(await access.headers()), 'content-type': 'application/json' }, body: JSON.stringify(body) },
      env,
    );
  const approve = (code: string, name = 'Kitchen') => approveBody({ code, name });
  const asApp = async (path: string, method = 'GET') =>
    app.request(path, { method, headers: await access.headers() }, env);
  const whoami = (cookie?: string, path = '/whoami') => probe.request(path, cookie ? { headers: { cookie } } : {}, env);

  /** Start, approve and collect the cookie: a paired frame. */
  async function pairFrame(name = 'Kitchen') {
    const started = (await (await start()).json()) as { pairId: string; code: string };
    const approved = (await (await approve(started.code, name)).json()) as { deviceId: string };
    const res = await status(started.pairId);
    const token = cookieToken(res)!;
    return { ...started, deviceId: approved.deviceId, token, cookie: `hb_device=${token}`, setCookie: res.headers.get('set-cookie')! };
  }

  const lastSeen = async (id: string) =>
    (await db.prepare('SELECT last_seen_at FROM devices WHERE id = ?').bind(id).first<{ last_seen_at: string | null }>())!
      .last_seen_at;

  const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

  return { db, env, app, arm, start, startRaw, status, pairingState, approve, approveBody, asApp, whoami, pairFrame, lastSeen, count };
}

const cookieToken = (res: Response): string | null => /^hb_device=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? null;

describe('pairing codes and tokens', () => {
  it('codeFromBytes picks an alphabet character from the low 5 bits of each byte', () => {
    expect(PAIRING_ALPHABET).toHaveLength(32);
    expect(codeFromBytes(Uint8Array.of(0, 1, 31, 32, 255, 64))).toBe('AB9A9A');
  });

  it('newPairingCode is 6 alphabet characters', () => {
    for (let i = 0; i < 200; i++) expect(newPairingCode()).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  });

  it('newDeviceToken is 32 random bytes as 43 base64url characters', () => {
    const a = newDeviceToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newDeviceToken()).not.toBe(a);
  });

  it('hashToken is the lowercase hex SHA-256', async () => {
    expect(await hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('POST /api/pair/start', () => {
  it('start returns a 6-char code', async () => {
    const { start } = setup();
    const before = Date.now();

    const res = await start();

    expect(res.status).toBe(200);
    const body = (await res.json()) as { pairId: string; code: string; expiresAt: string };
    expect(body.pairId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    expect(new Date(body.expiresAt).toISOString()).toBe(body.expiresAt);
    const ttl = Date.parse(body.expiresAt) - before;
    expect(ttl).toBeGreaterThanOrEqual(10 * 60_000);
    expect(ttl).toBeLessThan(10 * 60_000 + 5_000);
  });

  it('a sixth start evicts the oldest pairing that is not approved, instead of being refused', async () => {
    const { arm, startRaw, status, db } = setup();
    await arm();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await startRaw();
      expect(res.status).toBe(200);
      ids.push(((await res.json()) as { pairId: string }).pairId);
      // Distinct times, so "oldest" is well defined.
      await db.prepare('UPDATE pairings SET created_at = ? WHERE pair_id = ?').bind(`2026-10-22T10:0${i}:00.000Z`, ids[i]).run();
    }

    const sixth = await startRaw();

    expect(sixth.status).toBe(200);
    expect((await status(ids[0]!)).status).toBe(404); // the oldest made way: its frame asks for a new code
    for (const id of ids.slice(1)) expect(await (await status(id)).json()).toEqual({ status: 'pending' });
    expect((await db.prepare('SELECT COUNT(*) AS n FROM pairings').first<{ n: number }>())!.n).toBe(5);
  });

  it('never evicts an approved pairing that is waiting for its frame\'s poll', async () => {
    const { arm, start, startRaw, approve, status, count } = setup();
    const kitchen = (await (await start()).json()) as { pairId: string; code: string };
    expect((await approve(kitchen.code)).status).toBe(200); // approved, and its frame has not polled yet
    await arm();
    for (let i = 0; i < 6; i++) expect((await startRaw()).status).toBe(200); // four fill the slots, then two evict

    const res = await status(kitchen.pairId);

    expect(await res.json()).toEqual({ status: 'approved' });
    expect(cookieToken(res)).not.toBeNull();
    expect(await count('pairings')).toBe(5);
  });

  it('is 429 only when all 5 open pairings are approved and waiting for their polls', async () => {
    const { start, approve, count } = setup();
    for (let i = 0; i < 5; i++) {
      const { code } = (await (await start()).json()) as { code: string };
      expect((await approve(code, `Frame ${i}`)).status).toBe(200);
    }

    const res = await start();

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'too many open pairings' });
    expect(await count('devices')).toBe(5);
  });

  it('the cap holds when the starts arrive together, and each of them gets a code', async () => {
    const { arm, startRaw, db } = setup();
    await arm();

    const statuses = (await Promise.all(Array.from({ length: 8 }, () => startRaw()))).map((r) => r.status);

    expect(statuses).toEqual(Array(8).fill(200));
    expect((await db.prepare('SELECT COUNT(*) AS n FROM pairings').first<{ n: number }>())!.n).toBe(5);
  });

  it('a start that races the window closing inserts and evicts nothing', async () => {
    const { arm, startRaw, db, count } = setup();
    await arm();
    for (let i = 0; i < 5; i++) expect((await startRaw()).status).toBe(200);
    const before = await db.prepare('SELECT pair_id FROM pairings ORDER BY pair_id').all<{ pair_id: string }>();
    // The window is open when the route checks it, and closed (as an approval does) before the batch runs.
    const batch = db.batch.bind(db);
    db.batch = (async (statements: Parameters<typeof batch>[0]) => {
      await setSetting(db, 'pairingArmedUntil', new Date(Date.now() - 1_000).toISOString());
      return batch(statements);
    }) as typeof db.batch;

    const res = await startRaw();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'pairing not armed' });
    const after = await db.prepare('SELECT pair_id FROM pairings ORDER BY pair_id').all<{ pair_id: string }>();
    expect(after.results).toEqual(before.results);
    expect(await count('pairings')).toBe(5);
  });

  it('expired pairings do not count toward the limit, and are cleared out', async () => {
    const { start, db } = setup();
    for (let i = 0; i < 5; i++) await start();
    await db.prepare('UPDATE pairings SET expires_at = ?').bind(IN_THE_PAST).run();

    expect((await start()).status).toBe(200);

    expect((await db.prepare('SELECT COUNT(*) AS n FROM pairings').first<{ n: number }>())!.n).toBe(1);
  });

  it('needs neither Access nor a device cookie once armed', async () => {
    const { app, env, arm } = setup();
    await arm();
    const res = await app.request('/api/pair/start', { method: 'POST' }, env);
    expect(res.status).toBe(200);
  });
});

describe('the pairing window', () => {
  const NOT_ARMED = { error: 'pairing not armed' };

  it('start is 403 until a parent arms pairing, and stores nothing', async () => {
    const { startRaw, count } = setup();

    const res = await startRaw();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(NOT_ARMED);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await count('pairings')).toBe(0);
  });

  it('arming opens it for 10 minutes', async () => {
    const { arm, startRaw, db } = setup();
    const before = Date.now();

    const res = await arm();

    expect(res.status).toBe(200);
    const { armedUntil } = (await res.json()) as { armedUntil: string };
    expect((await getSettings(db)).pairingArmedUntil).toBe(armedUntil);
    const ttl = Date.parse(armedUntil) - before;
    expect(ttl).toBeGreaterThanOrEqual(10 * 60_000);
    expect(ttl).toBeLessThan(10 * 60_000 + 5_000);
    expect((await startRaw()).status).toBe(200);
  });

  it('start is 403 again once the window has run out', async () => {
    const { arm, startRaw, db } = setup();
    await arm();
    await setSetting(db, 'pairingArmedUntil', new Date(Date.now() - 1_000).toISOString());

    const res = await startRaw();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(NOT_ARMED);
  });

  it('approving a code closes the window and drops the other codes, so one arming pairs one frame', async () => {
    const { arm, startRaw, approve, status, pairingState, db } = setup();
    await arm();
    const kitchen = (await (await startRaw()).json()) as { pairId: string; code: string };
    const other = (await (await startRaw()).json()) as { pairId: string; code: string };
    const before = Date.now();

    expect((await approve(kitchen.code)).status).toBe(200);

    expect(Date.parse((await getSettings(db)).pairingArmedUntil!)).toBeGreaterThanOrEqual(before);
    expect(Date.parse((await getSettings(db)).pairingArmedUntil!)).toBeLessThanOrEqual(Date.now());
    expect(await pairingState()).toEqual({ armedUntil: null, pending: [] });
    expect((await status(other.pairId)).status).toBe(404); // that frame asks again, and is refused
    expect(await (await startRaw()).json()).toEqual(NOT_ARMED);
    expect((await approve(other.code, 'Hallway')).status).toBe(404);
    expect(await (await status(kitchen.pairId)).json()).toEqual({ status: 'approved' });
  });

  it('a code that is not approved leaves the window open', async () => {
    const { arm, approve, pairingState } = setup();
    await arm();

    expect((await approve('ZZZZZZ')).status).toBe(404);

    expect((await pairingState()).armedUntil).not.toBeNull();
  });

  it('is not a setting the phone can write', async () => {
    const { app, env, startRaw } = setup();
    const far = new Date(Date.now() + 365 * 86_400_000).toISOString();

    const res = await app.request('/api/app/settings/pairingArmedUntil', {
      method: 'PUT', headers: { ...(await access.headers()), 'content-type': 'application/json' }, body: JSON.stringify({ value: far }),
    }, env);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'pairingArmedUntil is set by POST /api/app/devices/arm' });
    expect((await startRaw()).status).toBe(403);
  });

  it('arming needs Access and the page\'s own origin', async () => {
    const { app, env, startRaw } = setup();

    expect((await app.request('/api/app/devices/arm', { method: 'POST', headers: { Origin: PAGE_ORIGIN } }, env)).status).toBe(401);
    const headers = { ...(await access.headers()), Origin: 'https://attacker.example' };
    expect((await app.request('/api/app/devices/arm', { method: 'POST', headers }, env)).status).toBe(403);
    expect((await startRaw()).status).toBe(403);
  });
});

describe('GET /api/app/devices/pairing', () => {
  it('shows the window and each pending pairing with where it came from, and never a code', async () => {
    const { arm, startRaw, pairingState } = setup();
    expect(await pairingState()).toEqual({ armedUntil: null, pending: [] });
    const { armedUntil } = (await (await arm()).json()) as { armedUntil: string };

    const started = (await (await startRaw({ country: 'US', asOrganization: 'Example Broadband', asn: 64500 })).json()) as { code: string };
    await startRaw({ country: 'NL', asn: 64501 }); // no organization name: the AS number stands in
    await startRaw(); // no cf at all, as under wrangler dev

    const state = await pairingState();
    expect(state.armedUntil).toBe(armedUntil);
    // Starts in the same millisecond have no order between them, so the list is compared as a set.
    expect(state.pending).toHaveLength(3);
    expect(state.pending).toEqual(expect.arrayContaining([
      { createdAt: expect.any(String), expiresAt: expect.any(String), country: 'US', network: 'Example Broadband' },
      { createdAt: expect.any(String), expiresAt: expect.any(String), country: 'NL', network: 'AS64501' },
      { createdAt: expect.any(String), expiresAt: expect.any(String), country: null, network: null },
    ]));
    expect(JSON.stringify(state)).not.toContain(started.code);
    expect(JSON.stringify(state)).not.toMatch(/code|pairId|token/i);
  });

  it('keeps out what Cloudflare gave in an unexpected shape, and cuts a long network name', async () => {
    const { arm, startRaw, pairingState } = setup();
    await arm();

    await startRaw({ country: 'united states', asOrganization: `  ${'x'.repeat(150)}  `, asn: -1 });
    await startRaw({ country: 7, asOrganization: 7, asn: 'AS1' });

    const origins = (await pairingState()).pending.map(({ country, network }) => [country, network]);
    expect(origins).toHaveLength(2);
    expect(origins).toEqual(expect.arrayContaining([[null, 'x'.repeat(100)], [null, null]]));
  });

  it('leaves out approved and expired pairings', async () => {
    const { arm, startRaw, approve, pairingState, db } = setup();
    await arm();
    const approved = (await (await startRaw()).json()) as { code: string };
    await approve(approved.code); // closes the window and drops the rest
    await arm();
    const expired = (await (await startRaw()).json()) as { pairId: string };
    await db.prepare('UPDATE pairings SET expires_at = ? WHERE pair_id = ?').bind(IN_THE_PAST, expired.pairId).run();
    await startRaw();

    expect((await pairingState()).pending).toHaveLength(1);
  });

  it('needs Access', async () => {
    const { app, env } = setup();
    expect((await app.request('/api/app/devices/pairing', {}, env)).status).toBe(401);
  });
});

describe('GET /api/pair/status', () => {
  it('is pending until the code is approved', async () => {
    const { start, status } = setup();
    const { pairId } = (await (await start()).json()) as { pairId: string };

    const res = await status(pairId);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'pending' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('an unknown pairId is 404', async () => {
    const { status } = setup();
    expect((await status('no-such-pairing')).status).toBe(404);
  });

  it('a missing pairId is 400', async () => {
    const { app, env } = setup();
    expect((await app.request('/api/pair/status', {}, env)).status).toBe(400);
  });

  it('a pairing past its expiry reports expired', async () => {
    const { start, status, db } = setup();
    const { pairId } = (await (await start()).json()) as { pairId: string };
    await db.prepare('UPDATE pairings SET expires_at = ?').bind(IN_THE_PAST).run();

    expect(await (await status(pairId)).json()).toEqual({ status: 'expired' });
  });

  it('approve then status sets the cookie once', async () => {
    const { start, approve, status, db } = setup();
    const { pairId, code } = (await (await start()).json()) as { pairId: string; code: string };
    const approved = await approve(code, 'Kitchen');
    expect(approved.status).toBe(200);
    const { deviceId } = (await approved.json()) as { deviceId: string };

    const first = await status(pairId);
    const second = await status(pairId);

    expect(await first.json()).toEqual({ status: 'approved' });
    const setCookie = first.headers.get('set-cookie')!;
    const token = cookieToken(first)!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(setCookie.split(/;\s*/).slice(1).sort()).toEqual(
      ['HttpOnly', 'Max-Age=315360000', 'Path=/', 'SameSite=Lax', 'Secure'].sort(),
    );
    expect(await second.json()).toEqual({ status: 'approved' });
    expect(second.headers.get('set-cookie')).toBeNull();

    const pairing = await db.prepare('SELECT device_id, token FROM pairings WHERE pair_id = ?').bind(pairId).first();
    expect(pairing).toEqual({ device_id: deviceId, token: null });
    const device = await db.prepare('SELECT name, token_hash FROM devices WHERE id = ?').bind(deviceId).first();
    expect(device).toEqual({ name: 'Kitchen', token_hash: await hashToken(token) });
  });

  it('an approved pairing still hands over its cookie after the code would have expired', async () => {
    const { start, approve, status, db } = setup();
    const { pairId, code } = (await (await start()).json()) as { pairId: string; code: string };
    await approve(code);
    await db.prepare('UPDATE pairings SET expires_at = ?').bind(IN_THE_PAST).run();

    const res = await status(pairId);

    expect(await res.json()).toEqual({ status: 'approved' });
    expect(cookieToken(res)).not.toBeNull();
  });

  it('two polls arriving together hand the cookie to only one of them', async () => {
    const { start, approve, status } = setup();
    const { pairId, code } = (await (await start()).json()) as { pairId: string; code: string };
    await approve(code);

    const [a, b] = await Promise.all([status(pairId), status(pairId)]);

    expect([a, b].filter((r) => r.headers.get('set-cookie') !== null)).toHaveLength(1);
  });

  it('is not cached', async () => {
    const { start, status } = setup();
    const { pairId } = (await (await start()).json()) as { pairId: string };
    expect((await status(pairId)).headers.get('cache-control')).toBe('no-store');
  });
});

describe('POST /api/app/devices/approve', () => {
  it('expired code cannot be approved', async () => {
    const { start, approve, db } = setup();
    const { code } = (await (await start()).json()) as { code: string };
    await db.prepare('UPDATE pairings SET expires_at = ?').bind(IN_THE_PAST).run();

    expect((await approve(code)).status).toBe(404);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM devices').first<{ n: number }>())!.n).toBe(0);
  });

  it('an unknown code is 404', async () => {
    const { approve } = setup();
    expect((await approve('ZZZZZZ')).status).toBe(404);
  });

  it('an approved code cannot be approved again: one device per code', async () => {
    const { start, approve, db } = setup();
    const { code } = (await (await start()).json()) as { code: string };

    expect((await approve(code, 'Kitchen')).status).toBe(200);
    expect((await approve(code, 'Hallway')).status).toBe(404);

    expect((await db.prepare('SELECT COUNT(*) AS n FROM devices').first<{ n: number }>())!.n).toBe(1);
  });

  it('a code approved twice at once makes one device', async () => {
    const { start, approve, db } = setup();
    const { code } = (await (await start()).json()) as { code: string };

    const statuses = (await Promise.all([approve(code, 'Kitchen'), approve(code, 'Hallway')])).map((r) => r.status);

    expect(statuses.sort()).toEqual([200, 404]);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM devices').first<{ n: number }>())!.n).toBe(1);
  });

  it('trims and uppercases the code, and trims the name', async () => {
    const { start, approve, db } = setup();
    const { code } = (await (await start()).json()) as { code: string };

    const res = await approve(`  ${code.toLowerCase()} `, '  Kitchen  ');

    expect(res.status).toBe(200);
    expect((await db.prepare('SELECT name FROM devices').first<{ name: string }>())!.name).toBe('Kitchen');
  });

  it.each([
    ['missing', {}],
    ['empty', { name: '' }],
    ['blank', { name: '   ' }],
    ['over 40 characters', { name: 'x'.repeat(41) }],
    ['not a string', { name: 7 }],
  ])('a name that is %s is 400, and the code stays usable', async (_what, body) => {
    const { start, approve, approveBody } = setup();
    const { code } = (await (await start()).json()) as { code: string };

    expect((await approveBody({ code, ...body })).status).toBe(400);
    expect((await approve(code, 'x'.repeat(40))).status).toBe(200);
  });

  it('a missing code and a body that is not JSON are 400', async () => {
    const { approveBody, app, env, asApp } = setup();
    expect((await approveBody({ name: 'Kitchen' })).status).toBe(400);
    expect((await approveBody({ code: '', name: 'Kitchen' })).status).toBe(400);
    const notJson = await app.request(
      '/api/app/devices/approve',
      { method: 'POST', headers: { ...(await access.headers()), 'content-type': 'application/json' }, body: '{nope' },
      env,
    );
    expect(notJson.status).toBe(400);
    expect((await asApp('/api/app/devices/approve', 'POST')).status).toBe(400);
  });

  it('needs Access: without a JWT the code stays pending', async () => {
    const { start, app, env, status } = setup();
    const { pairId, code } = (await (await start()).json()) as { pairId: string; code: string };

    const res = await app.request(
      '/api/app/devices/approve',
      { method: 'POST', headers: { 'content-type': 'application/json', Origin: PAGE_ORIGIN }, body: JSON.stringify({ code, name: 'Kitchen' }) },
      env,
    );

    expect(res.status).toBe(401);
    expect(await (await status(pairId)).json()).toEqual({ status: 'pending' });
  });
});

describe('deviceAuth', () => {
  it('deviceAuth rejects missing, wrong and revoked tokens', async () => {
    const { whoami, pairFrame, asApp, lastSeen } = setup();
    const frame = await pairFrame();

    for (const cookie of [undefined, '', 'hb_device=', 'hb_device=not-the-token', `other=${frame.token}`]) {
      const res = await whoami(cookie);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unpaired' });
    }
    expect(await lastSeen(frame.deviceId)).toBeNull();

    expect((await whoami(frame.cookie)).status).toBe(200);
    expect((await asApp(`/api/app/devices/${frame.deviceId}/revoke`, 'POST')).status).toBe(200);

    const revoked = await whoami(frame.cookie);
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).toEqual({ error: 'unpaired' });
  });

  it('deviceAuth accepts a valid cookie and sets deviceId', async () => {
    const { whoami, pairFrame } = setup();
    const kitchen = await pairFrame('Kitchen');
    const hallway = await pairFrame('Hallway');

    const res = await whoami(`theme=dark; ${kitchen.cookie}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deviceId: kitchen.deviceId });
    expect(await (await whoami(hallway.cookie)).json()).toEqual({ deviceId: hallway.deviceId });
  });

  it('writes last_seen_at at most once a minute', async () => {
    const { whoami, pairFrame, lastSeen, db } = setup();
    const frame = await pairFrame();
    const setSeen = (agoMs: number) =>
      db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?')
        .bind(new Date(Date.now() - agoMs).toISOString(), frame.deviceId)
        .run();

    // The first request after pairing records it.
    const before = Date.now();
    await whoami(frame.cookie);
    expect(Date.parse((await lastSeen(frame.deviceId))!)).toBeGreaterThanOrEqual(before);

    // A poll 30 s after the last write leaves it alone, so the display's 30 s polls cost a write every other time.
    await setSeen(30_000);
    const recent = await lastSeen(frame.deviceId);
    await whoami(frame.cookie);
    expect(await lastSeen(frame.deviceId)).toBe(recent);

    // Once the stored value is older than a minute, the next request moves it.
    await setSeen(61_000);
    const stale = await lastSeen(frame.deviceId);
    await whoami(frame.cookie);
    expect(Date.parse((await lastSeen(frame.deviceId))!)).toBeGreaterThan(Date.parse(stale!));
  });
});

describe('deviceAuth cookie renewal', () => {
  // Chrome (and so the frame's WebView 106) cuts a cookie's life to 400 days from when it was set, so a
  // frame that is still in use has its cookie re-sent now and then to keep it "pair once".
  const setSeen = (db: D1Database, id: string, agoMs: number) =>
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').bind(new Date(Date.now() - agoMs).toISOString(), id).run();

  it('re-sends the same cookie whenever it writes last_seen_at, and not when it skips the write', async () => {
    const { whoami, pairFrame, db } = setup();
    const frame = await pairFrame();

    // The first request after pairing writes last_seen_at, so the cookie comes back: same token, same attributes.
    const first = await whoami(frame.cookie);
    expect(first.headers.get('set-cookie')).toBe(frame.setCookie);
    expect(frame.setCookie).toMatch(/Max-Age=315360000/);

    // 30 s later the write is skipped, and so is the cookie.
    await setSeen(db, frame.deviceId, 30_000);
    expect((await whoami(frame.cookie)).headers.get('set-cookie')).toBeNull();

    // Past a minute the write happens again, and the cookie with it.
    await setSeen(db, frame.deviceId, 61_000);
    const renewed = await whoami(frame.cookie);
    expect(renewed.headers.get('set-cookie')).toBe(frame.setCookie);
    expect(await renewed.json()).toEqual({ deviceId: frame.deviceId });
  });

  it('never renews on a 401', async () => {
    const { whoami, pairFrame, asApp } = setup();
    const frame = await pairFrame();
    await asApp(`/api/app/devices/${frame.deviceId}/revoke`, 'POST');

    for (const cookie of [undefined, 'hb_device=not-the-token', frame.cookie]) {
      const res = await whoami(cookie);
      expect(res.status).toBe(401);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('keeps a cookie that the handler sets itself', async () => {
    const { whoami, pairFrame } = setup();
    const frame = await pairFrame();

    const res = await whoami(frame.cookie, '/sets-a-cookie');

    expect(res.headers.getSetCookie().sort()).toEqual([frame.setCookie, 'theme=dark; Path=/'].sort());
  });
});

describe('device admin', () => {
  it('GET /api/app/devices lists devices with last_seen_at and never the token hash', async () => {
    const { pairFrame, whoami, asApp, db } = setup();
    const kitchen = await pairFrame('Kitchen');
    await pairFrame('Hallway');
    await db.prepare('UPDATE devices SET created_at = ? WHERE id = ?').bind(IN_THE_PAST, kitchen.deviceId).run(); // oldest first
    await whoami(kitchen.cookie);

    const res = await asApp('/api/app/devices');

    expect(res.status).toBe(200);
    const { devices } = (await res.json()) as { devices: Record<string, unknown>[] };
    expect(devices.map((d) => d.name)).toEqual(['Kitchen', 'Hallway']);
    expect(devices[0]).toEqual({
      id: kitchen.deviceId, name: 'Kitchen', createdAt: expect.any(String), lastSeenAt: expect.any(String),
      appVersion: null, kioskVersion: null, revokedAt: null, lastHeartbeat: null,
    });
    expect(devices[1]!.lastSeenAt).toBeNull();
    const raw = JSON.stringify(devices);
    expect(raw).not.toMatch(/token/i);
    expect(raw).not.toContain(await hashToken(kitchen.token));
  });

  it('GET /api/app/devices carries each device\'s newest heartbeat for the Devices page', async () => {
    const { pairFrame, asApp, db } = setup();
    const kitchen = await pairFrame('Kitchen');
    const hallway = await pairFrame('Hallway');
    await db.prepare('UPDATE devices SET created_at = ? WHERE id = ?').bind(IN_THE_PAST, kitchen.deviceId).run(); // oldest first
    const kiosk = (socTempC: number | null, uptimeS: number): KioskHealth => ({
      socTempC, freeMemMb: 400, uptimeS, kioskVersion: '0.3.0', pir: 'ok', darkStrategy: 'screen-sleep',
    });
    await storeHeartbeat(db, kitchen.deviceId, { appVersion: '0.1.0', kiosk: kiosk(48.5, 3_600) }, '2026-10-22T10:00:00.000Z');
    await storeHeartbeat(db, kitchen.deviceId, { appVersion: '0.1.0', kiosk: kiosk(52.25, 3_660) }, '2026-10-22T10:01:00.000Z');
    await storeHeartbeat(db, kitchen.deviceId, { appVersion: '0.1.0', kiosk: kiosk(50, 3_540) }, '2026-10-22T09:59:00.000Z'); // arrives late, is older
    await storeHeartbeat(db, hallway.deviceId, { appVersion: '0.1.0', kiosk: null }, '2026-10-22T10:00:30.000Z'); // a desktop browser: no kiosk

    const { devices } = (await (await asApp('/api/app/devices')).json()) as { devices: Record<string, unknown>[] };

    expect(devices.map((d) => d.name)).toEqual(['Kitchen', 'Hallway']);
    expect(devices[0]!.lastHeartbeat).toEqual({ at: '2026-10-22T10:01:00.000Z', socTempC: 52.25, uptimeS: 3_660 });
    expect(devices[1]!.lastHeartbeat).toEqual({ at: '2026-10-22T10:00:30.000Z', socTempC: null, uptimeS: null });
    expect(Object.keys(devices[0]!).sort()).toEqual([
      'appVersion', 'createdAt', 'id', 'kioskVersion', 'lastHeartbeat', 'lastSeenAt', 'name', 'revokedAt',
    ]);
    expect(JSON.stringify(devices)).not.toMatch(/token/i);
  });

  it('revoke sets revoked_at and keeps the first time on a repeat', async () => {
    const { pairFrame, asApp, db } = setup();
    const frame = await pairFrame();
    const revokedAt = async () =>
      (await db.prepare('SELECT revoked_at FROM devices WHERE id = ?').bind(frame.deviceId).first<{ revoked_at: string | null }>())!
        .revoked_at;
    expect(await revokedAt()).toBeNull();

    const res = await asApp(`/api/app/devices/${frame.deviceId}/revoke`, 'POST');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });
    const first = await revokedAt();
    expect(first).toMatch(/^\d{4}-\d\d-\d\dT/);

    expect((await asApp(`/api/app/devices/${frame.deviceId}/revoke`, 'POST')).status).toBe(200);
    expect(await revokedAt()).toBe(first);
    const { devices } = (await (await asApp('/api/app/devices')).json()) as { devices: { revokedAt: string }[] };
    expect(devices[0]!.revokedAt).toBe(first);
  });

  it('revoking an unknown id is 404', async () => {
    const { asApp } = setup();
    expect((await asApp('/api/app/devices/no-such-device/revoke', 'POST')).status).toBe(404);
  });

  it('listing and revoking need Access', async () => {
    const { pairFrame, app, env, whoami } = setup();
    const frame = await pairFrame();

    expect((await app.request('/api/app/devices', {}, env)).status).toBe(401);
    expect((await app.request(`/api/app/devices/${frame.deviceId}/revoke`, { method: 'POST', headers: { Origin: PAGE_ORIGIN } }, env)).status).toBe(401);
    expect((await whoami(frame.cookie)).status).toBe(200);
  });

  it('a device cookie does not open the phone API', async () => {
    const { pairFrame, app, env } = setup();
    const frame = await pairFrame();

    const res = await app.request('/api/app/devices', { headers: { cookie: frame.cookie } }, env);

    expect(res.status).toBe(401);
  });
});

describe('migration 0006 (where a pairing came from)', () => {
  it('is additive: rows from before it keep working, and a paired frame is untouched', async () => {
    const db = makeD1({ until: '0005' });
    const frame = await addDevice(db);
    const later = new Date(Date.now() + 5 * 60_000).toISOString();
    await db
      .prepare("INSERT INTO pairings (pair_id, code, created_at, expires_at, device_id, token) VALUES ('p-old', 'AAAAAA', ?, ?, 'd-old', 'tok')")
      .bind(new Date().toISOString(), later)
      .run();
    await db
      .prepare("INSERT INTO pairings (pair_id, code, created_at, expires_at) VALUES ('p-pending', 'BBBBBB', ?, ?)")
      .bind(new Date().toISOString(), later)
      .run();

    await applyMigration(db, '0006_pairing_origin.sql');
    // The display state reads the notes' done columns.
    await applyMigration(db, '0010_note_done.sql');

    const env = accessEnv(db);
    const app = createApp({ accessKey: access.getKey });
    const polled = await app.request('/api/pair/status?pairId=p-old', {}, env);
    expect(await polled.json()).toEqual({ status: 'approved' });
    expect(cookieToken(polled)).toBe('tok');
    const state = await (await app.request('/api/app/devices/pairing', { headers: await access.headers() }, env)).json();
    expect(state).toEqual({ armedUntil: null, pending: [expect.objectContaining({ country: null, network: null })] });
    const display = await app.request('/api/display/state', { headers: { cookie: frame.cookie } }, env);
    expect(display.status).toBe(200);
  });
});
