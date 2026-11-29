// The one number the Worker and the display must agree on, so it lives where both can import it.

/**
 * The events window runs from the start of local today to the end of the day this many days on. The
 * Worker sends exactly that (display/state.ts), and the Month view shows a day as unknown, dimmed
 * and blank, outside it (web/display/logic/layout.ts).
 */
export const WINDOW_DAYS = 30;
