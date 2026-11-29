# 06: Frame hack (which frame, the path, Wes's code, failure modes)

Checked 2026-10-22 against [wesbos/photo-frame-dashboard](https://github.com/wesbos/photo-frame-dashboard) `main` (last push 2026-10-19; 1,444 stars; MIT). Repo docs are one-unit records. **The same Amazon listing ships different boards**, so match the fingerprint, not the brand ([devices.md](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md)).

## 1. Which frame to buy

**Are there 10" frames on Android 8.1+ in the index?** Yes ([devices.md](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md)):
- the SSA RK3326 board (Akimart/Dxmart/moonka ZN-DP1002, Runxion)
- AMABOO GBZK-Y1000
- VESWWE DP100 (8.1) and DP101 (Android 10)
- Frameo 102k KJM (Android 11 Go, no root)
- C-2 and XORO A133 frames (Android 10)

Most of the others are Android 6.0.1.

| # | Frame | Proof | Android / WebView | Screen | US price | Battery | Power / notes |
|---|---|---|---|---|---|---|---|
| **1** | **SSA RK3326 "ZN-DP1002" (Frameo)**, sold as Runxion, Akimart, Dxmart, moonka | Kiosk set as Home, boots into the dashboard. Confirmed on Akimart and Dxmart ([akimart](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/akimart-zn-dp1002.md)), on AMABOO with the same layout ([amaboo](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/amaboo-gbzk-y1000.md)), and on a US moonka ([PR #233](https://github.com/wesbos/photo-frame-dashboard/pull/233)). No flash writes | 8.1, stock WebView 106. The ceiling is 138: done once on another RK3326/8.1 frame ([frame156](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/pastigio-frame156.md)), and [138 is the last Chrome for Android 8/9](https://9to5google.com/2025/06/26/google-chrome-android-versions-no-longer-supported-2025/). Trusts ISRG Root X1, since that needs ≥7.1.1 ([LE](https://letsencrypt.org/docs/certificate-compatibility/)) | 1280×800 IPS touch, 160 dpi, 1 GB, PIR sensor | Runxion [B0FSZ86HTM](https://www.amazon.com/dp/B0FSZ86HTM): $59.99, in stock, 1.2 lb. Akimart [B083SH697H](https://www.amazon.com/dp/B083SH697H): $69.99, 0.5 kg. The repo's Akimart came from Amazon AU | None ("Corded Electric") | USB-C 5V. The supplied cable is power-only, and C-to-C from a Mac gave nothing ([akimart](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/akimart-zn-dp1002.md)). **Lottery:** the Runxion listing also shipped an RK3126/Android 6 board with a hidden root agent, `iotv` ([runxion](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/runxion-zn-dp1002-rk3126.md), [#205](https://github.com/wesbos/photo-frame-dashboard/issues/205)) |
| **2** | **VESWWE DP100 that reports DP101** | Two units booted into Home HQ with no root or flash, all reversible over ADB ([dp101](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/veswwe-dp101.md)) | Android 10, WebView 113. The shell is already uid 0. A WebView upgrade is untested; another Android 10 frame took WebView 155 with `adb install` ([c-2](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/joyhong-c2-a133.md)) | 1280×800, needs `wm density 160` | Amazon.ca [B0H2FC19YB](https://www.amazon.ca/dp/B0H2FC19YB) and .nl. A US search found only VESWWE tablets ([search](https://www.amazon.com/s?k=VESWWE)) | Not recorded | The same About screen also ships the RK3326 DP100 ([veswwe](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/veswwe-10.1.md)) |
| **3** | **Dragon Touch Classic10 Charm (Frameo)** | Kiosk set as Home on stock WebView 106, nothing written outside `/data` ([dt](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/dragontouch-classic10-charm.md)) | 6.0.1, WebView 106, which is already the ceiling. No ISRG X1 | 1280×800 | The exact tested ASIN, [B0GTLPX5LC](https://www.amazon.com/dp/B0GTLPX5LC): $59.99, in stock | None listed | USB data didn't work. **The only way in is root ADB over Wi-Fi with no auth**, an open root shell on the LAN. Not the "Classic10" (WebView 44) |

#2 beats #1 on Android version alone, but it has fewer confirmed units and no US listing.

**Avoid** the video's listing, Humblestead [B0GHR65YYX](https://www.amazon.com/dp/B0GHR65YYX) ($49.99 Prime). It now often ships the PF1007L/AiMOR board, whose vendor app runs root commands from the vendor's server ([README](https://github.com/wesbos/photo-frame-dashboard)).

**Honorable mention:** the Joyhong C-2 calendar has the best specs (Android 10, 2 GB RAM, WebView 155). But its listing is unrecorded (Amazon UK), it uses a barrel jack, and disabling its FOTA package black-screens the boot ([c-2](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/joyhong-c2-a133.md)).

**Walmart:** no repo-documented models ([search](https://www.walmart.com/search?q=Akimart+frameo+10.1)).

**Check the board inside the return window.** Nothing here writes to the frame:
1. In first-run setup, skip Wi-Fi ([runxion](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/runxion-zn-dp1002-rk3126.md)).
2. Go to Frameo Settings → About → Beta Program → ADB Access ([Frameo](https://support.frameo.com/hc/en-us/articles/6126183308434)).
3. Connect a USB-A→C data cable, run `adb devices -l` and accept the prompt. If it stays `unauthorized`, toggle ADB Access with the cable in.
4. Run `adb shell getprop ro.build.fingerprint`:
   - **Keep it** for `rockchip/rk3326_go/rk3326_go:8.1.0/OC/085013:user/release-keys` with firmware `SSA_Frame_20260420` ([akimart](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/akimart-zn-dp1002.md)).
   - **Return it** for `rk312x:6.0.1`, or if `/system/bin/iotv` exists.
   - **Corrected 2026-10-30:** also return it if `adb shell dumpsys webviewupdate` shows a WebView older than 106. The Runxion RK3326 (`OC/101841`, `SSA_Frame_20250928`) has the same fingerprint prefix but shipped WebView 61 ([runxion](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/runxion-zn-dp1002-rk3326.md)).

## 2. The hack path (top pick)

| Phase | What it does | Tools / commands | Risk |
|---|---|---|---|
| 0 Prep | Sets up the Mac | `brew install android-platform-tools`. A **USB-A→USB-C data cable**; on a USB-C-only Mac, add a C→A adapter ([biuframe guide](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/biuframe-setup-guide.md)). JDK 17 and Android build-tools 34 to build the kiosk ([kiosk](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/kiosk/README.md)). Have Claude Code read the README's "For agents" first | None |
| 1 Identify | Runs the check above, offline | `getprop` | Read-only |
| 2 **Back up** | Copies the firmware to the Mac | `adb exec-out "su 0 dd …"` in 64 MiB chunks, with per-region SHA-256, a gzip readback and a `0xCC` check. 3.4 GB → about 608 MiB, about 6 min. Restore is untested ([akimart](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/akimart-zn-dp1002.md)) | Read-only. Keep it private |
| 3 Kiosk | Installs Wes's full-screen WebView app | `kiosk/build.sh`, `adb install -r kiosk/build/homehq.apk`, then `am start -n com.wesbos.homehq/.MainActivity --es url https://<you>.workers.dev/` | Reversible |
| 4 Way back | Makes sure Settings stays reachable | Turn on the Home HQ navigation service and `pm grant com.wesbos.homehq android.permission.WRITE_SECURE_SETTINGS`. **Check by hand** that the two-finger hold → Settings → Apps works | Reversible |
| 5 Home | Boots into the dashboard | `am start … --ez home true`, then `cmd package set-home-activity --user 0 com.wesbos.homehq/.Home`. Wait 30 s before rebooting ([kiosk](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/kiosk/README.md)) | Reversible |
| 6 Vendor app off | Disables Frameo and the updaters | `pm disable-user --user 0` for `net.frameo.frame`, `com.adups.fota` and `android.rockchip.update.service`. Wait until `package-restrictions.xml` shows `enabled="3"`, run `sync`, then reboot; a quick reboot undid this on two units ([amaboo](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/amaboo-gbzk-y1000.md)) | Low risk (undo with `pm default-state`), but you can be locked out if you skip phase 4 |
| 7 Online | Joins the network only after the updaters are off ([README](https://github.com/wesbos/photo-frame-dashboard)) | IoT/guest SSID. Afterwards the Dxmart talked only to the kiosk and Gboard ([akimart](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/akimart-zn-dp1002.md)) | None |
| 8 Power-cut test | Proves it recovers on its own | Unplug and replug: "Connect to Wi-Fi?" or "Setting the clock…", then the dashboard ([kiosk](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/kiosk/README.md)) | None |
| 9 *Optional* WebView 138 | Upgrades the Chrome engine | Replace `/system/app/webview` as root; an app-style update is refused. One-unit record on another RK3326 ([frame156](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/pastigio-frame156.md)) | **Riskiest** (writes `/system`). Skip it for v1, since WebView 106 has ES2022 and grid ([building](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/building-for-the-frame.md)) |

Phases 0–8 write nothing to flash, boot or `/system`.

**Sleep and brightness:**
- The kiosk sets `FLAG_KEEP_SCREEN_ON` ([MainActivity](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/kiosk/src/com/wesbos/homehq/MainActivity.java)). Frameo's sleep schedule ends once Frameo is disabled.
- **Keep the screen on:** this board drops Wi-Fi while the screen sleeps ([akimart](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/akimart-zn-dp1002.md)).
- Set brightness once with `settings put system screen_brightness …` ([114k](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/frameo-114k-a33.md)). Do night as a dark page.
- The page has no bridge to the backlight ([building](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/building-for-the-frame.md)); an unmerged PR adds one ([#198](https://github.com/wesbos/photo-frame-dashboard/pull/198)).
- The PIR sensor is present but unused.

**Rules learned the hard way** ([README](https://github.com/wesbos/photo-frame-dashboard)):
1. Ask before every write.
2. No writes before a verified backup (bytes, SHA-256, gzip readback, `0xCC` check, re-reads).
3. Don't trust `OKAY`; read the write back.
4. Stop at the first mismatch.
5. One change at a time, with the undo and `.bak` copies recorded first.
6. Pin downloads by SHA-256.
7. Keep dumps private.
8. Write notes as you go.
9. Prove the way back before you close the way in.

**Security:**
- **AiMOR:** the app keeps an unencrypted connection to `imsconnect.efercro.com:7806`, and command 12009 is piped to `su` ([aimor](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/aimor-remote-root-shell.md)). Before it goes online:
  1. Stay offline.
  2. Block that host and port 7806 at the router.
  3. Install a replacement Home app.
  4. Disable `com.efercro.os.aimor`, `com.yhk.qeota` and `com.DeviceTest`.
  5. Confirm `enabled="2"` before rebooting.
- **General:** treat any of these frames as rootable by any app. Use an isolated network and no primary Google account; use a secret iCal link or your own server ([biuframe guide](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/biuframe-setup-guide.md)). Keep tokens on the Worker.

## 3. How Wes's dashboard works

**Kiosk** (`com.wesbos.homehq`, no Gradle, minSdk 23, target 28) ([kiosk](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/kiosk/README.md)):
- **Two-finger menu:** a still 1.5 s hold opens Open launcher, Android settings, Wi-Fi settings and Reload.
- **URL memory:** a URL saved with `--es url` survives reboots; links opened by other apps aren't saved.
- **Boot and errors:** it can be the Home app. Floating Back/Dashboard buttons cover frames with no nav bar. Error screens hide the URL (tokens). It retries every 5 s, and at once when Wi-Fi or the clock changes.
- **Certificates:** errors are never bypassed; a bad date shows "Setting the clock…".
- **User CAs:** it trusts system and user CAs ([config](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/kiosk/res/xml/network_security_config.xml)).
- **Offline page:** it can serve a bundled page at `127.0.0.1:8765`.
- **Debugging:** `--ez debug true` turns on `chrome://inspect`.
- **Not supported:** `alert`, pop-ups, geolocation, uploads ([building](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/building-for-the-frame.md)).

**Dashboard:**
- Plain Vite deployed with `wrangler deploy` as static assets, built to `chrome106` with CSS at `chrome61` ([wrangler](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/wrangler.jsonc), [vite](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/vite.config.js)).
- Views: calendar (per-person lanes, 3-day, week, month), chores, shopping, photos, home controls, AI-usage, and night/ambient ([calendar.js](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/js/views/calendar.js)).

**What it does NOT do:**
- **Everything is mock data** ([data.js](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/js/data.js)).
- There is no `fetch` or persistence, so "Add to calendar" only changes memory.
- Photos are `picsum.photos` placeholders ([system.js](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/js/system.js)).
- No auth, no calendar sync.
- The video's school-email agent isn't in the repo, and it fed an e-ink screen ([video](https://youtu.be/ZLycoUMltNI)).

**Where Joe can differentiate:** real two-way sync, adding events at the fridge, persistence, real photos.

## 4. What the video already covered

"Jailbreaking a $50 photo frame", Syntax channel, 2026-10-09, 9:36, about 224k views ([video](https://youtu.be/ZLycoUMltNI)).

Chapters:
- 0:00 Skylight e-waste
- 1:00 debug mode and root
- 2:05 USB Ethernet / Wi-Fi dongle
- 3:00 agents for hardware
- 3:55 a $50 frame
- 5:05 recovery mode
- 6:00 bloat, WebView, motion sensor
- 7:15 agentic dashboard
- 8:30 which frame to buy
- 9:00 do it yourself

On which frame to buy, Wes says he just grabbed the cheapest.

**Gaps Joe can fill:**
- fridge mounting
- the board check
- real calendar data
- the security issues found after the video (AiMOR, `iotv`)
- 24/7 hardening
- the no-root Frameo ADB route
- adding events on the screen

**Other recent pieces:**
- [Bud Johnson](https://youtu.be/CAIOdIPPl7s) (2026-10-19)
- [Dallin Bland](https://youtu.be/EnNca_z1_7o) (2026-10-13)
- [The Time Base](https://youtu.be/O2pxgtrxupI) (2026-10-16)

All three had under 330 views. Beyond those:
- More than 70 X/Bluesky builds ([community-builds](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/community-builds.md)).
- Earlier prior art: Chris Lawson's Nexfoto with Fully Kiosk ([blog](https://chrislawson.dev/blog/repurposing-android-photo-frame-home-assistant/), Nov 2024).

## 5. Known failure modes for 24/7 use

| Failure | Evidence | Fix |
|---|---|---|
| Low RAM | `ro.config.low_ram=true` builds kill the kiosk on `onPause` ([denver](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/denver-pff-1015.md)) | Check the property; whitelist the kiosk in `lowmem_package_filter.xml`; add swap ([biuframe](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/biuframe-setup-guide.md)) |
| WebView stalls, leaks, CPU | Only the main page is retried; one SMIL icon used about 1.8 cores ([building](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/building-for-the-frame.md)) | Fetch with backoff, reload daily at 3 a.m., no endless animations, no-cache `index.html` |
| Wi-Fi sleep and late Wi-Fi | Wi-Fi comes up after the kiosk; RK3326 drops Wi-Fi while the screen sleeps ([akimart](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/akimart-zn-dp1002.md)) | Keep the screen on; the kiosk retries |
| Fully Kiosk 1.58.1 brick | Disabled ADB, leaving a black screen; resets failed; recovery took UART (2025–26 [gist](https://gist.github.com/cjlawson02/cdda949d9ce107040bebbc9a8ef3853f) comments) | Use Home HQ, or re-enable ADB in Fully at once ([blog](https://chrislawson.dev/blog/repurposing-android-photo-frame-home-assistant/)) |
| Heat | A PF1007L hit 75 °C and hung in an NTP loop ([boot-fixes](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/pf1007l-boot-fixes.md)); an RK3326 peaked at 58.6 °C with no soak test ([frame157](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/pastigio-frame157.md)) | Static UI |
| Screen burn | Static pixels for hours | Night mode plus a pixel nudge every minute ([ambient.js](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/js/views/ambient.js)) |
| Flash wear | Not measured in the repo | Unverified |
| Clock / NTP | No RTC battery: one frame booted dated 2021, and HTTPS fails for about 20 s ([kiosk](https://github.com/wesbos/photo-frame-dashboard/blob/main/dashboard/kiosk/README.md)). Android 6 can hang waiting for NTP ([102k](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/frameo-102k-a33.md)) | The kiosk waits; use `time.google.com` ([boot-fixes](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/pf1007l-boot-fixes.md)) |
| TLS roots | ISRG Root X1 needs ≥7.1.1 ([LE](https://letsencrypt.org/docs/certificate-compatibility/)). On Android 6, Let's Encrypt fails while `*.workers.dev` loads ([building](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/building-for-the-frame.md)) | Add the roots to system or user CAs. Not needed on 8.1 |
| Vendor app comes back | A quick reboot undoes `pm disable`; Frameo self-updates ([akimart](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/akimart-zn-dp1002.md)) | Wait, check the XML, then reboot |
| CSS on WebView 106 | No `oklch`, `color-mix`, nesting or `:has`; 8-digit hex is rejected ([building](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/building-for-the-frame.md)) | Tailwind v3, build target `chrome106` |

## Recommendation in one paragraph

Buy the Runxion ([B0FSZ86HTM](https://www.amazon.com/dp/B0FSZ86HTM), $59.99) or the Akimart ZN-DP1002 ([B083SH697H](https://www.amazon.com/dp/B083SH697H), $69.99). Before it ever sees Wi-Fi, run the fingerprint check: keep only the SSA RK3326 / Android 8.1 board, and return an RK3126 or any frame with `iotv`. That board is the most-confirmed 10" frame on modern Android:
- Frameo's ADB toggle plus the shipped `su` is the whole "jailbreak"
- WebView 106 is stock on the Akimart firmware (not the Runxion's: see the correction in §1), and it trusts Let's Encrypt
- the kiosk becomes Home with no flash writes, so everything undoes over ADB

That makes a good on-camera hack with low brick risk. For reliability:
- skip the WebView swap
- keep the screen on and dim it at night
- isolate the frame on an IoT network
- power it from a USB-A brick through a USB-C cable

Differentiate on real calendar sync, adding events at the fridge, the board check, and 24/7 hardening.

## Things I could not verify

- Which board the US Runxion and Akimart listings ship today.
- Frame thickness, the shape of the back, and how far the plug sticks out. Amazon gives only weight and L×W.
- Whether a USB-C PD charger with a C-to-C cable powers these frames. Missing CC resistors are only a guess in the repo.
- WebView 138 on the SSA board itself, or a DP101 WebView upgrade.
- Multi-week uptime, flash wear or thermal soak data for any frame.
- US listings for VESWWE or AMABOO GBZK-Y1000. AMABOO's US listing, [B0H7JL83KM](https://www.amazon.com/dp/B0H7JL83KM), is a different model (HB-02).
- Prices and stock change; these were read on 2026-10-22.
- The video content comes from its description and auto-captions, not from watching it.
