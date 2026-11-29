// The display's service worker, built to /display/sw.js with scope /display/. It keeps the app
// shell and the photos so a frame that loses Wi-Fi (or reboots without it) shows the last picture
// instead of a blank page. The rules are in swLogic.ts. It never touches /api/display/state, so the
// state always comes live from the Worker.
import { cacheFirst, keepPhotos, networkFirst, PHOTO_CACHE, routeFor, SHELL_CACHE } from './swLogic';

// The page's tsconfig has the DOM library and not the worker one, so this is the part of the worker
// scope that this file uses.
interface WorkerEvent extends Event {
  waitUntil(work: Promise<unknown>): void;
}
interface FetchEvent extends WorkerEvent {
  request: Request;
  respondWith(response: Promise<Response>): void;
}
interface MessageEvent extends WorkerEvent {
  data: unknown;
}
declare const self: {
  location: Location;
  clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: WorkerEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
};

// A new worker takes over at once, rather than waiting for every page using the old one to close:
// the frame has one page, which it reloads every night, and no one is there to close it.
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name !== SHELL_CACHE && name !== PHOTO_CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const route = routeFor(event.request, self.location.origin);
  if (!route) return; // the network answers, as if there were no worker
  const deps = { fetchImpl: (request: Request) => fetch(request), waitUntil: (work: Promise<unknown>) => event.waitUntil(work) };
  event.respondWith(
    caches.open(route === 'photo' ? PHOTO_CACHE : SHELL_CACHE).then((cache) =>
      route === 'photo' ? cacheFirst(cache, event.request, deps) : networkFirst(cache, event.request, deps),
    ),
  );
});

// The page says which photos are in the playlist now (swClient.prunePhotos); the rest are dropped.
self.addEventListener('message', (event) => {
  const message = event.data as { type?: unknown; urls?: unknown } | null;
  if (message?.type !== 'keep-photos' || !Array.isArray(message.urls)) return;
  const urls = message.urls.filter((u): u is string => typeof u === 'string');
  event.waitUntil(caches.open(PHOTO_CACHE).then((cache) => keepPhotos(cache, urls, self.location.origin)));
});
