package app.homeboard.kiosk;

import static app.homeboard.kiosk.AllTests.check;

public class BridgePolicyTest {
  static void run() {
    check("clamp low", BridgePolicy.clampLevel(-5) == 0);
    check("clamp high", BridgePolicy.clampLevel(300) == 255);
    check("scale full", BridgePolicy.scaleToNode(255, 1023) == 1023);
    check("scale half", BridgePolicy.scaleToNode(128, 1023) == 514);
    check("scale zero", BridgePolicy.scaleToNode(0, 255) == 0);
    check("origin same", BridgePolicy.originAllowed("https://hb.example.workers.dev/display/?x=1", "https://hb.example.workers.dev/display/"));
    check("origin other host", !BridgePolicy.originAllowed("https://evil.example/display/", "https://hb.example.workers.dev/display/"));
    check("origin http vs https", !BridgePolicy.originAllowed("http://hb.example.workers.dev/display/", "https://hb.example.workers.dev/display/"));
    check("origin port", !BridgePolicy.originAllowed("https://hb.example.workers.dev:8443/", "https://hb.example.workers.dev/"));
    String H = "https://hb.example.workers.dev/display/";
    check("origin pipe in query", BridgePolicy.originAllowed("https://hb.example.workers.dev/display/?t=a|b", H));
    check("origin caret in query", BridgePolicy.originAllowed("https://hb.example.workers.dev/display/?t=a^b", H));
    check("origin pipe in path", BridgePolicy.originAllowed("https://hb.example.workers.dev/a|b^c", H));
    check("origin pipe in fragment", BridgePolicy.originAllowed("https://hb.example.workers.dev#a|b", H));
    check("origin no path", BridgePolicy.originAllowed("https://hb.example.workers.dev", H));
    check("origin query no path", BridgePolicy.originAllowed("https://hb.example.workers.dev?x=1", H));
    check("origin saved with pipe", BridgePolicy.originAllowed(H, "https://hb.example.workers.dev/display/?t=a|b"));
    check("origin host case", BridgePolicy.originAllowed("HTTPS://HB.Example.Workers.Dev/x", H));
    check("origin userinfo trick", !BridgePolicy.originAllowed("https://hb.example.workers.dev@evil.example/", H));
    check("origin userinfo trick query", !BridgePolicy.originAllowed("https://hb.example.workers.dev@evil.example?x", H));
    check("origin host in path only", !BridgePolicy.originAllowed("https://evil.example/https://hb.example.workers.dev/", H));
    check("origin host in query only", !BridgePolicy.originAllowed("https://evil.example/?u=https://hb.example.workers.dev/", H));
    check("origin backslash", !BridgePolicy.originAllowed("https://hb.example.workers.dev\\@evil.example/", H));
    check("origin default port explicit", BridgePolicy.originAllowed("https://hb.example.workers.dev:443/x", H));
    check("origin no scheme", !BridgePolicy.originAllowed("hb.example.workers.dev/display/", H));
    check("origin saved null", !BridgePolicy.originAllowed(H, null));
    check("origin both empty", !BridgePolicy.originAllowed("", ""));
    check("origin javascript url", !BridgePolicy.originAllowed("javascript:alert(1)", H));
    check("origin loopback page ok", BridgePolicy.originAllowed("http://127.0.0.1:8765/index.html?x|y", "http://127.0.0.1:8765/"));
    check("log origin drops path and query", BridgePolicy.originForLog("https://example.com/p?token=abc").equals("https://***"));
    check("log origin keeps port", BridgePolicy.originForLog("http://127.0.0.1:8765/x").equals("http://***:8765"));
    check("log origin drops userinfo", BridgePolicy.originForLog("https://tok:en@example.com/").equals("https://***"));
    check("log origin masks the host", !BridgePolicy.originForLog("https://hb.example.workers.dev/display/").contains("example"));
    check("log origin masks a host with a port", BridgePolicy.originForLog("https://hb.example.workers.dev:8443/").equals("https://***:8443"));
    check("log origin javascript", BridgePolicy.originForLog("javascript:alert(1)").equals("?"));
    check("log origin null", BridgePolicy.originForLog(null).equals("?"));
    check("log origin junk", BridgePolicy.originForLog("not a url").equals("?"));
    check("page level 0 clamps up", BridgePolicy.pageLevel(0) == 1);
    check("page level negative clamps up", BridgePolicy.pageLevel(-50) == 1);
    check("page level 300 clamps down", BridgePolicy.pageLevel(300) == 255);
    check("page level 10", BridgePolicy.pageLevel(10) == 10);
    check("soc temp", BridgePolicy.parseSocTemp("48500\n") == 48.5);
    check("soc temp junk", BridgePolicy.parseSocTemp("hot") == null);
    check("soc temp null", BridgePolicy.parseSocTemp(null) == null);
    check("soc temp empty", BridgePolicy.parseSocTemp("") == null);
    check("origin null", !BridgePolicy.originAllowed(null, "https://hb.example.workers.dev/"));
    check("backlight ok", BridgePolicy.validBacklightPath("/sys/class/backlight/backlight/brightness"));
    check("backlight dotdot", !BridgePolicy.validBacklightPath("/sys/class/backlight/../x/brightness"));
    check("backlight elsewhere", !BridgePolicy.validBacklightPath("/data/local/tmp/brightness"));
    check("pir getevent", BridgePolicy.validPirPath("getevent", "/dev/input/event3"));
    check("pir getevent bad", !BridgePolicy.validPirPath("getevent", "/dev/input/event3; reboot"));
    check("pir sysfs", BridgePolicy.validPirPath("sysfs", "/sys/class/gpio/gpio42/value"));
    check("pir sysfs dotdot", !BridgePolicy.validPirPath("sysfs", "/sys/../etc/passwd"));
    check("pir unknown kind", !BridgePolicy.validPirPath("shell", "/sys/x"));
    check("health keys", BridgePolicy.healthJson(null, 312, 3600, "0.3.0", "ok", "screen-sleep")
        .equals("{\"socTempC\":null,\"freeMemMb\":312,\"uptimeS\":3600,\"kioskVersion\":\"0.3.0\",\"pir\":\"ok\",\"darkStrategy\":\"screen-sleep\"}"));
    acceptableUrl();
    kioskUrl();
    originDenials();
  }

  /** M3: the kiosk saves or shows https anywhere, and plain http only to 127.0.0.1. */
  private static void kioskUrl() {
    check("kiosk https", BridgePolicy.kioskUrl("https://hb.example.workers.dev/display/"));
    check("kiosk HTTPS upper", BridgePolicy.kioskUrl("HTTPS://hb.example.workers.dev/"));
    check("kiosk https with port and query", BridgePolicy.kioskUrl("https://hb.example.workers.dev:8443/d/?t=a|b"));
    check("kiosk https lan ip", BridgePolicy.kioskUrl("https://192.168.1.5/"));
    check("kiosk bundled site", BridgePolicy.kioskUrl("http://127.0.0.1:8765/"));
    check("kiosk bundled site no slash", BridgePolicy.kioskUrl("http://127.0.0.1:8765"));
    check("kiosk bundled site query", BridgePolicy.kioskUrl("http://127.0.0.1:8765/?room=kitchen"));
    check("kiosk bundled site path pipe", BridgePolicy.kioskUrl("http://127.0.0.1:8765/a|b"));
    check("kiosk loopback other port", BridgePolicy.kioskUrl("http://127.0.0.1:8080/"));
    check("kiosk loopback default port", BridgePolicy.kioskUrl("http://127.0.0.1/"));
    check("kiosk HTTP upper loopback", BridgePolicy.kioskUrl("HTTP://127.0.0.1:8765/"));
    check("kiosk http host", !BridgePolicy.kioskUrl("http://hb.example.workers.dev/display/"));
    check("kiosk http lan ip", !BridgePolicy.kioskUrl("http://192.168.1.5:8080/"));
    check("kiosk http localhost", !BridgePolicy.kioskUrl("http://localhost:8765/"));
    check("kiosk http ipv6 loopback", !BridgePolicy.kioskUrl("http://[::1]:8765/"));
    check("kiosk http 127.0.0.2", !BridgePolicy.kioskUrl("http://127.0.0.2:8765/"));
    check("kiosk http 127.1", !BridgePolicy.kioskUrl("http://127.1:8765/"));
    check("kiosk http hex loopback", !BridgePolicy.kioskUrl("http://0x7f000001:8765/"));
    check("kiosk http 0.0.0.0", !BridgePolicy.kioskUrl("http://0.0.0.0:8765/"));
    check("kiosk http trailing dot", !BridgePolicy.kioskUrl("http://127.0.0.1.:8765/"));
    check("kiosk http loopback as subdomain", !BridgePolicy.kioskUrl("http://127.0.0.1.evil.example/"));
    check("kiosk http userinfo trick", !BridgePolicy.kioskUrl("http://127.0.0.1@evil.example/"));
    check("kiosk http userinfo port trick", !BridgePolicy.kioskUrl("http://127.0.0.1:8765@evil.example/"));
    check("kiosk http userinfo on loopback", !BridgePolicy.kioskUrl("http://user:pw@127.0.0.1:8765/"));
    check("kiosk http backslash", !BridgePolicy.kioskUrl("http://127.0.0.1\\@evil.example/"));
    check("kiosk http backslash host", !BridgePolicy.kioskUrl("http://127.0.0.1\\.evil.example/"));
    check("kiosk http percent host", !BridgePolicy.kioskUrl("http://127.0.0.1%2eevil.example/"));
    check("kiosk http tab in host", !BridgePolicy.kioskUrl("http://127.0.0.1\t.evil.example/"));
    check("kiosk http newline in host", !BridgePolicy.kioskUrl("http://127.0.0.1\n.evil.example/"));
    check("kiosk http no slashes", !BridgePolicy.kioskUrl("http:127.0.0.1:8765/"));
    check("kiosk http one slash", !BridgePolicy.kioskUrl("http:/127.0.0.1:8765/"));
    check("kiosk http four slashes", !BridgePolicy.kioskUrl("http:////127.0.0.1:8765/"));
    check("kiosk http host only in path", !BridgePolicy.kioskUrl("http://evil.example/http://127.0.0.1:8765/"));
    check("kiosk http host only in query", !BridgePolicy.kioskUrl("http://evil.example/?u=127.0.0.1"));
    check("kiosk http empty host", !BridgePolicy.kioskUrl("http:///"));
    check("kiosk http bad port", !BridgePolicy.kioskUrl("http://127.0.0.1:abc/"));
    check("kiosk javascript", !BridgePolicy.kioskUrl("javascript:alert(1)"));
    check("kiosk file", !BridgePolicy.kioskUrl("file:///sdcard/x.html"));
    check("kiosk data", !BridgePolicy.kioskUrl("data:text/html,x"));
    check("kiosk look-alike https", !BridgePolicy.kioskUrl("http\u017f://hb.example.workers.dev/"));
    check("kiosk leading space", !BridgePolicy.kioskUrl(" https://hb.example.workers.dev/"));
    check("kiosk empty", !BridgePolicy.kioskUrl(""));
    check("kiosk null", !BridgePolicy.kioskUrl(null));
  }

  /** Ruling AV: the intent's data URI and the url extra load only http and https. */
  private static void acceptableUrl() {
    check("url https ok", BridgePolicy.acceptableUrl("https://hb.example.workers.dev/display/"));
    check("url http ok", BridgePolicy.acceptableUrl("http://127.0.0.1:8765/"));
    check("url HTTPS upper ok", BridgePolicy.acceptableUrl("HTTPS://hb.example.workers.dev/"));
    check("url mixed case ok", BridgePolicy.acceptableUrl("HtTp://127.0.0.1:8765/"));
    check("url javascript", !BridgePolicy.acceptableUrl("javascript:alert(document.cookie)"));
    check("url JAVASCRIPT upper", !BridgePolicy.acceptableUrl("JAVASCRIPT:alert(1)"));
    check("url JavaScript mixed", !BridgePolicy.acceptableUrl("JavaScript:alert(1)"));
    check("url file", !BridgePolicy.acceptableUrl("file:///sdcard/x.html"));
    check("url FILE upper", !BridgePolicy.acceptableUrl("FILE:///data/data/app.homeboard.kiosk/shared_prefs/kiosk.xml"));
    check("url content", !BridgePolicy.acceptableUrl("content://media/external/file/1"));
    check("url data", !BridgePolicy.acceptableUrl("data:text/html,<script>alert(1)</script>"));
    check("url intent", !BridgePolicy.acceptableUrl("intent://x#Intent;scheme=javascript;end"));
    check("url blob", !BridgePolicy.acceptableUrl("blob:https://hb.example.workers.dev/uuid"));
    check("url about", !BridgePolicy.acceptableUrl("about:blank"));
    check("url chrome", !BridgePolicy.acceptableUrl("chrome://crash"));
    check("url leading space", !BridgePolicy.acceptableUrl(" javascript:alert(1)"));
    check("url leading tab", !BridgePolicy.acceptableUrl("\tjavascript:alert(1)"));
    check("url leading newline", !BridgePolicy.acceptableUrl("\njavascript:alert(1)"));
    check("url leading space before https", !BridgePolicy.acceptableUrl(" https://hb.example.workers.dev/"));
    check("url split scheme", !BridgePolicy.acceptableUrl("java\nscript:alert(1)"));
    check("url https with tab inside scheme", !BridgePolicy.acceptableUrl("ht\ttps://hb.example.workers.dev/"));
    check("url look-alike s", !BridgePolicy.acceptableUrl("http\u017f://hb.example.workers.dev/"));
    check("url https prefix only", !BridgePolicy.acceptableUrl("httpsx://hb.example.workers.dev/"));
    check("url javascript after http word", !BridgePolicy.acceptableUrl("httpjavascript:alert(1)"));
    check("url no scheme", !BridgePolicy.acceptableUrl("hb.example.workers.dev/display/"));
    check("url empty scheme", !BridgePolicy.acceptableUrl("://hb.example.workers.dev/"));
    check("url empty", !BridgePolicy.acceptableUrl(""));
    check("url null", !BridgePolicy.acceptableUrl(null));
  }

  /** Deferred minor #44: schemes and hosts that must never match the saved origin. */
  private static void originDenials() {
    String H = "https://hb.example.workers.dev/display/";
    check("origin blob same host", !BridgePolicy.originAllowed("blob:https://hb.example.workers.dev/0b7e-uuid", H));
    check("origin data", !BridgePolicy.originAllowed("data:text/html,<p>x</p>", H));
    check("origin data holding the saved URL", !BridgePolicy.originAllowed("data:text/html,https://hb.example.workers.dev/display/", H));
    check("origin about blank", !BridgePolicy.originAllowed("about:blank", H));
    check("origin about blank saved", !BridgePolicy.originAllowed(H, "about:blank"));
    check("origin file", !BridgePolicy.originAllowed("file:///sdcard/display/index.html", H));
    check("origin file with the host", !BridgePolicy.originAllowed("file://hb.example.workers.dev/display/", H));
    check("origin trailing dot host", !BridgePolicy.originAllowed("https://hb.example.workers.dev./display/", H));
    check("origin trailing dot saved", !BridgePolicy.originAllowed(H, "https://hb.example.workers.dev./display/"));
    check("origin trailing dot loopback", !BridgePolicy.originAllowed("http://127.0.0.1.:8765/", "http://127.0.0.1:8765/"));
  }
}
