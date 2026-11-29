package app.homeboard.kiosk;

import static app.homeboard.kiosk.AllTests.check;

public class PresenceDebouncerTest {
  static void run() {
    PresenceDebouncer d = new PresenceDebouncer(2000);
    check("first emits", d.shouldEmit(10_000));
    check("within window suppressed", !d.shouldEmit(11_999));
    check("after window emits", d.shouldEmit(12_000));
  }
}
