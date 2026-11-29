import { beforeAll, describe, expect, it, vi } from 'vitest';
import { makeTokenSource } from '../src/google/auth';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CLIENT_EMAIL = 'homeboard@example-project.iam.gserviceaccount.com';
const SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];
const T0 = 1_700_000_000_000; // ms

let publicKey: CryptoKey;
let privateKeyPem: string;
let keyJson: string;

const utf8 = (s: string) => new TextEncoder().encode(s);

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(fromBase64Url(segment)));
}

function tokenResponse(token: string, expiresIn = 3600): Response {
  return new Response(
    JSON.stringify({ access_token: token, expires_in: expiresIn, token_type: 'Bearer' }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

/** The `assertion` form field of the nth fetch call. */
function assertionOf(fetchImpl: ReturnType<typeof vi.fn>, call = 0): string {
  const init = fetchImpl.mock.calls[call]![1] as RequestInit;
  return new URLSearchParams(String(init.body)).get('assertion')!;
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  publicKey = pair.publicKey;
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const base64 = btoa(String.fromCharCode(...der));
  const lines = base64.match(/.{1,64}/g)!.join('\n');
  privateKeyPem = ['-----BEGIN PRIVATE KEY-----', lines, '-----END PRIVATE KEY-----', ''].join('\n');
  keyJson = JSON.stringify({ type: 'service_account', client_email: CLIENT_EMAIL, private_key: privateKeyPem });
});

describe('makeTokenSource', () => {
  it('posts a jwt-bearer grant', async () => {
    const fetchImpl = vi.fn(async () => tokenResponse('tok-1'));
    const getToken = makeTokenSource(keyJson, SCOPES, { fetchImpl, now: () => T0 });

    expect(await getToken()).toBe('tok-1');

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(TOKEN_URL);
    expect(init.method).toBe('POST');
    const form = new URLSearchParams(String(init.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(form.get('assertion')).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it('builds the jwt claims', async () => {
    const fetchImpl = vi.fn(async () => tokenResponse('tok-1'));
    await makeTokenSource(keyJson, SCOPES, { fetchImpl, now: () => T0 })();

    const [header, payload] = assertionOf(fetchImpl).split('.');
    expect(decodeSegment(header!)).toMatchObject({ alg: 'RS256' });
    const claims = decodeSegment(payload!);
    expect(claims.iss).toBe(CLIENT_EMAIL);
    expect(claims.scope).toBe(SCOPES.join(' '));
    expect(claims.aud).toBe(TOKEN_URL);
    expect(claims.iat).toBe(Math.floor(T0 / 1000));
    expect((claims.exp as number) - (claims.iat as number)).toBe(3600);
  });

  it('signs the jwt so the public key verifies it', async () => {
    const fetchImpl = vi.fn(async () => tokenResponse('tok-1'));
    await makeTokenSource(keyJson, SCOPES, { fetchImpl, now: () => T0 })();

    const [header, payload, signature] = assertionOf(fetchImpl).split('.');
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      fromBase64Url(signature!),
      utf8(`${header}.${payload}`),
    );
    expect(ok).toBe(true);
  });

  it('caches until fewer than 60 seconds remain', async () => {
    let nowMs = T0;
    const fetchImpl = vi.fn(async () => tokenResponse(`tok-${fetchImpl.mock.calls.length}`));
    const getToken = makeTokenSource(keyJson, SCOPES, { fetchImpl, now: () => nowMs });

    expect(await getToken()).toBe('tok-1');
    nowMs = T0 + 1_000;
    expect(await getToken()).toBe('tok-1');
    nowMs = T0 + 3_539_000; // 61 s left
    expect(await getToken()).toBe('tok-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    nowMs = T0 + 3_541_000; // 59 s left
    expect(await getToken()).toBe('tok-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('throws a clear error on non-200 and redacts the key', async () => {
    const keyBodyChunk = privateKeyPem.split('\n')[1]!; // first 64 base64 chars of the key
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'invalid_grant', echoed_key: privateKeyPem }), {
          status: 400,
        }),
    );
    const getToken = makeTokenSource(keyJson, SCOPES, { fetchImpl, now: () => T0 });

    const err = await getToken().then(
      () => null,
      (e: unknown) => e as Error,
    );

    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toContain('400');
    expect(err!.message).toContain('invalid_grant');
    expect(err!.message).not.toContain(keyBodyChunk);
    expect(err!.message).not.toContain('PRIVATE KEY');
    expect(err!.message).not.toContain(assertionOf(fetchImpl));
  });
});
