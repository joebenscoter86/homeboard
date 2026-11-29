# Homeboard Web App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking. **[JOE]** steps are Joe's (accounts, secrets, spend,
> anything outward-facing).

**Goal:** A Cloudflare Worker that:
- syncs the family's Google Calendars through a service account;
- serves the fridge display page (1280×800, WebView 106) and the phone page;
- stores photos;
- watches the frame's health.

Joe and the other parent can use all of it in desktop Chrome before the frame is ready.

**Architecture:**
- **One Worker (Hono)** serves `/api/*` and the static Vite build (two pages: `/display/` and
  `/app/`).
- **D1** caches events and holds all household config. **R2** holds photos.
- **Crons** sync calendars every 2 minutes and evaluate alerts every 5.
- **Access:** the display authenticates with a revocable device cookie from a pairing flow; the
  phone page sits behind Cloudflare Access.
- **Pure logic** (event normalization, day layout, screen modes, brightness, alerts, soak) is in
  small modules with unit tests. HTTP handlers stay thin.

**Tech Stack:**
- TypeScript (strict).
- Packages, with versions checked 2026-10-22 and used as `^` ranges:

  | Package | Version |
  |---|---|
  | `hono` | 4.13 |
  | `jose` | 6.2 (Access JWT) |
  | `preact` | 11.0 |
  | `@preact/preset-vite` | 2.10 |
  | `vite` | 8.3 |
  | `vitest` | 5.0 (+ `@testing-library/preact` 3.2, jsdom) |
  | `ical.js` | 2.2 |
  | `postal-mime` | 4.1 |
  | `wrangler` | 4.152 |

- D1's test stand-in is the `node:sqlite` helper (`test/helpers/d1.ts`). Tests
  run in plain Node; no `vitest-pool-workers`.

**Spec:** [`docs/PRD.md`](../../PRD.md) §7 (architecture), §8 (F1–F12), §11 (screens), §12–14.
Mockups: [`docs/mockups/display.html`](../../mockups/display.html). Cross-plan contracts (bridge,
heartbeat, soak): [`00-overview.md`](2026-10-22-homeboard-00-overview.md). Conventions: Hono,
Access middleware, the `makeAlert` ntfy helper, the D1 test helper, migrations.

## Global Constraints

- **Test-step shorthand.** In every task, "fail, implement, pass" means:
  1. run `npx vitest run <that task's test files>` and see the new tests fail;
  2. implement the listed interfaces;
  3. rerun and see every test pass, with `npm run typecheck` clean.
- **Frontend:**
  - Runtime is **Android WebView 106 at 1280×800 landscape, 160 dpi**. Vite `build.target:
    'chrome106'`, `build.cssTarget: 'chrome61'`.
  - **CSS must not use** `oklch()`, `color-mix()`, CSS nesting, `:has()` or 8-digit hex colors.
  - Grid, flex `gap`, custom properties and ES2022 are fine.
- **Household data never appears in code or committed config.** Calendar IDs, emails, allowlists,
  hostnames, family names and lat/lon live in D1 `settings`/`people`/`calendars` or in Worker
  secrets.
  - `wrangler.jsonc` is gitignored; `wrangler.example.jsonc` is committed with placeholders.
  - `.dev.vars` is gitignored; `.dev.vars.example` is committed.
- **Google:**
  - scope `https://www.googleapis.com/auth/calendar.events`;
  - personal calendars are read-only;
  - **writes go only to the calendar whose `writable = 1` and `role = 'events'`** (the Family
    calendar);
  - the fridge never edits or deletes.
- **Sync:** cron `*/2 * * * *`, window `now − 1 day` to `now + 60 days`, `singleEvents=true`, plus
  "Sync now". A calendar error never deletes that calendar's cached events.
- **Display timing:**
  - poll `GET /api/display/state` every **30 s** (chained `setTimeout`, ETag/304);
  - heartbeat every **60 s**;
  - watchdog reload after **10 min** without a good poll;
  - full reload at **03:00** local;
  - stale stamp amber when data is older than **10 min**.
- **Time:** all date logic uses **server time** (`DisplayState.serverTime` plus a measured offset),
  never the device clock. The default timezone is `America/Los_Angeles`, from settings.
- **Screens:**
  - Home shows **Today plus the next 2 days**, at most **6 events per column**, then "+N more";
  - event titles ≥ **22px**; touch targets ≥ **56px**;
  - return to Home after **2 min** idle; photo mode after **5 min** with no presence or touch;
  - photos crossfade every **30 s**;
  - **pixel shift** of up to 2px every minute.
- **Brightness schedule** (settings defaults):

  | From | What |
  |---|---|
  | `06:00` | day level `255` |
  | `21:00` | evening level `80` |
  | `22:30` | `goDark` until `06:00` |
  | night presence | wake level `40` for `60 s` |

- **Privacy:**
  - events marked Private, and calendars in `busy` mode, render as "Busy" with no location;
  - calendars in `hidden` mode never leave the server;
  - no email bodies on screen.
  - **Filming mode** shows only the filming calendar and `demo` photos, hides locations and photo
    senders, and turns itself off after **4 hours**.
- **Photos:** stored to fit within **1280×800** as baseline JPEG, served only from the Worker's own
  hostname.
- **Alerts** (ntfy), one per incident:
  - no heartbeat for **> 30 min** during **06:00–22:30**;
  - calendar sync failing for **> 15 min**;
  - SoC **> 70 °C** for **10 min**.

## Review Focus

1. **DST and all-day or multi-day events.** On **2026-11-01** (DST ends in Los Angeles) an event at
   01:30 and an all-day event (whose end date is exclusive) must land on the right day. A 3-day
   event shows on each of its days. Pinned in Task 6 (`normalizeEvent`) and Task 17 (`layoutDays`)
   tests.
2. **The frame boots with the wrong clock** (2021). "Today", the clock and the brightness schedule
   must come from server time. Pinned in Task 16 (`serverClock` test).
3. **Google errors must not empty the fridge.** On 401, 403, 404 (unshared), 410, 429 or 5xx, keep
   that calendar's last events, mark it failing, and alert after 15 min. Pinned in Task 6 tests.
4. **Double-tap Save on a laggy frame,** or a retried POST, must create exactly one event. Pinned in
   Task 11 (idempotency-key test).
5. **Empty and overflowing content:**
   - a day with no events shows a calm "Nothing planned";
   - 15 events in one day shows 6 plus "+9 more";
   - a 200-character title is clamped to 2 lines;
   - zero photos means photo mode never starts.

   Pinned in Task 17 and Task 18 tests.

---

### Task 1: Scaffold the repo

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.worker.json`, `tsconfig.web.json`,
  `vite.config.ts`, `vitest.config.ts`, `wrangler.example.jsonc`, `.dev.vars.example`
- Create: `src/worker.ts`, `src/env.ts`, `test/helpers/d1.ts` (a `node:sqlite`
  stand-in for D1, Joe's own code)
- Create: `web/display/index.html`, `web/display/main.tsx`, `web/app/index.html`,
  `web/app/main.tsx` (each renders a placeholder heading)
- Create: `.github/workflows/ci.yml`, with jobs `typecheck` and `test` on Node 22. Pin
  `actions/setup-node` by commit SHA, as `secret-scan.yml` does.
- Modify: `.gitignore` (add `wrangler.jsonc`)
- Test: `test/health.test.ts`

**Interfaces:**
- Produces: `Env` in `src/env.ts`:

```ts
export interface Env {
  DB: D1Database; PHOTOS: R2Bucket; ASSETS: Fetcher; IMAGES?: ImagesBinding;
  GOOGLE_SA_KEY_JSON: string;         // secret
  ACCESS_TEAM_DOMAIN: string; ACCESS_AUD: string; DEV_BYPASS_ACCESS?: string;
  ALERT_NTFY_TOPIC?: string;          // secret
  APP_VERSION: string;                // var, e.g. "0.1.0"
}
export type AppEnv = { Bindings: Env; Variables: { identity: string; deviceId: string } };
```

- Produces: `export function createApp(): Hono<AppEnv>`, plus the default export
  `{ fetch, scheduled, email }` in `src/worker.ts`.
- `wrangler.example.jsonc` contains:
  - `assets` with `run_worker_first: ["/api/*"]`;
  - D1 binding `DB` and R2 binding `PHOTOS` with placeholder IDs;
  - crons `["*/2 * * * *", "*/5 * * * *"]`. `scheduled()` does a `switch` on `controller.cron`
    against the constants `CRON_SYNC` and `CRON_HEALTH` in `src/crons.ts`, which must match the
    config strings exactly;
  - vars `APP_VERSION`, `ACCESS_TEAM_DOMAIN: "<team>.cloudflareaccess.com"` and `ACCESS_AUD:
    "<aud>"`.
- `package.json` scripts:
  - `test`: `vitest run`
  - `typecheck`: both tsconfigs
  - `build`: `vite build`
  - `dev:worker`: `wrangler dev`
  - `dev:web`: `vite`
  - `deploy`: `vite build && wrangler deploy`
  - `db:migrate:local` and `db:migrate:remote`
- `vite.config.ts`:
  - `@preact/preset-vite`;
  - multi-page inputs `web/display/index.html` and `web/app/index.html` (output `dist/display/`
    and `dist/app/`);
  - `build.target: 'chrome106'`, `build.cssTarget: 'chrome61'`;
  - a `/api` dev proxy to `localhost:8787`.

- [ ] **Step 1: Write the failing test** `test/health.test.ts`: `GET /api/health` on `createApp()`
  with a stub env returns `200` and `{ ok: true, version: env.APP_VERSION }`.
- [ ] **Step 2: Run it and confirm it fails.** `npx vitest run test/health.test.ts`. Expected: FAIL
  (module not found).
- [ ] **Step 3: Implement the scaffold.** Install the dependencies from the Tech Stack at their
  current majors. `src/worker.ts` exports `createApp`. Add the health route.
- [ ] **Step 4: Verify.** `npm test && npm run typecheck && npm run build`. Expected: 1 test
  passes, typecheck is clean, and `dist/display/index.html` and `dist/app/index.html` exist.
- [ ] **Step 5: Commit.** `git commit -m "scaffold: worker, vite (preact, chrome106), vitest, CI"`
  (the pre-commit gitleaks hook must pass).

---

### Task 2: Google service-account access token

**Files:**
- Create: `src/google/auth.ts`
- Test: `test/google-auth.test.ts`

**Interfaces:**
- Produces: `export function makeTokenSource(keyJson: string, scopes: string[], deps?: { fetchImpl?: typeof fetch; now?: () => number }): () => Promise<string>`.
  It returns a cached access token, refreshed when fewer than 60 s remain.

- [ ] **Step 1: Write the failing tests.** Generate an RSA keypair in the test with WebCrypto,
  wrap the private key as a service-account JSON (`client_email`, `private_key` PEM), and stub
  `fetch`:
  - `posts a jwt-bearer grant`: `fetch` is called with `https://oauth2.googleapis.com/token`, form
    body `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` and `assertion=<jwt>`.
  - `jwt claims`: decoded payload `iss === client_email`, `scope === scopes.join(' ')`,
    `aud === 'https://oauth2.googleapis.com/token'` and `exp - iat === 3600`. The header has
    `alg: 'RS256'`.
  - `signature verifies` with the public key.
  - `caches until near expiry`: two calls within the token's lifetime make 1 fetch; a call 3541 s
    later (59 s left) makes a second fetch.
  - `throws a clear error on non-200`: the message includes the status and redacts the key.
- [ ] **Step 2: Run and confirm they fail.** `npx vitest run test/google-auth.test.ts`. Expected:
  FAIL.
- [ ] **Step 3: Implement** with `crypto.subtle.importKey('pkcs8', …, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' })`
  and base64url encoding. No libraries.
- [ ] **Step 4: Run and confirm they pass.** Expected: 5 pass.
- [ ] **Step 5: Commit.** `git commit -m "google: service-account token source (RS256 JWT, cached)"`

---

### Task 3: Calendar API client and the Phase 0 spike script

**Files:**
- Create: `src/google/calendar.ts`, `scripts/spike-calendar.ts`
- Test: `test/google-calendar.test.ts`
- Modify: `.gitignore` (add `/private`; the spike reads the key from `private/sa-key.json`)

**Interfaces:**
- Produces:

```ts
export interface GEvent {
  id: string; status: 'confirmed' | 'tentative' | 'cancelled';
  summary?: string; location?: string; visibility?: 'default' | 'public' | 'private' | 'confidential';
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  extendedProperties?: { private?: Record<string, string> };
}
export function listEvents(token: string, calendarId: string, timeMin: string, timeMax: string, fetchImpl?: typeof fetch): Promise<GEvent[]>;
export function insertEvent(token: string, calendarId: string, body: Partial<GEvent>, fetchImpl?: typeof fetch): Promise<GEvent>;
export function deleteEvent(token: string, calendarId: string, eventId: string, fetchImpl?: typeof fetch): Promise<void>; // spike cleanup only
export class GoogleApiError extends Error { status: number; }
```

- [ ] **Step 1: Write the failing tests** (stub `fetch`):
  - `list query`: the URL is `/calendar/v3/calendars/<encoded id>/events`, with
    `singleEvents=true&orderBy=startTime&maxResults=2500` and the given `timeMin`/`timeMax`.
  - `follows nextPageToken`: two pages → 3 events total.
  - `insert posts json`.
  - `non-2xx throws GoogleApiError` with `.status === 403`.
- [ ] **Step 2: Run and confirm they fail.** Then **Step 3: implement**, and **Step 4: run and
  confirm they pass** (4 pass).
- [ ] **Step 5: Write `scripts/spike-calendar.ts`** (run with `npx tsx`). It reads
  `private/sa-key.json` and two calendar IDs from argv (`--read <id> --family <id>`), then:
  1. lists 7 days of events from `--read`, printing counts and, for any `visibility: private`
     event, which fields came back;
  2. inserts "Homeboard spike" on `--family` and deletes it again;
  3. prints `SPIKE OK` or the error.

  It **never prints titles**, only counts and field names.
- [ ] **Step 6: Commit.** `git commit -m "google: calendar client and phase-0 spike script"`

---

### Task 4: [JOE] Phase 0 gate (PRD §14 phase 0b)

- [ ] **Step 1: [JOE + the other parent] Calendar inventory.** For each person: which calendars do new events
  go to? On iPhone, switch Settings → Apps → Calendar → Default Calendar to the Google calendar.
  Create a new **"Family"** calendar on Joe's @gmail and share it with the other parent.
- [ ] **Step 2: [JOE] Create the service account.**
  1. In the Google Cloud console, **on Joe's @gmail account (no organization)**, create project
     `homeboard`.
  2. Enable the Google Calendar API.
  3. Create service account `homeboard-sync` and a JSON key, saved as `private/sa-key.json`
     (gitignored).
- [ ] **Step 3: [JOE + the other parent] Share calendars with the service-account email.** Personal
  calendars: **"See event details"** (ACL role `reader`). The Family calendar: **"Make changes to
  events"** (`writer`).
- [ ] **Step 4: Run the spike.**
  `npx tsx scripts/spike-calendar.ts --read <a personal calendar id> --family <family calendar id>`.
  Expected: `SPIKE OK`. Google documents that private events reach a `reader` with their details
  hidden, so the spike should report start and end only, with no `summary`. Record what actually
  came back.
- [ ] **Step 5: Record the results** in `docs/phase-0-results.md`:
  - the gate passed or failed;
  - which fields private events return to a reader;
  - which calendars exist **by role only**, with no IDs or names.

  If it failed, **stop**: switching to the OAuth fallback (PRD §13) needs its own plan.
- [ ] **Step 6: Commit.** `git commit -m "phase 0: service-account gate result"`

---

### Task 5: D1 schema and repositories

**Files:**
- Create: `migrations/0001_init.sql`, `src/db/settings.ts`, `src/db/repos.ts`
- Test: `test/settings.test.ts`, `test/repos.test.ts`

**Interfaces:**
- Produces, in `migrations/0001_init.sql`:

```sql
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);           -- JSON values
CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT NOT NULL, initial TEXT NOT NULL, color TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE calendars (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('google','ics')), source TEXT NOT NULL,
  label TEXT NOT NULL, person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  role TEXT NOT NULL DEFAULT 'events' CHECK (role IN ('events','filming')),
  writable INTEGER NOT NULL DEFAULT 0,
  display_mode TEXT NOT NULL DEFAULT 'full' CHECK (display_mode IN ('full','busy','hidden')),
  last_ok_at TEXT, failing_since TEXT, last_error TEXT);
CREATE TABLE events (
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE, event_id TEXT NOT NULL,
  start TEXT NOT NULL, end TEXT NOT NULL, all_day INTEGER NOT NULL, title TEXT, location TEXT,
  busy INTEGER NOT NULL DEFAULT 0, people TEXT NOT NULL DEFAULT '[]', pending INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL, PRIMARY KEY (calendar_id, event_id));
CREATE INDEX events_start ON events(start);
CREATE TABLE sync_runs (id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT, ok INTEGER, failed_calendars INTEGER, error TEXT);
CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen_at TEXT, app_version TEXT, kiosk_version TEXT, revoked_at TEXT);
CREATE TABLE pairings (pair_id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, device_id TEXT, token TEXT);
CREATE TABLE heartbeats (device_id TEXT NOT NULL, at TEXT NOT NULL, uptime_s INTEGER, soc_temp_c REAL, free_mem_mb INTEGER, dark_strategy TEXT, pir TEXT, app_version TEXT, PRIMARY KEY (device_id, at));
CREATE TABLE photos (id TEXT PRIMARY KEY, r2_key TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('upload','email','demo')), sender TEXT, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, added_at TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE photo_ingest_log (id INTEGER PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL, sender TEXT, outcome TEXT NOT NULL, detail TEXT);
CREATE TABLE notes (id TEXT PRIMARY KEY, text TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT, dismissed_at TEXT);
CREATE TABLE fridge_adds (idempotency_key TEXT PRIMARY KEY, event_id TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE alerts (kind TEXT NOT NULL, subject TEXT NOT NULL, opened_at TEXT NOT NULL, notified_at TEXT, resolved_at TEXT, PRIMARY KEY (kind, subject, opened_at));
CREATE TABLE cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at TEXT NOT NULL);
```

- Produces: `Settings` and `getSettings(db): Promise<Settings>` in `src/db/settings.ts`. Stored
  keys are merged over the defaults below, and `setSetting(db, key, value)` validates each key's
  type.

```ts
export const DEFAULT_SETTINGS = {
  timezone: 'America/Los_Angeles',
  location: { lat: null as number | null, lon: null as number | null },
  filmingUntil: null as string | null,
  filmingNames: [] as string[],          // person names allowed on screen in filming mode
  photoSenders: [] as string[],          // email allowlist (lowercased)
  idle: { homeAfterMs: 120_000, photoAfterMs: 300_000 },
  brightness: { dayFrom: '06:00', eveningFrom: '21:00', darkFrom: '22:30', day: 255, evening: 80, nightWake: 40, nightWakeMs: 60_000 },
  alertWindow: { from: '06:00', to: '22:30' },
};
```

- Produces: row types in `src/db/rows.ts`, one per table, with columns in camelCase
  (`CalendarRow`, `EventRow`, `NoteRow`, `PhotoRow`, `HeartbeatRow`, `SyncRunRow`, `DeviceRow`).
  Every later task uses these names. Also `export type Settings = typeof DEFAULT_SETTINGS`.
- Produces: typed CRUD in `src/db/repos.ts` for `people`, `calendars` and `notes`, plus
  `familyCalendar(db)`. It returns the single row with `writable = 1 AND role = 'events'`, or
  throws `NoFamilyCalendarError`.

- [ ] **Step 1: Write the failing tests:**
  - `defaults when empty`;
  - `stored values merge over defaults`;
  - `setSetting rejects wrong types` (e.g. `idle.homeAfterMs: "2m"`);
  - `people CRUD round-trips`;
  - `deleting a person nulls calendars.person_id`;
  - `familyCalendar throws when none or more than one is writable`.
- [ ] **Step 2: Run and confirm they fail; Step 3: implement; Step 4: run and confirm they pass.**
  Use `makeD1()` from `test/helpers/d1.ts`.
- [ ] **Step 5: Commit.** `git commit -m "db: schema, settings defaults, repositories"`

---

### Task 6: Calendar sync

**Files:**
- Create: `src/sync/normalize.ts`, `src/sync/sync.ts`, `src/time/tz.ts`
- Modify: `src/worker.ts` (`scheduled`: the `*/2` cron runs `syncAll`), adding
  `POST /api/app/sync` once Task 9's Access middleware exists (until then, register the route in
  this task with a `TODO(Task 9)` guard that returns 401)
- Test: `test/normalize.test.ts`, `test/sync.test.ts`, `test/tz.test.ts`

**Interfaces:**
- Produces, in `src/time/tz.ts`:
  - `localDate(ms: number, tz: string): string`, in `YYYY-MM-DD` format
  - `localMinutes(ms: number, tz: string): number`, 0–1439
  - `zonedToUtc(date: string, time: string, tz: string): string`, an ISO UTC timestamp, correct
    across DST
- Produces: `normalizeEvent(g: GEvent, cal: CalendarRow, nowIso: string): EventRow | null`.
  - It returns `null` for `cancelled` events or `hidden` calendars.
  - `busy = 1`, `title = null` and `location = null` when `visibility` is `private` or
    `confidential`, or `summary` is missing, or the calendar is in `busy` mode.
  - `people` comes from `extendedProperties.private.homeboardPeople` (comma list), else
    `[cal.person_id]`.
  - All-day events keep date-only `start`/`end` (end exclusive).
- Produces: `syncAll(deps: { db: D1Database; token: () => Promise<string>; fetchImpl?: typeof fetch; now: () => number }): Promise<SyncResult>`,
  where `SyncResult = { ok: number; failed: { calendarId: string; status: number | null }[] }`.
  For each non-hidden calendar:
  1. list the window;
  2. upsert the returned events;
  3. delete that calendar's events inside the window that weren't returned, **only on success**;
  4. on success set `last_ok_at` and clear `failing_since`;
  5. on error keep the events, set `failing_since` if it's empty, and set `last_error` (status
     only);
  6. write one `sync_runs` row.
- Produces: `POST /api/app/sync` → `202 { started: true }`, running `syncAll` in
  `ctx.waitUntil`.

- [ ] **Step 1: Write the failing tests:**
  - `tz`:
    - `zonedToUtc('2026-11-01','01:30','America/Los_Angeles')` equals
      `'2026-11-01T08:30:00.000Z'` (the first 01:30, PDT);
    - `localDate` of `2026-11-02T07:59:00Z` in LA is `'2026-11-01'`.
  - `normalize`:
    - `private event becomes busy without title or location`;
    - `busy-mode calendar masks titles`;
    - `hidden calendar returns null`;
    - `cancelled returns null`;
    - `people from extended properties`;
    - `all-day keeps date-only end`.
  - `sync`:
    - `upserts returned events`;
    - `removes events no longer returned`;
    - `403 keeps cached events and sets failing_since`;
    - `failing_since is not reset by a second failure`;
    - `success clears failing_since`;
    - `writes a sync_runs row`.
- [ ] **Step 2: Run and confirm they fail; Step 3: implement; Step 4: run and confirm they pass.**
- [ ] **Step 5: Commit.**
  `git commit -m "sync: normalize and sync calendars every 2 min without losing data on errors"`

---

### Task 7: Read-only ICS feeds

**Files:**
- Create: `src/sync/ics.ts`
- Modify: `src/sync/sync.ts` (calendars with `kind = 'ics'` use `fetchIcsEvents`)
- Test: `test/ics.test.ts` with `test/fixtures/school.ics`. It's hand-written, with a weekly RRULE,
  one EXDATE, one overridden instance and one all-day event.

**Interfaces:**
- Produces: `fetchIcsEvents(url: string, timeMin: string, timeMax: string, fetchImpl?: typeof fetch): Promise<GEvent[]>`.
  - Parse with `ical.js` and register each `VTIMEZONE` with `ICAL.TimezoneService`.
  - Build `new ICAL.Event(vevent)` for the master events; it links the overridden instances (sibling
    `VEVENT`s with a `RECURRENCE-ID`).
  - Walk `event.iterator()` with `getOccurrenceDetails()` inside the window only (stop past
    `timeMax`).
  - Map to the `GEvent` shape, with `id = <uid>:<recurrence start>`.

- [ ] **Step 1: Write the failing tests:**
  - `expands weekly rule within window` (the exact count for the fixture window);
  - `honours EXDATE`;
  - `uses overridden instance`;
  - `all-day maps to date fields`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.** `git commit -m "sync: read-only ICS feeds with recurrence expansion"`

---

### Task 8: Weather

**Files:**
- Create: `src/weather/openMeteo.ts`
- Create: `src/shared/types.ts` with `Weather` only. Tasks 10 and 13 add the rest; the web app
  imports from it through a `@shared` path alias.
- Test: `test/weather.test.ts`

**Interfaces:**
- Produces: `getWeather(db: D1Database, loc: { lat: number; lon: number }, tz: string, deps?: { fetchImpl?: typeof fetch; now?: () => number }): Promise<Weather | null>`,
  where (in `src/shared/types.ts`):

```ts
export interface Weather {
  tempF: number; code: number; label: string;
  icon: 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';
  highF: number; lowF: number;
  precipNote: string | null;   // e.g. "Rain after 3pm": first hour today with probability >= 50
  fetchedAt: string;
}
```

- How it fetches:
  - URL: `https://api.open-meteo.com/v1/forecast?latitude=…&longitude=…&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&hourly=precipitation_probability,weather_code&temperature_unit=fahrenheit&timezone=<tz>&forecast_days=1`.
  - Cache for 30 minutes in the `cache` table (key `weather`).
  - Return `null` when the location isn't set, or on error with no cache.

- [ ] **Step 1: Write the failing tests:**
  - `builds the url`;
  - `maps WMO codes to icons` (0→clear, 2→partly, 3→cloudy, 45→fog, 51→drizzle, 61→rain,
    71→snow, 95→storm);
  - `precipNote picks first hour ≥ 50`;
  - `serves cache within 30 min`;
  - `null without location`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.** `git commit -m "weather: open-meteo with 30-minute cache"`

---

### Task 9: Device pairing, the device cookie and Access middleware

**Files:**
- Create: `src/auth/device.ts`, `src/auth/access.ts` (adapted from a
  pattern Joe used in another project, keeping its `DEV_BYPASS_ACCESS` and injectable `getKey`)
- Create: `src/routes/pair.ts`, `src/routes/appDevices.ts`
- Test: `test/pairing.test.ts`, `test/access.test.ts`

**Interfaces:**
- **`deviceAuth()`** middleware: reads cookie `hb_device`, matches `sha256(token)` against an
  unrevoked `devices.token_hash`, sets `c.var.deviceId`, and updates `last_seen_at`. Otherwise
  `401 { error: 'unpaired' }`.
- **`accessAuth()`** middleware: protects `/api/app/*`.
- **`POST /api/pair/start`** → `{ pairId, code, expiresAt }`.
  - The code is 6 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`.
  - It expires in 10 min.
  - At most 5 unexpired pairings at once; otherwise `429`.
- **`GET /api/pair/status?pairId=`** → `{ status: 'pending' | 'approved' | 'expired' }`. The first
  `approved` response sets `hb_device=<token>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=315360000`
  and nulls the stored token, so later calls return `approved` with no cookie.
- **`POST /api/app/devices/approve { code, name }`** → `{ deviceId }`. It creates a device with a
  32-byte random base64url token and stores `sha256(token)`. Expired or unknown codes get `404`.
- **`POST /api/app/devices/:id/revoke`** sets `revoked_at`. **`GET /api/app/devices`** lists the
  devices with `last_seen_at`.

- [ ] **Step 1: Write the failing tests:**
  - `start returns a 6-char code`;
  - `sixth concurrent pairing is 429`;
  - `approve then status sets the cookie once`;
  - `expired code cannot be approved`;
  - `deviceAuth rejects missing, wrong and revoked tokens`;
  - `deviceAuth accepts a valid cookie and sets deviceId`;
  - `access rejects a missing JWT`;
  - `access accepts a JWT signed by the injected key with the right iss and aud`.
- [ ] **Steps 2–4:** fail, implement, pass. Replace Task 6's `TODO(Task 9)` guard with
  `accessAuth()`.
- [ ] **Step 5: Commit.**
  `git commit -m "auth: frame pairing with revocable device cookie; Access on /api/app"`

---

### Task 10: Display state endpoint and Filming mode

**Files:**
- Create: `src/shared/types.ts` (imported by the Worker and the web app), `src/display/state.ts`,
  `src/routes/display.ts`, `src/routes/appFilming.ts`
- Test: `test/display-state.test.ts`

**Interfaces:**
- Produces, in `src/shared/types.ts`:

```ts
export interface Person { id: string; name: string; initial: string; color: string; sort: number }
export interface AgendaEvent { id: string; title: string | null; start: string; end: string; allDay: boolean; location: string | null; people: string[]; busy: boolean; pending: boolean }
export interface Note { id: string; text: string; author: string; createdAt: string }
export interface PhotoRef { id: string; url: string; caption: string | null; width: number; height: number }
export interface DisplayConfig { timezone: string; idle: { homeAfterMs: number; photoAfterMs: number }; brightness: { dayFrom: string; eveningFrom: string; darkFrom: string; day: number; evening: number; nightWake: number; nightWakeMs: number }; filming: boolean }
export interface DisplayState { serverTime: string; version: string; people: Person[]; events: AgendaEvent[]; weather: Weather | null; notes: Note[]; photos: PhotoRef[]; config: DisplayConfig; lastSyncOkAt: string | null }
```

- Produces: `buildDisplayState(input: { now: number; settings: Settings; people: Person[]; events: EventRow[]; calendars: CalendarRow[]; weather: Weather | null; notes: NoteRow[]; photos: PhotoRef[]; version: string; lastSyncOkAt: string | null }): DisplayState`.
  - Events run from the start of local today through local today + 30 days.
  - When `filmingUntil > now`, it keeps only `role = 'filming'` calendars, `demo` photos and
    `filmingNames` people, and nulls every `location` and photo `caption`.
- Produces: `GET /api/display/state` (deviceAuth). It sends `ETag` (a hash of the body without
  `serverTime`) and answers `If-None-Match` with `304`.
- Produces: `POST /api/app/filming { on: boolean }`. On sets `filmingUntil = now + 4h`; off sets
  it to `null`. Returns `{ filmingUntil }`.

- [ ] **Step 1: Write the failing tests:**
  - `includes today through +30d only`;
  - `busy events carry no title or location`;
  - `filming mode keeps only the filming calendar and demo photos`;
  - `filming mode nulls locations and captions`;
  - `filming expires after 4 hours` (at now + 4h + 1 ms it's off);
  - `etag stable across serverTime changes`;
  - `304 on matching If-None-Match`;
  - `401 without device cookie`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.**
  `git commit -m "display: state endpoint with etag; filming mode (4h auto-off)"`

---

### Task 11: Add an event from the fridge

**Files:**
- Create: `src/routes/displayEvents.ts`
- Test: `test/fridge-add.test.ts`

**Interfaces:**
- Consumes: `familyCalendar` (Task 5), `insertEvent` (Task 3), `zonedToUtc` (Task 6), and the
  token source (Task 2).
- Produces: `POST /api/display/events` (deviceAuth).
  - Body: `{ idempotencyKey: string; title: string; date: 'YYYY-MM-DD'; allDay: boolean; startTime?: 'HH:MM'; durationMin?: 30|60|90|120; people: string[] }`.
  - Validation: title 1–120 characters after trim; the date is from today to today + 365; `people`
    are known IDs (at least 1); `startTime` is required when not all-day; the default duration is
    60.
  - It inserts into the Family calendar with `summary`, a date or dateTime with the settings
    timezone, and `extendedProperties.private = { homeboardPeople: people.join(','), homeboardSource: 'fridge' }`.
  - It records `fridge_adds(idempotencyKey → event_id)`, upserts the event row with `pending = 1`
    (the next sync confirms it), and returns `201 { eventId }`.
  - A repeated `idempotencyKey` returns `200 { eventId }` with no second insert.

- [ ] **Step 1: Write the failing tests:**
  - `creates a timed event at the right UTC instant`: `2026-11-01`, `01:30` →
    `start.dateTime` with `timeZone` `America/Los_Angeles`, the stored row's `start` is
    `2026-11-01T08:30:00.000Z`, `pending = 1`;
  - `all-day uses date and exclusive end`;
  - `same idempotency key inserts once`;
  - `rejects empty and 121-char titles`;
  - `rejects unknown people`;
  - `500 with a clear error when no family calendar`;
  - `never writes to a read-only calendar`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.** `git commit -m "display: add-to-family-calendar from the fridge (idempotent)"`

---

### Task 12: Photos API

**Files:**
- Create: `src/photos/playlist.ts`, `src/photos/jpeg.ts`, `src/routes/photos.ts`
- Test: `test/photos.test.ts`, `test/playlist.test.ts`, `test/jpeg.test.ts` (fixtures:
  `test/fixtures/1280x800.jpg`, `portrait-600x800.jpg`, `notjpeg.png`)

**Interfaces:**
- Produces: `jpegSize(bytes: Uint8Array): { width: number; height: number } | null`, which reads
  the SOF0/SOF2 marker.
- Produces:
  - **`POST /api/app/photos`** (multipart, field `file`, repeatable; Access). It accepts JPEG
    only, at most **2 MB** each, with dimensions within **1280×800** (by `jpegSize`). It stores
    `photos/<uuid>.jpg` in R2 and the row with `source: 'upload'`, and returns
    `201 { added: n, rejected: [{ name, reason }] }`.
  - **`GET /api/app/photos`**, **`PATCH /api/app/photos/:id { hidden?: boolean; demo?: boolean }`**
    (`demo` switches `source` between `upload` and `demo`; email photos can't become demo),
    **`DELETE /api/app/photos/:id`** (deletes the R2 object and the row), and
    **`GET /api/app/photo-ingest-log`**.
  - **`GET /api/display/photos/:id`** (deviceAuth) streams from R2 with
    `Cache-Control: private, max-age=31536000, immutable`.
- Produces: `buildPlaylist(photos: PhotoRow[], nowMs: number, max = 200): PhotoRef[]`. It drops
  hidden photos, puts photos added in the last 24 h first (newest first), then the rest in an order
  shuffled by a seed from the local date (stable within a day), and caps at `max`.
  `url = /api/display/photos/<id>`, and `caption` is the sender's display name, or `null`.

- [ ] **Step 1: Write the failing tests:**
  - `jpegSize reads 1280x800 and 600x800`;
  - `jpegSize null for png`;
  - `upload accepts a fitted jpeg`;
  - `upload rejects png, a 2.1 MB file and a 1600x1200 jpeg` (with a reason each);
  - `demo toggle flips source and refuses email photos`;
  - `hidden photos are not in the playlist`;
  - `last-24h photos lead`;
  - `order stable within a day and different the next day`;
  - `display photo route requires a device cookie`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.** `git commit -m "photos: upload, serve, hide, daily-shuffled playlist"`

---

### Task 13: Heartbeats, alerts and the soak summary

**Files:**
- Create: `src/health/heartbeat.ts`, `src/health/alerts.ts`, `src/health/soak.ts`,
  `src/shell/alert.ts` (the `makeAlert` ntfy helper, adapted from another project; drop the Resend email channel)
- Modify: `src/worker.ts` (the `*/5` cron runs `evaluateAlerts` and deletes heartbeats older than
  14 days)
- Test: `test/heartbeat.test.ts`, `test/alerts.test.ts`, `test/soak.test.ts`

**Interfaces:**
- Produces: `KioskHealth`, `HomeboardBridge` and `SoakSummary` in `src/shared/types.ts`, copied
  exactly from the overview's cross-plan contracts.
- Produces: `POST /api/display/heartbeat` (deviceAuth). The body follows the overview contract
  `{ appVersion, kiosk: KioskHealth | null }`. It's validated (unknown keys dropped), stored as a
  `heartbeats` row, and updates `devices.app_version`/`kiosk_version`.
- Produces: `evaluateAlerts(deps: { db; now: number; settings: Settings; alert: AlertFn }): Promise<string[]>`,
  which returns the kinds notified. It opens an `alerts` row when a condition starts, notifies once,
  and resolves the row when the condition clears. The conditions are:
  - **`heartbeat`:** a device's last heartbeat is more than 30 min old **and** the local time is
    inside `alertWindow` (06:00–22:30);
  - **`sync`:** any calendar has had `failing_since` for more than 15 min;
  - **`heat`:** every heartbeat in the last 10 min has `soc_temp_c > 70` (at least 2 samples).
- Produces: `summarizeSoak(rows: HeartbeatRow[], syncRuns: SyncRunRow[], window: { from: number; to: number }, opts: { tz: string; nightWindow?: { from: string; to: string } }): SoakSummary`,
  exactly as in the overview contract. Gaps inside 03:00–03:10 are excluded, and so is
  `nightWindow` when the device's `dark_strategy` is `screen-sleep`. Served at
  **`GET /api/app/devices/:id/soak?days=N`**.

- [ ] **Step 1: Write the failing tests:**
  - `heartbeat stores kiosk health`;
  - `heartbeat with kiosk null is accepted`;
  - `gap alert fires at 31 min inside the window`;
  - `no gap alert at 23:00`;
  - `alert notifies once per incident and resolves`;
  - `sync alert after 15 min of failing_since`;
  - `heat alert needs 10 min above 70`;
  - `soak excludes the 03:00 reload gap`;
  - `soak excludes the night window for screen-sleep`;
  - `soak counts uptime resets`;
  - `soak counts sync stale stretches over 10 min`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.**
  `git commit -m "health: heartbeats, ntfy alerts (gap, sync, heat), soak summary"`

---

### Task 14: Phone API for people, calendars, settings and notes

**Files:**
- Create: `src/routes/appPeople.ts`, `src/routes/appCalendars.ts`, `src/routes/appSettings.ts`,
  `src/routes/notes.ts`
- Test: `test/app-api.test.ts`

**Interfaces** (all under `accessAuth()`, except the display dismiss route):
- `GET/POST/PUT/DELETE /api/app/people[/:id]`. Color must be a 6-digit hex (`#rrggbb`) and the
  initial 1–2 characters.
- `GET/POST/PUT/DELETE /api/app/calendars[/:id]`. The body is `{ kind, source, label, personId, role, writable, displayMode }`.
  Saving a second writable `role = 'events'` calendar is rejected with `409`.
- `GET /api/app/settings`, and `PUT /api/app/settings/:key` validated by `setSetting`.
- `GET/POST /api/app/notes { text (1–140), expiresInH? (default 24) }`,
  `DELETE /api/app/notes/:id`.
- `POST /api/display/notes/:id/dismiss` (deviceAuth) sets `dismissed_at`.
- The author comes from the Access identity's **local part only** (never the full email on screen).

- [ ] **Step 1: Write the failing tests:**
  - `people CRUD`;
  - `bad color rejected`;
  - `second writable events calendar is 409`;
  - `settings validation passes through`;
  - `note author is the email local part`;
  - `dismissed notes leave the display state`;
  - `expired notes leave the display state`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.**
  `git commit -m "app api: people, calendars, settings, notes"`

---

### Task 15: Phone page

**Files:**
- Create: `web/app/App.tsx`, `web/app/api.ts`, `web/app/resize.ts`, and
  `web/app/pages/{Photos,Note,People,Calendars,Devices,Settings}.tsx`, `web/app/styles.css`
- Test: `test/web/resize.test.ts`, `test/web/app-pages.test.tsx`

**Interfaces:**
- Consumes: the Task 6 and Tasks 9–14 endpoints.
- Produces: `fitWithin(w: number, h: number, maxW = 1280, maxH = 800): { width: number; height: number }`
  (never upscales), and `resizeToJpeg(file: File, quality = 0.82): Promise<Blob>`. The latter
  decodes with `createImageBitmap(file, { imageOrientation: 'from-image' })` (falling back to an
  `<img>` element), draws on a canvas at `fitWithin`, and calls `toBlob('image/jpeg', quality)`.
- Pages:
  - **Photos:** multi-select, resize, upload; a grid with hide, delete and **mark as demo**; the
    ingest log.
  - **Note:** post and clear.
  - **People & calendars:** people CRUD; calendar mapping, display mode and writable.
  - **Devices:**
    - approve a pairing code;
    - revoke;
    - last seen, temperature, uptime;
    - a 7-day soak summary from Task 13.
  - **Settings:**
    - location;
    - timezone;
    - photo senders;
    - filming names;
    - **Filming** toggle, with time left;
    - **Sync now**.
- **Mobile-first.** No frame constraints here (the phones run current browsers).

- [ ] **Step 1: Write the failing tests:**
  - `fitWithin`: 4032×3024 → 1067×800, 3024×4032 → 600×800, 800×600 unchanged;
  - `Photos page shows rejected reasons from the API`;
  - `Devices page posts the code to approve`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Verify in a browser.** Run `npm run dev:worker` and `npm run dev:web` with
  `DEV_BYPASS_ACCESS=1` in `.dev.vars`. Open `/app/` at a 390×844 viewport, upload an iPhone HEIC
  photo from the Photos page, and confirm it lands as a JPEG within 1280×800 (check the row's
  width and height).
- [ ] **Step 6: Commit.**
  `git commit -m "phone page: photos, note, people and calendars, devices, settings"`

---

### Task 16: Display shell

**Files:**
- Create: `web/display/App.tsx`, `web/display/poller.ts`, `web/display/serverClock.ts`,
  `web/display/bridge.ts`, `web/display/heartbeat.ts`, `web/display/sw.ts`,
  `web/display/views/Pairing.tsx`, `web/display/styles.css` (tokens from `docs/mockups/display.html`)
- Test: `test/web/poller.test.ts`, `test/web/serverClock.test.ts`, `test/web/bridge.test.ts`

**Interfaces:**
- Produces: `createPoller(opts: { url: string; intervalMs: 30000; fetchImpl?; onState(s: DisplayState): void; onUnpaired(): void; onError(e): void; timers? }): { start(): void; stop(): void; pokeNow(): void; lastGoodAt(): number | null }`.
  - Chained `setTimeout`, sending `If-None-Match`.
  - A 304 counts as a good poll.
  - Backoff on errors goes 30 → 60 → 120 → 300 s, capped.
  - **Watchdog:** if `lastGoodAt` is more than 10 min old, `location.reload()`.
- Produces: `createServerClock(): { update(serverIso: string, receivedAtMs: number): void; now(): number }`.
  `now()` is device time plus the measured offset.
- Produces, in `bridge.ts`:
  - `bridge(): HomeboardBridge | null`, which feature-detects `window.Homeboard`;
  - `readKioskHealth(): KioskHealth | null`, which parses `getHealth()` safely;
  - `onPresence(cb: (atMs: number) => void): () => void`.
- Produces: `startHeartbeat(appVersion: string)`, which posts every 60 s.
- **Service worker:** cache-first for `/api/display/photos/*`, and network-first for the app shell.
  The last `DisplayState` is kept in `localStorage` (`hb:lastState`) and rendered at boot before
  the first poll.
- **401** → the `Pairing` view: it calls `/api/pair/start`, shows the code large, polls status every
  3 s, then reloads.
- **03:00 local** (server clock) → `location.reload()`.

- [ ] **Step 1: Write the failing tests** (fake timers):
  - `poller polls every 30 s`;
  - `304 counts as good`;
  - `backoff then recover`;
  - `watchdog reloads after 10 min without good poll`;
  - `401 calls onUnpaired`;
  - `serverClock uses server time when device clock is 2021`
    (device `2021-01-01T00:00:00Z`, server `2026-10-22T14:00:00Z` → `now()` within 1 s of server);
  - `bridge null in desktop`;
  - `readKioskHealth tolerates bad json`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.**
  `git commit -m "display: poller, server clock, bridge, heartbeat, offline cache, pairing"`

---

### Task 17: Home view

**Files:**
- Create: `web/display/logic/layout.ts`, `web/display/views/Home.tsx`,
  `web/display/components/{Clock,Weather,NoteCard,DayColumn,EventItem,PersonChips,StaleStamp}.tsx`
- Create: `seed/demo.json` (fictional people "Alex" and "Sam", plus a role `filming` calendar of
  sample events relative to today) and `scripts/seed-dev.mjs` (`npm run seed:dev`). The seed loads
  into local D1 and puts `test/fixtures/1280x800.jpg` and `portrait-600x800.jpg` into local R2 as
  `demo` photos. This is also the public demo data (PRD §18.2).
- Test: `test/web/layout.test.ts`, `test/web/home.test.tsx`

**Interfaces:**
- Produces: `layoutDays(events: AgendaEvent[], opts: { nowMs: number; tz: string; days: 3; maxPerDay: 6; filter: Set<string> | null }): DayColumn[]`,
  where:

```ts
export interface DayColumn { date: string; label: 'Today' | string; allDay: AgendaEvent[]; timed: AgendaEvent[]; more: number; nowIndex: number | null; nextId: string | null }
```

  - A multi-day event appears on each day it covers.
  - All-day events use date-only comparisons with an exclusive end.
  - `nowIndex` is the position of the "NOW" line in `timed`, Today only.
  - `nextId` is the first timed event starting after now, Today only.
  - The filter keeps events whose `people` intersect it.
  - `more` = the count beyond `maxPerDay`.
- **Home**, matching `docs/mockups/home.png`:
  - person chips (tap to filter; tap again to clear);
  - the clock and date from the server clock;
  - weather;
  - note cards with a dismiss button;
  - 3 day columns;
  - a "Busy" title for busy events;
  - `StaleStamp`: green "Updated N min ago", or amber when more than 10 min old;
  - a bottom bar: **+ Add · Days · Week · Month · Photos**.
  - Empty day → "Nothing planned". Titles clamp to 2 lines.

- [ ] **Step 1: Write the failing tests:**
  - `layout`:
    - `3-day event appears on each day`;
    - `all-day end is exclusive`;
    - `DST day keeps 01:30 event on 2026-11-01`;
    - `7 timed events gives 6 and more=1`;
    - `15 events gives more=9`;
    - `filter by person`;
    - `nowIndex and nextId on Today only`.
  - `home`:
    - `renders Nothing planned for an empty day`;
    - `busy event shows Busy without location`;
    - `stale stamp turns amber after 10 min`;
    - `200-char title has the clamp class`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Verify in a browser** at a 1280×800 viewport with seeded data (a `npm run seed:dev`
  script that loads `seed/demo.json` into local D1: people, a filming calendar's events, demo
  photos). Compare against `docs/mockups/home.png`. Then run
  `grep -rnE "oklch|color-mix|:has\(|#[0-9a-fA-F]{8}\b" web/ dist/` and expect no output.
- [ ] **Step 6: Commit.** `git commit -m "display: home view (today + 2 days, people, weather, notes)"`

---

### Task 18: Screen modes (photos, night, presence, brightness)

**Files:**
- Create: `web/display/logic/modes.ts`, `web/display/logic/brightness.ts`,
  `web/display/logic/pixelShift.ts`, `web/display/views/PhotoMode.tsx`,
  `web/display/views/NightClock.tsx`
- Modify: `web/display/App.tsx` (wire the mode machine, the bridge and touch/presence)
- Test: `test/web/modes.test.ts`, `test/web/brightness.test.ts`, `test/web/photo-mode.test.tsx`

**Interfaces:**
- Produces: `brightnessPlan(localMin: number, nowMs: number, cfg: DisplayConfig['brightness'], tz: string): { kind: 'level'; level: number } | { kind: 'dark'; wakeAtMs: number }`.
  Day from `dayFrom`, evening from `eveningFrom`, dark from `darkFrom` until the next `dayFrom`,
  with `wakeAtMs` computed with `zonedToUtc` logic.
- Produces: `nextMode(s: { nowMs: number; lastTouchMs: number; lastPresenceMs: number; plan: ReturnType<typeof brightnessPlan>; photoCount: number; idle: DisplayConfig['idle']; nightWakeMs: number; view: 'home' | 'week' | 'month' | 'add' }): { mode: 'interactive' | 'photos' | 'night-dark' | 'night-wake'; view: 'home' | 'week' | 'month' | 'add' }`.
  - **Interactive:** the view returns to `home` when 2 min have passed since the last touch.
  - **Photos:** entered when 5 min have passed since the last touch **and** presence, and
    `photoCount > 0`.
  - **Night-dark:** when the plan is `dark`.
  - **Night-wake:** a touch or presence within `nightWakeMs` while the plan is `dark`.
- Produces: `pixelShift(nowMs): { x: -2..2; y: -2..2 }`, which changes once per minute and is
  deterministic.
- **Wiring:** on a mode change call `bridge()?.setBrightness(level)`. Entering `night-dark` calls
  `bridge()?.goDark(wakeAtMs)`. Night-wake sets `nightWake`. Without a bridge, `night-dark`
  renders a black page.
- **`PhotoMode`:**
  - two stacked `<img>` crossfading on `opacity` every 30 s;
  - landscape photos use `object-fit: cover`, portrait ones `contain` on black;
  - a bottom strip with the time, weather and the next 2 events, as in `docs/mockups/photo.png`;
  - the caption top-right (hidden in filming mode, because it's null).
- **`NightClock`:** for night-wake, a dim clock plus tomorrow's first event.

- [ ] **Step 1: Write the failing tests:**
  - `brightness`:
    - `05:59 is dark with wake at 06:00 local`;
    - `06:00 day 255`;
    - `21:00 evening 80`;
    - `22:30 dark until next 06:00 across the DST change on 2026-11-01`.
  - `modes`:
    - `home after 2 min idle from week view`;
    - `photos after 5 min without touch or presence`;
    - `presence keeps it interactive`;
    - `zero photos never enters photos mode`;
    - `night-wake lasts 60 s after presence then night-dark`.
  - `photo-mode`:
    - `crossfades every 30 s`;
    - `strip shows next two events`;
    - `portrait uses contain`.
  - `pixelShift stable within a minute and within ±2`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Verify in a browser.** Add a dev-only `?now=2026-10-22T22:31:00-07:00` override
  (honoured only when `import.meta.env.DEV`), and see a black page and the mocked `goDark` call in
  the console.
- [ ] **Step 6: Commit.**
  `git commit -m "display: photo mode, night and presence modes, brightness plan, pixel shift"`

---

### Task 19: Week and Month views

**Files:**
- Create: `web/display/views/Week.tsx`, `web/display/views/Month.tsx`,
  `web/display/views/DaySheet.tsx`
- Modify: `web/display/logic/layout.ts` (add `weekGrid` and `monthGrid`)
- Test: `test/web/grids.test.ts`

**Interfaces:**
- Produces:
  - `weekGrid(events, { nowMs, tz, filter }): DayColumn[]`: 7 columns starting today, with
    `maxPerDay` 5.
  - `monthGrid(events, { nowMs, tz, filter }): { weeks: { date: string; inMonth: boolean; dots: string[] /* person colors, max 4 */; titles: string[] /* max 2 */ }[][] }`:
    6 weeks starting on Sunday, covering the current month.
- **Interaction:** tapping a day in Month opens `DaySheet`, which lists all that day's events. Both
  views return Home after 2 min (Task 18).

- [ ] **Step 1: Write the failing tests:**
  - `week has 7 columns from today`;
  - `month grid is 6x7 starting Sunday`;
  - `month dots dedupe person colors and cap at 4`;
  - `titles cap at 2`.
- [ ] **Steps 2–4:** fail, implement, pass. *(Month view is cut-list item 1.)*
- [ ] **Step 5: Commit.** `git commit -m "display: week and month views with day sheet"`

---

### Task 20: Add sheet

**Files:**
- Create: `web/display/views/AddSheet.tsx`
- Create, only if plan 02 Task 10 finds no working on-screen keyboard: `web/display/components/Keyboard.tsx`
- Test: `test/web/add-sheet.test.tsx`

**Interfaces:**
- Consumes: `POST /api/display/events` (Task 11).
- Produces: a sheet matching `docs/mockups/add.png`:
  - a title field;
  - day chips (Today, Tomorrow, the next two weekday names, "Pick a date…" opening a 6-week
    picker);
  - time chips (All day, Morning = 09:00, "Pick a time…" opening an hour/minute picker in
    15-minute steps);
  - "Who" chips (at least 1 required);
  - Save and Cancel.
- **Behavior:**
  - Save generates **one `idempotencyKey` per sheet opening** (`crypto.randomUUID()`) and disables
    itself while the request is in flight.
  - On success it closes and calls `poller.pokeNow()`.
  - On error it keeps the input and shows the reason.

- [ ] **Step 1: Write the failing tests:**
  - `double tap Save sends one request with one key`;
  - `requires a title and a person`;
  - `Morning sends 09:00`;
  - `Tomorrow resolves from server time not device time`;
  - `error keeps the input`.
- [ ] **Steps 2–4:** fail, implement, pass.
- [ ] **Step 5: Commit.** `git commit -m "display: add sheet (chips, idempotent save)"`

---

### Task 21: Email-in photos (in v1 scope)

**Requires [JOE]:** a domain on Cloudflare with Email Routing (PRD §15 Q5). Email-in is in v1 scope
(Joe, 2026-10-23), so this task isn't skipped: if there's no domain yet, getting one is part of the
task.

**How mail is trusted** (verified 2026-10-22, `docs/research/08-plan-facts.md` §2):
- Email Routing rejects mail that fails **both** SPF and DKIM, or fails the sender's DMARC policy,
  before the Worker runs.
- The Worker does **not** receive an `Authentication-Results` header (workerd#6740).
- A forged `From` can still get through when the sender's domain has a weak DMARC policy.

So authorization is **(1) an unguessable recipient address** (`settings.photoAddress`, e.g.
`fridge-<10 random chars>@<domain>`, shared only with family) **and (2) the envelope sender on the
allowlist.** Never trust headers alone.

**Files:**
- Create: `src/email/ingest.ts`
- Modify: `src/worker.ts` (`email` handler), `src/db/settings.ts` (add
  `photoAddress: null as string | null`), `wrangler.example.jsonc`
  (`"images": { "binding": "IMAGES" }`)
- Test: `test/email-ingest.test.ts`, with hand-built sanitized messages (example.com only) under
  `test/fixtures/email/`: `allowed-jpeg.eml`, `allowed-heic.eml`, `stranger.eml`,
  `wrong-recipient.eml`

**Interfaces:**
- Produces: `ingestEmail(message: { from: string; to: string; raw: ReadableStream<Uint8Array>; rawSize: number; setReject(reason: string): void }, deps: { db: D1Database; photos: R2Bucket; images: ImagesBinding; now: number }): Promise<{ added: number; skipped: { name: string; reason: string }[] }>`.
  1. Reject (`setReject('Not accepted')`) unless:
     - `to` equals `settings.photoAddress` (case-insensitive);
     - the lowercased `from` is in `settings.photoSenders`;
     - `rawSize` ≤ 25 MiB.
  2. `await PostalMime.parse(message.raw)`.
  3. For each `image/*` attachment ≤ 20 MB, run
     `(await images.input(stream).transform({ width: 1280, height: 800, fit: 'scale-down' }).output({ format: 'image/jpeg', quality: 82 })).response()`.
     This covers HEIC input, and EXIF rotation is applied. Store the result with `source: 'email'`
     and `sender = from`, reading its size with `images.info()`.
  4. Log every outcome to `photo_ingest_log`, including:
     - `transform quota` when error 9422 is hit (the free tier is 5,000 unique transformations a
       month);
     - `too large`;
     - `not an image`.
- Local tests mock `ImagesBinding`. `wrangler dev --remote` is the real smoke test, because offline
  dev only supports a subset of transform options.

- [ ] **Step 1: Write the failing tests:**
  - `allowed sender to the secret address adds a photo`;
  - `wrong recipient is rejected`;
  - `stranger is rejected and logged`;
  - `oversize message is rejected`;
  - `21 MB attachment skipped with reason`;
  - `9422 is logged as transform quota`;
  - `HEIC attachment is passed to the image binding as input`.
- [ ] **Steps 2–3:** implement, pass.
- [ ] **Step 4: Smoke test.** Run `npx wrangler dev --remote`, send a real iPhone HEIC from Joe's
  phone through a test route, and confirm the stored JPEG is within 1280×800 and upright.
  - The Images output format is one constant, `OUTPUT_FORMAT` in `src/email/ingest.ts`. Its
    `image/jpeg` may come out progressive, which the baseline-JPEG guard refuses (the log says
    "unusable output: progressive JPEG"). This test decides whether to switch it.
  - Route only the secret address to the Worker; no catch-all.
- [ ] **Step 5: [JOE] Turn it on.**
  - Enable Email Routing for the domain.
  - Generate `photoAddress` and route it to this Worker.
  - Add the family senders on the phone page.
  - Share the address only with family.
- [ ] **Step 6: Commit.**
  `git commit -m "email-in: secret address + allowlist, images resized via Images binding"`

---

### Task 22: Deploy and desktop acceptance

- [ ] **Step 1: [JOE] Create the Cloudflare resources.**
  - Run `npx wrangler d1 create homeboard` and `npx wrangler r2 bucket create homeboard-photos`.
  - Copy `wrangler.example.jsonc` to `wrangler.jsonc` (gitignored) **fresh** and fill in the IDs. The
    local dev `wrangler.jsonc` predates the `images` binding.
  - Keep `"workers_dev": false`: the `*.workers.dev` host has no Access in front of it. Give the
    Worker a custom domain instead; it is the one hostname the frame, the phone and Access use.
- [ ] **Step 2: [JOE] Set the secrets.**
  - `npx wrangler secret put GOOGLE_SA_KEY_JSON` (paste `private/sa-key.json`)
  - `npx wrangler secret put ALERT_NTFY_TOPIC`
- [ ] **Step 3: [JOE] Create a Cloudflare Access application** on the worker host for paths `/app*`
  and `/api/app/*`. Allow the household's Google accounts. Put the team domain and AUD into
  `wrangler.jsonc` vars.
  - The application covers **only** those two paths. Never `/api/pair/*` or `/api/display/*`: the
    frame has no Google login.
  - Set the Access cookie's **SameSite to Lax** (the default is None). The Worker also refuses a
    cross-site write, but the cookie shouldn't go along with one in the first place.
  - Add a **Cloudflare rate-limiting rule** on `POST /api/pair/start`.
- [ ] **Step 4: Migrate and deploy.**
  `npm run db:migrate:remote && npm run deploy`. Expected: `GET /api/health` → `{ ok: true }`.
  - Migrations 0001–0005 apply.
  - The account is on **Workers Paid**: sync and email parsing need more CPU than the Free plan's.
  - Check D1's per-invocation query limit against sync's batch (one statement per event in the
    window, per calendar).
  - Confirm ical.js runs in workerd: an ICS calendar syncs.
- [ ] **Step 5: Configure on the phone page.**
  - **[JOE]** First, create a **"Homeboard Filming"** Google calendar holding only made-up events,
    and share it with the service account as **"Make changes to events"** (`writer`): adds from the
    fridge in Filming mode go to it.
  - People and colors.
  - Calendars by role: Family writable, personal read-only, work `busy`, and Filming as role
    `filming`, marked **writable**. Without a writable Filming calendar, the fridge refuses adds
    in Filming mode (409).
  - Upload 3–5 photos that are safe for camera as `demo` (a "mark as demo" toggle on the Photos
    page). Set `filmingNames` to just the names Joe clears.
  - Location and timezone.
  - Photo senders.
  - Run **Sync now**.
- [ ] **Step 6: Desktop acceptance** in Chrome at 1280×800, at `/display/`, after pairing from the
  phone page. Each check maps to a PRD §8 item:
  - [ ] F1: Home matches the mockup layout, with real events.
  - [ ] F2: person filter.
  - [ ] F3: Week and Month.
  - [ ] F4: a phone edit appears within 2 min (use Sync now for ~30 s).
  - [ ] F5: add from the screen lands in Google Calendar on both phones.
  - [ ] F6: photo mode after 5 min.
  - [ ] F7: the uploaded photo appears.
  - [ ] F8: the `?now=` night check (dev build).
  - [ ] F9: kill the network for 12 min, then see the amber stamp and the cached state; restore and
    it recovers.
  - [ ] F10: the phone page works on both phones.
  - [ ] F11: a note appears and can be dismissed.
  - [ ] F12: Filming on hides real data and shows the red dot; an add lands on the Filming
    calendar; it's off after 4 h.
  - [ ] Access expiry: delete the `CF_Authorization` cookie, then tap an action on the phone page.
    It reloads into the Access login, on desktop Chrome and on iPhone Safari.
  - [ ] Uploads: an iPhone HEIC photo and a sideways portrait one land upright and within 1280×800.
  - [ ] Private events: mark one upcoming event private, rerun
    `npx tsx scripts/spike-calendar.ts --read <personal calendar> --family <Family calendar>`, and
    record in `docs/phase-0-results.md` which fields a `reader` gets for it.
- [ ] **Step 7: [JOE + the other parent] Use it from a laptop on the counter for a few days.** Note what they
  ask for; that feeds the Phase 2 plan.
- [ ] **Step 8: Mark plan 01 done** in `00-overview.md` and commit.
