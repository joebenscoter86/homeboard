# Homeboard: Product Requirements (v2)

**Status:** Draft v2, for Joe and the household to review · **Date:** 2026-10-22 · **Owner:** Joe
**Decision log:**
- v1 recommended an off-the-shelf tablet.
- **v2 (2026-10-22, Joe):** go the full-hack route instead. **A ~$60 Android photo frame, rooted and
  turned into the family calendar.** Side goal: a launch video about the build.
- The tablet stays in this document as the fallback and as the "easy way" for anyone who doesn't want
  to hack a frame (§5).
- **v2.2 (2026-10-22):** implementation plans written (`docs/superpowers/plans/`). Planning surfaced
  three corrections, now folded in: the root caveat with ordered dark strategies (§4.3), email-in
  trust (§7.3), and the sharing label "See event details" (§7.2).
- **v2.1 (2026-10-22, Joe):** **open-source** the Homeboard repo and frame notes, so a reader's AI
  can be pointed at them (§18).
- **v2.3 (2026-11-29, Joe):**
  - Launch before the soaks. Plan 02 Tasks 10–11 run after launch, and the README reports the soak
    as in progress.
  - The planning docs are published scrubbed, from a fresh history (option (c), §18.2).
  - The fresh-session deploy test (plan 03 Task 8) runs after launch.

**Name:** "Homeboard" is a working name. Rename it freely.
**Location:** `docs/PRD.md`, in its own repo (private on GitHub until launch, §18).
**Evidence:** every hardware, price and API claim below comes from [`research/`](research/), checked on
2026-10-21/22. Reports 06 and 07 cover the frame route. Prices and Amazon listings change, so re-check
before buying.

---

## 0. The short answer

**Yes, the photo-frame hack works, and it's a well-trodden path as of this month.** Wes Bos published
an MIT-licensed repo and video on 2026-10-09 ("Jailbreaking a $50 photo frame", about 224k views). It
has **74 community builds** and a device index of tested frames. Joe's version builds on it and goes
further.

**The plan:**
1. Buy a **~$60 10" Frameo-style frame**: Runxion (Amazon B0FSZ86HTM) or Akimart ZN-DP1002 (B083SH697H).
2. **Before it ever touches Wi-Fi,** check which circuit board is inside. Keep it only if it's the
   **SSA RK3326 / Android 8.1** board; return anything else. Same listing, different boards: it's a
   lottery.
3. Over a USB cable from the Mac, with Claude Code driving:
   - back up the firmware;
   - install a full-screen kiosk app, a fork of Wes's "Home HQ";
   - make it the Home screen;
   - switch off the vendor's apps.

   **None of these steps write to the frame's permanent system storage, and all of them can be
   undone.**
4. The kiosk loads Homeboard, a web app on Cloudflare that syncs the family's Google Calendars. That
   part is unchanged from v1.
5. Stick it on the fridge with rubber-coated magnets and run one USB cable.

| | Frame build | v1 tablet build | Skylight Calendar 2 |
|---|---|---|---|
| Up front | **~$60 frame + ~$60 kit ≈ $120** | ~$250–300 | $300 |
| Per year | **$0** | $0 | $79 (Plus) |
| Sync speed | ~2 min | ~2 min | ~hourly (top complaint) |
| Battery to swell | **None** (the frame has no battery) | Needs a charge cap | — |
| Hackability / wow | **High** | Low | — |

**What's different from Wes's build:**
- Wes's dashboard uses **mock data**: no calendar sync, "add event" only changes memory, and the photos
  are placeholders. Homeboard is the real thing: live two-way Google Calendar, real family photos,
  running 24/7 on a real fridge.
- It adds the board check, the security findings that surfaced after his video, fridge mounting and
  hardening for 24/7 use.

**Effort with Claude Code:**
- Hack night: 1 evening.
- Kiosk additions: 1 evening.
- Calendar MVP: 1–2 weekends.
- Mount and soak test: 1 week of mostly waiting.

---

## 1. Overview

The household wants a small calendar in the kitchen that shows the family's events. Today the week's plan
lives in two phones and two heads. "What's going on this week?" gets asked out loud, and things get
missed.

Homeboard is a **glanceable, always-on family screen** stuck to the fridge. It shows:
- what's happening today and the next couple of days, color-coded by person;
- the weather;
- family photos when nobody is looking.

It wakes up when someone walks into the kitchen. It mirrors the Google Calendars the family already
uses, so nobody learns a new app. The screen itself is a $60 photo frame that Joe took over.

**Principles** (when in doubt, these win):

1. **Google Calendar stays the source of truth.** Joe and the other parent keep adding events on their phones.
   The fridge reflects changes within about 2 minutes and can add simple events itself.
2. **The frame is a dumb, replaceable screen; the logic is code.** The frame only runs a kiosk that
   shows one web page. Everything else is a Cloudflare deploy. If the frame dies, flash the next one
   from the same notes, or fall back to a tablet (§5). Nothing changes server-side.
3. **Nothing expires and nothing needs babysitting.** No login tokens that die every 7 days, no home
   server, no subscription.
4. **The frame is untrusted.** It's an unpatched Android 8.1 device with root. It never holds a
   Google login, it lives on an isolated network, and it can only show what the server sends it.
5. **Calm, not busy.** Big type, few things, dark at night. Photos never hide the schedule.
6. **Private by default.** Guests stand at the fridge. Private events show as "Busy"; bills never show
   amounts.

---

## 2. Goals, non-goals, anti-goals

**Goals (v1)**
- G1. One shared, glanceable picture of today and the next couple of days.
- G2. A phone edit shows on the fridge within 2 minutes.
- G3. Runs unattended: survives power cuts and Wi-Fi blips, goes dark at night, wakes on approach,
  and alerts Joe if it goes stale.
- G4. Family photos as an ambient screensaver, added from a phone without a new app.
- G5. Add a simple event from the fridge itself.
- G6. About $120 all-in, with no subscription.
- G7. **The build is captured as it happens**, so the launch video has real footage and real numbers
  (§17).

**Non-goals (v1)**
- Replacing Google Calendar for planning. Edits and deletes stay on phones.
- A native phone app. Phones use Google Calendar plus one small web page.
- Voice assistant, news, recipes, "fridge contents" AI, location tracking.
- A product for other families. No hosted multi-family service, ever, in this project. **The code is
  open source** (Joe, v2.1): another household can deploy **its own copy** to its own Cloudflare and
  Google accounts. One household per deploy, nothing hosted for them. Details in §18.
- Writing to the frame's `/system` partition or flashing firmware. The optional WebView upgrade is
  explicitly deferred.

**Anti-goals** (it fails if any of these happen, even if it technically works)
- **Great on camera, flaky at home.** The video shows it working; a week later the family stares at a
  black screen. The 7-day soak test (§14) exists to prevent this.
- **A frame that phones home.** Some boards ship with vendor apps that accept root commands from a
  server, so those boards are returned or neutralized before going online (§4).
- **It becomes a chore** of monthly re-flashing, USB cables and token fixes.
- **It lags the phone by hours**, Skylight's #1 complaint.
- **It glows in the dark kitchen at 2 a.m.**
- **It leaks private stuff to guests.**
- **A kid or guest deletes events from the fridge.** There are no deletes on the fridge in v1.

---

## 3. Moments it's designed for

- **7:05 a.m.** The other parent walks in. The frame's motion sensor sees them and the screen brightens: today's
  three things, Joe's late meeting, rain after 3.
- **2:40 p.m., at work.** Joe adds "Dentist Thu 3pm" on his phone, and it's on the fridge by dinner.
- **Evening.** Nobody's looking, so it fades into family photos. A slim strip keeps the time and the
  next event.
- **Grandma emails photos** to the fridge's address (allowlisted). They're in tonight's slideshow.
- **Sunday:** "What's next week?" Tap **Week**.
- **Phase 3:** a school flyer is forwarded or photographed. The fridge shows "3 events found:
  approve?", and one tap adds them.
- **10:30 p.m.** The backlight goes to zero. The Wi-Fi stays connected, so morning just works.

---

## 4. Hardware: the hacked photo frame

### 4.1 Which frame (and the board lottery)

**Buy:** a **Runxion 10.1" Frameo frame** ([B0FSZ86HTM](https://www.amazon.com/dp/B0FSZ86HTM), $59.99,
1.2 lb) or an **Akimart ZN-DP1002** ([B083SH697H](https://www.amazon.com/dp/B083SH697H), $69.99). My
call: **order one of each.** Keep whichever has the right board and return the other, or keep both if
both pass (a spare, or a second room). It costs nothing if returned within the window, and it doubles
the odds of getting the good board.

The Akimart is the main pick and the Runxion the backup. The one recorded Runxion RK3326 shipped
WebView 61, and the same listing has also shipped the RK3126 board, so expect it to fail the check
below. The Akimart's US listing is itself unverified: the same model name has shipped RK3126 boards.

**The board you want:** "SSA RK3326" running Android 8.1 **with WebView 106 already on it**. This is
the most-confirmed 10" frame in the device index; the kiosk runs as Home on Akimart, Dxmart, AMABOO
and a US moonka with no flash writes. The WebView depends on the firmware, not the board.

| Spec | Value |
|---|---|
| Android / browser engine | 8.1 / **WebView 106** (stock on `SSA_Frame_20260420`, but **61** on `SSA_Frame_20250928`; the check below tells them apart) |
| Screen | 1280×800 IPS touch, 160 dpi |
| Memory | 1 GB RAM |
| Sensors | **PIR motion sensor** (present, unused by the stock kiosk) |
| Power | USB-C 5 V, **no battery** |
| Certificates | Trusts Let's Encrypt (Android ≥ 7.1.1) and Cloudflare's current chain |

**The check, in the return window, with no writes to the frame:**
1. In first-run setup, **skip Wi-Fi.**
2. Frameo Settings → About → Beta Program → **ADB Access** on.
3. Connect a **USB-A → USB-C data cable** (C-to-C from a Mac gives nothing), then run
   `adb devices -l` and accept the prompt.
4. Run these, all read-only and all offline:
   - `adb shell getprop ro.build.fingerprint`
   - `adb shell dumpsys webviewupdate | grep -i "current webview package"`
   - `adb shell ls /system/bin/iotv`
5. Decide:
   - **Keep only if all three pass:** the fingerprint starts `rockchip/rk3326_go/rk3326_go:8.1.0/`
     (firmware `SSA_Frame_...`), the WebView is **106 or newer**, and `ls` says "No such file".
   - **Return:** anything showing `rk312x:6.0.1`, or a unit where `/system/bin/iotv` exists. That's an
     Android 6 board with a hidden root agent that keeps a connection to a vendor cloud server.
   - **Return:** a WebView older than 106, even on the right board. The fingerprint alone doesn't catch
     this: Akimart build `OC/085013` has 106, and Runxion build `OC/101841` has 61. The app is built
     for Chrome 106, and getting there from 61 means a WebView swap in `/system`, which v1 doesn't do.
     A swap is Joe's call to opt into, never a default step.

**Avoid:** the Humblestead listing from Wes's video (B0GHR65YYX). It now often ships a board whose
vendor app runs root shell commands sent from the vendor's server.

### 4.2 The hack path (what "jailbreak" means here)

The "jailbreak" on this board is short:
- Frameo's own ADB switch plus the root shell (`su`) the board already ships with;
- a kiosk app made the Home screen;
- the vendor apps switched off.

Phases 0–8 write nothing to flash, boot or `/system`, and every one of them can be undone over USB.
Commands come from Wes's repo docs ([research/06 §2](research/06-frame-hack.md)). **Claude Code reads
the repo's "For agents" section first and asks Joe before every write.**

| # | Phase | What happens | Risk |
|---|---|---|---|
| 0 | Prep | `brew install android-platform-tools`, a USB-A→C data cable (plus a C→A adapter on a USB-C Mac), JDK 17 and Android build-tools 34 for the kiosk | None |
| 1 | Identify | The board check (§4.1), offline | Read-only |
| 2 | **Back up** | A read-only `dd` of the firmware to the Mac in 64 MiB chunks, with SHA-256 checks (~3.4 GB, ~6 min). Kept private | Read-only |
| 3 | Kiosk | Build and `adb install` the Homeboard kiosk (§4.3), pointed at the Homeboard URL | Reversible |
| 4 | Way back | Turn on the kiosk's navigation service plus `WRITE_SECURE_SETTINGS`. **Check by hand** that the two-finger hold → Settings works | Reversible |
| 5 | Make it Home | `cmd package set-home-activity …`. Wait 30 s before any reboot | Reversible |
| 6 | Vendor apps off | `pm disable-user` the Frameo app (`net.frameo.frame`) and both updaters (`com.adups.fota`, `android.rockchip.update.service`). **Wait until `package-restrictions.xml` shows `enabled="3"`, run `sync`, then reboot.** A quick reboot undid this on two units | Low; undo with `pm default-state` |
| 7 | Online | Join the **IoT/guest network** only now, after the updaters are off | None |
| 8 | Power-cut test | Unplug and replug: "Setting the clock…", then the dashboard | None |
| 9 | *Deferred:* WebView 138 | Replaces `/system/app/webview` as root. The only risky step (writes `/system`), and unnecessary since 106 is enough | **High** |

**The repo's rules, adopted as ours:**
1. Ask before every write.
2. No writes before a verified backup.
3. Read every write back; don't trust "OKAY".
4. Stop at the first mismatch.
5. One change at a time, with its undo written down first.
6. Pin downloads by SHA-256.
7. Keep firmware dumps private.
8. Write notes as you go (`docs/frame-notes/<board>.md`, written to be published; see §18.2).
9. **Prove the way back before you close the way in.**

### 4.3 The kiosk: a fork of Wes's Home HQ, with two additions

**Base:** Wes's `com.wesbos.homehq` (MIT, a small Java app with no Gradle). It already does a lot:
- it runs full screen and boots as Home;
- the URL survives reboots;
- it retries every 5 s, and immediately when Wi-Fi or the clock changes;
- it waits for the clock instead of bypassing certificate errors;
- a two-finger hold opens a menu (Settings, Wi-Fi, Reload);
- it trusts user-installed CAs.

Fork it into the Homeboard repo (`kiosk/`), keeping the MIT notice and crediting Wes. **Do not use
Fully Kiosk on frames:** version 1.58.1 disabled ADB and bricked some frames, and recovery needed
soldering.

**What we add** (small, well-scoped Android work Claude can do; also a good on-camera beat):
1. **A brightness bridge.** A JavaScript interface so the page can set the backlight: full during
   the day, low in the evening, **zero at night**.
   - This board **drops Wi-Fi if the screen actually sleeps**, so "off" must mean "backlight 0, screen
     on".
   - Android's brightness APIs stop at the panel's *minimum*, which still glows on an IPS backlight.
     True zero means writing the backlight's `/sys/class/backlight/...` value **as root**.
   - Unmerged PR #198 in Wes's repo adds a bridge to start from.
2. **Walk-up wake from the frame's PIR motion sensor.** Read the sensor and pass presence events to
   the page. At night presence turns the backlight to dim for 60 s; by day it leaves photo mode.
   - The sensor is most likely a GPIO or `/dev/input` node that an ordinary app can't open, so this
     is also expected to need root.
   - **First spike task:** find how the sensor is exposed on this board. If it can't be read, fall
     back to touch-to-wake.
   - **Root at runtime** (my call): a **fixed-command root helper** inside the kiosk.
     - It does exactly two things: write one validated, clamped integer (0–255) to the backlight
       node, and read the PIR node.
     - The page passes a number and receives events; it **never sends commands or strings to run**.
     - This is the opposite of the vendor backdoors in §4.1: no remote input reaches `su`, and
       nothing is listening on the network.
     - **Caveat (found while planning, 2026-10-22):** this board's `su` looks like Android's stock
       one, which only lets the shell and root use it. **The kiosk app may not be able to use root
       at all.** So "dark at night" is a list of strategies tried in order. The discovery spike
       (plan 02 Tasks 5–6) picks the first that works:
       1. root backlight 0;
       2. Android brightness 0, if this panel goes truly dark;
       3. **screen sleep with a scheduled wake.** No root needed. The board's Wi-Fi drop on sleep
          recovers within seconds of waking, so this needs a fast reconnect;
       4. a one-line `/system` init script. This breaks the v1 "no `/system` writes" rule, so it's
          **Joe's explicit call**;
       5. minimum brightness plus a black page. This fails the "no glow" anti-goal, so it's **Joe's
          explicit call**.

       PIR may likewise turn out readable without root, for example as a key event.
3. **Health fields:** SoC temperature, free memory and uptime, sent with the page's heartbeat. One
   frame in the repo hit 75 °C and hung, and a fridge is a warm place.
4. **Restart guarantees:**
   - If the renderer is killed for lack of memory, the whole app goes down on these devices, so the
     kiosk must come back by itself. As Home, Android relaunches it; verify this.
   - Whitelist the kiosk if `ro.config.low_ram=true`.

### 4.4 Plain-English glossary

| Term | What it is | Used here? |
|---|---|---|
| **ADB** | A Mac command-line tool that talks to Android over USB: install apps, change settings, run commands | **Yes**, the main tool |
| **Root / `su`** | Admin rights on Android. This board ships with them | **Yes**, for the backup and the kiosk's fixed-command helper (backlight and motion sensor) |
| **Kiosk app** | An app that shows one web page full screen and can't be exited | **Yes**, our fork of Home HQ |
| **Launcher / Home app** | The app Android shows after boot and on the Home button | **Yes**, the kiosk becomes it |
| **Disable a package** | Switch off a system app without deleting it (reversible) | **Yes**, Frameo and the updaters |
| **Firmware backup (`dd`)** | A byte-for-byte copy of the device's storage | **Yes**, before any change |
| **WebView** | Android's built-in browser engine that the kiosk uses | 106 or newer as shipped, or the frame goes back (§4.1). Upgrade deferred |
| **Flashing / custom ROM** | Replacing system partitions | **No** |

---

## 5. Fallback and alternatives

- **Fallback: a v1 tablet** (Samsung Galaxy Tab A11+ with a charge cap and Fully Kiosk, ~$250–300).
  Use it if both frames turn out to have the wrong board, if the frame can't pass the 7-day soak test,
  or if the household wants a bigger, sharper screen. The web app is the same, apart from the kiosk-specific
  brightness and motion features. Details are in the v1 sections of the research notes
  ([research/01](research/01-tablets.md), [05](research/05-fridge-install.md)). It is also the
  **"easy way"** for anyone who doesn't want to hack a frame.
- **Other frames:**
  - The VESWWE DP100/DP101 runs Android 10 and comes already rooted, but has no US listing.
  - The Dragon Touch Classic10 Charm is Android 6, and its only way in is an unauthenticated root
    shell over Wi-Fi. No.
  - The Joyhong C-2 has the best specs (Android 10, 2 GB), but no US listing and a barrel-jack power
    connector.
- **Hacking the Skylight itself:** Wes's repo documents a Skylight 15" with ADB and `su` on one
  firmware. It's a bigger "wow", but costs $300 and isn't what the household asked for. Parked.
- **E-ink second screen (TRMNL etc.):** still a good Phase 4 add-on for a cordless spot
  ([research/02](research/02-eink-and-diy-displays.md)).
- Ruled out (v1): Raspberry Pi kiosks, ESP32 LCDs, Echo Show and Nest Hub.

---

## 6. Physical install (frame edition)

1. **Test the fridge first.** Many stainless doors aren't magnetic; the sides often are. Hold a magnet
   on the exact spot. If nothing sticks, use thin adhesive steel plates (Kenu, ~$6 per 2-pack) or
   Command picture-hanging strips ([research/05](research/05-fridge-install.md)).
2. **Magnets on the frame's back.**
   - On a vertical surface magnets hold by friction, which is only about 15–25% of their rated pull.
     At 1.2 lb, aim for **20+ lb total rated pull**.
   - Use 4 **rubber-coated N52 disc magnets** (K&J DC6TP-N52, ~$6.44 each), stuck on with VHB tape
     near the corners. They grip, don't scratch, and leave a ~6 mm air gap.
   - **Keep vents and the PIR window clear.** Check the back for vents before gluing anything; the
     frame must not seal flat against the fridge.
   - Optional: a small printed ledge under the bottom edge for peace of mind.
3. **Pick a cool spot.** Fridge sides carry warm condenser pipes (up to ~40 °C). The **door front** is
   usually coolest. The soak test logs SoC temperature (§4.3), so this gets measured, not guessed.
4. **Power.**
   - **USB-C 5 V in.** The frame's supplied cable is power-only. Use a **5 V / 2 A USB-A charger** plus
     a **10 ft USB-A → USB-C cable**. A USB-C PD charger with a C-to-C cable may not power it (the
     frame may lack the needed resistors; unverified).
   - Run the cable over the top and down the back corner in a paintable cord cover (~$16). On a door
     mount, leave a slack loop at the hinge.
   - Not on the fridge's own outlet: use the cabinet-above or counter outlet.
   - **No battery means no swelling risk,** and a power cut just reboots it into Homeboard.
5. **Screen.** Glossy glass is fine; wipe wet fingers first.
6. **Kitchen-table option** (the household's literal ask): the frame's own stand works on the counter.
   Nothing else changes.

**Kit (excluding the frame):**

| Item | Price |
|---|---|
| 4 magnets | $26 |
| VHB tape | $8 |
| 5 V USB-A charger | $10 |
| 10 ft USB-A→C cable | $8 |
| Cord cover | $16 |
| USB-A→C data cable + C→A adapter for ADB | $12 |
| **Total** | **≈ $80** (fewer if the drawer has spares) |

Add steel plates ($12) if the door isn't magnetic. **Realistic all-in: $60 frame + $60–80 kit.**

---

## 7. Software architecture

### 7.1 Shape

```
 Phones (unchanged)                         Cloudflare (Joe's account)
 ┌──────────────────┐   share calendars     ┌──────────────────────────────────────────┐
 │ Google Calendar  │──────────────────────▶│ Google service account (read; write only │
 │ app (the family) │                       │ to the Family calendar)                  │
 └──────────────────┘                       │            │ every 1–2 min               │
 ┌──────────────────┐  generated address    │            ▼                             │
 │ Mail "Share"     │──Email Routing──────▶ │  Worker (Hono, TypeScript)  ── cron ──▶  │
 └──────────────────┘                       │   D1: events cache, people, calendars,   │
 ┌──────────────────┐  /app (Cloudflare     │       notes, photos, devices, proposals  │
 │ Phone web page   │──Access, Google login)│   R2: photos (pre-resized to 1280×800)   │
 └──────────────────┘                       │   Open-Meteo weather (cached)            │
                                            │   Claude (Phase 3: capture → proposals)  │
                                            └──────────────┬───────────────────────────┘
                                   /display (device token) │ polls 60s, heartbeat + temp
                              ┌────────────────────────────▼──────────────┐
                              │ $60 frame · Homeboard kiosk (Home HQ fork)│
                              │  WebView 106 · brightness + PIR bridge    │
                              │  IoT Wi-Fi only · no Google login on it   │
                              └───────────────────────────────────────────┘
```

**Why this shape:**
- It's Joe's usual stack (Workers, D1, R2, Access, crons).
- Wes's dashboard also deploys to Cloudflare Workers.
- The frame only needs outbound HTTPS to one hostname.

### 7.2 Google Calendar access: a service account, not OAuth (unchanged from v1)

- **Setup:**
  - Create one Google Cloud project **on Joe's @gmail account**, not a Workspace domain, with one
    **service account**: a robot Google identity with its own email address.
  - Joe and the other parent share their calendars with that email the way they'd share with a person.
  - The JSON key lives only as a Worker secret, and the Worker signs JWTs with WebCrypto.
  - Docs confirm this works for consumer @gmail calendars with no consent screen and no verification
    ([research/03 §A3](research/03-software-and-google-apis.md)).
- **Why not "Sign in with Google":**
  - Personal OAuth apps in "Testing" issue refresh tokens that expire every 7 days.
  - Publishing unverified avoids that, but tokens can still die silently.
  - OAuth is the fallback only if Phase 0 fails.
- **Least privilege:**
  - Personal calendars are shared **"See event details"** (read-only, ACL role `reader`). Google
    documents that private events reach a reader with their details hidden, so they show as
    "Busy".
  - A new **"Family"** calendar (owned by Joe, shared with the other parent) is shared **"Make changes to
    events"**. Everything added from the fridge goes there.
  - Who an event is for goes in `extendedProperties.private`.
- **Calendar inventory comes first (Phase 0).** List every calendar each person actually adds to.
  - **iPhone:** Apple Calendar often defaults to iCloud, which a Google service account can't read.
    Switch the default once: Settings → Apps → Calendar → Default Calendar → the Google calendar.
  - **Workspace calendars** follow their domain's sharing policy.
  - **Employer calendars** are out unless the employer's own settings allow sharing. Never work around
    them.
  - **Existing shared calendar:** if one is already in use, test sharing it. If that fails, read it
    via its secret ICS address.
- **Display mode per calendar:** `full`, `busy` or `hidden`. Defaults: personal `full`, work-related
  `busy`, Bills `full` (names only). Events marked Private should arrive as "busy" through read-only
  sharing; **verify in Phase 0.**
- **Limits:** service accounts can't invite attendees, and events show the robot as their creator.
  Store calendar IDs in config.
- **Sync:** a cron every 1–2 min runs `events.list(singleEvents=true, timeMin=now−1d,
  timeMax=now+60d)` per calendar and upserts into D1 (~3–6k requests/day against a 1M/day quota).
  Move to `syncToken` or push channels only if needed.
- **Extra read-only ICS feeds** (school, sports, holidays) go through the same sync.

### 7.3 Photos: they come to us, because we can't read Google Photos (unchanged)

- **Why push:** since 2025-03-31 the Google Photos API can't read existing or shared albums
  ([research/03 §B](research/03-software-and-google-apis.md)).
- **Inputs:**
  1. **Email to the fridge:** Cloudflare Email Routing → Email Worker. Needs a domain on
     Cloudflare.
     - Email Routing rejects mail that fails both SPF and DKIM (or the sender's DMARC policy)
       before the Worker runs. **The Worker can't see auth results,** and a forged sender can slip
       through when the sender's domain has a weak DMARC policy.
     - So a photo is accepted only when sent to an **unguessable address**
       (`fridge-<random>@<domain>`, shared only with family) **from an allowlisted sender**. Images
       only.
     - Photos are resized by Cloudflare's Images binding, which accepts HEIC and applies EXIF
       rotation. The free allowance is 5,000 transformations a month.
  2. **Upload page** `/app/photos` (phones, behind Cloudflare Access): multi-select, **resized in the
     browser** before upload.
  3. *Optional:* an iCloud Shared Album feed (undocumented and may break).
- **Server-side resize is mandatory for the frame.** It has 1 GB of RAM. A 12 MP photo decodes to
  ~49 MB; a 1280×800 one to ~4 MB.
  - Store a **1280×800 (or the panel's exact size), baseline JPEG, EXIF rotation baked in**. The frame's
    WebView handles EXIF rotation, but don't rely on it.
  - Email-in photos arrive full size, so the Worker needs an image-transform step. Builder's call:
    Cloudflare Images transformations (verify HEIC input support and the free quota) or a cheap
    alternative. Fallback: accept JPEG/PNG only and auto-reply "please send as JPEG" for HEIC.

### 7.4 Display app (built for the frame)

- **Targets:** 1280×800 landscape, 160 dpi, **WebView 106**, 1 GB RAM.
  - Build JS to `chrome106` and CSS conservatively; Wes uses a `chrome61` CSS target.
  - **Don't use:** `oklch()`, `color-mix()`, CSS nesting, `:has()`, 8-digit hex colors.
  - Grid, flex `gap`, custom properties and ES2022 are fine.
  - If a future frame is stuck on an older WebView (Android 6), follow the legacy rules in
    [research/07](research/07-old-webview-and-tls.md): a Chrome 44 floor and
    `@vitejs/plugin-legacy` with `renderModernChunks: false`, or server-rendered HTML.
- **Framework:**
  - Builder's call between React (Joe's usual; ~60 KB) and **Preact** (~5 KB with the same JSX;
    recommended for 1 GB RAM).
  - Served as static assets by the same Worker. TypeScript strict.
- **Data:**
  - `GET /api/display/state` every **30 s**, using a chained `setTimeout` and an ETag/304 response
    (requests are free at this volume).
  - One JSON payload: agenda, weather, notes, photo playlist, config, server time.
  - The phone page has a **"Sync now"** button that runs the calendar sync immediately. That brings
    the worst case for a phone edit down to about 30–60 s.
  - Honest timing for filming: a phone edit lands on the fridge in roughly 30 s to 2 min. Film the
    split-screen shot with a cut. Instant push (Google push channels) stays deferred.
- **Self-healing:**
  - Retry fetches with backoff.
  - Watchdog: reload if there's been no good poll for 10 min.
  - A nightly 3 a.m. full reload.
  - `index.html` served `no-cache`.
  - **No endless animations:** one animated SVG icon used ~1.8 cores on a frame.
- **Slideshow:** two `<img>` elements crossfading on `opacity`. No canvas.
- **Burn-in:** shift static elements by a few pixels every minute, and use a dark night page.
- **Offline:** the last state and photos are cached (Cache API). If the data is older than 10 min,
  show an amber "Updated 14 min ago". Never blank.
- **Kiosk bridge:**
  - Feature-detect `window.Homeboard` (brightness, presence events, health).
  - The page owns the schedule: day brightness, evening dim, night 0, wake on presence.
  - Without the bridge (in a desktop browser, or on the tablet fallback), the same page just goes dark
    at night.
- **Idle:** return to Home after 2 min; photo mode after 5 min without presence or touch.

### 7.5 Security and privacy

**The frame is treated as hostile hardware.**
- It holds **only a revocable device secret**, never Google credentials.
  - Pair once: `/pair` shows a code on the frame, Joe approves it on his phone, and the frame gets a
    long-lived cookie.
  - Revoke it from the phone page.
- **Network:**
  - **IoT/guest SSID only**, isolated from laptops and phones.
  - At the router, block known vendor hosts (e.g. `imsconnect.efercro.com:7806`).
  - The frame needs nothing but HTTPS to the Homeboard hostname (plus NTP).
- **ADB:**
  - **USB only.** Never leave `adb tcpip` (ADB over Wi-Fi) on.
  - Day-to-day updates are web deploys; the kiosk itself rarely changes.
- **Certificates:**
  - The SSA board trusts Let's Encrypt and Cloudflare's current chain.
  - Cloudflare's chain reaches Android 8.1 through a **GlobalSign cross-signature that expires
    2028-01-28** ([research/07 §3](research/07-old-webview-and-tls.md)).
  - **Before then**, install current Google Trust Services and ISRG roots on the frame. Preferred:
    drop them into the user-CA directory as root; the kiosk already trusts user CAs, and this avoids
    a `/system` write. Fallback: Cloudflare Advanced Certificate Manager with a pinned CA.
  - Put a reminder on the Bills calendar for **Dec 2027**.
  - Serve everything the frame loads, photos included, from the Cloudflare hostname.
- **Phone page `/app`:** Cloudflare Access, allowing only the household's Google accounts.
- **Email-in:** an unguessable recipient address plus a sender allowlist, images only, size cap
  (Email Routing's own SPF/DKIM/DMARC checks run first, §7.3).
- **On screen:** private events show as "Busy", no bill amounts, no email bodies.
- **Firmware dumps:** private, never committed.

### 7.6 Health and "nothing to babysit"

- **Heartbeat:** every poll records last-seen, app version, **SoC temperature, free memory and
  uptime** (from the kiosk bridge).
- **Alerts:** a cron notifies Joe once per incident when the conditions below hold. Use **ntfy.sh**;
  email via Cloudflare's send-email binding is the alternative.
  - there's no heartbeat for more than 30 min while the family is awake;
  - sync has been failing for more than 15 min;
  - the SoC has been above 70 °C for 10 min.
- **Self-healing:** the kiosk boots as Home and retries until Wi-Fi and the clock are ready; the page
  reloads nightly and on watchdog.
- **Visible staleness:** the "Updated N min ago" stamp.
- **Cost:** Homeboard is tested on **Workers Paid** ($5/mo), where Free-plan CPU limits don't apply.

### 7.7 Data model (sketch; refine in the plan)

- `people` (id, name, initial, color, sort)
- `calendars` (google_id, person_id nullable, kind: events | bills | readonly_ics, writable,
  display_mode: full | busy | hidden)
- `events` (calendar_id, google_event_id, start, end, all_day, title, location, is_private, people[],
  updated_at)
- `photos` (id, r2_key, source: email | upload | icloud, sender, taken_at, added_at, hidden)
- `notes` (id, text, author, created_at, expires_at, done_at, done_by)
- `devices` (id, name, token_hash, last_seen, app_version, kiosk_version, soc_temp_c, free_mem_mb,
  uptime_s, revoked_at)
- `bill_status` (event_instance_id, paid_at), used in Phase 2
- `proposals` (id, source, raw_ref, extracted_json, status), used in Phase 3
- `settings` (lat/lon, timezone `America/Los_Angeles`, idle timings, brightness schedule)

---

## 8. MVP (v1): the calendar the household asked for

| # | Feature | Acceptance criteria |
|---|---|---|
| F1 | **Home screen** | A large clock, the date, current weather plus today's high and low, and **Today + next 2 days** (3 columns fit 1280×800 at readable sizes). All-day events on top; "now/next" highlighted. Event titles ≥ 22px CSS at 160 dpi, readable from ~6 ft. |
| F2 | **People and colors** | Each calendar maps to a person (Joe, the other parent, Family, plus any kids) and display mode. Every event shows the person's color and initial. Person chips filter. |
| F3 | **Week and Month views** | Week has 7 columns. Month is a grid; tap a day to open it. Each view returns Home after 2 min idle. |
| F4 | **Freshness** | A phone edit appears in ≤ 2 min (p95). The stamp turns amber after 10 min stale. |
| F5 | **Add from the fridge** | "+" opens a sheet: a title typed on the frame's on-screen keyboard (verify Gboard is present and works in the kiosk), day chips, all-day or a time, who chips. Writes to the Family calendar and shows as pending until confirmed. **No edit or delete.** |
| F6 | **Photo mode** | After 5 min with no presence and no touch, full-screen photos crossfade every ~30 s. A bottom strip always shows **time, weather and the next 2 events**. Tap to return. |
| F7 | **Getting photos in** | Email to a generated secret address (allowlisted senders) plus the `/app/photos` upload. Photos are pre-resized server-side to 1280×800. New ones show first. Hide from the phone. |
| F8 | **Night and presence** (kiosk bridge) | Day brightness from 06:00, evening dim from 21:00, **backlight 0 from 22:30** with Wi-Fi still connected. The PIR wakes it: dim for 60 s at night, out of photo mode by day. Fallback without PIR: touch to wake. At night a tap on the dim clock opens the board (the notes and tomorrow) at the evening level, and a touch on it opens Home, until 2 min after the last touch. **No glow at 2 a.m.** |
| F9 | **Resilience** | Survives Wi-Fi loss (cached state with the stale stamp), power cuts (boots as Home and waits for the clock) and renderer crashes (the kiosk restarts itself). Nightly reload and watchdog. Heartbeat, temperature and sync alerts reach Joe (ntfy). **Passes the 7-day soak (§14).** |
| F10 | **Phone page** (`/app`) | Upload photos, post a fridge note, edit people, colors and calendar mapping, see device health (last seen, temperature, uptime). Behind Cloudflare Access. |
| F11 | **Fridge note** | A short note from a phone, sent by text message or the phone page, shows as a sticky note on the fridge board and Home. Anyone can check it off on Home or the phone page; a done note stays up, checked off, for a day. The adults delete notes from the phone page. |
| F12 | **Filming mode** (needed before hack night) | A switch on the phone page swaps the display to **camera-safe data**: a dedicated "Filming" Google calendar plus a sample photo set. It hides locations, photo senders and person names other than Joe's (and the other parent's, if they opt in). Data flows exactly as normal (sync, poll, add), so the shots are real, not mocked. A small "●" tells Joe it's on. Auto-off after 4 hours. |

---

## 9. After the MVP

**Phase 2: driven by what the household asks for after the test week**
- **Countdowns:** "Trip in 12 days", from `#countdown`-tagged events or the phone page.
- **Bills due** (§10).
- **Kitchen timers:** big, tap-to-start, auto-dismiss.
- **Shared grocery list:** only if they don't already use one; integrate or skip, but never silo.

**Phase 3: AI capture with approval** (the competitors' most-loved feature)
- **Inputs:** forward an email or a flyer photo to `events@`, or use the phone page.
- **Processing:** `.ics` files are parsed directly. Anything else goes to Claude (structured output:
  title, start/end, all-day, recurrence, location, who) and becomes a pending **proposal**.
- **Approval:** the fridge and phone show "3 events found: approve / edit / dismiss". Nothing is written
  without a tap.
- **Cost:** about $0.40/month at ~20 items, even on Claude Opus 5.5 ($4/$20 per M tokens).
- **Quick-add:** natural language on the "+" sheet uses the same extractor.

**Phase 4: maybe**
- Chores and stars (only if kids, free and simple).
- An e-ink second screen through a TRMNL-compatible PNG endpoint.
- A morning briefing card, voice add, iCloud album ingest.
- The WebView 138 upgrade, only if a feature truly needs it.

---

## 10. Bills (Joe's "maybe too much" question)

Not too much, if it stays tiny. **No competitor does bills,** so it's a real differentiator. Keep it to
"what's due this week", with no money on screen.

- **Phase 2:** a **"Bills" Google Calendar**, owned by Joe and shared read-only to the other parent and the
  service account.
  - Recurring all-day events: "Electric", "Mortgage", "Car insurance".
  - A **"Due this week"** card on Home.
  - Tapping "Paid" stores the paid state in D1; Google is never written to.
  - **No amounts.** A lock screen is not the place for private business, and a fridge is even more
    public.
- **Later: a bill source.** A budgeting app that already knows every recurring bill could expose a
  household-scoped, read-only feed of names and due dates. That is that app's decision, not
  Homeboard's.

---

## 11. Screens

Static mockups with sample data at the frame's **1280×800**. Source:
[`mockups/display.html`](mockups/display.html) (`?screen=home|add|photo`).

**Home:** Today + 2 days, with a person color on every event, and notes, countdown and bills on the
left.
![Home screen mockup](mockups/home.png)

**Add from the fridge:** chips wherever possible. It always saves to the Family calendar.
![Add event mockup](mockups/add.png)

**Photo mode:** the photo fills the screen, but the time, weather and next events stay.
![Photo mode mockup](mockups/photo.png)

**Design rules:**
- Dark-first, high contrast.
- Color means only "who".
- Touch targets ≥ 56px (the 10" panel is small and fingers may be wet).
- No animation except the photo crossfade.
- At most ~6 events per day column; "+N more" opens the day.

**Other screens** (not mocked up yet):
- **Week:** 7 columns.
- **Month:** a grid with dots.
- **Night:** backlight 0. When the PIR sees someone, a minimal dim clock plus tomorrow's first event.
- **Phone page:** Photos · Note · People & calendars · Device health (Proposals in Phase 3).

---

## 12. Success metrics

- **The household uses it:** two weeks after install, the other parent glances at it daily and stops
  asking "what's going on this week?" out loud. Ask them.
- **Fresh:** ≤ 2 min for 95% of phone edits (from sync logs).
- **Unattended:**
  - passes the 7-day soak with zero manual touches;
  - after that, ≤ 1 maintenance touch a month;
  - 30 straight days with no blank or frozen screen (from heartbeat history).
- **Cool:** SoC temperature stays under 65 °C on the fridge (from heartbeat history).
- **Cheap:** under $150 all-in, $0/month.
- **Captured:** the build is filmed as it happens, not re-enacted afterwards.

---

## 13. Risks and mitigations

| Risk | Mitigation |
|---|---|
| **Board lottery:** the listing ships an Android 6 board, one with the `iotv` backdoor, or the right board with WebView 61 | Order two listings; run the offline board check; return anything that fails it inside the window |
| **Bricking the frame** | Phases 0–8 never write flash or `/system`; verified backup first; prove the way back; skip the WebView upgrade. At $60, a dead frame is a cost, not a disaster |
| **Vendor backdoors or auto-updaters** | Board check, then disable the vendor apps *before* first Wi-Fi; IoT network; router blocks; no Google login on the device |
| **Wi-Fi drops while the screen sleeps** (known on this board) | Never sleep. Backlight 0 through the bridge instead |
| **Heat** (one frame hit 75 °C and hung) | Magnet standoff for airflow, a cool spot, temperature in the heartbeat with an alert, a static UI with no endless animations |
| **1 GB RAM / renderer crashes** | Preact, pre-resized photos, nightly reload and watchdog, a kiosk that restarts itself, check `low_ram` |
| **No clock battery** (wrong date at boot breaks HTTPS) | The kiosk waits for "Setting the clock…"; NTP to `time.google.com`. Verify in the power-cut test |
| **Certificate chain expiry (2028-01-28)** | Install current roots into the user-CA store before then; reminder on the calendar (§7.5) |
| **PIR can't be read on this board** | Spike it first; fallback is touch-to-wake. Brightness still works |
| **Unpatched Android 8.1** | Treat it as hostile: isolated network, one hostname, no credentials |
| **The kiosk app can't use the board's `su`** (stock-Android `su` serves only the shell) | The ordered dark strategies in §4.3; screen sleep with a scheduled wake needs no root. The two fallbacks that break a rule need Joe's explicit call |
| **The WebView renderer runs inside the app** (likely on this low-RAM 32-bit board), so a renderer crash kills the kiosk | The kiosk relaunches itself after any crash (plan 02 Task 9) |
| **The service account doesn't work on consumer Gmail as documented** | Phase 0 gate; fallback is an OAuth app published unverified, with re-consent alerts |
| **Events live in iCloud or work calendars** | The Phase 0 inventory; switch the iPhone's default calendar; `busy`/`hidden` modes |
| **Open-sourcing leaks family data** | Hygiene from the first commit (§18.2), gitleaks in pre-commit and CI, a full-history scan at the publish gate, Filming-mode demo data for screenshots |
| **Viewers brick frames following our notes** | `AGENTS.md` carries the board check and the rules, with stop-and-ask points; the README states the risk plainly and links Wes's device index for other boards |
| **Support burden after launch** | The README's support boundary: issues welcome, no promise |
| **Launch timing:** Wes's video is two weeks old | Credit him up front; Homeboard's story is the *family* result and what his demo didn't do |
| **Scope creep** | v1 is calendar + photos + night/presence. Everything else waits for the household's test week |

---

## 14. Build phases (rough; a detailed plan comes next)

Two tracks run in parallel. The **software doesn't wait for the hardware**, and the **hardware is
proven inside the Amazon return window**.

| Phase | Track | What | Done when |
|---|---|---|---|
| **0a. Order frames** (day 1) | Hardware | Runxion + Akimart, plus the cables and magnets | Ordered |
| **0b. Google spike** (1 evening) | Software | Calendar inventory and iPhone default fix. Cloud project + service account on @gmail. Read a personal calendar, write to Family, check Private shows as busy. Hello-world Worker. | The service account reads and writes on consumer Gmail; otherwise switch to the OAuth fallback |
| **1. MVP in a desktop browser** (while frames ship; 1–2 weekends) | Software | F1–F7 and F10–F12 in Chrome at a fixed **1280×800** viewport, with the JS target at `chrome106` and the CSS rules from §7.4 | Joe and the other parent can use it on a laptop |
| **2. Hack night** (filmed, Filming mode on) | Hardware | §4.1 board check, then §4.2 phases 0–8, with the stock Home HQ kiosk pointed at the Homeboard URL | Boots into Homeboard after a power cut; vendor apps stay disabled across reboots; backup verified |
| **3. Hardware soak, early** (starts the day after hack night) | Hardware | Hands-off on the counter for 5+ days **while still inside the return window**: uptime, temperature, free memory, Wi-Fi drops | No hangs, under 65 °C. If it fails, return it and switch boards or go to the fallback |
| **4. Kiosk fork** (1 evening, during the soak) | Both | Root helper (backlight + PIR), bridge, health fields, restart checks (F8, F9) | Backlight 0 with Wi-Fi up; walk-up wake works, or the touch fallback is decided |
| **5. Mount + 7-day soak** | Hardware | Fridge test, magnets, cable. Then 7 days hands-off with the full app | 7 days, zero touches, under 65 °C, no stale stretch longer than 10 min outside planned reloads. Launch was planned for after this; see the 2026-11-29 decision-log entry |
| **6. Publish gate** (before launch) | Both | §18.3 deliverables; a gitleaks scan of the **full history**; a **security pass on everything** by more than one AI model (plan 03 Task 7); the §18.4 fresh-session deploy test. Then flip the repo public at launch | A fresh AI session deploys a working copy from the public repo alone; the scan is clean; the security pass leaves no open serious finding |
| **7. The household's test week, then Phase 2** | — | Countdowns, bills, timers, list, chosen by what they ask for | — |
| **8. AI capture, e-ink, the rest** | — | §9 | — |

**Cut list, if a launch date forces it** (decided now, not under pressure):
1. Month view.
2. Countdown and bills cards (they're Phase 2 anyway).
3. The PIR, falling back to touch-to-wake.

Email-in photos (F7) were cut-list item 1. On 2026-10-23 Joe moved them into v1 scope, so they're
no longer cuttable.

**Never cut:** the board check, the backup, the 7-day soak, night backlight 0, Filming mode and the
multi-model security pass before the repo goes public.

**Repo layout** (a starting point):
- `worker/`: Hono API, cron, Email Worker
- `web/`: display + phone page
- `kiosk/`: the Home HQ fork
- `docs/`: this PRD, research, `frame-notes/<board>.md`, `setup/` (§18.3)
- root: `README.md`, `CLAUDE.md` (with `AGENTS.md` as a symlink to it), `LICENSE`, `SECURITY.md`

---

## 15. Open questions for Joe and the household

Ranked by how much each answer changes the build:

**New in v2 (answer before hack night):**
- **A. Public or private?** **Answered (Joe, 2026-10-22): open-source the repo and frame notes** so
  a reader's AI can be pointed at them. See §18.
- **B. Is there a target launch date?** For example, riding Wes's video, or before the holidays.
  Without one, the plan optimizes for low risk and launches after the 7-day soak. With one, the cut
  list in §14 applies. (Answered 2026-11-29: launch before the soaks; see the decision log.)
- **C. Who appears on camera?** Family members, kids, family photos? Filming mode (F12) keeps real data off
  screen either way; this sets which names it allows.

**From v1:**

0. **Where do your events actually live?** When the other parent adds an event on their phone, does it land in Google
   or iCloud? Are any of Joe's events on a Workspace domain? Is there already a shared
   calendar for joint plans? This can change the sync design (§7.2); the likely fix is a 30-second
   iPhone setting.
1. **Fridge door, fridge side, or kitchen table?** And does a magnet stick where you'd put it? Where's
   the nearest outlet that isn't the fridge's?
2. **Who's on the screen?** Just the two adults, or kids too (ages)? This sets the number of color
   lanes and decides whether chores ever matter.
3. *(Merged into C above.)*
4. **Where do family photos live today?** iCloud Shared Albums, Google Photos, or camera rolls? This
   decides whether the iCloud feed is worth it.
5. **A domain for the email addresses:** which domain is (or can be) on Cloudflare? Otherwise a new
   one is ~$10/yr. Email-in photos are in v1 scope (§14), so v1 needs this answered.
6. **Bills:** names and dates only (recommended), or amounts?
7. **Grocery list:** do you already use an app?
8. **The name.** "Homeboard" for now.

## 16. Calls I made (please check)

- **Hardware:**
  - Runxion or Akimart; **order both** and keep the right board.
  - **SSA RK3326 / Android 8.1 only.**
  - The WebView upgrade is deferred.
- **Kiosk:** **fork Wes's Home HQ** (MIT, credited) and add a brightness bridge, PIR wake and health
  fields. **No Fully Kiosk on frames.**
- **Night:** "off" means **backlight 0 with the screen awake**, because this board drops Wi-Fi when the
  screen sleeps.
- **Root at runtime, if the app can use `su` at all** (otherwise the ordered dark strategies in §4.3
  apply): a **fixed-command root helper** in the kiosk, limited to writing a clamped
  backlight value and reading the PIR. No command strings from the page, nothing listening on the
  network.
- **Filming mode (F12)** ships before hack night, so on-camera shots use real data flow with
  camera-safe content.
- **Open source (Joe's decision), shaped as follows** (§18):
  - MIT license.
  - Private while it's being built; **flipped public at launch**.
  - Hygiene from the first commit, so no history scrubbing.
  - One household per deploy.
  - gitleaks in pre-commit and CI.
  - `AGENTS.md` as the "start here" for viewers' AI.
  - A fresh-session deploy test as the publish gate.
  - Frame notes offered upstream to Wes's repo, only with Joe's OK.
- **Speed:** display poll every 30 s, plus "Sync now" on the phone page.
- **Order of work:** the software is built in a desktop browser at 1280×800 while the frames ship. The
  hardware gets an early soak inside the return window. The cut list is set in advance (§14).
- **Security:** the frame is untrusted. IoT network, USB-only ADB, no Google login, a device token
  only.
- **Backend:** Cloudflare (Workers + D1 + R2 + Access), Joe's existing stack.
- **Google:** a **service account** with personal calendars **read-only** and only a new **Family**
  calendar writable. Work calendars default to `busy`; employer calendars stay out unless allowed.
- **Phones:** stay on Google Calendar; the fridge adds but never edits or deletes.
- **Photos:** by email and the upload page (Google Photos can't be read), **pre-resized server-side to
  1280×800**.
- **Frontend:** **Preact** recommended over React for 1 GB RAM (builder's call). JS target `chrome106`,
  conservative CSS.
- **Layout:** Home shows **Today + 2 days** (not 3) to keep type readable on 1280×800.
- **Bills:** a separate calendar with no amounts. A bill-source integration is later and that app's call.
- **Soak:** a **7-day soak test** is the gate before calling it done (launch moved ahead of it on 2026-11-29; see the decision log).
- **Defaults:** brightness day 06:00 / dim 21:00 / zero 22:30, Home after 2 min, photos after 5,
  sync every 1–2 min, timezone America/Los_Angeles.

---

## 17. Content plan

The launch is accompanied by a video. Its plan lives outside this repo.

---

## 18. Open source (decided 2026-10-22)

The goal: a reader can paste a prompt into their AI, and that AI can take the Homeboard repo from a
$60 frame to a working family calendar, with the same stops and checks Claude used here.

### 18.1 Shape (my calls)

- **License: MIT.** It matches Wes's repo. `kiosk/` keeps Wes's copyright notice alongside ours.
- **Visibility:**
  - A **private GitHub repo while building**, flipped **public at launch**. This keeps the reveal and
    avoids strangers reading half-done code.
  - Because hygiene starts at the first commit (§18.2), code and config need no history rewrite to
    flip. The planning docs were the one decision left for the publish gate (§18.2).
- **One household per deploy.**
  - Each viewer brings their own Cloudflare account, Google Cloud service account, domain and frame.
  - Nothing is hosted for them; there's no multi-tenant code.
  - A stranger must be able to deploy **by changing config and secrets only, never code.**

### 18.2 Hygiene from the first commit

- **Household data lives outside the code:**
  - Calendar IDs, emails, sender allowlists, hostnames, family names and lat/lon go in D1 `settings`
    or Worker secrets.
  - Committed config uses placeholders, e.g. a `wrangler.example.jsonc`. The builder picks the exact
    pattern.
- **Secrets:** the service-account JSON, ntfy topic, device-token pepper and similar go through
  `wrangler secret`. `.dev.vars.example` is committed and `.dev.vars` is ignored.
- **Never committed:**
  - firmware backups and dumps (ignore the `backups/` folder *and* symlinks to it, a lesson from Wes's
    repo, plus `*.img` and `*.img.gz`);
  - real photos, and screenshots showing real data.
- **Secret scanning:** gitleaks (or equivalent) as a pre-commit hook and in CI on every push.
- **Frame notes are written to be published.**
  - Board fingerprints and firmware versions are fine; they help others.
  - Serials, MACs, SSIDs, IP addresses, backup hashes and pairing codes are not.
- **Demo data:** Filming mode's sample calendar and photos (F12) double as the repo's demo seed, so
  the README screenshots are camera-safe.
- **Planning docs are published scrubbed, from a fresh history** (Joe, 2026-11-29, option (c)).
  - The public repo is one commit of the final tree. The private repo stays as the working archive.
  - Before that export, the planning docs (`docs/PRD.md`, `docs/research/`, the plans) were edited
    forward to hold no household data, no references to unrelated projects or accounts, and no
    content plan.
  - Code, config and frame notes never contain household data in the first place.

### 18.3 What the repo must contain before it goes public

1. **`README.md`:**
   - what it is, with a photo of the real fridge;
   - honest cost and time;
   - credit to Wes Bos's repo and video as the foundation;
   - the support boundary: a personal project, issues welcome, no support promise; other boards go
     to Wes's device index.
2. **`CLAUDE.md`, with `AGENTS.md` as a symlink to it**, so every coding agent finds
   it: **"For agents: start here."** It
   covers:
   - the rules from §4.2;
   - the board check;
   - the hack phases, with **explicit stop points where the agent must ask the human before a
     write**;
   - then the deploy order.

   It's written so a reader's paste-in prompt can point their AI here.
3. **`docs/setup/`:**
   - `google.md`: service account, calendar sharing, the iPhone default-calendar fix, display modes.
   - `cloudflare.md`: Worker, D1, R2, Access, Email Routing, domain, ntfy.
   - `frame.md`: buying, the board check, the hack path, linking Wes's device index for other boards.
   - `install.md`: magnets, cable, heat, soak test.
4. **`docs/frame-notes/<board>.md`:** our per-unit notes. My call: also **offer them upstream** as a
   device doc in Wes's repo, which asks people to "send back what you find". That's good citizenship
   and good credibility. It's an outward action, so **Joe approves before any PR is opened.**
5. **`LICENSE`** (MIT) and **`SECURITY.md`**: how to report issues, plus a reminder that these frames
   are hostile hardware (isolated network, no Google login on the device).

### 18.4 The real test

**A fresh Claude Code session, given only the public repo URL** and a throwaway Cloudflare account,
Google project and test calendar, follows `AGENTS.md` and deploys a working copy, pointed at a desktop
browser, since a second frame isn't needed. It must stop at every point it should ask. If it can't
complete the deploy, the docs aren't done. This is the publish gate in §14 (run after launch; see the 2026-11-29 decision-log entry).

---

## Appendix: hardware blueprint

Five drawing sheets in a paper-and-ink drafting style, for the launch video and the README:
general arrangement, exploded assembly + bill of materials, frame internals + software stack,
installation + mounting, system schematic.

- Source: [`blueprint/blueprint.html`](blueprint/blueprint.html), with `?sheet=1..5`, `?theme=paper|clear|blue`
  and `?animate=1` (lines draw themselves, for screen recording).
- 4K renders: run `docs/blueprint/render.sh`. It writes `docs/blueprint/renders/<theme>/HB-HW-0N.png`,
  which is gitignored.
- Frame dimensions, bus names and the fridge are nominal or typical, and labelled as such on the
  sheets. Confirm them on the unit during discovery (plan 02 Task 5).

## Appendix: research index

| File | Covers |
|---|---|
| [01-tablets.md](research/01-tablets.md) | Android tablets, Fire's end, iPads, Frameo frames overview, charge caps (v1 fallback) |
| [02-eink-and-diy-displays.md](research/02-eink-and-diy-displays.md) | TRMNL, reTerminal, Inkplate, Pi kiosks, ESP32 LCDs, the "server renders a PNG" pattern |
| [03-software-and-google-apis.md](research/03-software-and-google-apis.md) | Calendar access (ICS, OAuth 7-day rule, service account), the Google Photos API shutdown, kiosk apps, OSS, AI capture |
| [04-competitors-and-diy-precedents.md](research/04-competitors-and-diy-precedents.md) | Skylight, Hearth, Cozyla, Echo Show: prices, paywalls, loved and hated features, DIY lessons |
| [05-fridge-install.md](research/05-fridge-install.md) | Magnet physics, non-magnetic doors, power and heat, battery safety, kitchen conditions |
| [06-frame-hack.md](research/06-frame-hack.md) | **Which frame, the board check, the hack path, Wes's kiosk and dashboard, video coverage, 24/7 failure modes** |
| [07-old-webview-and-tls.md](research/07-old-webview-and-tls.md) | **WebView ceilings per Android version, building for old WebViews, certificate chains on old Android, performance on 1 GB frames** |
