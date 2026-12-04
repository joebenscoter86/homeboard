# Install and soak

This guide covers putting the frame on the fridge and proving it runs hands-off. It assumes the frame
already boots into the calendar ([frame.md](frame.md)).

The kit prices are research estimates from October 2026; re-check them. **Ask** before buying
anything.

| Item | About |
|---|---|
| Rubber-coated N52 disc magnets (planned: K&J DC6TP-N52). The mount that worked uses one magnet with a threaded hole and screw ([Magnets](#magnets)) | $26 for 4 |
| VHB tape (skip it: it didn't stick to the rubber-coated magnets) | $8 |
| 5 V / 2 A USB-A charger | $10 |
| 10 ft USB-A to USB-C cable | $8 |
| Paintable cord cover | $16 |
| Thin adhesive steel plates (only if the fridge test fails) | $12 |

Two other options:
- **The kitchen table:** the frame's own stand works on a counter, and nothing else here changes.
- **No magnets:** Command picture-hanging strips work on a non-magnetic door.

## Fridge test

Do this before buying magnets.
1. **Does a magnet hold on the exact spot?** Many stainless doors aren't magnetic, though the sides
   often are. If nothing sticks, use thin adhesive steel plates or Command strips.
2. **Is the spot cool?** Fridge sides carry warm condenser pipes (up to about 40 °C). The door front
   is usually coolest. Your human feels the spot for warmth.
3. **Which outlet?** Never the fridge's own. Use the outlet above the cabinets or on the counter.
4. **Record the spot in general terms only,** for example "freezer door, upper left".

## Magnets

**What worked on the reference unit: one magnet and a screw.** The tape plan below failed in
practice; the screw hang held.
- **The tape didn't hold.** Double-sided tape wouldn't stick to the rubber-coated magnets, so the
  magnets couldn't be fixed to the frame's back.
- **The screw hang worked.** The magnets that were bought have a threaded hole for a screw.
  1. Put **one** magnet on the fridge.
  2. Screw its screw in, leaving about **¼ in (6 mm)** sticking out.
  3. Hang the frame on that screw, the way it would hang on a wall nail.
- **The catch: it isn't flush.** The frame hangs out from the door instead of lying flat against it.
  It looks a little untidy, but it also leaves the back plenty of air (see [Heat](#heat)).
- **Before you copy it,** check that your magnet has a threaded hole and a screw that fits it, and
  that your frame's back has somewhere to hang on a nail.

The original plan, untested here past the tape:
- **How much pull.** On a vertical surface, magnets hold by friction: only about 15–25% of their
  rated pull. At 1.2 lb, aim for **20 lb or more of total rated pull**.
- **Which magnets.** Use 4 rubber-coated N52 discs, stuck near the corners with VHB tape. They grip,
  don't scratch, and leave about a 6 mm air gap. On the reference unit the tape didn't bond to the
  rubber coating.
- **Keep the vents clear.** Check the back for vents before sticking anything on. The frame must not
  seal flat against the fridge.
- **Keep any sensor window clear.** The reference unit has none.
- **Optional:** a small printed ledge under the bottom edge.

## Power

- **USB-C, 5 V in.** The frame's supplied cable is power-only, which is fine here. Use a
  **5 V / 2 A USB-A charger** and a **10 ft USB-A to USB-C cable**.
  - A USB-C PD charger with a C-to-C cable may not power it. The frame may lack the resistors that
    ask for power; this is unverified.
- **The cable run.** Over the top and down the back corner, in a paintable cord cover. On a door
  mount, leave a slack loop at the hinge.
- **No battery.** There's nothing to swell, and a power cut just reboots it into Homeboard. On the
  reference unit the calendar was back 54 s after the power returned, with no touches.
- **No clock battery either.** After a power cut, the clock is wrong until network time arrives,
  and the kiosk shows "Setting the clock…" until it does.

## Heat

A fridge is a warm place, and one frame in Wes's repo hit 75 °C and hung.
- **Air gap:** the magnets' standoff lets air reach the back.
- **A cool spot:** the door front, usually.
- **Temperature in the heartbeat:** the kiosk reports the SoC temperature every minute. The phone
  page's Devices tab shows it.
- **An alert:** if the SoC stays above 70 °C for 10 minutes, the Worker sends one ntfy alert
  (with `ALERT_NTFY_TOPIC` set; see [cloudflare.md](cloudflare.md#secrets)).
- **A static page:** no endless animations, which kept one frame's CPU busy.

On the reference unit, on USB and on the counter, the SoC read about 37–42 °C. Its temperature on
the fridge isn't recorded yet.

## Soak test

The soak proves the frame runs with nobody touching it. There are two:
- an **early soak** on the counter, inside the return window;
- the **7-day soak** on the fridge.

**Never skip the 7-day soak.** It's the gate before calling the install done.

**Reading the numbers.** On the phone page, open **Devices → the frame → 7-day soak**. It shows:

| Shown as | Field | What it counts |
|---|---|---|
| Longest gap | `maxGapMin` | The longest gap between heartbeats, leaving out the 03:00–03:10 nightly reload (and the night, on a `screen-sleep` frame) |
| Hottest | `maxSocTempC` | The highest SoC temperature reported |
| Reboots | `uptimeResets` | Times the uptime went down |
| Sync stalls | `staleStretches` | Stretches of more than 10 min with no successful calendar sync |
| Heartbeats | `heartbeats` | Heartbeats received; the page sends one a minute |

The same summary comes from `GET /api/app/devices/<id>/soak?days=<n>` (behind Access, 1 to 30
days).

### Early soak (5+ days, on the counter, inside the return window)

1. **Keyboard check.** On the fridge page, open Add, tap the title and type `Test`. Gboard should
   appear and the text should land. If not, adding from the fridge won't work on this unit (see
   [Discovery](frame.md#discovery)); tell your human.
2. **Router reboot drill**, once, on day 2. **Ask** first: your human reboots the router. The
   display should recover by itself, and the summary should show one gap shorter than the reboot
   time plus 5 minutes.
3. **Daily:** your human opens `https://<your-worker-host>/api/app/devices` in the browser that's
   signed in to the phone page, notes the frame's `id`, then opens
   `https://<your-worker-host>/api/app/devices/<id>/soak?days=1`. The Devices tab's button shows 7
   days only. Don't reach for it from a shell: it's behind Access.
4. **Pass at day 5:**
   - `maxGapMin` at most 10, apart from the drill;
   - `maxSocTempC` under 65;
   - `uptimeResets` 0, apart from planned tests;
   - dark every night, checked by eye on 2 nights;
   - no frozen screen.
5. **Keep or return.** On a fail, return the frame inside the window, and try another unit. Record
   the outcome in the notes.

### 7-day soak (on the fridge)

1. **Mount it** (Ask): the magnet and screw (see [Magnets](#magnets)), cable in the cord cover,
   slack loop at the hinge.
2. **Leave it alone for 7 days:** zero touches, the full app running.
3. **Pass:**
   - 7 days, zero touches;
   - `maxSocTempC` under 65;
   - `staleStretches` 0;
   - `maxGapMin` at most 10;
   - dark every night.
4. **Record the results** in the notes: the five numbers and the dates, nothing identifying.

**What the reference unit has shown so far** ([frame notes](../frame-notes/ssa-rk3326.md)):
- a 54 s power-cut recovery;
- dark at night through a power cut;
- recovery from renderer and app crashes.

Its 7-day soak results aren't in the frame notes yet. Don't quote soak numbers for it until they
are.
