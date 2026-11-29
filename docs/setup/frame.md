# Frame setup

This guide takes an **SSA RK3326** Frameo frame (Android 8.1, WebView 106) from the box to booting
into Homeboard. It covers that board only. For any other board, stop and use Wes Bos's
[device index](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md).

Before you start:
- **Read the [rules](../../CLAUDE.md#rules) first.**
- **Every step marked Ask is a write or a risk.** Say what will change and how to undo it, then
  wait for your human's yes ([stop-and-ask points](../../CLAUDE.md#stop-and-ask-points)).
- **Keep notes as you go** in `private/frame-notes.md` (gitignored). Use the same sections as the
  reference notes, [docs/frame-notes/ssa-rk3326.md](../frame-notes/ssa-rk3326.md): Unit, Identity,
  Backup, Changes (each with its undo), Results.
- **What goes in the notes:** fingerprints and firmware versions. Never serials, MACs, SSIDs, IPs,
  hostnames, backup hashes or pairing codes.

These steps were run from a Mac with Homebrew.

## Buy

**The board you want:** "SSA RK3326", Android 8.1, with **WebView 106 already on it**.
- The same Amazon listing can ship different boards, so the [board check](#board-check) decides,
  not the brand.
- Buy where returns are easy, and run the board check inside the return window. Write the
  return-by date in the notes.
- **Ask** before buying anything.

The listings this project researched (October 2026; re-check prices and reviews):

| Listing | Price then | What's known |
|---|---|---|
| Akimart ZN-DP1002, Amazon [B083SH697H](https://www.amazon.com/dp/B083SH697H) | $69.99 | The main pick. The same model name has also shipped RK3126 boards, so the US listing is unverified |
| Runxion 10.1" Frameo, Amazon [B0FSZ86HTM](https://www.amazon.com/dp/B0FSZ86HTM) | $59.99 | The backup. Its one recorded RK3326 unit shipped WebView 61 (return it), and it has also shipped an RK3126 board |
| Humblestead, Amazon B0GHR65YYX | $49.99 | **Avoid.** It now often ships a board whose vendor app runs root commands sent from the vendor's server |

- Ordering two listings doubles the odds of the right board. Return whichever fails the board
  check.
- The reference unit matched the Akimart/Dxmart/moonka build (`OC/085013`). Which listing it came
  from isn't recorded.

**For hack night you also need a USB data cable.** The frame's own cable is power-only.
- On the reference unit, a phone's USB-C to USB-C sync cable plugged straight into a Mac's USB-C
  port worked.
- Wes's notes saw nothing over C-to-C from a Mac on their unit, so keep a USB-A to USB-C data cable
  (plus a USB-C to A adapter) as a backup.

The fridge kit (magnets, charger, long cable) is in [install.md](install.md).

### Prepare the computer

**Ask** before installing anything. On a Mac with Homebrew, run each once:

```bash
brew install android-platform-tools
```

```bash
brew install --cask android-commandlinetools temurin@17
```

```bash
sdkmanager --sdk_root="$(brew --prefix)/share/android-commandlinetools" "build-tools;34.0.0" "platforms;android-34"
```

- **Your human runs this one in their own terminal.** sdkmanager asks them to accept the Android
  SDK license, and accepting it is theirs to do. Don't pipe `yes` into it.
- Expect `adb version` to print a version and `javac -version` to print `17.x`. If `javac -version`
  isn't `17.x`, run this in the shell that runs `kiosk/build.sh`, then check again:

  ```bash
  export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
  export PATH="$JAVA_HOME/bin:$PATH"
  ```

- `kiosk/build.sh` looks for the SDK at `/opt/homebrew/share/android-commandlinetools`. Anywhere
  else, set `ANDROID_HOME`.
- The backup tool needs only Python 3.

## Board check

Offline and read-only. It's the same check as in [CLAUDE.md](../../CLAUDE.md#before-anything-which-frame),
with the details.

1. **Your human powers the frame on and skips Wi-Fi** in first-run setup. The frame must not go
   online before the vendor apps are off.
   - **If it has already been online,** your human forgets the network on the frame first, by hand
     in Frameo's Wi-Fi settings, and records that as a change. Like the sleep-mode fix under
     [Backup](#backup), it's allowed before the backup. The full board check still runs: an updater
     may have changed the firmware or added an app. **Ask** before going on.
2. **They turn on ADB:** Frameo → Settings → About → Beta Program → **ADB Access**.
3. **Connect the data cable** and run `adb get-state`.
   - Expect `device`.
   - `unauthorized` means your human accepts the prompt on the frame with **Always allow from this
     computer**; then run it again.
   - If adb says "more than one device", unplug the other device. Don't add `-s <serial>`: it puts
     the serial on screen.
4. **Run the identity checks**, all read-only:

   ```bash
   adb shell getprop ro.build.fingerprint
   adb shell getprop ro.build.display.id
   adb shell dumpsys webviewupdate | grep -i "current webview package"
   adb shell ls /system/bin/iotv
   adb shell pm list packages | grep -i -E 'aimor|qeota'
   ```

   If the WebView line prints nothing, use
   `adb shell dumpsys package com.android.webview | grep versionName`.
5. **Decide.** Keep the frame only if all four of these hold:
   - the fingerprint starts `rockchip/rk3326_go/rk3326_go:8.1.0/`, and the firmware starts
     `SSA_Frame_`;
   - the WebView is **106 or newer**;
   - `ls` says "No such file or directory";
   - the package search prints nothing. `com.efercro.os.aimor` and its updater `com.yhk.qeota` are
     the AiMOR remote-root apps; neither was on the reference unit.

**If the fingerprint doesn't start `rockchip/rk3326_go/rk3326_go:8.1.0/`, or the firmware
doesn't start `SSA_Frame_`, stop. It's a different board. Tell your human this repo's steps don't
apply, and point them to Wes Bos's device index.**

On the right board, if any of these is true, stop and tell your human to return the frame. Then
repeat with another unit.
- **`/system/bin/iotv` exists:** a hidden root agent that keeps a connection to a vendor server.
- **AiMOR is installed:** this runbook doesn't cover removing it.
- **The WebView is older than 106:** the fingerprint can't stand in for the WebView check. Both of
  these share the fingerprint prefix:

  | Sold as | Fingerprint build | Firmware | Stock WebView |
  |---|---|---|---|
  | Akimart, Dxmart, moonka | `OC/085013` | `SSA_Frame_20260420` | 106: keep |
  | Runxion | `OC/101841` | `SSA_Frame_20250928` | 61: return it |

  Getting from 61 to 106 means swapping the WebView in `/system`, which this repo never does.

**Record** the fingerprint, firmware, WebView version and the two "not found" results in the notes.
The reference unit's results are under Identity in
[the frame notes](../frame-notes/ssa-rk3326.md#identity).

## Backup

**No write to the frame happens before this prints `BACKUP VERIFIED`.** If your human asks to skip
it, say no and explain why: the backup is the one copy of the firmware if something goes wrong.

What it does (`tools/frame-backup.py`):
- It's read-only, though it reads as root (`su 0`). Nothing is written to the frame.
- It streams the boot area and every partition except `userdata` with `su 0 dd`, in 64 MiB chunks.
- It checks each region three ways, all of which must match: the hash of the stream, the frame's
  own `sha256sum`, and a hash of the gzip read back from disk. It also refuses known bad-read
  blocks (`0xCC`).
- It writes one `.img.gz` per region and a `manifest.json` to a new, owner-only folder.

Run it into a new folder **outside any git checkout**, as the tool itself says: a `git clean -x`,
a deleted clone or a worktree cleanup would take the only verified backup with it. The folder
mustn't be inside a cloud-synced one either (on a Mac, Desktop and Documents may sync to iCloud).
From the repo root:

```bash
python3 tools/frame-backup.py --out ~/homeboard-backups/ssa-<YYYYMMDD>
```

What it prints:
- **Success:** `BACKUP VERIFIED <n> regions <bytes> bytes`. On the reference unit:
  `BACKUP VERIFIED 16 regions 3414687744 bytes`, in about 5 minutes, 589 MB gzipped.
- **Anything else is a stop.**
  - Exit code 1 means a check failed; the message names the region.
  - Exit code 2 means the folder already exists or is inside a Claude worktree. Pick a new folder
    outside any git checkout.

**If it fails partway with a short chunk and the frame drops off USB:** the reference unit's first
attempt did exactly this.
- **The cause was Frameo's sleep schedule.** A frame that has never been online thinks it's the
  firmware date, early in the morning. That's inside Frameo's night window, so Frameo put the frame
  to standby, and standby took USB down.
- **The fix is a change, so Ask.** Your human turns Frameo's sleep mode off on the touchscreen
  (Frameo settings → sleep mode → off).
  - It's one of only two changes allowed before a verified backup (the other is forgetting Wi-Fi
    on a frame that has already been online; see the [board check](#board-check)). Both are
    Frameo settings your human makes by hand, not ADB writes.
  - Record it as the first change.
  - Its undo is switching sleep mode back on. That's moot once Frameo is disabled.
- **Then run the backup again** into a new folder.

After it's verified:
1. Copy the whole folder to a second place on the same computer, also outside any git checkout and
   any cloud-synced folder, and check the copy.
2. Never upload it or let it leave that computer. It's the whole firmware.
3. Record "verified", the region count and the total bytes in the notes. **Never the hashes.**

This backup has never been restored onto this board. It's insurance, not a tested way back. The
way back is the undo list in [Recovery](#recovery), and most of it is written down, not yet run. On
the reference unit the frame notes record only these undos as run: the root backlight write,
Android brightness, screen sleep, WebView debugging, the kiosk URL, and the kiosk's own wake ending
a test dark period. The rest, including re-enabling the vendor apps, giving Home back to Frameo,
revoking the grant, turning the navigation service off, forgetting Wi-Fi, uninstalling the kiosk
and going back to an earlier kiosk, are written down, not yet run. Writing the backup onto
the frame would be a flash write, which is outside this repo.

## Hack night

This is plan 02 Task 4, generalized; the reference unit's run is in
[the frame notes](../frame-notes/ssa-rk3326.md#changes).
- Steps 1–5 happen with Wi-Fi still off.
- Each step is: Ask, run it, read it back, record it with its undo.
- Undo in reverse order (see [Recovery](#recovery)).

**Kiosk settings go to `.ConfigActivity`, over ADB only.** From kiosk 0.5.0, every setting and
test switch (`--es`, `--ez`, `--el`, `--ei`) goes to `app.homeboard.kiosk/.ConfigActivity`.
- It's protected by `android.permission.DUMP`, which the ADB shell holds and an ordinary app on the
  frame doesn't. So no ordinary app on the frame can repoint, darken or reconfigure the kiosk (root
  still can, and on this board any app can get root).
- It shows nothing. It hands the settings to the dashboard and brings it to the front.
- `.MainActivity` ignores every extra.
- **To bring the dashboard back** once the kiosk is Home (Step 4 on), press Home:
  `adb shell input keyevent KEYCODE_HOME`, or send the Home intent,
  `adb shell am start -a android.intent.action.MAIN -c android.intent.category.HOME`. Before
  Step 4, Home is still Frameo, so use `adb shell am start -n app.homeboard.kiosk/.ConfigActivity`
  with no extras instead.
- **Never start `.MainActivity` by name once the kiosk is Home.** Android 8.1 puts it in a second
  task beside the Home one, and two dashboards run side by side until a reboot.
- Older commands that send extras to `.MainActivity` open the dashboard but change nothing (and,
  once the kiosk is Home, open that second dashboard). The reference unit's history rows, plan 02
  and anything written before 0.5.0 use that old form.
- See [kiosk/README.md](../../kiosk/README.md#configuration-over-adb-only).

**The kiosk saves only `https://` URLs, or plain `http://127.0.0.1`** (the bundled offline page).
It ignores and logs anything else: an `http://` address on your network, `localhost`, or a
`javascript:` or `file:` URL.

### Step 1: Build the kiosk

This builds it with the offline page bundled. Nothing touches the frame yet.

```bash
KIOSK_SITE=kiosk/hello ./kiosk/build.sh
```

- Expect `Built kiosk/build/homeboard-kiosk.apk`.
- The APK serves `kiosk/hello` at `http://127.0.0.1:8765/`. That's the offline page for Steps 2–5,
  and the place to fall back to later.
- `build.sh` signs the APK with `~/.android/debug.keystore`, making one on the first build.
  Android only installs an update signed with the same key, so keep that file.
- Record in the notes the commit it was built from (`git rev-parse --short HEAD`) and its
  versionCode (`grep -o -- '--version-code [0-9]*' kiosk/build.sh`). The undo for a later kiosk
  update is built from that commit ([Kiosk extras](#kiosk-extras) step 8).

### Step 2: Install the kiosk (Ask)

```bash
adb install -r kiosk/build/homeboard-kiosk.apk
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url http://127.0.0.1:8765/
```

- **Expect:** "Hello from Homeboard" fills the screen.
- **Undo:** `adb uninstall app.homeboard.kiosk`

### Step 3: Secure the way back (Ask)

1. **By hand, your human:** hold two fingers still on the screen for 1.5 s, at least an inch
   apart. Then Android settings → Accessibility → **Homeboard navigation** → on.
2. Grant the permission that lets the kiosk keep that service on:

   ```bash
   adb shell pm grant app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS
   ```

3. Read both back:

   ```bash
   adb shell settings get secure accessibility_enabled
   adb shell dumpsys package app.homeboard.kiosk | grep WRITE_SECURE_SETTINGS
   ```

   Expect `1`, and `granted=true`.
4. **By hand, your human:** a two-finger hold → Android settings → Apps opens the app list.
   Outside Homeboard, floating **Back** and **Dashboard** buttons show, and Dashboard returns to the
   hello page.

Write "way back verified" in the notes. **Don't go on to Step 4 until it is.**

**Undo:** `adb shell pm revoke app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS`, then
turn Homeboard navigation off in Accessibility. Revoke first: with the grant, the kiosk turns the
service back on.

### Step 4: Make the kiosk Home (Ask)

First record the current Home, which the undo needs. This is read-only:

```bash
adb shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME
```

On the reference unit it was `net.frameo.frame/.ui.activities.AWaitForDeferredInitCompleted`.

The kiosk's `.Home` alias ships disabled, and Android 8.1 refuses a Home that doesn't resolve, so
turn it on first:

```bash
adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez home true
adb shell cmd package set-home-activity --user 0 app.homeboard.kiosk/.Home
```

- **Expect** `Success`.
- **Wait 30 s before any reboot.** Android saves the setting a few seconds later, and an early
  reboot has lost it on other frames.
- **Read it back** after 30 s: the `resolve-activity` command now names `app.homeboard.kiosk/.Home`.
  The Home key, or the floating Dashboard button, returns to the kiosk.
- **Undo** (only while Frameo is enabled):
  `adb shell cmd package set-home-activity --user 0 <the Home you recorded>`, then
  `adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez home false`.

### Step 5: Disable the vendor apps (Ask, one at a time)

Write each undo first: `adb shell pm default-state --user 0 <package>`.

```bash
adb shell pm disable-user --user 0 com.adups.fota
adb shell pm disable-user --user 0 android.rockchip.update.service
adb shell pm disable-user --user 0 net.frameo.frame
```

- Each prints `new state: disabled-user`. Frameo exits, and the kiosk stays in front.
- Then poll until all three show `enabled="3"`:

  ```bash
  adb shell su 0 cat /data/system/users/0/package-restrictions.xml | grep -E 'frameo|fota|rockchip.update'
  ```

- **Ask**, then flush and reboot. A quick reboot, before the file showed `enabled="3"`, undid this
  on two units in Wes's notes.

  ```bash
  adb shell sync
  adb reboot
  ```

After the reboot, check all of these:
- the same `grep` still shows `enabled="3"` for all three;
- `adb shell pidof net.frameo.frame` prints nothing;
- the kiosk came up by itself at the hello page;
- `adb shell settings get secure accessibility_enabled` still prints `1`.

**The frame doesn't join any network until all of that holds.**

### Step 6: Go online (Ask)

This step needs the Worker deployed ([Deploy](cloudflare.md#deploy)). If it isn't yet, stop after
Step 5. The frame can wait offline on the hello page.

1. **Router (if it can).** If your human's router can block a host by name, block
   `imsconnect.efercro.com` and port 7806, the AiMOR vendor server. The reference unit's router
   couldn't. AiMOR wasn't installed there, and the guest network keeps the frame off the main LAN.
2. **Save the hostname, off camera, once.** If [Deploy](cloudflare.md#deploy) hasn't already, put
   the bare hostname (no `https://`, no path) in `private/hb-host.txt`, so it never appears in a
   command line. Check it without printing it:

   ```bash
   test -s private/hb-host.txt && echo ok
   ```

3. **Join Wi-Fi.** Your human joins the **IoT or guest network** by hand: two-finger hold → Wi-Fi
   settings. Never write the network name down.
   - The frame has no clock battery. Until network time arrives, the kiosk may show "Setting the
     clock…". On the reference unit that took under a minute.
4. **Prove HTTPS works:**

   ```bash
   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url "https://$(cat private/hb-host.txt)/api/health"
   ```

   - Expect `{"ok":true,...}` on the screen. The first load can take about 10 s.
   - Then check the WebView is still 106.x:
     `adb shell dumpsys webviewupdate | grep -i "current webview package"`.
5. **Save the display URL:**

   ```bash
   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url "https://$(cat private/hb-host.txt)/display/"
   ```

   - Expect **Pair this frame** with "On your phone, open Devices and tap Pair a frame."
   - Your human arms pairing on the phone. Within about 10 s the frame shows a code; check who's
     asking, then approve it ([how](cloudflare.md#pair-the-frame)).
6. **If 4 or 5 doesn't load** (the kiosk's "Can't reach the dashboard" screen, an error, or a login
   page), put the kiosk back on the offline page and look into it:

   ```bash
   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url http://127.0.0.1:8765/
   ```

   - Things to check: the hostname in `private/hb-host.txt`, and whether Access covers a path it
     shouldn't ([Access](cloudflare.md#access)).
   - Don't start Step 7 until the display loads.

**Undo for 4–5:** the offline-page command above. **Undo for 3:** forget the network in Wi-Fi
settings.

### Step 7: Power-cut test (Ask)

Your human pulls the power, waits about 10 s and plugs it back in. With no touches, expect boot,
maybe "Setting the clock…", then the calendar, within 2 minutes.
- **Record the time.** The reference unit was back in 54 s.
- **Known gap:** for the first ~30 s after a power cut, the page can show the wrong date and no data
  until the clock is set. It recovers by itself.

## Discovery

This is plan 02 Task 5, generalized. It confirms your unit matches the reference unit, so the
kiosk's defaults fit.
- Read-only, except where marked Ask.
- Keep the frame on USB.
- Record every result under Discovery in the notes.

1. **Backlight node** (read-only):

   ```bash
   adb shell 'for d in /sys/class/backlight/*; do echo $d $(cat $d/max_brightness) $(cat $d/brightness); done'
   ```

   - The reference unit: `/sys/class/backlight/backlight 255 179`.
   - Write the current level down. It's the undo for step 2.
2. **Root backlight at 0 for 2 minutes (Ask).** This is the strategy the kiosk uses on this board.

   ```bash
   adb shell "su 0 sh -c 'echo 0 > /sys/class/backlight/backlight/brightness'"
   ```

   - During the 2 minutes, check Wi-Fi with the command below. It prints only the state, never the
     network name. Expect `CONNECTED`.

     ```bash
     adb shell dumpsys wifi | grep -m1 mNetworkInfo | grep -o 'state: [A-Z/_]*'
     ```

   - Your human looks at the panel in a dark room: dark, or does it glow?
   - **Undo:**
     `adb shell "su 0 sh -c 'echo <recorded level> > /sys/class/backlight/backlight/brightness'"`.
     A reboot also restores it.
   - The reference unit went fully black, with Wi-Fi connected throughout.
3. **Only if step 2 glows or drops Wi-Fi:** stop and show your human. With their yes, probe the two
   other strategies, one at a time ([kiosk/README.md](../../kiosk/README.md#dark-at-night) has the
   details):
   - **Android brightness 0 (Ask).**
     - Record the current values first: `adb shell settings get system screen_brightness_mode` and
       `adb shell settings get system screen_brightness`.
     - Then run `adb shell settings put system screen_brightness_mode 0` and
       `adb shell settings put system screen_brightness 0`. Your human checks for glow.
     - Undo: put both recorded values back.
     - On the reference unit it still glowed: Android clamps it to 20/255.
   - **Screen sleep (Ask).**
     - Run `adb shell input keyevent KEYCODE_SLEEP`, and check the Wi-Fi state (the command above)
       a few times over 2 minutes.
     - Then run `adb shell input keyevent KEYCODE_WAKEUP`, and time how long Wi-Fi takes to show
       `CONNECTED`. That key press is also the undo.
     - On the reference unit Wi-Fi stayed up, but only while on USB. Off USB it may sleep deeper and
       drop Wi-Fi.

   If neither gives a dark panel with Wi-Fi up, every remaining option either glows
   (`min-brightness`) or writes `/system` (`system-init`, not part of this repo). Your human
   decides; don't pick for them.
4. **Thermal** (read-only, no `su`):

   ```bash
   adb shell cat /sys/class/thermal/thermal_zone0/type /sys/class/thermal/thermal_zone0/temp
   ```

   - The reference unit: `soc-thermal`, in millidegrees.
   - The kiosk always reads zone 0 for the SoC temperature. If zone 0 isn't `soc-thermal` here, note
     it: the heat alert would watch the wrong sensor.
5. **Low RAM:** `adb shell getprop ro.config.low_ram`.
   - The reference unit: unset.
   - If it prints `true`, stop and ask. Those builds kill apps in the background, and this repo
     hasn't been tested on one.
6. **Renderer:** `adb shell dumpsys webviewupdate | grep -i multiprocess`. The reference unit:
   `Multiprocess enabled: true`.
7. **Keyboard:** `adb shell ime list -s`.
   - The reference unit: Gboard (`com.google.android.inputmethod.latin`) only.
   - Adding an event on the fridge needs a system keyboard; Homeboard has no in-page one. Without
     one, everything else still works.
8. **Root:** `adb shell ls -l /system/xbin/su /system/bin/su` and `adb shell getenforce`.
   - The reference unit: `/system/xbin/su` only, `-rwsr-sr-x root shell`, SELinux `Permissive`.
   - Its `su` lets any app become root, which is why the kiosk must stay the only app you add.
9. **Motion sensor (optional).** v1 uses touch only. The reference unit carries the PIR driver but
   has no sensor fitted (no sensor window on the front). Checking yours only feeds the notes and
   Wes's index:
   - `adb shell getevent -lt` while your human waves for 10 s, then Ctrl-C;
   - `adb shell su 0 dmesg | grep -i 'pir_' | grep -v -E 'key:|AICWFDBG'`.

   Never paste unfiltered `dmesg` (see the [rules](../../CLAUDE.md#rules)).
10. **Screen density:** `adb shell wm density` should print 160.
    - If it doesn't, **Ask** before `adb shell wm density 160`.
    - Undo: `adb shell wm density reset`.

Then write the decision record in the notes:
- the dark order (normally `backlight-root,screen-sleep`);
- the PIR kind (`none` in v1);
- the thermal path;
- whether the keyboard is OK.

## Kiosk extras

This is plan 02 Tasks 6–9 as setup and checks. The code is done (kiosk 0.5.0); these steps prove
it on your unit. [kiosk/README.md](../../kiosk/README.md) is the reference for every setting.
- Log lines come from `adb logcat -d -s Homeboard`. URLs show as `https://***`.
- Each step is Ask, and each is undone as noted.

1. **Root from the kiosk.** This runs `su` from the app and changes nothing.

   ```bash
   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez rootprobe true
   ```

   Wait about 5 s (the probe runs in the background, and `su` is slow), then read the log:

   ```bash
   adb logcat -d -s Homeboard | grep rootprobe
   ```

   - Expect `rootprobe=true`.
   - If it's `false`, `backlight-root` can't work here. Stop and show your human. The next default,
     `screen-sleep`, needs the device admin below.
2. **Dark settings.** The defaults are the dark order `backlight-root,screen-sleep` and the only
   node under `/sys/class/backlight`. If discovery matched the reference unit, there's nothing to
   set. To save them explicitly:

   ```bash
   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es dark_order backlight-root,screen-sleep --es backlight_path /sys/class/backlight/backlight/brightness
   ```

   Read it back. `adb logcat -d -s Homeboard | grep -E 'Saved (dark_order|backlight_path)'` should
   show `Saved dark_order: backlight-root,screen-sleep` and
   `Saved backlight_path: /sys/class/backlight/backlight/brightness`.
   - Undo: none needed when these are the defaults; otherwise save the earlier values the same way.
3. **Dark for 2 minutes:**

   ```bash
   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --el test_godark_ms 120000
   ```

   - Expect `test_godark_ms 120000 -> dark`. The panel is black within 2 s and back at its last
     level after about 120 s, with Wi-Fi `CONNECTED` throughout.
   - Undo: the kiosk's own wake alarm. Failing that, write the recorded level back as in Discovery
     step 2.
4. **A power cut while dark.** Go dark for 30 minutes, then your human pulls the power and plugs it
   back in:

   ```bash
   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --el test_godark_ms 1800000
   ```

   - Expect `Restore on start: DARK` in the log. The panel should be dark again within 10 s of the
     kiosk starting; on the reference unit it was 5.6 s.
   - A very short bright blink at boot is possible; it wasn't confirmed by eye on the reference
     unit.
   - The clock is wrong until network time arrives. The kiosk logs
     `Clock untrusted after restart; wake backstop armed for … s` and wakes on time since boot
     instead. After a night power cut with no internet, the frame can wake up to one night's length
     late.
5. **Touch wakes it.** Go dark for 2 minutes again, and your human taps the screen.
   - Expect `Presence wake to level …` right away; on the reference unit it took 25 ms.
   - The waking tap doesn't reach the page, so a blind tap presses nothing.
   - Presence is touch only in v1. The `pir_kind` settings are saved but log "isn't implemented".
6. **Night from the page.** There's nothing to set. With the default settings:
   - the fridge page dims at 21:00;
   - it calls `goDark` at 22:30, with a wake at 06:00;
   - a touch at night lights it to a low level for 60 s.

   The first night, your human checks the panel by eye. `bridge-denied` in the log means a page
   other than the saved display URL tried the bridge; show your human.
7. **Crash recovery (optional):**
   - **Renderer crash:**
     `adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez test_crash_renderer true`.
     Expect `Renderer gone (didCrash=true), recreating`, and the page back in about 2 s.
   - **App crash:** `adb shell pidof app.homeboard.kiosk`, then `adb shell am crash <pid>`. Expect
     the kiosk back in front in about 1 s. Crash it by PID: by package name, `am crash` hits the
     renderer instead.
8. **Updating the kiosk later (Ask).** The kiosk isn't debuggable, so Android refuses to install a
   lower versionCode over it. The way back is the previous release's code rebuilt at a versionCode
   higher than the one being installed, and it's built **before** the update. The reference unit
   prepared its undo APKs this way (Changes rows 24, 31 and 34 in the frame notes).
   1. **Note what's installed** (read-only). The commit it was built from is in your notes
      (Step 1, or the last update):

      ```bash
      adb shell dumpsys package app.homeboard.kiosk | grep -E 'versionCode|versionName'
      ```

   2. **Keep the installed APK:**

      ```bash
      mkdir -p private/kiosk-undo
      adb shell pm path app.homeboard.kiosk
      adb pull <the path it printed, without "package:"> private/kiosk-undo/kiosk-installed-<commit>.apk
      ```

   3. **Build the new release** as in [Step 1](#step-1-build-the-kiosk), with
      `KIOSK_SITE=kiosk/hello`. Note its commit and its versionCode
      (`grep -o -- '--version-code [0-9]*' kiosk/build.sh`).
   4. **Build the undo.** If the new versionCode equals the installed one, the pulled APK is the
      undo; skip to 5. Otherwise rebuild the installed commit in a throwaway checkout, at a
      versionCode `<N>` one above the new release's, with the same keystore:

      ```bash
      git worktree add ../homeboard-kiosk-undo <installed commit>
      cd ../homeboard-kiosk-undo
      sed -i '' 's/--version-code [0-9]*/--version-code <N>/' kiosk/build.sh
      KIOSK_SITE="$PWD/kiosk/hello" ./kiosk/build.sh
      cp kiosk/build/homeboard-kiosk.apk <your clone>/private/kiosk-undo/kiosk-undo-<installed commit>-vc<N>.apk
      cd <your clone>
      git worktree remove --force ../homeboard-kiosk-undo
      ```

      The `build.sh` edit lives only in that throwaway checkout and is never committed. It's the one
      code edit these docs ask for, so say so to your human when you Ask.
   5. **Install the new release:** `adb install -r kiosk/build/homeboard-kiosk.apk`, from your
      clone. Read it back with the `dumpsys` line from 1, and record the commit and versionCode.

   - **Undo:** `adb install -r private/kiosk-undo/kiosk-undo-<installed commit>-vc<N>.apk`, or the
     pulled APK when the versionCode didn't change. After that undo, the next release needs a
     versionCode above `<N>`.
   - This undo is written down, not yet run: no kiosk update has been undone on the reference unit.

**Leave these off unless discovery says you need one. Each needs its own yes:**
- **`screen-sleep`'s device admin:**
  `adb shell dpm set-active-admin --user 0 app.homeboard.kiosk/.ScreenAdmin`.
  - Android 8.1 refuses `dpm remove-active-admin` for it, so the undo is by hand: Settings →
    Security → Device admin apps → Homeboard → Deactivate.
  - Or `adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez remove_screen_admin true`,
    which was only checked on the reference unit with the admin already off.
- **`brightness-zero`:** it needs
  `adb shell appops set app.homeboard.kiosk WRITE_SETTINGS allow` (undo: `... default`). It glows
  on this board.
- **`min-brightness`:** it glows.
- **WebView debugging**
  (`adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez debug true`) opens the page to
  DevTools over `adb forward`.
  - Any other launch of the dashboard (Home, or a config command without it) turns it off again.
  - Remove any forward you added with `adb forward --remove tcp:<port>`.

## Recovery

Every change in this guide has an undo, and the order matters. **Undo in reverse:** Frameo can only
be Home again once it's re-enabled. Each undo is a write, so each is Ask.

**Most of these undos haven't been run.** The last column says what the frame notes record as run
on the reference unit. Everything else is written down, not yet run, so go one row at a time, read
each one back, and stop at the first mismatch.

The table is in reverse order of the changes: the kiosk extras and discovery first, then hack
night.

| Change | Undo | On the reference unit |
|---|---|---|
| A kiosk update | `adb install -r private/kiosk-undo/kiosk-undo-<installed commit>-vc<N>.apk`: the previous release rebuilt at a higher versionCode, or the pulled APK if the update kept the same versionCode ([Kiosk extras](#kiosk-extras) step 8) | Written down, not yet run |
| WebView debugging on | `adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez debug false` (a Home launch also turns it off), then `adb forward --remove tcp:<port>` | Run (Changes rows 25 and 35) |
| `WRITE_SETTINGS` appop | `adb shell appops set app.homeboard.kiosk WRITE_SETTINGS default` | Written down, not yet run |
| Device admin on | By hand: Settings → Security → Device admin apps → Homeboard → Deactivate. Android won't uninstall the kiosk while its admin is active | Written down, not yet run (`remove_screen_admin` ran only with the admin already off) |
| Screen density changed | `adb shell wm density reset` | Written down, not yet run |
| Android brightness changed | `adb shell settings put system screen_brightness <recorded value>` | Run (Changes row 12) |
| Backlight written as root | Write the recorded level back, or reboot | Run (Changes row 11) |
| Kiosk pointed at the Worker | `adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url http://127.0.0.1:8765/` | Run (Changes row 35) |
| Joined Wi-Fi | Forget the network in Wi-Fi settings (two-finger hold → Wi-Fi settings) | Written down, not yet run |
| Vendor apps disabled | `adb shell pm default-state --user 0 <package>` for each of `net.frameo.frame`, `android.rockchip.update.service`, `com.adups.fota`. **Only while offline:** the updaters are what this keeps away from the network | Written down, not yet run |
| Kiosk is Home | `adb shell cmd package set-home-activity --user 0 <the Home you recorded>`, then `adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez home false`. Only after Frameo is re-enabled | Written down, not yet run |
| `WRITE_SECURE_SETTINGS` | `adb shell pm revoke app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS` | Written down, not yet run |
| Homeboard navigation on | By hand: Android settings → Accessibility → Homeboard navigation → off. After the revoke. Once Frameo is Home again, open that screen with `adb shell am start -a android.settings.ACCESSIBILITY_SETTINGS` | Written down, not yet run |
| Kiosk installed | `adb uninstall app.homeboard.kiosk` | Written down, not yet run |
| Frameo sleep mode off | By hand in Frameo's settings: sleep mode back on | Written down, not yet run |
| Frameo ADB Access on | By hand in Frameo: Settings → About → Beta Program → ADB Access off (last, and only when you're done with ADB) | Written down, not yet run |

**To return a frame to stock,** for example to send it back:
1. On the phone page, **Revoke** the frame on the Devices tab.
2. While the kiosk is still installed and ADB is on, undo whichever of these apply: WebView
   debugging, the `WRITE_SETTINGS` appop, the device admin (Android won't uninstall an app whose
   admin is active), screen density, Android brightness. A kiosk update needs no undo here: the
   kiosk is about to go.
3. Then the hack-night rows, top to bottom: the kiosk URL; Wi-Fi (forget it **before**
   re-enabling the vendor apps); the vendor apps; Home back to Frameo; the
   `WRITE_SECURE_SETTINGS` grant; Homeboard navigation; uninstall the kiosk; Frameo's sleep mode.
4. Frameo's ADB Access off, last.

**If you're stuck on a screen:**
- ADB over USB still works. Once the kiosk is Home, `adb shell input keyevent KEYCODE_HOME` (or
  `adb shell am start -a android.intent.action.MAIN -c android.intent.category.HOME`) brings the
  kiosk back. Before Step 4, use `adb shell am start -n app.homeboard.kiosk/.ConfigActivity` with
  no extras. Don't start `.MainActivity` by name: once the kiosk is Home, that opens a second
  dashboard beside the first.
- On the frame, the two-finger hold opens the controls (Android settings, Wi-Fi settings, Reload).
  Outside the kiosk, the floating Dashboard button returns to it.

**If ADB itself stops answering,** stop. Don't try anything else on the frame. Recovering a frame
without ADB is outside this repo; tell your human and point them to Wes's device docs.

**The firmware backup** has never been restored onto this board. Writing it back is a flash write,
outside this repo. Don't attempt it without your human's explicit decision.

## Certificates (before 2028-01-28)

The frame reaches Cloudflare's certificates on Android 8.1 through a GlobalSign cross-signature that
expires on **2028-01-28** (PRD §7.5).
- **Before then,** current Google Trust Services and ISRG roots need to go onto the frame. The
  kiosk trusts user-installed CAs, so the plan is the user-CA store, not `/system`. That step isn't
  written or tested yet.
- Suggest your human puts a reminder in their calendar for December 2027.
