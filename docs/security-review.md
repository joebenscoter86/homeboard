# Security review before launch (2026-11-29)

Homeboard's code, docs and deploy config were reviewed before the repo went public. Two AI models did
it independently: Claude Opus 5.5 and Claude Fable 5.2. Neither saw the other's findings.

**Scope:**
- the Worker: Access, the same-origin guard, the device cookie and pairing, display and photo routes,
  email-in, ICS fetching, cron jobs, secrets, logs and alerts;
- the display and phone pages;
- the kiosk app and its JavaScript bridge;
- the committed deploy config;
- the frame-backup tool;
- CI and the hooks;
- dependencies;
- anything committed that would identify a household.

**Result:**
- Neither review found a Critical issue. No path was found by which someone without credentials
  reads a household's data, writes to its calendars, or runs code on the Worker or the frame.
- Four findings were rated Important by at least one model, and all four are fixed.
- Most Minor findings are fixed. The rest are accepted below, with the reason for each.

Severity below is the higher of the two models' ratings. "O" is Opus and "F" is Fable.

Joe reviewed and accepted the open Minor risks below (M15–M19, and what remains of N1, N3 and N4) for
launch, on 2026-11-29. He accepted N6, added later for texting a note, on 2026-11-29 too.

## Important (all fixed)

| # | Finding | Raised by | Fix |
|---|---|---|---|
| H1 | **Router advisory.** The web framework (Hono 4.13.13) had a published advisory: wildcard middleware could be skipped for some routes. Every auth check here is a wildcard middleware. Both models probed the routes, and neither found a working bypass. | F, O | Upgraded Hono. A test walks every guarded route and asserts it refuses an unauthenticated request, including with encoded line terminators. CI runs `npm audit`. |
| H2 | **Any app on the frame could reconfigure the kiosk.** The launcher activity was exported and read config extras, including the dashboard URL, which also decides which origin the bridge trusts. | F, O | Config moved to an ADB-only `ConfigActivity`, protected by `android.permission.DUMP`. The launcher reads no extras and no links. Checked on the frame: ADB can configure it, and another app is refused. |
| H3 | **Pairing was open to the internet.** Five global slots could be held open to block pairing, and a code started by anyone could be phished past a parent. | F, O | Pairing must be armed from the phone, which opens a 10-minute window for one frame. Pending requests show where they came from. Inside the window, the oldest unapproved request is evicted instead of refusing. |
| H4 | **The email-in address was the only real gate, and nothing made it unguessable.** Large mail providers publish DMARC `p=none`, so a forged allowed sender gets through. | O, F | The Worker generates a 128-bit address, with a "New address" button. Typed addresses aren't accepted. The setup guide says the address works like a password and must be the only route, with no catch-all. |

## Minor

| # | Finding | Raised by | Status |
|---|---|---|---|
| M1 | The phone and display pages could be framed (clickjacking) | O, F | Fixed: `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `no-referrer` |
| M2 | The display page's CSP covered only frames, objects and base | O, F | Fixed: a strict `default-src 'self'` CSP, checked in a real render |
| M3 | The kiosk allowed cleartext HTTP to any host | O, F | Fixed: cleartext only to `127.0.0.1`. The kiosk refuses to save another `http://` URL. |
| M4 | ICS feeds had no size, event or scheme limit | O, F | Fixed: https only (`webcal:` translated), a 5 MB cap and an occurrence cap. A failing feed fails only its own calendar. |
| M5 | A stolen device cookie could add events and heartbeats without limit | O, F | Fixed: per-device caps |
| M6 | The display's write routes had no Origin check | O | Fixed: the same-origin guard and strict JSON bodies |
| M7 | Declined and unanswered invitations reached the fridge | O | Fixed: declined invitations are dropped, unanswered ones show as Busy |
| M8 | Photos were cacheable for a year after being hidden or deleted | F | Fixed: `no-store` on the display route, a short cache on the phone route |
| M9 | The Access JWT algorithm wasn't pinned | F | Fixed: RS256 and `exp` required |
| M10 | The home's exact coordinates went to the weather service | O, F | Fixed: rounded to 2 decimals (about 1 km) |
| M11 | The Worker trusted any identity Access let through | O | Fixed: an optional `ACCESS_ALLOWED_EMAILS` allowlist |
| M12 | frame-backup printed device-supplied partition labels unescaped | F | Fixed: plain labels only |
| M13 | Dev-tool dependency advisories, and no audit in CI | O, F | Fixed: updated, with `npm audit` in CI |
| M14 | Safe Cloudflare settings were only in internal plans | O | Fixed: required steps in `docs/setup/cloudflare.md` |
| M15 | The bridge's origin check reads the WebView's current URL, which can briefly be the pending one | F | Accepted: it needed a foreign page loaded in the kiosk, and after H2 no other app can load one |
| M16 | The two-finger menu opens Android Settings with no PIN | F | Accepted: it needs physical access inside the home |
| M17 | The kiosk trusts user-installed CAs | O, F | Accepted by design: the frame needs new roots before 2028 without a `/system` write. Documented in `SECURITY.md`. |
| M18 | Photos uploaded from the phone are stored as uploaded, not re-encoded | O | Accepted for now: it needs a parent to upload a malicious image |
| M19 | Email-in doesn't verify an aligned DKIM signature itself | O | Accepted for now: after H4 the generated address is the gate, and the docs say so |

## Re-check of the fixes

Fable re-checked every fix, without having written any of them:
- all four Important findings are closed, and so are the Minor ones marked Fixed above;
- there is no new Critical or Important finding;
- its verdict was that the repo can go public.

It found five more Minor issues (N1 to N5). N6 was added later, for texting a note:

| # | Finding | Status |
|---|---|---|
| N1 | A hostile ICS feed could still stall a sync run by CPU | Partly fixed: a 300,000-step budget per feed, shared by its events, stops feeds that need many steps. Accepted for now: one pathological rule can still make a single step hang, which stalls that sync run with no alert. That needs a feed a parent subscribed to turning hostile. The planned fix is an alert when a sync run never finishes. |
| N2 | Two lines in `_headers` were silently ignored | Fixed |
| N3 | Inside an armed pairing window, a flood of starts could evict the frame's code | The window check now runs in the same statement as the insert. Accepted: a flood from many addresses can still force a retry during the 10-minute window. No data is exposed, and the setup guide's rate-limit rule narrows it. |
| N4 | A very old, very frequent recurring event can stop short of today | Partly fixed: each event gets 20,000 steps (a daily event from about 54 years back), and a cut is logged. Accepted: it isn't shown on the phone page yet. |
| N5 | The setup guide listed six migrations, not seven | Fixed |
| N6 | A spoofed caller ID can post a note as an allowed sender | Accepted by the owner on 2026-11-29: texts in through `POST /api/sms/telnyx` are checked by signature, recipient and sender list, but a caller ID can be faked. The worst case is a fake sticky note: no data is read, nothing else is written, and the 140-character cap and 30 notes per sender per hour bound it. It's the same class as M19. |

## Not covered

- **The frame's WebView 106 can't be updated** without a `/system` write, which this project doesn't
  do. It carries public browser bugs, so the guards above keep untrusted content out of it.
- **Live checks** were run against one deployment on launch day:
  - the display page sends the strict CSP and anti-framing headers;
  - the phone page and API redirect to Access, including a cross-site write;
  - every display API answers 401 without the device cookie, including with an encoded newline;
  - pairing answers 403 until it's armed;
  - the Worker answers only on its custom domain.

  On the frame, the page rendered under the new CSP. The only things blocked were Cloudflare's
  injected analytics beacon and a missing favicon. Email-in was off on that deployment, so the
  sender check wasn't tried live. Each new deployment should repeat these checks, using the setup
  guide's checklist.
