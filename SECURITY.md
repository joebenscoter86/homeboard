# Security

Homeboard is a personal project. Each copy is deployed and run by one household on its own
Cloudflare and Google accounts, so there's no shared service to attack. Each deploy holds a
household's calendars and photos, though, and the frame it runs on is cheap, rootable hardware.
Reports are welcome.

## Reporting a vulnerability

**Report privately, through GitHub's private vulnerability reporting.**
1. Open this repository's **Security** tab.
2. Choose **Report a vulnerability**.

- Please don't open a public issue for a security problem.
- Include what you found, the file and line or the request involved, and the steps to reproduce.
- Use made-up data in the report (see [Never post in an issue](#never-post-in-an-issue)).
- This is maintained in spare time, so there's no promised response time. Reports are read, and
  fixes go in as soon as they can.

**What's in scope:** this repo's code, config and docs:
- the Worker;
- the fridge and phone pages;
- the kiosk app and its `window.Homeboard` bridge;
- `tools/frame-backup.py`;
- the setup guides, if following them leads to a weaker setup.

**What isn't:** flaws in Cloudflare, Google, Android or the frame's firmware themselves; report
those to their vendors. Flaws in Wes Bos's upstream kiosk belong in
[his repo](https://github.com/wesbos/photo-frame-dashboard), unless they're in code changed here.

## Threat model

The full version is in [docs/PRD.md §7.5](docs/PRD.md). The pre-launch review, with every finding
and what was fixed or accepted, is in [docs/security-review.md](docs/security-review.md). In short:

**The frame is hostile hardware.**
- It runs unpatched Android 8.1.
- Some boards sold under the same listings ship vendor apps that take root commands from a vendor
  server. The board check returns those ([docs/setup/frame.md](docs/setup/frame.md#board-check)).
- On the reference unit, `su` lets any app become root, and SELinux is permissive.
- Its WebView 106 can't be updated without a `/system` write, which this repo never makes. Browser
  engine bugs found after 106 stay unpatched on the frame.
- The kiosk trusts user-installed CAs on purpose, so the roots needed for the 2028 certificate
  change can go in without touching `/system`. The flip side: anyone with hands on the frame's
  Android Settings could add a CA of their own.
- So the frame is trusted with nothing it can't lose.

**It holds only a revocable device token.**
- **No Google login on the frame** and no service-account key. The Worker holds the Google
  credential as a secret.
- **The frame's only credential** is a random device token in an HttpOnly cookie. It comes from a
  one-time pairing:
  - An adult arms it on the phone page, behind Access. That opens a 10-minute window, and outside
    it the Worker refuses every request for a code.
  - The phone page shows where each pending request came from (country and network).
  - The adult approves by typing the code the frame shows. That pairs one frame and closes the
    window.
- D1 stores only the token's SHA-256. Revoking it on the phone page cuts the frame off at its next
  request.
- **What the token reaches:** the `/api/display/*` routes. Those show the household's calendar,
  notes and photos, add events to the Family calendar, dismiss the fridge note and post the frame's
  heartbeat. Private events reach the frame as "Busy", with no title or location.

**It lives on an IoT or guest network.**
- It's isolated from laptops and phones, and joins only after the vendor apps are disabled.
- It needs nothing but HTTPS to one hostname, plus network time.
- ADB is over USB only, never `adb tcpip`.

**The kiosk bridge.**
- `window.Homeboard` answers only the saved display URL's origin (scheme, host and port).
- The fridge page forbids frames (`frame-src 'none'`), so no embedded page can reach it.
- The page passes numbers only. The kiosk's root shell runs only commands the kiosk builds itself
  from validated values (the backlight write and a root check), never a string from the page.
- **Only ADB, or root, can reconfigure the kiosk.** Its settings go to `.ConfigActivity`, which
  requires `android.permission.DUMP`. The ADB shell holds that, and an ordinary app doesn't. On the
  reference unit any app can get root, though, and root can start it too: one more reason the kiosk
  is the only app on the frame. The dashboard activity ignores intent extras and isn't offered as a
  browser for other apps' links.
- **The kiosk saves only `https://` URLs, or plain `http://127.0.0.1`** for the bundled offline
  page. Cleartext is allowed only to `127.0.0.1`.

**The Worker.**
- **The phone page and `/api/app/*`** sit behind Cloudflare Access, which allows only the adults.
  - The Worker verifies the Access token itself, and refuses cross-site writes.
  - With `ACCESS_ALLOWED_EMAILS` set, it also refuses any Access identity that isn't on that list.
- **There's one hostname.** The `*.workers.dev` URL is off.
- **Several controls live in the deploy, not the code:** the Access paths and policy, the Access
  cookie settings, the rate limit on `POST /api/pair/start`, `workers_dev: false` with one custom
  domain, and the email route. They're
  required steps in [docs/setup/cloudflare.md](docs/setup/cloudflare.md#required-controls); a
  deploy that skips one is weaker than this model assumes.
- **Email-in** accepts a photo only when all of these hold:
  - it was sent to the secret address the Worker generates (130 random bits; typed addresses are
    refused);
  - its envelope sender is on the allowlist;
  - its header From matches that sender.

  Images only, size-capped. "New address" on the phone page turns the old address off at once.
- **Texting a note** (optional, off unless `TELNYX_PUBLIC_KEY` is set) takes a text only when its
  Ed25519 signature checks out (within 5 minutes), it was sent to this deploy's number, and its
  sender is on the allowlist; a Telnyx event id is used once, and a sender gets at most 30 notes an
  hour. Other texts are dropped with an empty 200. A spoofed caller ID can still post a fake sticky
  note as an allowed sender (140 characters, nothing else read or written). Accepted, pending the
  owner's sign-off: N6 in [docs/security-review.md](docs/security-review.md).
- **Secrets** (the service-account key, the ntfy topic and, if set, `ACCESS_ALLOWED_EMAILS`) are
  Worker secrets. Household data, the photo-sender allowlist included, lives in D1, not in the code.
- **Alerts** say what's wrong, never which frame or calendar: ntfy is a third party's server.
  Worker error logs record an error's name, not a message that could quote a row.

**Known limits, accepted for v1:**
- Anyone who can install an app on the frame, or who has it on USB, can become root and read the
  device token. Revoke it if the frame leaves your hands.
- The reference unit's Wi-Fi driver writes its per-connection keys to the kernel log, which any
  root app can read.
- The Worker can't see SPF or DKIM results for emailed photos. It relies on Email Routing's checks,
  the secret address and the sender's DMARC policy. Anyone with the secret address plus one allowed
  sender's address can put a picture on the fridge, so the address is treated like a password.

## Never post in an issue

Issues, pull requests and discussions are public. Never post any of these; for a security report,
use the private report above, and still leave them out:

- **Keys and secrets:**
  - the service-account JSON key (`GOOGLE_SA_KEY_JSON`, `private/sa-key.json`);
  - the ntfy topic;
  - the `hb_device` cookie;
  - Cloudflare Access tokens or the `CF_Authorization` cookie;
  - Wrangler or API tokens;
  - the contents of `.dev.vars` or `wrangler.jsonc`.
- **Firmware:** dumps, backups, `manifest.json` files and backup hashes.
- **Identifiers:**
  - device serials, MAC addresses, IP addresses and Wi-Fi network names;
  - unfiltered `dmesg` from the frame (it can hold Wi-Fi keys) or unfiltered `getprop`.
- **Household data:**
  - the Worker hostname and calendar IDs;
  - ICS feed addresses (they're secrets in all but name);
  - the photo email address and the sender allowlist;
  - pairing codes, family names, coordinates;
  - screenshots or photos that show real events.

**What is fine to post:** board fingerprints, firmware versions, WebView versions, kiosk log lines
(they mask URLs as `https://***`), and the error text the phone page shows. If unsure, leave it out
and describe it instead.
