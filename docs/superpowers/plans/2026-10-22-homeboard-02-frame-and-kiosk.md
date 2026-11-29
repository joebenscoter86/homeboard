# Homeboard Frame and Kiosk Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking. Steps marked **[JOE]** are done by Joe. Steps marked
> **ASK JOE** are writes to the frame: stop, say exactly what will change and how to undo it, and
> wait for a yes.

**Goal:** Turn a ~$60 SSA RK3326 Frameo frame into an always-on kiosk that shows the Homeboard
display page, goes dark at night, wakes on approach, reports its health, and survives a 7-day
hands-off soak on the fridge.

**Architecture:**
- Fork Wes Bos's Home HQ kiosk (MIT, Java, built without Gradle) into `kiosk/`, renamed
  `app.homeboard.kiosk`.
- Add a small JavaScript bridge (`window.Homeboard`), a dark-at-night component with ordered
  strategies chosen by an on-device discovery spike, a presence source for the PIR sensor, health
  reporting and restart guarantees.
- Logic that can be tested off-device lives in plain Java classes with no Android imports.
- The hack itself is a runbook: commands, the expected output of each, and stop points.

**Tech Stack:** Java 8 source level, Android SDK platform 34 / build-tools 34 (minSdk 23, targetSdk
28), `adb` (`brew install android-platform-tools`), JDK 17, Python 3 stdlib (backup tool),
plain-Java test runner (no JUnit).

**Spec:** [`docs/PRD.md`](../../PRD.md) §4 (frame, board check, hack path, kiosk), §6 (install),
§7.5–7.6 (security, health), §8 F8–F9, §13–14. Evidence: [`docs/research/06-frame-hack.md`](../../research/06-frame-hack.md),
[`07-old-webview-and-tls.md`](../../research/07-old-webview-and-tls.md). Cross-plan contracts:
[`00-overview.md`](2026-10-22-homeboard-00-overview.md).

**Upstream:** `wesbos/photo-frame-dashboard` at commit `f1e0820918c926396e0ccafb4839568825f63edc`
(2026-10-19), directory `dashboard/kiosk/`.

## Global Constraints

- **Board:** keep only fingerprint `rockchip/rk3326_go/rk3326_go:8.1.0/...` with firmware
  `SSA_Frame_...` **and WebView 106 or newer as shipped**. Return `rk312x:6.0.1`, any unit with
  `/system/bin/iotv`, and any unit on an older WebView.
- **v1 writes nothing to flash, boot or `/system`.** The only exception is fallback 4 in Task 6,
  and only with Joe's explicit yes.
- **The repo's rules (PRD §4.2):**
  - ask before every write;
  - no writes before a verified backup;
  - read every write back;
  - stop at the first mismatch;
  - one change at a time, with its undo written down first;
  - pin downloads by SHA-256;
  - keep dumps private;
  - write notes as you go;
  - prove the way back before closing the way in.
- **Vendor apps are disabled before the frame first joins Wi-Fi.** The frame only ever joins the
  IoT/guest network.
- **ADB is USB only.** Never run `adb tcpip`.
- **Never use Fully Kiosk on the frame.**
- **The screen never truly sleeps during waking hours** (06:00–22:30), because this board drops
  Wi-Fi while the screen sleeps.
- **Frame notes are public-ready (PRD §18.2):** `docs/frame-notes/ssa-rk3326.md` may record
  fingerprints and firmware versions, but never serials, MACs, SSIDs, IPs, backup hashes or pairing
  codes. Firmware dumps live in `/backups` (gitignored) and never leave Joe's Mac.
- **On camera** (hack night is filmed): never run commands that print the serial or MAC
  (`getprop ro.serialno`, `ip addr`, plain `getprop`) while recording.
- **Kiosk logic:** brightness level 0–255; presence debounce 2 s; health JSON field names exactly
  as `KioskHealth` in the overview.

## Review Focus

1. **A power cut at 2 a.m.** The frame reboots at full system brightness while it waits for Wi-Fi
   and the clock, lighting the dark kitchen. Expected: the kiosk re-applies the last dark state
   within seconds of starting. Pinned in Task 6, step "Restore on start".
2. **PIR noise** (the fridge door, a pet, sunlight) firing constantly. Expected: at most one
   presence event per 2 s, and a night wake lasts only 60 s after the last event. Pinned in Task 2
   (`PresenceDebouncer` tests).
3. **The page isn't Homeboard.** A captive portal, an Access login page, or a link opened in the
   WebView calls `window.Homeboard`. Expected: every bridge call from a foreign origin is ignored
   and logged. Pinned in Task 2 (`originAllowed` tests) and Task 8.
4. **Wi-Fi drops** (a router reboot) mid-soak. Expected: the kiosk retries and recovers on its own,
   and the gap shows in the soak summary. Pinned in Task 10, step "Router reboot drill".
5. **A sysfs path or kernel event format that differs from the notes.** Expected: invalid paths are
   rejected and the PIR falls back to `none`, without crashing. Pinned in Task 2
   (`validPirPath`/`validBacklightPath` tests) and Task 7.

---

### Task 0: [JOE] Order the frames and kit (day 1)

**Files:** none.

- [ ] **Step 1: [JOE] Order one of each frame.**
  - **Runxion 10.1"**: Amazon `B0FSZ86HTM`, $59.99.
  - **Akimart ZN-DP1002**: Amazon `B083SH697H`, $69.99.
  - **Not** Humblestead `B0GHR65YYX`. Note both return-window dates in the frame notes (Task 4).
- [ ] **Step 2: [JOE] Order the kit** (PRD §6). Prices are research estimates; re-check before
  buying.
  - USB-A→USB-C **data** cable (~$7), plus a USB-C→A adapter if the Mac is USB-C only.
  - 4× K&J DC6TP-N52 rubber-coated magnets.
  - VHB tape.
  - A 5 V/2 A USB-A charger.
  - A 10 ft USB-A→C cable.
  - A paintable cord cover.
  - Optional: Kenu steel plates, only if the fridge test fails.
- [ ] **Step 3: [JOE] Prepare the Mac.** Run each command once:

```bash
brew install android-platform-tools
```

```bash
brew install --cask android-commandlinetools temurin@17
```

```bash
sdkmanager --sdk_root="$(brew --prefix)/share/android-commandlinetools" "build-tools;34.0.0" "platforms;android-34"
```

  Expected: `adb version` prints a version, and `javac -version` prints `17.x`.

---

### Task 1: Fork the kiosk

**Files:**
- Create: `kiosk/` (copied from upstream `dashboard/kiosk/` at the pinned commit):
  - `AndroidManifest.xml`, `build.sh`, `README.md`, `res/`;
  - `src/app/homeboard/kiosk/MainActivity.java` and `NavigationService.java`.
- Create: `kiosk/NOTICE` (upstream MIT copyright and license text, plus the source URL and commit).
- Create: `kiosk/test.sh`, `kiosk/test/app/homeboard/kiosk/AllTests.java`.
- Create: `kiosk/hello/index.html`, a static "Hello from Homeboard" page for hack night if the
  Worker isn't deployed yet (plain HTML and CSS within the WebView 106 rules).
- Modify: `.github/workflows/ci.yml` (plan 01 Task 1 creates it; if this task runs first, create
  it with only this job). Add a `kiosk-tests` job.

**Interfaces:**
- Produces: `kiosk/build/homeboard-kiosk.apk`, package `app.homeboard.kiosk`, launcher activity
  `app.homeboard.kiosk/.MainActivity`, Home alias `app.homeboard.kiosk/.Home`, versionName
  `0.1.0`, versionCode `1`.
- Produces: `kiosk/test.sh`, which compiles `kiosk/src/app/homeboard/kiosk/{BridgePolicy,PresenceDebouncer}.java`
  plus `kiosk/test/**` with `javac` and runs `app.homeboard.kiosk.AllTests`. It exits non-zero if
  any check fails.

- [ ] **Step 1: Copy the upstream kiosk at the pinned commit**

```bash
git clone --filter=blob:none https://github.com/wesbos/photo-frame-dashboard /tmp/pfd && git -C /tmp/pfd checkout f1e0820918c926396e0ccafb4839568825f63edc && cp -R /tmp/pfd/dashboard/kiosk ./kiosk
```

- [ ] **Step 2: Rename the package to `app.homeboard.kiosk`.**
  - Update the Java `package` lines, the move to `src/app/homeboard/kiosk/`, the manifest `package`
    and component names, and the `build.sh` paths.
  - Name the output `build/homeboard-kiosk.apk`. Set `--version-code 1 --version-name 0.1.0`.
  - Set the app label in `res/values/strings.xml` to `Homeboard`.
  - Leave behavior unchanged.
- [ ] **Step 3: Write `kiosk/NOTICE`.** It keeps upstream's MIT copyright line and license text and
  names the source repo and commit. Add one line to `kiosk/README.md` crediting upstream and
  pointing at NOTICE.
- [ ] **Step 4: Write `kiosk/test.sh` and an `AllTests.java` with zero checks** that prints
  `OK 0 checks`.
- [ ] **Step 5: Build and verify**

Run: `./kiosk/build.sh`, then
`"$ANDROID_HOME/build-tools/34.0.0/aapt2" dump badging kiosk/build/homeboard-kiosk.apk | head -1`.
Expected: `package: name='app.homeboard.kiosk' versionCode='1' versionName='0.1.0'`.

Run: `./kiosk/test.sh`. Expected: `OK 0 checks`, exit code 0.

- [ ] **Step 6: Add the CI job.** `kiosk-tests` runs `./kiosk/test.sh` on JDK 17. Pin
  `actions/setup-java` by commit SHA, the same way `secret-scan.yml` pins its actions.
- [ ] **Step 7: Commit**

```bash
git add kiosk .github/workflows/ci.yml
git commit -m "kiosk: fork Home HQ at f1e0820 as app.homeboard.kiosk"
```

---

### Task 2: Pure-Java bridge policy and presence debouncer

**Files:**
- Create: `kiosk/src/app/homeboard/kiosk/BridgePolicy.java` (no `android.*` imports)
- Create: `kiosk/src/app/homeboard/kiosk/PresenceDebouncer.java` (no `android.*` imports)
- Test: `kiosk/test/app/homeboard/kiosk/BridgePolicyTest.java`, `PresenceDebouncerTest.java`,
  registered in `AllTests.java`

**Interfaces:**
- Produces:
  - `static int BridgePolicy.clampLevel(int level)` → 0..255
  - `static int BridgePolicy.scaleToNode(int level, int nodeMax)` →
    `Math.round(clampLevel(level) * nodeMax / 255f)`
  - `static boolean BridgePolicy.originAllowed(String pageUrl, String savedUrl)`: true only when
    scheme, host and port are all equal and neither is null
  - `static boolean BridgePolicy.validBacklightPath(String p)`: matches
    `^/sys/class/backlight/[A-Za-z0-9_.-]+/brightness$` and contains no `..`
  - `static boolean BridgePolicy.validPirPath(String kind, String p)`: kind `getevent` matches
    `^/dev/input/event[0-9]+$`; kind `sysfs` matches `^/sys/[A-Za-z0-9_./-]+$` with no `..`; kind
    `key` and `none` ignore the path (true); anything else is false
  - `static String BridgePolicy.healthJson(Double socTempC, long freeMemMb, long uptimeS, String kioskVersion, String pir, String darkStrategy)`:
    exactly the `KioskHealth` keys, with `null` for a missing temperature
  - `PresenceDebouncer(long windowMs)` with `boolean shouldEmit(long nowMs)`

- [ ] **Step 1: Write the failing tests** (as `check(name, condition)` calls in plain Java):

```java
check("clamp low", BridgePolicy.clampLevel(-5) == 0);
check("clamp high", BridgePolicy.clampLevel(300) == 255);
check("scale full", BridgePolicy.scaleToNode(255, 1023) == 1023);
check("scale half", BridgePolicy.scaleToNode(128, 1023) == 514);
check("scale zero", BridgePolicy.scaleToNode(0, 255) == 0);
check("origin same", BridgePolicy.originAllowed("https://hb.example.workers.dev/display/?x=1", "https://hb.example.workers.dev/display/"));
check("origin other host", !BridgePolicy.originAllowed("https://evil.example/display/", "https://hb.example.workers.dev/display/"));
check("origin http vs https", !BridgePolicy.originAllowed("http://hb.example.workers.dev/display/", "https://hb.example.workers.dev/display/"));
check("origin port", !BridgePolicy.originAllowed("https://hb.example.workers.dev:8443/", "https://hb.example.workers.dev/"));
check("origin null", !BridgePolicy.originAllowed(null, "https://hb.example.workers.dev/"));
check("backlight ok", BridgePolicy.validBacklightPath("/sys/class/backlight/backlight/brightness"));
check("backlight dotdot", !BridgePolicy.validBacklightPath("/sys/class/backlight/../x/brightness"));
check("backlight elsewhere", !BridgePolicy.validBacklightPath("/data/local/tmp/brightness"));
check("pir getevent", BridgePolicy.validPirPath("getevent", "/dev/input/event3"));
check("pir getevent bad", !BridgePolicy.validPirPath("getevent", "/dev/input/event3; reboot"));
check("pir sysfs", BridgePolicy.validPirPath("sysfs", "/sys/class/gpio/gpio42/value"));
check("pir sysfs dotdot", !BridgePolicy.validPirPath("sysfs", "/sys/../etc/passwd"));
check("pir unknown kind", !BridgePolicy.validPirPath("shell", "/sys/x"));
check("health keys", BridgePolicy.healthJson(null, 312, 3600, "0.3.0", "ok", "screen-sleep")
    .equals("{\"socTempC\":null,\"freeMemMb\":312,\"uptimeS\":3600,\"kioskVersion\":\"0.3.0\",\"pir\":\"ok\",\"darkStrategy\":\"screen-sleep\"}"));
PresenceDebouncer d = new PresenceDebouncer(2000);
check("first emits", d.shouldEmit(10_000));
check("within window suppressed", !d.shouldEmit(11_999));
check("after window emits", d.shouldEmit(12_000));
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `./kiosk/test.sh`. Expected: a compile error, because `BridgePolicy` doesn't exist yet.

- [ ] **Step 3: Implement `BridgePolicy` and `PresenceDebouncer`** with the signatures above.
  `PresenceDebouncer` emits when `nowMs - lastEmitMs >= windowMs`, then records `nowMs`. Build
  `healthJson` by hand (no JSON library) and format numbers with `Locale.ROOT`.
- [ ] **Step 4: Run the tests and confirm they pass**

Run: `./kiosk/test.sh`. Expected: `OK 22 checks`.

- [ ] **Step 5: Commit**

```bash
git add kiosk
git commit -m "kiosk: bridge policy (clamp, scale, origin, path checks) and presence debouncer"
```

---

### Task 3: Firmware backup tool

The verified ADB backup that the device notes describe has no script in the upstream repo, so we
write one and test it against a fake `adb`.

**Files:**
- Create: `tools/frame-backup.py` (Python 3 stdlib only)
- Test: `tools/test_frame_backup.py` (unittest), `tools/fake_adb.py` (a test double)

**Interfaces:**
- Produces: `python3 tools/frame-backup.py --out backups/<label>`. It:
  - reads the partition list from the device (`adb shell cat /proc/partitions`, `rknand0*` rows);
  - streams each region with `adb exec-out "su 0 dd if=/dev/block/<p> bs=1048576 skip=<k> count=64"`;
  - writes `<label>/<p>.img.gz` and `<label>/manifest.json`. The manifest holds, per region: name,
    bytes, SHA-256 of the stream, the on-device SHA-256 (`adb shell su 0 sha256sum /dev/block/<p>`),
    the gzip-readback SHA-256 and `cc_blocks`.
  - exits 0 only if, for every region: the byte count equals the size × 1024, all three hashes are
    equal, and `cc_blocks == 0`. It prints `BACKUP VERIFIED <n> regions <bytes> bytes` on success.
  - refuses to write into a directory that already exists.

- [ ] **Step 1: Write the failing tests** against `fake_adb.py`, which serves deterministic bytes
  for two fake partitions and can be told to corrupt or short-read one chunk:
  - `test_verified_backup_passes`: exit 0, the manifest has 2 regions, and the hashes match.
  - `test_short_chunk_fails`: exit 1, and the message names the region.
  - `test_cc_block_fails`: one aligned 4 KiB block of `0xCC` → exit 1.
  - `test_hash_mismatch_fails`: the on-device hash differs → exit 1.
  - `test_refuses_existing_dir`: exit 2, and nothing is written.
- [ ] **Step 2: Run them and confirm they fail**

Run: `python3 -m unittest tools/test_frame_backup.py -v`. Expected: errors, because
`frame-backup.py` isn't there.

- [ ] **Step 3: Implement `tools/frame-backup.py`.** Take `--adb` (default `adb`) so tests can
  inject the fake. Hash while streaming. Read the gzip back from disk for the third hash. Check
  4096-byte aligned blocks for all-`0xCC`.
- [ ] **Step 4: Run the tests and confirm they pass**

Run: `python3 -m unittest tools/test_frame_backup.py -v`. Expected: 5 tests OK.

- [ ] **Step 5: Commit**

```bash
git add tools
git commit -m "tools: verified ADB firmware backup with stream, on-device and readback hashes"
```

---

### Task 4: HACK NIGHT runbook (filmed)

Joe drives the camera; Claude drives `adb`. Every **ASK JOE** step waits for a yes. Record every
command and result in `docs/frame-notes/ssa-rk3326.md` as you go, under these sections:
- **Unit** (listing, date, return-by);
- **Identity** (fingerprint, firmware, WebView version);
- **Backup** (verified yes/no, regions, total bytes; no hashes);
- **Changes** (each with its undo);
- **Results**.

Undo in reverse order (Step 6 before 5 before 4 before 3): restoring Frameo as Home only works
once Frameo is re-enabled.

**Files:**
- Create: `docs/frame-notes/ssa-rk3326.md`
- Uses: `kiosk/build/homeboard-kiosk.apk` (Task 1) and `tools/frame-backup.py` (Task 3)

- [ ] **Step 1: Board check, offline** (no writes).
  1. Power on and **skip Wi-Fi** in first-run setup.
  2. Frameo → Settings → About → Beta Program → ADB Access → on.
  3. Connect the USB-A→C data cable and run `adb get-state`. Accept the prompt on the frame.
     Expected: `device` (`unauthorized` means accept the prompt on the frame, then run it again).
     If adb says "more than one device", unplug the other device. Never add `-s <serial>` on
     camera.
  4. Run all three:
     - `adb shell getprop ro.build.fingerprint`
     - `adb shell dumpsys webviewupdate | grep -i "current webview package"` (if that prints nothing,
       `adb shell dumpsys package com.android.webview | grep versionName`)
     - `adb shell ls /system/bin/iotv`
  5. Decide:
     - **Keep:** `rockchip/rk3326_go/rk3326_go:8.1.0/...`, WebView **106 or newer**, and `ls` says
       "No such file".
     - Anything else → **stop: return it.** Write the result into the notes, then repeat with the
       second frame.
     - The fingerprint can't stand in for the WebView check. Both of these match it:

       | Sold as | Fingerprint build | Firmware | Stock WebView |
       |---|---|---|---|
       | Akimart, Dxmart, moonka | `OC/085013` | `SSA_Frame_20260420` | 106 |
       | Runxion | `OC/101841` | `SSA_Frame_20250928` | 61: return it |

     - **A WebView 61 unit goes back.** The upstream fix swaps WebView in `/system`, and v1 writes
       nothing there. Don't run that swap, and don't add it to this plan, without Joe's explicit yes.
- [ ] **Step 2: Back up** (read-only).
  `python3 tools/frame-backup.py --out <repo>/backups/ssa-<YYYYMMDD>` (an absolute
  path in the main checkout, outside any worktree). Expected:
  `BACKUP VERIFIED 16 regions ...` (about 6 minutes, about 3.4 GB). Anything else → stop.
  Afterwards copy the folder to a second local location (still on Joe's Mac; dumps never leave it).
- [ ] **Step 3: ASK JOE: install the kiosk.** The frame is offline until Step 7, so build the APK
  with the bundled page (`kiosk/hello/index.html`, a static "Hello from Homeboard" page, served at
  `http://127.0.0.1:8765/`). Steps 3–6 use that offline URL.

```bash
KIOSK_SITE=kiosk/hello ./kiosk/build.sh
adb install -r kiosk/build/homeboard-kiosk.apk
```

```bash
adb shell am start -n app.homeboard.kiosk/.MainActivity --es url http://127.0.0.1:8765/
```

  Expected: the page fills the screen. **Undo:** `adb uninstall app.homeboard.kiosk`.
- [ ] **Step 4: ASK JOE: secure the way back.**
  1. Turn on the kiosk navigation service per `kiosk/README.md`.
  2. Run `adb shell pm grant app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS`.
  3. **By hand:** a two-finger 1.5 s hold → Android settings → Apps opens. Write it down as verified.

  **Undo:** `adb shell pm revoke app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS`,
  then turn **Homeboard navigation** off in Android Settings → Accessibility (see
  `kiosk/README.md`).
- [ ] **Step 5: ASK JOE: make the kiosk Home.** The `.Home` alias ships disabled, and Android 8.1
  refuses to set a Home that doesn't resolve, so enable it first.
  1. `adb shell am start -n app.homeboard.kiosk/.MainActivity --ez home true`
  2. `adb shell cmd package set-home-activity --user 0 app.homeboard.kiosk/.Home`
  3. **Wait 30 s.**

  Expected: pressing Home (or the floating Dashboard button) returns to the kiosk. **Undo:**
  `adb shell cmd package set-home-activity --user 0 net.frameo.frame/.ui.activities.AWaitForDeferredInitCompleted`,
  then `adb shell am start -n app.homeboard.kiosk/.MainActivity --ez home false`.
- [ ] **Step 6: ASK JOE: disable the vendor apps.** Run, one at a time, with each undo
  (`pm default-state --user 0 <pkg>`) written first:
  - `adb shell pm disable-user --user 0 com.adups.fota`
  - `adb shell pm disable-user --user 0 android.rockchip.update.service`
  - `adb shell pm disable-user --user 0 net.frameo.frame`

  Then poll `adb shell su 0 cat /data/system/users/0/package-restrictions.xml | grep -E 'frameo|fota|rockchip.update'`
  until all three show `enabled="3"`, then run `adb shell sync`, then `adb reboot`. After the
  reboot, check again: all three still show `enabled="3"`, and `pidof net.frameo.frame` prints
  nothing.
- [ ] **Step 7: Go online.** The Worker hostname is household data. It never appears on screen, in
  the notes or in git. The commands below read it from a gitignored file, so it never shows up in a
  command line either.
  1. **[JOE]** Block `imsconnect.efercro.com` and port 7806 on the router.
  2. **Off camera, once:** put the bare hostname (no `https://`, no path) in
     `<repo>/private/hb-host.txt` (`/private` is gitignored). Check it with
     `test -s <repo>/private/hb-host.txt && echo ok`, which doesn't print the host.
  3. Join the **IoT/guest SSID only** (off camera; the SSID is never written down).
  4. Prove HTTPS works on the network:

```bash
adb shell am start -n app.homeboard.kiosk/.MainActivity --es url "https://$(cat <repo>/private/hb-host.txt)/api/health"
```

  Expected: the page shows `{"ok":true,...}`. Then run
  `adb shell dumpsys webviewupdate | grep -i "current webview package"`, which should show 106.x,
  and record it.
  5. Save the real display URL:

```bash
adb shell am start -n app.homeboard.kiosk/.MainActivity --es url "https://$(cat <repo>/private/hb-host.txt)/display/"
```

  Expected: the Homeboard display (the pairing screen on first load). Pair it from the phone
  page. The code is short-lived; don't write it in the notes.
  6. **If 4 or 5 doesn't load** (the kiosk's retry cover, an error page or a login page), put the
     kiosk back on the offline page, stop filming, and troubleshoot off camera:

```bash
adb shell am start -n app.homeboard.kiosk/.MainActivity --es url http://127.0.0.1:8765/
```

  The frame stays as it is (online, vendor apps off, kiosk as Home). Don't start Step 8 until the
  display loads.
- [ ] **Step 8: Power-cut test.** Pull the power and plug it back in. Expected, with no touches:
  boot → "Setting the clock…" (if shown) → the Homeboard page within 2 minutes. Record the time.
- [ ] **Step 9: Commit the notes**

```bash
gitleaks dir docs/frame-notes --no-banner
git add docs/frame-notes/ssa-rk3326.md
git commit -m "frame notes: SSA RK3326 hack night (board check, verified backup, kiosk as Home)"
```

---

### Task 5: Discovery spike (read-only, plus reversible probes)

This answers the questions Tasks 6–8 depend on. Record every finding in the frame notes under
**Discovery**.

**Files:**
- Modify: `docs/frame-notes/ssa-rk3326.md`

- [ ] **Step 1: Backlight node.**
  `adb shell 'for d in /sys/class/backlight/*; do echo $d $(cat $d/max_brightness) $(cat $d/brightness); done'`.
  Record the path and `max_brightness`.
- [ ] **Step 2: ASK JOE: does root sysfs 0 give a truly dark panel, with Wi-Fi still up?**
  1. `adb shell su 0 sh -c 'echo 0 > /sys/class/backlight/<x>/brightness'`
  2. Wait 2 minutes, then `adb shell dumpsys wifi | grep -m1 mNetworkInfo`. Expect `CONNECTED`.
  3. Look at the panel in a dark room and record it as *dark* or *glows*.

  **Undo:** write back the value you recorded.
- [ ] **Step 3: ASK JOE: does Android brightness 0 reach a truly dark panel?**
  `adb shell settings put system screen_brightness_mode 0` and
  `adb shell settings put system screen_brightness 0`. Record *dark* or *glows*. **Undo:** restore
  both previous values.
- [ ] **Step 4: ASK JOE: does screen sleep plus a programmatic wake bring Wi-Fi back fast?**
  1. `adb shell input keyevent KEYCODE_SLEEP`, then wait 2 minutes.
  2. `adb shell input keyevent KEYCODE_WAKEUP`.
  3. Time how long until `dumpsys wifi` shows `CONNECTED`. Record the seconds.
- [ ] **Step 5: PIR.**
  1. Run `adb shell getevent -lt` while waving a hand in front of the frame for 10 s. Record the
     device path and the event type and code (`EV_KEY`/`EV_SW`/other), or *none*.
  2. Run `adb shell su 0 dmesg | grep -i pir`. Record the `pir_gpio_status` lines and any GPIO
     number.
  3. If there are no input events: `adb shell su 0 sh -c 'ls /sys/class/gpio; grep -ril pir /sys/devices/platform 2>/dev/null | head'`.
  4. With the screen asleep (Step 4), wave: **does the PIR wake the screen by itself?** yes/no.
- [ ] **Step 6: The rest.** Record each result:
  - `adb shell cat /sys/class/thermal/thermal_zone0/type /sys/class/thermal/thermal_zone0/temp`,
    run as the shell user (no `su`)
  - `adb shell getprop ro.config.low_ram`
  - `adb shell ime list -s` (is Gboard present?)
  - `adb shell ls -l /system/xbin/su /system/bin/su`, plus the first line of `adb shell su --help`
    (AOSP `su` only allows the shell and root users)
- [ ] **Step 7: Write the decision record** in the notes:
  - the **dark strategy order** for Task 6 (the first that works wins);
  - the **PIR kind** for Task 7: `key` (with keycode), `getevent` (with path), `sysfs` (with path)
    or `none`;
  - the thermal path;
  - keyboard OK or not. If not, plan 01 Task 20's in-page keyboard fallback applies.
- [ ] **Step 8: Commit.**
  `git commit -am "frame notes: discovery (backlight, PIR, wake, thermal, keyboard)"`

---

### Task 6: Dark at night (`goDark`, `setBrightness`) with ordered strategies

**Files:**
- Create: `kiosk/src/app/homeboard/kiosk/RootShell.java`. A long-lived `su 0 sh` process; it only
  accepts commands built by `Darkness` and `PirSource` from validated inputs. There is no generic
  exec method.
- Create: `kiosk/src/app/homeboard/kiosk/Darkness.java`
- Create: `kiosk/src/app/homeboard/kiosk/ScreenAdmin.java` and `kiosk/res/xml/screen_admin.xml`.
  This is a device admin whose only policy is `force-lock`, used by `screen-sleep` (upstream PR
  #198 pattern). Activate it with
  `adb shell dpm set-active-admin --user 0 app.homeboard.kiosk/.ScreenAdmin` (**ASK JOE**). Undo:
  `dpm remove-active-admin`.
- Modify: `kiosk/src/app/homeboard/kiosk/MainActivity.java`. Read prefs from intent extras, call
  `Darkness` on start, and schedule the wake.
- Modify: `kiosk/AndroidManifest.xml` (`WAKE_LOCK`; `WRITE_SETTINGS` is granted via appops, not at
  runtime)
- **Note:** validate the backlight `max_brightness` read from sysfs (positive, at most 65535)
  before calling `BridgePolicy.scaleToNode`; its int multiply overflows above about 8.4M.

**Interfaces:**
- Consumes: `BridgePolicy.clampLevel`, `scaleToNode`, `validBacklightPath` (Task 2); discovery
  results (Task 5)
- Produces:
  - `boolean RootShell.available()`, the result of probing `su 0 sh -c id` for `uid=0` with a 3 s
    timeout
  - `Darkness.Strategy`, one of `BACKLIGHT_ROOT`, `BRIGHTNESS_ZERO`, `SCREEN_SLEEP`, `SYSTEM_INIT`,
    `MIN_BRIGHTNESS`. Its `wireName()` returns `backlight-root`, `brightness-zero`,
    `screen-sleep`, `system-init` or `min-brightness`.
  - `boolean Darkness.setLevel(int level)` (1–255)
  - `boolean Darkness.goDark(long wakeAtEpochMs)`
  - `void Darkness.restoreOnStart()`
- New intent extras, saved to prefs and validated:
  - `--es dark_order backlight-root,screen-sleep,min-brightness` (comma list of wire names)
  - `--es backlight_path /sys/class/backlight/<x>/brightness`
- How each strategy goes dark and wakes:
  - **`backlight-root`:** write 0 to the node via `RootShell`. Screen stays awake.
  - **`brightness-zero`:** `Settings.System` brightness 0 (manual mode). Screen stays awake.
  - **`screen-sleep`:** sleep the screen via the device-policy `lockNow()`, which needs the admin
    from upstream PR #198's `ScreenAdmin` pattern. **There is no lock-screen PIN on this frame**,
    so the screen just goes dark. Wake with an `AlarmManager.setExactAndAllowWhileIdle` at
    `wakeAtEpochMs`, which acquires a `SCREEN_BRIGHT_WAKE_LOCK | ACQUIRE_CAUSES_WAKEUP` for 2 s.
  - **`system-init`:** fallback 4 below. It needs Joe's explicit yes, because it breaks the PRD's
    "no `/system` writes in v1" rule.
  - **`min-brightness`:** window brightness at the panel minimum plus the page's black screen.
    This **fails the PRD's "no glow at 2 a.m." anti-goal**, so Joe must accept it explicitly.
- **Restore on start:** `onCreate` re-applies the last `goDark` (if the saved `wakeAt` is still in
  the future) or the last level, before the WebView loads.

- [ ] **Step 1: Root probe from the app process.** Build and install with a debug extra,
  `--ez rootprobe true`, that logs `RootShell.available()`.
  Run: `adb logcat -d -s HomeboardKiosk | grep rootprobe`. Record `true` or `false` in the notes.
  If it's false, drop `backlight-root` from `dark_order`.
- [ ] **Step 2: Implement `RootShell`, `Darkness` and restore-on-start.** The first strategy in
  `dark_order` that is available on this device is used. Log the chosen one at start.
- [ ] **Step 3: Decision gate.**
  - If neither `backlight-root`, `brightness-zero` nor `screen-sleep` passes Steps 4–5 below,
    **stop**. Ask Joe to choose:
    - **fallback 4, `system-init`:** a one-line init script that makes the backlight node writable
      at boot. It writes `/system`, can be restored from the Task 4 backup, and would be done as its
      own reviewed task with its undo written first;
    - **fallback 5, `min-brightness`.**
  - Record his answer in the PRD decision log and the frame notes.
- [ ] **Step 4: On-device verification of going dark.** Using the debug extra
  `--el test_godark_ms 120000`:
  - the panel is dark within 2 s;
  - at about 120 s it wakes to the last level;
  - `dumpsys wifi` shows `CONNECTED` within 30 s of waking. For `screen-sleep`, record the
    reconnect seconds.
- [ ] **Step 5: On-device verification of restore on start.**
  1. Run `test_godark_ms` with 30 minutes, then pull the power and replug.
  2. Expected: the panel is dark again within 10 s of the kiosk starting, with no full-bright
     flash lasting beyond the boot logo.
- [ ] **Step 6: Commit.**
  `git commit -am "kiosk: dark-at-night strategies with restore on start"`

---

### Task 7: Presence (PIR and touch)

**Files:**
- Create: `kiosk/src/app/homeboard/kiosk/PirSource.java`, implementing the kinds `key`,
  `getevent`, `sysfs` and `none`
- Modify: `kiosk/src/app/homeboard/kiosk/MainActivity.java` (`dispatchKeyEvent` for kind `key`;
  touch counts as presence; dispatch to the page)

**Interfaces:**
- Consumes: `PresenceDebouncer` and `validPirPath` (Task 2), `RootShell` (Task 6), discovery
  (Task 5)
- Produces: the `homeboard:presence` event exactly as in the overview contract, plus
  `pir: ok|none|error` for health.
- New extras: `--es pir_kind key|getevent|sysfs|none`, `--es pir_path <path>`,
  `--ei pir_keycode <n>`.
- **Note:** feed `PresenceDebouncer.shouldEmit` from `SystemClock.elapsedRealtime()` (monotonic),
  never wall-clock time; a clock that jumps backwards would suppress presence until it caught up.
  `PirSource` only ever reads the sysfs/getevent path; it never writes or executes it.

How each kind works:
- **`key`:** match `KeyEvent.getScanCode()` or `getKeyCode()` against `pir_keycode` in
  `dispatchKeyEvent`, and consume it.
- **`getevent`:** stream `su 0 getevent -q <path>` through `RootShell`; each line with a non-zero
  value is presence.
- **`sysfs`:** poll the value every 250 ms (as root only if a plain read fails); a 0→1 edge is
  presence.

Restart the source with 5 s backoff if its process exits. After 5 failures in 10 minutes, mark
`pir=error`. Wake a dark screen on presence: call `Darkness.setLevel(lastNightWakeLevel)`, or for
`screen-sleep`, the wake lock. Then dispatch the event after `onResume`.

- [ ] **Step 1: Implement `PirSource`** for the kind the discovery recorded (the others may
  stay unimplemented as `none`).
- [ ] **Step 2: On-device verification.**
  1. Load a test page (`--es url https://<worker-host>/display/?debug=presence`) that lists
     presence events.
  2. Wave 5 times over 20 s. Expected: 5–10 events, never 2 within 2 s.
  3. Leave the room for 2 minutes. Expected: no events.
  4. At night with the panel dark, wave. Expected: it lights within 1 s (PRD F8).
  5. If the PIR can't be read, set `pir_kind=none` and confirm touch still wakes it. Record that
     the walk-up shot is lost (PRD §13).
- [ ] **Step 3: Commit.**
  `git commit -am "kiosk: PIR and touch presence with debounce"`

---

### Task 8: JavaScript bridge and health

**Files:**
- Create: `kiosk/src/app/homeboard/kiosk/HomeboardBridge.java`, added with
  `addJavascriptInterface(bridge, "Homeboard")`
- Create: `kiosk/src/app/homeboard/kiosk/Health.java`

**Interfaces:**
- Consumes: `BridgePolicy.originAllowed` and `healthJson` (Task 2), `Darkness` (Task 6),
  `PirSource` state (Task 7)
- Produces: `window.Homeboard` with `setBrightness(int)`, `goDark(long)`, `getHealth()` and
  `version()`, exactly as in the overview contract. Every method first checks
  `originAllowed(webView.getUrl(), savedUrl)` on the UI thread. A foreign origin is logged
  (`bridge-denied <origin>`) and gets `false`, or `"{}"` from `getHealth`.
- **Notes:**
  - `BridgePolicy.originAllowed` parses the whole URL with `java.net.URI`, which rejects characters
    Chromium leaves raw in queries (`|`, `^`). Compare only scheme and authority (parse up to the
    path) before wiring it to `webView.getUrl()`.
  - `addJavascriptInterface` exposes `window.Homeboard` to every frame, while the origin check sees
    only the top-level URL. The display page must send `Content-Security-Policy: frame-src 'none'`
    (or equivalent) so no cross-origin iframe can reach the bridge.
- Health sources:
  - **SoC temperature:** the thermal path from the notes, millidegrees / 1000, else null.
  - **Free memory:** `ActivityManager.MemoryInfo.availMem / 1048576`.
  - **Uptime:** `SystemClock.elapsedRealtime() / 1000`.
  - **Kiosk version:** `versionName`.

- [ ] **Step 1: Implement the bridge and health.**
- [ ] **Step 2: Verify through `chrome://inspect`** (`--ez debug true`).
  - Run `window.Homeboard.getHealth()` in the page console. Expected: JSON with all six keys and a
    plausible `socTempC`.
  - Navigate the WebView to `https://example.com` and call `window.Homeboard.setBrightness(10)`.
    Expected: `false` and a `bridge-denied` log line.
- [ ] **Step 3: Bump the version** to `0.3.0` (versionCode 3) and commit.
  `git commit -am "kiosk: window.Homeboard bridge with origin check and health"`

---

### Task 9: Restart guarantees

**Files:**
- Modify: `kiosk/src/app/homeboard/kiosk/MainActivity.java`

**Interfaces:**
- Produces:
  - `onRenderProcessGone` returns `true` after removing and destroying the WebView, then calls
    `recreate()`;
  - a default uncaught-exception handler that schedules a relaunch of `MainActivity` in 3 s via
    `AlarmManager`, then lets the process die;
  - a debug extra `--ez test_crash_renderer true` that loads `chrome://crash`.

**Out-of-process rendering is conditional on Android 8.1** (verified, `docs/research/08-plan-facts.md`
§6). It's on for 64-bit devices and for 32-bit devices that aren't low-RAM. This `rk3326_go`
(Android Go) board is likely low-RAM 32-bit, so the renderer probably runs **in the app process**.
Then `onRenderProcessGone` never fires, and a renderer crash takes the whole app down, so the
crash-relaunch path is what saves us. **Don't** force `cmd webviewupdate enable-multiprocess` on a
1 GB board.

- [ ] **Step 1: Check the mode.** Run `adb shell dumpsys webviewupdate | grep -i multiprocess` and
  record "Multiprocess enabled: true/false". If discovery recorded `ro.config.low_ram=true`,
  document the whitelist step in the notes (PRD §13).
- [ ] **Step 2: Implement both handlers.**
- [ ] **Step 3: Verify renderer recovery** with `--ez test_crash_renderer true`.
  - Multiprocess **on**: the page is back within 10 s, and `pidof app.homeboard.kiosk` is
    unchanged.
  - Multiprocess **off**: the app dies and is back in front within 10 s through the relaunch path.
- [ ] **Step 4: Verify app crash recovery.** `adb shell am crash app.homeboard.kiosk` (available on
  API 27). Expected: the kiosk is back in front within 10 s.
- [ ] **Step 5: Commit.**
  `git commit -am "kiosk: recover from renderer and app crashes"`

---

### Task 10: Early soak, inside the return window (5+ days)

**Requires:** plan 01 Task 13 deployed (heartbeats and soak summary). Install the kiosk at
`0.3.0`+ with the discovered extras, standing on the counter (not mounted yet).

- [ ] **Step 1: Keyboard check.** Open Add on the display, tap the title, type `Test`. Expected:
  Gboard appears and the text lands. If not, tell the plan 01 owner to do the Task 20 in-page
  keyboard fallback.
- [ ] **Step 2: Router reboot drill**, once, on day 2. Expected: the display recovers on its own,
  and the summary shows one gap shorter than the reboot time plus 5 minutes.
- [ ] **Step 3: Daily check:** `GET /api/app/devices/<id>/soak?days=1` from the phone page.
- [ ] **Step 4: Pass criteria at day 5:**
  - `maxGapMin` ≤ 10, apart from the drill;
  - `maxSocTempC` < 65;
  - `uptimeResets` == 0 (apart from planned tests);
  - night dark every night, checked by eye on 2 nights;
  - no frozen screen.
- [ ] **Step 5: Keep or return.**
  - **Pass:** keep the unit. If the second unit also passed the board check, keep it as a spare or
    return it (Joe's call).
  - **Fail:** return within the window and either retry with the other unit or switch to the PRD
    §5 tablet fallback. Record the outcome in the notes and commit.

---

### Task 11: Mount and 7-day soak

- [ ] **Step 1: [JOE] Fridge test** (PRD §6).
  1. Check that a magnet holds on the exact spot.
  2. Feel the spot for warmth; prefer the door front.
  3. Pick the outlet: never the fridge's own.
  4. Record the spot in general terms only, e.g. "freezer door, upper left".
- [ ] **Step 2: [JOE] Mount.**
  1. VHB the 4 magnets near the corners, **clear of vents and the PIR window**.
  2. Mount and run the cable in the cord cover, with a slack loop at the hinge.
  3. Check the PIR still fires (Task 7 Step 2).
- [ ] **Step 3: 7-day soak, hands-off** with the full plan 01 MVP running. Pass criteria (PRD §14):
  - **7 days, zero touches**;
  - `maxSocTempC` < 65;
  - `staleStretches` == 0 outside the planned reloads;
  - `maxGapMin` ≤ 10;
  - dark every night.
- [ ] **Step 4: [JOE] Add a calendar reminder** on the Bills calendar for **2027-12-01**: install
  current GTS and ISRG roots before the GlobalSign cross-sign expires on 2028-01-28 (PRD §7.5).
- [ ] **Step 5: Record the results and commit.** Gate passed means launch (plan 03) may start.

```bash
git commit -am "frame notes: 7-day fridge soak results"
```
