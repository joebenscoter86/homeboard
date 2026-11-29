# SSA RK3326 frame: hack-night notes

Plan 02 Task 4. Public-ready (PRD §18.2): fingerprints and firmware versions only. Never serials,
MACs, SSIDs, IPs, hostnames, backup hashes or pairing codes. Dumps stay in `~/Projects/homeboard/backups`.

## Unit

| Field | Value |
|---|---|
| Listing | _to fill: which Amazon listing this unit came from_ |
| Date | 2026-11-25 |
| Return-by | _to fill_ |

## Identity

Board check, offline (Wi-Fi skipped in first-run setup), read-only.

| Check | Command | Result |
|---|---|---|
| Fingerprint | `adb shell getprop ro.build.fingerprint` | `rockchip/rk3326_go/rk3326_go:8.1.0/OC/085013:user/release-keys` |
| Firmware | `adb shell getprop ro.build.display.id` | `SSA_Frame_20260420` |
| WebView | `adb shell dumpsys webviewupdate \| grep -i "current webview package"` | `com.android.webview` 106.0.5249.126 |
| Root agent | `adb shell ls /system/bin/iotv` | No such file or directory |

**Verdict: keep.** This is the `OC/085013` build with stock WebView 106 and no `iotv`. It matches the
Akimart/Dxmart/moonka row in plan 02 Task 4.

### USB connection

- Over USB the frame shows up as `rockchip` "Frame", `2207:0011`, with an ADB interface (class
  255/66/1), once Frameo's ADB Access is on.
- **Worked:** the phone's own USB-C to USB-C sync cable, plugged straight into a MacBook Pro
  (Apple silicon) USB-C port. Upstream's notes saw nothing over C-to-C from a Mac, so this differs.
- **Didn't give data:**
  - a Thunderbolt cable through a USB-A-to-USB-C adapter in a dock USB-A port;
  - a USB-A to USB-C cable in a dock USB-A port.
  - Either path powered the frame. Neither result is conclusive: the phone used to test them was
    locked, and a locked iPhone hides from USB.
- ADB went `unauthorized` until the prompt was accepted with **Always allow from this computer**.

## Backup

Step 2, `tools/frame-backup.py`, read-only.

- **Attempt 1 failed** partway through `system` (p11) with a short chunk, and the frame dropped off USB.
  Nothing was written to the frame.
  - Cause: Frameo's sleep schedule. The frame has never been online, so after a cold boot its clock
    reads about 05:22 on 2026-04-20 (the firmware date), inside Frameo's night window (next
    sleep-schedule event at 07:00). Frameo put the frame to standby once nobody touched it, and
    standby took USB down with it.
  - Android's own screen timeout was already "never" (`screen_off_timeout` 2147483647), so that wasn't
    it.
  - Reads slowed from about 16 MiB/s to under 1 MiB/s before the drop, probably as it went into
    standby.
- **Attempt 2: `BACKUP VERIFIED 16 regions 3414687744 bytes`**, with Frameo's sleep mode switched off
  (see Changes).
  - 8 MiB head plus p1–p15 (userdata p16 left out), in 298 s, with no slow chunks. It's 589 MB
    gzipped.
  - Every region's stream hash matched both the on-device `sha256sum` and the gzip readback. No region
    had 0xCC filler blocks.
  - A second copy sits in another folder on the same Mac, and it checks out against the manifest.
    Neither copy leaves the Mac.

## Changes

Each change gets its undo here before it runs.

| # | Change | How | Undo |
|---|---|---|---|
| 1 | Frameo sleep mode off, so the frame stays awake through the backup | Joe, on the touchscreen: Frameo settings → sleep mode → off | Switch sleep mode back on (old times not recorded). Moot while Frameo is disabled (row 8). |
| 2 | Step 3: kiosk installed (`app.homeboard.kiosk` 0.1.0, bundled hello page) and opened at `http://127.0.0.1:8765/` | `adb install -r kiosk/build/homeboard-kiosk.apk`, then `adb shell am start -n app.homeboard.kiosk/.MainActivity --es url http://127.0.0.1:8765/` | `adb uninstall app.homeboard.kiosk` |
| 3 | Step 4.1: **Homeboard navigation** accessibility service on (it was `null`, and `accessibility_enabled` was 0) | Joe, by hand: two-finger hold → Android settings → Accessibility → Homeboard navigation → on | Switch it off in the same place, after row 4's undo |
| 4 | Step 4.2: kiosk granted `WRITE_SECURE_SETTINGS`, so it can put the service back | `adb shell pm grant app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS` | `adb shell pm revoke app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS` |
| 5 | Step 5: kiosk is Home (was `net.frameo.frame/.ui.activities.AWaitForDeferredInitCompleted`) | `adb shell am start -n app.homeboard.kiosk/.MainActivity --ez home true`, then `adb shell cmd package set-home-activity --user 0 app.homeboard.kiosk/.Home` | `adb shell cmd package set-home-activity --user 0 net.frameo.frame/.ui.activities.AWaitForDeferredInitCompleted`, then `adb shell am start -n app.homeboard.kiosk/.MainActivity --ez home false`. Do this only while Frameo is enabled (undo row 6+ first). |
| 6 | Step 6: `com.adups.fota` disabled (system app, `/system/app/FotaUpdate`) | `adb shell pm disable-user --user 0 com.adups.fota` | `adb shell pm default-state --user 0 com.adups.fota` |
| 7 | Step 6: `android.rockchip.update.service` disabled (system app, `/system/app/RKUpdateService`) | `adb shell pm disable-user --user 0 android.rockchip.update.service` | `adb shell pm default-state --user 0 android.rockchip.update.service` |
| 8 | Step 6: `net.frameo.frame` disabled (privileged system app, `/system/priv-app/Frameo`) | `adb shell pm disable-user --user 0 net.frameo.frame` | `adb shell pm default-state --user 0 net.frameo.frame` |
| 9 | Step 7.3: frame joined the router's new guest Wi-Fi network (the SSID is not recorded) | Joe: two-finger hold → Wi-Fi settings → guest network | Forget the network in Wi-Fi settings |
| 10 | Step 7.4–7.5: kiosk URL set to the Worker's health URL, then its display URL (the host is read from `private/hb-host.txt` and never typed) | `adb shell am start -n app.homeboard.kiosk/.MainActivity --es url "https://$(cat ~/Projects/homeboard/private/hb-host.txt)/…"` | `adb shell am start -n app.homeboard.kiosk/.MainActivity --es url http://127.0.0.1:8765/` |
| 11 | Task 5 Step 2 (2026-11-28): backlight node set to 0 for 2 minutes. **Undone.** | `adb shell su 0 sh -c 'echo 0 > /sys/class/backlight/backlight/brightness'` | `… echo 179 > …` (done; a reboot also restores it) |
| 12 | Task 5 Step 3: Android brightness set to 0. **Undone.** | `adb shell settings put system screen_brightness 0` (mode was already manual) | `adb shell settings put system screen_brightness 179` (done) |
| 13 | Task 5 Step 4: screen put to sleep for 2 minutes. **Undone.** | `adb shell input keyevent KEYCODE_SLEEP` | `adb shell input keyevent KEYCODE_WAKEUP` (done) |
| 14 | Task 6 Step 1 (2026-11-28): kiosk updated to the dark-at-night build (`1066a76`) | `adb install -r kiosk/build/homeboard-kiosk.apk` | `adb install -r` the previous build (rebuilt from `ab84ad4`) |
| 15 | Task 6 Step 4: kiosk dark for 2 minutes. **Undone by itself.** | `adb shell am start -n app.homeboard.kiosk/.MainActivity --el test_godark_ms 120000` | The kiosk's wake alarm (fired at 120.0 s). Else `adb shell "su 0 sh -c 'echo 179 > /sys/class/backlight/backlight/brightness'"` |
| 16 | Task 6 Step 5: kiosk dark for 30 minutes, then Joe cut the power and replugged. **Undone by itself.** | `… --el test_godark_ms 1800000` | The wake alarm (fired on time after the reboot) |
| 17 | Task 6 fix: kiosk updated to the build with the wake backstop (`bf80312`) | `adb install -r kiosk/build/homeboard-kiosk.apk` | `adb install -r` the exact previous APK, pulled from the frame first (in `private/kiosk-undo/`, gitignored) |
| 18 | Task 6 fix check: Wi-Fi off. **Undone.** | `adb shell svc wifi disable` | `adb shell svc wifi enable` (done; connected in 6 s) |
| 19 | Task 6 fix check: kiosk dark for 5 minutes. **Undone by itself.** | `… --el test_godark_ms 300000` | The wake backstop (fired at 300 s) |
| 20 | Task 6 fix check: system clock and clock chip set to 2026-04-20, standing in for a power cut. **Undone.** | `adb shell "su 0 date 042001522026.18"`, then `adb shell "su 0 hwclock -w -u -f /dev/rtc0"` | Wi-Fi back on: network time reset both (done). Else set `date` to now and repeat the `hwclock` line |
| 21 | Task 6 fix check: reboot | `adb reboot` | None needed |
| 22 | Task 7 (2026-11-28): kiosk updated to the presence build (`ab32eca`) | `adb install -r kiosk/build/homeboard-kiosk.apk` | `adb install -r` the exact previous APK, pulled from the frame first (in `private/kiosk-undo/`, gitignored) |
| 23 | Task 7 Step 2: injected taps (`adb shell input tap`), then dark for 10 minutes and one tap. **Undone by the tap.** | `adb shell input tap …`; `… --el test_godark_ms 600000` | The tap woke it and cancelled the wake alarm (checked: no kiosk alarm pending) |
| 24 | Task 8 (2026-11-28): kiosk updated to 0.3.0 (versionCode 3) with the `window.Homeboard` bridge (`c3021c9`) | `adb install -r kiosk/build/homeboard-kiosk.apk` | `adb install -r private/kiosk-undo/kiosk-undo-ab32eca-vc3.apk`: the Task 7 code rebuilt at versionCode 3. The kiosk isn't debuggable, so Android refuses a versionCode downgrade. |
| 25 | Task 8 Step 2: WebView debugging on, the WebView sent to `https://example.com` and back. **Undone.** | `… --ez debug true`, `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`, DevTools `Page.navigate` | DevTools `Page.navigate` back to the saved page, `adb forward --remove tcp:9333`, `… --ez debug false` (all done) |
| 26 | Task 9 (2026-11-28): kiosk updated to the crash-recovery build (`df92c26`, still 0.3.0) | `adb install -r kiosk/build/homeboard-kiosk.apk` | `adb install -r private/kiosk-undo/kiosk-installed-c3021c9.apk` (the exact Task 8 APK, pulled from the frame) |
| 27 | Task 9 Step 3: renderer crashed on purpose. **Undone by itself.** | `… --ez test_crash_renderer true` (loads `chrome://crash`) | The kiosk recreates its WebView (done in about 2 s) |
| 28 | Task 9 Step 4: kiosk app crashed on purpose. **Undone by itself, after 5 minutes.** | `adb shell am crash <kiosk pid>` | Android's crash dialog timed out at 5 minutes and Home restarted (see below) |
| 29 | Task 9 fix: kiosk updated to the build that ends its own process on a crash (`e497705`) | `adb install -r kiosk/build/homeboard-kiosk.apk` | `adb install -r` the Task 8 APK above |
| 30 | Task 9 Step 4 again. **Undone by itself.** | `adb shell am crash <kiosk pid>` | The kiosk was back in front 1.1 s later |
| 31 | Final review fixes (2026-11-28): kiosk updated to 0.4.0 (versionCode 4) | `adb install -r kiosk/build/homeboard-kiosk.apk` (built from `1c4317c`) | `adb install -r private/kiosk-undo/kiosk-undo-e497705-vc4.apk`: the Task 9 code rebuilt at versionCode 4 |
| 32 | Fix checks: night taps, a `javascript:` intent link, an app crash, Settings on top, WebView debugging on and off, `remove_screen_admin`. **All undone by themselves.** | `adb shell input tap …`, `am start … -d 'javascript:…'`, `am crash <pid>`, `am start -a android.settings.SETTINGS`, `… --ez debug true/false`, `… --ez remove_screen_admin true` | Home key back to the kiosk; the page re-darkened by itself |
| 33 | Clean reboot on 0.4.0 | `adb reboot` | None needed |
| 34 | Launch security fix (2026-11-29): kiosk updated to 0.5.0 (versionCode 5): config extras only through the ADB-only `.ConfigActivity`, cleartext only to `127.0.0.1` | `adb install -r private/kiosk-undo/kiosk-0.5.0-54126eb-vc5.apk` (built from `54126eb`) | `adb install -r private/kiosk-undo/kiosk-undo-4e18b71-vc6.apk`: the 0.4.0 code rebuilt at versionCode 6 |
| 35 | 0.5.0 checks: an extra sent to `.MainActivity` (ignored); `.ConfigActivity` `debug` on, then off; `url` to the bundled loopback site, then a LAN `http://` address (refused), then the dashboard URL again; `home true`; another app's uid starting `.ConfigActivity` (refused: needs `android.permission.DUMP`) and sending a `url` to `.MainActivity` (ignored). **All undone by themselves: the dashboard URL is back and the frame reports 0.5.0 to the Worker.** | `adb shell am start -n app.homeboard.kiosk/.ConfigActivity …`; `su <another app's uid> sh -c 'am start --user 0 …'` | None needed |
| 36 | Bring-back commands from the setup guide, each from Android Settings in front: the Home intent, the Home key, and `.ConfigActivity` with no extras. **All undone by themselves: each brought the dashboard back with one kiosk instance.** | `adb shell am start -a android.intent.action.MAIN -c android.intent.category.HOME`; `adb shell input keyevent KEYCODE_HOME`; `adb shell am start -n app.homeboard.kiosk/.ConfigActivity` | None needed |

**From kiosk 0.5.0 (on the frame since 2026-11-29, row 34):** every extra (`--es url`, `--ez home`, `--el
test_godark_ms`, `--ez debug` and the rest) and every `-d` link goes to
`app.homeboard.kiosk/.ConfigActivity`, which only ADB can start. Sent to `.MainActivity`, as in the
rows and undos above, they just open the dashboard. So once 0.5.0 is installed, row 5's undo is
`adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez home false`, and row 10's is the same
with `--es url http://127.0.0.1:8765/`.

**Ruling (Joe, 2026-11-25): no router block for now.**
- The router is an ISP gateway that can't block a host by name, so Step 7.1 (block
  `imsconnect.efercro.com` and port 7806) was skipped.
- That host serves the AiMOR remote-root app (`com.efercro.os.aimor`). AiMOR isn't installed on this
  unit, and neither is its updater `com.yhk.qeota`. Only `com.DeviceTest` from that family is present.
- A read-only `grep -i` for `efercro` and `imsconnect` over `/system`, `/vendor`, `/oem` and the
  init `.rc` files:
  - The only `efercro` hit is Frameo's class
    `net.frameo.frame.core.component.manufacturer_fix.EfercroDeviceHelper`, a per-manufacturer
    compatibility shim. It contains no server address, and Frameo is disabled.
  - The `imsconnect` hits are Android telephony's `ImsConnectionState…`.
- The guest network keeps the frame off the main LAN.
- If this is wrong, something unseen on the frame could reach that host. Revisit it if the router
  changes.

**Step 7 clock:** the clock read 2026-04-20 until the frame was online. Android's NTP server is
`asia.pool.ntp.org` (`ntp_server` unset). Its first tries failed DNS while Wi-Fi was coming up, and
the 30 s retry corrected the clock by about 220 days.

**Step 7 results:**
- **Health:** the kiosk at `/api/health` showed `{"ok":true,"version":"0.1.0"}`. The first HTTPS
  load took about 10 s while WebView started its network stack.
- **WebView:** still `com.android.webview` 106.0.5249.126 after going online.
- **Display:** the kiosk at `/display/` showed the "Pair this frame" screen with a code. The code is
  not recorded.
- **Paired:** Joe approved the code from the phone page (Devices) with Filming mode on. The display
  then showed the month view with today highlighted and "Updated 2 min ago".
- **To fix in the kiosk (Tasks 6–8):** the Dashboard button pressed from a settings screen the kiosk
  opened started a second `MainActivity` task, while the `.Home` task kept Wi-Fi settings on top.
  - Open settings screens in their own task (`FLAG_ACTIVITY_NEW_TASK`).
  - Have Dashboard return to the Home task.
  - A reboot clears it.

**Step 3 result:** the install worked, and the bundled "Hello from Homeboard" page fills the
1280×800 screen (shown in about 2.9 s). Logcat shows no crash. Its only noise is ART info lines about
`android.webkit.PacProcessor`, an API that WebView 106 references but Android 8.1 doesn't have.
They're harmless.

**Step 4 result: the way back is verified.**
- The service was on (`accessibility_enabled=1`), and Android listed it as bound with no event types
  and no capabilities. `WRITE_SECURE_SETTINGS` showed `granted=true`.
- By hand: a two-finger 1.5 s hold → Android settings → Apps opened the app list. Outside Homeboard,
  the floating Back and Dashboard buttons showed, and Dashboard returned to the hello page.

**Step 5 result: the kiosk is Home.**
- `--ez home true` turned on the `.Home` alias (log: `Home alias on`), and it showed up as a Home
  candidate next to Frameo and `FallbackHome`.
- `set-home-activity` printed `Success`. Home still resolved to `app.homeboard.kiosk/.Home` 30 s
  later.
- With Android Settings in front, a Home key press landed on `app.homeboard.kiosk/.Home`. Frameo's
  process was still running, as expected until Step 6.

**Step 6 result: the vendor apps are off, and the state survives a reboot.**
- Each `disable-user` printed `new state: disabled-user`. Frameo's process exited at once, and the
  kiosk stayed in front.
- `package-restrictions.xml` showed `enabled="3"` for all three about 2 s later. After that came
  `sync` and `adb reboot`.
- After the reboot (`sys.boot_completed=1` at about 35 s uptime):
  - all three were still `enabled="3"`, and none of them had a process;
  - Home resolved to `app.homeboard.kiosk/.Home`, and the kiosk came up by itself at the bundled
    hello page;
  - Homeboard navigation was still on (`accessibility_enabled=1`), and ADB came back over USB.

## Results

Step 7's results are under Changes above.

**Step 8, power cut: pass. The calendar was back 54 s after plugging in (Joe's stopwatch), with
no touches.**
- Power was pulled for about 10 s.
- After plug-in, `sys.boot_completed` was 1 at about 36 s uptime, when ADB came back.
- The clock doesn't survive a power cut. It came back at 2026-04-20 01:52, so there's no working RTC
  backup.
  - NTP's first lookups of `asia.pool.ntp.org` failed DNS while Wi-Fi came up.
  - The 30 s retry got the time about 26 s after boot completed. The clock was correct by about 85 s
    uptime.
- Until then, the kiosk logged three `Certificate error 4 (date invalid) on a subresource; blocked`.
  The display had drawn from its cached page, and its API calls failed on the bad date.
  - It recovered with no touches: the right time, date and weather, and no kiosk errors after the
    clock was fixed. By 19:44 the stamp read "Updated 1 min ago", so polling had resumed.
  - **To fix later (Task 8 and the display page):** for the first ~30 s after a power cut, the page
    can be on screen with the wrong date and no data.
    - Show "Setting the clock…" until the first good poll, or until the device year is at least the
      build year.
    - Or have the kiosk treat a date-invalid error on a subresource like one on the main page.

## Discovery

Plan 02 Task 5, 2026-11-28. Read-only checks plus three reversible probes, each approved by Joe and
undone (Changes rows 11–13). The frame was on USB to the Mac the whole time.

| Check | Result |
|---|---|
| Backlight | `/sys/class/backlight/backlight`, `max_brightness` 255, at 179 (same as `ro.frameo.default.brightness`). `brightness` is `system`-owned `rw-r--r--`, so writing it needs root. |
| Thermal | `thermal_zone0` is `soc-thermal` (36.6 °C), `thermal_zone1` is `gpu-thermal` (34.4 °C). Both readable as the shell user, in millidegrees. |
| Low RAM | `ro.config.low_ram` unset |
| Keyboard | Gboard (`com.google.android.inputmethod.latin`) installed and enabled, the only IME |
| su | `/system/xbin/su`, `-rwsr-sr-x root shell`, AOSP usage line. No `/system/bin/su`. SELinux is `Permissive`. |

**su lets any app in.** Stock AOSP `su` refuses every uid but shell and root. This one doesn't:
`su <kiosk uid> /system/xbin/su 0 id` printed `uid=0`.
- Good for Task 6: the kiosk can open its `RootShell`. Task 6 Step 1 still confirms it from the
  real app process.
- For the security pass (plan 03 Task 7): any app installed on the frame can become root. The kiosk
  should stay the only third-party app.

**The Wi-Fi driver logs its keys.** The AIC Wi-Fi driver (`rwnx`, `AICWFDBG(LOGTRACE)` lines)
writes the session keys (`rwnx_send_key_add`, as `key:` hex lines) to the kernel log on every
connect.
- They're per-connection keys, not the network password.
- Since any app can get root, any app can read them. That's for the security pass too.
- Never paste this frame's `dmesg` without filtering out `key:` and `AICWFDBG` lines.

**Step 2, backlight node at 0: fully black** (Joe, dark room).
- Wi-Fi was `CONNECTED` at about 30, 60 and 95 s, and the internet was reachable at the end.
- Android kept its own setting at 179 and didn't rewrite the node during the 2 minutes.

**Step 3, Android brightness at 0: still glows.** Android clamps to
`mScreenBrightnessSettingMinimum` 20, so the node read 20/255.

**Step 4, screen sleep and wake.**
- `KEYCODE_SLEEP`: `mWakefulness=Asleep`, node at 0. Wi-Fi stayed `CONNECTED` on all 8 checks over
  2 minutes, and ADB stayed up.
- `KEYCODE_WAKEUP`: Wi-Fi `CONNECTED` at +0.1 s and the internet at +0.2 s, because it never dropped.
  The node was back at 179 by +11 s (it still read 0 at +0.1 s), with the kiosk in front.
- **Caveat:** the kernel never suspended (no `PM: suspend` lines), most likely because USB was
  attached. Off USB it may sleep deeper and drop Wi-Fi. Task 6 Step 4 and the Task 10 soak, off USB,
  should time the reconnect again.

**Step 5, PIR: none on this unit.**
- The firmware has the driver:
  - device-tree node `pir_sensor` (status `okay`) on GPIO 110 (bank 3, pin 14);
  - the `pir_sensor` driver probes at boot and logs `pir_gpio_status` about every 5 s;
  - a status file `/sys/bnd/pir_sensor_status` and a writable `/sys/devices/platform/pir_sensor/pir_sensor`,
    both 0.
- The input device named `GPIO` (`/dev/input/event0`, virtual) can only send `KEY_WAKEUP`.
- A 2-minute `getevent -lt` while Joe waved caught nothing but `gsensor` (the accelerometer, about
  65,000 events).
- The driver's status stayed 0 through the wave, and through all 26 readings while the screen was
  asleep. Nothing woke the screen. It read 1 only from about 10 s to 20 s after boot.
- GPIO 110 read `in hi` on every sample, so the pin never moved.
- Frameo turns its motion-sensor feature on only when `ro.frameo.motionsensor` is set. It isn't set on
  this unit.
- **Confirmed by Joe:** the frame has no sensor window. The firmware carries the driver, but this
  unit has no sensor fitted. The driver's writable `pir_sensor` file was left alone.

**Decision record (Step 7)**
- **Dark order for Task 6:** `--es dark_order backlight-root,screen-sleep` and
  `--es backlight_path /sys/class/backlight/backlight/brightness`.
  - `backlight-root` is the only method that gave a fully black panel with Wi-Fi up.
  - `screen-sleep` is the fallback: it's black and woke fast here, but off USB it's unproven.
  - `brightness-zero` stays out because it glows at 20/255. That's the same as `min-brightness`,
    which fails the "no glow at 2 a.m." anti-goal and needs Joe's explicit yes.
- **PIR kind for Task 7:** `none` (no sensor window). Presence comes from touch only on this unit.
- **Thermal path:** `/sys/class/thermal/thermal_zone0/temp` (`soc-thermal`).
- **Keyboard:** OK. Gboard is there, so plan 01 Task 20's in-page keyboard fallback isn't needed here.

## Dark at night

Plan 02 Task 6, 2026-11-28. Changes rows 14–21. The kiosk goes dark with `backlight-root`, which
writes the backlight node through `su`. `brightness-zero` and `min-brightness` glow, and
`screen-sleep` isn't active (see below).

| Check | Result |
|---|---|
| Root from the app (Step 1) | `rootprobe=true`. On start the kiosk logs `Dark strategy: backlight-root (order backlight-root,screen-sleep)`. |
| Going dark (Step 4) | Node at 0 within 0.5 s. It held 0 for 2 minutes with no rewrite by Android, and was back at 179 at 120.0 s. Wi-Fi stayed `CONNECTED`, since the screen never sleeps. Same result again on the fixed build. |
| Power cut while dark (Step 5) | The kiosk process was up at 33 s of uptime and logged `Restore on start: DARK` 4.5 s later. The node read 0 within 5.6 s of the kiosk starting, so `su` answered fine at cold boot. The wake alarm fired on time after the reboot. |
| Power cut with no internet | Dark again, and woken by the backstop after the planned 300 s. See below. |

The page appeared about 0.4 s before the node was seen at 0 after the power cut, so a very short
bright blink at boot is possible. It isn't confirmed by eye yet.

**No clock battery.** The `rk808-rtc` clock chip loses its time with the power.
- At cold boot the kernel reads 2017-08-04 from it, and Android raises that to its build-date
  floor, 2026-04-20.
- Network time lands about 5.5 s after the kiosk starts, so after restore-on-start has run.
- The first build compared its saved wake time with the April clock. A power cut during a network
  outage would have kept the panel dark until the network came back: the wake alarm sat 223 days
  out.
- **Fix (`bf80312`):** the kiosk saves when each dark period started. After a restart, a clock that
  reads earlier than that is untrusted. The kiosk still goes dark, and also arms a backstop on the
  time since boot, for the planned dark length (at most 24 h).
- **Check:** Wi-Fi off, dark for 5 minutes, clock and clock chip set back to April 20, then reboot.
  - Dark again at 37 s of uptime, with `Clock untrusted after restart; wake backstop armed for 299 s`.
  - Awake at 179 exactly 300 s later, with the clock still at April 20 and no network.
  - With Wi-Fi back on, the clock and the clock chip were right again within 6 s. The original
    alarm then fired and left the panel alone.
- **Trade-off:** after a night power cut with no internet, the frame can wake up to one night's
  length late.
- **TLS while the clock is wrong:** a page request failed with `ERR_CERT_DATE_INVALID`
  (`net_error -201`) before network time landed, and the kiosk blocked it. The page has to retry
  once the clock is right. Task 9 and the soak should check that it does.

**ScreenAdmin is not active.**
- `screen-sleep` needs it. But the kiosk isn't a test-only app, and Android 8.1 refuses
  `dpm remove-active-admin` for any other kind.
- The only undo would be by hand in Settings, so it stays off until there's a tested way back.
- `backlight-root` passed, so the fallback isn't needed on this unit.

## Presence

Plan 02 Task 7, 2026-11-28. Changes rows 22–23. PIR kind is `none` (see Discovery), so presence
on this unit is touch only. **The walk-up shot is lost** (PRD §13): the frame can't light up as
someone approaches, only when they touch it.

Joe wasn't present, so the touches were injected with `adb shell input tap`. A real finger is
still to be checked.

| Check | Result |
|---|---|
| 5 taps over 20 s | 5 `presence` events, about 5 s apart. |
| Rapid taps | Each `input tap` takes about 0.5 s to launch, so 5 taps took about 5 s. They gave 3 events, 2.5 s apart. The debounce let none through within 2 s. |
| 2 minutes, no touch | 0 events. |
| A tap while dark | The touch reached the kiosk at `.492` and `Presence wake to level 179` was logged at `.517` (25 ms), well inside PRD F8's 1 s. The tap ended the dark period, and no wake alarm was left pending. |

A touch that starts while the panel is dark is consumed, so a blind tap can't press anything on
the page. The page still gets the presence event.

## Bridge and health

Plan 02 Task 8, 2026-11-28. Changes rows 24–25. This was checked over the WebView's DevTools
protocol (`adb forward`), with page URLs masked.

| Check | Result |
|---|---|
| The page uses the bridge | About 2 s after the kiosk started at 22:56, the display page called `goDark` with a wake 25,436 s out, 06:00:00 exactly. The panel went to 0 for the night with no help from us. |
| `getHealth()` | `{"socTempC":41.8,"freeMemMb":642,"uptimeS":1966,"kioskVersion":"0.3.0","pir":"none","darkStrategy":"backlight-root"}`: all six contract keys. |
| `version()` | `"0.3.0"` |
| Foreign origin (`https://example.com`) | `setBrightness(10)` returned `false` and `getHealth()` returned `"{}"`. Each logged `bridge-denied https://example.com` (origin only), and the panel stayed at 0. |
| Back on the display page | The bridge was present again, and the page re-armed its 06:00 wake. |

The display page now carries `Content-Security-Policy: frame-src 'none'` as a meta tag, so no
embedded frame can reach the bridge. **It isn't deployed to the Worker yet.**

The undo APKs for rows 14, 17, 22 and 24 are in `~/Projects/homeboard/private/kiosk-undo/`, which is
gitignored.

## Restart guarantees

Plan 02 Task 9, 2026-11-28. Changes rows 26–30. It ran at night with the panel dark, which is when
a crash is most likely (Android's low-memory killer). The checks covered the panel staying dark
through recovery too.

- **Renderer mode (Step 1):** `dumpsys webviewupdate` reports `Multiprocess enabled: true`.
  - The renderer runs as `com.android.webview:sandboxed_process0`, with its own PID.
  - `ro.config.low_ram` is unset, so there's no whitelist step.
  - A renderer crash reaches `onRenderProcessGone` and leaves the kiosk process alone.
- **Renderer crash (Step 3):**
  - `chrome://crash` was followed 2.1 s later by `Renderer gone (didCrash=true), recreating`, in the
    same kiosk PID.
  - The dark period was restored at once, and the page re-armed its 06:00 wake 3.3 s after the
    crash.
  - The panel never lit.
  - Five renderer deaths in 10 minutes switch to a backoff: the offline screen, then retries at
    60 s, doubling to 15 minutes.
- **App crash (Step 4), first build: failed.**
  - The kiosk passed the crash on to Android, which showed its "Application Error" dialog. That
    held the crashed process until the dialog timed out after exactly 5 minutes.
  - The panel was dark, so the dialog was invisible. The relaunch alarm couldn't run in the stuck
    process.
  - Android also cleared the kiosk's preferred Home setting. The kiosk is the only Home left, so it
    still resolved.
  - While it was stuck, the page's once-a-minute bridge calls were refused (`bridge-denied ?`),
    because the UI thread couldn't answer within 2 s.
- **App crash after the fix (`e497705`):**
  - The kiosk logs the stack trace, schedules its relaunch and ends its own process.
  - The new process was in front 1.1 s later and restored the dark period, with no dialog.
  - Home still resolves to the kiosk, and the panel never lit.
  - After 5 crashes in 10 minutes it hands the crash to Android instead, so Android's own
    crash-loop handling applies.
- **Test tip:** `am crash app.homeboard.kiosk` crashes the sandboxed renderer, which runs on the
  kiosk's behalf, not the app. Crash the app by its PID.

## Final review fixes

Kiosk 0.4.0, 2026-11-28 to 29. Changes rows 31–33. The whole-branch review found five issues that
only show across tasks. All five are fixed, and these were checked on the frame at night:

| Check | Result |
|---|---|
| Night tap wakes to the page's night level | The first tap after the bridge arrived woke to 179 (the level saved from before it existed), and the page set 40 within a second. After that, a tap logged `Presence wake to level 40` 18 ms after the touch. The page held 40 for its 60 s night wake, then called `goDark` at 00:00:09, and the panel went to 0 with the 06:00 wake re-armed. |
| A `javascript:` link sent by intent | Ignored: `Ignoring a non-web intent link (only http and https load)`. |
| App crash by PID | Back dark, with exactly one kiosk activity (no second dashboard task). |
| `goDark` with Settings on top | Returned `false`, with `goDark refused: kiosk not in front`. After Home, one kiosk activity again, and the panel was still dark. |
| `remove_screen_admin` | Logged that the screen admin isn't active, so nothing changed. This is now the tested way back if ScreenAdmin is ever activated. |
| Clean reboot at night | Dark again about 3 s after the kiosk started, with the 06:00 wake re-armed. One kiosk activity, Wi-Fi connected, the navigation service still on. |

**Not checked on the frame yet:**
- a real finger, including the two-finger hold on a dark panel;
- the controls dialog closing itself after 60 s;
- the Dashboard button from Settings;
- the last-resort wake through window brightness. It only runs if every strategy fails, and testing
  it would mean breaking `su`.

The display page's CSP is now `frame-src 'none'; object-src 'none'; base-uri 'none'`. **It isn't
deployed to the Worker yet.**
