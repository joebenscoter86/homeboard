import { Hono } from 'hono';
import { generateKeyPair, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { accessAuth } from '../src/auth/access';
import type { AppEnv, Env } from '../src/env';
import { accessEnv, AUD, makeAccess, TEAM, type TestAccess } from './helpers/access';
import { makeD1 } from './helpers/d1';

let access: TestAccess;
beforeAll(async () => {
  access = await makeAccess();
});

/** A one-route app behind accessAuth, answering with the identity it set. */
const guarded = () =>
  new Hono<AppEnv>()
    .use(accessAuth({ getKey: access.getKey }))
    .get('/who', (c) => c.json({ identity: c.var.identity }));

const env = (extra: Partial<Env> = {}): Env => accessEnv(makeD1(), extra);
const withJwt = (jwt: string) => ({ headers: { 'Cf-Access-Jwt-Assertion': jwt } });

describe('accessAuth', () => {
  it('access rejects a missing JWT', async () => {
    const res = await guarded().request('/who', {}, env());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthenticated' });
  });

  it('access accepts a JWT signed by the injected key with the right iss and aud', async () => {
    const jwt = await access.sign({ email: 'alex@example.com' });
    const res = await guarded().request('/who', withJwt(jwt), env());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ identity: 'alex@example.com' });
  });

  it.each([
    ['audience', { aud: 'some-other-app' }],
    ['issuer', { iss: 'https://other.example.com' }],
    ['expiry', { expires: '-1m' }],
  ])('rejects a JWT with the wrong %s', async (_what, opts) => {
    const jwt = await access.sign({ email: 'alex@example.com' }, opts);
    expect((await guarded().request('/who', withJwt(jwt), env())).status).toBe(401);
  });

  it('rejects a JWT signed by a key the verifier does not trust', async () => {
    const { privateKey } = await generateKeyPair('RS256');
    const jwt = await new SignJWT({ email: 'alex@example.com' })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(`https://${TEAM}`)
      .setAudience(AUD)
      .setExpirationTime('5m')
      .sign(privateKey);
    expect((await guarded().request('/who', withJwt(jwt), env())).status).toBe(401);
  });

  it('rejects a malformed JWT', async () => {
    expect((await guarded().request('/who', withJwt('not.a.jwt'), env())).status).toBe(401);
  });

  it('rejects a validly signed JWT that has no email', async () => {
    const jwt = await access.sign({ common_name: 'service-token.access' });
    expect((await guarded().request('/who', withJwt(jwt), env())).status).toBe(401);
  });

  it.each([
    ['team domain', { ACCESS_TEAM_DOMAIN: '' }],
    ['audience', { ACCESS_AUD: '' }],
  ])('fails closed with 500 when the %s is not configured, even for a valid JWT', async (_what, missing) => {
    const jwt = await access.sign({ email: 'alex@example.com' });
    const res = await guarded().request('/who', withJwt(jwt), env(missing));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'auth not configured' });
  });
});

describe('the pinned algorithm', () => {
  // A getKey that hands back the one public key whatever the header says, so only the algorithm
  // pin (not key matching) can refuse a token signed another way.
  const signedWith = async (alg: 'RS256' | 'PS256', withExp: boolean) => {
    const { publicKey, privateKey } = await generateKeyPair(alg);
    const jwt = new SignJWT({ email: 'alex@example.com' })
      .setProtectedHeader({ alg, kid: 'k1' })
      .setIssuer(`https://${TEAM}`)
      .setAudience(AUD);
    if (withExp) jwt.setExpirationTime('5m');
    const app = new Hono<AppEnv>()
      .use(accessAuth({ getKey: async () => publicKey }))
      .get('/who', (c) => c.json({ identity: c.var.identity }));
    return { token: await jwt.sign(privateKey), app };
  };

  it('accepts RS256 with an expiry (the control for the cases below)', async () => {
    const { token, app } = await signedWith('RS256', true);
    expect((await app.request('/who', withJwt(token), env())).status).toBe(200);
  });

  it('refuses a token signed with another algorithm, though its key fits', async () => {
    const { token, app } = await signedWith('PS256', true);
    expect((await app.request('/who', withJwt(token), env())).status).toBe(401);
  });

  it('refuses a token with no expiry', async () => {
    const { token, app } = await signedWith('RS256', false);
    expect((await app.request('/who', withJwt(token), env())).status).toBe(401);
  });
});

describe('ACCESS_ALLOWED_EMAILS', () => {
  const as = async (email: string, list: string | undefined) => {
    const jwt = await access.sign({ email });
    return guarded().request('/who', withJwt(jwt), env(list === undefined ? {} : { ACCESS_ALLOWED_EMAILS: list }));
  };

  it('changes nothing when it is not set, or is blank', async () => {
    expect((await as('anyone@example.com', undefined)).status).toBe(200);
    expect((await as('anyone@example.com', '')).status).toBe(200);
    expect((await as('anyone@example.com', ' , ')).status).toBe(200);
  });

  it('lets a listed email through, whatever its case or the list spacing', async () => {
    const res = await as('Alex@Example.com', ' sam@example.com , ALEX@example.COM ');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ identity: 'Alex@Example.com' });
  });

  it('answers 403 for an email that is not listed', async () => {
    const res = await as('stranger@example.com', 'alex@example.com,sam@example.com');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
  });

  it('does not treat a partial match as a match', async () => {
    expect((await as('alex@example.com.evil.test', 'alex@example.com')).status).toBe(403);
    expect((await as('xalex@example.com', 'alex@example.com')).status).toBe(403);
  });

  it('still answers 401 before 403 for a missing or bad JWT', async () => {
    const res = await guarded().request('/who', {}, env({ ACCESS_ALLOWED_EMAILS: 'alex@example.com' }));
    expect(res.status).toBe(401);
  });

  it('does not apply under the local dev bypass', async () => {
    const res = await guarded().request('http://localhost/who', {}, env({ DEV_BYPASS_ACCESS: '1', ACCESS_ALLOWED_EMAILS: 'alex@example.com' }));
    expect(res.status).toBe(200);
  });
});

describe('DEV_BYPASS_ACCESS', () => {
  const bypass = { DEV_BYPASS_ACCESS: '1' };

  it.each(['http://localhost/who', 'http://localhost:8787/who', 'http://127.0.0.1:8787/who', 'http://[::1]:8787/who'])(
    'lets a local request through as "dev": %s',
    async (url) => {
      const res = await guarded().request(url, {}, env(bypass));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ identity: 'dev' });
    },
  );

  it('works on a machine with no Access configuration', async () => {
    const res = await guarded().request('http://localhost/who', {}, env({ ...bypass, ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' }));
    expect(res.status).toBe(200);
  });

  it.each([
    'https://homeboard.example.com/who',
    'http://localhost.example.com/who',
    'http://192.168.1.20:8787/who',
    'http://[::2]/who',
  ])('is ignored for a request that is not local: %s', async (url) => {
    const res = await guarded().request(url, {}, env(bypass));
    expect(res.status).toBe(401);
  });

  it('a non-local request still passes with a valid JWT', async () => {
    const jwt = await access.sign({ email: 'alex@example.com' });
    const res = await guarded().request('https://homeboard.example.com/who', withJwt(jwt), env(bypass));
    expect(await res.json()).toEqual({ identity: 'alex@example.com' });
  });

  it.each(['0', 'true', ''])('only the value "1" turns it on, not %j', async (value) => {
    const res = await guarded().request('http://localhost/who', {}, env({ DEV_BYPASS_ACCESS: value }));
    expect(res.status).toBe(401);
  });
});
