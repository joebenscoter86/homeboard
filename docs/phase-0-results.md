# Phase 0 results: the service-account gate

PRD §14 phase 0b, plan 01 Task 4. Run on **2026-10-22** with
`npx tsx scripts/spike-calendar.ts --read <personal calendar> --family <Family calendar>`.

## Result: PASSED

The script printed `SPIKE OK`. A service account on a consumer Gmail account (no Workspace
organization) can read a personal calendar shared with it and write to a shared calendar. The
OAuth fallback (PRD §13) isn't needed.

| Step | Result |
|---|---|
| Access token (RS256 JWT exchange) | OK |
| Read the personal calendar, next 7 days | OK: 2 events, all `visibility: default`, 0 without a title |
| Insert a "Homeboard spike" event on the Family calendar | OK |
| Delete that event | OK |

## Calendars, by role

No IDs, addresses or names are recorded here; they go into D1 at deploy time (plan 01 Task 22).

| Role | Shared with the service account as | Status |
|---|---|---|
| A parent's personal calendar (their primary) | `reader` ("See event details") | shared, read OK |
| The Family calendar: Google's built-in family-group calendar | `writer` ("Make changes to events") | shared, write OK |
| The other parent's personal calendar | `reader` | not shared yet; optional if joint plans live on the Family calendar |
| The Filming calendar (made-up events only) | `writer` ("Make changes to events"): Filming-mode adds go to it | not created yet (Task 22 step 5) |

**The Family calendar is the existing family-group calendar.** No new calendar was created, so Task
4 step 1's "create a Family calendar" is covered by it. In D1 it's the one calendar with
`writable = 1` and `role = 'events'`.

## Private events: still unverified

No event in the read window was private, so we don't yet know which fields a `reader` receives for a
private event. Google's documentation says the details are hidden and only the times come back.

**Open check:** mark one upcoming event on the shared personal calendar as private, rerun the
spike, and record here whether `summary` and `location` come back.

Either answer is safe for the display. The normalizer (plan 01 Task 6) shows an event as "Busy",
with no title or location, whenever `visibility` is `private` or `confidential` or `summary` is
missing.
