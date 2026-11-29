# Homeboard kiosk navigation

Forked from Wes Bos's Home HQ kiosk (MIT); see [NOTICE](NOTICE).

> **On the SSA RK3326 frame that Homeboard's setup guide covers,** install nothing but the kiosk
> ([CLAUDE.md](../CLAUDE.md#the-frame-is-hostile-hardware)), and treat every command here as a write
> that needs a yes and its undo first. Notes about other frames (PF1007L, Android 6, a second
> launcher, changing the time zone) come from upstream and don't apply to it.

Hold two fingers still on the dashboard for 1.5 seconds to open the native controls. Keep the
fingers at least an inch (about 2.5 cm) apart: on PF1007L frames the `gslX680` touchscreen reads
closer fingers as one touch.

- **Open launcher** opens another installed Home app, such as Rootless Launcher.
  If none is available, it opens Android Settings.
- **Android settings** opens the device's Settings app.
- **Wi-Fi settings** opens Android's Wi-Fi list directly.
- **Reload dashboard** loads the saved dashboard URL again, whatever page is showing.
- **Back to dashboard** dismisses the controls.

The controls close by themselves after a minute, so a dialog left open can't sit over the panel
once it goes dark for the night.

## Configuration over ADB only

Every setting and test switch below goes to `app.homeboard.kiosk/.ConfigActivity`, never to
`MainActivity`. `ConfigActivity` requires `android.permission.DUMP`, which the ADB shell holds and an
ordinary app can't get without ADB (`pm grant`), so no ordinary app on the frame can repoint, darken
or reconfigure the kiosk (root still can, and on the SSA frame any app can get root). It shows
nothing: it hands the extras to the dashboard and brings it to the front (through its Home intent
once the kiosk is Home), the way `am start -n .../.MainActivity` with the same extras did before
0.5.0.

`MainActivity` (the launcher entry and the `.Home` alias) ignores every extra and data URI, and no
longer offers itself for other apps' `http`/`https` links, so the kiosk is not a browser for the
frame. To bring the dashboard back once the kiosk is Home, press Home
(`adb shell input keyevent KEYCODE_HOME`) or send the Home intent
(`adb shell am start -a android.intent.action.MAIN -c android.intent.category.HOME`). Before it's
Home, `adb shell am start -n app.homeboard.kiosk/.ConfigActivity` with no extras does it. Don't
start `MainActivity` by name on a frame where the kiosk is Home: Android 8.1 puts it in a second
task beside the Home one, and two dashboards run side by side. An unknown extra sent to
`ConfigActivity` is logged (`Ignoring an unknown config extra`) and dropped.

WebView remote debugging is on only after `adb shell am start -n app.homeboard.kiosk/.ConfigActivity
--ez debug true`; any other launch of the dashboard (Home, a config command without it) turns it off.

From 0.5.0, an old command such as `am start -n app.homeboard.kiosk/.MainActivity --es url ...`
still opens the dashboard but changes nothing.

## Dashboard URL

An APK built with `KIOSK_SITE` (for example `KIOSK_SITE=kiosk/hello ./kiosk/build.sh`) serves that
folder at `http://127.0.0.1:8765/` and opens it by default. Without `KIOSK_SITE`, nothing is served at
that address, so save a dashboard URL. To show a hosted dashboard, save its URL once:

```sh
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url https://your-dashboard/
```

Every later launch, including after a reboot, opens the saved URL. To show a page once without
saving it, pass it with `-d <url>` instead of `--es url`.

Both must be `https`, or plain `http` to exactly `127.0.0.1` (the bundled site); anything else is
logged and ignored. That rules out a `javascript:`, `file:`, `content:`, `data:` or `intent:` URL,
and an `http://` dashboard on the network: the bridge trusts the saved origin, and on the Wi-Fi
anyone can answer for an `http` one. The network security config blocks cleartext to every host
but `127.0.0.1` as well, so a frame that saved such a URL before 0.5.0 shows "Can't reach the
dashboard" until you save an `https` one. WebView file and content access are off.

The kiosk still trusts user-installed CAs, on purpose: the plan for the 2028-01-28 expiry of the
GlobalSign cross-signature is to add current roots to the user store without a `/system` write. So
anyone who can add a user CA (through Android Settings, which the two-finger controls open) can
intercept the display's traffic.

## A page bundled in the APK (no server)

A static page can ship inside the APK instead of being hosted. Build with `KIOSK_SITE` set to a
folder that has an `index.html`:

```sh
KIOSK_SITE=/path/to/site ANDROID_HOME=/path/to/android-sdk bash kiosk/build.sh
adb install -r kiosk/build/homeboard-kiosk.apk
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url 'http://127.0.0.1:8765/'
```

Homeboard answers `http://127.0.0.1:8765/` from those files itself. Nothing listens on the port, no
other machine is needed, and the page loads without Wi-Fi. Every other URL, including the page's
own API calls, goes to the network as usual. ES modules work, which a `file://` page can't do, and
`localStorage` belongs to the `http://127.0.0.1:8765` origin. A query string
(`http://127.0.0.1:8765/?room=kitchen`) reaches the page unchanged; quote the URL in `adb shell`.
Don't put API keys or tokens in the bundled files or the saved URL: anyone with ADB on the frame
can read them, and so can any page shown at that origin. Keep them on a server
([building-for-the-frame.md](https://github.com/wesbos/photo-frame-dashboard/blob/f1e0820918c926396e0ccafb4839568825f63edc/docs/building-for-the-frame.md)).
To change the page, rebuild and `adb install -r`. Without `KIOSK_SITE` the APK bundles nothing
and the address answers 404.

## Start at boot

To have the frame boot into the dashboard, make the kiosk its Home app. Installing the kiosk
does not offer it as a Home app, so nothing changes until you run:

```sh
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez home true
adb shell cmd package set-home-activity app.homeboard.kiosk/.Home
```

Wait about 30 seconds before rebooting. Android saves the Home alias a few seconds later, and on
a PF1508 (Android 15, #167) a reboot 2 seconds after these commands turned the alias back off, so the
frame booted into the previous Home app. The same delayed save lost a `pm disable-user` on a
Pastigio FRAME156 (#139).

Android 6 frames (PF1007L, BIUFRAME) don't have `cmd package set-home-activity`. After the first
command, open the Home chooser instead, then tap **Homeboard** and **Always** on the frame. Keep
another launcher installed so **Open launcher** has somewhere to go.

```sh
adb shell am start -a android.intent.action.MAIN -c android.intent.category.HOME
adb shell 'grep -A2 "<preferred-activities" /data/system/users/0/package-restrictions.xml'   # check it stuck
```

The kiosk then opens the saved URL at boot, and the Home button returns to it. If the page
fails to load at boot because Wi-Fi isn't up yet, the kiosk keeps retrying. In the controls,
**Open launcher** skips the kiosk and opens another Home app. To undo, pick another Home app in
Settings → Apps → Default apps, then run the first command with `--ez home false`.

## Screen density

The dashboard is laid out for 1280×800 at density 160. Most 1280×800 frames ship at 160, but a VESWWE
`DP101` shipped at 190 and the bottom of the dashboard was cut off
([veswwe-dp101.md](https://github.com/wesbos/photo-frame-dashboard/blob/f1e0820918c926396e0ccafb4839568825f63edc/docs/veswwe-dp101.md)). Check with `adb shell wm density`. If it isn't 160:

```sh
adb shell wm density 160      # undo: adb shell wm density reset
```

Android's own menus get smaller too. The setting survives a reboot.

## Frames without Home or Back buttons

Some frame firmware omits Android's navigation bar. The two-finger gesture only
works inside Homeboard, so it cannot bring you back from another app's settings.

Enable **Homeboard navigation** in Android **Settings → Accessibility**. The
optional service adds floating **Back** and **Dashboard** buttons outside Homeboard:

- **Back** performs Android's normal Back action.
- **Dashboard** returns directly to Homeboard, keeping the current dashboard URL. It goes back to
  the Home task (Settings and Wi-Fi opened from the controls run in their own task), so it never
  starts a second dashboard.
- Drag the dots to move the buttons. Their position is saved.

The buttons hide while Homeboard is active and return when you leave it. Android
keeps the service enabled across reboots. It requests no accessibility events or
screen-content access and does not require root. Disable **Homeboard navigation**
in Accessibility settings to remove the buttons.

On a PF1007L (`20260519` firmware), the vendor `BackgroundManagerService` dropped the
service from the enabled list after every `adb install -r` or force stop of Homeboard, so the
buttons silently disappeared. To have Homeboard put the service back each time it starts, grant
it this permission once:

```sh
adb shell pm grant app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS
```

With the grant, Homeboard also rebinds the service if it is still listed but not running, which is
what Android 6 leaves behind when Homeboard's process is killed. If the buttons keep disappearing
whenever you leave Homeboard, the firmware may be killing every app you switch away from; see
[the Denver PFF-1015 notes](https://github.com/wesbos/photo-frame-dashboard/blob/f1e0820918c926396e0ccafb4839568825f63edc/docs/denver-pff-1015.md#low-ram-mode-kills-every-app-you-leave).

The grant survives updates. To turn the buttons off for good, revoke it first
(`pm revoke` with the same arguments), then disable the service in Accessibility settings.

January `20260113` firmware was also observed keeping a navigation service in the selected
list but resetting `accessibility_enabled` to `0` after boot. With the same optional grant,
Homeboard repairs either state when it starts, without rewriting an already selected list.
This reset was measured with a separate navigation app; the Homeboard change has host regression
coverage but has not been installed on that unit. See the
[January report](https://github.com/wesbos/photo-frame-dashboard/blob/f1e0820918c926396e0ccafb4839568825f63edc/docs/allwinner-a33-pf1007l.md#9-january-unit-remote-management-and-background-services).

Keep an ADB connection available while enabling the service on a frame with no
other way back. If needed, return to the kiosk with:

```sh
adb shell am start -n app.homeboard.kiosk/.ConfigActivity   # no extras; works before and after it's Home
adb shell input keyevent KEYCODE_HOME                        # once the kiosk is Home
```

This service supplies navigation controls only. To start the dashboard at boot,
make Homeboard the default Home app (see [Start at boot](#start-at-boot)).

To build your own dashboard for a PF1007L frame, see
[building-for-the-frame.md](https://github.com/wesbos/photo-frame-dashboard/blob/f1e0820918c926396e0ccafb4839568825f63edc/docs/building-for-the-frame.md): what WebView 106 supports,
what to avoid, and how to test on the frame.

## When the dashboard can't load

If the dashboard fails to load, Homeboard covers WebView's error page with its own
screen. The error page would print the full URL, including any token in it.

- **No Wi-Fi:** "Connect to Wi-Fi?" with an **Open Wi-Fi settings** button.
- **Wi-Fi is up but the dashboard is unreachable:** "Can't reach the dashboard".

- **Certificate error:** never bypassed. If the error is about the date, the screen says
  "Setting the clock…". Frames with no clock battery start with an old date after a power cut
  (a Runxion SSA ZN-DP1002 came up on May 14, 2021), so every HTTPS certificate fails until
  network time arrives, about 20 seconds after Wi-Fi joins.

Homeboard keeps retrying every 5 seconds, and retries at once when Wi-Fi connects or the clock
changes. The screen disappears once a load succeeds. Wi-Fi settings open only when tapped,
because Wi-Fi is often still connecting for the first minute after boot.

On frames without a navigation bar (most PF1007L units), set up the navigation service in
[Frames without Home or Back buttons](#frames-without-home-or-back-buttons) first. Otherwise
**Open Wi-Fi settings** leaves no way back to the dashboard.

## Time zone

After changing the frame's time zone over ADB (`setprop persist.sys.timezone <zone>` and
`service call alarm 3 s16 <zone>` on Android 6; the transaction number differs on other versions), restart the kiosk. Until then the page keeps the old zone,
while `date` on the frame already shows the new one:

```sh
adb shell am force-stop app.homeboard.kiosk
adb shell am start -a android.intent.action.MAIN -c android.intent.category.HOME   # the kiosk is Home
```

Seen on an Android 6 Runxion (WebView 107). Changing the zone in Android Settings has not been
compared.

## Dark at night

`Darkness` sets the panel level (1-255) or goes dark until a wake time, using the first
strategy in `dark_order` that works on the device. Every `goDark` also sets a wake alarm; the saved
dark state survives a power cut and is re-applied when the kiosk starts (in the background, so the
page load isn't held up). Strategies, by wire name: `backlight-root` (writes 0 to the backlight
node through `su`), `brightness-zero` (Android brightness; glows on frames that clamp it),
`screen-sleep` (device-policy `lockNow()`), `system-init` (the node is already writable because an
init script made it so; the kiosk never writes `/system`), `min-brightness` (window brightness; it
glows, so it is only used when listed).

```sh
# Both are validated and saved; an invalid value is logged and ignored. Default order is
# backlight-root,screen-sleep, and the default node is the only one under /sys/class/backlight.
adb shell am start -n app.homeboard.kiosk/.ConfigActivity \
  --es dark_order backlight-root,screen-sleep \
  --es backlight_path /sys/class/backlight/backlight/brightness
# Debug: log whether su admits the app, then go dark for 120 s. The probe runs in the background
# and su is slow, so wait about 5 s before reading the log.
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez rootprobe true
adb logcat -d -s Homeboard | grep rootprobe
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --el test_godark_ms 120000
```

`screen-sleep` needs the force-lock device admin (ask the owner first). Don't activate it on a frame
you can't reach Settings on: Android 8.1 refuses `dpm remove-active-admin` for an admin that isn't a
test admin, so the undo is in Settings.

```sh
adb shell dpm set-active-admin --user 0 app.homeboard.kiosk/.ScreenAdmin
```

Undo: **Settings → Security → Device admin apps → Homeboard → Deactivate**. Over ADB, the kiosk can
also remove its own admin; the log shows the result a moment later:

```sh
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez remove_screen_admin true
adb logcat -d -s Homeboard | grep remove_screen_admin   # ... active=false
```

`brightness-zero` needs `WRITE_SETTINGS`, granted with appops (not at runtime):
`adb shell appops set app.homeboard.kiosk WRITE_SETTINGS allow` (undo: `... default`).

The lock screen is off on the SSA frame, so the wake does not handle a keyguard; a frame with a
lock screen would show a swipe screen after waking.

## Crash recovery

- **Renderer gone** (`onRenderProcessGone`, which fires when WebView runs out of process, as on the
  SSA frame): the kiosk logs `Renderer gone (didCrash=...)`, destroys the WebView and calls
  `recreate()`. `onCreate` rebuilds the page, the `window.Homeboard` bridge and night mode from the
  saved state; the app PID stays the same.
- **App crash** (uncaught exception): the handler logs the stack trace, schedules the dashboard
  3 s later with `AlarmManager`, then ends the process itself, with no Android crash dialog (the
  dialog would keep the dead process blocked and clear the preferred Home app). The relaunch is
  the kiosk's own Home intent (the `.Home` alias; an explicit `MainActivity` start only while the
  alias is off), so it returns to the Home task instead of adding a second dashboard beside it.
  Android's Home restart brings the kiosk back in about 1 s; the alarm is the backstop. After 5 relaunches
  within 10 minutes the handler stops relaunching, logs `not relaunching` and hands the crash to
  Android, so its dialog and crash-loop handling apply and the kiosk stays down until Android
  brings Home back or the frame restarts.
- **Debug:** `--ez test_crash_renderer true` (to `ConfigActivity`) loads `chrome://crash` to kill
  the renderer. Only ADB can send it. After a renderer crash the kiosk applies the last
  configuration again without its one-shot extras (`test_crash_renderer`, `test_godark_ms`,
  `rootprobe`, `remove_screen_admin`), so WebView debugging stays as it was.

To crash the app itself, pass its pid to `am crash`. By package name (`am crash app.homeboard.kiosk`)
it crashes the WebView renderer instead on frames that run the renderer in its own process.

```sh
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez test_crash_renderer true
adb shell pidof app.homeboard.kiosk   # the app's pid, for example 1234
adb shell am crash 1234               # app crash: back in front in about 1 s
```

## Presence

A touch is presence: each `ACTION_DOWN` sends `homeboard:presence` (`detail.at`, epoch ms) to the
page, at most once per 2 s (monotonic clock), and logs `presence at=<ms> dark=<bool>`. A touch while
the panel is dark wakes it (to the last level the page set before going dark, which `goDark` keeps;
else 128) and is kept from the page through its release, so a blind tap presses nothing. The
two-finger hold still opens the controls on a dark panel (the page doesn't get that touch either).

A dark state counts only while it is live: until 10 minutes past its wake time, or for as long as
the clock is untrusted after a power cut. Once a trusted clock is later than that, the wake was lost
or kept failing. The kiosk then logs `Dark state stale`, clears the state and both alarms, and
touches reach the page again. When every strategy fails to wake the panel, the kiosk also sets
its window brightness to the level as a last resort (Android may then light the panel itself).

```sh
# Validated and saved; an invalid one is logged and ignored. A path is checked against the kind.
# Only touch runs in v1: key, getevent and sysfs are saved but log "isn't implemented" and report none.
adb shell am start -n app.homeboard.kiosk/.ConfigActivity \
  --es pir_kind getevent --es pir_path /dev/input/event3 --ei pir_keycode 100
```

## JavaScript bridge

The display page gets `window.Homeboard` (added with `addJavascriptInterface`):

| Call | Returns |
|---|---|
| `setBrightness(level)` | `true` if applied. Level is clamped to 1..255; 0 is never "dark". |
| `goDark(wakeAtEpochMs)` | `true` if dark. The wake time must be in the future and at most 24 h ahead, else `false`. Also `false` (logged as `goDark refused: kiosk not in front`) while Settings or another app is on top of the kiosk. |
| `getHealth()` | JSON with `socTempC` (null if unreadable), `freeMemMb`, `uptimeS`, `kioskVersion`, `pir`, `darkStrategy`. |
| `version()` | The kiosk's `versionName`. |

Every call first checks the page's origin (scheme, host and port) against the saved dashboard URL.
A foreign page gets `false`, `"{}"` or `""`, and the log shows `bridge-denied <scheme>://***`
(with the port if it has one; never the host, path or query). Log lines that name a URL, such as
`Saved kiosk URL:`, show it the same way. Calls run on WebView's bridge thread, and a call that
can't read the page URL within 2 s is denied.

`window.Homeboard` is exposed to every frame, but only the top page is checked. So the display page
must send `frame-src 'none'` (its `index.html` has it as a meta tag, with `object-src 'none'` and
`base-uri 'none'`). Without it deployed, a cross-origin iframe could reach the bridge.

## Build and install

Host-only navigation regression checks need Python 3 and a JDK on `PATH`:

```sh
python3 kiosk/test-navigation.py
```

Run from the repository root. The test compiles the actual repair method with settings and
permission fakes; it does not prove service binding or reboot behavior on Android.

Use JDK 17, Android build-tools 34.0.0, and platform 34. From the repository root:

```sh
ANDROID_HOME=/path/to/android-sdk bash kiosk/build.sh
adb install -r kiosk/build/homeboard-kiosk.apk
```

For the Homeboard frame, build with `KIOSK_SITE=kiosk/hello`
([docs/setup/frame.md](../docs/setup/frame.md#step-1-build-the-kiosk), Step 1). Without it, the
offline page the setup guide falls back to answers 404.

The kiosk loads the hosted dashboard over the frame's Wi-Fi. A USB
connection is only needed for installation or diagnostics, not normal use.

The kiosk targets Android 9 (SDK 28); the minimum is still Android 6 (SDK 23). Android 15
refuses to install targets below 24 (`INSTALL_FAILED_DEPRECATED_SDK_VERSION`), and Android 14
and later show a "built for an older version of Android" dialog on the first launch for targets
below 28.
