package app.homeboard.kiosk;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;

/** Security and input rules for the JavaScript bridge. Plain Java, no Android imports. */
public final class BridgePolicy {
  private static final Pattern BACKLIGHT =
      Pattern.compile("^/sys/class/backlight/[A-Za-z0-9_.-]+/brightness$");
  private static final Pattern EVENT = Pattern.compile("^/dev/input/event[0-9]+$");
  private static final Pattern SYSFS = Pattern.compile("^/sys/[A-Za-z0-9_./-]+$");
  // ASCII-only case folding (no UNICODE_CASE), so a look-alike letter can't pass as "s".
  private static final Pattern WEB_SCHEME = Pattern.compile("^https?$", Pattern.CASE_INSENSITIVE);
  // The one host cleartext may reach; network_security_config.xml names the same one.
  private static final String LOOPBACK = "127.0.0.1";

  private BridgePolicy() {}

  public static int clampLevel(int level) {
    return Math.max(0, Math.min(255, level));
  }

  public static int scaleToNode(int level, int nodeMax) {
    if (nodeMax <= 0) return 0;
    return Math.round(clampLevel(level) * nodeMax / 255f);
  }

  /** The level a page may set: 1..255. 0 or less is clamped up, never treated as dark. */
  public static int pageLevel(int level) {
    return Math.max(1, clampLevel(level));
  }

  /**
   * The scheme half of kioskUrl (the "url" extra or the -d URL): its scheme, everything before the
   * first ':', must be http or https in any case. Nothing may come before it, not even whitespace,
   * which WebView would trim. So javascript: (script in the display origin, with the bridge),
   * file:, content:, data:, intent:, blob: and null are refused.
   */
  public static boolean acceptableUrl(String url) {
    if (url == null) return false;
    int colon = url.indexOf(':');
    return colon > 0 && WEB_SCHEME.matcher(url.substring(0, colon)).matches();
  }

  /**
   * A URL the kiosk may save or show: acceptableUrl, and plain http only to exactly 127.0.0.1 (the
   * bundled site, answered inside the APK). The network security config blocks cleartext to every
   * other host, and the bridge trusts the saved origin, which anyone on the Wi-Fi could answer for
   * over http. Not localhost, [::1] or another spelling of 127.0.0.1, and no user info
   * (http://127.0.0.1@example.com/ is example.com). Anything that doesn't parse is refused.
   */
  public static boolean kioskUrl(String url) {
    if (!acceptableUrl(url)) return false;
    // acceptableUrl matched the scheme as ASCII http or https, so its length says which.
    if (url.indexOf(':') == "https".length()) return true;
    String sa = schemeAndAuthority(url);
    if (sa == null) return false;
    try {
      URI u = new URI(sa);
      return u.getRawUserInfo() == null && LOOPBACK.equals(u.getHost());
    } catch (Exception e) {
      return false;
    }
  }

  /** "scheme://authority" of a URL: everything before the first / ? or # after "://", else null. */
  private static String schemeAndAuthority(String url) {
    if (url == null) return null;
    int i = url.indexOf("://");
    if (i <= 0) return null;
    int end = url.length();
    for (int j = i + 3; j < url.length(); j++) {
      char c = url.charAt(j);
      if (c == '/' || c == '?' || c == '#') {
        end = j;
        break;
      }
    }
    return url.substring(0, end);
  }

  /**
   * Same-origin rule: scheme, host and effective port must match. Only the scheme and authority
   * are parsed (the path and query may hold characters java.net.URI rejects but Chromium leaves
   * raw, such as | and ^). Never throws.
   */
  public static boolean originAllowed(String pageUrl, String savedUrl) {
    String pa = schemeAndAuthority(pageUrl);
    String pb = schemeAndAuthority(savedUrl);
    if (pa == null || pb == null) return false;
    try {
      URI a = new URI(pa);
      URI b = new URI(pb);
      String sa = a.getScheme();
      String sb = b.getScheme();
      String ha = a.getHost();
      String hb = b.getHost();
      if (sa == null || sb == null || ha == null || hb == null) return false;
      return sa.equalsIgnoreCase(sb)
          && ha.equalsIgnoreCase(hb)
          && effectivePort(sa, a.getPort()) == effectivePort(sb, b.getPort());
    } catch (Exception e) {
      return false;
    }
  }

  /**
   * scheme://***[:port] for a log line: the scheme and a masked authority. Never the host (the
   * dashboard's hostname is household data, and logcat ends up in notes), user info, path or
   * query. "?" if unparsable.
   */
  public static String originForLog(String url) {
    String p = schemeAndAuthority(url);
    if (p == null) return "?";
    try {
      URI u = new URI(p);
      if (u.getScheme() == null || u.getHost() == null) return "?";
      return u.getScheme() + "://***" + (u.getPort() != -1 ? ":" + u.getPort() : "");
    } catch (Exception e) {
      return "?";
    }
  }

  /** A thermal zone "temp" file (millidegrees C) as degrees, or null if missing or not a number. */
  public static Double parseSocTemp(String text) {
    if (text == null) return null;
    try {
      return Long.parseLong(text.trim()) / 1000.0;
    } catch (NumberFormatException e) {
      return null;
    }
  }

  private static int effectivePort(String scheme, int port) {
    if (port != -1) return port;
    if (scheme.equalsIgnoreCase("https")) return 443;
    if (scheme.equalsIgnoreCase("http")) return 80;
    return -1;
  }

  public static boolean validBacklightPath(String p) {
    return p != null && !p.contains("..") && BACKLIGHT.matcher(p).matches();
  }

  public static boolean validPirPath(String kind, String p) {
    if (kind == null) return false;
    if (kind.equals("key") || kind.equals("none")) return true;
    if (p == null) return false;
    if (kind.equals("getevent")) return EVENT.matcher(p).matches();
    if (kind.equals("sysfs")) return !p.contains("..") && SYSFS.matcher(p).matches();
    return false;
  }

  public static String healthJson(Double socTempC, long freeMemMb, long uptimeS,
      String kioskVersion, String pir, String darkStrategy) {
    String temp = (socTempC == null || socTempC.isNaN() || socTempC.isInfinite())
        ? "null" : String.format(Locale.ROOT, "%s", socTempC);
    return "{\"socTempC\":" + temp
        + ",\"freeMemMb\":" + freeMemMb
        + ",\"uptimeS\":" + uptimeS
        + ",\"kioskVersion\":" + str(kioskVersion)
        + ",\"pir\":" + str(pir)
        + ",\"darkStrategy\":" + str(darkStrategy) + "}";
  }

  private static String str(String s) {
    if (s == null) return "null";
    StringBuilder sb = new StringBuilder("\"");
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == '"') sb.append("\\\"");
      else if (c == '\\') sb.append("\\\\");
      else if (c < 0x20) sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
      else sb.append(c);
    }
    return sb.append('"').toString();
  }
}
