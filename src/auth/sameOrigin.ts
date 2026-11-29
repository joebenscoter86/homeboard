// Cross-site request forgery guard for the phone API. Cloudflare Access sets its `CF_Authorization`
// cookie SameSite=None unless told otherwise, so a page on another site can make the phone's browser
// send a "simple" request (a form post, a `no-cors` fetch) to /api/app/* that Access lets through
// with a valid JWT. A browser names the page behind every POST, PUT, PATCH and DELETE in `Origin`,
// cross-site or same-origin, so a write is accepted only from the Worker's own origin. Hono's `csrf()`
// is not enough on its own: it lets through a request with no Content-Type, such as `POST /sync`.
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env';
import { devBypassed, LOCAL_HOSTNAMES } from './access';

/** Methods that change nothing, so another site may send them: the browser keeps the answer from it. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** An `http://localhost:<port>` or `http://127.0.0.1:<port>` origin: the Vite dev page. */
function isLocalOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && LOCAL_HOSTNAMES.has(url.hostname);
  } catch {
    return false; // `null`, or not an origin at all
  }
}

/**
 * Refuses (403) any request that may change something unless its `Origin` is the request's own
 * origin. A missing `Origin` is refused too: browsers send it on every such request, and curl-style
 * tooling is not a client of this API. Under the local dev bypass (see `devBypassed`), the Vite dev
 * page on another local port may write as well.
 */
export function sameOriginOnly(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) return next();
    const origin = c.req.header('Origin');
    if (origin !== undefined) {
      if (origin === new URL(c.req.url).origin) return next();
      if (devBypassed(c.env, c.req.url) && isLocalOrigin(origin)) return next();
    }
    return c.json({ error: 'cross-site request refused' }, 403);
  };
}
