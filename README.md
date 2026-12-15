# Homeboard

## What it is

Homeboard turns a ~$60 Android photo frame into the family calendar on the kitchen fridge: it shows
the family's Google Calendars, sticky notes and family photos on one board, and goes fully dark at night.
Family can text a note to the fridge.

![The Homeboard display with demo data: a clock, a fridge note, and today plus the next two days for two people](docs/images/screens.png)

The display page at 1280×800, the frame's own resolution, showing the made-up demo household from
[`seed/demo.json`](seed/demo.json). It's a capture from a local dev run, not a photo of the frame. A
photo of the frame on the fridge comes once it's mounted.

**Status:** the web app and the kiosk app are built and running on my frame. The frame isn't on the
fridge yet, and the soak tests run after launch (see below).

## Honest numbers

### Cost

| Item | Price | Where the number comes from |
|---|---|---|
| The frame (10.1", SSA RK3326 board) | $59.99–69.99 | Amazon list prices for the two listings I'd buy from, checked October 2026 ([research/06](docs/research/06-frame-hack.md)) |
| Fridge kit: 4 magnets, VHB tape, 5 V charger, 10 ft cable, cord cover, ADB data cable | ≈ $80 | The planned kit in [PRD §6](docs/PRD.md#6-physical-install-frame-edition) |
| Steel plates, only if your fridge door isn't magnetic | $12 | Same |
| **Up front** | **≈ $140–150** | Less if your drawer has spare cables and chargers |
| Cloudflare Workers Paid | $5 a month | What Homeboard is tested on ([PRD §7.6](docs/PRD.md#76-health-and-nothing-to-babysit)). The free plan isn't tested |
| A domain on Cloudflare, if you don't have one | about $10 a year | [PRD §15](docs/PRD.md#15-open-questions-for-joe-and-the-household) |

These are list prices from my research, not receipts. The frame notes don't record which listing my
unit came from yet, and the kit isn't on the fridge yet. One saving: I didn't need the ADB cable. A
phone's USB-C cable, plugged straight into my Mac, worked.

### Time

About three evenings, plus a few daytime hours.

I counted from the commit dates in `git log` (Pacific time). Commits land on six days, and the build
work groups into three evenings:
- **22 Oct:** the web app (calendar sync, the display, the phone page, photos, health alerts). The
  evening's commits run from 7:43 p.m. to 4:10 a.m.
- **25 Nov:** hack night (board check, firmware backup, kiosk as Home, vendor apps off, online,
  power-cut test). Its notes were committed at 7:47 p.m.
- **28 Nov:** dark at night, touch wake, the brightness bridge, crash recovery and review fixes. The
  commits run from 7:23 p.m. to 12:11 a.m.

The daytime hours: planning and scaffolding on the morning of 22 Oct, the backup tool and the kiosk
fork on the afternoon of 25 Nov, two one-commit doc fixes (23 and 30 Oct), and this morning's launch
docs.

What that count misses:
- Commit times show when work landed, not when it started.
- The research before the first commit isn't counted.
- Setting up the Google and Cloudflare consoles and deploying left no commits, so they aren't counted
  either.

Claude Code wrote the code and ran the commands. I made the calls, approved every write to the frame,
did the touchscreen steps and held the stopwatch. My plan guessed 1–2 weekends for the calendar app;
its code landed in one long night.

### Results on my frame

All from the [frame notes](docs/frame-notes/ssa-rk3326.md). The times are single measurements, so
treat them as approximate.

| Check | Result |
|---|---|
| Board check | SSA RK3326, Android 8.1, WebView 106, no vendor root agent. Kept. |
| Firmware backup | 3.4 GB, every region hash-checked, in 298 s. The first try failed when the frame's own sleep mode took USB down. |
| Power cut | The calendar was back 54 s after plugging in, with no touches (stopwatch). The frame has no clock battery, so for about the first 30 s the page can show the wrong date. It fixes itself once network time arrives. |
| Dark at night | Backlight at 0: a fully black panel, with Wi-Fi still connected. It goes dark again after a power cut. With no internet after a power cut, a backstop timer still wakes it, though up to one night's length late. |
| Wake on touch | 25 ms from the tap reaching the kiosk to the wake. These were injected taps; a real finger isn't checked yet. |
| Walk-up wake | None on this unit. The firmware has the motion-sensor driver, but no sensor is fitted, so it wakes on touch only. |
| Crashes | A renderer crash recovered in about 2 s and an app crash in about 1 s. The panel stayed dark through both at night. |

### The soak

**Not done.** I launched before the soaks:
- a 5-day soak with the frame on the counter;
- then a 7-day soak on the fridge, hands-off.

The pass bar is no hangs, under 65 °C, and no stale stretch over 10 minutes
([PRD §14](docs/PRD.md#14-build-phases-rough-a-detailed-plan-comes-next)). The results will land in
the [frame notes](docs/frame-notes/ssa-rk3326.md). Until then, running 24/7 is unproven.

## Two ways to get this

### The easy way (no hacking)

A tablet, a kiosk app and a calendar display that already exists. No hacking, about an evening, and
none of this repo.
- **A tablet.** I'd pick a Samsung Galaxy Tab A11+ ($299.99 list, often $170–220 on sale in October
  2026). It has a built-in charge cap ("Protect battery"), which matters for a screen that's plugged
  in all day. A tablet without one needs a smart plug that cycles charging.
- **A kiosk app.** [Fully Kiosk Browser](https://www.fully-kiosk.com/) from Google Play (PLUS is
  $10.99 per device, one time), or Chrome with screen pinning. Fully Kiosk is fine on a tablet. Don't
  put it on a hacked frame: version 1.58.1 bricked some frames.
- **A calendar display.** Google Calendar's own web view, or [DAKboard](https://dakboard.com/pricing)'s
  free tier (2 calendars, refreshed once an hour).

It costs more than the frame, and DAKboard's free tier refreshes hourly where Homeboard takes about
2 minutes. But there's no root, no board lottery and nothing to deploy. My notes on
[tablets](docs/research/01-tablets.md) and [fridge mounts](docs/research/05-fridge-install.md) are
there if they help.

### The hacker way (this repo)

**Point your AI at [`CLAUDE.md`](CLAUDE.md).** It's the "For agents: start here" file (`AGENTS.md` is
the same file). It takes your AI through the work in order: Google, Cloudflare, deploy, the frame
hack, the kiosk extras, the install and the soak. It stops to ask you before every write to the frame.
A prompt like this is enough:

```text
Read CLAUDE.md in this repo and help me build Homeboard. Stop and ask me before every write to the frame.
```

The step-by-step guides are in [`docs/setup/`](docs/setup/):
[Google](docs/setup/google.md), [Cloudflare](docs/setup/cloudflare.md),
[the frame](docs/setup/frame.md) and [the install](docs/setup/install.md).

[How a plan in a text gets onto the fridge](docs/setup/text-messages.md) explains the separate
Muse automation I use, a way to try the calendar path yourself and a proposal for iMessage notes.

Before you buy:
- **Only one board is covered:** the SSA RK3326 with Android 8.1 and WebView 106. The same Amazon
  listing ships different boards, so the board check runs before the frame ever sees Wi-Fi. If yours
  fails it, return it. For any other frame, see Wes Bos's
  [device index](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md).
- **You're taking over a cheap Android frame, as root.** Nothing here writes to `/system`, and every change has
  its undo written down first. A frame can still be bricked if a step is skipped, which is why a
  verified firmware backup comes before any write.
- **The frame is hostile hardware.** It goes on a guest or IoT network, never gets a Google login,
  and holds only a device token you can revoke. See [SECURITY.md](SECURITY.md).
- You'll need a computer with `adb`, a personal Google account and a Cloudflare account with a domain.

If you'll commit to your copy, turn on the secret-scanning hook (it needs
[gitleaks](https://github.com/gitleaks/gitleaks)):

```bash
git config core.hooksPath .githooks
```

## How it works

The family keeps using Google Calendar on their phones. Each calendar is shared with a Google service
account, so there's no login to expire. A Cloudflare Worker reads those calendars every 2 minutes and
caches the events in D1. Photos come in by email or from the phone page, sized to fit 1280×800, and
live in R2. Sticky notes come from the phone page or
[texts sent to a dedicated Telnyx number](docs/setup/cloudflare.md#text-a-note-telnyx-optional).
Homeboard doesn't read your iMessages.

The frame runs a small kiosk app, a fork of Wes's Home HQ, as its Home screen. The kiosk
shows one page, `/display`, which asks the Worker for fresh data every 30 s using its device token.
The page owns the brightness plan and calls the kiosk's bridge to set the backlight to 0 at night.
The fridge can add an event to a shared Family calendar, but it never edits or deletes. The phone
page, `/app`, sits behind Cloudflare Access.

```
 Phones (unchanged)                         Cloudflare (your account)
 ┌──────────────────┐   share calendars     ┌──────────────────────────────────────────┐
 │ Google Calendar  │──────────────────────▶│ Google service account (read; write only │
 │ app (the family) │                       │ to the Family/Filming calendars)         │
 └──────────────────┘                       │            │ every 2 min                 │
 ┌──────────────────┐  generated address    │            ▼                             │
 │ Mail "Share"     │──Email Routing──────▶ │  Worker (Hono, TypeScript)  ── cron ──▶  │
 └──────────────────┘                       │   D1: events cache, people, calendars,   │
 ┌──────────────────┐  /app (Cloudflare     │       notes, photos, devices, proposals  │
 │ Phone web page   │──Access, Google login)│   R2: photos (pre-resized to 1280×800)   │
 └──────────────────┘                       │   Open-Meteo weather (cached)            │
                                            │   Claude (Phase 3: capture → proposals)  │
                                            └──────────────┬───────────────────────────┘
                                   /display (device token) │ polls 30s, heartbeat + temp
                              ┌────────────────────────────▼──────────────┐
                              │ $60 frame · Homeboard kiosk (Home HQ fork)│
                              │  WebView 106 · brightness bridge          │
                              │  IoT Wi-Fi only · no Google login on it   │
                              └───────────────────────────────────────────┘
```

The Claude box is a later phase and isn't built. The full design is in [docs/PRD.md](docs/PRD.md).
The code: `src/` is the Worker, `web/` the display and phone pages, `kiosk/` the Android kiosk, and
`tools/` the firmware backup.

## Credits

- **Wes Bos** built the foundation:
  [photo-frame-dashboard](https://github.com/wesbos/photo-frame-dashboard) and the video
  ["Jailbreaking a $50 photo frame"](https://youtu.be/ZLycoUMltNI) (Syntax, 9 October 2026).
  - The kiosk in `kiosk/` is a fork of his Home HQ kiosk, under his MIT license
    ([kiosk/NOTICE](kiosk/NOTICE)).
  - The hack path and the board lottery come from his repo's docs and its community builds.
  - His [device index](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md) is
    where to go for any other frame.
- **Google:** the Calendar API, through a service account.
- **Cloudflare:** Workers, D1, R2, Access, Email Routing and Images. [Telnyx](https://telnyx.com/) can carry text-message notes, optional.
- [Open-Meteo](https://open-meteo.com/) for the weather, [Hono](https://hono.dev/) and
  [Preact](https://preactjs.com/).
- Built with Claude Code.

## Support

A personal project. Issues welcome; no support promise. Other frames: see Wes's
[device index](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md).

Security problems go through [SECURITY.md](SECURITY.md), not an issue. Never paste your calendar IDs,
hostnames, emails or the frame's logs into an issue.

## License

MIT. See [LICENSE](LICENSE). The kiosk keeps Wes Bos's MIT notice in [kiosk/NOTICE](kiosk/NOTICE).
