// The frame's heartbeat: POST /api/display/heartbeat every 60 s with the app version and, where
// there is a kiosk, its health (the contract is in shared/types.ts). The server alerts the owner when the
// beats stop, so a beat that fails is simply missed, and the next one goes out on time.
import type { HeartbeatBody } from '@shared/types';
import { readKioskHealth } from './bridge';
import { defaultFetch, resolveTimers, withTimeout, type FetchImpl, type Timers } from './http';

export const HEARTBEAT_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

export interface HeartbeatOptions {
  url?: string;
  fetchImpl?: FetchImpl;
  timers?: Partial<Timers>;
  readHealth?: () => HeartbeatBody['kiosk'];
}

/**
 * Sends a beat now and then one every 60 s, until the returned function is called. The next beat is
 * scheduled when a beat starts, not when it ends, so a request that hangs (it is given up on after
 * 20 s) does not push the rest back.
 */
export function startHeartbeat(appVersion: string, options: HeartbeatOptions = {}): () => void {
  const url = options.url ?? '/api/display/heartbeat';
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const timers = resolveTimers(options.timers);
  const readHealth = options.readHealth ?? readKioskHealth;

  let timer: unknown = null;

  async function beat(): Promise<void> {
    timer = timers.setTimeout(() => void beat(), HEARTBEAT_INTERVAL_MS);
    try {
      const body: HeartbeatBody = { appVersion, kiosk: readHealth() };
      await withTimeout(timers, REQUEST_TIMEOUT_MS, (signal) =>
        fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          cache: 'no-store',
          credentials: 'same-origin',
          signal,
        }),
      );
    } catch {
      // Missed: the server notices a long enough silence, and the next beat is already scheduled.
    }
  }

  void beat();
  return () => {
    if (timer !== null) timers.clearTimeout(timer);
  };
}
