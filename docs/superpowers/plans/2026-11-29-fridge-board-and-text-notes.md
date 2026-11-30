# Fridge Board and Text-Message Sticky Notes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the idle photo screen with a split "board" (photos, today and tomorrow, and sticky
notes), and let listed adults text a Telnyx number to put a sticky note on the fridge within about
5 s.

**Architecture:**
- **Texting in.** A new public Worker route takes Telnyx's signed `message.received` webhook. It
  checks the signature, the recipient, the sender list, duplicates and a rate limit, then writes a
  row to the existing `notes` table.
- **Speed.** Every note write bumps a one-row revision counter. The display asks for that counter
  every 3 s and calls `poller.pokeNow()` when it changes.
- **The board** is a new view that replaces `PhotoMode`, built from the existing slideshow logic, a
  new agenda helper and a new `StickyNote` component that Home also uses.

**Tech Stack:** Cloudflare Workers (Hono, D1), WebCrypto Ed25519, Preact display (WebView 106,
`chrome106`), Vitest.

**Spec:** `docs/superpowers/specs/2026-11-29-fridge-board-and-text-notes-design.md`. Read it before
any task; it is the authority where this plan is silent.

## Global Constraints

**The frame and the display page**
- The frame: 1280×800 at 160 dpi, Android WebView 106, JS built for `chrome106`.
- CSS must not use `oklch()`, `color-mix()`, CSS nesting, `:has()` or 8-digit hex colors.
- No endless animations. The only new animation is a one-time "stick" of about 0.5 s, using
  `transform` and `opacity` only.
- Display CSP is `default-src 'self'`. Fonts must be bundled with the page; nothing is loaded from
  another origin.

**Household data and secrets**
- Never commit household data: phone numbers, names, the Telnyx number, the Worker hostname.
  Tests use made-up numbers in the `+1555…` range and the demo names Alex and Sam.
- Never use a real Telnyx key in tests. Generate an Ed25519 keypair in the test with
  `crypto.subtle.generateKey`.
- gitleaks runs on every commit. Never use `--no-verify`. Stage files by name; never `git add -A`.

**Notes**
- A note is at most **140** characters, counted as code points, as `trimmedText` already does.
- A texted note expires at **now + 168 h**.
- The board shows at most **3** stickies, plus "+N more". Home keeps `MAX_NOTES = 2`.
- Sticky look: **4** flat pastel papers with dark text. The tilt is between **−4°** and **+4°**.
  Both come from a hash of the note id.

**The quick check**
- It runs every **3 000 ms**, only while the page is visible and the mode isn't `night-dark`.
- Each check costs one D1 row read.

**The webhook**
- The route is `POST /api/sms/telnyx`.
- Body cap **64 KB**. Signature timestamp tolerance **300 s**.
- At most **30** accepted notes per sender per hour.
- The signed payload is `` `${timestamp}|${rawBody}` ``. The headers are `telnyx-signature-ed25519`
  (base64) and `telnyx-timestamp` (Unix seconds). The public key is the base64 raw 32-byte key from
  the Telnyx portal.
- Log phone numbers masked to their **last 2 digits**. Never log the text of a dropped message.

**Running the checks**
- Commands, from the repo root: `npm test`, `npm run typecheck`, `npm run build`.
- A task is done only when all three pass.

## Review Focus

1. **A sender saved as "(555) 010-0001" against Telnyx's "+15550100001".** They must match. One
   `normalizePhone` is used by the settings route and the webhook. Tests are in Task 2 and Task 4.
2. **Telnyx retries an event after the note was dismissed.** No second note may appear. The dedupe
   key is the event id, not the text. Test in Task 4.
3. **A 140+ character text with emoji, or one long word.** The cut never splits a surrogate pair. The
   sticky wraps with `overflow-wrap: anywhere` and never overflows its paper. Tests in Task 4 and
   Task 5.
4. **The frame's network drops.** The quick check backs off instead of firing every 3 s at a dead
   network, it never triggers the poller's watchdog, and a 401 is left to the poller. Test in
   Task 8.
5. **The frame reloads while notes are up.** No sticky replays its stick animation, and the first
   `notes-rev` read after a load is only a baseline, never "changed". Tests in Task 5 and Task 8.

---

### Task 1: Notes revision counter and `GET /api/display/notes-rev`

**Files:**
- Create: `migrations/0008_revisions_and_sms.sql`
- Modify: `src/db/repos.ts` (`createNote`, `dismissNote`, `deleteNote`; add `getNotesRev`)
- Modify: `src/routes/display.ts` (the new route)
- Test: `test/repos.test.ts`, `test/display-writes.test.ts`

**Interfaces:**
- Produces:
  - `getNotesRev(db: D1Database): Promise<number>`. It returns 0 when no row exists.
  - `GET /api/display/notes-rev` returns `{ rev: number }` with `Cache-Control: no-store`, behind
    `deviceAuth`.
  - The `revisions` table, plus the `sms_events` and `sms_log` tables that Task 4 uses.

- [ ] **Step 1: Write the migration.** Create these tables:
  - `revisions (name TEXT PRIMARY KEY, rev INTEGER NOT NULL)`
  - `sms_events (event_id TEXT PRIMARY KEY, at TEXT NOT NULL)`
  - `sms_log (id INTEGER PRIMARY KEY, at TEXT NOT NULL, sender TEXT, outcome TEXT NOT NULL, detail TEXT)`

  Index `sms_log (at)`, and index `sms_log (sender, outcome, at)` for the rate limit. In `sms_log`,
  `sender` holds the sender's display name when accepted, or the masked number (`…01`) when dropped.
- [ ] **Step 2: Write the failing tests.**
  - In `test/repos.test.ts`: `getNotesRev` is 0 on a fresh DB, and rises by 1 after each of
    `createNote`, `dismissNote` and `deleteNote`.
  - Also in `test/repos.test.ts`: `dismissNote` on an unknown id leaves the rev unchanged.
  - In `test/display-writes.test.ts`: `GET /api/display/notes-rev` with a device cookie returns
    `{ rev: 0 }`, then `{ rev: 1 }` after a phone-page `POST /api/app/notes`.
- [ ] **Step 3: Run `npm test -- repos display-writes`.** Expected: the new tests FAIL.
- [ ] **Step 4: Implement it.**
  - Each note write and the bump run in one `db.batch`. The bump is
    `INSERT INTO revisions (name, rev) VALUES ('notes', 1) ON CONFLICT(name) DO UPDATE SET rev = rev + 1`.
  - For `dismissNote` and `deleteNote`, bump only when the row changed. Check `meta.changes` from the
    batch result.
  - `getNotesRev` reads one row.
- [ ] **Step 5: Run `npm test`, `npm run typecheck`.** Expected: PASS. Then apply the migration
  locally with `npm run db:migrate:local`.
- [ ] **Step 6: Commit.**
  `git add migrations/0008_revisions_and_sms.sql src/db/repos.ts src/routes/display.ts test/repos.test.ts test/display-writes.test.ts && git commit -m "feat: notes revision counter for the fridge's quick check"`

### Task 2: Phone normalization and the `smsNumber` and `smsSenders` settings

**Files:**
- Create: `src/shared/phone.ts`
- Modify: `src/db/settings.ts` (`DEFAULT_SETTINGS`, `CHECKS`)
- Modify: `src/routes/appSettings.ts` (tidy before saving)
- Test: `test/settings.test.ts`, `test/app-api.test.ts`, `test/web/phone.test.ts` (new)

**Interfaces:**
- Produces:
  - `normalizePhone(input: string): string | null` in `src/shared/phone.ts`. It returns E.164, or
    null.
  - `maskPhone(e164: string): string`, which returns `'…' + last 2 digits`.
  - The `Settings` keys `smsNumber: string | null` and `smsSenders: { phone: string; name: string }[]`.

- [ ] **Step 1: Write the failing tests.**
  - `test/web/phone.test.ts`:
    - `normalizePhone('(555) 010-0001')`, `'555-010-0001'`, `'+1 555 010 0001'` and
      `'15550100001'` all return `'+15550100001'`.
    - `normalizePhone('+44 20 7946 0000')` returns `'+442079460000'`.
    - `'12345'`, `'abc'` and `''` return null.
    - `maskPhone('+15550100001')` returns `'…01'`.
  - `test/settings.test.ts`:
    - the defaults are `smsNumber: null` and `smsSenders: []`;
    - `setSetting('smsSenders', [{ phone: '+15550100001', name: 'Alex' }])` saves;
    - a non-E.164 phone, a name of 0 or more than 20 characters, a duplicate phone, more than 10
      senders, and an extra field each throw `SettingsValidationError`.
  - `test/app-api.test.ts`: `PUT /api/app/settings/smsSenders` with
    `{ value: [{ phone: '(555) 010-0001', name: ' Alex ' }] }` stores
    `[{ phone: '+15550100001', name: 'Alex' }]`. Likewise `PUT /api/app/settings/smsNumber` with
    `'555-010-0099'` stores `'+15550100099'`.
- [ ] **Step 2: Run the three test files.** Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - `normalizePhone` strips spaces, dashes, dots and parentheses. Ten digits become `+1` and the
    digits. Eleven digits starting with 1 get a `+`. A leading `+` is kept. The result must match
    `/^\+[1-9]\d{7,14}$/`, or the function returns null.
  - Add the checks in `CHECKS`.
  - In `appSettings.ts`, `tidySmsSenders` and `tidySmsNumber` normalize and trim before
    `setSetting`, the way `tidySenders` does for email.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: settings for the texting number and its senders`

### Task 3: Telnyx signature check and inbound parsing

**Files:**
- Create: `src/sms/telnyx.ts`
- Test: `test/telnyx.test.ts`

**Interfaces:**
- Produces:
  - `verifyTelnyxSignature(input: { publicKeyB64: string; signatureB64: string; timestamp: string; rawBody: string; nowMs: number }): Promise<boolean>`.
    It is false for a bad key, a bad signature, a non-numeric timestamp, or a timestamp more than
    300 s from `nowMs`. It never throws.
  - `parseInbound(body: unknown): InboundSms | null`, where
    `InboundSms = { eventId: string; eventType: string; from: string; to: string; text: string }`.
    It reads `data.id`, `data.event_type`, `data.payload.from.phone_number`,
    `data.payload.to[0].phone_number` and `data.payload.text`. Text defaults to `''`. Any other
    shape returns null.

- [ ] **Step 1: Write the failing tests.** Generate an Ed25519 keypair with
  `crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])`, export the raw public
  key to base64, and sign `` `${ts}|${body}` ``. Assert:
  - a valid signature is true;
  - a body changed by one byte is false;
  - the timestamp 301 s old is false, and 299 s old is true;
  - another keypair's signature is false;
  - `publicKeyB64: 'not-base64'` is false and doesn't throw.

  Then `parseInbound` on a fixture shaped like the real webhook (with fields filled with
  `+1555…` numbers) returns the five fields. `parseInbound({})` and `parseInbound('x')` return null.
- [ ] **Step 2: Run `npm test -- telnyx`.** Expected: FAIL.
- [ ] **Step 3: Implement it** with `crypto.subtle.importKey('raw', …, { name: 'Ed25519' }, false, ['verify'])`
  and `crypto.subtle.verify`. Confirm that Ed25519 works in the Workers runtime used by the Vitest
  pool. If it doesn't, stop and report; don't add a JS Ed25519 dependency without a ruling.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: verify and parse Telnyx inbound-message webhooks`

### Task 4: The `POST /api/sms/telnyx` webhook

**Files:**
- Create: `src/routes/sms.ts`
- Modify: `src/env.ts` (add `TELNYX_PUBLIC_KEY?: string; // var: the Telnyx account's public key, base64`)
- Modify: `src/worker.ts` (mount it before the `/api/display/*` middleware, outside Access and
  `deviceAuth`)
- Modify: `src/db/prune.ts` (prune `sms_events` and `sms_log` after `HISTORY_DAYS`)
- Modify: `wrangler.example.jsonc` (a commented `TELNYX_PUBLIC_KEY` placeholder var)
- Test: `test/sms.test.ts`, `test/route-guards.test.ts`, `test/prune.test.ts`

**Interfaces:**
- Consumes:
  - from Task 3: `verifyTelnyxSignature` and `parseInbound`;
  - from Task 2: `normalizePhone`, `maskPhone`, `settings.smsNumber` and `settings.smsSenders`;
  - from Task 1: `createNote` (which bumps the rev), and the `sms_events` and `sms_log` tables.
- Produces: `smsRoutes` (a Hono app) mounted at `/api/sms`.

- [ ] **Step 1: Write the failing tests** in `test/sms.test.ts`. Use the D1 helper, a test keypair
  as in Task 3, `smsNumber = '+15550100099'`, and senders Alex `+15550100001` and Sam
  `+15550100002`. A helper `send(body, { sign?, ts?, key? })` posts with signed headers.
  1. No `TELNYX_PUBLIC_KEY` in env: 404, and no note.
  2. A good signed `message.received` from Alex with text `'buy milk '`: 200. One note is written
     with text `'buy milk'`, author `'Alex'`, and `expiresAt` = createdAt + 168 h. `getNotesRev` is
     1. `sms_log` has `accepted` with sender `'Alex'`.
  3. The same event id sent again: 200 and still one note. Then dismiss the note and send the event
     a third time: still one note.
  4. A bad signature, a missing signature header, a timestamp 301 s old, and a body over 64 KB:
     401 with an empty body, no note, and no `sms_events` row.
  5. `to` isn't `smsNumber`: no note. `sms_log` says `dropped` with detail `'wrong recipient'`.
  6. From `+15550100003`, not on the list: no note. `sms_log` says `dropped`, sender `'…03'`,
     detail `'unknown sender'`, and the text isn't in any column.
  7. Event type `message.sent`: 200, no note, no log row.
  8. Text `'   '`: no note, `dropped`, detail `'empty'`.
  9. 150 characters of `'word '` repeated: the note is cut at a word boundary to 140 code points or
     fewer, including the closing `'…'`. 139 `'a'` characters followed by `'😀😀'`: no lone
     surrogate in the result (`/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/` doesn't match).
  10. Thirty-one accepted texts from Alex within an hour: the 31st has no note, and is logged as
      `dropped`, `'rate limited'`. A text from Sam still goes through.
  11. `'\n\n  call   the\tplumber '` becomes `'call the plumber'`.

  In `test/route-guards.test.ts`, add `'POST /api/sms/telnyx'` to `PUBLIC_ROUTES`. In
  `test/prune.test.ts`, assert that old `sms_events` and `sms_log` rows are removed.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement it.** Follow the spec's guard order in §3, steps 1–10.
  - Read the body as text once. Refuse anything over 64 KB by `Content-Length` and by actual length.
  - Insert the dedupe row with `INSERT OR IGNORE` and act only if it inserted. Do that in the same
    batch as the note insert and the rev bump, so a crash between them can't drop a note and keep
    the dedupe row.
  - Count the rate limit from `sms_log` (`sender = name AND outcome = 'accepted' AND at > now − 1 h`).
  - Use `maskPhone` for every logged number.
  - Drops answer 200 with an empty body; failures before the signature check answer 401 with an
    empty body.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: text-message notes through a Telnyx webhook`

### Task 5: The `StickyNote` component and the handwriting font

**Files:**
- Create: `web/display/components/StickyNote.tsx`
- Create: `web/display/logic/sticky.ts`
- Create: `web/display/useArrivals.ts`
- Create: `web/display/fonts/` (a Latin-subset `woff2` of an OFL handwriting font, plus its
  `OFL.txt`)
- Modify: `web/display/styles.css` (`@font-face`, `.sticky*` and the `@keyframes stick` rules)
- Modify: `web/display/views/Home.tsx` (use `StickyNote` instead of `NoteCard`)
- Delete: `web/display/components/NoteCard.tsx`
- Test: `test/web/sticky-note.test.tsx` (new), `test/web/home.test.tsx`

**Interfaces:**
- Produces:
  - `stickyLook(id: string): { paper: 0 | 1 | 2 | 3; tiltDeg: number }`. It's deterministic, with
    `tiltDeg` in [−4, 4].
  - `textSizeClass(text: string): 'sticky-l' | 'sticky-m' | 'sticky-s'`, chosen by code-point length.
    The builder picks the breakpoints so 140 characters fit.
  - `useArrivals(notes: Note[]): ReadonlySet<string>`. It returns the ids that appeared after the
    first render: empty on the first render, and an id stays in the set for one render pass after it
    appears.
  - `<StickyNote note={Note} tz={string} nowMs={number} arrived={boolean} onDismiss?={(id) => void} size?={'board' | 'home'} />`.
    With `onDismiss`, it renders the 48 px dismiss button with `aria-label="Dismiss note"`.
  - `bylineOf(note, tz, nowMs)` moves from `NoteCard.tsx` into `StickyNote.tsx` and is exported,
    unchanged.

- [ ] **Step 1: Write the failing tests.**
  - `stickyLook('a') === stickyLook('a')`.
  - Over 200 random ids, every `tiltDeg` is in [−4, 4] and all 4 papers occur.
  - `textSizeClass('x'.repeat(140)) === 'sticky-s'`, and `textSizeClass('buy milk') === 'sticky-l'`.
  - `StickyNote` renders the text, the byline `'Sam · 6:48am'` (reuse Home's fixture), and no
    byline when `author === ''`.
  - It has the class `sticky-arrived` only when `arrived`.
  - It has a dismiss button only with `onDismiss`, and clicking it calls the handler with the id.
  - `useArrivals`: the first render with ids `[a, b]` returns an empty set. Re-rendering with
    `[c, a, b]` returns `{c}`. Re-rendering again with the same list returns an empty set.
  - In `home.test.tsx`, the existing note tests still pass against `StickyNote`: dismiss, "+N more"
    and the byline.
- [ ] **Step 2: Run `npm test -- sticky-note home`.** Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - **The paper:** a flat pastel square, no shadow. Its tilt comes from an inline
    `transform: rotate(…)`.
  - **The animation:** `.sticky-arrived` plays a one-time `stick` keyframe, about 500 ms, from
    `translateY(-40px) rotate(tilt − 8°)` with opacity 0, through an overshoot, to its rest. Use
    `animation-iteration-count: 1`, and transform and opacity only.
  - **The text:** `overflow-wrap: anywhere`.
  - **The font:** `@font-face` with `font-display: block`. The `src` is a relative URL into the
    bundle; check that Vite emits it under the display build and that `test/web/csp.test.ts` still
    passes.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`, `npm run build`.** Expected: PASS, and the
  `woff2` is in `dist/`.
- [ ] **Step 5: Commit.** `feat: sticky-note graphic for fridge notes`

### Task 6: Board agenda logic

**Files:**
- Create: `web/display/logic/board.ts`
- Test: `test/web/board-logic.test.ts` (new)

**Interfaces:**
- Consumes: `AgendaEvent` from `@shared/types`, and the existing helpers in `logic/layout.ts` and
  `logic/events.ts` for which events are visible (busy-only and declined follow today's rules).
- Produces:
  `boardAgenda(events: AgendaEvent[], opts: { nowMs: number; tz: string; maxLines: number }): { today: AgendaEvent[]; tomorrow: AgendaEvent[]; more: number }`.
  - **today:** events not yet ended, in the local day of `nowMs`.
  - **tomorrow:** the next local day.
  - **Order:** all-day events first, then by start.
  - **Lines:** `today.length + tomorrow.length <= maxLines`. Today fills first, and `more` counts what
    was left out.

- [ ] **Step 1: Write the failing tests.** Use the fixtures in `test/web/display-fixtures.ts`, with
  tz `America/Los_Angeles`.
  - An event that ended 1 minute ago isn't in `today`; one that started 1 hour ago and is still on
    is.
  - All-day events come first.
  - With 5 today, 3 tomorrow and `maxLines` 6: today has 5, tomorrow has 1, and `more` is 2.
  - A timed event that started yesterday and ends today shows today.
  - Across the DST change (2026-11-01), "tomorrow" is the right local day.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement it**, reusing `localDate` from `@time/tz` and the layout helpers. Don't add
  new date math.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: today-and-tomorrow agenda for the fridge board`

### Task 7: The board view, and idle without photos

**Files:**
- Create: `web/display/views/Board.tsx`
- Create: `web/display/components/AgendaColumn.tsx`
- Delete: `web/display/views/PhotoMode.tsx`
- Modify: `web/display/Screen.tsx` (`mode === 'photos'` renders `<Board />`)
- Modify: `web/display/logic/modes.ts` (drop `photoCount > 0` from the idle rule)
- Modify: `web/display/screenMachine.ts` (drop the `photoCount === 0` reset of `photosPinned`, and
  the early return in `showPhotos()`)
- Modify: `web/display/styles.css` (the `.board*` and `.agenda*` rules)
- Rename: `test/web/photo-mode.test.tsx` to `test/web/board.test.tsx`
- Test: `test/web/board.test.tsx`, `test/web/modes.test.ts`, `test/web/screen-machine.test.ts`,
  `test/web/screen.test.tsx`

**Interfaces:**
- Consumes:
  - from Task 5: `StickyNote` and `useArrivals`;
  - from Task 6: `boardAgenda`;
  - the existing `slideshow` logic and `freshWeather`, `clockFace`, `FilmingDot` and `ownersOf`.
- Produces: `<Board />`, which reads from `useDisplay()` like `PhotoMode` did. The mode name
  `'photos'` stays, which is the builder's call recorded here.

- [ ] **Step 1: Write the failing tests.**
  - **`board.test.tsx`** (port the slideshow tests from `photo-mode.test.tsx` first):
    - with photos, the left area shows the current photo and its caption;
    - with no photos, the board surface shows (`.board-empty`) and no `<img>`;
    - with 5 notes, 3 `StickyNote`s show, newest first, plus `'+2 more'`;
    - a note added on re-render gets `sticky-arrived`, and the first render's notes don't;
    - the agenda column shows the clock, the weather, "Today" and "Tomorrow" headings, and the
      `more` line from `boardAgenda`;
    - Filming mode shows no bylines.
  - **`modes.test.ts`:** with `photoCount: 0` and 5 minutes idle by day, the mode is `photos`.
    Night is unchanged.
  - **`screen-machine.test.ts`:** `showPhotos()` with 0 photos now enters photo mode; the old
    "nothing if there are no photos" test flips.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - **Layout:** a left area about 860×800 and a right column about 420 px. Both widths are CSS
    variables to tune on the frame.
  - **Photo fit rule:** `cover` when the photo's aspect is within ±35% of the area's aspect,
    otherwise `contain` on a dark mat.
  - **The stickies:** at most 3, absolutely placed top-left, with `size="board"` and no
    `onDismiss`.
  - **The agenda column:** `maxLines` is a constant tuned so the column doesn't overflow at 800 px
    with the type sizes in the spec (clock about 2–3× the old strip, events 22–26 px).
  - **The bottom bar's Photos button** keeps its label and now opens the board.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Check it visually.** With `npm run dev:worker` and `npm run dev:web` and the demo
  seed, open `/display/` at 1280×800 in a browser. Check the layout with photos and without, and with
  0, 3 and 5 notes. Save screenshots outside the repo.
- [ ] **Step 6: Commit.** `feat: the fridge board replaces photo mode`

### Task 8: The 3-second notes quick check

**Files:**
- Create: `web/display/notesWatch.ts`
- Modify: the place that creates the poller and knows the mode (`web/display/App.tsx` or
  `Screen.tsx`; follow where `createPoller` is called) to start the watch and wire it to
  `poller.pokeNow()`
- Test: `test/web/notes-watch.test.ts` (new)

**Interfaces:**
- Consumes: from Task 1, `GET /api/display/notes-rev` returning `{ rev: number }`; and
  `Poller.pokeNow()`.
- Produces:
  `createNotesWatch(options: { url: string; intervalMs?: number; isActive(): boolean; onChange(): void; fetchImpl?: FetchImpl; timers?: Partial<Timers> }): { start(): void; stop(): void }`.
  It uses the same `http.ts` helpers as the poller (`withTimeout` and `resolveTimers`).

- [ ] **Step 1: Write the failing tests**, with fake timers and a fake fetch, in the style of
  `test/web/poller.test.ts`:
  - the first answer `{rev: 4}` doesn't call `onChange`;
  - the next `{rev: 4}` doesn't either; `{rev: 5}` calls it once;
  - the check runs every 3 000 ms;
  - while `isActive()` is false, there is no fetch, and it resumes when that turns true;
  - after 3 failed checks in a row, the gap grows (3, 6, 12, then 30 s, with factors 1, 2, 4, 10),
    and a success resets it;
  - a 401 stops the watch without calling `onChange`;
  - a request takes at most 5 s (timeout), and a slow answer never overlaps the next check;
  - `stop()` stops it, and an answer that arrives after `stop()` is ignored.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement it**, with a `setTimeout` chain and never `setInterval`, like the poller.
  - Wire it up with `isActive = () => document.visibilityState === 'visible' && mode !== 'night-dark'`.
  - The watch keeps no watchdog of its own; the poller's stays the only one.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: the fridge checks for new notes every 3 seconds`

### Task 9: "Text a note" on the phone page's Settings

**Files:**
- Modify: `web/app/pages/Settings.tsx` (a new section after the email-in section)
- Test: `test/web/app-pages.test.tsx`

**Interfaces:**
- Consumes: from Task 2, the `smsNumber` and `smsSenders` settings through
  `PUT /api/app/settings/:key`.

- [ ] **Step 1: Write the failing tests.**
  - The section shows the number field, the sender rows (phone and name) and an "Add sender" button.
  - Saving the number sends `PUT smsNumber`.
  - Adding Alex `555-010-0001` and saving sends `PUT smsSenders` with the raw values. The display
    afterwards shows the server's normalized `+15550100001`.
  - Removing a row saves the list without it.
  - A 400 from the server shows its error message inline.
  - The explanatory line reads exactly: `Only these numbers can put a note on the fridge.
    Texts from any other number are ignored.`
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement it**, following `SendersForm` and `PhotoAddress` in the same file for
  structure and save behavior.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: phone settings for texting a note`

### Task 10: Docs: setup guide, security, product

**Files:**
- Modify: `docs/setup/cloudflare.md` (a new optional "Text a note (Telnyx)" section after email-in;
  add `POST /api/sms/telnyx` to the rate-limit rules in Required controls; add migration 0008 to the
  migrations list)
- Modify: `CLAUDE.md` (a stop-and-ask bullet for the Telnyx account, number purchase and public key)
- Modify: `docs/security-review.md` and `SECURITY.md` (the new Minor risk below)
- Modify: `docs/PRD.md` (row F11)
- Modify: `README.md` (the feature list)

- [ ] **Step 1: Write the setup section**, using the seven steps in spec §6. Include the Trial facts
  in plain words:
  - a Trial account accepts texts only from its one verified phone, and drops others silently;
  - two senders need Paid;
  - a Trial number is taken back after 30 days unless the account is upgraded.

  Each Telnyx step is marked as an owner step that needs a yes. The test step is: each sender texts,
  the note shows within about 5 s, and a stranger's text shows nothing.
- [ ] **Step 2: Add the risk.** In `security-review.md`, add a row "N6 | A spoofed caller ID can post
  a note as an allowed sender | Accepted, pending the owner's sign-off: …" with the reasoning from
  spec §3 (the worst case is a fake sticky note, bounded by 140 characters and 30 an hour; the same
  class as M19). Add a matching line to `SECURITY.md`'s threat model.
- [ ] **Step 3: Update the PRD and README.** F11 becomes: "A short note from a phone, sent by text
  message or the phone page, shows as a sticky note on the fridge board and Home until dismissed or
  expired." Add the board to the README's feature list.
- [ ] **Step 4: Check the docs.** Run `npm test` (some tests read docs, such as the migration
  count), and grep the changed docs for anything that looks like a real phone number or name.
  Expected: PASS, and none.
- [ ] **Step 5: Commit.** `docs: the fridge board and texting a note`

### Task 11: On the real frame (with the owner)

Every step here is an outward step. Stop and ask before each one.

- [ ] **Step 1:** Run `npm run db:migrate:remote` (asks first). Expected: 0008 applied.
- [ ] **Step 2:** Set `TELNYX_PUBLIC_KEY` in `wrangler.jsonc` from the Telnyx portal. Point the
  messaging profile's webhook at `https://<worker-host>/api/sms/telnyx`. Never print the host in
  chat; read it from `private/hb-host.txt`.
- [ ] **Step 3:** Run `npm run deploy` (asks first). On the phone page, set the number and the
  senders.
- [ ] **Step 4:** The owner texts "buy milk". Time it from send to the sticky landing. Expected:
  5 s or less. Repeat 5 times and record the times in `private/frame-notes.md`. Then a second sender
  (needs Paid), and a text from an unlisted phone, which should show nothing.
- [ ] **Step 5:** Measure frame CPU over 10 minutes on the board with `adb shell top`, read-only,
  against the previous photo mode's numbers in `docs/frame-notes/ssa-rk3326.md`. Also check that
  the font renders and that a 140-character note fits.
- [ ] **Step 6:** The owner signs off the N6 risk. Mark it accepted in `security-review.md`, then
  commit.
