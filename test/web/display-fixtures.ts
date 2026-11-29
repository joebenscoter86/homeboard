// Shared by the display tests. Fictional data only.
import type { DisplayState } from '@shared/types';

export function makeState(overrides: Partial<DisplayState> = {}): DisplayState {
  return {
    serverTime: '2026-10-22T14:00:00.000Z',
    version: '0.1.0',
    people: [{ id: 'p1', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0 }],
    events: [],
    weather: null,
    notes: [],
    photos: [],
    config: {
      timezone: 'America/Los_Angeles',
      idle: { homeAfterMs: 120_000, photoAfterMs: 300_000 },
      brightness: {
        dayFrom: '06:00', eveningFrom: '21:00', darkFrom: '22:30',
        day: 255, evening: 80, nightWake: 40, nightWakeMs: 60_000,
      },
      filming: false,
    },
    lastSyncOkAt: '2026-10-22T13:59:30.000Z',
    ...overrides,
  };
}

/** A 200 state response with an ETag, as `GET /api/display/state` sends it. */
export const stateResponse = (state: DisplayState, etag = '"v1"'): Response =>
  new Response(JSON.stringify(state), { status: 200, headers: { 'content-type': 'application/json', ETag: etag } });
