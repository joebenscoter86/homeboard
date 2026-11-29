// The page's side of the service worker (sw.ts): registering it, and telling it which photos the
// playlist still holds. Everything here copes with there being no worker (a desktop dev server, a
// WebView that blocks them): the display then simply runs without an offline cache.

const SW_URL = '/display/sw.js';
const SW_SCOPE = '/display/';

export interface RegisterOptions {
  /** Default: only in a production build, since the dev server has no worker file to serve. */
  enabled?: boolean;
}

export function registerServiceWorker(options: RegisterOptions = {}): void {
  if (!(options.enabled ?? import.meta.env.PROD)) return;
  const container = navigator.serviceWorker;
  if (!container) return;

  const register = () => {
    container
      .register(SW_URL, { scope: SW_SCOPE })
      .then(() => {
        // The first time, this page was loaded without the worker, so none of its files went through it.
        // Once it takes control, fetch them again (they come from the HTTP cache) so it has them stored.
        if (!container.controller) container.addEventListener('controllerchange', warmShell, { once: true });
      })
      .catch(() => {
        // No worker: no offline cache. The display works without it.
      });
  };
  if (document.readyState === 'complete') register();
  else addEventListener('load', register, { once: true });
}

/** Fetches the page and every same-origin file it has loaded, through the worker, which stores them. */
function warmShell(): void {
  const paths = new Set<string>([location.pathname]);
  for (const entry of performance.getEntriesByType('resource')) {
    const url = new URL(entry.name, location.href);
    if (url.origin === location.origin && !url.pathname.startsWith('/api/')) paths.add(url.pathname + url.search);
  }
  for (const path of paths) fetch(path).catch(() => {});
}

/** Tells the worker to keep only the photos at `urls` (the playlist now) and delete the rest of its photo cache. */
export function prunePhotos(urls: string[]): void {
  navigator.serviceWorker?.controller?.postMessage({ type: 'keep-photos', urls });
}
