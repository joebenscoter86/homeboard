import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from 'jose';
import type { Env } from '../../src/env';

export const TEAM = 'team.example.com';
export const AUD = 'aud-test-1';
/**
 * The phone page's own origin: `app.request('/path')` addresses `http://localhost/path`, and a browser
 * names the page's origin in `Origin` on every POST, PUT, PATCH and DELETE.
 */
export const PAGE_ORIGIN = 'http://localhost';

export interface TestAccess {
  /** Verification key to inject through `createApp({ accessKey })`. */
  getKey: JWTVerifyGetKey;
  /** A JWT as Cloudflare Access would sign it. `opts` overrides the issuer, audience and lifetime. */
  sign(claims: Record<string, unknown>, opts?: { iss?: string; aud?: string; expires?: string }): Promise<string>;
  /** The headers of a request from the phone page: a valid JWT for `email`, and the page's own `Origin`. */
  headers(email?: string): Promise<Record<string, string>>;
}

/** A fresh RSA keypair standing in for the Access signing keys. */
export async function makeAccess(): Promise<TestAccess> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  const sign: TestAccess['sign'] = (claims, opts = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? `https://${TEAM}`)
      .setAudience(opts.aud ?? AUD)
      .setExpirationTime(opts.expires ?? '5m')
      .sign(privateKey);
  return {
    getKey: createLocalJWKSet({ keys: [jwk] }),
    sign,
    headers: async (email = 'alex@example.com') => ({ 'Cf-Access-Jwt-Assertion': await sign({ email }), Origin: PAGE_ORIGIN }),
  };
}

/** A worker env with Access configured, for the given D1. */
export const accessEnv = (db: D1Database, extra: Partial<Env> = {}): Env =>
  ({ DB: db, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...extra }) as unknown as Env;
