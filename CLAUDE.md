# CLAUDE.md: Homeboard, for agents (start here)

> `AGENTS.md` is a symlink to this file, so Claude Code, Codex and other agents read the same guide.

You're an AI coding agent helping your human turn a ~$60 Android photo frame into the family
calendar on their fridge. Read this whole file before you run anything. The details live in
[docs/setup/](docs/setup/).

## What this is

Homeboard has three parts:
- **A Cloudflare Worker** (`src/`, with D1, R2, Access and optional Email Routing). It syncs the
  household's Google Calendars through a Google service account. It serves the fridge page
  (`web/display/`) to the frame and the phone page (`web/app/`) to the adults, and takes photos by
  upload or email.
- **An Android kiosk app** (`kiosk/`). It shows the fridge page full screen, darkens the panel at
  night and reports the frame's health.
- **A hack-night runbook** that makes a stock Frameo frame boot into that kiosk, writing nothing to
  `/system`.

**One household per deploy.**
- Your human brings their own Cloudflare account, domain, Google Cloud project and frame.
- Nothing is hosted for them, and there is no multi-tenant mode.
- A deploy changes **config and secrets only, never code**. If a step seems to need a code change,
  stop and tell your human instead of editing code. The one exception is the throwaway rebuild a
  kiosk update's undo needs ([Kiosk extras](docs/setup/frame.md#kiosk-extras) step 8), which is
  never committed.

**The foundation is Wes Bos's
[photo-frame-dashboard](https://github.com/wesbos/photo-frame-dashboard) (MIT).**
- `kiosk/` is a fork of his Home HQ kiosk; see [kiosk/NOTICE](kiosk/NOTICE).
- The board check and the hack rules come from his device docs.
- Any frame this repo doesn't cover belongs to his
  [device index](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md).

**The reference unit.** One SSA RK3326 frame went through hack night, discovery and the kiosk
extras here, most of it with the older `.MainActivity` form of the kiosk commands. The commands run
on it, each result and the undos that were actually run are in
[docs/frame-notes/ssa-rk3326.md](docs/frame-notes/ssa-rk3326.md). An undo not recorded there as
done is written down, not yet run. "On the reference unit" in these docs means that file.

## Rules

These rules are blocking. If a request would break one, stop and say so.

### Hack rules (PRD §4.2)

Adopted from Wes's repo, through PRD §4.2. Where the PRD differs, these win: notes go in
`private/frame-notes.md`, never `docs/frame-notes/`. Every step on the frame follows all nine.

1. **Ask before every write to the frame.** Say what will change and how to undo it, then wait for
   a yes.
2. **No writes before a verified backup.** `tools/frame-backup.py` must print `BACKUP VERIFIED`.
3. **Read every write back.** Don't trust `OKAY` or `Success`; check the state the command changed.
4. **Stop at the first mismatch.** If the output differs from what the docs expect, stop and show
   your human. Don't improvise a fix on the device.
5. **One change at a time, with its undo written down first.**
6. **Pin downloads by SHA-256.**
7. **Keep firmware dumps private.** They never enter git, a chat, an issue or a cloud drive.
8. **Write notes as you go**, in `private/frame-notes.md` (gitignored), with the same sections as
   the reference notes.
9. **Prove the way back before you close the way in.** The two-finger hold must reach Android
   Settings before the kiosk becomes Home and before the vendor apps go off.

### Never on the frame

- **No `/system` writes and no flashing.** That means no WebView swap, no init script, no custom
  ROM. Nothing in this repo needs one.
- **Never use Fully Kiosk.** Its version 1.58.1 disabled ADB and bricked some frames, and recovery
  needed soldering.
- **ADB over USB only.** Never run `adb tcpip`.
- **Never print or record serials or MACs.**
  - Use `adb get-state`, not `adb devices -l`.
  - Never run `getprop ro.serialno`, a bare `getprop` or `ip addr`.
  - Notes also never hold SSIDs, IP addresses, hostnames, backup hashes or pairing codes.
- **Never paste the frame's `dmesg` unfiltered.** The reference unit's Wi-Fi driver logs session
  keys (`key:` and `AICWFDBG` lines).

### The frame is hostile hardware

- It holds **nothing but a revocable device cookie.** No Google login on it, ever, and no other
  credential.
- It joins an **IoT or guest network only**, isolated from laptops and phones, and only after the
  vendor apps are off.
- **The kiosk is the only app you install on it.** On the reference unit, `su` lets any app become
  root.
- **Kiosk settings go over ADB only, to `app.homeboard.kiosk/.ConfigActivity`.** It's protected by
  `android.permission.DUMP`, so no ordinary app on the frame can reconfigure the kiosk (root still
  can, and on this board any app can get root).
  - `.MainActivity` ignores extras; an old `.MainActivity --es …` command changes nothing.
  - The kiosk saves only `https://` URLs, or plain `http://127.0.0.1` (the bundled offline page).

### Never commit household data

- **Household data** means calendar IDs, emails, phone numbers, sender allowlists, the Worker hostname, family
  names, lat/lon, Wi-Fi names, serials, MACs, IPs and backup hashes.
- It lives in D1 (through the phone page), in Worker secrets, or in gitignored files:
  `wrangler.jsonc`, `.dev.vars`, `private/`, `backups/`.
- Firmware backups go outside the clone, in `~/homeboard-backups/`
  ([Backup](docs/setup/frame.md#backup)). `backups/` stays gitignored only as a safety net.
- Real photos and screenshots of real data never enter git. Use the demo data (`seed/demo.json`,
  the made-up Alex and Sam) or Filming mode.
- **Every commit runs gitleaks.** Turn the hook on once per clone:
  `git config core.hooksPath .githooks`. It needs gitleaks (`brew install gitleaks`). Never commit
  with `--no-verify`.

### Outward steps need your human's yes

That means anything touching their Google, Cloudflare or GitHub accounts, any secret, any spend,
and anything public, including issues and PRs here or on Wes's repo.

### If your human asks for code changes

- **The fridge page targets the frame:** 1280×800 at 160 dpi, Android WebView 106. JS builds to
  `chrome106`.
- **No `oklch()`, `color-mix()`, CSS nesting, `:has()` or 8-digit hex colors.** Vite won't lower
  them, and WebView 106 can't run them.
- No endless animations on the fridge page. One animated icon used about 1.8 cores on a frame.
- Run the tests and the typecheck (see the repo map) before you call a change done.

## Before anything: which frame?

Ask your human whether they have the frame yet.

- **Not yet:** that's fine. Google and Cloudflare don't need it, and desktop Chrome at 1280×800
  can be the screen until it arrives. When they buy, use [Buy](docs/setup/frame.md#buy). Run the
  board check as soon as it arrives, inside the return window.
- **In hand:** run the board check before anything else on it. It's offline and read-only.

**The board check** ([details](docs/setup/frame.md#board-check)):
1. Your human powers it on and **skips Wi-Fi** in first-run setup. If it has already been online,
   your human forgets the network on the frame by hand first, and the full check still runs.
2. They turn on Frameo → Settings → About → Beta Program → **ADB Access**.
3. Connect a USB data cable and run `adb get-state`. Expect `device`. `unauthorized` means your
   human accepts the prompt on the frame ("Always allow from this computer"); then run it again.
4. Run these, all read-only:

   ```bash
   adb shell getprop ro.build.fingerprint
   adb shell getprop ro.build.display.id
   adb shell dumpsys webviewupdate | grep -i "current webview package"
   adb shell ls /system/bin/iotv
   adb shell pm list packages | grep -i -E 'aimor|qeota'
   ```

5. Keep the frame only if all four of these hold:
   - the fingerprint starts `rockchip/rk3326_go/rk3326_go:8.1.0/`, and the firmware starts
     `SSA_Frame_`;
   - the WebView is 106 or newer;
   - `ls` says "No such file or directory";
   - the package search prints nothing (no AiMOR remote-root apps).

**If the fingerprint doesn't start `rockchip/rk3326_go/rk3326_go:8.1.0/`, or the firmware
(`ro.build.display.id`) doesn't start `SSA_Frame_`, stop. It's a different board. Tell your human
this repo's steps don't apply, and point them to Wes Bos's device index:**
<https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md>. Don't adapt these
steps to another board.

Also stop, and tell your human to return the frame inside its window, if any of these is true:
- **`/system/bin/iotv` exists.** That's a hidden root agent that keeps a connection to a vendor
  server.
- **An AiMOR app is installed** (`com.efercro.os.aimor` or `com.yhk.qeota`). It runs root
  commands sent from a vendor server, and this repo doesn't cover removing it.
- **The WebView is older than 106, even with the right fingerprint.** The fingerprint alone doesn't
  catch this: one listing shipped this board with WebView 61. Reaching 106 means a `/system` swap,
  which this repo never does.

## Order of work

Do these in order. Each step links to its guide.

1. **Google setup:** [docs/setup/google.md](docs/setup/google.md). Start with the calendar
   inventory, before the service account.
2. **Cloudflare setup:** [docs/setup/cloudflare.md](docs/setup/cloudflare.md): the plan, D1 and
   R2, secrets and Access.
3. **Deploy:** [Deploy](docs/setup/cloudflare.md#deploy) and its
   [required controls](docs/setup/cloudflare.md#required-controls), then the phone page and
   [pairing a screen](docs/setup/cloudflare.md#pair-the-frame). A desktop browser can stand in for
   the frame; revoke the stand-in on the Devices tab once the real frame is paired.
4. **Frame hack:** [docs/setup/frame.md](docs/setup/frame.md): the board check, the backup and
   hack night.
5. **Kiosk extras:** [Discovery](docs/setup/frame.md#discovery) and
   [Kiosk extras](docs/setup/frame.md#kiosk-extras): dark at night, touch wake and the crash
   checks.
6. **Install:** [docs/setup/install.md](docs/setup/install.md): the fridge test, magnets, power
   and heat.
7. **Soak:** [Soak test](docs/setup/install.md#soak-test): an early soak on the counter inside the
   return window, then 7 days hands-off on the fridge.

Steps 1–3 don't need the frame, and the board check doesn't need the Worker. If the frame arrives
first, run the board check at once (return windows are short), then go back to step 1.

## Stop-and-ask points

At each of these, stop. Say what you're about to do, what it changes and how to undo it. A yes
covers that one step, not the ones after it.

**Accounts, secrets and spend**
- **Any account step:** the Google Cloud project, the service account and its key,
  `npx wrangler login`, D1, R2, Zero Trust and Access, Email Routing, a custom domain. Your human
  does every login and consent screen. **Do not continue until your human says yes.**
- **Any secret** (the service-account key, the ntfy topic). Never print one, paste it into chat or
  type it into a command line. Keep it in `private/` and pipe it in, or have your human type it at
  wrangler's prompt in their own terminal. **Do not continue until your human says yes.**
- **Anything that costs money:** Workers Paid, a domain, the frame and the kit. **Do not continue
  until your human says yes.**
- **`npm run db:migrate:remote` and `npm run deploy`.** Both change their Cloudflare account.
  **Do not continue until your human says yes.**
- **Pairing any screen.** First, every line of the
  [required controls](docs/setup/cloudflare.md#required-controls) must hold: Access on `/app*` and
  `/api/app/*` only, a policy naming individual emails, the cookie settings, the rate limit on
  `POST /api/pair/start`, `workers_dev` off, no `DEV_BYPASS_ACCESS`. Pairing itself starts on the
  phone: your human taps **Pair a frame** on the Devices page, which opens a 10-minute window.
  **Do not continue until they all hold and your human says yes.**
- **Texting a note (Telnyx):** creating the Telnyx account, buying the number (about $1 a month),
  the messaging profile and its webhook, and putting the account's public key in `wrangler.jsonc`
  ([Text a note](docs/setup/cloudflare.md#text-a-note-telnyx-optional)). Your human does the
  sign-up, the checks, the card and the purchase. Phone numbers (the Telnyx number and the senders)
  are household data: they go in through the phone page only, never into a file you commit or chat.
  **Do not continue until your human says yes.**
- **Calendar changes:** sharing each calendar with the service account, and the optional Phase 0
  spike, which adds and deletes a test event on their Family calendar. **Do not continue until your
  human says yes.**

**The frame**
- **Every write to the frame.** That means installing or updating the kiosk, granting a
  permission, setting Home, disabling an app, saving a kiosk setting, any root write, any reboot or
  power cut you ask for. **Do not continue until your human says yes.**
- **The backup must report `BACKUP VERIFIED` before any write.**
  - Any other result is a stop.
  - If your human asks to skip the backup, say no and explain why. There's no path past this point
    without it.
  - **Do not continue until the backup prints `BACKUP VERIFIED` and your human says yes.**
- **Vendor apps are disabled before Wi-Fi.** Frameo and both updaters must still show
  `enabled="3"` after a reboot before the frame joins any network. **Do not continue until that
  holds and your human says yes.**
- **Any `/system` change** (a WebView swap, an init script, a CA in the system store, flashing) is
  not part of this repo. Don't do it. Tell your human it's outside these docs, and stop.
- **The dark strategies that glow or need extra setup.** `brightness-zero` and `min-brightness`
  glow at night. `screen-sleep` needs a device admin whose undo is by hand. **Do not continue until
  your human says yes.**
- **Any mismatch with the expected output.** Stop and show it. **Do not continue until your human
  says yes.**

**Anything public**
- **An issue or PR, here or on Wes's repo, or notes posted anywhere.** Strip notes to fingerprints
  and firmware versions first. **Do not continue until your human says yes.**

## Repo map

| Path | What it is |
|---|---|
| `src/` | The Worker (Hono, TypeScript): sync, fridge and phone APIs, pairing, email-in, text-a-note, crons, alerts |
| `web/display/` | The fridge page (Preact), served at `/display/` |
| `web/app/` | The phone page (Preact), served at `/app/` behind Access |
| `migrations/` | The D1 schema |
| `wrangler.example.jsonc`, `.dev.vars.example` | Config and secret names, with placeholders. Your copies are gitignored |
| `kiosk/` | The Android kiosk, a Home HQ fork. [kiosk/README.md](kiosk/README.md) covers its settings, bridge and crash recovery |
| `tools/frame-backup.py` | The read-only, verified firmware backup |
| `scripts/` | `seed-dev.mjs` (local demo data) and `spike-calendar.ts` (the Phase 0 service-account check) |
| `seed/demo.json` | The made-up demo household (Alex and Sam) |
| `test/` | Worker and page tests (Vitest) |
| `docs/setup/` | The setup guides |
| `docs/frame-notes/ssa-rk3326.md` | The reference unit's notes |
| `docs/PRD.md`, `docs/research/`, `docs/superpowers/plans/` | The design, the evidence behind it and the build plans |
| [SECURITY.md](SECURITY.md) | How to report a vulnerability, and the threat model |

Gitignored, for household data and dumps: `wrangler.jsonc`, `.dev.vars`, `private/`, `backups/`.
Firmware backups go outside the clone, in `~/homeboard-backups/`.

Commands, from the repo root (Node 22, as in CI):

```bash
npm ci                           # once
npm test                         # Vitest
npm run typecheck
npm run build                    # builds dist/
npm run deploy                   # build + wrangler deploy: ask first
npm run db:migrate:remote        # D1 migrations on Cloudflare: ask first
./kiosk/test.sh                  # kiosk logic; needs JDK 17
python3 kiosk/test-navigation.py
python3 tools/test_frame_backup.py
```

- **Local dev:** copy `.dev.vars.example` to `.dev.vars` and `wrangler.example.jsonc` to
  `wrangler.jsonc`. Then run `npm run db:migrate:local`, `npm run seed:dev`, `npm run dev:worker`
  and `npm run dev:web`.
- **Building the kiosk APK for the frame:** `KIOSK_SITE=kiosk/hello ./kiosk/build.sh`, as in
  [Hack night Step 1](docs/setup/frame.md#step-1-build-the-kiosk). Always bundle `kiosk/hello`:
  the offline page at `http://127.0.0.1:8765/` is the fallback and an undo in
  [Recovery](docs/setup/frame.md#recovery). [kiosk/README.md](kiosk/README.md#build-and-install)
  has the toolchain.
