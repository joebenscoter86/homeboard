# 01: LCD touch devices for a DIY family command center (researched 2026-10-22)

**The big news:** Amazon stopped making Fire tablets. On 2026-10-08 it launched "Alexa Tablets" that run full Android 16 with Google Play. Existing Fire stock is being sold off, and Fire OS 8 still allows sideloading. The new models start at $229.99, so the cheap Fire tier is ending. Vega OS, which blocks sideloading, is so far a Fire TV story; it has not reached tablets.

Hacking scale: **1** = settings only · **2** = install an app file (APK) on the device · **3** = ADB commands from your Mac · **4** = root or boot patch · **5** = flashing or soldering.

## Comparison

| Device | Size | Price now / typical sale | OS | How to get your UI on it | Hack | 24/7 battery | Verdict |
|---|---|---|---|---|---|---|---|
| Galaxy Tab A11+ | 11" | $299.99 list / $170–220 | Android + One UI 8, Play | Fully Kiosk from Play, or a Chrome PWA plus screen pinning | 1 | **Built-in "Protect battery", Max 80–95%** | **Best overall** |
| Lenovo Idea Tab | 11" 2.5K | ~$230 / $142 low | Android, Play | Same | 1 | Lenovo "Battery Protection" (60% on some models); confirm on yours | Strong runner-up |
| Fire HD 10 (2023) | 10.1" 1080p | $154.99 list / $73–77 | Fire OS 8 (Android 11 base) | Sideload the Fully Kiosk APK; one optional ADB command | 2 | No charge limit found; needs a smart plug | **Best cheap**, but the line is ending |
| Fire HD 8 (2024) | 8" | $129.99 / $85 | Fire OS 8 | Same | 2 | Same | Too small |
| Fire Max 11 | 11" | ~$230 / ~$140 (used $134) | Fire OS 8 | Same | 2 | Same | OK if on sale |
| Alexa Tablet 8 / 11 (new) | 8.7" / 11" | $229.99 / $329.99 | Android 16, Play | Fully Kiosk or PWA | 1 | Unknown | Not cheap |
| onn 11 Core (2026) | 11" 1840×1280 IPS | $167 (old 11 Pro $129) | Android 16, Play | Fully Kiosk or PWA | 1 | No limit found; needs a smart plug | Fine; no battery protection |
| Redmi Pad 2 9.7 | 9.7" | ~$180–190 (import) | HyperOS, Play | Fully Kiosk | 1 | 80% "Limited charging" (reported flaky) | Import hassle |
| TCL Tab A1 NXTPAPER | 11" matte | $299.99 / $189.99 low | Android, Play | Fully Kiosk | 1 | TCL "battery protection mode" (model not confirmed) | Matte screen suits a kitchen |
| Used iPad 9th gen | 10.2" | $168–190 refurb | iPadOS 27 | Home Screen web app plus Guided Access | 1 | **No 80% limit**; needs a smart plug | Good if you want iOS |
| Used iPad 8th gen | 10.2" | ~$130 | iPadOS 26 max | Same | 1 | No limit | Safari is frozen |
| Frameo-type 10.1" photo frame | 10.1" | $35–60 (15.6" ~$100) | Android 6–11, no Play | ADB: install a kiosk APK, disable the frame app | 3 (some 4–5) | **Most have no battery** | **Best for tinkering** |
| Echo Show 8/15/21 | 8–21" | — | Fire OS / Vega | Silk browser only; Show 15 sideloading removed | 5 / no | n/a | No |
| Google Nest Hub | 7–10" | — | Fuchsia | Cast a page (DashCast / HA Cast) | 3 | n/a | Display-only toy |
| Meta Portal (used) | 10"+ | used only | Android (dead) | Community ADB/root hacks | 4–5 | battery on some models | No |

## Device notes

**Amazon Fire / Alexa Tablets.** The Alexa Tablet 8 ($229.99), 11 ($329.99) and 12 Pro ($499) run "full, Google Play-supported" Android ([Verge](https://www.theverge.com/tech/1007648/amazon-alexa-tablets-price-specs)). Amazon "will continue to sell through its current inventory of Fire tablets" but has stopped making them, and promises continued security updates ([Business Insider](https://www.businessinsider.com/amazon-fire-tablets-phasing-out-new-alexa-devices-2011-2026-2026-10)). Vega OS removed sideloading on Fire TV ([9to5Google, Sep 2025, possibly stale](https://9to5google.com/2025/09/30/amazon-fire-tv-android-vega-os-switch/)). All current Fire tablets still sideload.

- **Prices:** Fire HD 10 32GB was $76.99 (list $154.99) and Fire HD 8 64GB $84.99 ([Android Central, 2026-09-09](https://www.androidcentral.com/tablets/amazon-fire-tablet/amazon-is-slashing-prices-on-its-fire-tablet-lineup-including-50-percent-off-the-fire-hd-10)). Fire HD 10 was $72.99 on 2026-10-19 ([computingforgeeks](https://computingforgeeks.com/best-tablet-home-assistant-dashboard/)). Fire Max 11 was $140 on sale ([CNET, Nov 2025](https://www.cnet.com/deals/amazons-fire-max-11-tablet-is-down-to-just-140-this-black-friday/)) and averages $134 used ([Swappa](https://swappa.com/prices/amazon-fire-max-11)).
- **Fully Kiosk:** works on Fire OS 5–8 with no third-party tools. Install the regular APK from Fully's site. Fully's FAQ also gives one ADB command that makes Fully the Home app. Fully itself says: "We absolutely can't recommend using Fire OS devices in any production environment" ([Fully FAQ](https://www.fully-kiosk.com/docs/en/faq/fire)). Fully PLUS costs $10.99 per device ([fully-kiosk.com](https://www.fully-kiosk.com/)).
- **Launcher replacement and root:** Amazon patched the Fire Toolbox launcher exploit in Fire OS 8.3.3.8 ([Liliputing, undated, possibly stale](https://liliputing.com/hack-your-amazon-fire-tablet-with-fire-toolbox-v10/)). The Fire HD 10 (2023) has only a temporary root ([XDA](https://xdaforums.com/t/root-fire-hd-10-13th-generation-2023-tungsten-kftuwi-temporary-root.4686124/page-2)). You don't need either.
- **Battery:** "We found no charge limit on Fire OS" ([computingforgeeks](https://computingforgeeks.com/best-tablet-home-assistant-dashboard/)).

**Samsung Galaxy Tab A11+.** US launch prices were $299.99 (6/128GB) and $379.99, with a $169.99 promo price ([SamMobile, Jan 2026](https://www.sammobile.com/news/samsungs-galaxy-tab-a11-goes-sale-usa/)). It was $218.49 during Prime Big Deal Days ([PC Guide](https://www.pcguide.com/deals/popular-galaxy-tab-a11-android-tablet-shifts-to-much-better-price-in-prime-big-deal-offer/)).

- **Battery:** Verizon's A11+ page documents "Protect Battery" ([Verizon](https://www.verizon.com/support/knowledge-base-311818/)). In One UI 8, Maximum mode caps charging anywhere from 80% to 95% ([Samsung](https://www.samsung.com/ru/support/mobile-devices/what-are-specific-differences-of-battery-protection-options)).
- **Updates:** seven years of OS updates ([Android Central](https://www.androidcentral.com/best-cheap-android-tablet)). The 8.7" Tab A11 doesn't appear to be sold in the US.

**Lenovo.** The Idea Tab hit $142.49 against a ~$230 regular price ([9to5Toys, 2026-10-16](https://9to5toys.com/2026/10/16/lenovo-budget-friendly-11-inch-2-5k-android-idea-tab-hits-lowest-price/)). Lenovo's Battery Protection Mode "will stop charging at 60%" ([Lenovo, older page](https://support.lenovo.com/us/en/solutions/ht510061-howto-enable-battery-protection-mode-smart-tab)). Idea Tab owners report a charging protection mode ([Reddit](https://www.reddit.com/r/Lenovo/comments/1phgw9o/lenovo_idea_tab_pro_charging_protection_mode/)).

**onn (Walmart).** The 2026 lineup runs Android 16: 11 Core $167 (Helio G99, 6/128GB), 8.1 Core $138, 13 Pro $288 ([9to5Google, May 2026](https://9to5google.com/2026/05/18/walmart-onn-new-android-tablets-2026/)). The old 11 Pro (2024) is $129 ([Walmart](https://www.walmart.com/ip/5691497385)). I found no charge-limit setting; on Pixels the 80% limit is Pixel-only.

**Xiaomi / TCL.** The Redmi Pad 2 9.7 is about $190 on Amazon ([Notebookcheck](https://www.notebookcheck.net/Bargain-tablet-with-Snapdragon-stylus-and-120-Hz-Xiaomi-Redmi-Pad-2-9-7-review.1409424.0.html)). Xiaomi documents 80% "Limited charging" ([Mi, Pad SE 8.7](https://www.mi.com/my/support/faq/details/KA-491767/)), but users say it doesn't always hold ([Reddit](https://www.reddit.com/r/XiaomiGlobal/comments/1lekfio/battery_protection_not_working_still_charges_past/)). The TCL Tab A1 NXTPAPER was $189.99, down from $299.99 ([Android Authority](https://www.androidauthority.com/tcl-tab-a1-nxtpaper-deal-3720270/)). TCL has a battery protection mode ([TCL FAQ, undated](https://www.tcl.com/global/en/support-mobile/faq/36845)).

**Used iPads.**

- **Updates:** iPadOS 27 supports the iPad 9th gen and later ([Apple](https://www.apple.com/os/ipados/)). It drops all A12 iPads, including the 8th gen ([Wikipedia](https://en.wikipedia.org/wiki/IPadOS_27)).
- **Prices:** the 9th gen 64GB averages $181 on Swappa ([Swappa](https://swappa.com/guide/apple-ipad-9th-gen/prices)) and $168–189 refurbished ([Back Market](https://www.backmarket.com/en-us/p/ipad-2021-a13-series)). The 8th gen averages $130 ([Swappa](https://swappa.com/guide/apple-ipad-8th-gen/prices)).
- **Battery:** the 80% limit exists only on the iPad (A16), mini (A17 Pro), Air M2+ and Pro M4+ ([Apple](https://support.apple.com/en-us/118418)).
- **Kiosk options:** Guided Access, a Home Screen web app, and Auto-Lock set to Never. The Wake Lock API works in Home Screen web apps since iPadOS 18.4 ([WebKit](https://bugs.webkit.org/show_bug.cgi?id=254545)). For a 9th gen kept on power, add a smart plug toggled by a Shortcuts battery-level automation ([Apple Community, 2022, stale](https://discussions.apple.com/thread/254228887)).

**Frameo-type Android photo frames (dug in).** These look like the best cheap option.

- **ADB is official:** Frameo documents Settings → About → Beta Program → ADB Access, adding "usage of the ADB access is at your own risk" ([Frameo](https://support.frameo.com/hc/en-us/articles/6126183308434--How-to-Enable-ADB-on-Your-Frame)).
- **Community guide:** Wes Bos published a repo on 2026-10-08 (1.4k stars) called "Turn a cheap Android photo frame into a family dashboard" ([GitHub](https://github.com/wesbos/photo-frame-dashboard)). It includes a Vite dashboard and a small WebView kiosk app. Its device index lists about 30 frames, including a hackable Skylight 15" ([devices.md](https://github.com/wesbos/photo-frame-dashboard/blob/main/docs/devices.md)).
- **Inside:** most 10" frames run Android 6.0.1 (Rockchip RK3126 or Allwinner A33) with ancient WebViews (version 44–107). WebView 44 "can't run modern dashboards", and some frames lack the Let's Encrypt root certificate. The 15.6" Pastigio runs Android 8.1, and one unit was upgraded to WebView 138. Many ship with root.
- **Gotchas:** you need a USB-A-to-C data cable, and low-RAM builds kill kiosk apps. Fully Kiosk 1.58.1 disabled ADB and bricked some Nexfoto 21.5" frames, which needed UART soldering to recover ([gist comments, 2025–26](https://gist.github.com/cjlawson02/cdda949d9ce107040bebbc9a8ef3853f)).
- **Price:** 10.1" frames from $56.45, 15.6" at $99.98 ([SFGATE, Sep 2026](https://www.sfgate.com/shopping/article/frameo-15-6-inch-digital-picture-frame-deal-22445424.php)). Several frames in the index are listed as having no battery.

**Smart displays.**

- **Echo Show:** Amazon says Silk can't be shown full screen ([Amazon forum, undated](https://www.amazonforum.com/s/question/0D54P00006zSugpSAC/echo-show-8-silk-browser)). The Show 15 "no longer [has] the ability to side-load apps" ([SharpTools, 2024, stale](https://community.sharptools.io/t/echo-show-15-kiosk-workaround-2024/14930)). Full-screen ads now interrupt photo slideshows ([Verge, Oct 2025](https://www.theverge.com/report/797672/amazon-echo-show-ads-alexa-plus)).
- **Nest Hub:** you can only cast a page, and casts drop after about 10 minutes ([HA forum, 2020, stale](https://community.home-assistant.io/t/google-cast-drops-home-assistant-cast-connection/197373)).
- **Meta Portal:** features are being "gradually discontinued" ([Meta](https://www.meta.com/help/portal/28980127478297747/)). Hobbyist ADB hacks exist ([Adafruit, Jun 2026](https://blog.adafruit.com/2026/06/24/dont-trash-your-old-meta-portal-how-to-turn-it-into-a-custom-smart-home-hub/)).

**Also in use.**

- **Budget calendars:** LOOFII and Dragon Touch "digital calendars" are Android tablets inside a frame. The LOOFII 21.5" has root ADB out of the box (Wes Bos index). Redditors call Dragon Touch "the budget pick" ([Reddit](https://www.reddit.com/r/Homeorganization/comments/1ruuxvt/what_is_actually_the_best_digital_wall_calendar/)).
- **No-battery panels:** PoE wall panels with no battery, such as the Sonoff NSPanel Pro at $129.90 ([computingforgeeks](https://computingforgeeks.com/best-tablet-home-assistant-dashboard/)).

## Terminology

- **APK / sideloading:** an Android app file, and installing one from outside an app store. On Fire you tap "allow unknown sources" and then open the file. No computer needed.
- **Kiosk mode:** one app locked full screen. It starts on boot, hides system bars and can't be exited. Fully Kiosk Browser is a kiosk browser you point at your URL.
- **PWA / Home Screen web app:** your website "installed" to the home screen. It opens full screen with no browser bars. This is your TypeScript app plus a manifest file.
- **Launcher replacement:** making your app the "Home" screen, so pressing Home returns to it.
- **ADB:** Android Debug Bridge, a Mac command-line tool (`brew install android-platform-tools`) that installs apps and changes settings over USB. It's safe in itself.
- **Rooting:** getting admin (superuser) rights on Android. It can brick a device and void the warranty.
- **Custom ROM / flashing:** replacing the whole operating system. This is the riskiest step.

## Top 3 picks

1. **Galaxy Tab A11+ (~$170–220 on sale).** It needs the least hacking: install Fully Kiosk from Play or use a PWA. It's the only cheap tablet with a documented, adjustable 80% charge cap and seven years of updates. A Lenovo Idea Tab at ~$142 is the alternative if you confirm its protection mode first.
2. **Fire HD 10 while clearance stock lasts ($73–77).** Install the Fully Kiosk APK; no computer needed. It's a 1080p 10" screen at half the Samsung's price. It has no charge limit, so add a smart plug that cycles power, and Fire OS is a dead-end platform.
3. **10.1" Frameo frame ($35–60).** It's the cheapest option, many have no battery to swell, and they're light. It needs ADB from a Mac (level 3), and the old WebView means you must test your app on Chrome ~106 or earlier. Buy from a model in Wes Bos's index and keep the return window open.

## Things I could not verify

- Whether the Alexa Tablets, onn tablets, or the Lenovo Idea Tab specifically have a charge limit.
- Screen brightness (nits) for most models.
- Whether the Fire OS 8 `set-home-activity` command still works on the latest 2026 firmware.
- Security-patch duration for iPadOS 26 on the iPad 8th gen.
- Lenovo Smart Display status (not researched).
- Whether Google's planned developer verification for sideloaded apps affects US Play-certified tablets yet. This doesn't matter if you use Fully Kiosk from Play or a PWA.
- Fridge magnet mounting for any of these devices.
- Frame screen resolutions, and the battery status of specific Amazon listings. Boards vary within a single listing.
