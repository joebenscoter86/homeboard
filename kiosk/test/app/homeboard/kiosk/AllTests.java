package app.homeboard.kiosk;

import java.util.ArrayList;
import java.util.List;

/** Plain-Java test runner. Each test class exposes static run(); register it in main(). */
public class AllTests {
  static int checks = 0;
  static final List<String> failures = new ArrayList<String>();

  static void check(String name, boolean condition) {
    checks++;
    if (!condition) failures.add(name);
  }

  public static void main(String[] args) {
    // Register test classes here, one line each, e.g. BridgePolicyTest.run();
    BridgePolicyTest.run();
    PresenceDebouncerTest.run();
    DarkPolicyTest.run();
    PirPolicyTest.run();
    CrashPolicyTest.run();
    ConfigPolicyTest.run();
    ManifestTest.run();
    if (failures.isEmpty()) {
      System.out.println("OK " + checks + " checks");
      return;
    }
    for (String name : failures) System.out.println("FAIL " + name);
    System.exit(1);
  }
}
