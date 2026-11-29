package app.homeboard.kiosk;

import static app.homeboard.kiosk.AllTests.check;

public class PirPolicyTest {
  static void run() {
    check("kind key", PirPolicy.parseKind("key") == PirPolicy.Kind.KEY);
    check("kind getevent", PirPolicy.parseKind("getevent") == PirPolicy.Kind.GETEVENT);
    check("kind sysfs", PirPolicy.parseKind("sysfs") == PirPolicy.Kind.SYSFS);
    check("kind none", PirPolicy.parseKind("none") == PirPolicy.Kind.NONE);
    check("kind null", PirPolicy.parseKind(null) == null);
    check("kind unknown", PirPolicy.parseKind("gpio") == null);
    check("kind case-sensitive", PirPolicy.parseKind("KEY") == null);
    check("kind padded", PirPolicy.parseKind(" key") == null);
    check("kind empty", PirPolicy.parseKind("") == null);

    check("keycode 0 bad", !PirPolicy.validKeycode(0));
    check("keycode negative bad", !PirPolicy.validKeycode(-5));
    check("keycode 1 ok", PirPolicy.validKeycode(1));
    check("keycode 767 ok", PirPolicy.validKeycode(767));
    check("keycode 768 bad", !PirPolicy.validKeycode(768));

    check("path getevent ok", PirPolicy.validPath(PirPolicy.Kind.GETEVENT, "/dev/input/event3"));
    check("path getevent wrong dir", !PirPolicy.validPath(PirPolicy.Kind.GETEVENT, "/sys/x"));
    check("path getevent null", !PirPolicy.validPath(PirPolicy.Kind.GETEVENT, null));
    check("path sysfs ok", PirPolicy.validPath(PirPolicy.Kind.SYSFS, "/sys/class/gpio/gpio5/value"));
    check("path sysfs dotdot", !PirPolicy.validPath(PirPolicy.Kind.SYSFS, "/sys/a/../b"));
    check("path key needs none", PirPolicy.validPath(PirPolicy.Kind.KEY, null));
    check("path none needs none", PirPolicy.validPath(PirPolicy.Kind.NONE, null));
    check("path null kind", !PirPolicy.validPath(null, "/dev/input/event3"));

    check("none implemented", PirPolicy.implemented(PirPolicy.Kind.NONE));
    check("key not implemented", !PirPolicy.implemented(PirPolicy.Kind.KEY));
    check("getevent not implemented", !PirPolicy.implemented(PirPolicy.Kind.GETEVENT));
    check("sysfs not implemented", !PirPolicy.implemented(PirPolicy.Kind.SYSFS));
    check("effective null is none", PirPolicy.effectiveKind(null) == PirPolicy.Kind.NONE);
    check("effective key is none", PirPolicy.effectiveKind(PirPolicy.Kind.KEY) == PirPolicy.Kind.NONE);
    check("effective sysfs is none", PirPolicy.effectiveKind(PirPolicy.Kind.SYSFS) == PirPolicy.Kind.NONE);

    check("health none", "none".equals(PirPolicy.health(PirPolicy.Kind.NONE, false, false)));
    check("health none ignores failure", "none".equals(PirPolicy.health(PirPolicy.Kind.NONE, false, true)));
    check("health ok", "ok".equals(PirPolicy.health(PirPolicy.Kind.KEY, true, false)));
    check("health error", "error".equals(PirPolicy.health(PirPolicy.Kind.KEY, true, true)));

    // The page event's debounce (MainActivity feeds it SystemClock.elapsedRealtime, which this
    // can't check): one event per 2 s window.
    PresenceDebouncer d = new PresenceDebouncer(2000);
    check("debounce first", d.shouldEmit(5_000));
    check("debounce 5 taps in 2 s emit 1", !d.shouldEmit(5_400) && !d.shouldEmit(6_000) && !d.shouldEmit(6_900));
    check("debounce spaced taps emit", d.shouldEmit(7_000) && d.shouldEmit(9_000) && d.shouldEmit(11_000));
  }
}
