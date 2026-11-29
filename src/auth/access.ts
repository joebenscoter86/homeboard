// Cloudflare Access for the phone API. Access puts a signed JWT in `Cf-Access-Jwt-Assertion`; this
// verifies its signature, issuer and audience and takes the caller's email from it. A pattern
// adapted from another project.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env';

const jwksByTeam = new Map<string, JWTVerifyGetKey>();

function remoteKey(team: string): JWTVerifyGetKey {
  let key = jwksByTeam.get(team);
  if (!key) {
    key = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    jwksByTeam.set(team, key);
  }
  return key;
}

/** The host names of this machine, as `URL.hostname` spells them. */
export const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * `DEV_BYPASS_ACCESS=1` skips the check for requests to this machine only, so a flag left on in
 * production cannot open the phone API: a request that reached the deployed Worker was addressed to
 * its real hostname.
 */
export const devBypassed = (env: { DEV_BYPASS_ACCESS?: string }, url: string): boolean =>
  env.DEV_BYPASS_ACCESS === '1' && LOCAL_HOSTNAMES.has(new URL(url).hostname);

/** The `ACCESS_ALLOWED_EMAILS` list as a set of lowercase emails, or null when it is unset or has no entries (no allowlist). */
function allowedEmails(list: string | undefined): Set<string> | null {
  const emails = (list ?? '').split(',').map((email) => email.trim().toLowerCase()).filter((email) => email !== '');
  return emails.length > 0 ? new Set(emails) : null;
}

/**
 * Guards a route with Cloudflare Access and sets `c.var.identity` to the caller's email (`dev` under
 * the local bypass). 500 if the team domain or audience is not configured, 401 on anything else
 * wrong, and 403 when `ACCESS_ALLOWED_EMAILS` is set and the caller's email is not in it. `getKey` replaces the Access signing keys, so tests can sign their own JWTs.
 */
export function accessAuth(opts: { getKey?: JWTVerifyGetKey } = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (devBypassed(c.env, c.req.url)) {
      c.set('identity', 'dev');
      return next();
    }
    const team = c.env.ACCESS_TEAM_DOMAIN;
    const aud = c.env.ACCESS_AUD;
    if (!team || !aud) return c.json({ error: 'auth not configured' }, 500);
    const token = c.req.header('Cf-Access-Jwt-Assertion');
    if (!token) return c.json({ error: 'unauthenticated' }, 401);
    let email: string;
    try {
      const { payload } = await jwtVerify(token, opts.getKey ?? remoteKey(team), {
        issuer: `https://${team}`,
        audience: aud,
        // Access signs with RS256. Naming it means a token signed another way (HS256 keyed by a
        // public value, say) is refused whatever its header claims, and a token with no expiry is too.
        algorithms: ['RS256'],
        requiredClaims: ['exp'],
      });
      if (typeof payload.email !== 'string' || !payload.email) return c.json({ error: 'unauthenticated' }, 401);
      email = payload.email;
      c.set('identity', payload.email);
    } catch {
      return c.json({ error: 'unauthenticated' }, 401);
    }
    // Optional second wall: when the app's Access policy is wider than the household (an identity
    // provider that lets anyone in, say), only the listed emails get through.
    const allowed = allowedEmails(c.env.ACCESS_ALLOWED_EMAILS);
    if (allowed && !allowed.has(email.toLowerCase())) return c.json({ error: 'forbidden' }, 403);
    return next();
  };
}
