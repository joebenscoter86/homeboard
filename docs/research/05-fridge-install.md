# Fridge-mounted calendar tablet: physical install (researched Oct 2026)

**Bottom line:**
- Pick an LCD tablet with a built-in charge limit: Galaxy Tab A9+ "Maximum" (80%), a recent iPad's 80% Limit, or Lenovo's 60% protection mode.
- Mount it close to the surface in a rubber-faced magnetic mount, on a fridge panel that stays cool.
- Run a 10 ft USB-C cable from an outlet above or behind the fridge.
- Use a smart plug to cycle charging only if the tablet can't cap its own charge (Fire, onn).

## 1. Magnetic mounts

**Physics:**
- On a vertical surface, friction holds the tablet up; the magnet only presses the mount against the steel. Resistance to sliding is about 15–25% of the rated pull ([Radial Magnet](https://radialmagnet.com/magnets-for-holding-and-latching/)), or up to 50% with high-friction materials ([Supermagnete](https://www.supermagnete.pt/eng/faq/What-is-the-difference-between-adhesive-force-and-displacement-force-shear-force)).
- K&J Magnetics sizes magnets as weight ÷ 0.15 ([K&J](https://www.kjmagnetics.com/blog/leverage-and-friction-when-using-magnets)). A 10–11" tablet in a case weighs about 1.5 lb (my estimate), so it needs at least about 10 lb of total rated pull. Aim for 20+ lb: fridge skins are thin sheet steel, and thin steel gives less than the catalog pull ([K&J](https://www.kjmagnetics.com/blog/steel-thickness-and-magnetic-fields)). Door slams add load too.
- **Leverage:** the farther the tablet sits from the surface, the more it pries the magnets off, so keep it close. Rubber coatings add friction and prevent scratches, but they roughly halve the pull of a same-size magnet ([K&J](https://www.kjmagnetics.com/blog/leverage-and-friction-when-using-magnets)).
- **Scratches:** Whirlpool recommends flat, vinyl-faced magnets ([Whirlpool](https://www.whirlpool.com/blog/kitchen/do-magnets-stick-to-stainless-steel.html)).

**Products:**
- **Clamp arm on a magnetic base** (easiest; fits any tablet):
  - VasSmtCPH: $18.99, 12 magnets, "66 lb" pull claim, rubber-coated base, fits 4.7–12.9" devices, 4.7★ from 195 ratings ([Amazon](https://www.amazon.com/dp/B0CXSDJCHK)). Similar models cost $20–32 ([SSL Shopper](https://www.sslshopper.com/reviews/products/best-fridge-magnetic-tablet-holders/)).
  - Downside: the arm sticks out, which adds leverage (easier for kids to pry off) and looks less tidy.
- **iBOLT TabDock MagDock:** $39.95, 88 mm base with 6 magnets, rated for 4 lb. The clamp only opens 4–8", and it is currently sold out ([iBOLT](https://iboltmounts.com/products/ibolt-tabdock-magdock-heavy-duty-magnetic-mount-for-fridges-restaurants-automotive-workout-equipment)).
- **Ledge:** Yamazaki Tower magnetic tablet holder. Steel, 1 kg max load, takes devices up to 1.9 cm deep. The weight sits on a lip instead of depending on friction ([Yamazaki EU](https://theyamazakihome-europe.com/collections/office-more/products/magnetic-tablet-holder)).
- **Flattest DIY:** stick 4 rubber-coated K&J DC6TP-N52 magnets ($6.44 each, about 15 lb pull each) to a slim case with VHB tape, and add a ledge ([K&J](https://kjmagnetics.com/dc6tp-n52-neodymium-rubber-coated-disc-magnet)).
- **3D-printed:** a parametric magnetic corner mount, resizable from a 9.7" iPad design ([MyMiniFactory](https://www.myminifactory.com/object/3d-print-magnetic-tablet-mount-128490)). Fire HD 10 (2023) wall mounts also exist, but you'd need to add magnets ([Printables](https://www.printables.com/model/741323-wall-mount-fire-hd-10-tablet-2023)).
- **Gotcha:** magnets near the tablet's cover (Hall) sensor can put it to sleep ([Huawei](https://consumer.huawei.com/en/support/content/en-us15862504/), [Xiaomi](https://www.mi.com/global/support/faq/details/KA-539399/)). Test where the magnets go before gluing anything.

## 2. Non-magnetic fridges

**Why it happens:**
- Austenitic stainless steel (grades 304/316) isn't magnetic; ferritic stainless (430/434) is. Black-stainless coatings also weaken grip ([Whirlpool](https://www.whirlpool.com/blog/kitchen/do-magnets-stick-to-stainless-steel.html)).
- Many newer fridges have non-magnetic fronts but magnetic sides ([Stickerit](https://www.stickerit.co/blog/why-do-magnets-not-stick-to-my-stainless-steel-fridge)). I found no statistic on how common this is.

**Test:** hold a strong magnet on the exact spot you plan to use, on the door and on each exposed side.

**Workarounds:**
1. Mount on a magnetic side panel, if it's exposed and cool (see §3).
2. Stick on steel plates with 3M adhesive. Kenu sells a 2-pack of 1.89" spring-steel plates for $5.95 ([Kenu](https://www.kenu.com/products/device-plate)).
3. Use Command Large Picture Hanging Strips (interlocking, so the tablet stays removable). 3M lists metal as a supported surface and rates 4 pairs at 15–16 lb, but only for 50–105 °F ([3M](https://3m.com/3M/en_US/p/d/cobnaw017069)). A warm fridge side can reach that upper limit.
4. Plain VHB tape is semi-permanent. Removal takes heat, floss to cut it and a mild solvent, never metal scrapers ([Hunker](https://www.hunker.com/13415419/how-to-remove-a-vhb-tape)). Test on the stainless finish first.

## 3. Power

**Outlet:**
- GE's fridge manual says the fridge should "always be plugged into its own individual electrical outlet" and strongly advises against extension cords ([GE manual](https://products-salsify.geappliances.com/image/upload/s--J9znYbUV--/b32ebf1156fe2129d7a20c39e37ec4a44ad3dcb3.pdf)).
- A charger in the second socket behind the fridge is common practice, but it goes against that guidance. Better options: an outlet in the cabinet above the fridge, a counter outlet, or a receptacle added by an electrician.
- **USB from the fridge:** I found no mainstream fridge with a usable USB port. The only "fridge USB" was on Summit fridge/microwave combos, and the ports are on the microwave ([Ferguson](https://www.fergusonhome.com/summit-mrf1087alhd/s2013375)). Don't tap the fridge's wiring.

**Cable:**
- Run a 10 ft USB-IF-certified USB-C cable ($6.88, [Walmart](https://www.walmart.com/c/kp/onn-cable)) over the top of the fridge and down the back corner, inside a raceway such as Legrand CordMate C110 ($15.54, [Home Depot](https://homedepot.com/p/Legrand-Wiremold-CordMate-Cord-Cover-Kit-White-C110/100024732)).
- A right-angle plug keeps the cable flush; 10 ft versions cost about $9–16 ([Walmart](https://walmart.com/c/kp/angle-usb-cables)).
- A door mount needs a slack loop at the hinge, which flexes every time the door opens, so a side panel is better.
- **Magnetic breakaway tips** aren't part of the USB-C spec. Their exposed pins collect debris and can short, arc in humidity, or pass static ([PCWorld](https://www.pcworld.com/article/2307079/dont-buy-these-dangerous-usb-c-accessories.html)). Skip them unless cable-yanking is a real problem.

**Heat:**
- Fridge side walls carry hot pipes to reduce condensation, which Samsung calls normal in all its models ([Samsung](https://www.samsung.com/in/support/home-appliances/why-side-walls-of-the-samsung-refrigerator-are-very-hot/)). Haier lists the sides at about 40 °C in a 25 °C room ([Haier](https://www.haier.com/eg/service-support/self-service/20191220_112643.shtml)).
- Apple says not to charge an iPad above 35 °C ambient ([Apple](https://support.apple.com/en-gb/118418)).
- A year at 40 °C leaves a battery at about 65% capacity if held at 100% charge, versus 85% if held at 40% ([Battery University](https://batteryuniversity.com/article/bu-808-how-to-prolong-lithium-based-batteries)).
- **Check the spot by hand or with an IR thermometer.** A warm side panel loses to the door front.

## 4. Battery safety (24/7 plugged in)

Swelling is real: an openHAB user's wall tablet swelled after about a year on constant charge ([openHAB, 2019](https://community.openhab.org/t/your-setup-for-a-wall-mounted-tablet/22540?page=7)).

**Built-in charge limits** (preferred: the tablet holds steady instead of cycling):

| Tablet | Limit | Notes |
|---|---|---|
| Samsung, One UI 6.1+ | Basic / Adaptive / **Maximum (80%)** | Older versions cap at 85% ([Samsung](https://www.samsung.com/uk/support/mobile-devices/galaxy-battery-protection-feature-in-one-ui-6-1)). The Tab A9+ got One UI 6.1 with battery protection ([SamMobile](https://www.sammobile.com/news/galaxy-tab-a9-plus-one-ui-6-1-update/)) |
| iPad | **80% Limit** (resumes at 75%) | Only on iPad Pro (M4)+, Air (M2)+, mini (A17 Pro) and iPad (A16) ([Apple](https://support.apple.com/en-gb/118418)). Older used iPads lack it |
| Pixel Tablet | About 90% when docked; automatic 70–80% after days on charge | No user-set cap ([Google](https://support.google.com/googlepixeltablet/answer/13555749)) |
| Lenovo | "Battery protection mode": holds 40–60% | Per a Lenovo moderator ([forum](https://forums.lenovo.com/t5/Lenovo-Android-based-Tablets-and-Phablets/Battery-Protection-Mode-40-60/m-p/5287427)). Reportedly ignored on a P11 ([forum](https://forums.lenovo.com/t5/Lenovo-Android-based-Tablets-and-Phablets/Battery-Protection-Mode-not-behaving-as-expected-on-Lenovo-P11-Tablet/m-p/5180573)) and switches itself back on after updates ([Hexnode, Jan 2026](https://www.hexnode.com/forums/topic/how-to-disable-battery-protection-mode-on-lenovo-tablets/)) |
| Fire | Nothing official | One Japanese blog reports an 80/90% "Charge limit" on Fire OS 8.4+ ([minto.tech](https://minto.tech/?p=76462)) |

**Smart-plug cycling** (for Fire or onn):
- Home Assistant's Fully Kiosk integration exposes battery-level and "plugged in" sensors, plus screen, brightness and motion controls ([HA docs](https://www.home-assistant.io/integrations/fully_kiosk/)).
- Automate a plug to switch on at about 40% and off at about 80%. One openHAB user ran 15%/85% ([openHAB](https://community.openhab.org/t/your-setup-for-a-wall-mounted-tablet/22540?page=7)).
- **Caveat (my math):** an always-on screen draws about 1.8 W (Tab A9+: 15 h browsing on 27 Wh; [Notebookcheck](https://www.notebookcheck.net/Samsung-Galaxy-Tab-A9-Plus-review-Good-tablet-with-a-few-areas-to-wish-for.804144.0.html), [Digitec](https://www.digitec.ch/en/s1/product/a-40187441)). A 40-point swing therefore lasts about 6 h, which adds up to roughly 1–1.5 full cycles a day. A built-in limit is better.

**Battery bypass** (remove the battery and feed regulated DC to the battery-management terminals):
- Some tablets refuse to boot or shut down without a battery present ([element14](https://community.element14.com/members-area/f/forum/28286/going-from-lipo-battery-to-wall-power/181530)).
- It means soldering and a voided warranty. It's for tinkerers, not this family.

**What Home Assistant users do (2025–26):** permanent USB-C power plus a kiosk app, with charging capped by firmware or a plug. Some bypass the battery ([Evetech](https://evezone.evetech.co.za/deep-dives/best-wall-tablets-for-running-a-home-assistant-lovelace-dashboard)). Check every few months for a lifting screen and retire any tablet that has swollen.

## 5. Battery-only option

- **Galaxy Tab A9+ (27 Wh):** 15 h 20 min of browsing, about 38 h idle at minimum brightness with Wi-Fi off, 0.21 W in standby ([Notebookcheck](https://www.notebookcheck.net/Samsung-Galaxy-Tab-A9-Plus-review-Good-tablet-with-a-few-areas-to-wish-for.804144.0.html)).
- **Screen always on:** under a day.
- **Screen off with motion wake:** one Fully Kiosk user got "around 8 hours" ([HA forum](https://community.home-assistant.io/t/fully-kiosk-browser/41675/345)). My best case is 1–2 days. **Not viable without power.**
- **E-ink:**
  - TRMNL (7.5") lasts about 3 months refreshing every 15 minutes, or about 1 month every 5 minutes ([Liliputing](https://liliputing.com/trmnl-is-a-139-wifi-enabled-e-ink-display-with-open-source-firmware-you-can-also-make-one-from-a-jailbroken-kindle/)).
  - $149.95 ([SparkFun](https://www.sparkfun.com/trmnl-e-ink-dashboard-7-5-inch.html)). No touch and no real photo slideshow.
- **Wireless charging:**
  - Only the 2021 Fire HD 10 **Plus** has Qi ([What Hi-Fi](https://www.whathifi.com/news/amazon-unwraps-new-brighter-fire-hd-10-tablets-slashes-price-of-previous-models)); the 2023 Fire HD 10 doesn't ([MyNextTablet](https://mynexttablet.com/tablets/amazon-fire-hd-10-2023/)).
  - I found no Qi2 tablet.
  - The Pixel Tablet's 15 W magnetic pogo-pin dock is a desktop speaker ([Google](https://store.google.com/us/product/pixel_tablet_charging_speaker_dock?hl=en-US)).
  - A charging pad still needs its own cable, so it doesn't make the install cleaner.

## 6. Kitchen environment

- **Avoid OLED.** In RTINGS' tests, static content burned OLEDs permanently and LCDs not at all ([RTINGS](https://www.rtings.com/tv/learn/permanent-image-retention-burn-in-lcd-oled)). The Tab A9+ is LCD with no PWM flicker ([Notebookcheck](https://www.notebookcheck.net/Samsung-Galaxy-Tab-A9-Plus-review-Good-tablet-with-a-few-areas-to-wish-for.804144.0.html)).
- **Night:** dim the screen or turn it off on a schedule, and use a dark theme, through the HA Fully Kiosk controls ([HA docs](https://www.home-assistant.io/integrations/fully_kiosk/)).
- **Glare and grease:** a matte (etched) protector cuts glare and hides fingerprints, but adds grain and costs contrast on screens of 600 nits or less ([Parka Blogs](https://www.parkablogs.com/index.php/content/benks-matte-screen-protector-artist-review)). The A9+ peaks around 490 nits, so use glossy glass unless window glare is bad.
- **Wet fingers:** water conducts, which causes phantom touches. Wipe fingers first ([Xiaomi](https://www.mi.com/uk/support/faq/details/KA-167107/), [patent](https://patents.google.com/patent/US9921743)), and keep the tablet away from kettle and stove steam.

## Recommended install kit

Assumes a magnetic, cool panel and an outlet near the fridge. The tablet itself is not included.

| Item | ~Price | Link |
|---|---|---|
| Rubber-base magnetic clamp mount (VasSmtCPH) | $18.99 | [Amazon](https://www.amazon.com/dp/B0CXSDJCHK) |
| 20 W USB-C charger (Anker Nano, typical price) | $13.99 | [Slickdeals](https://slickdeals.net/f/18675556-prime-8-99-anker-nano-pro-20w-usb-c-compact-fast-wall-charger-black-or-white-at-amazon) |
| 10 ft USB-IF USB-C cable (onn) | $6.88 | [Walmart](https://www.walmart.com/c/kp/onn-cable) |
| Legrand CordMate C110 raceway, 9 ft | $15.54 | [Home Depot](https://homedepot.com/p/Legrand-Wiremold-CordMate-Cord-Cover-Kit-White-C110/100024732) |
| Fully Kiosk PLUS license | $10.99 | [Fully](https://www.fully-kiosk.com/) |
| Screen protector (estimate, unverified) | ~$12 | — |
| **Core total** | **≈ $78** | |
| *If the door isn't magnetic:* Kenu steel plates ×2 packs | $11.90 | [Kenu](https://www.kenu.com/products/device-plate) |
| *If the tablet has no charge limit:* Tapo P125M Matter plug | $19.99 | [PCWorld](https://www.pcworld.com/article/1503147/tp-link-tapo-p125m-smart-plug-review.html) |
| **Maximum total** | **≈ $110** | |

**Flatter alternative to the clamp:** 4× K&J DC6TP-N52 magnets ($25.76) plus a Yamazaki ledge (US price not found).

## Things I could not verify

- Whether Fire tablets have a charge limit (one blog only). I found nothing on onn tablets.
- Lenovo's 40–60% band on current models; forum sources only.
- Whether the Tab A9+ shows all three Samsung battery options; Samsung's documentation is written for phones.
- How common non-magnetic fridge doors are.
- Real holding strength on thin fridge steel. The "66 lb" figure is the vendor's own pull claim; I found no independent tests.
- US price for the Yamazaki ledge, and prices for screen protectors and cable clips. My web-search budget ran out before I could check these.
- Whether Home Assistant's Fully Kiosk integration needs the PLUS license.
- Battery-only runtime on current tablets; I have one 2021 anecdote plus my own arithmetic.
