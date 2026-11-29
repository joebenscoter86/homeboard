package app.homeboard.kiosk;

import static app.homeboard.kiosk.AllTests.check;

public class CrashPolicyTest {
  static void run() {
    long now = 10_000_000L;
    CrashPolicy first = CrashPolicy.decide(null, now);
    check("first crash relaunches", first.allowed);
    check("first crash stored", first.stored.equals("10000000"));
    check("empty state relaunches", CrashPolicy.decide("", now).allowed);

    String s = null;
    for (int i = 0; i < 5; i++) {
      CrashPolicy p = CrashPolicy.decide(s, now + i * 1000L);
      check("relaunch " + (i + 1) + " allowed", p.allowed);
      s = p.stored;
    }
    CrashPolicy sixth = CrashPolicy.decide(s, now + 5000);
    check("sixth within window denied", !sixth.allowed);
    check("denied keeps state", sixth.stored.equals(s));

    check("window edge: oldest just expired",
        CrashPolicy.decide(s, now + CrashPolicy.WINDOW_MS).allowed);
    check("window edge: oldest 1 ms inside",
        !CrashPolicy.decide(s, now + CrashPolicy.WINDOW_MS - 1).allowed);
    CrashPolicy later = CrashPolicy.decide(s, now + CrashPolicy.WINDOW_MS + 2500);
    check("old times dropped", later.allowed && later.stored.split(",").length == 3);

    check("future times dropped", CrashPolicy.decide("99999999999,99999999998,99999999997,99999999996,99999999995", now).allowed);
    check("garbage ignored", CrashPolicy.decide("x,,1.5", now).stored.equals("10000000"));
    check("spaces tolerated", CrashPolicy.decide("9999000, 9999500", now).stored.equals("9999000,9999500,10000000"));

    check("under cap relaunches and kills", first.action() == CrashPolicy.Action.RELAUNCH_AND_KILL);
    check("at cap chains to Android", !CrashPolicy.decide("9999000,9999100,9999200,9999300,9999400", now).allowed
        && CrashPolicy.decide("9999000,9999100,9999200,9999300,9999400", now).action() == CrashPolicy.Action.CHAIN);
    check("backoff 1 is 60 s", CrashPolicy.backoffMs(1) == 60_000L);
    check("backoff 2 doubles", CrashPolicy.backoffMs(2) == 120_000L);
    check("backoff 3", CrashPolicy.backoffMs(3) == 240_000L);
    check("backoff 5", CrashPolicy.backoffMs(5) == 900_000L);
    check("backoff 6 clamps to 15 min", CrashPolicy.backoffMs(6) == 900_000L);
    check("backoff huge clamps", CrashPolicy.backoffMs(500) == 900_000L);
    check("backoff 0 is first", CrashPolicy.backoffMs(0) == 60_000L);
    check("stable at 10 min", CrashPolicy.stableEnough(600_000L));
    check("not stable 1 ms short", !CrashPolicy.stableEnough(599_999L));
  }
}
