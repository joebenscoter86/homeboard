# Non-tablet routes to a DIY fridge "family command center" (researched 2026-10-21)

## The architecture to understand first: "server renders a PNG, device just shows it"

TRMNL, kindle-dash and most e-ink projects work like this. The device on the fridge is a **dumb Wi-Fi picture frame**. It wakes up, sends `GET /api/display`, and gets back JSON with an `image_url` and a `refresh_rate` (in seconds). It downloads that PNG/BMP, draws it, and goes back to sleep. The server never connects to the device; the device always polls ([TRMNL docs](https://docs.trmnl.com/go/how-it-works), [BYOS spec](https://docs.trmnl.com/go/diy/byos)).

All the smart parts live on a server you control. Your TypeScript app pulls Google Calendar, chores and bills. It renders an 800×480 HTML page, takes a screenshot with a headless browser (or uses Satori/resvg with no browser, [satori](https://github.com/vercel/satori)), converts it to grayscale or a dithered image, and serves it. LaraPaper, the community TRMNL server, does exactly this: Puppeteer renders the page and ImageMagick turns it into a PNG ([LaraPaper](https://github.com/usetrmnl/larapaper)).

Why this design lasts:
- You write zero firmware. Changing the layout is a web deploy.
- Google OAuth tokens stay on the server, not on a gadget stuck to the fridge.
- The battery lasts for months because the radio and screen are on for seconds per refresh.
- The hardware is swappable. A TRMNL, a Seeed reTerminal, a jailbroken Kindle ([trmnl-koreader](https://github.com/usetrmnl/trmnl-koreader)) or an ESP32 LCD using ESPHome's `online_image` ([ESPHome](https://esphome.io/components/online_image/)) can all show the same PNG.

The costs are that it's display-only (at most a few buttons), updates come every 5 to 60+ minutes, and you need a server that's always on.

**Recommended shape:** one web app with two outputs. `/dashboard` is live interactive HTML for an LCD. `/api/display` plus PNGs feeds e-ink.

## Comparison

| Option | Realistic total | Newbie difficulty (1–5) | Touch? | Power | How software gets on it | Fridge fit |
|---|---|---|---|---|---|---|
| TRMNL OG 7.5" | ~$150–160 | 1 (cloud) / 2–3 (self-hosted) | No | Battery, 2–6 mo | Cloud plugins, or point it at your own server (PNG) | Very good with add-on magnets |
| TRMNL X 10.3" | ~$240 | 1–2 | Gesture bar | Battery, 2–6 mo | Same | Good; ships Oct 2026 (backlogged) |
| Seeed reTerminal E1001 / E1002 | ~$80 / ~$105 | 2 | No (3 buttons) | Battery, ~3 mo | Flash in browser: SenseCraft, ESPHome, TRMNL | Good; DIY magnets |
| Seeed reTerminal Sticky 3.97" | ~$50 | 2 | Yes | Battery, ~7 days | TRMNL / ESPHome firmware | Built-in magnet, but tiny |
| Inkplate 10 / 6FLICK / 13SPECTRA | ~€190–320 | 3 | 6FLICK only | Battery | Arduino / MicroPython / ESPHome | OK; DIY magnets |
| Inky Impression 13.3" + Pi Zero 2 W | ~$290+ | 3 | No | Must be plugged in | Python (InkyPi) on the Pi | Needs a cord |
| Raw Waveshare panel / LilyGo T5 / XIAO kit | ~$50–90 | 4 | T5 only | Battery | Flash firmware, DIY enclosure | Needs DIY work |
| Jailbroken Kindle / Kobo | used device + $0 | 4 | Display-only in dashboard mode | Battery, 2–4 wk | Jailbreak + KOReader/TRMNL plugin | Good; DIY magnets |
| Pi 5 + Touch Display 2 (7"/10") | ~$140–240 | 2–3 | Yes, multitouch | Plugged, ~4–7 W | Any web app in Chromium kiosk | Needs an outlet |
| ESP32 7" touch LCD | ~$35–60 | 4 | Yes | Plugged | LVGL/ESPHome YAML/openHASP, or `online_image` | Needs an outlet |

## E-ink options

**TRMNL OG.** It costs $139 and is in stock. The 7.5" screen shows 4 grays. The 1800 mAh battery (a $10 upgrade takes it to 2500 mAh) lasts 2–6 months depending on refresh rate ([shop](https://shop.trmnl.com/products/trmnl)).
- **Subscription:** none is required. The device price includes software and plugins; TRMNL+ is an optional $5/month per device for 5-minute refreshes instead of the default 15 ([FAQ](https://help.trmnl.com/en/articles/11861887-trmnl-faq)).
- **Google Calendar:** a native plugin, set up with Google OAuth ([help](https://help.trmnl.com/en/articles/9483539-google-calendar)).
- **Self-hosting (BYOS):** you point the device at your own server and pay no fees. Open-source servers exist in Ruby (Terminus), PHP, Next.js, FastAPI and others ([BYOS](https://docs.trmnl.com/go/diy/byos)). Custom plugins on TRMNL's cloud need the $20 Developer Edition add-on ([shop](https://shop.trmnl.com/products/developer-edition)).
- **Fridge mount:** there are no built-in magnets, but it ships with a kickstand. TRMNL publishes a fridge-magnet mount and the community has more, including a no-printer "hidden magnet" design ([mounts repo](https://github.com/usetrmnl/mounts)).

**TRMNL X.** $229, and it's backlogged with shipping in October 2026. It's a 10.3" 1872×1404 screen with 16 grays and a full refresh of 1.2 s or less. The 6000/12000 mAh battery lasts 2–6 months. It adds a touch/gesture bar and a magnetic USB-C dock; the magnetic pogo-pin mount is "coming 2026" ([shop](https://shop.trmnl.com/collections/frontpage/products/trmnl-x)). It's the best-looking e-ink option for a calendar.

**Seeed reTerminal E series (ESP32-S3).**
- **Models and prices:** E1001 (7.5" mono, 2–5 s refresh) is $73.99. E1002 (7.3" Spectra 6 color, 12–15 s refresh, no partial refresh) is $99. Both have 2000 mAh batteries rated ~3 months at a 6-hour refresh, plus microSD and a temperature/humidity sensor ([E1001](https://www.seeedstudio.com/reTerminal-E1001-p-6534.html), [E1002](https://www.seeedstudio.com/reTerminal-E1002-p-6533.html)). E1004 (13.3" Spectra 6, 1200×1600, 5000 mAh, ~6 months) is $269.90 ([E1004](https://www.seeedstudio.com/reTerminal-E1004-p-6692.html)).
- **Firmware:** SenseCraft Seeedash (formerly SenseCraft HMI, a no-code builder) is the default. ESPHome/Home Assistant, Arduino and TRMNL firmware also work. TRMNL's cloud needs a $50 one-time BYOD license; self-hosting needs none ([BYOD](https://shop.trmnl.com/products/byod)).
- **Magnets: no — the E series doesn't have them.** It has 3 buttons and threaded nuts for a stand ([wiki](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1001/)). The magnetic Seeed model is the **reTerminal Sticky**: 3.97" touch e-paper with a built-in magnet, a 750 mAh battery (~7 days) and TRMNL/ESPHome support, for $49.90 ([CNX, Jul 2026](https://www.cnx-software.com/2026/07/31/reterminal-sticky-3-97-inch-magnetic-touch-epaper-display-is-supported-by-four-open-source-firmware-projects/)). It's good for a "today's chores" note, too small for a calendar.

**Soldered Inkplate.** Open-hardware ESP32 boards programmed with Arduino, MicroPython or ESPHome.
- **Inkplate 10:** €189.95–219.95.
- **Inkplate 6FLICK:** €179.95–209.95, and it's the touch option: capacitive touch, frontlight, ~225 ms partial updates ([Soldered](https://soldered.com/categories/inkplate/), [docs](https://docs.soldered.com/inkplate/6flick/overview/)).
- **Inkplate 13SPECTRA:** €279.95, currently out of stock (~6 weeks). It has a ~19 s color refresh, and the 3000 mAh battery lasts 40–50 days at hourly updates ([Soldered](https://soldered.com/products/inkplate-13spectra), [CNX Feb 2026](https://www.cnx-software.com/2026/02/24/inkplate-13spectra-a-13-3-inch-e-ink-spectra-smart-color-display-supports-arduino-micropython-esphome/)).

**Pimoroni Inky Impression.** A HAT for any 40-pin Pi, including the Zero. It's not touch. The 13.3" model is 1600×1200 with a 12 s panel refresh, or 20–35 s for a real full cycle, and it's slower when cold ([Pimoroni](https://shop.pimoroni.com/en-us/products/inky-impression)). The 13.3" costs about €227 or £229.50 (the price came from search snippets, date unclear) ([Pi Hut](https://thepihut.com/products/inky-impression-13-3-2025-edition)). The Pi can't sleep for months, so it needs a cord. InkyPi is a ready-made open-source app with a calendar plugin and supports Pi Zero 2 W/3/4 ([InkyPi](https://github.com/fatihak/InkyPi)).

**Raw kits.**
- **Waveshare:** a 7.5" e-Paper HAT is ~$51–57 and the ESP32 driver board is ~$14–15 (prices from Waveshare listings in search results).
- **Seeed TRMNL OG DIY Kit:** an XIAO ESP32-S3 board, 7.5" panel and 2000 mAh battery, no enclosure, ~$48 ([RobotShop](https://www.robotshop.com/products/seeedstudio-trmnl-75-og-diy-kit)).
- **LilyGo T5 4.7" S3:** has GT911 touch and costs $39.99, but it's sold out ([LilyGo](https://lilygo.cc/products/t5-4-7-inch-e-paper)).
- **M5PaperS3:** 4.7" with touch. It launched at $59, but one retailer now lists it as discontinued ([LinuxGizmos](https://linuxgizmos.com/m5papers3-a-4-7-e-ink-display-with-touch-support-based-on-esp32-s3/), date unclear, possibly stale).

These are cheap, but you're on your own for the case, wiring and flashing.

**Jailbroken Kindles and Kobos.**
- **Kindles** need a jailbreak first. Methods (WinterBreak, AdBreak and others) depend on the model and firmware version, and an automatic update can close the hole ([Kindle Modding](https://kindlemodding.org/jailbreaking/)). One 2026 guide says any 5th-gen or newer Kindle on firmware below 5.18.1 works and quotes 2–4 weeks of battery at 30-minute refreshes ([terminalbytes](https://terminalbytes.com/kindle-dashboard-eink-display-2026)).
- **Kobos** only need KOReader sideloaded.
- **Software:** TRMNL's KOReader plugin turns either into a TRMNL client that can use a self-hosted server ([trmnl-koreader](https://github.com/usetrmnl/trmnl-koreader)). The original kindle-dash was only tested on a Kindle 4 NT ([repo](https://github.com/pascalw/kindle-dash), possibly stale).

It's cheap if you have an old Kindle, but fiddly.

**Color e-ink for photos.** Spectra 6 has six real ink colors, and photos are dithered. Even reviewers of the Aura Ink frame ($499, Oct 2025) and Fraimic (2026) call the colors muted and the palette narrow. Refresh is a ~20–35 s redraw ([TechCrunch](https://techcrunch.com/2025/10/21/aura-introduces-a-499-e-ink-digital-photo-frame-that-lets-you-go-cordless), [Notebookcheck](https://notebookcheck.net/fraimic-tested-affordable-e-ink-picture-frame-measures-battery-life-in-years.1282366.0.html)). It works well as a "slow art frame" that shows one photo every few hours, but it's not a slideshow. Kaleido 3 (4096 colors at 150 ppi) shows up in e-readers and tablets, not hobby panels ([CNX 2022](https://cnx-software.com/2022/04/08/e-ink-kaleido-3-color-e-paper-display-increases-color-saturation-by-30-percent-reduces-blue-light-reflections/), stale but background only).

**Can e-ink be touch?** Yes: Inkplate 6FLICK, reTerminal Sticky, LilyGo T5, M5PaperS3, Kindles and Kobos, and the TRMNL X gesture bar. Two catches: feedback is slow (0.2–1 s partial refreshes), and a device that's awake to listen for touch uses its battery much faster. In practice, battery e-ink is display-plus-a-few-buttons.

## Raspberry Pi + touchscreen

**Prices** (RAM shortages pushed them up through 2026):
- **Pi 5:** 1GB $45; 2GB $77.50 since 1 Oct 2026.
- **Pi 4:** 1GB $35; 2GB $67.50.
- Sources: [Register Feb 2026](https://www.theregister.com/2026/02/02/raspberry_pi_ram_shortage_price_hike/), [OMG Ubuntu Oct 2026](https://www.omgubuntu.co.uk/2026/10/raspberry-pi-2gb-costs-how-much-now).
- **Touch Display 2:** 5" $40, 7" $60, 10" $80 (the 10" is Pi 5 only). It's capacitive multitouch, powered from the GPIO, and works with every Pi **except the Zero line** ([Raspberry Pi](https://www.raspberrypi.com/products/touch-display-2/)).

**Build cost:** Pi + 7" display + 27W PSU (~£11.50 at [Pi Hut](https://thepihut.com/products/raspberry-pi-27w-usb-c-power-supply)) + microSD comes to ~$130–190. A 10" display brings it to ~$160–240. The SmartiPi Touch Pro 3 case fits the Touch Display 2 (~A$66, [Core](https://core-electronics.com.au/smartipi-touch-pro-3-small-raspberry-pi-touch-2-display-case.html.md)), or 3D-print one and add magnets.

**Power:** the Pi 5 idles at ~3–3.6 W, plus the display, so ~4–7 W around the clock ([raspberry.tips 2026](https://raspberry.tips/en/faq/raspberry-pi-power-consumption-update-2026-all-models-compared)). That means an always-plugged cord on the fridge.

**Kiosk setup** (difficulty 2 for a web developer):
- **Official guide:** about 6 steps — flash Pi OS, add Chromium `--kiosk` to labwc autostart, reboot ([tutorial](https://www.raspberrypi.com/tutorials/how-to-use-a-raspberry-pi-in-kiosk-mode/), undated).
- **FullPageOS:** a flash-and-set-URL image ([GitHub](https://github.com/guysoft/fullpageos)).
- **DietPi:** autostart option 11, "Chromium – dedicated" ([docs](https://github.com/MichaIng/DietPi-Docs/blob/dev/docs/software/desktop.md)).
- **Anthias:** signage software that supports Pi 5 and shows web-page assets ([Screenly](https://screenly.io/blog/2024/12/28/adding-anthias-support-for-pi5)).
- **MagicMirror²:** a calendar module that reads a secret Google iCal URL ([SparkFun](https://learn.sparkfun.com/tutorials/how-to-make-a-magic-mirror-with-raspberry-pi/customizing-the-modules---using-your-google-calendar)).

**Pi Zero 2 W:** don't use it here. 512 MB is too little for Chromium ([forum reports](https://community.victronenergy.com/t/raspberry-pi-zero-2-w-enough-for-webbrowser-the-ui/52643)), and it can't drive the Touch Display 2. It's fine for driving an Inky e-ink HAT.

**Bigger screens:**
- A 10.1" 1280×800 HDMI touch monitor with case is £106.60 ([Pi Hut](https://thepihut.com/products/hdmi-10-1-1280x800-touch-screen-and-case), date unclear).
- 15.6" portable USB-C touch monitors run from under $100 to ~$290 ([listicle](https://www.tonyreviewsthings.com/best-portable-monitors-under-150-2025/)).
- N100 mini-PCs climbed to ~$247 in early 2026, so they no longer undercut a Pi ([Geerling](https://www.jeffgeerling.com/blog/2026/raspberry-pi-cheaper-than-mini-pc/)).

## ESP32 7" touch LCDs

Typical street prices: Sunton ESP32-8048S070 ~$21–28; Waveshare ESP32-S3-Touch-LCD-7 ~$32–40, which is the best supported; Elecrow CrowPanel 7" ~$30–40; Guition JC1060P470 (ESP32-P4, 1024×600) ~$34–42, but its software is immature ([atomic14, Jul 2026](https://www.atomic14.com/esp32/boards/7-inch-displays/)).

**They can't run a browser.** You build the UI in one of three ways:
- **LVGL**, via ESPHome YAML ([ESPHome LVGL](https://esphome.io/components/lvgl/index.html)) or C++.
- **openHASP**, which takes JSON-defined pages over MQTT.
- **Showing a server-rendered PNG/JPEG** with `online_image`, which needs PSRAM.

Known pain points: the panel jitters during flash writes, IO sits behind an expander chip, and configs differ between board revisions ([atomic14](https://www.atomic14.com/esp32/boards/waveshare-esp32-s3-touch-lcd-7/)). The LCD backlight means it's always plugged in. Difficulty is 4: cheap hardware, expensive time.

## Fridge reality checks
- **Many stainless-steel fridge doors aren't magnetic** (304 austenitic steel) ([Whirlpool](https://www.whirlpool.com/blog/kitchen/do-magnets-stick-to-stainless-steel.html)). Test with a fridge magnet first; the fallback is a Command strip or an adhesive steel plate.
- **Spectra 6 refreshes are slower below 25 °C** ([Pimoroni](https://shop.pimoroni.com/en-us/products/inky-impression)). Keep it off the fridge's sides and away from the stove.
- **Battery e-ink is the only route with no cord.**

## Top picks and why

1. **TRMNL OG ($139) + magnets: best overall for this fridge.** You can buy it and have it running in an hour. It has a native Google Calendar plugin, months of battery, no subscription, and an open firmware/BYOS path. Start on TRMNL's cloud, then move to your own TypeScript server that renders PNGs, so the calendar, chores and bills logic is yours. If you want the bigger, sharper 10.3" screen, get the TRMNL X ($229) and accept the backlog.
2. **Seeed reTerminal E1001 ($73.99): cheapest polished e-ink.** It has an enclosure and battery, flashes from a browser, and runs TRMNL firmware against your own server with no license. Glue magnets on the back. The E1002 color model ($99) is only worth it for color accents; it's slow (12–15 s) with no partial refresh.
3. **Pi 5 (2GB) + Touch Display 2 7"/10" (~$170–240) if interactivity matters** (tapping off chores, browsing photos) **and you can run a cord.** Any web app works unchanged, and it's the only non-tablet route that handles a real photo slideshow.
4. **Add a reTerminal Sticky ($49.90)** if you want a magnetic touch note next to the main display.

Skip for a hardware newbie: raw Waveshare/LilyGo panels, ESP32 LCDs and Kindle jailbreaks. Each is fun, but each costs weekends.

## Things I could not verify
- Current used-Kindle prices, and which current firmware versions can still be jailbroken.
- When the TRMNL X magnetic pogo mount ships, and whether the X's back sticks to steel by itself.
- A current US-dollar price for Inky Impression (the Pimoroni page didn't render prices). The CrowPanel and Waveshare 10.1" prices are undated.
- Whether M5PaperS3 is discontinued everywhere.
- Real-world battery life of TRMNL/reTerminal at 15-minute refreshes in a cool kitchen (the vendor figures assume 6-hour or default intervals).
- Whether TRMNL's cloud can simply show an image from your URL without the Developer Edition (BYOS avoids the question).
- The exact current US prices of the official Raspberry Pi 27W PSU and of microSD cards (I estimated ~$12–20 total).
