// Burn-in: an IPS panel that shows the same edges for months keeps a ghost of them, so the whole
// screen moves by a pixel or two, a step at a time (docs/PRD.md section 7.4).

const SIDE = 5;
const REACH = 2;
const CELLS = SIDE * SIDE;
/** Along the path and back again, so the last position is next to the first, not a jump from it. */
const PERIOD = 2 * (CELLS - 1);
const MINUTE_MS = 60_000;

/**
 * Where the screen sits, in pixels from its true place: -2 to 2 on each axis. It walks a path over
 * all 25 positions, one step a minute, row by row and back, so it is the same for the whole of a
 * minute, never jumps more than a pixel, and needs no state: it depends on the time only.
 */
export function pixelShift(nowMs: number): { x: number; y: number } {
  const step = ((Math.floor(nowMs / MINUTE_MS) % PERIOD) + PERIOD) % PERIOD;
  const cell = step < CELLS ? step : PERIOD - step;
  const row = Math.floor(cell / SIDE);
  const col = cell % SIDE;
  // Odd rows run the other way, so the path never has to cross the screen to start the next row.
  return { x: (row % 2 === 0 ? col : SIDE - 1 - col) - REACH, y: row - REACH };
}
