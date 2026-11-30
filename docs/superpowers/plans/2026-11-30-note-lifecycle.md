# Sticky-note life cycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fridge note can be marked done (one tap on Home, or Done on the phone page with the
adult's name), shows checked off for 24 hours, then leaves on its own. Delete stays phone-only.

**Architecture:** Two new columns on `notes` (`done_at`, `done_by`) and an index. A single
visibility rule lives in `src/notes/visibility.ts`, in SQL and JS forms, and the repo, the display
state and the routes all use it. Guarded `UPDATE`s mark notes done and undone, each batched with the
bump-if-changed notes revision. On the fridge, the sticky's ✕ becomes a check box with an optimistic
override, and the phone page gets Done and Undo buttons plus a refetch whenever it's shown again.

**Tech Stack:** Cloudflare Workers, D1 (SQLite), Hono, Preact, Vitest, TypeScript.

**Spec:** `docs/superpowers/specs/2026-11-30-note-lifecycle-design.md`

## Global Constraints

- **Fridge CSS:** WebView 106. No `oklch()`, `color-mix()`, CSS nesting, `:has()` or 8-digit hex
  colors. No endless animations, and no new animation at all for done or undone.
- **Every change to the visible set bumps the notes revision in the same D1 batch.** Use
  `notesRevBumpIfChanged` after an update that may change no row.
- **Fridge routes** stay behind `deviceAuth`, and phone routes behind Access. The fridge can toggle
  done; it can never delete.
- **Constants:** `DONE_VISIBLE_MS = 24 h`. Undo on a note past `expires_at` sets `expires_at` to
  now + 24 h. The prune of done rows uses the existing `NOTE_DAYS = 7` cutoff.
- **Tests and docs** use the demo household only (Alex and Sam, `alex@example.com`).
- **No household data in commits.** Gitleaks runs on every commit; never use `--no-verify`. Stage
  files by name.
- **Before calling a task done:** `npm test` and `npm run typecheck` pass.
- **Don't edit** `web/display/logic/modes.ts`, `web/display/screenMachine.ts` or
  `test/web/screen-machine.test.ts`. The night-tap session owns them.

## Review Focus

1. **A tap on a note that just expired.** It must not come back. Done and undone return 404, and
   Home keeps the note off the screen (Task 3's route test and Task 5's Home test).
2. **Undo on a done note whose original expiry has passed.** It must come back as New for 24 h, not
   vanish (Task 1's repo test).
3. **Done twice: a fridge tap, then Done on the phone.** It keeps the fridge's time, fills in the
   name, and bumps the revision once for each real change (Task 1).
4. **Filming mode.** `doneBy` must never reach the frame while filming, including in the ETag'd body
   (Task 2).
5. **A page loaded before the deploy calling `/dismiss`.** It must mark the note done, not hide it
   forever (Task 3).

---

### Task 1: Schema, visibility rule and repo writes

**Files:**
- Create: `migrations/0010_note_done.sql`
- Create: `src/notes/visibility.ts`
- Modify: `src/db/rows.ts` (`NoteRow`)
- Modify: `src/db/repos.ts`: rename `listOpenNotes` to `listVisibleNotes` and `MAX_OPEN_NOTES` to
  `MAX_VISIBLE_NOTES`; add `markNoteDone` and `markNoteUndone`; remove `dismissNote`
- Modify: `src/db/prune.ts`
- Modify: the callers of `listOpenNotes` (`src/routes/display.ts`, `src/routes/notes.ts`) and of
  `dismissNote` (`src/routes/notes.ts`, `test/display-state.test.ts`). For now, point the route's
  `/dismiss` at `markNoteDone`; Task 3 finishes the routes.
- Test: `test/repos.test.ts`, `test/prune.test.ts`

**Interfaces:**
- Produces:
  - `migrations/0010_note_done.sql`: `ALTER TABLE notes ADD COLUMN done_at TEXT; ALTER TABLE notes ADD COLUMN done_by TEXT; CREATE INDEX notes_done ON notes (done_at);`
  - `NoteRow` gains `doneAt: string | null; doneBy: string | null`.
  - `src/notes/visibility.ts`:
    - `export const DONE_VISIBLE_MS = 24 * 3_600_000;`
    - `export function isNoteVisible(note: Pick<NoteRow, 'dismissedAt' | 'doneAt' | 'expiresAt'>, nowMs: number): boolean`
    - `export const VISIBLE_SQL: string`: a `WHERE` fragment with two `?` binds, in this order:
      the `now` ISO time, then the `now - DONE_VISIBLE_MS` ISO time.
    - `export const visibleBinds = (nowMs: number): [string, string]`.
    - Rule (spec "The states and their rules"): `dismissed_at IS NULL AND ((done_at IS NULL AND (expires_at IS NULL OR expires_at > now)) OR (done_at IS NOT NULL AND done_at > now-24h))`.
  - `src/db/repos.ts`:
    - `listVisibleNotes(db: D1Database, nowMs: number): Promise<NoteRow[]>`, ordered
      `(done_at IS NOT NULL), created_at DESC, id`, `LIMIT MAX_VISIBLE_NOTES` (100).
    - `type NoteToggle = 'changed' | 'unchanged' | 'not-visible'`.
    - `markNoteDone(db: D1Database, id: string, opts: { nowMs: number; by: string | null }): Promise<NoteToggle>`
    - `markNoteUndone(db: D1Database, id: string, nowMs: number): Promise<NoteToggle>`

- [ ] **Step 1: Write the failing repo tests** in `test/repos.test.ts`, in a new
  `describe('note done and undone')`. All times come from a fixed `T0`. Use `createNote` with the
  demo author `alex`.
  - `markNoteDone(db, 'n1', { nowMs: T0, by: null })` returns `'changed'`. The row then has
    `doneAt: iso(T0), doneBy: null`, and `getNotesRev` went up by 1.
  - Calling it again with `by: 'alex'` at `T0 + 60_000` returns `'changed'`. The row has
    `doneAt: iso(T0)` (kept) and `doneBy: 'alex'` (filled).
  - A third call with `by: 'sam'` returns `'unchanged'`, `doneBy` stays `'alex'`, and the revision
    doesn't move.
  - `markNoteUndone` on a done note with `expiresAt: iso(T0 + HOUR)`, at `T0`, returns `'changed'`
    and leaves `doneAt: null, doneBy: null, expiresAt: iso(T0 + HOUR)`.
  - `markNoteUndone` on a done note with `expiresAt: iso(T0 - HOUR)`, at `T0`, returns `'changed'`
    and sets `expiresAt: iso(T0 + 24 * HOUR)`.
  - `markNoteUndone` on a note that isn't done returns `'unchanged'`, and the revision doesn't move.
  - These return `'not-visible'` and leave the row unchanged:
    - `markNoteDone` on a note with `expiresAt: iso(T0 - 1)`, at `T0`;
    - either call on a note done at `iso(T0 - 25 * HOUR)`;
    - either call on a row with `dismissed_at` set (insert it with SQL);
    - either call on an unknown id.
  - `listVisibleNotes(db, T0)` with:
    - `a`, new, created `T0-3h`;
    - `b`, new, created `T0-1h`;
    - `c`, done at `T0-23h`, created `T0-2h`, `expiresAt: T0-22h`;
    - `d`, done at `T0-25h`;
    - `e`, expired;

    returns ids `['b', 'a', 'c']`.
- [ ] **Step 2: Write the failing prune test** in `test/prune.test.ts`: a row with
  `done_at = before 7 days` is deleted, and one done 6 days ago is kept. The existing query-plan
  `it.each` covers the new statement automatically.
- [ ] **Step 3: Run them**

  Run: `npx vitest run test/repos.test.ts test/prune.test.ts`

  Expected: FAIL, because `markNoteDone` isn't exported and the `done_at` column is unknown.
- [ ] **Step 4: Implement.**
  - Write the migration, `visibility.ts`, the `NoteRow` fields and the repo functions.
  - Add `{ sql: 'DELETE FROM notes WHERE done_at < ?', cutoff: before(NOTE_DAYS) }` to
    `pruneStatements`.
  - Each toggle is one `db.batch([guardedUpdate, notesRevBumpIfChanged(db)])`:
    - **done:**
      `UPDATE notes SET done_at = COALESCE(done_at, ?), done_by = COALESCE(done_by, ?) WHERE id = ? AND <VISIBLE_SQL> AND (done_at IS NULL OR (done_by IS NULL AND ? IS NOT NULL))`.
    - **undone:**
      `UPDATE notes SET done_at = NULL, done_by = NULL, expires_at = CASE WHEN expires_at IS NOT NULL AND expires_at <= ? THEN ? ELSE expires_at END WHERE id = ? AND <VISIBLE_SQL> AND done_at IS NOT NULL`.
    - When `changes === 0`, read the row with `getNote`. Return `'unchanged'` if it exists and
      `isNoteVisible`, else `'not-visible'`.
  - Update the `createNote` round-trip test's expected row to include `doneAt: null, doneBy: null`.
- [ ] **Step 5: Run and pass**

  Run: `npx vitest run test/repos.test.ts test/prune.test.ts && npm run typecheck`

  Expected: PASS.
- [ ] **Step 6: Commit** the migration, `src/notes/visibility.ts`, `src/db/rows.ts`,
  `src/db/repos.ts`, `src/db/prune.ts`, the touched routes and the touched tests, by name, with the
  message `feat: notes can be marked done and undone in D1`.

### Task 2: Display state carries done

**Files:**
- Modify: `src/shared/types.ts` (`Note`)
- Modify: `src/display/state.ts` (`visibleNotes`)
- Test: `test/display-state.test.ts`

**Interfaces:**
- Consumes: `isNoteVisible` from Task 1.
- Produces: `Note` = `{ id; text; author; createdAt; doneAt: string | null; doneBy: string | null }`.
  While filming, `author` is `''` and `doneBy` is `null`.

- [ ] **Step 1: Write the failing tests:**
  - A done note (done at `T0-2h`, `expiresAt: T0-1h`) is in `state.notes` with `doneAt` and
    `doneBy: 'Alex'`.
  - A note done at `T0-25h` with `expiresAt: null` isn't in `state.notes`.
  - With filming on, a done note created after filming began has `doneBy: null` and `author: ''`,
    and `JSON.stringify(state)` doesn't contain `'Alex'`.
  - The order is kept as given (the repo sorts it).
- [ ] **Step 2: Run them**

  Run: `npx vitest run test/display-state.test.ts`

  Expected: FAIL.
- [ ] **Step 3: Implement.** `visibleNotes` filters with `isNoteVisible(n, now)` plus the existing
  filming cut, and maps `doneAt` and `doneBy` (`null` when filming).
- [ ] **Step 4: Run and pass**

  Run: `npx vitest run test/display-state.test.ts && npm run typecheck`

  Expected: PASS. If the fridge web fixtures in `test/web/display-fixtures.ts` now fail to
  typecheck, give their notes `doneAt: null, doneBy: null`.
- [ ] **Step 5: Commit** `src/shared/types.ts`, `src/display/state.ts` and the touched tests, with
  the message `feat: the fridge state carries a note's done time and who did it`.

### Task 3: Routes

**Files:**
- Modify: `src/routes/notes.ts`
- Test: `test/display-writes.test.ts`, `test/app-api.test.ts`

**Interfaces:**
- Consumes: `markNoteDone`, `markNoteUndone`, `NoteToggle` and `listVisibleNotes` from Task 1;
  `authorOf` (already in `notes.ts`).
- Produces:
  - `POST /api/display/notes/:id/done` (device cookie): `{ by: null }`.
  - `POST /api/display/notes/:id/undone` (device cookie).
  - `POST /api/display/notes/:id/dismiss`: behaves exactly like `/done`.
  - `POST /api/app/notes/:id/done` (Access): `{ by: authorOf(identity) }`.
  - `POST /api/app/notes/:id/undone` (Access).
  - `GET /api/app/notes` returns `listVisibleNotes` rows, with `doneAt` and `doneBy`.
  - `'not-visible'` answers 404 `{ error: 'unknown note' }`. Otherwise the answer is 204 with no
    body.

- [ ] **Step 1: Write the failing tests:**
  - **display-writes:**
    - `/done` marks the note done with `done_by` NULL and answers 204.
    - `/undone` reverses it.
    - Both answer 404 for an unknown id and for an expired note.
    - Both answer 401 or 403 (whatever the existing deviceAuth tests expect) without the cookie.
    - `/dismiss` sets `done_at` and leaves `dismissed_at` NULL. Rewrite the two existing dismiss
      tests at lines ~72–100 to expect this.
    - `GET /api/display/notes-rev` moves after `/done`.
  - **app-api:**
    - `POST /api/app/notes/:id/done` as `alex.b+fridge@example.com` stores `done_by = 'alex.b+fridge'`
      (the same `authorOf` as the author test at ~line 708).
    - `/undone` clears it.
    - Both are rejected without Access, like the existing guard tests.
    - `GET` lists a new note before a done one, with `doneAt` and `doneBy`.
- [ ] **Step 2: Run them**

  Run: `npx vitest run test/display-writes.test.ts test/app-api.test.ts`

  Expected: FAIL.
- [ ] **Step 3: Implement** the five handlers in `src/routes/notes.ts`. One helper,
  `answer(c, result: NoteToggle)`, maps the result to 204 or 404. Update the file's header comment:
  the phone page deletes, and both sides mark done and undone.
- [ ] **Step 4: Run and pass**

  Run: `npx vitest run test/display-writes.test.ts test/app-api.test.ts test/route-guards.test.ts && npm run typecheck`

  Expected: PASS.
- [ ] **Step 5: Commit** `src/routes/notes.ts` and the tests, with the message
  `feat: done and undone routes for the fridge and the phone page`.

### Task 4: The done sticky

**Files:**
- Modify: `web/display/components/StickyNote.tsx`
- Modify: `web/display/styles.css` (the sticky block, about lines 147–190)
- Test: `test/web/sticky-note.test.tsx`

**Interfaces:**
- Consumes: `Note` with `doneAt` and `doneBy` (Task 2).
- Produces:
  - `StickyNoteProps.onToggleDone?(id: string, done: boolean): void` replaces `onDismiss`. `done` is
    the state the tap asks for.
  - `bylineOf(note, tz, nowMs)`:
    - for a done note, `'✓ Done by {doneBy} · {time}'`, or `'✓ Done · {time}'` when `doneBy` is
      null, where `{time}` is `doneAt` in the existing today, or weekday-and-time, form;
    - for a new note, unchanged.
  - CSS classes:
    - `.sticky-done` on a done note's section;
    - `.sticky-check` on the button, which has `aria-label` `'Mark done'` on a new note and
      `'Mark not done'` on a done note, and `aria-pressed` set to the done state.

- [ ] **Step 1: Write the failing tests:**
  - The byline is `'✓ Done by alex · 7:10pm'` for a done note done today with `doneBy: 'alex'`, and
    `'✓ Done · 7:10pm'` with `doneBy: null`. A note done yesterday gets the weekday.
  - A done note has the class `sticky-done`.
  - With `onToggleDone`, a new note's "Mark done" button calls `(id, true)`, and a done note's
    "Mark not done" calls `(id, false)`.
  - Without the handler there's no button.
  - A note that turns done while mounted doesn't gain `sticky-arrived`.
  - Replace the old "has a dismiss button" test.
- [ ] **Step 2: Run them**

  Run: `npx vitest run test/web/sticky-note.test.tsx`

  Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The button keeps the old 48×48 float. Rename `.sticky-dismiss` to `.sticky-check`.
  - The icon is an empty rounded square, or the square with a tick, as inline SVG.
  - CSS:
    - `.sticky-done .sticky-text { text-decoration: line-through; }`
    - a lighter text color on done notes;
    - four paler 6-digit hex paper tints: `.sticky-done.paper-0` through `.paper-3`.
  - No opacity on the whole sticky and no transition.
- [ ] **Step 4: Run and pass**

  Run: `npx vitest run test/web/sticky-note.test.tsx test/web/csp.test.ts && npm run typecheck`

  Expected: PASS. (`home.test.tsx`'s 48px rule test will fail until Task 5 renames its selector. If
  it does, change `.sticky-dismiss` to `.sticky-check` there in this task.)
- [ ] **Step 5: Commit** the component, the CSS and the tests, with the message
  `feat: a done sticky is struck through, paler and signed`.

### Task 5: Home toggles done; Home and Board fill new-first

**Files:**
- Create: `web/display/logic/notes.ts`
- Modify: `web/display/views/Home.tsx`, `web/display/views/Board.tsx`
- Test: `test/web/home.test.tsx`, `test/web/board.test.tsx`; new `test/web/note-order.test.ts`

**Interfaces:**
- Consumes: `onToggleDone` (Task 4); `/api/display/notes/:id/done` and `/undone` (Task 3).
- Produces, in `web/display/logic/notes.ts`:
  - `forFridge(notes: Note[]): Note[]`: new notes first, then done; each group newest `createdAt`
    first. It's stable, and it replaces Board's `newestFirst`.
  - `withOverrides(notes: Note[], overrides: ReadonlyMap<string, boolean>, nowIso: string): Note[]`
    applies a pending toggle:
    - `true` sets `doneAt` to `note.doneAt ?? nowIso`;
    - `false` sets `doneAt: null, doneBy: null`.

- [ ] **Step 1: Write the failing tests:**
  - **note-order:**
    - `forFridge` orders new `[t-1h, t-3h]`, then done `[t-2h]`.
    - `withOverrides` flips one note each way and leaves the others alone.
  - **home:**
    - Tapping "Mark done" shows `sticky-done` at once, POSTs `/api/display/notes/n1/done`, and
      calls `pokeNow`.
    - On a network failure or a 500 it reverts.
    - On 404 the note leaves the screen and stays off (keep the existing "gone already" behavior).
    - Tapping "Mark not done" POSTs `/undone`.
    - With 2 done and 1 new note in the state, the new one is in the first slot and
      "+1 more notes" is shown.
    - Replace the old dismiss test at about line 357.
  - **board:**
    - With 3 done and 1 new note, the new one is in the first slot.
    - The Board still has no `.sticky-check`.
    - A done note shows `sticky-done`.
- [ ] **Step 2: Run them**

  Run: `npx vitest run test/web/note-order.test.ts test/web/home.test.tsx test/web/board.test.tsx`

  Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Home** replaces `dismissed: Set` with `overrides: Map<string, boolean>` and a `gone: Set`
    for 404s. The notes it renders are `forFridge(withOverrides(state.notes minus gone, overrides,
    nowIso))`.
  - A toggle:
    1. sets the override;
    2. POSTs (same `withTimeout` and `DISMISS_TIMEOUT_MS`, renamed `TOGGLE_TIMEOUT_MS`);
    3. on 404, adds the id to `gone` and drops the override;
    4. on another failure, drops the override;
    5. then calls `poller.pokeNow()`.
  - A `useEffect` on `state.notes` drops each override that the state now agrees with.
  - **Board** uses `forFridge(notes)`.
- [ ] **Step 4: Run and pass**

  Run: `npm test && npm run typecheck`

  Expected: PASS.
- [ ] **Step 5: Commit** `web/display/logic/notes.ts`, both views and the three tests, with the
  message `feat: check a note off on the fridge; open notes take the slots first`.

### Task 6: Phone page Done and Undo

**Files:**
- Modify: `web/app/types.ts` (`FridgeNote`), `web/app/pages/Note.tsx`, `web/app/ui.tsx`,
  `web/app/styles.css`
- Test: `test/web/app-pages.test.tsx` (the `describe('Note')` block at about line 242)

**Interfaces:**
- Consumes: `POST /api/app/notes/:id/done`, `POST /api/app/notes/:id/undone` and `GET` with
  `doneAt` and `doneBy` (Task 3); `DONE_VISIBLE_MS`. Import the value from `src/notes/visibility.ts`
  if the web build's aliases allow it; otherwise copy the value with an `// as src/notes/visibility.ts`
  comment, the way `MAX_LENGTH` is copied now.
- Produces: `useRefetchOnVisible(reload: () => void): void` in `web/app/ui.tsx`. It calls `reload`
  on `visibilitychange` when `document.visibilityState === 'visible'`, and removes its listener on
  unmount.

- [ ] **Step 1: Write the failing tests:**
  - A new note shows **Done** and **Clear**. Done POSTs `/api/app/notes/n1/done`, then the list is
    fetched again.
  - A done note (`doneBy: 'alex'`, `doneAt` 2 h before `now`) shows struck-through text,
    `'Done by alex · 2 h ago'` and `'leaves the fridge in 22 h'`, plus **Undo** and **Clear**.
  - `doneBy: null` shows `'Done · 2 h ago'`.
  - Undo POSTs `/undone`, then refetches.
  - Firing `visibilitychange` with `visibilityState` set to `'visible'` refetches
    `GET /api/app/notes`.
  - The hint reads: `It shows on the fridge until it runs out. Mark it done and it stays up, checked off, for a day.`
- [ ] **Step 2: Run them**

  Run: `npx vitest run test/web/app-pages.test.tsx`

  Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Times use `timeAgo` and `formatTimeLeft(doneAt + DONE_VISIBLE_MS, now)` from
    `web/app/format.ts`.
  - After Done or Undo, call `reload()` from `useLoad`, whether the POST answered 204 or 404.
  - Add a `.note.done .note-text { text-decoration: line-through; }` rule to the phone page CSS.
- [ ] **Step 4: Run and pass**

  Run: `npx vitest run test/web/app-pages.test.tsx && npm run typecheck`

  Expected: PASS.
- [ ] **Step 5: Commit** the phone files and the test, with the message
  `feat: mark a note done or undo it from the phone page`.

### Task 7: Docs and the whole-branch check

**Files:**
- Modify: `docs/PRD.md` (the F11 row at line 584 and the `notes` schema line at 561)
- Modify: any setup or README line that says a note is dismissed on the fridge (find them with
  `grep -rn -i "dismiss" docs/setup README.md kiosk/README.md`)

- [ ] **Step 1: Update F11** to: "...shows as a sticky note on the fridge board and Home. Anyone can
  check it off on Home or the phone page; a done note stays up, checked off, for a day. The adults
  delete notes from the phone page." Add `done_at, done_by` to the schema line.
- [ ] **Step 2: Run the full check**

  Run: `npm test && npm run typecheck && npm run build`

  Expected: all pass, and the build writes `dist/`.
- [ ] **Step 3: Look at it.** Use local dev as in CLAUDE.md (`db:migrate:local`, `seed:dev`,
  `dev:worker`, `dev:web`), with the demo data only.
  1. Open `/display/` at 1280×800 in desktop Chrome.
  2. Mark a demo note done on Home.
  3. Check that it's struck through and pale, with "✓ Done · {time}", and that the Board shows it
     after the new notes.
  4. Check it again on the phone page at `/app/` (`DEV_BYPASS_ACCESS` is local only).
  5. Take no screenshots of real data.
- [ ] **Step 4: Commit** the docs, with the message `docs: notes can be checked off`.

Deploying (`npm run db:migrate:remote`, then `npm run deploy`) is outside this plan. Each step needs
the owner's yes.
