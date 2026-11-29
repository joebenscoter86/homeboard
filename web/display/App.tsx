// The display shell: it polls for the state, keeps the server clock, sends the heartbeat, reloads at
// 03:00, and decides between the splash, the pairing screen and Home. The views under it take what
// they need from `useDisplay()` (context.ts).
import type { ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DisplayState } from '@shared/types';
import { DisplayContext } from './context';
import { scheduleDailyReload } from './dailyReload';
import { ErrorBoundary } from './ErrorBoundary';
import { startHeartbeat } from './heartbeat';
import { createPoller } from './poller';
import { scheduleCrashReload } from './reload';
import { Screen } from './Screen';
import { createServerClock, type ServerClock } from './serverClock';
import { clearState, loadState, saveState } from './stateCache';
import { prunePhotos } from './swClient';
import { Home, type HomeProps } from './views/Home';
import { Pairing } from './views/Pairing';

const STATE_URL = '/api/display/state';

function Splash({ message }: { message: string }) {
  return (
    <main class="splash">
      <h1>Homeboard</h1>
      <p role="status">{message}</p>
    </main>
  );
}

export interface AppProps {
  /** `Home` is the view for a paired frame with a state; a test passes its own to make one that throws. */
  Home?: ComponentType<HomeProps>;
  /** Stands in for the server clock: the dev server's `?now=` (devOverrides.ts). */
  clock?: ServerClock;
}

export function App({ Home: HomeView = Home, clock: clockOverride }: AppProps = {}) {
  // The last state is shown at once, before the first poll; it also sets the floor of the clock.
  const [cached] = useState(loadState);
  const [state, setState] = useState<DisplayState | null>(cached);
  const [unpaired, setUnpaired] = useState(false);
  const [offline, setOffline] = useState(false);
  // Bumped by the first new state after a view crashed, so the view gets to try again. Never otherwise:
  // a new state every few minutes must not rebuild a healthy view and lose what it holds (an open sheet).
  const [viewKey, setViewKey] = useState(0);
  // The Worker's version from a live answer (the page and the Worker are deployed together), which the
  // heartbeat reports: not the cached state's, which may be from before the last deploy.
  const [liveVersion, setLiveVersion] = useState<string | null>(null);
  const [clock] = useState(() => clockOverride ?? createServerClock({ floorIso: cached?.serverTime }));
  // The 03:00 check reads the zone from here, since it outlives any one state.
  const timezone = useRef<string | null>(cached?.config.timezone ?? null);
  const crashed = useRef(false);
  // Set while a reload after a crash is waiting to happen, so a run of crashes plans one reload.
  const crashReloadPending = useRef(false);

  const [poller] = useState(() =>
    createPoller({
      url: STATE_URL,
      onServerTime: (iso, receivedAtMs) => clock.update(iso, receivedAtMs),
      onState(next) {
        timezone.current = next.config.timezone;
        saveState(next);
        prunePhotos(next.photos.map((photo) => photo.url));
        setOffline(false);
        setLiveVersion(next.version);
        if (crashed.current) {
          crashed.current = false;
          setViewKey((key) => key + 1);
        }
        setState(next);
      },
      onUnpaired() {
        // A revoked frame stops showing the household's calendar and drops its cached photos.
        clearState();
        prunePhotos([]);
        timezone.current = null;
        setLiveVersion(null);
        setState(null);
        setUnpaired(true);
      },
      // The stale stamp tells the story once there is something on screen; the splash needs to know before that.
      onError: () => setOffline(true),
    }),
  );

  /** Forgets the state that broke a view, so the next boot does not start from it, and plans a reload. */
  function handleCrash(): void {
    clearState();
    crashed.current = true;
    if (crashReloadPending.current) return;
    crashReloadPending.current = true;
    scheduleCrashReload({
      clock,
      onSettled: () => {
        crashReloadPending.current = false;
      },
    });
  }

  useEffect(() => {
    poller.start();
    // After the network returns or the screen wakes, don't wait out a backoff of up to 5 minutes.
    const pokeNow = () => poller.pokeNow();
    const pokeIfVisible = () => {
      if (!document.hidden) poller.pokeNow();
    };
    addEventListener('online', pokeNow);
    document.addEventListener('visibilitychange', pokeIfVisible);
    const stopReload = scheduleDailyReload({ clock, timezone: () => timezone.current, reload: () => location.reload() });
    return () => {
      poller.stop();
      removeEventListener('online', pokeNow);
      document.removeEventListener('visibilitychange', pokeIfVisible);
      stopReload();
    };
  }, []);

  // Starting again when the version changes sends one beat that carries the new one.
  useEffect(() => (liveVersion ? startHeartbeat(liveVersion) : undefined), [liveVersion]);

  const splash = (message: string) => <Splash message={message} />;
  return (
    <ErrorBoundary key={viewKey} onError={handleCrash} fallback={splash('Something went wrong. Trying again shortly…')}>
      {unpaired ? (
        <Pairing />
      ) : !state ? (
        splash(offline ? 'Can’t reach Homeboard. Trying again…' : 'Connecting…')
      ) : (
        <DisplayContext.Provider value={{ state, clock, poller }}>
          <Screen Home={HomeView} />
        </DisplayContext.Provider>
      )}
    </ErrorBoundary>
  );
}
