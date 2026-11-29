package app.homeboard.kiosk;

import java.util.ArrayList;
import java.util.List;

/**
 * Relaunch cap for the crash handler: at most MAX_RELAUNCHES relaunches within WINDOW_MS, so a bug
 * that crashes on every start doesn't loop every 3 s. Plain Java; the state is a comma-separated
 * list of relaunch times (epoch ms) that the caller keeps in prefs.
 */
final class CrashPolicy {
  static final int MAX_RELAUNCHES = 5;
  static final long WINDOW_MS = 10 * 60 * 1000L;
  static final long RELAUNCH_DELAY_MS = 3000;

  static final long BACKOFF_FIRST_MS = 60 * 1000L;
  static final long BACKOFF_MAX_MS = 15 * 60 * 1000L;
  static final long STABLE_MS = 10 * 60 * 1000L;

  /** What the crash handler does at the end: end the process itself, or hand over to Android. */
  enum Action { RELAUNCH_AND_KILL, CHAIN }

  final boolean allowed;
  /** The state to store: the recent relaunch times, plus this one when allowed. */
  final String stored;

  private CrashPolicy(boolean allowed, String stored) {
    this.allowed = allowed;
    this.stored = stored;
  }

  /** Under the cap a relaunch is scheduled and we end the process (no Android crash dialog). */
  Action action() {
    return allowed ? Action.RELAUNCH_AND_KILL : Action.CHAIN;
  }

  /** Wait before the nth consecutive over-cap recreate (n from 1): 60 s, doubling, up to 15 min. */
  static long backoffMs(int n) {
    long d = BACKOFF_FIRST_MS;
    for (int i = 1; i < n && d < BACKOFF_MAX_MS; i++) d *= 2;
    return Math.min(d, BACKOFF_MAX_MS);
  }

  /** A page that stayed up this long without a renderer death resets the backoff. */
  static boolean stableEnough(long upMs) {
    return upMs >= STABLE_MS;
  }

  /**
   * A crash at {@code now}. Times older than the window, in the future (the clock moved back) or
   * unparseable are dropped. When the window already holds MAX_RELAUNCHES, the relaunch is denied
   * and the state is kept as is.
   */
  static CrashPolicy decide(String stored, long now) {
    List<Long> recent = new ArrayList<Long>();
    if (stored != null && !stored.isEmpty()) {
      for (String part : stored.split(",")) {
        try {
          long t = Long.parseLong(part.trim());
          if (t <= now && now - t < WINDOW_MS) recent.add(Long.valueOf(t));
        } catch (NumberFormatException e) {
          // dropped
        }
      }
    }
    boolean allowed = recent.size() < MAX_RELAUNCHES;
    if (allowed) recent.add(Long.valueOf(now));
    StringBuilder sb = new StringBuilder();
    for (Long t : recent) {
      if (sb.length() > 0) sb.append(',');
      sb.append(t.longValue());
    }
    return new CrashPolicy(allowed, sb.toString());
  }
}
