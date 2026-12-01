# Sticky-note life cycle (New → Done → Deleted): design

Date: 2026-11-30. Status: written for the owner's review. The owner decided how a note gets
marked done (one tap on the fridge, or a button on the phone page; the name is shown when it's
known) and left every other call to the designer ("use your recommendation at every fork"). The
calls made on the owner's behalf are listed in "Calls the designer made" at the end.

## Why

Today a fridge note can only disappear. The owner wants a note to have three states:

1. **New:** it's on the fridge, still to do.
2. **Done:** someone did the thing. The note stays up, checked off, so the other adult can see it was
   done ("I could see myself wanting to have a note be checked off so that Vera could see that I did
   it").
3. **Deleted:** gone. Done notes have to clear away as they pile up, or the fridge fills.

Success means a household member checks off "take out the recycling" with one tap on the fridge,
the other adult walks past later that evening and sees it ticked, and a day later it's gone without
anybody having to clean up.

## How notes work today (as of `ad98634`)

- **Schema:** `notes (id, text, author, created_at, expires_at, dismissed_at)` in
  `migrations/0001_init.sql`. Every write to the visible set bumps the `notes` row of `revisions`
  (`migrations/0008_revisions_and_sms.sql`) in the same D1 batch, so the fridge, which polls
  `/api/display/notes-rev` every few seconds, sees the change within about 3 s.
- **Three ways out, all different:**
  - Home's ✕ on the fridge (`POST /api/display/notes/:id/dismiss`) sets `dismissed_at`, which hides
    the note.
  - **Clear** on the phone page (`DELETE /api/app/notes/:id`) deletes the row.
  - Expiry hides the note at `expires_at`: 1 h to 168 h, chosen on the phone page, 24 h by default.
    Texted notes get 168 h.
  - The nightly prune (`src/db/prune.ts`) deletes dismissed and expired rows 7 days later
    (`NOTE_DAYS`).
- **Visible set:** `listOpenNotes` (not dismissed, not expired, newest first, `LIMIT 100`) feeds both
  the fridge state (through `visibleNotes` in `src/display/state.ts`, which also applies Filming
  mode's cut) and the phone page's list.
- **Fridge UI:**
  - Home (`web/display/views/Home.tsx`) shows 2 stickies, each with a ✕, then "+N more notes".
  - The Board (`web/display/views/Board.tsx`) shows 3 stickies, newest first, then "+N more". It
    can't be tapped: a touch opens Home.
- **Who's who:** the fridge knows nobody, since it holds only a device cookie. The phone page knows
  the adult from Cloudflare Access (the author is the email's local part, via `authorOf`). A text
  knows its sender (the name in `settings.smsSenders`).

## Goals

- A note can be marked **done**, and the fridge shows it checked off, with who did it when that's
  known.
- **Marking done on the fridge** is a single tap on Home, which records no name.
- **Marking done on the phone page** is a button that records the adult's name automatically.
- A mis-tap is easy to undo, on the fridge and on the phone page.
- Done notes **clear themselves** 24 hours after they're marked done.
- Open notes always get the fridge's slots before done notes.
- Deleting a note outright stays possible, from the phone page only.

## Non-goals

- **Marking done by text** ("done" as a reply). With several notes up, there's no good way to say
  which one, and it adds a parser to a public route. Maybe later.
- **Telling the note's author it was done** (a text back to Vera). Outbound SMS needs the carrier
  registration the text-a-note design avoided. The fridge is the confirmation.
- **Picking a name on the fridge.** A second tap for every check-off isn't worth it, and the fridge
  can't verify who's tapping anyway.
- **A history** of who checked and unchecked a note, and when. Only the current state is kept.
- **A list of past notes** on the phone page. Once a note leaves the fridge it leaves the phone
  page too, as today.
- **Changes to how expiry works for notes that are never done.**

## Anti-goals: failure even if it technically works

- A note that has been done but still looks undone, or the reverse, for more than a few seconds
  after the tap on the fridge. The phone page shows its own taps at once, and catches up with fridge
  taps when it's brought back to the screen (see "The phone page").
- Done notes crowding open notes off the fridge.
- A fridge tap that deletes something, or that can't be undone.
- A kid at the fridge being able to make a note vanish for good.
- Any new animation that loops, or any CSS that WebView 106 can't run.

## Constraints

- **Frame:** 1280×800 at 160 dpi, WebView 106, JS built for `chrome106`. No `oklch()`,
  `color-mix()`, CSS nesting, `:has()` or 8-digit hex colors. No endless animations, and no new
  animation at all for done.
- **Every change to the visible set bumps the notes revision in the same D1 batch**, using the
  bump-if-changed form when a write may be a no-op, as `dismissNote` and `deleteNote` do now.
- **The fridge is hostile hardware.** Its routes stay behind `deviceAuth`, and the fridge gets no new
  power beyond toggling done on a note it can see.
- **A deploy changes config only.** This feature needs a D1 migration, which runs with the existing
  `npm run db:migrate:remote` step. That step needs the owner's yes.
- **No household data in tests or docs.** Use the demo household (Alex and Sam).

## Approaches considered

1. **Two new columns, `done_at` and `done_by`, on `notes` (picked).** Done is a timestamp, like
   `dismissed_at` and `expires_at` already are. Deleted stays a real `DELETE`. It's one small
   migration. The visibility rule grows by one clause, and nothing else about the table changes.
2. **A `status` column (`new` / `done` / `deleted`) with soft delete.** It mirrors the three states
   word for word, but it still needs `done_at` (for the 24-hour window) and `done_by`, so it's the
   same columns plus a redundant one. Soft delete keeps rows nobody will ever read, which the prune
   would then have to delete anyway.
3. **A `note_events` table** (an audit log of done, undone and deleted). It answers "who checked it
   and when" forever, but that history is a non-goal. It costs a join on every poll of the fridge's
   hottest read.

Approach 1 fits how the table already models time, and keeps the poll cheap.

## Design

### Data

Migration `0010_note_done.sql`:

```sql
ALTER TABLE notes ADD COLUMN done_at TEXT;   -- ISO time it was marked done; NULL while new
ALTER TABLE notes ADD COLUMN done_by TEXT;   -- who marked it, when known; NULL from the fridge
-- The prune deletes done rows by done_at, and test/prune.test.ts requires every prune delete to be
-- answered from an index (as 0005 does for dismissed_at and expires_at).
CREATE INDEX notes_done ON notes (done_at);
```

`NoteRow` gains `doneAt: string | null` and `doneBy: string | null`.

`dismissed_at` stays as a legacy column. Rows already dismissed stay hidden and are pruned as now.
New code never sets it (see "The old dismiss route" below).

### The states and their rules

| State | Stored as | On the fridge and phone page? |
|---|---|---|
| New | `done_at IS NULL` | Until `expires_at`, as today |
| Done | `done_at` set | For 24 h after `done_at`, **whatever `expires_at` says** |
| Deleted | no row | No |

- **Doing a note restarts its clock.** A done note shows for 24 hours from when it was done, even if
  its original expiry is sooner. The point of done is that the other adult sees it, and a 1-hour
  note checked off at minute 59 would otherwise vanish a minute later.
- **Undo** clears both `done_at` and `done_by`, and the note goes back to New under its original
  `expires_at`. **If that time has already passed, Undo moves `expires_at` to 24 h from now**, so
  unchecking a mis-tapped note always puts it back on the fridge, and never makes it vanish. SQL:
  `SET done_at = NULL, done_by = NULL, expires_at = CASE WHEN expires_at IS NOT NULL AND expires_at
  <= :now THEN :nowPlus24h ELSE expires_at END`.
- **Done and Undo act only on a note that is visible now.** The fridge's picture can be a poll old,
  so a tap can land on a note that has just expired or left. That tap must not bring it back. Each
  update has the visible-set predicate in its `WHERE`. A note that isn't visible (or doesn't exist,
  or has the legacy `dismissed_at`) answers 404, which the fridge already treats as "it's gone, keep
  it off the screen".
- **Marking an already-done note done** keeps the first `done_at`, and fills in `done_by` only if it
  was empty. So a fridge tap followed by Joe pressing Done on his phone ends up as "Done by joe"
  with the fridge's time. SQL: `SET done_at = COALESCE(done_at, ?), done_by = COALESCE(done_by, ?)`.
- **Notes never done** expire exactly as today. Expiry hides a note; it doesn't mark it done.
- **Prune:** add `DELETE FROM notes WHERE done_at < ?` with the existing `before(NOTE_DAYS)` cutoff.
  A done row is deleted 7 days after it was done, which is 6 days after it left the fridge. The
  existing `expires_at` prune line would also delete a done row whose original expiry is more than 7
  days past. That can only happen after it has left the fridge, so the two rules don't conflict.

### The visible set

`listOpenNotes` becomes, in effect (renaming it `listVisibleNotes` is up to the builder):

```sql
SELECT * FROM notes
WHERE dismissed_at IS NULL
  AND ( (done_at IS NULL AND (expires_at IS NULL OR expires_at > :now))
     OR (done_at IS NOT NULL AND done_at > :nowLess24h) )
ORDER BY (done_at IS NOT NULL), created_at DESC, id
LIMIT 100
```

New notes come first (newest first), then done notes (newest created first). `visibleNotes` in
`src/display/state.ts` applies the same rule in JS, since it re-filters by `now`, and keeps the
order it's given. The 24-hour window is a constant next to `MAX_OPEN_NOTES`
(`DONE_VISIBLE_MS = 24 h`).

A done note leaving the fridge after 24 h needs no revision bump, just as expiry needs none now. The
fridge's regular full-state poll sees the list change (the ETag changes) and drops it.

### The shared `Note` type (fridge state)

`Note` in `src/shared/types.ts` gains `doneAt: string | null` and `doneBy: string | null`. While
Filming mode is on, `doneBy` is `null` for the same reason `author` is `''`: the camera must not show
names. That happens in `visibleNotes`, before the state (and so its ETag) is built, so the name
never reaches the frame while filming. A note marked done during filming is an ordinary done note.
The phone page's `FridgeNote` gains the same two fields.

### Routes

All of them are idempotent. Done and undone return 204 for a visible note and 404 for one that is
unknown or not visible now (see the rules above); `DELETE` keeps its current answers. Each bumps the
notes revision in the same batch only when a row changed (`notesRevBumpIfChanged`). A done or undone
that is a no-op on a visible note (already done, already new) still answers 204.

| Route | Auth | Effect |
|---|---|---|
| `POST /api/display/notes/:id/done` | deviceAuth | `done_at = COALESCE(done_at, now)`; `done_by` untouched |
| `POST /api/display/notes/:id/undone` | deviceAuth | `done_at = NULL, done_by = NULL` |
| `POST /api/display/notes/:id/dismiss` | deviceAuth | **Now an alias of `/done`** (see below) |
| `POST /api/app/notes/:id/done` | Access | `done_at = COALESCE(done_at, now)`, `done_by = COALESCE(done_by, authorOf(identity))` |
| `POST /api/app/notes/:id/undone` | Access | `done_at = NULL, done_by = NULL` |
| `DELETE /api/app/notes/:id` | Access | Unchanged: deletes the row |
| `GET /api/app/notes` | Access | Now returns the visible set, done notes included, with the new fields |

**Who can do what:**
- **Done and undone:** anyone at the fridge, or either adult on the phone page. The fridge can only
  toggle done; it can't create, edit or delete. A kid who checks off a note by mistake can't lose
  anything: the note stays up, and anyone can uncheck it.
- **Delete:** the adults only, on the phone page. The fridge loses its only way to make a note leave
  at once (today's ✕). That's deliberate: a done note leaves on its own in 24 h, and a note posted
  by mistake is deleted from the phone.

**The old dismiss route.** A fridge page loaded before the deploy keeps calling
`/notes/:id/dismiss` until it reloads. Making that route mark the note done, instead of hiding it,
means the old ✕ does something sensible during the changeover and nothing new ever sets
`dismissed_at`. Removing the route is a later cleanup, not part of this work.

### `done_by` names

`done_by` uses the same `authorOf(identity)` as a phone-page note's `author` does, which is the
Access email's local part (for example `alex`). A texted note's author is the sender's display name
(`Alex`), so the two can differ in case. That mismatch already exists for authors, and this design
doesn't fix it. Mapping Access emails to display names is a separate change.

### The fridge

**Home (`Home.tsx`, `StickyNote.tsx`):**
- The ✕ in the sticky's top-right corner becomes a **check-box button** in the same spot and at the
  same size (48×48 px). It's an empty box on a new note and a checked box on a done note. A tap
  toggles it.
- The toggle is **optimistic**, like today's dismiss. Home keeps a local map of `id → done | undone`
  that overrides the state until the next state agrees, or the request fails (then the override is
  dropped and the note snaps back). After the request it calls `poller.pokeNow()`, as dismiss does
  now.
- The `onDismiss` prop is replaced by `onToggleDone(id, done)`. It's given on Home only; the Board
  passes nothing, as now.
- Home still shows 2 notes and then "+N more notes". New notes fill the slots before done ones (the
  order comes from the server).
- A note ticked or unticked on Home **keeps its slot until Home is left**, so a mis-tap can be
  undone in place. The next visit to Home, and the Board, order open notes first.

**Board (`Board.tsx`):** 3 slots and "+N more", as now, filled new-first and then done. Its local
`newestFirst` sort must not undo the server's order. Either sort by (done, createdAt) or drop the
sort and trust the server's order, which is the builder's choice. Done notes on the Board look
exactly as they do on Home, minus the button.

**How a done sticky looks (both views):**

```
 New                              Done
┌─────────────────────┐ [ ]     ┌─────────────────────┐ [✓]
│ Take out the        │         │ T̶a̶k̶e̶ ̶o̶u̶t̶ ̶t̶h̶e̶         │
│ recycling           │         │ r̶e̶c̶y̶c̶l̶i̶n̶g̶             │
│ Sam · 6:48am        │         │ ✓ Done by alex · 7:10pm │
└─────────────────────┘         └─────────────────────┘
```

- The text is struck through (`text-decoration: line-through`) and still readable.
- The paper is a paler, fixed tint per paper color: four new plain 6-digit hex values, not
  `color-mix()` or alpha hex. The text color goes a step lighter. There's no opacity on the whole
  sticky, since that makes the handwriting muddy on the frame.
- The byline swaps to **"✓ Done by {doneBy} · {time}"**, or **"✓ Done · {time}"** when `doneBy` is
  null (a fridge tap, or Filming mode). The time uses the same format as `bylineOf`: today's time,
  or the weekday and time for an earlier day. The author's name isn't shown on a done note.
- There's no animation when a note becomes done or undone. The one-time "stick" plays only when a
  note first arrives. A note that was already on screen and changes state must not replay it, and
  `useArrivals` already keys on the id, so it won't.

### The phone page (`web/app/pages/Note.tsx`)

- The "On the fridge now" list shows new notes first, then done notes.
- **Keeping it current:** after the adult's own Done, Undo or Clear, the list updates at once from
  the answer (as Post and Clear do now). To catch fridge taps, the page fetches `GET /api/app/notes`
  again whenever it comes back to the screen (`visibilitychange` to visible). There's no timer poll
  and no new route. The "time left" text already ticks from the page's `useNow`.
- **Times on the phone page** use the page's existing browser-local formatting (`timeAgo` and
  `formatTimeLeft` in `web/app/format.ts`), not the fridge's household timezone. Both adults' phones
  are in the household's zone, and this matches how the page shows times now.
- **A new note:** the text, author and time left, then **Done** and **Clear** buttons.
- **A done note:** the text struck through, "Done by alex · 2 h ago" (or "Done · 2 h ago" when the
  name isn't known) and "leaves the fridge in 22 h", then **Undo** and **Clear** buttons.
- The section hint changes to: "It shows on the fridge until it runs out. Mark it done and it stays
  up, checked off, for a day."
- The new-note form doesn't change.

### Overlap with other work

- **PR #1 (merged in `ad98634`)** made a tap on the night clock open Home. A separate session
  (branch `feat/night-tap-board`) is changing that so a night tap opens the Board instead. It edits
  `web/display/logic/modes.ts`, `web/display/screenMachine.ts` and their test, none of which this
  design touches. The effect on this design: at night the first tap shows the Board, which can't be
  tapped, and a second tap opens Home to check a note off. That's acceptable.
- This design does change `Home.tsx`, `Board.tsx` and `StickyNote.tsx`. Whichever branch merges
  second rebases on the other.

## Testing (what must be covered)

- **Repos:** done, undone, done-twice (keeps the first time, fills an empty `done_by`), undone on a
  note past its `expires_at` (comes back as New with 24 h), done or undone on a note that isn't
  visible (no change, 404 at the route), the visible-set query (new/done/expired/24 h edges, the new-first order, `LIMIT`),
  and that every change bumps the revision while a no-op doesn't.
- **Routes:** each new route for 204, 404, idempotence and auth (the fridge routes reject a request
  without the device cookie; the app routes reject one without Access). `/dismiss` now marks done.
- **Display state:** done notes carry `doneAt`; Filming mode nulls `doneBy`; a done note past 24 h is
  dropped even with a far-off `expires_at`.
- **Prune:** a done row goes 7 days after `done_at`, and the new delete is answered from
  `notes_done` (the existing query-plan test covers it once the statement is in the list).
- **Web:** the byline text for each case; the phone page refetches on becoming visible; a toggle updates at once and rolls back on failure; the
  Board and Home fill their slots new-first.
- Then run `npm test` and `npm run typecheck`, and check the done look on desktop Chrome at
  1280×800 with the demo data before any deploy.

## Left to the builder

- The exact pale paper tints and the check-box icon, within the CSS limits above.
- Whether to rename `listOpenNotes`, `MAX_OPEN_NOTES` and the `onDismiss` naming.
- Whether the Board keeps a client-side sort or trusts the server's order.
- The PRD's F11 line and the setup docs' wording about dismissing notes, which should be updated to
  match.

## Rollout

1. Merge.
2. With the owner's yes, `npm run db:migrate:remote`, then `npm run deploy`. The migration only adds
   two columns and an index, so the old Worker keeps working against it during the gap between the
   two steps.
3. The fridge picks up the new page on its next reload. Until then, its ✕ marks notes done through
   the aliased `/dismiss` route.

## Calls the designer made

The owner decided where a note is marked done and that the name shows when it's known. Everything
below is the designer's call, made on the owner's instruction to go with the recommendation at every
fork. Each one can be overruled before building.

1. A done note stays up **24 hours** after it's done, even past its original expiry.
2. Done notes **count toward the fridge's slots** (Home 2, Board 3), but always **after** the new
   notes (on Home, a note you just tapped keeps its slot until you leave Home).
3. The fridge's ✕ is **replaced by a check box**. The fridge can no longer remove a note at once;
   deleting is phone-only.
4. **Unchecking** a note whose expiry has passed gives it 24 more hours as New, rather than letting
   it vanish.
5. A tap on a note that just left the fridge **does nothing** (404) and doesn't bring it back.
6. Marking done **by text** and **telling the author** are left out.
7. The phone page **catches up when it's brought back to the screen**, with no polling.
8. `done_by` uses the **Access email's local part**, the same as a phone-page note's author.
9. The old `/dismiss` route **becomes "mark done"** for pages loaded before the deploy.
