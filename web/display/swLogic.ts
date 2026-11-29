// What the service worker does with a request, apart from the worker plumbing in sw.ts, so it can
// be tested with a fake cache. This file must not import anything the page also imports: the worker
// is built as one classic script, and a module shared with the page would become a separate chunk.

/** Bump the suffix to make every frame drop what it has cached (sw.ts deletes caches not named here). */
export const SHELL_CACHE = 'hb-shell-v1';
export const PHOTO_CACHE = 'hb-photos-v1';

const PHOTO_PREFIX = '/api/display/photos/';

/** Each page load re-fetches (and so re-stores) the current files; past this, the oldest are dropped, which are the previous deploys' hashed assets. */
export const MAX_SHELL_ENTRIES = 40;
/** How long a page load waits for the network before showing the cached copy. */
export const NETWORK_TIMEOUT_MS = 5_000;

export type Route = 'photo' | 'shell';

/**
 * How to answer a request, or null to leave it to the network untouched. Photos are cache-first and
 * the page's own files (HTML, scripts, styles, fonts) network-first. Nothing else on the API is
 * ever cached: not the state, not a heartbeat, and no POST.
 */
export function routeFor(request: Pick<Request, 'method' | 'url'>, origin: string): Route | null {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (url.origin !== origin) return null;
  if (url.pathname.startsWith(PHOTO_PREFIX)) return 'photo';
  if (url.pathname.startsWith('/api/')) return null;
  return 'shell';
}

export interface Deps {
  fetchImpl(request: Request): Promise<Response>;
  /** Keeps the worker alive for work that outlasts the response (writing the cache). */
  waitUntil(work: Promise<unknown>): void;
  timeoutMs?: number;
}

// The Vary header is ignored when matching: the same file asked for by a navigation and by a
// fetch() can differ in headers the server varies on, and either is the right answer here.
const matchOptions = (request: Request): CacheQueryOptions => ({ ignoreVary: true, ignoreSearch: request.mode === 'navigate' });

/** A photo's bytes never change, so a cached one is the answer; only a miss goes to the network. */
export async function cacheFirst(cache: Cache, request: Request, deps: Deps): Promise<Response> {
  const hit = await cache.match(request, matchOptions(request));
  if (hit) return hit;
  const response = await deps.fetchImpl(request);
  // Only a whole picture is kept: not a 404 for a hidden photo, nor a 401 for an unpaired frame.
  if (response.status === 200) deps.waitUntil(cache.put(request, response.clone()).catch(() => {}));
  return response;
}

/**
 * The network's answer if it comes within the timeout, and the cache's copy if it fails, is an error
 * status, or is slow, so a deploy shows up on the next load and a frame off the network still boots.
 * With nothing cached it waits for the network however long that takes.
 */
export async function networkFirst(cache: Cache, request: Request, deps: Deps): Promise<Response> {
  const timeoutMs = deps.timeoutMs ?? NETWORK_TIMEOUT_MS;

  const fromNetwork = deps.fetchImpl(request).then((response) => {
    if (response.ok) deps.waitUntil(store(cache, request, response.clone()));
    return response;
  });
  const cached = () => cache.match(request, matchOptions(request));

  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const first = await Promise.race([fromNetwork, slow]);
    if (first) {
      if (first.ok) return first;
      return (await cached()) ?? first;
    }
    const hit = await cached();
    if (hit) {
      fromNetwork.catch(() => {}); // it carries on in the background and refreshes the copy
      return hit;
    }
    return await fromNetwork;
  } catch (err) {
    const hit = await cached();
    if (hit) return hit;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function store(cache: Cache, request: Request, response: Response): Promise<void> {
  try {
    await cache.put(request, response);
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_SHELL_ENTRIES))) await cache.delete(key);
  } catch {
    // A full or failing cache costs offline boots, not this answer.
  }
}

/** Deletes the cached photos whose URL is not in `urls` (the playlist the page is about to show). */
export async function keepPhotos(cache: Cache, urls: string[], origin: string): Promise<void> {
  const keep = new Set(urls.map((u) => new URL(u, origin).href));
  for (const key of await cache.keys()) {
    if (!keep.has(key.url)) await cache.delete(key);
  }
}
