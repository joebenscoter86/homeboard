package app.homeboard.kiosk;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Set;

/**
 * The rules behind night mode: which strategies exist, how an order is parsed, which one is chosen,
 * what to do at start, and the shell command for a backlight write. Plain Java, no Android imports,
 * so it is tested on the host. {@link Darkness} does the Android work with these answers.
 */
public final class DarkPolicy {
  /** How the panel goes dark. The wire name is what the page sees as darkStrategy. */
  public enum Strategy {
    BACKLIGHT_ROOT("backlight-root"),
    BRIGHTNESS_ZERO("brightness-zero"),
    SCREEN_SLEEP("screen-sleep"),
    SYSTEM_INIT("system-init"),
    MIN_BRIGHTNESS("min-brightness");

    private final String wire;

    Strategy(String wire) {
      this.wire = wire;
    }

    public String wireName() {
      return wire;
    }

    /** Exact match on the wire name; null for anything else. */
    public static Strategy fromWire(String name) {
      if (name == null) return null;
      for (Strategy s : values()) {
        if (s.wire.equals(name)) return s;
      }
      return null;
    }
  }

  public enum Restore { DARK, LEVEL, NONE }

  /** Task 5's record. min-brightness glows, so it is only used when listed explicitly. */
  public static final List<Strategy> DEFAULT_ORDER = Collections.unmodifiableList(
      Arrays.asList(Strategy.BACKLIGHT_ROOT, Strategy.SCREEN_SLEEP));

  public static final int MAX_NODE_MAX = 65535;
  public static final long MIN_TEST_GODARK_MS = 1000;
  public static final long MAX_TEST_GODARK_MS = 86400000L;
  /** What the shell prints after a backlight write, so RootShell can tell success from failure. */
  public static final String OK_MARK = "hb-ok";
  public static final String FAIL_MARK = "hb-fail";
  static final int FALLBACK_LEVEL = 128;
  /** Longest elapsed-time backstop for the wake alarm. */
  public static final long MAX_BACKSTOP_MS = 24 * 60 * 60 * 1000L;
  /** A failed su probe is tried again after this long; a success is kept. */
  public static final long REPROBE_MS = 5 * 60 * 1000L;

  private DarkPolicy() {}

  /**
   * Parses a comma list of wire names. The whole list is rejected (null) if it is empty or has an
   * unknown or empty item; duplicates are dropped.
   */
  public static List<Strategy> parseOrder(String csv) {
    if (csv == null || csv.trim().isEmpty()) return null;
    List<Strategy> out = new ArrayList<Strategy>();
    for (String part : csv.split(",", -1)) {
      Strategy s = Strategy.fromWire(part.trim());
      if (s == null) return null;
      if (!out.contains(s)) out.add(s);
    }
    return out;
  }

  public static String orderToString(List<Strategy> order) {
    StringBuilder sb = new StringBuilder();
    for (Strategy s : order) {
      if (sb.length() > 0) sb.append(',');
      sb.append(s.wireName());
    }
    return sb.toString();
  }

  /** The first strategy in the order that is available, or null. */
  public static Strategy choose(List<Strategy> order, Set<Strategy> available) {
    if (order == null || available == null) return null;
    for (Strategy s : order) {
      if (available.contains(s)) return s;
    }
    return null;
  }

  /** A max_brightness file's content as 1..65535, else -1. */
  public static int parseMaxBrightness(String text) {
    if (text == null) return -1;
    try {
      long v = Long.parseLong(text.trim());
      return v >= 1 && v <= MAX_NODE_MAX ? (int) v : -1;
    } catch (NumberFormatException e) {
      return -1;
    }
  }

  /** Node value for a 0..255 level, or -1 if nodeMax is not a valid max_brightness. */
  public static int nodeValue(int level, int nodeMax) {
    if (nodeMax < 1 || nodeMax > MAX_NODE_MAX) return -1;
    return BridgePolicy.scaleToNode(level, nodeMax);
  }

  /**
   * The shell line for one backlight write, or null unless the path passes validBacklightPath and
   * the value is 0..65535. This is the only text that reaches the root shell for a write; the path
   * regex allows no space, quote, newline or shell character.
   */
  public static String backlightWriteCommand(String path, int value) {
    if (!BridgePolicy.validBacklightPath(path) || value < 0 || value > MAX_NODE_MAX) return null;
    return "echo " + value + " > " + path + " && echo " + OK_MARK + " || echo " + FAIL_MARK;
  }

  /** The max_brightness file beside a valid brightness node, else null. */
  public static String maxBrightnessPath(String brightnessPath) {
    if (!BridgePolicy.validBacklightPath(brightnessPath)) return null;
    return brightnessPath.substring(0, brightnessPath.length() - "brightness".length())
        + "max_brightness";
  }

  /** The sole valid node among the candidates, else null (none, several, or all invalid). */
  public static String pickBacklightPath(List<String> candidates) {
    if (candidates == null) return null;
    String found = null;
    for (String c : candidates) {
      if (!BridgePolicy.validBacklightPath(c)) continue;
      if (found != null) return null;
      found = c;
    }
    return found;
  }

  /** Longest dark period the page (or a test extra) may ask for. */
  public static final long MAX_WAKE_AHEAD_MS = 24 * 60 * 60 * 1000L;

  /** A wake time goDark accepts: in the future, and at most 24 h ahead. */
  public static boolean validWakeAt(long wakeAt, long now) {
    return wakeAt > now && wakeAt - now <= MAX_WAKE_AHEAD_MS;
  }

  public static boolean validTestGodarkMs(long ms) {
    return ms >= MIN_TEST_GODARK_MS && ms <= MAX_TEST_GODARK_MS;
  }

  /** A level the page may set: 1..255 (0 is goDark's job). */
  public static boolean validLevel(int level) {
    return level >= 1 && level <= 255;
  }

  /**
   * The saved last level after a setLevel: the new level if it was applied, else the old one. It is
   * the same whether or not the call ended a dark period; there is no separate night-wake memory
   * (Ruling AT).
   */
  public static int lastLevelAfterSet(int last, int level, boolean applied) {
    return applied && validLevel(level) ? level : last;
  }

  /**
   * The last level goDark keeps for the wake. A valid saved level is never overwritten, so it stays
   * the level the page last set. With none saved, Android's current level is recorded (else 128).
   */
  public static int lastLevelForGoDark(int last, int systemLevel) {
    if (validLevel(last)) return last;
    return validLevel(systemLevel) ? systemLevel : FALLBACK_LEVEL;
  }

  /**
   * The level a wake lights the panel to, by presence or by the alarm: the last level the page set
   * before goDark (at night, its evening or night-wake level), else 128.
   */
  public static int wakeLevel(int last) {
    return validLevel(last) ? last : FALLBACK_LEVEL;
  }

  /**
   * What to do when the kiosk starts: go dark again if the saved wake time is still ahead, else
   * re-apply the last level (also covers a wake that came due while the frame had no power).
   */
  public static Restore restoreDecision(long savedWakeAt, long now, int lastLevel) {
    if (savedWakeAt > now) return Restore.DARK;
    return validLevel(lastLevel) ? Restore.LEVEL : Restore.NONE;
  }

  /**
   * Strategies to try, in order, when a dark period ends: the one that went dark (it holds the
   * panel off, e.g. a node left at 0), then the currently chosen one if different. Null entries
   * are skipped.
   */
  public static List<Strategy> endOrder(Strategy saved, Strategy current) {
    List<Strategy> out = new ArrayList<Strategy>();
    if (saved != null) out.add(saved);
    if (current != null && current != saved) out.add(current);
    return out;
  }

  /** Whether to run the su probe now: never probed, or failed and REPROBE_MS has passed. */
  public static boolean shouldProbe(boolean probedBefore, boolean lastOk, long lastAt, long now) {
    if (!probedBefore) return true;
    if (lastOk) return false;
    return now - lastAt >= REPROBE_MS || now < lastAt;
  }

  /**
   * True when the wall clock is behind the moment goDark was called, so it can't be right (no RTC
   * battery: after a power cut the clock starts at a build-date floor until network time arrives).
   * A savedAt of 0 (state from an older build) is never untrusted.
   */
  public static boolean clockUntrusted(long savedAt, long now) {
    return savedAt > 0 && now < savedAt;
  }

  /** A saved dark state this far past its wake time, on a trusted clock, is stale. */
  public static final long STALE_AFTER_MS = 10 * 60 * 1000L;

  /** What a saved dark state means now: none, a live dark period, or a stale one to clear. */
  public enum Saved { NONE, LIVE, STALE }

  /**
   * Ruling AW: a saved wake time keeps the panel dark (touches consumed) only while the period is
   * live, that is while the clock is untrusted (Ruling V: it can't say the wake is due) or now is
   * at most 10 min past the wake time. Later than that on a trusted clock, the wake was lost or
   * kept failing, and the state is stale. A wake time of 0 is none; a negative one is junk, so stale.
   */
  public static Saved savedDark(long wakeAt, long savedAt, long now) {
    if (wakeAt == 0) return Saved.NONE;
    if (wakeAt < 0) return Saved.STALE;
    if (clockUntrusted(savedAt, now)) return Saved.LIVE;
    return now - wakeAt > STALE_AFTER_MS ? Saved.STALE : Saved.LIVE;
  }

  /** Length of the elapsed-time backstop: the planned dark length, clamped to 0..24 h. */
  public static long backstopMs(long wakeAt, long savedAt) {
    return Math.max(0, Math.min(MAX_BACKSTOP_MS, wakeAt - savedAt));
  }

  /**
   * Like the 3-argument form, but a saved dark period with an untrusted clock is always DARK: the
   * bogus now can't say whether the wake is due.
   */
  public static Restore restoreDecision(long savedWakeAt, long savedAt, long now, int lastLevel) {
    if (savedWakeAt > 0 && clockUntrusted(savedAt, now)) return Restore.DARK;
    return restoreDecision(savedWakeAt, now, lastLevel);
  }
}
