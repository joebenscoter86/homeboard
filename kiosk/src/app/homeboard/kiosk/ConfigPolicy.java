package app.homeboard.kiosk;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Which component may pass the kiosk its configuration. Plain Java, no Android imports.
 *
 * MainActivity is exported (it is the launcher entry and the Home alias), so any app can start it:
 * it takes nothing from an intent, no extra and no data URI. Every setting and test switch goes to
 * ConfigActivity, which the manifest guards with android.permission.DUMP: the ADB shell holds it,
 * and an ordinary app can't get it without ADB (pm grant).
 */
public final class ConfigPolicy {
  /** The component that may pass configuration, as a class name. */
  public static final String CONFIG_COMPONENT = "app.homeboard.kiosk.ConfigActivity";

  /** Every extra ConfigActivity passes on; anything else is logged and dropped. */
  public static final List<String> EXTRAS = Collections.unmodifiableList(Arrays.asList(
      "url", "debug", "home",
      "dark_order", "backlight_path", "rootprobe", "test_godark_ms", "remove_screen_admin",
      "pir_kind", "pir_path", "pir_keycode",
      "test_crash_renderer"));

  /** Extras that act once. A renderer-crash recreate re-applies the rest, as before 0.5.0. */
  public static final List<String> ONE_SHOT = Collections.unmodifiableList(Arrays.asList(
      "test_crash_renderer", "test_godark_ms", "rootprobe", "remove_screen_admin"));

  private ConfigPolicy() {}

  /** True only for a known extra arriving at ConfigActivity. MainActivity gets none. */
  public static boolean extraAllowed(String component, String key) {
    return CONFIG_COMPONENT.equals(component) && key != null && EXTRAS.contains(key);
  }

  /** The -d URL (shown, not saved), only at ConfigActivity. It still has to pass kioskUrl. */
  public static boolean dataAllowed(String component) {
    return CONFIG_COMPONENT.equals(component);
  }

  /** True for an extra that a recreate must not run again. */
  public static boolean oneShot(String key) {
    return key != null && ONE_SHOT.contains(key);
  }
}
