// Types shared by the Worker and the web pages (the web imports this as `@shared/types`). Types
// only, with no imports and no runtime code, so it compiles for Workers and for the WebView alike.

export interface Weather {
  tempF: number; code: number; label: string;
  icon: 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';
  highF: number; lowF: number;
  precipNote: string | null;   // e.g. "Rain after 3pm": first hour from now to midnight with probability >= 50
  fetchedAt: string;
}

export interface Person { id: string; name: string; initial: string; color: string; sort: number }

/**
 * One event as the display shows it. Timed events carry UTC instants (ISO 8601, `...Z`). All-day
 * events carry dates (`YYYY-MM-DD`) with `end` exclusive, so a one-day event on the 1st ends on the 2nd.
 * A `busy` event has no title and no location. `id` is opaque: stable between polls, and unrelated
 * to the Google or ICS ids.
 */
export interface AgendaEvent {
  id: string; title: string | null; start: string; end: string; allDay: boolean;
  location: string | null; people: string[]; busy: boolean; pending: boolean;
}

/**
 * `author` is empty (`''`) while Filming mode is on. `doneAt` is set once a note is marked done;
 * `doneBy` is who did it (null while filming).
 */
export interface Note { id: string; text: string; author: string; createdAt: string; doneAt: string | null; doneBy: string | null }

export interface PhotoRef { id: string; url: string; caption: string | null; width: number; height: number }

export interface DisplayConfig {
  timezone: string;
  idle: { homeAfterMs: number; photoAfterMs: number };
  brightness: {
    dayFrom: string; eveningFrom: string; darkFrom: string;
    day: number; evening: number; nightWake: number; nightWakeMs: number;
  };
  filming: boolean;
}

/** Everything the fridge needs, from `GET /api/display/state`. */
export interface DisplayState {
  serverTime: string;
  version: string;
  people: Person[];
  events: AgendaEvent[];
  weather: Weather | null;
  notes: Note[];
  photos: PhotoRef[];
  config: DisplayConfig;
  /** The oldest successful sync among the calendars on screen; null if any has never synced, or there are none. */
  lastSyncOkAt: string | null;
}

// ---- Cross-plan contract with the kiosk (plan 02) ----
// Copied from the overview plan's "Cross-plan contracts". Change them there first, then here.

/**
 * The JavaScript bridge, injected by the kiosk as `window.Homeboard`. It's absent in a desktop
 * browser, so the page must feature-detect it.
 */
export interface HomeboardBridge {
  setBrightness(level: number): boolean; // 1–255 for day, evening and night-wake; the kiosk clamps
                                          // and scales to the panel; true if applied
  goDark(wakeAtEpochMs: number): boolean; // night: no light until wakeAtEpochMs, presence or touch.
                                          // HOW is the kiosk's darkStrategy (02 Task 6)
  getHealth(): string;                    // JSON string of KioskHealth
  version(): string;                      // kiosk versionName, e.g. "0.3.0"
}

/**
 * With `screen-sleep` the page is paused overnight. The kiosk wakes the screen at `wakeAtEpochMs`
 * or on presence, then dispatches a presence event on resume. Heartbeats pause during the night
 * window, and the alert and soak rules exclude it.
 */
export interface KioskHealth {
  socTempC: number | null;     // null if no readable thermal zone
  freeMemMb: number;
  uptimeS: number;             // since boot
  kioskVersion: string;
  pir: 'ok' | 'none' | 'error';
  darkStrategy: 'backlight-root' | 'brightness-zero' | 'screen-sleep' | 'system-init' | 'min-brightness';
}

/**
 * The body of `POST /api/display/heartbeat`, sent by the display page every 60 s. `kiosk` is null
 * where there is no kiosk bridge (a desktop browser) and `HomeboardBridge.getHealth()` gave nothing.
 */
export interface HeartbeatBody {
  appVersion: string;
  kiosk: KioskHealth | null;
}

/** `GET /api/app/devices/:id/soak?days=N` (behind Cloudflare Access), for 02 Tasks 10–11. */
export interface SoakSummary {
  deviceId: string; from: string; to: string;   // ISO timestamps
  heartbeats: number;
  maxGapMin: number;        // longest heartbeat gap, excluding 03:00–03:10 (planned reload) and,
                            // when darkStrategy is screen-sleep, the night window
  maxSocTempC: number | null;
  uptimeResets: number;     // reboots seen (uptime went down)
  staleStretches: number;   // periods > 10 min with no successful calendar sync (server-side)
}
