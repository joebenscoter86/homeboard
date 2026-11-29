# 07: Old Android WebView, TLS and performance for a photo-frame kiosk

Researched 2026-10-22. "Live" means I checked it today with openssl, npm, AOSP source, chromiumdash or MDN browser-compat-data 8.1.7.

## 1. WebView ceiling

| Android | Newest Chrome / WebView | Evidence |
|---|---|---|
| 6.0 / 6.0.1 | **106** (WebView 106.0.5249.126, Oct 2022). Chrome 107 requires 7.0 | [APKMirror API-23 builds](https://www.apkmirror.com/apk/google-inc/android-system-webview/variant-%7B%22arches_slug%22:[%22arm64-v8a%22,%22armeabi-v7a%22],%22minapi_slug%22:%22minapi-23%22%7D/), [Neowin](https://www.neowin.net/news/google-chrome-is-ending-support-for-two-ancient-versions-of-android/) |
| 7.x | **119** (Chrome 120 dropped Nougat) | [gHacks](https://www.ghacks.net/?p=203825) |
| 8.0/8.1, 9 | **138** (Chrome 139, Aug 2025, requires Android 10) | [9to5Google](https://9to5google.com/2025/06/26/google-chrome-android-versions-no-longer-supported-2025/) |
| 10 | **Still supported.** The [requirements page](https://support.google.com/chrome/a/answer/7100626) says "Android 10 or later". Current stable is 156.0.8078.47 (live, [chromiumdash](https://chromiumdash.appspot.com/fetch_releases?channel=Stable&platform=Webview&num=1)) | |

**Who provides WebView** ([Chromium legacy-OS doc](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/legacy-os-behavior.md)):
- **Android 5–6:** one package, set by the framework string `config_webViewPackageName`. There is no picker.
- **Android 7–9:** Chrome ("Monochrome") can act as the WebView. Developer Options lets you pick among packages listed in `config_webview_packages.xml`.
- **Android 10+:** standalone WebView or Trichrome.

**Updating or replacing it on a rooted frame**
- **Firmware already uses Google's provider (`com.google.android.webview`):** `adb install -r` the armeabi-v7a WebView 106 APK. The signature matches, so root isn't needed.
- **AOSP firmware (`com.android.webview`, typical on Rockchip/Allwinner):** Android ignores Google's APK. You have two options:
  - Patch `config_webViewPackageName` in `framework-res.apk` (apktool; risks a brick).
  - Replace `/system/app/webview` with a build that uses the `com.android.webview` package name.
- **No ready-made fork runs on Android 6:**
  - Bromite's last SystemWebView (108) needs 7.0+ ([bromite.org](https://www.bromite.org/system_web_view)).
  - [Mulch](https://divestos-archive.codeberg.page/page/our_apps) and [Cromite](https://gitlab.e.foundation/e/os/cromite/-/blame/master/README.md) need 8.0+, and so does the "Open WebView" Magisk module.
  - Magisk itself supports 6.0+ (live, from its README).
- **Android 7+:** install the provider, add it to `config_webview_packages.xml` with an overlay or Magisk module, then run `adb shell cmd webviewupdate set-webview-implementation <pkg>` ([providers doc](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md)).
- **Practical on Android 6?** Only when the provider is Google's. Framework-res surgery is fine for one frame, not a fleet. 106 has had no patches since 2022, so point the frame only at your own origin.
- **Escape hatch:** Firefox 143 (the last for Android ≤7, [Mozilla](https://blog.mozilla.org/futurereleases/2025/09/15/raising-the-minimum-android-version-for-firefox/)) has its own CA store but is heavy on 1 GB.

## 2. Building for old WebViews

**What Vite does by default** ([guide](https://vite.dev/guide/build), [options](https://vite.dev/config/build-options)):
- Vite 8.3.5 targets `baseline-widely-available`, which resolves to Chrome 111.
- Even with `target: 'es2015'`, it still needs dynamic import plus `import.meta`, so Chrome 64+.
- It adds no polyfills.

**@vitejs/plugin-legacy 8.2.3** (peer `vite ^8`):
- It emits Babel `preset-env` chunks as **SystemJS** modules, loaded through `<script nomodule>`.
- It adds a polyfill chunk with usage-based core-js 3 and `regenerator-runtime`. Detection covers ES features only, so DOM APIs go in `additionalLegacyPolyfills`.
- Modern chunks need dynamic import, async generators **and `import.meta.resolve` (Chrome 105)**. WebViews 61–104 therefore download the modern bundle, fail the check, then load the legacy one. For a kiosk, set **`renderModernChunks: false`**.
- The plugin does not touch CSS. Vite 8's Lightning CSS (driven by `build.cssTarget`) lowers nesting, modern colours, media ranges, simple `:is()`, and `clamp()` when its arguments are known. It does **not** polyfill grid, `gap`, `aspect-ratio` or custom properties ([Lightning CSS](https://lightningcss.dev/transpilation.html)).

**Browserslist trap (live):** the `android` query only resolves to 4.4.x and to 156. Use `chrome >= N` instead.

**First WebView version that supports each feature** (MDN BCD, `webview_android`):

| WebView | What arrives |
|---|---|
| 32 / 42 | Promise, object-fit / fetch |
| 45 | Object.assign, arrow functions |
| 49 | **custom properties**, `let`, classes, **Proxy** (cannot be polyfilled), URLSearchParams |
| 51 (58) | IntersectionObserver (`isIntersecting` in 58) |
| 56 / 57 | sticky / **Grid**, `formatToParts` |
| 61 / 63 / 64 | ESM / dynamic import / `import.meta`, ResizeObserver, `img.decode()` |
| 66 / 69 / 71 | AbortController / `Array.flat` / `queueMicrotask`, `globalThis` |
| 79 / 81 | `clamp()` / EXIF auto-rotation |
| **84** | **flex `gap`** |
| 87 / **88** | `inset` / **`aspect-ratio`**, `:is`, `:where` |

**React and Preact** (inspected live):
- **react-dom 19.3.1:** the production build is **ES5 syntax** and falls back gracefully when AbortController, `queueMicrotask` or `reportError` are missing. It needs only Map, Set, WeakMap, Symbol, Promise and Object.assign ([React](https://legacy.reactjs.org/docs/javascript-environment-requirements.html)). **So React 19 works on Chrome 44–69 with plugin-legacy**, at about 60 KB gzipped to parse on a Cortex-A7.
- **Preact 11.0.1:** about 5 KB gzipped and also ES5, but it calls **`queueMicrotask` without a fallback** (Chrome 71+). Polyfill it, or use Preact 10.29.8.
- **Verdict:** Preact with `preact/compat` aliasing is wiser. Plain server-rendered HTML is safer still (§5).

## 3. TLS and certificates

**Let's Encrypt**
- ISRG Root X1 is trusted from **Android 7.1.1**, and X2 from Android 14 ([LE compatibility](https://letsencrypt.org/docs/certificate-compatibility/)).
- The DST Root CA X3 cross-sign left the default chain on 2024-02-08 and **expired 2024-09-30** ([LE](https://letsencrypt.org/2023/07/10/cross-sign-expiration/)).
- The 2025 intermediates (YR1/2, YE1/2) chain through Root YR/YE, which are cross-signed by X1/X2. The Gen Y roots are not in any trust store yet ([LE certificates](https://letsencrypt.org/certificates/)). Live, LE sites serve YR2 → Root YR → ISRG Root X1.
- **Result: Android 6.x–7.1.0 fails on every LE chain, and nothing on LE's roadmap changes that.**

**AOSP root stores (live check)**
- The Android 6.0.1 store (`libcore` cacerts, `android-6.0.1_r81`) contains **GlobalSign Root CA** (`b0f3e76e.0`) and the Certum roots.
- It lacks ISRG X1 (`6187b673.0`) and GTS Root R4 (`5acf816d.0`).
- X1 first appears in `android-7.1.1_r1`, and R4 in `android-10.0.0_r1`.

**Cloudflare**
- Universal SSL uses LE, Google Trust Services or SSL.com, with Sectigo for backups only. **Cloudflare picks the CA and may change it without notice** ([CA reference](https://developers.cloudflare.com/ssl/reference/certificate-authorities/), [limitations](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/)).
- To choose the CA yourself you need Advanced Certificate Manager ([ACM](https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/)). It is a paid add-on on every plan, about $10/month according to third parties. A custom certificate upload is the other route.
- Since 2024, Universal SSL customers "only receive Let's Encrypt certificates if they explicitly request" them. About 2.96% of Android requests came from affected devices ([Cloudflare blog](https://blog.cloudflare.com/shortening-lets-encrypt-change-of-trust-no-impact-to-cloudflare-customers/)).
- **Live openssl:** `*.workers.dev` and proxied zones (hono.dev, esm.sh, preactjs.com, developers.cloudflare.com) all serve an ECDSA chain: **GTS WE1 → GTS Root R4 → cross-signed by GlobalSign Root CA**.
- **So stock Android 6 trusts Cloudflare today.** That cross-certificate and GlobalSign Root CA itself expire on **2028-01-28** ([Google](https://security.googleblog.com/2021/03/google-https-and-device-compatibility.html)).
- WebView ships its own TLS stack, so TLS 1.2 with ECDHE-ECDSA works even on WebView 44. Certificate verification still uses the Android platform store.

**Workarounds**
- **User CA store:** Android 6 apps trust user CAs by default. On 7+, an app must target API ≤23 or opt in through `networkSecurityConfig` ([Android](https://developer.android.com/privacy-and-security/security-config)). Installing a user CA forces you to set a screen lock.
- **System store (root):** push `<subject_hash_old>.0` into `/system/etc/security/cacerts/` with mode 644 (or use a Magisk overlay) and reboot. This is the robust option.
- **Plain HTTP on the LAN:** no.

**Most reliable approach**
1. Serve everything, **photos included**, from Cloudflare hostnames (GTS chain). Avoid LE-direct hosts; the Vercel domains I checked live serve LE chains.
2. On rooted frames, install ISRG X1/X2 and GTS R1–R4 as system CAs at provisioning. That survives Cloudflare CA swaps and the 2028 expiry.
3. On unrooted frames, use ACM with GTS pinned and plan to retire them before 2028.
4. Make sure NTP sync works. Frames without a real-time clock boot with the wrong date and hit certificate date errors.

## 4. Performance on 1 GB RAM and Cortex-A7

**Photo sizes**
- A decoded bitmap takes w×h×4 bytes. 1280×800 is about **4.1 MB**; a 4032×3024 phone photo is **48.8 MB**, and a crossfade holds two of them.
- Pre-resize on the server to the panel's native resolution (often 1024×600 or 1280×800).
- Use baseline JPEG at quality 75–80, at most ~300 KB, with **EXIF rotation baked in** (automatic rotation only arrived in WebView 81).

**Slideshow**
- Use exactly **two absolutely positioned `<img>`** elements with `object-fit: cover` and a CSS `opacity` transition.
- Put `will-change` on those two elements only.
- Preload the next photo with `new Image()` and wait for `onload` (`decode()` only on 64+). Then swap `src` on the hidden element. Never append a new element per slide.
- **No canvas.** It needs JavaScript on every frame, while opacity and transform are compositor-only, and every layer costs memory on low-RAM devices ([web.dev](https://web.dev/articles/stick-to-compositor-only-properties-and-manage-layer-count)).
- No animated blur, shadows or filters.

**Polling and rendering**
- Chain `setTimeout` calls and use `ETag`/`304` from the Worker.
- Re-render only when the data changes. Keep the DOM small: a month view is 42 cells.

**Leaks:** clear timers and listeners and cap arrays. Compare heap snapshots at 0 and 24 hours via `chrome://inspect` (the kiosk app must call `setWebContentsDebuggingEnabled`, [Chrome](https://developer.chrome.com/docs/devtools/remote-debugging/webviews)), and report `performance.memory` in the heartbeat.

**Self-healing**
- Reload nightly, and run a watchdog reload after 10 minutes without a good poll.
- On Android 6 the WebView renderer runs **inside the app process**. Out-of-process rendering arrived in 8.0, and only on high-memory devices ([Chromium](https://chromium.googlesource.com/chromium/src/+/lkgr/android_webview/renderer/)). An out-of-memory kill takes down the whole kiosk app, so it must auto-restart.

## 5. Alternative: the server renders the dashboard

**Options**
- **Satori 0.63.2:** layout now uses Taffy, so flex **and grid** work. You must supply the fonts (TTF/OTF/WOFF/WOFF2). On Workers, use the standalone build with statically imported wasm. Rasterise with `@resvg/resvg-wasm` 2.6.2.
- **Workers CPU limits:** Free allows **10 ms of CPU** per request, which is likely too little (not benchmarked). Paid defaults to 30 s ([limits](https://developers.cloudflare.com/workers/platform/limits/)).
- **Browser Rendering:** its `/screenshot` endpoint takes a URL or HTML and returns PNG or JPEG. Free gives 10 min/day; Paid gives 10 h/month, then $0.09 per hour ([pricing](https://developers.cloudflare.com/browser-rendering/pricing/)).
- **Render volume:** render only when the data hash changes and keep the clock on the client. Rendering every minute means 1,440 renders a day.

**When a PNG wins:** the WebView is below 49 and can't be updated, the frame has 512 MB of RAM or an e-ink panel, or the fleet is a mix of unknown WebViews. The client is then one `<img>` refreshed every 60 s, plus tap zones linking to server-rendered pages.

**When a PNG loses:** the keyboard form, crossfades and a live clock.

**Best middle path:** the Worker returns **server-rendered HTML** (Hono JSX) with about 3 KB of hand-written ES5 for the clock, polling and crossfade. The add-event form becomes a plain `<form method=post>`. That runs on Chrome 44 with no legacy bundling.

## Recommended frontend target and rules

1. **Survey the fleet:** each heartbeat logs the UA and Chrome major version to the Worker.
2. **Update where it's easy:** bring frames with Google's provider up to WebView 106 (armeabi-v7a). Don't patch framework-res across a fleet.
3. **JS floor is Chrome 44.** Use Preact (aliased as `react`) or vanilla JS. Configure `legacy({ targets: ['chrome >= 44'], renderModernChunks: false, additionalLegacyPolyfills: ['core-js/web/queue-microtask'] })` and set `build.cssTarget: 'chrome44'`.
4. **CSS floor is Chrome 44.**
   - Allowed: flexbox spaced with margins, absolute positioning, object-fit, opacity and transform transitions.
   - Not allowed: `gap`, grid, runtime custom properties (compile design tokens at build time), `aspect-ratio`, `inset`, `clamp`, `:is`/`:where`, sticky, `dvh`, `backdrop-filter`.
   - If the whole fleet reaches 57 or later, unlock grid and custom properties.
5. **APIs.**
   - Fine to use: `fetch`.
   - Avoid or provide a fallback: AbortController (use a `Promise.race` timeout), Intersection/ResizeObserver, `img.decode`, Proxy-based libraries.
   - Compute date strings and day buckets on the server, in the household's time zone.
6. **Photos:** server-resized to panel resolution, baseline JPEG, rotation baked in.
7. **Slideshow:** a two-`<img>` opacity crossfade, no canvas.
8. **Polling and recovery:** `ETag`/`304` polling, a nightly reload plus watchdog, and a heartbeat reporting UA, heap and uptime.
9. **TLS:** Cloudflare-only origins. Install ISRG and GTS roots as system CAs on rooted frames. Verify NTP.
10. **Debugging:** enable WebView debugging in the kiosk shell.

## Things I could not verify

- I found no primary Google statement on the Chrome 106 / Android 6 cutoff (I used APKMirror plus press reports). I also found no announced end date for Android 10.
- I did not test on a real Android 6 device that the GTS chain (P-384 R4 → WE1) validates. That conclusion is inferred from the root store and Cloudflare's 2024 reasoning.
- I did not test the SSL.com/Certum chain live. The ACM price comes only from third parties.
- I don't know when Cloudflare will stop sending the GlobalSign cross-certificate.
- I don't know whether 2D canvas acceleration is blocklisted on the Mali-400 GPUs in these SoCs.
- I did not re-verify on a device that a user CA install requires a screen lock.
- I did not benchmark Satori + resvg CPU time on Workers.
- I could not find Fully Kiosk Browser's minimum Android version.
- I assumed the standalone WebView for Android 8/9 also stops at 138.
