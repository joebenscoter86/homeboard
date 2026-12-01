// The last DisplayState, kept in localStorage so a frame that boots with no network (a power cut
// that outlasted the router) shows the calendar it had instead of a blank screen. Storage can be
// full, blocked or corrupt, and none of that may break the page.
import type { DisplayState } from '@shared/types';

const KEY = 'hb:lastState';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A cheap check that what came out of storage is a DisplayState: the fields the views read first. A
 * cache written by an older build, or a corrupt one, is dropped here instead of reaching them.
 */
function isDisplayState(value: unknown): value is DisplayState {
  if (!isRecord(value)) return false;
  const { serverTime, version, config } = value;
  if (typeof serverTime !== 'string' || !Number.isFinite(Date.parse(serverTime)) || typeof version !== 'string') return false;
  if (!isRecord(config) || typeof config.timezone !== 'string' || !isRecord(config.idle) || !isRecord(config.brightness)) return false;
  return ['people', 'events', 'notes', 'photos'].every((key) => Array.isArray(value[key]));
}

export function loadState(): DisplayState | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isDisplayState(parsed)) return null;
    // A cache from before notes could be done has no doneAt: read that as not done.
    return { ...parsed, notes: parsed.notes.map((n) => ({ ...n, doneAt: n.doneAt ?? null, doneBy: n.doneBy ?? null })) };
  } catch {
    return null;
  }
}

export function saveState(state: DisplayState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Full or blocked: the next boot without a network shows the splash instead.
  }
}

export function clearState(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing was stored that we could reach.
  }
}
