# 08 — Plan facts (verified 2026-10-22)

## 1. Cloudflare Images binding
- Config: `"images": { "binding": "IMAGES" }`. `.output()` returns a **Promise** of a result object with `.response()`, `.image()` (stream) and `.contentType()`. Format values are MIME strings (`image/jpeg|png|gif|webp|avif|rgb|rgba`). The binding types have no `metadata` option. `.info(stream)` is free and returns `{format, fileSize, width, height}`. Sources: https://developers.cloudflare.com/images/transform-images/bindings/ and the `ImagesBinding` types in `@cloudflare/workers-types` 5.20261022.1.
- Pricing: every account starts on Images Free, with **5,000 unique transformations/month**. Above that, new transformations fail with error **9422** and nothing is charged. More than 5,000 needs an **Images Paid** plan: 5,000 included, then $0.50 per 1,000. Binding calls are billed as "Images Transformed". Nothing says Workers Paid raises the cap. https://developers.cloudflare.com/images/pricing/
- Input formats: PNG, JPEG, GIF, WebP, SVG, **HEIC** (added 2025-07-08), and AVIF (Enterprise only). The binding page does not mention HEIC. https://developers.cloudflare.com/images/get-started/limits/ , https://developers.cloudflare.com/changelog/post/heic-support/
- EXIF: "Color profiles and EXIF rotation are applied to the image even if the metadata is discarded." JPEG output keeps only the copyright tag by default. **Non-JPEG output always discards all metadata**, including GPS. https://developers.cloudflare.com/images/optimization/features/
- Limits: binding `.input()` accepts up to **20 MB**. General limits are 100 MP area and 12,000 px per side.
- Local dev: offline `wrangler dev` and Vitest support only `width`, `height`, `rotate` and `format`. Use `wrangler dev --remote` for full fidelity.

**Pin in the plan:** `const r = await env.IMAGES.input(req.body).transform({ width: 1600, fit: "scale-down" }).output({ format: "image/webp", quality: 80 }); return r.response();` Check size ≤ 20 MB first. Budget 5,000 transforms/month and handle 9422 explicitly.

## 2. Email Routing → Email Workers
- Signature: `async email(message, env, ctx)`. `message` has: `from` (envelope MAIL FROM), `to` (envelope RCPT TO), `headers: Headers`, `raw: ReadableStream<Uint8Array>`, `rawSize: number`, `canBeForwarded`, `setReject(reason)`, `forward(rcptTo, headers?)` and `reply(...)`. https://developers.cloudflare.com/email-routing/email-workers/runtime-api/
- Checks before the Worker runs: mail "must either pass SPF or be correctly signed with DKIM. Emails that fail both checks are rejected". Mail is also "rejected if they fail authentication according to the sender's DMARC policy". https://developers.cloudflare.com/email-routing/postmaster/ — My inference: this does **not** stop a spoofed `From:` header on a domain with `p=none` or no DMARC record.
- Auth-result headers: **not reliably available to the Worker.** No doc says Email Routing adds `Authentication-Results` for Worker delivery. Open issue workerd#6740 (2026-05) reports no `Authentication-Results`, no `Received-SPF`, and only the upstream `ARC-Authentication-Results`. It does report `x-cf-spamh-score`. https://github.com/cloudflare/workerd/issues/6740 . The `ARC-Authentication-Results: i=1; mx.cloudflare.net; …` header is documented only for the forwarding flow (https://blog.cloudflare.com/email-routing-subdomains/).
- Max size: **25 MiB inbound**. https://developers.cloudflare.com/email-routing/limits/
- Parser: Cloudflare still recommends `postal-mime`. Latest is **4.1.4** (2026-10-22). v4 is a TypeScript rewrite. Since v3, duplicate headers resolve to the first occurrence. `PostalMime.parse()` accepts a `ReadableStream`.
- DNS: "You must be using Cloudflare DNS to use Email Service." https://developers.cloudflare.com/email-routing/get-started/enable-email-routing/ . workers.dev cannot receive mail. That isn't stated directly, but routing is set per zone through MX records. Email Routing is on the Free and Paid plans.

**Pin in the plan:** `const parsed = await PostalMime.parse(message.raw)`. Reject if `rawSize > 25*1024*1024`. Authorize with an unguessable recipient address plus a sender allowlist. Never trust headers alone. If `ARC-Authentication-Results` is read at all, match the authserv-id exactly to `mx.cloudflare.net`.

## 3. Google Calendar private events
- `events.list` accessRole `reader`: "Private events will appear to users with reader access, but event details will be hidden." https://developers.google.com/workspace/calendar/api/v3/reference/events/list
- Sharing concept: private event details are "only visible to users with at least `writer` access". `freeBusyReader` "does not allow access to event details". https://developers.google.com/workspace/calendar/api/concepts/sharing
- The UI label is "See event details", which maps to `reader`. The Help Center also says private events marked *Free* "don't appear on the calendar at all". https://support.google.com/calendar/answer/37082

**Pin in the plan:** for `reader`, assume a private event comes back with `start` and `end` only and no `summary`, `description`, `location` or attendees. Render it as "Busy". For `freeBusyReader`, use `freebusy.query`, not `events.list`.

## 4. Package versions (npm view, 2026-10-22)
| pkg | latest | notes |
|---|---|---|
| preact | 11.0.1 | 11.0.0 shipped 2026-09-30. The 10.x line is at 10.29.8 |
| @preact/preset-vite | 2.10.6 | peer `vite 2.x…8.x` ✓. Its `@prefresh/vite` peers `preact ^10.4 \|\| ^11.0.0-0` ✓. Its own dev setup tests against preact 10 |
| @testing-library/preact | 3.2.6 | peer `preact >=10`. Published today |
| vite | 8.3.5 | |
| vitest | 5.0.5 | peer `vite ^6.4\|\|^7\|\|^8` |
| hono | 4.13.13 | 5.0.0-rc.1 is on the `next` tag |
| jose | 6.2.13 | |
| ical.js | 2.2.1 | ESM, zero deps, no Node built-ins → fine in Workers |
| postal-mime | 4.1.4 | |
| wrangler | 4.152.0 | |
- **Watch:** `@cloudflare/vitest-pool-workers` 0.23.0 peers **vitest ^4.1.0**, not 5.
- ical.js: `RecurExpansion` handles RRULE, RDATE and EXDATE. Its source says it is "intended… to be used with ICAL.Event which handles recurrence exceptions". `new ICAL.Event(vevent)` automatically links sibling VEVENTs that have a RECURRENCE-ID. Use `event.iterator()` and `event.getOccurrenceDetails(t)`.

**Pin in the plan:** preact ^11.0.1 (fall back to ^10.29.8 if preset-vite HMR misbehaves), @preact/preset-vite ^2.10.6, vite ^8.3.5, hono ^4.13.13, jose ^6.2.13, ical.js ^2.2.1, postal-mime ^4.1.4, wrangler ^4.152.0. Use vitest ^5.0.5 for the frontend. Use vitest 4.1.12 for the Worker package if it uses vitest-pool-workers. Expand events with `ICAL.Event` + `iterator()` + `getOccurrenceDetails()`, with a bounded window. Register the feed's VTIMEZONEs in `ICAL.TimezoneService`.

## 5. Workers Cron Triggers
- `* * * * *` is documented as "At every minute", so the minimum interval is 1 minute. Times are UTC. https://developers.cloudflare.com/workers/configuration/cron-triggers/
- Limits are **per account: 5 on Free, 250 on Paid**. No per-Worker limit is documented (docs issue cloudflare-docs#29326). CPU on Paid is 30 s for intervals under 1 h. Wall time is 15 min. https://developers.cloudflare.com/workers/platform/limits/
- `controller.cron` is "the value of the Cron Trigger that started the ScheduledEvent". The docs example uses `switch (controller.cron)`, and the string must match the config exactly, spacing included. Other fields: `scheduledTime`, `noRetry()`. https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/

**Pin in the plan:** `"triggers": { "crons": ["* * * * *", "0 4 * * *"] }` and `switch (controller.cron) { case "* * * * *": … }`, using shared string constants.

## 6. Android 8.1 (API 27)
- `am crash [--user <USER_ID>] <PACKAGE|PID>` **exists** on 8.1 and 8.0 (AOSP `ActivityManagerShellCommand.java` at tag android-8.1.0_r1, `runCrash` → "shell-induced crash"). https://android.googlesource.com/platform/frameworks/base/+/refs/tags/android-8.1.0_r1/services/core/java/com/android/server/am/ActivityManagerShellCommand.java
- Out-of-process renderer **is conditional on 8.1**. AOSP 8.1 `SystemImpl.isMultiProcessDefaultEnabled()` returns `SUPPORTED_64_BIT_ABIS.length > 0 || !isLowRamDeviceStatic()`. Chromium: "Low memory 32-bit devices running API26-29 still use an in-process renderer." https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/renderer/README.md . To check, `adb shell dumpsys webviewupdate` prints "Multiprocess enabled: …". To force it on, run `adb shell cmd webviewupdate enable-multiprocess`.
- `onRenderProcessGone` (API 26): return `true` if handled. "Otherwise, application will crash if render process crashed, or be killed if render process was killed by the system." Test with `loadUrl("chrome://crash")`. https://developer.android.com/reference/android/webkit/WebViewClient

**Pin in the plan:** override `onRenderProcessGone`: destroy and recreate the WebView, then `return true`. On the target tablet, verify `dumpsys webviewupdate` shows multiprocess enabled. If it doesn't, the callback never fires and only process-level restart (`am crash` / watchdog) applies.

## Unverified
- Whether the Images **binding** accepts HEIC. It is documented for Images in general, not for the binding. Smoke-test with `wrangler dev --remote`.
- Whether EXIF auto-rotation applies to binding input. It is documented for transformations generally.
- How "unique transformation" is counted for stream input.
- Whether Workers Paid alone raises the 5,000/month cap. Assume it doesn't.
- The exact field set `events.list` returns for private events (`reader`) and for any event under `freeBusyReader`. Whether private-and-free events appear in the API at all.
- workers.dev receiving email. Inferred to be impossible, but not explicitly documented.
- WebView **106** specifically honoring the 8.1 multiprocess setting. Inferred from the Chromium README.
