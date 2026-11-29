// The values `KioskHealth` (shared/types.ts) allows for its two enums, which the Worker checks a
// heartbeat against (health/heartbeat.ts) and the display checks the kiosk bridge's answer against
// (web/display/bridge.ts), so they live where both can import them. No Workers or DOM APIs.
import type { KioskHealth } from './types';

// Keyed by every member of the contract's union, so the compiler says when the contract gains one.
const PIR: Record<KioskHealth['pir'], true> = { ok: true, none: true, error: true };
const DARK: Record<KioskHealth['darkStrategy'], true> = {
  'backlight-root': true, 'brightness-zero': true, 'screen-sleep': true, 'system-init': true, 'min-brightness': true,
};

export const PIR_STATES = Object.keys(PIR) as KioskHealth['pir'][];
export const DARK_STRATEGIES = Object.keys(DARK) as KioskHealth['darkStrategy'][];

export const isPirState = (v: unknown): v is KioskHealth['pir'] => PIR_STATES.some((state) => state === v);
export const isDarkStrategy = (v: unknown): v is KioskHealth['darkStrategy'] =>
  DARK_STRATEGIES.some((strategy) => strategy === v);
