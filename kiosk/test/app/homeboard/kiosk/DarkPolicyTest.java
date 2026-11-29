package app.homeboard.kiosk;

import static app.homeboard.kiosk.AllTests.check;

import app.homeboard.kiosk.DarkPolicy.Restore;
import app.homeboard.kiosk.DarkPolicy.Strategy;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.List;

public class DarkPolicyTest {
  static void run() {
    wireNames();
    order();
    choice();
    maxBrightness();
    nodeValue();
    command();
    backlightPick();
    godarkBounds();
    wakeAtBounds();
    restore();
    levels();
    endOrderAndProbe();
    untrustedClock();
    wakeLevel();
    staleDark();
  }

  private static void wireNames() {
    check("wire backlight-root", Strategy.BACKLIGHT_ROOT.wireName().equals("backlight-root"));
    check("wire brightness-zero", Strategy.BRIGHTNESS_ZERO.wireName().equals("brightness-zero"));
    check("wire screen-sleep", Strategy.SCREEN_SLEEP.wireName().equals("screen-sleep"));
    check("wire system-init", Strategy.SYSTEM_INIT.wireName().equals("system-init"));
    check("wire min-brightness", Strategy.MIN_BRIGHTNESS.wireName().equals("min-brightness"));
    check("fromWire known", Strategy.fromWire("screen-sleep") == Strategy.SCREEN_SLEEP);
    check("fromWire unknown", Strategy.fromWire("nope") == null);
    check("fromWire null", Strategy.fromWire(null) == null);
    check("fromWire is exact", Strategy.fromWire("Screen-Sleep") == null);
  }

  private static void order() {
    List<Strategy> o = DarkPolicy.parseOrder("backlight-root,screen-sleep,min-brightness");
    check("order parses", o != null && o.size() == 3 && o.get(0) == Strategy.BACKLIGHT_ROOT
        && o.get(2) == Strategy.MIN_BRIGHTNESS);
    check("order trims spaces", DarkPolicy.parseOrder(" screen-sleep , backlight-root ").size() == 2);
    check("order drops duplicates",
        DarkPolicy.parseOrder("screen-sleep,screen-sleep,backlight-root").size() == 2);
    check("order rejects unknown name", DarkPolicy.parseOrder("backlight-root,bogus") == null);
    check("order rejects empty", DarkPolicy.parseOrder("") == null);
    check("order rejects null", DarkPolicy.parseOrder(null) == null);
    check("order rejects empty item", DarkPolicy.parseOrder("backlight-root,,screen-sleep") == null);
    check("order rejects only commas", DarkPolicy.parseOrder(",") == null);
    check("default order is backlight-root,screen-sleep",
        DarkPolicy.orderToString(DarkPolicy.DEFAULT_ORDER).equals("backlight-root,screen-sleep"));
    check("default order excludes min-brightness",
        !DarkPolicy.DEFAULT_ORDER.contains(Strategy.MIN_BRIGHTNESS));
    check("order round trip",
        DarkPolicy.orderToString(DarkPolicy.parseOrder("system-init,brightness-zero"))
            .equals("system-init,brightness-zero"));
  }

  private static void choice() {
    List<Strategy> o = Arrays.asList(Strategy.BACKLIGHT_ROOT, Strategy.SCREEN_SLEEP);
    check("first available wins",
        DarkPolicy.choose(o, EnumSet.of(Strategy.BACKLIGHT_ROOT, Strategy.SCREEN_SLEEP))
            == Strategy.BACKLIGHT_ROOT);
    check("skips unavailable",
        DarkPolicy.choose(o, EnumSet.of(Strategy.SCREEN_SLEEP)) == Strategy.SCREEN_SLEEP);
    check("none available", DarkPolicy.choose(o, EnumSet.noneOf(Strategy.class)) == null);
    check("available but not listed is not used",
        DarkPolicy.choose(o, EnumSet.of(Strategy.MIN_BRIGHTNESS)) == null);
    check("choose null order", DarkPolicy.choose(null, EnumSet.allOf(Strategy.class)) == null);
  }

  private static void maxBrightness() {
    check("max 255 ok", DarkPolicy.parseMaxBrightness("255\n") == 255);
    check("max 1 ok", DarkPolicy.parseMaxBrightness("1") == 1);
    check("max 65535 ok", DarkPolicy.parseMaxBrightness("65535") == 65535);
    check("max 65536 bad", DarkPolicy.parseMaxBrightness("65536") == -1);
    check("max 0 bad", DarkPolicy.parseMaxBrightness("0") == -1);
    check("max negative bad", DarkPolicy.parseMaxBrightness("-5") == -1);
    check("max huge bad", DarkPolicy.parseMaxBrightness("99999999999999") == -1);
    check("max junk bad", DarkPolicy.parseMaxBrightness("abc") == -1);
    check("max null bad", DarkPolicy.parseMaxBrightness(null) == -1);
    check("max blank bad", DarkPolicy.parseMaxBrightness("  ") == -1);
  }

  private static void nodeValue() {
    check("node 255 of 255", DarkPolicy.nodeValue(255, 255) == 255);
    check("node 128 of 255", DarkPolicy.nodeValue(128, 255) == 128);
    check("node scales to 1000", DarkPolicy.nodeValue(255, 1000) == 1000);
    check("node scales half of 65535", DarkPolicy.nodeValue(128, 65535) == 32896);
    check("node clamps level above 255", DarkPolicy.nodeValue(999, 255) == 255);
    check("node level 0 is 0", DarkPolicy.nodeValue(0, 255) == 0);
    check("node bad max is -1", DarkPolicy.nodeValue(100, 0) == -1);
    check("node over-large max is -1", DarkPolicy.nodeValue(100, 70000) == -1);
    check("node huge max does not overflow", DarkPolicy.nodeValue(255, Integer.MAX_VALUE) == -1);
  }

  private static void command() {
    String p = "/sys/class/backlight/backlight/brightness";
    check("command builds",
        DarkPolicy.backlightWriteCommand(p, 0)
            .equals("echo 0 > " + p + " && echo hb-ok || echo hb-fail"));
    check("command value 255", DarkPolicy.backlightWriteCommand(p, 255).startsWith("echo 255 > "));
    check("command rejects bad path", DarkPolicy.backlightWriteCommand("/etc/passwd", 0) == null);
    check("command rejects traversal",
        DarkPolicy.backlightWriteCommand("/sys/class/backlight/../x/brightness", 0) == null);
    check("command rejects injection",
        DarkPolicy.backlightWriteCommand("/sys/class/backlight/a;id/brightness", 0) == null);
    check("command rejects space",
        DarkPolicy.backlightWriteCommand("/sys/class/backlight/a b/brightness", 0) == null);
    check("command rejects newline",
        DarkPolicy.backlightWriteCommand("/sys/class/backlight/a\nb/brightness", 0) == null);
    check("command rejects null", DarkPolicy.backlightWriteCommand(null, 0) == null);
    check("command rejects negative", DarkPolicy.backlightWriteCommand(p, -1) == null);
    check("command rejects over 65535", DarkPolicy.backlightWriteCommand(p, 65536) == null);
    check("max path derived",
        DarkPolicy.maxBrightnessPath(p).equals("/sys/class/backlight/backlight/max_brightness"));
    check("max path of bad path is null", DarkPolicy.maxBrightnessPath("/etc/x") == null);
  }

  private static void backlightPick() {
    String a = "/sys/class/backlight/backlight/brightness";
    check("one valid node is the default",
        a.equals(DarkPolicy.pickBacklightPath(Arrays.asList(a))));
    check("two nodes: no default",
        DarkPolicy.pickBacklightPath(
            Arrays.asList(a, "/sys/class/backlight/panel/brightness")) == null);
    check("no nodes: no default", DarkPolicy.pickBacklightPath(Arrays.<String>asList()) == null);
    check("invalid sole node: no default",
        DarkPolicy.pickBacklightPath(Arrays.asList("/etc/passwd")) == null);
    check("null list: no default", DarkPolicy.pickBacklightPath(null) == null);
    check("invalid entries are ignored",
        a.equals(DarkPolicy.pickBacklightPath(Arrays.asList("/etc/passwd", a))));
  }

  private static void godarkBounds() {
    check("godark 1000 ok", DarkPolicy.validTestGodarkMs(1000));
    check("godark 999 bad", !DarkPolicy.validTestGodarkMs(999));
    check("godark 120000 ok", DarkPolicy.validTestGodarkMs(120000));
    check("godark one day ok", DarkPolicy.validTestGodarkMs(86400000L));
    check("godark over a day bad", !DarkPolicy.validTestGodarkMs(86400001L));
    check("godark zero bad", !DarkPolicy.validTestGodarkMs(0));
    check("godark negative bad", !DarkPolicy.validTestGodarkMs(-1));
  }

  private static void wakeAtBounds() {
    long now = 1_000_000_000L;
    long day = 86_400_000L;
    check("wakeAt now bad", !DarkPolicy.validWakeAt(now, now));
    check("wakeAt past bad", !DarkPolicy.validWakeAt(now - 1, now));
    check("wakeAt zero bad", !DarkPolicy.validWakeAt(0, now));
    check("wakeAt negative bad", !DarkPolicy.validWakeAt(-5, now));
    check("wakeAt +1 ms ok", DarkPolicy.validWakeAt(now + 1, now));
    check("wakeAt +8 h ok", DarkPolicy.validWakeAt(now + 8 * 3_600_000L, now));
    check("wakeAt +24 h ok", DarkPolicy.validWakeAt(now + day, now));
    check("wakeAt +24 h +1 ms bad", !DarkPolicy.validWakeAt(now + day + 1, now));
    check("wakeAt max long bad", !DarkPolicy.validWakeAt(Long.MAX_VALUE, now));
  }

  private static void restore() {
    long now = 1_000_000L;
    check("future wakeAt restores dark", DarkPolicy.restoreDecision(now + 1, now, 100) == Restore.DARK);
    check("future wakeAt wins over no level", DarkPolicy.restoreDecision(now + 5000, now, 0) == Restore.DARK);
    check("past wakeAt restores level", DarkPolicy.restoreDecision(now - 1, now, 100) == Restore.LEVEL);
    check("wakeAt equal to now restores level", DarkPolicy.restoreDecision(now, now, 100) == Restore.LEVEL);
    check("no wakeAt restores level", DarkPolicy.restoreDecision(0, now, 100) == Restore.LEVEL);
    check("nothing saved does nothing", DarkPolicy.restoreDecision(0, now, 0) == Restore.NONE);
    check("past wakeAt and no level does nothing", DarkPolicy.restoreDecision(now - 1, now, 0) == Restore.NONE);
    check("bad level does nothing", DarkPolicy.restoreDecision(0, now, 300) == Restore.NONE);
  }

  private static void levels() {
    check("level 1 valid", DarkPolicy.validLevel(1));
    check("level 255 valid", DarkPolicy.validLevel(255));
    check("level 0 invalid", !DarkPolicy.validLevel(0));
    check("level 256 invalid", !DarkPolicy.validLevel(256));
    check("level -1 invalid", !DarkPolicy.validLevel(-1));
  }

  private static void endOrderAndProbe() {
    List<Strategy> a = DarkPolicy.endOrder(Strategy.BACKLIGHT_ROOT, Strategy.SCREEN_SLEEP);
    check("end: saved first, then current", a.size() == 2 && a.get(0) == Strategy.BACKLIGHT_ROOT
        && a.get(1) == Strategy.SCREEN_SLEEP);
    check("end: same strategy once",
        DarkPolicy.endOrder(Strategy.SCREEN_SLEEP, Strategy.SCREEN_SLEEP).size() == 1);
    check("end: no saved uses current",
        DarkPolicy.endOrder(null, Strategy.SCREEN_SLEEP).get(0) == Strategy.SCREEN_SLEEP);
    check("end: nothing known is empty", DarkPolicy.endOrder(null, null).isEmpty());
    check("end: saved only", DarkPolicy.endOrder(Strategy.BACKLIGHT_ROOT, null).size() == 1);

    long t = 10_000_000L;
    check("probe: first time", DarkPolicy.shouldProbe(false, false, 0, t));
    check("probe: success is kept", !DarkPolicy.shouldProbe(true, true, t - DarkPolicy.REPROBE_MS * 10, t));
    check("probe: fresh failure waits", !DarkPolicy.shouldProbe(true, false, t - 1000, t));
    check("probe: failure retried after the wait",
        DarkPolicy.shouldProbe(true, false, t - DarkPolicy.REPROBE_MS, t));
    check("probe: clock went backwards retries", DarkPolicy.shouldProbe(true, false, t + 5, t));
  }

  private static void untrustedClock() {
    check("clock: savedAt 0 is trusted", !DarkPolicy.clockUntrusted(0, 5));
    check("clock: now before savedAt is untrusted", DarkPolicy.clockUntrusted(1000, 999));
    check("clock: now equal savedAt is trusted", !DarkPolicy.clockUntrusted(1000, 1000));
    check("clock: now after savedAt is trusted", !DarkPolicy.clockUntrusted(1000, 1001));
    check("backstop: normal", DarkPolicy.backstopMs(5_000_000L, 2_000_000L) == 3_000_000L);
    check("backstop: clamps to 24 h", DarkPolicy.backstopMs(9_000_000_000L, 1000) == 86_400_000L);
    check("backstop: wakeAt before savedAt is 0", DarkPolicy.backstopMs(1000, 2000) == 0);
    check("backstop: wakeAt equal savedAt is 0", DarkPolicy.backstopMs(2000, 2000) == 0);
    long savedAt = 1_795_000_000_000L, wakeAt = savedAt + 3_600_000L, bogusNow = 1_776_000_000_000L;
    check("restore: untrusted clock is DARK",
        DarkPolicy.restoreDecision(wakeAt, savedAt, bogusNow, 100) == Restore.DARK);
    check("restore: untrusted clock, no level, still DARK",
        DarkPolicy.restoreDecision(wakeAt, savedAt, bogusNow, 0) == Restore.DARK);
    check("restore: trusted clock past wake is LEVEL",
        DarkPolicy.restoreDecision(wakeAt, savedAt, wakeAt + 1, 100) == Restore.LEVEL);
    check("restore: trusted clock before wake is DARK",
        DarkPolicy.restoreDecision(wakeAt, savedAt, savedAt + 1, 100) == Restore.DARK);
    check("restore: old state (savedAt 0) keeps old behavior",
        DarkPolicy.restoreDecision(wakeAt, 0, wakeAt + 1, 100) == Restore.LEVEL);
    check("restore: no dark state is not DARK",
        DarkPolicy.restoreDecision(0, 0, bogusNow, 100) == Restore.LEVEL);
  }

  private static void wakeLevel() {
    check("wake level: last level", DarkPolicy.wakeLevel(80) == 80);
    check("wake level: none saved is 128", DarkPolicy.wakeLevel(0) == 128);
    check("wake level: out of range is 128", DarkPolicy.wakeLevel(300) == 128);
    check("set: applied level is kept", DarkPolicy.lastLevelAfterSet(80, 40, true) == 40);
    check("set: failed level is not", DarkPolicy.lastLevelAfterSet(80, 40, false) == 80);
    check("set: invalid level is not", DarkPolicy.lastLevelAfterSet(80, 0, true) == 80);
    check("goDark: keeps a saved level over Android's", DarkPolicy.lastLevelForGoDark(80, 200) == 80);
    check("goDark: none saved records Android's", DarkPolicy.lastLevelForGoDark(0, 200) == 200);
    check("goDark: neither valid is 128", DarkPolicy.lastLevelForGoDark(0, -1) == 128);

    // The 06:00 race (Ruling AT), replayed through the same calls Darkness makes. The previous
    // night the page set its night-wake level, 40. At 06:00 its setLevel(255) beats the RTC alarm
    // and ends the dark period. In the evening it sets 80, then goes dark at 22:30.
    int last = DarkPolicy.lastLevelAfterSet(0, 40, true);
    last = DarkPolicy.lastLevelAfterSet(last, 255, true); // ended a dark period
    last = DarkPolicy.lastLevelAfterSet(last, 80, true);
    last = DarkPolicy.lastLevelForGoDark(last, 200);
    check("race: goDark keeps the evening level", last == 80);
    int wake = DarkPolicy.wakeLevel(last);
    check("race: a night touch wakes to the level set before goDark", wake == 80);
    check("race: never the level that ended a dark period", wake != 255);
    // The presence wake applies 80; the page lowers it to 40 and goes dark again.
    last = DarkPolicy.lastLevelAfterSet(last, wake, true);
    last = DarkPolicy.lastLevelAfterSet(last, 40, true);
    last = DarkPolicy.lastLevelForGoDark(last, 200);
    check("race: the next touch wakes to the night-wake level", DarkPolicy.wakeLevel(last) == 40);
    // setLevel(255) ends a dark period, then goDark with nothing in between: the last level the
    // page set before goDark is 255.
    last = DarkPolicy.lastLevelAfterSet(40, 255, true);
    check("race: nothing set between ending and goDark", DarkPolicy.wakeLevel(DarkPolicy.lastLevelForGoDark(last, 100)) == 255);
  }

  /** Ruling AW: a dark state stays live until 10 min past its wake time, unless the clock is untrusted. */
  private static void staleDark() {
    long savedAt = 1_795_000_000_000L, wakeAt = savedAt + 8 * 3_600_000L, ten = DarkPolicy.STALE_AFTER_MS;
    check("stale after is 10 min", ten == 600_000L);
    check("dark: no wake time is none", DarkPolicy.savedDark(0, savedAt, wakeAt) == DarkPolicy.Saved.NONE);
    check("dark: no wake time, nothing saved, is none", DarkPolicy.savedDark(0, 0, wakeAt) == DarkPolicy.Saved.NONE);
    check("dark: during the period is live", DarkPolicy.savedDark(wakeAt, savedAt, savedAt + 1) == DarkPolicy.Saved.LIVE);
    check("dark: at the wake time is live", DarkPolicy.savedDark(wakeAt, savedAt, wakeAt) == DarkPolicy.Saved.LIVE);
    check("dark: 9 min past is live (a failed wake retries)", DarkPolicy.savedDark(wakeAt, savedAt, wakeAt + 9 * 60_000L) == DarkPolicy.Saved.LIVE);
    check("dark: exactly 10 min past is live", DarkPolicy.savedDark(wakeAt, savedAt, wakeAt + ten) == DarkPolicy.Saved.LIVE);
    check("dark: 10 min 1 ms past is stale", DarkPolicy.savedDark(wakeAt, savedAt, wakeAt + ten + 1) == DarkPolicy.Saved.STALE);
    check("dark: a day past is stale", DarkPolicy.savedDark(wakeAt, savedAt, wakeAt + 86_400_000L) == DarkPolicy.Saved.STALE);
    long bogusNow = 1_776_000_000_000L; // floor date after a power cut, before network time
    check("dark: untrusted clock is live (Ruling V)", DarkPolicy.savedDark(wakeAt, savedAt, bogusNow) == DarkPolicy.Saved.LIVE);
    check("dark: untrusted clock wins over a past wake time",
        DarkPolicy.savedDark(savedAt - ten - 5, savedAt, savedAt - 1) == DarkPolicy.Saved.LIVE);
    check("dark: old state (savedAt 0) goes stale on time", DarkPolicy.savedDark(wakeAt, 0, wakeAt + ten + 1) == DarkPolicy.Saved.STALE);
    check("dark: old state (savedAt 0) live before", DarkPolicy.savedDark(wakeAt, 0, wakeAt - 1) == DarkPolicy.Saved.LIVE);
    check("dark: negative wake time is stale", DarkPolicy.savedDark(-5, savedAt, savedAt) == DarkPolicy.Saved.STALE);
    check("dark: negative wake time, untrusted clock, still stale", DarkPolicy.savedDark(-5, savedAt, bogusNow) == DarkPolicy.Saved.STALE);
  }
}
