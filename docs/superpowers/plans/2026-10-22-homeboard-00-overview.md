# Homeboard v1: Plan Index

> **For agentic workers:** this is the index, not a plan to execute. Execute the three plans it lists
> with superpowers:subagent-driven-development (recommended) or superpowers:executing-plans, one task
> at a time, in the order below.

**Spec:** [`docs/PRD.md`](../../PRD.md) (v2.1). The plans argue from it; read it first.

v1 is PRD §8 (F1–F12) running on a hacked frame on the fridge, through the 7-day soak, and launched
open source (§18). Phase 2+ features (§9: countdowns, bills, timers, list, AI capture) get their own
plans **after the household's test week**, as the PRD requires. The iCloud Shared Album import (PRD §7.3,
marked optional) isn't in v1.

**Filming:** hack night (02 Task 4), the kiosk additions (02 Tasks 6–7) and the mount (02 Task 11)
are filmed. Filming mode (01 Task 10) is on whenever the display is in shot.

## The plans

| # | Plan | Builds | Proves itself by |
|---|---|---|---|
| 01 | [Web app](2026-10-22-homeboard-01-web-app.md) | Worker (calendar sync, display and phone APIs, photos, alerts) + display page + phone page | Tests, then Joe and the other parent using it in desktop Chrome at 1280×800 |
| 02 | [Frame and kiosk](2026-10-22-homeboard-02-frame-and-kiosk.md) | Kiosk fork (brightness, presence, health, restart) + the hack-night runbook + the soak tests | The frame on the fridge passing the 7-day soak |
| 03 | [Launch](2026-10-22-homeboard-03-launch.md) | Public README, `AGENTS.md` start-here, setup docs, hygiene audit, fresh-session deploy test, the flip | A fresh AI session deploys a copy from the repo alone |

## Order and gates

Two tracks run in parallel (PRD §14). The arrows are hard dependencies.

```
Day 1      [JOE] order frames (02 Task 0) ─────────────────────────────────────┐
           01 Tasks 1–3 (scaffold, Google auth, calendar client)               │
           01 Task 4  ── PHASE 0 GATE: service account works on consumer Gmail │
           01 Tasks 5–22 (MVP in desktop Chrome at 1280×800)                   │
           02 Tasks 1–3 (kiosk fork, policy, backup tool; no device needed)    │
Frames ──▶ 02 Task 4  HACK NIGHT (board check → keep/return, backup, kiosk, vendor apps off)
           02 Task 5  discovery spike (backlight, PIR, su from an app, thermal, keyboard)
           02 Tasks 6–9 kiosk additions          ◀── needs 01 Task 17 (display page live)
           02 Task 10 early soak, inside the return window ◀── needs 01 Task 13 (heartbeats)
           02 Task 11 mount + 7-day soak         ◀── needs 01 Tasks 1–22 all done
           03 Tasks 1–9 launch                   ◀── needs the 7-day soak passed
```

**Gates, never cut** (PRD §14):
- the Phase 0 service-account gate;
- the board check and the backup;
- the early soak inside the return window, and the 7-day soak;
- a dark night (02 Task 6; the two fallbacks that break a PRD rule need Joe's explicit OK);
- Filming mode before any on-camera shot that shows the display (01 Task 10);
- the multi-model security pass before the flip (03 Task 7);
- the fresh-session deploy test before the flip.

**Changed 2026-11-29 (PRD decision log, v2.3):** Joe chose to launch before the soaks, so 02 Tasks
10–11 and the fresh-session deploy test (03 Task 8) run after launch. The planning docs are
published scrubbed, from a fresh one-commit history (PRD §18.2, option (c)).

**Cut list if a publish date forces it** (PRD §14), in order:
1. Month view (part of 01 Task 19);
2. PIR wake (02 Task 7 falls back to touch-to-wake).

Email-in photos (01 Task 21) are in v1 scope, not on the cut list (Joe, 2026-10-23).

## Cross-plan contracts

The kiosk (plan 02) and the display page (plan 01) meet only here. Both plans use these exact names.

**JavaScript bridge**, injected by the kiosk as `window.Homeboard`. It's absent in a desktop browser,
so the page must feature-detect it.

```ts
interface HomeboardBridge {
  setBrightness(level: number): boolean; // 1–255 for day, evening and night-wake; the kiosk clamps
                                          // and scales to the panel; true if applied
  goDark(wakeAtEpochMs: number): boolean; // night: no light until wakeAtEpochMs, presence or touch.
                                          // HOW is the kiosk's darkStrategy (02 Task 6)
  getHealth(): string;                    // JSON string of KioskHealth
  version(): string;                      // kiosk versionName, e.g. "0.3.0"
}
interface KioskHealth {
  socTempC: number | null;     // null if no readable thermal zone
  freeMemMb: number;
  uptimeS: number;             // since boot
  kioskVersion: string;
  pir: 'ok' | 'none' | 'error';
  darkStrategy: 'backlight-root' | 'brightness-zero' | 'screen-sleep' | 'system-init' | 'min-brightness';
}
```

With `screen-sleep` the page is paused overnight. The kiosk wakes the screen at `wakeAtEpochMs` or
on presence, then dispatches a presence event on resume. Heartbeats pause during the night window,
and the alert and soak rules below exclude it.

**Presence event**, dispatched by the kiosk on a PIR rising edge, debounced to one per 2 s:
`window.dispatchEvent(new CustomEvent('homeboard:presence', { detail: { at: <epoch ms> } }))`.

**Heartbeat**, sent by the display page every 60 s: `POST /api/display/heartbeat` with a device cookie
and body `{ "appVersion": string, "kiosk": KioskHealth | null }`.

**Soak summary**, for 02 Tasks 10–11: `GET /api/app/devices/:id/soak?days=N` (behind Cloudflare
Access) returns:

```ts
interface SoakSummary {
  deviceId: string; from: string; to: string;   // ISO timestamps
  heartbeats: number;
  maxGapMin: number;        // longest heartbeat gap, excluding 03:00–03:10 (planned reload) and,
                            // when darkStrategy is screen-sleep, the night window
  maxSocTempC: number | null;
  uptimeResets: number;     // reboots seen (uptime went down)
  staleStretches: number;   // periods > 10 min with no successful calendar sync (server-side)
}
```

**Display URL:** `https://<worker-host>/display/`. The kiosk is pointed at it with
`--es url https://<worker-host>/display/`.

## Where things stand

- [ ] 01 Web app
- [ ] 02 Frame and kiosk
- [ ] 03 Launch
