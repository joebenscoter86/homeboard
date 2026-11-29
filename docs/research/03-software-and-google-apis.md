# 03 — Software side of a DIY family calendar display

Researched 2026-10-21/22 against live Google docs, vendor docs and the GitHub API. Nothing was created or signed up for.

## A. Google Calendar access

**A1. Secret iCal address (private ICS).** You need no OAuth and no Cloud project, but it is **read-only**. Find it under Settings → [calendar] → Integrate calendar → "Secret address in iCal format". Reset invalidates the old URL, and Workspace admins can disable it ([support.google.com/calendar/answer/37648](https://support.google.com/calendar/answer/37648)).
- **Freshness:** Google does not document it. The "up to 12–24 h" delays people often quote are about Google Calendar polling *external* feeds, not about this export. In a MagicMirror thread, the downloaded ICS matched Google right away and the lag came from the client's refresh interval.
- **Rate limits:** none documented.
- **Gotchas:**
  - Each calendar is one large file holding its full history.
  - You must expand RRULE, EXDATE and overrides yourself (ical.js or node-ical).
  - Each spouse has to copy a URL per calendar.
  - Anyone who has the URL can read everything.

**A2. OAuth 2.0 with a personal Cloud project.** The 7-day rule is confirmed. A project in "Testing" status with an external user type "is issued a refresh token expiring in 7 days" unless it only asks for name, email and profile ([developers.google.com/identity/protocols/oauth2#expiration](https://developers.google.com/identity/protocols/oauth2#expiration)). Testing also caps you at 100 listed test users, and "Authorizations by a test user will expire seven days from the time of consent" ([support.google.com/cloud/answer/15549945](https://support.google.com/cloud/answer/15549945)).

If you switch to **In production without verification** while using a sensitive scope like Calendar:
- Google shows an "Unverified apps" warning.
- You get "100 new users in total", a cap that "cannot be reset or changed" (same page).
- Personal use is explicitly allowed: "If the app is for your personal use (fewer than 100 users)… you… can continue using the app without going through verification", and users click through the warning ([support.google.com/cloud/answer/13464323](https://support.google.com/cloud/answer/13464323)).
- Refresh tokens then **do not expire on a timer**. They stop working only if:
  - they go unused for 6 months,
  - the user revokes access,
  - the password changes (Gmail scopes only),
  - a time-based grant lapses, or
  - you exceed 100 tokens per account per client, in which case the oldest is silently invalidated ([oauth2 page](https://developers.google.com/identity/protocols/oauth2#expiration)).

Home Assistant's Google integration tells users to "Publish app… Otherwise, your credentials will expire every 7 days" ([home-assistant.io/integrations/google](https://www.home-assistant.io/integrations/google/)). This setup works, but each spouse's token is a single point of failure that can die silently, so you need alerting and a re-consent flow.

**A3. Service account with the calendars shared to it.** This is **confirmed to work with consumer @gmail.com calendars** through ordinary calendar sharing. Neither verification nor a consent screen is involved.
- **Reading and writing:** sharing with "Make changes to events" grants ACL role `writer`, which "Lets the grantee read and write events on the calendar" ([concepts/sharing](https://developers.google.com/workspace/calendar/api/concepts/sharing)). Address each calendar by its ID: the owner's Gmail address for a primary calendar, or `…@group.calendar.google.com`.
- **Gotcha 1, calendarList:** "Sharing a calendar with a user no longer automatically inserts the calendar into their CalendarList." Either call `calendarList.insert` or just store the IDs (same page).
- **Gotcha 2, attendees:** adding attendees fails with 403 `forbiddenForServiceAccounts` ("Service accounts cannot invite attendees without Domain-Wide Delegation of Authority"). This is widely reported but is not on Google's errors page. DWD needs a Workspace admin ([oauth2/service-account](https://developers.google.com/identity/protocols/oauth2/service-account)), so you can't use it with Gmail. Plain events on shared calendars are fine. Events will show the service account as creator.
- **Gotcha 3, keys:** "By default… the key never expires." Key creation is blocked by default only for *organizations* created on or after 2024-05-03 ([docs.cloud.google.com/iam/docs/service-account-creds](https://docs.cloud.google.com/iam/docs/service-account-creds)). A no-org personal project should be unaffected. Keep the JSON key as a Worker secret and sign JWTs with WebCrypto.
- **Gotcha 4, family calendar:** the Google family calendar can be shared with non-family members ([answer/7157782](https://support.google.com/calendar/answer/7157782)). It is unverified whether it accepts a service-account address specifically.

**A4. Push vs poll.**
- **Push** ([guides/push](https://developers.google.com/workspace/calendar/api/guides/push)):
  - It needs a public HTTPS endpoint with a valid certificate.
  - Notifications have no body ("do not contain specific information about updated resources").
  - "Notifications are not 100% reliable."
  - "There's no automatic way to renew a notification channel." The `events.watch` reference gives a default TTL of 604,800 s (7 days) ([events/watch](https://developers.google.com/workspace/calendar/api/v3/reference/events/watch)).
- **Sync tokens:** incremental sync uses `syncToken`, and a 410 means wipe and do a full re-sync ([guides/sync](https://developers.google.com/workspace/calendar/api/guides/sync)).
- **Quota:** 10,000 req/min per project, 600 req/min per user, 1,000,000 per day ([guides/quota](https://developers.google.com/workspace/calendar/api/guides/quota)). Polling 4 calendars every 2 min is about 3k requests a day, which is trivial.

**Recommendation:** Use a service account with the calendars shared as "Make changes to events", plus a cron syncToken poll every 1–5 min. You can add a watch channel renewed daily for near-instant updates. Fall back to ICS only for read-only extra calendars.

## B. Photos for the slideshow

**What changed on 2025-03-31 (confirmed):**
- `photoslibrary.readonly`, `photoslibrary.sharing` and `photoslibrary` were removed.
- "You can now only list, search, and retrieve albums and media items that were created by your app."
- Shared-album methods (share, unshare, get, join, leave, list) "return a 403 PERMISSION_DENIED."
- Only the `appendonly`, `readonly.appcreateddata` and `edit.appcreateddata` scopes remain.

Source: [photos/support/updates](https://developers.google.com/photos/support/updates).

What that means for a frame:
- **Reading an existing album or a shared album: no.**
- **Photos a user manually adds to an app-created album:** the docs don't say so explicitly, but listing is limited to app-created items, so assume **no** ([library/guides/list](https://developers.google.com/photos/library/guides/list)).

**Picker API:**
- The user picks items in Google Photos' own UI. `pickerUri` "cannot be opened in an iframe", and the default and maximum is 2,000 items per session.
- Access to picked items ends at the session's `expireTime`, and baseUrls "remain active for 60 minutes" ([sessions reference](https://developers.google.com/photos/picker/reference/rest/v1/sessions), [media-items](https://developers.google.com/photos/picker/guides/media-items)).
- It is **not suitable for an unattended frame**: every new photo needs a manual pick, you must copy the bytes out right away, and it still uses user OAuth.
- The policy says "Do not make a substitute for Google Photos" ([api-policy](https://developers.google.com/photos/support/api-policy)).

**Ambient API:** this is new, and it is built for TVs and frames that auto-sync chosen albums. Aura frames have used it since June 2026 ([9to5Google](https://9to5google.com/2026/06/04/google-photos-support-has-returned-for-auras-digital-photo-frames/)). But "To get access to the Ambient API, you must first be accepted into the partner program", followed by OAuth verification and an integration review ([partner-program](https://developers.google.com/photos/partner-program/overview)). That rules it out for a personal build.

**Alternatives:**

| Path | Spouse UX | Sustainability |
|---|---|---|
| Drive folder shared with the service account | Upload in the Drive app | Good. Reading works; a service account can't *write* to My Drive (no quota), which doesn't matter here. iPhone HEIC needs server-side conversion. |
| iCloud Shared Album "public website" (webstream JSON) | Best on iPhone: Share → Shared Album. Android can't add. | Undocumented but **still working**: several frame projects were updated in Oct 2026 (e.g. martinwoodward/iphoto-frame-saver, which warns these "undocumented public Apple web APIs… can change or stop working") |
| Immich + immich-kiosk / ImmichFrame | Excellent (Immich app auto-backup of an album) | Needs a home server (Docker, Postgres, ML). This is the babysitting you want to avoid. |
| Email-to-frame (Skylight model) | Share → Mail from any phone | Strong. Cloudflare Email Routing → Email Worker → R2. 25 MiB per message; Email Workers run on the free plan within Worker CPU limits ([limits](https://developers.cloudflare.com/email-routing/limits/)). Allowlist senders *and* check DKIM/SPF results. |
| Upload web page / PWA | Good. Android can use Web Share Target; iOS Safari can't. | Strong. iOS HEIC→JPEG transcoding depends on the `accept` list per WebKit bugs, so convert server-side. |
| Telegram bot | Good, if she uses Telegram | OK. WhatsApp's API brings business-verification overhead. |

**Recommendation:** Use an email-in address (photos@yourdomain) plus a small upload PWA, both landing in R2. If the household is all-iPhone, add an iCloud Shared Album ingester as a "nice path" that you accept can break.

## C. Kiosk and display software

**Fully Kiosk Browser** ([docs](https://www.fully-kiosk.com/docs/en/)):
- **Price:** PLUS is **€8.90 / US$10.99 + tax per device, one-time**, bound to the device ID ([PLUS license](https://www.fully-kiosk.com/docs/en/legal/fully-plus-license)). Optional Fully Cloud is at most €1.18 per device per month.
- **PLUS-only features:** kiosk mode, remote admin, motion detection, screensaver, REST API, JS interface and MQTT.
- **Motion** ([motion-detection](https://www.fully-kiosk.com/docs/en/configuration/motion-detection)):
  - Camera motion detection, with sensitivity "works best at 90-95".
  - "Turn Screen On on Motion" and "Exit Screensaver on Motion".
  - Acoustic detection ("seems to fail with Android 11+ on some devices").
  - A proximity sensor that "usually only detects objects very close".
  - "Turn Screen Off in Darkness".
- **Power** ([power](https://www.fully-kiosk.com/docs/en/configuration/power), [device-management](https://www.fully-kiosk.com/docs/en/configuration/device-management)): "Schedule Wakeup and Sleep (PLUS)" per weekday, Launch on Boot (free) and Screen Off Timer (PLUS).
- **Home Assistant:** the official integration requires PLUS. It exposes screen on/off, screensaver, brightness, load URL, a camera and a motion switch ([fully_kiosk](https://www.home-assistant.io/integrations/fully_kiosk/)).
- **Fire OS:** Fully's FAQ (quoted on the HA forum) says it can't recommend Fire OS for production, because launcher blocking and OS updates can break kiosk mode.

**Alternatives:**
- **FreeKiosk** (MIT, 690★, active): 40+ REST endpoints, MQTT with HA discovery, and Device Owner lockdown. Its README does not mention motion wake or schedules.
- **WallPanel is dead.** The original repo was last pushed in 2021, and the TheTimeWalker fork was archived in May 2025.
- **Android app pinning:** free, but has no remote control and no wake.
- **iPad Guided Access:** very robust lockdown, but has no wake-on-approach, no scheduled screen-off and no remote control.

**Waking the screen on approach:**
- Front-camera motion in Fully (CPU and privacy cost).
- A mmWave presence sensor (e.g. ESPHome LD2410 or Aqara FP2) → HA or a Worker → Fully REST `screenOn`. This is the most reliable option.
- The proximity sensor is useless beyond a few centimetres.

Use a night sleep schedule plus a moving slideshow to limit power draw and image retention. OLED panels are the burn-in risk; LCDs mostly show temporary retention.

**Recommendation:** An Android tablet running Fully PLUS ($11 once) for boot, schedule, camera-wake and REST. Use FreeKiosk if you'd rather pay nothing and skip motion wake.

## D. Existing projects (GitHub API, 2026-10-21)

| Project | What | License | ★ | Latest |
|---|---|---|---|---|
| MagicMirror² | Modular Node/Electron dashboard | MIT | 24.1k | v2.38.0 (2026-10-01) |
| MMM-CalendarExt3 | Month/week calendar module | MIT | 133 | push 2026-10-19 |
| week-planner-card | HA Skylight-style week view | MIT | 527 | v1.14.1 (2026-01) |
| atomic-calendar-revive | HA calendar card | MIT | 678 | v10.3.1 (2026-06) |
| kiosk-mode | Hides HA chrome | MIT | 818 | v15.0.0 (2026-10) |
| browser_mod | Controls HA browsers/popups | MIT | 1.8k | v3.4.0 (2026-10) |
| mohesles/my-skylight-calendar | HA "Skylight clone" blueprint | none | 497 | push 2026-02 |
| asachs01/beacon | Skylight alternative (HA add-on/standalone): calendar, chores, meals, photos | MIT | 16 | push 2026-10 (young) |
| immich-kiosk | Immich slideshow web app | AGPL-3 | 1.7k | v0.45.0 (2026-10-13) |
| ImmichFrame | Immich frame + Android/iOS/TV apps | GPL-3 | 2.4k | v1.0.39 (2026-10) |
| Grocy | Groceries/chores/meal plan "ERP" | MIT | 9.6k | v4.7.1 (2026-09) |
| Mealie | Recipes, meal plan, shopping list | AGPL-3 | 13.7k | v3.29.0 (2026-10) |
| KitchenOwl | Grocery list, recipes, meal plan | AGPL-3 | 3.8k | v0.7.10 (2026-07) |
| Donetick | Chores/tasks | AGPL-3 | 2.7k | v0.1.83 (2026-10) |

**DAKboard** ([pricing](https://dakboard.com/pricing)):
- **Free:** 1 predefined screen, 2 calendars, **60-min calendar refresh**, photos change every 2 min, DAKboard branding.
- **Essential:** $6/mo ($5 billed annually), 5 calendars, 30-min refresh.
- **Plus:** $10/mo ($8 billed annually), unlimited calendars, 15-min refresh.
- **Pro:** about $35/mo.

A 15–60 minute lag is weak for "I just added it."

**Verdict:** Everything above is alive. The Home Assistant route works and has many users (Google integration + week-planner-card + kiosk-mode + Fully), but it needs an always-on HA box and OAuth tokens. For a developer already running Workers + D1 who wants no home server, a custom build beats forking. Borrow UI patterns from week-planner-card and Beacon, and only integrate Mealie or Donetick if you're already self-hosting them. Note that AGPL obligations apply if you fork and host.

**Recommendation:** Build custom on Cloudflare and use these projects as design references, not dependencies.

## E. AI angle (cheap and realistic)

- **Quick-add:** `events.quickAdd` "Creates an event based on a simple text string", using the `calendar.events` scope, which works with the service account ([quickAdd](https://developers.google.com/workspace/calendar/api/v3/reference/events/quickAdd)). It's a good zero-cost fallback, but the parsing is basic.
- **Better: LLM to structured JSON.** Extract title, start/end, timezone, all-day, RRULE, location and which family member, then call `events.insert` and pick the target calendar or colour by person. A small model costs fractions of a cent per request.
- **Flyer photo to events:** use a vision model on the same R2 upload/email path. Show "proposed events" on the fridge for **one-tap confirm** so hallucinated dates never land silently.
- **Forward an email to events@:** an Email Worker parses the message (postal-mime). Read attached `.ics` files deterministically first, then use the LLM for prose (school newsletters, appointment confirmations).
- **Voice "add dentist Tuesday 3pm":** Chrome on Android supports the Web Speech API, or you can record audio and send it to a transcription model, then use the same extractor.
- **Morning briefing:** a 6 am cron combines today's events, weather, chores and bills due into a short on-screen card.

**Recommendation:** Build one "inbox" pipeline (email, upload, voice) → LLM extraction → confirm on screen → write to Calendar with the service account.

## Recommended architecture for a sustainable personal build

Avoid every per-user credential that can expire. The Google side is a service account that both spouses share their calendars with ("Make changes to events"), so there's no consent screen, no 7-day expiry and no refresh token to babysit. A Cloudflare Worker does the work:
- It syncs Calendar into D1 with syncTokens on a cron.
- It keeps photos in R2, fed by an email-in address and an upload PWA.
- It stores chores, meals, groceries and bills as simple D1 tables.
- It serves a static SPA to a Fully-Kiosk tablet.
- It alerts you if the tablet's heartbeat or the sync stops.

The only moving parts at home are the tablet and its charger.

- **Google:** 1 personal Cloud project (no org), Calendar API enabled, 1 service account; each spouse's calendars and the family calendar shared to it.
- **Worker (Hono) + D1:** cron sync every 1–5 min (optional watch channel, renewed daily); `/api/agenda`; event writes; chores, meals, grocery and bills CRUD.
- **R2 + Email Routing:** `photos@` and `events@` with a sender allowlist and DKIM check; resize and convert HEIC to the screen's resolution.
- **Frontend (Pages):** a touch week view; a service-worker offline cache; a slideshow screensaver when idle; a heartbeat.
- **Tablet:** Android with Fully PLUS: launch on boot, 22:00–06:00 sleep, camera or mmWave wake, remote admin.
- **AI (optional):** an LLM extractor behind the inbox, with on-screen confirmation.
- **Cost:** Workers free or $5/mo, LLM pennies a month, Fully about $11 once.

## Things I could not verify

- How fresh Google's secret-ICS export is (no official statement exists).
- Whether photos a user adds to an app-created album are readable (the docs imply they aren't).
- How long the Picker session `expireTime` window lasts.
- `forbiddenForServiceAccounts`: it's from widespread reports, not Google's error docs.
- Whether a Google *family-group* calendar accepts a service account as a share target.
- The maximum Calendar watch-channel TTL (I only found the 7-day default).
- Whether FreeKiosk has motion wake or a schedule.
- How long the iCloud webstream endpoint will keep working (it's undocumented).
- Current iOS HEIC transcoding behaviour.

Nothing was tested live; no Cloud project was created.
