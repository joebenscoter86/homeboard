# Fridge board and text-message sticky notes: design

Date: 2026-11-29. Status: draft, waiting for approval.

## Why

Two changes to what the fridge shows when nobody is touching it.

1. **The idle screen is only the photo album.** The frame has no motion sensor, so after 5 minutes
   untouched it sits in photo mode most of the day. The calendar shrinks to the next two events on a
   thin strip. The household wants to see the day at a glance from across the kitchen.
2. **Adults want to stick house reminders on the fridge from their phones, fast.** Examples:
   "buy milk" and "call the plumber". They should look like real sticky notes. Both adults send them.

Part of the reason is the moment itself: text "buy milk", and a few seconds later a sticky note
lands on the fridge. The owner will film it for social media, so it has to feel instant and look
good. That's why the sending path is a **text message**. A shortcut to the phone page would be
quicker to build, but it doesn't make that moment.

## Goals

- A new idle screen (the "board") that shows photos, today's and tomorrow's calendar, and the sticky
  notes, all at once.
- Sticky notes that are graphics: paper colors, a handwriting font, a slight tilt, and the sender's
  name and time.
- An adult texts a dedicated phone number, and the note is on the fridge within about 5 seconds.
- The phone page's existing Note tab keeps working as a second way to send.

## Non-goals

- **Repeating notes.** Something like "trash night" belongs on the calendar, which the board already
  shows.
- **Replies to the sender** ("Stuck on the fridge ✓"). Sending texts from a US number requires a
  carrier registration that takes days. The fridge is the confirmation.
- **Photos by text (MMS).** It's an obvious later feature, but not this one.
- **Siri or iOS Shortcuts.**
- **Any texting provider besides Telnyx.** Keep the provider code in one small module so another
  could be added later. Don't build that abstraction now.
- **Changes to night mode.** Night dark and the night clock stay as they are.

## Anti-goals: failure even if it technically works

- A text that takes 30 seconds or more to show up.
- Notes that jump around, change color or re-animate on every refresh.
- A new public route that lets anyone on the internet put text on a family's fridge.
- Anything that breaks the frame's hardware limits. That means WebView 106 CSS, no endless
  animations, and the strict display CSP (`default-src 'self'`, so no remote fonts).
- Household data in git, including phone numbers, names and the Telnyx number.

## Constraints

- **Frame:** 1280×800 at 160 dpi, Android WebView 106, JS built for `chrome106`.
  - No `oklch()`, `color-mix()`, CSS nesting, `:has()` or 8-digit hex colors.
  - No endless animations. A one-time animation of about 0.5 s is allowed.
- **Display CSP:** `default-src 'self'`. Fonts must be bundled with the display page.
- **One household per deploy, and a deploy changes config only.** Texting is optional, like email-in.
  With no Telnyx config, the feature is off and the board still works.
- **The CLAUDE.md security rules apply:** never commit household data, and outward steps need the
  owner's yes. The Telnyx account, its number and its public key are each deploy's own setup steps,
  in the setup guide.
- **Telnyx facts, confirmed by a live test on 2026-11-29:**
  - An inbound text reached a webhook about 0.8 s after Telnyx received it.
  - The `message.received` webhook carries `telnyx-signature-ed25519` and `telnyx-timestamp` headers.
  - iPhone texts can arrive with trailing whitespace.
  - A Trial account silently drops texts from any phone except the account's one verified number.
    Two senders therefore need a Paid account. The setup guide must say so.

## Approaches considered

**Idle screen.** Three layouts were mocked up:
- **A, split (picked):** the photo on the left, about two-thirds of the screen; a calendar column on
  the right; stickies on the photo.
- **B:** a full-screen photo with an overlay card.
- **C:** taking turns between photos and a full "today" board.

A was picked because it's the only one where the calendar is always readable at a glance. B covers
the photos and uses small text. C hides the calendar and the notes part of the time.

**How notes are sent.** Three options were considered:
- **Text message (picked):** it's the moment the owner wants to film.
- A home-screen shortcut to the phone page: the fastest to build, but less of a moment.
- Siri: needs a new per-phone secret.

**Texting provider.** Telnyx was picked.
- Twilio was ruled out by the owner's past experience with it.
- Plivo works the same way as Twilio.
- voip.ms sends unsigned GET callbacks with the message in the URL.
- iMessage services cost $60 to $100 a month, or need a Mac that's always on.

Telnyx is cheap (about $1 a month plus well under a cent per text) and its webhooks are signed.

**How a note reaches the fridge fast.** Three options were considered:
- **Quick check (picked):** the frame asks a tiny endpoint every 3 s whether the notes have changed,
  and if so pulls the full state at once. It's simple and close to how the poller already works.
- **Live push:** a WebSocket to a Durable Object. It saves about 2 seconds, but brings a new kind of
  service, reconnect logic and more to go wrong on a hostile Wi-Fi network.
- **Keep the 30 s poll:** too slow for the moment the feature is for.

## The design

### 1. The board (the new idle screen)

The board replaces today's photo mode (`web/display/views/PhotoMode.tsx`). It's the idle
`photos` mode in `web/display/logic/modes.ts`. The mode can be renamed if that's clearer.

**When it shows:**
- After `idle.photoAfterMs` (5 min) without a touch or a sighting, by day. That's the same rule as
  today, with one change: **it shows even when there are no photos.** Today `photoCount > 0` is
  required; drop that condition, since the board is useful without photos. The same gate also sits
  in `web/display/screenMachine.ts`: the `photosPinned` reset when there are no photos, and the
  early return in `showPhotos()`. Drop those too. *(Builder-check finding; my call.)*
- A touch still opens interactive Home.
- Night is unchanged.

**Layout at 1280×800:**

```
┌──────────────────────────────────────────┬───────────────────────┐
│ [sticky][sticky]                         │ 6:48                  │
│ [sticky]   +2 more                       │ Sat, Nov 29 · 52°     │
│                                          │                       │
│            photo slideshow               │ TODAY                 │
│        (about 860 px wide, 800 tall)     │ ● 10:00 Soccer        │
│                                          │ ● 4:00  Swim lesson   │
│                                          │ TOMORROW              │
│ caption                                  │ ● 9:15  Dentist       │
└──────────────────────────────────────────┴───────────────────────┘
```

**Left: the photo area.** It keeps today's slideshow behavior: the 30 s crossfade, the playlist
sync, and the caption bottom-left.
- The area is nearly square, so the old rule (cover if landscape, else contain) may crop badly. The
  builder picks the fit rule. The requirement: a wide or tall photo must never lose so much that
  faces get cut. Contain on a dark mat is fine.
- **No photos:** the area becomes a plain board surface, flat and in a cork or paper color, with the
  stickies on it.

**Right: the calendar column**, on a light paper background.
- The clock, then the weather. The Filming dot stays next to the clock.
- **Today:** the remaining events, in time order, each with its owner's color dot. Events that have
  ended drop off as the time passes.
- **Tomorrow:** tomorrow's events, below today's.
- All-day events go first in each day.
- If they don't fit, the last line is "+N more".
- Readable from across a kitchen: the clock about 2–3× today's strip size, and event text about
  22–26 px at 160 dpi. The builder tunes the sizes on the real frame.
- Reuse the existing helpers where they fit: `layoutDays`, `ownersOf`, `titleOf`, `timeOfDay`,
  `clockFace` and `freshWeather`.
- Busy-only and declined events follow today's rules.

**Stickies on the board:**
- **Position:** top-left of the photo area, at most 3. If there are more, a small "+N more" label.
- **Order:** newest first. The newest is the one most likely to have just been texted.
- **Stable look:** each note's paper color, one of 4 flat pastels, and its tilt, between −4° and +4°,
  come from a hash of its id. The same note looks the same on every render and every reload.

### 2. The sticky-note graphic

One component, used on the board and on interactive Home (replacing `NoteCard`'s look).
- **The paper:** a flat pastel square, about 170–190 px on the board, with a slight tilt. No drop
  shadow. A subtle darker edge or a "tape" strip is allowed if it renders cheaply.
- **The text:** in a handwriting font. Long text steps the font down so it fits, and never
  overflows. 140 characters is the maximum, as today.
- **The byline**, in the regular UI font: "Name · 6:48am", with the weekday for a note from an
  earlier day. Reuse `bylineOf`. In Filming mode the author is `''`, so there's no byline, as today.
- **The font:** an OFL handwriting font such as Caveat, self-hosted as a Latin-subset `woff2` in the
  display bundle. The builder picks the font and checks it renders in WebView 106. Emoji fall back
  to the system font.
- **The "stick" animation:** a note that arrives while the page is running drops in and settles, with
  a small rotation overshoot, over about 0.5 s. It runs once, then the note is still.
  - It never runs on page load or reload, or for notes that were already there. The display tracks
    the note ids it has seen in memory.
  - It uses CSS `transform` and `opacity` only, so it stays cheap on the RK3326.
- **On Home**, stickies replace the plain note cards in the left column (Home's `MAX_NOTES` stays at
  2).
  - Each keeps a dismiss button big enough for a thumb, a 48 px target.
  - Dismissing works as today (`POST /api/display/notes/:id/dismiss`).
  - Stickies on the board aren't tappable: a touch opens Home, as today.

### 3. Texting in: the Telnyx webhook

**The route:** `POST /api/sms/telnyx`.
- It's outside Access, since Telnyx can't log in, and outside `deviceAuth`.
- It must not sit under the `/app*` or `/api/app/*` prefixes that Access guards.
- It joins the guarded-route test as a deliberately public route, with its own guard.

**The guard, in order.** Every failure answers 2xx with an empty body, or 4xx; the builder picks
which, as long as a hostile sender learns nothing.
1. **Feature on?** If `TELNYX_PUBLIC_KEY` isn't set, answer 404.
2. **Body size:** cap at 64 KB, and read the raw body once.
3. **Signature:** Ed25519 over `` `${timestamp}|${rawBody}` ``, verified with the account's public key
   from the Telnyx portal, held in Worker config. Use WebCrypto Ed25519 in Workers. Reject a
   timestamp more than 5 minutes off the Worker's clock, which stops replays.
4. **Event type:** handle only `data.event_type === 'message.received'`. Ignore everything else with
   a 200.
5. **Recipient:** `data.payload.to[0].phone_number` must be this deploy's Telnyx number, from
   settings. This stops another number on the same Telnyx account posting here.
6. **Sender:** `data.payload.from.phone_number`, normalized to E.164, must be on the sender list (see
   section 4). Anyone else is dropped silently, with no reply and no error a stranger could read.
7. **Dedupe:** Telnyx retries on failure, so dedupe on `data.id` (the event id). Use a small table, or
   a column on `notes`; the builder picks. The same event twice makes one note.
8. **Text:** `data.payload.text` is trimmed, with whitespace runs collapsed.
   - An empty text, or one with only media, is dropped.
   - Over 140 characters, it's cut at the last word boundary before 140 and gets "…".
9. **Write the note:**
   - `author`: the sender's display name from the list.
   - `created_at`: now.
   - `expires_at`: now + 168 h. A texted note stays until someone taps it off, for a week at most.
10. **Answer 200 fast.** Telnyx only needs an acknowledgment.

**Rate limit:** a per-sender cap on notes created (for example, 30 an hour), counted in D1, in the
style of the existing device caps (M5). `notes` has no sender column, so the count comes from a
small log table: the same one the logging below writes, with the masked sender, the outcome and the
time. *(Builder-check finding; my call.)* The setup guide also adds a Cloudflare rate-limit rule on
`POST /api/sms/telnyx`, like the one on `POST /api/pair/start`.

**Logging:** log the outcome (accepted, or dropped with a reason) in the style of
`photo_ingest_log`. Mask phone numbers to their last 2 digits. Never log the message text for
dropped senders.

**Spoofing:** caller-ID spoofing of an allowed sender's number is possible. The worst case is a fake
sticky note: no data is read, nothing else is written, and the 140-character cap and the rate limit
bound it. That's the same class of risk as the accepted M19 for email-in. Add it to
`docs/security-review.md` and `SECURITY.md` as a new accepted Minor risk, and get the owner's
acceptance.

### 4. Settings: the number and the senders

New settings keys in `src/db/settings.ts`, in the style of `photoSenders` and `photoAddress`:
- `smsNumber: string | null`: this deploy's Telnyx number, in E.164. Null means texting is off on the
  phone page.
- `smsSenders: { phone: string; name: string }[]`: the allowed senders. `phone` is E.164. `name` is
  what the byline shows, up to 20 characters.

On the phone page's **Settings**, a "Text a note" section:
- the number, which can be edited;
- the sender list, which can be added to and removed from;
- a line explaining that only these numbers can post.

These are household data. They live only in D1, set through the phone page. `TELNYX_PUBLIC_KEY` is
Worker config (`wrangler.jsonc`, or a secret; the builder picks). It isn't secret, but it's per
deploy.

### 5. Getting the note to the fridge fast: the quick check

**Server:** `GET /api/display/notes-rev`, behind `deviceAuth`. It returns a small value that changes
whenever a note is created, dismissed or deleted.
- It must cost **one D1 row read**, whatever the size of the table. Recommended: a `notesRev` counter
  in the settings table, bumped in the same batch as every note write. A `COUNT/MAX` over `notes`
  scans rows, which D1 bills per row read, so avoid it.
- Expiry doesn't need to bump it; the regular poll catches expiries.
- `notesRev` stays internal. The phone page's settings API neither shows nor accepts it.
  *(Builder-check finding; my call.)*

**Display:** a second, small loop beside the poller.
- It asks for `notes-rev` every 3 s.
- When the value differs from the last one, it calls `poller.pokeNow()`. The ETag logic stays as is.
- It runs only while the page is visible and the mode isn't `night-dark`. A note texted at night
  shows when the screen wakes, through the normal poll.
- It shares the poller's backoff on errors, and a 401 leaves it to the poller.

**Budget:** about 28,800 small requests a day, plus today's traffic. That's under the Free plan's
100,000 Worker requests a day, and well inside Workers Paid. The 30 s state poll stays as it is.

**The phone page's Note tab** bumps the same revision, so a note posted from the phone page is just
as fast.

### 6. The setup guide

Add an optional "Text a note (Telnyx)" section to `docs/setup/cloudflare.md`, after email-in:
1. Create a Telnyx account. Upgrade it: Trial for one sender, Paid for two or more, and the guide
   explains why.
2. Buy one local number that can receive texts, about $1 a month, after the owner's yes on the cost.
3. Create a messaging profile. Its webhook is `https://<worker-host>/api/sms/telnyx`, and its only
   allowed destination is the US, since nothing is sent.
4. Attach the number to the profile.
5. Copy the account's public key into Worker config.
6. On the phone page, enter the number and the senders.
7. **Test it:** text from each sender, and the note should show within about 5 s. A stranger's text
   should show nothing.

Each Telnyx account step is a stop-and-ask point, like the other account steps. Also update
`PRODUCT.md`, the README feature list and the PRD's F11 row.

## Testing

**Worker:**
- signature accepted, refused, and with a stale timestamp;
- wrong recipient;
- unknown sender;
- dedupe of a retried event;
- trim, collapse and the 140-character cut;
- rate limit;
- the feature turned off;
- `notes-rev` bumps on create, dismiss and delete;
- the guarded-route test lists the new public route with its own guard.

Use a fixed Ed25519 test keypair. Never use a real Telnyx key.

**Display:**
- the board's layout at 1280×800, with and without photos, and with 0, 3 and 5 notes;
- each note's color and tilt stay stable across renders;
- the stick animation runs only for a note that arrives live;
- the quick check pauses at night and calls `pokeNow` only on a change;
- the idle rule with zero photos.

**On the real frame:**
- CPU over 10 minutes on the board, compared with today's photo mode;
- the font renders;
- a text from each phone lands in 5 s or less;
- one full soak day.

## Left to the builder

- The fit rule for photos in the near-square area.
- Exact type sizes and the column width (about 400–440 px), tuned on the frame.
- The handwriting font and its subset.
- The sticky palette, kept to 4 flat pastels with dark text, within the WebView 106 color rules.
- Where dedupe lives (a table or a column).
- Whether the webhook drops with a 200 or a 4xx.
- Whether `TELNYX_PUBLIC_KEY` is a variable or a secret.
- The name of the renamed mode, if any.
- How "+N more" is worded.
