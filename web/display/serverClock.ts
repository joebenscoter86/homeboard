// The display's idea of "now". The frame can boot with a wrong clock (2021) until it has been online
// a while, so everything that depends on the date or the hour (the clock, today, the brightness
// schedule, the 03:00 reload) reads this and never `Date.now()`.

export interface ServerClock {
  /** Notes that at device time `receivedAtMs` the server said it was `serverIso`. */
  update(serverIso: string, receivedAtMs: number): void;
  /** Server time in ms since the epoch: the device clock plus the offset the last update measured. */
  now(): number;
  /**
   * Whether the server has spoken since this page loaded. Until then `now()` is a guess (the device's
   * own clock, or the cached state's time moved on), and what must not act on a guess waits for this.
   */
  isLive(): boolean;
}

export interface ServerClockOptions {
  /**
   * The `serverTime` of the state shown from the cache at boot. Until the server speaks, `now()` is
   * never earlier than this, because a clock cannot be before a state we already received. It then
   * moves on with the monotonic clock, so a frame with a 2021 clock and no network still ticks.
   */
  floorIso?: string | null;
  deviceNow?: () => number;
  monotonic?: () => number;
}

/**
 * The offset is measured again at every poll. If the device's clock is corrected between two polls
 * (NTP fixing a 2021 boot clock), `now()` is wrong until the next one.
 */
export function createServerClock(options: ServerClockOptions = {}): ServerClock {
  const deviceNow = options.deviceNow ?? (() => Date.now());
  const monotonic = options.monotonic ?? (() => performance.now());

  const parsedFloor = options.floorIso ? Date.parse(options.floorIso) : NaN;
  const floorMs = Number.isFinite(parsedFloor) ? parsedFloor : null;
  const floorSetAt = monotonic();
  let offsetMs: number | null = null;

  return {
    update(serverIso, receivedAtMs) {
      const serverMs = Date.parse(serverIso);
      if (!Number.isFinite(serverMs) || !Number.isFinite(receivedAtMs)) return;
      offsetMs = serverMs - receivedAtMs;
    },
    isLive: () => offsetMs !== null,
    now() {
      const device = deviceNow();
      if (offsetMs !== null) return device + offsetMs;
      if (floorMs === null) return device;
      return Math.max(device, floorMs + (monotonic() - floorSetAt));
    },
  };
}
