// The two limits of the fridge's Add sheet that the Worker enforces (display/fridgeAdd.ts) and the
// sheet keeps to (web/display/logic/addEvent.ts), so they live where both can import them.

export const MAX_TITLE_CHARS = 120;
/** The latest day an event may be added for: this many days after local today. */
export const MAX_DAYS_AHEAD = 365;
