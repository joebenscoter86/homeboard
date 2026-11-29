import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cacheFirst, keepPhotos, MAX_SHELL_ENTRIES, networkFirst, NETWORK_TIMEOUT_MS, routeFor,
} from '../../web/display/swLogic';

const ORIGIN = 'https://homeboard.example.com';
const at = (path: string) => `${ORIGIN}${path}`;
const req = (path: string, init?: RequestInit) => new Request(at(path), init);

/** The bit of the Cache API the worker uses, on a Map. Like the real one, a put moves the entry to the end. */
class FakeCache {
  entries = new Map<string, Response>();
  private key(r: Request | string) {
    return typeof r === 'string' ? r : r.url;
  }
  async match(r: Request | string, options: CacheQueryOptions = {}) {
    let key = this.key(r);
    if (options.ignoreSearch) {
      key = key.split('?')[0]!;
      for (const [k, v] of this.entries) if (k.split('?')[0] === key) return v.clone();
      return undefined;
    }
    return this.entries.get(key)?.clone();
  }
  async put(r: Request | string, response: Response) {
    this.entries.delete(this.key(r));
    this.entries.set(this.key(r), response);
  }
  async delete(r: Request | string) {
    return this.entries.delete(this.key(r));
  }
  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
  get urls() {
    return [...this.entries.keys()];
  }
}

function deps(fetchImpl: (r: Request) => Promise<Response>) {
  const pending: Promise<unknown>[] = [];
  return { fetchImpl, waitUntil: (p: Promise<unknown>) => void pending.push(p), settle: () => Promise.all(pending) };
}

const ok = (body: string) => new Response(body, { status: 200 });
const asCache = (c: FakeCache) => c as unknown as Cache;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('routeFor', () => {
  it('sends photos to the photo cache and the app shell to the shell cache', () => {
    expect(routeFor(req('/api/display/photos/abc123'), ORIGIN)).toBe('photo');
    expect(routeFor(req('/display/'), ORIGIN)).toBe('shell');
    expect(routeFor(req('/display/?x=1'), ORIGIN)).toBe('shell');
    expect(routeFor(req('/assets/display-Xt30Cd2X.js'), ORIGIN)).toBe('shell');
    expect(routeFor(req('/assets/figtree-latin-400-normal-AbC.woff2'), ORIGIN)).toBe('shell');
  });

  it('leaves everything else on the API to the network: never the state, never a POST', () => {
    expect(routeFor(req('/api/display/state'), ORIGIN)).toBeNull();
    expect(routeFor(req('/api/display/heartbeat', { method: 'POST', body: '{}' }), ORIGIN)).toBeNull();
    expect(routeFor(req('/api/display/events', { method: 'POST', body: '{}' }), ORIGIN)).toBeNull();
    expect(routeFor(req('/api/pair/status?pairId=1'), ORIGIN)).toBeNull();
    expect(routeFor(req('/api/display/photos/abc123', { method: 'DELETE' }), ORIGIN)).toBeNull();
  });

  it('leaves other origins and non-GET shell requests alone', () => {
    expect(routeFor(new Request('https://cdn.example.net/x.js'), ORIGIN)).toBeNull();
    expect(routeFor(req('/display/', { method: 'POST', body: 'x' }), ORIGIN)).toBeNull();
  });
});

describe('cacheFirst (photos)', () => {
  it('fetches a photo once, then answers from the cache', async () => {
    const cache = new FakeCache();
    const fetchImpl = vi.fn(async () => ok('jpeg bytes'));
    const d = deps(fetchImpl);

    const first = await cacheFirst(asCache(cache), req('/api/display/photos/a'), d);
    await d.settle();
    const second = await cacheFirst(asCache(cache), req('/api/display/photos/a'), d);

    expect(await first.text()).toBe('jpeg bytes');
    expect(await second.text()).toBe('jpeg bytes');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('answers from the cache when the network is gone', async () => {
    const cache = new FakeCache();
    const d = deps(async () => ok('jpeg bytes'));
    await cacheFirst(asCache(cache), req('/api/display/photos/a'), d);
    await d.settle();

    const offline = deps(async () => Promise.reject(new TypeError('Failed to fetch')));
    const hit = await cacheFirst(asCache(cache), req('/api/display/photos/a'), offline);

    expect(await hit.text()).toBe('jpeg bytes');
  });

  it('does not keep an answer that is not a picture (404 for a hidden photo, 401 once unpaired)', async () => {
    const cache = new FakeCache();
    for (const status of [404, 401, 500]) {
      const d = deps(async () => new Response('{"error":"x"}', { status }));
      const res = await cacheFirst(asCache(cache), req('/api/display/photos/a'), d);
      await d.settle();
      expect(res.status).toBe(status);
    }
    expect(cache.urls).toEqual([]);
  });

  it('rejects when the photo is not cached and the network is gone', async () => {
    const d = deps(async () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(cacheFirst(asCache(new FakeCache()), req('/api/display/photos/a'), d)).rejects.toThrow('Failed to fetch');
  });
});

describe('networkFirst (app shell)', () => {
  it('answers from the network and keeps a copy', async () => {
    const cache = new FakeCache();
    const d = deps(async () => ok('<html>new</html>'));

    const res = await networkFirst(asCache(cache), req('/display/'), d);
    await d.settle();

    expect(await res.text()).toBe('<html>new</html>');
    expect(cache.urls).toEqual([at('/display/')]);
    expect(await (await cache.match(at('/display/')))!.text()).toBe('<html>new</html>');
  });

  it('prefers the network over a cached copy, so a deploy shows up on the next load', async () => {
    const cache = new FakeCache();
    await cache.put(at('/display/'), ok('<html>old</html>'));
    const d = deps(async () => ok('<html>new</html>'));

    const res = await networkFirst(asCache(cache), req('/display/'), d);
    await d.settle();

    expect(await res.text()).toBe('<html>new</html>');
    expect(await (await cache.match(at('/display/')))!.text()).toBe('<html>new</html>');
  });

  it('falls back to the cached copy when the network fails', async () => {
    const cache = new FakeCache();
    await cache.put(at('/assets/display-1.js'), ok('console.log(1)'));
    const d = deps(async () => Promise.reject(new TypeError('Failed to fetch')));

    const res = await networkFirst(asCache(cache), req('/assets/display-1.js'), d);

    expect(await res.text()).toBe('console.log(1)');
  });

  it('rejects when the network fails and nothing is cached', async () => {
    const d = deps(async () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(networkFirst(asCache(new FakeCache()), req('/display/'), d)).rejects.toThrow('Failed to fetch');
  });

  it('serves the cached copy rather than a server error, and the error if there is no copy', async () => {
    const cache = new FakeCache();
    const failing = deps(async () => new Response('bad gateway', { status: 502 }));

    const bare = await networkFirst(asCache(cache), req('/display/'), failing);
    await failing.settle();
    expect(bare.status).toBe(502);
    expect(cache.urls).toEqual([]); // an error page is never kept

    await cache.put(at('/display/'), ok('<html>old</html>'));
    const withCopy = await networkFirst(asCache(cache), req('/display/'), failing);
    expect(await withCopy.text()).toBe('<html>old</html>');
  });

  it('gives up on a network that does not answer, if there is a copy to show', async () => {
    const cache = new FakeCache();
    await cache.put(at('/display/'), ok('<html>old</html>'));
    const d = deps(() => new Promise<Response>(() => {}));

    const pending = networkFirst(asCache(cache), req('/display/'), d);
    await vi.advanceTimersByTimeAsync(NETWORK_TIMEOUT_MS);

    expect(await (await pending).text()).toBe('<html>old</html>');
  });

  it('keeps waiting for a slow network when there is no copy', async () => {
    let answer!: (r: Response) => void;
    const d = deps(() => new Promise<Response>((resolve) => { answer = resolve; }));

    const pending = networkFirst(asCache(new FakeCache()), req('/display/'), d);
    await vi.advanceTimersByTimeAsync(NETWORK_TIMEOUT_MS * 3);
    answer(ok('<html>slow</html>'));

    expect(await (await pending).text()).toBe('<html>slow</html>');
  });

  it('finds the cached page for a navigation even if the query string differs', async () => {
    const cache = new FakeCache();
    await cache.put(at('/display/'), ok('<html>old</html>'));
    const d = deps(async () => Promise.reject(new TypeError('Failed to fetch')));
    const navigation = Object.defineProperty(req('/display/?kiosk=1'), 'mode', { value: 'navigate' });

    const res = await networkFirst(asCache(cache), navigation, d);

    expect(await res.text()).toBe('<html>old</html>');
  });

  it('keeps the shell cache to the newest entries, so old hashed assets age out', async () => {
    const cache = new FakeCache();
    for (let i = 0; i < MAX_SHELL_ENTRIES; i++) await cache.put(at(`/assets/old-${i}.js`), ok('x'));
    const d = deps(async () => ok('new'));

    await networkFirst(asCache(cache), req('/assets/new-1.js'), d);
    await d.settle();
    await networkFirst(asCache(cache), req('/assets/new-2.js'), d);
    await d.settle();

    expect(cache.urls).toHaveLength(MAX_SHELL_ENTRIES);
    expect(cache.urls).not.toContain(at('/assets/old-0.js'));
    expect(cache.urls).not.toContain(at('/assets/old-1.js'));
    expect(cache.urls.slice(-2)).toEqual([at('/assets/new-1.js'), at('/assets/new-2.js')]);
  });
});

describe('keepPhotos', () => {
  it('drops cached photos that are not in the list', async () => {
    const cache = new FakeCache();
    for (const id of ['a', 'b', 'c']) await cache.put(at(`/api/display/photos/${id}`), ok(id));

    await keepPhotos(asCache(cache), ['/api/display/photos/b', '/api/display/photos/zzz'], ORIGIN);

    expect(cache.urls).toEqual([at('/api/display/photos/b')]);
  });

  it('drops them all for an empty list', async () => {
    const cache = new FakeCache();
    await cache.put(at('/api/display/photos/a'), ok('a'));

    await keepPhotos(asCache(cache), [], ORIGIN);

    expect(cache.urls).toEqual([]);
  });
});
