// The page's side of the kiosk contract (docs/superpowers/plans/2026-10-22-homeboard-00-overview.md,
// "Cross-plan contracts"). The kiosk app injects `window.Homeboard` and fires `homeboard:presence`;
// in a desktop browser neither exists, and every function here copes with that.
import { isDarkStrategy, isPirState } from '@shared/kiosk';
import type { HomeboardBridge, KioskHealth } from '@shared/types';

declare global {
  interface Window {
    Homeboard?: HomeboardBridge;
  }
}

/**
 * The kiosk's bridge, or null where there is none. Looked up on each call, since it is injected by
 * the host and never changes under us. It only checks for an object: whether `typeof` calls a
 * method of an injected Java object a function varies by WebView, and wrongly saying "no kiosk"
 * would silently switch off the brightness schedule. A call that fails is the caller's to catch.
 */
export function bridge(): HomeboardBridge | null {
  if (typeof window === 'undefined') return null;
  const injected: unknown = window.Homeboard;
  return typeof injected === 'object' && injected !== null ? (injected as HomeboardBridge) : null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The kiosk's health as the heartbeat sends it, or null: no bridge, `getHealth()` throws, or what it
 * returns is not usable JSON. A null still lets the heartbeat go out (`kiosk: null`).
 *
 * Android's `org.json` drops a null value, so a reading the kiosk could not take (`socTempC`) comes
 * through as a missing key, and the server answers a missing key with a 400. So a missing or
 * non-numeric `socTempC` is filled in as null. Any other field that is missing or off the contract
 * makes the whole thing unusable, since the server would refuse it just the same. Keys the contract
 * does not name are dropped.
 */
export function readKioskHealth(): KioskHealth | null {
  const kiosk = bridge();
  if (!kiosk) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(kiosk.getHealth());
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const { socTempC, freeMemMb, uptimeS, kioskVersion, pir, darkStrategy } = raw;
  if (!isNumber(freeMemMb) || !isNumber(uptimeS) || typeof kioskVersion !== 'string') return null;
  if (!isPirState(pir) || !isDarkStrategy(darkStrategy)) return null;
  return {
    socTempC: isNumber(socTempC) ? socTempC : null,
    freeMemMb,
    uptimeS,
    kioskVersion,
    pir,
    darkStrategy,
  };
}

/**
 * Calls `cb` on each presence event the kiosk fires (a PIR rising edge, debounced to one per 2 s)
 * with the time it stamped on it, in epoch ms on the device's clock. An event with no usable stamp
 * counts as arriving now. Returns the function that stops listening.
 */
export function onPresence(cb: (atMs: number) => void): () => void {
  const listener = (event: Event): void => {
    const at = (event as CustomEvent<{ at?: unknown } | null>).detail?.at;
    cb(isNumber(at) ? at : Date.now());
  };
  window.addEventListener('homeboard:presence', listener);
  return () => window.removeEventListener('homeboard:presence', listener);
}
