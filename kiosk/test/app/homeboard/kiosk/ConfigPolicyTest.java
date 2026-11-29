package app.homeboard.kiosk;

import static app.homeboard.kiosk.AllTests.check;

/** H2: only ConfigActivity (ADB, via DUMP) takes configuration; MainActivity takes none. */
public class ConfigPolicyTest {
  static final String CONFIG = "app.homeboard.kiosk.ConfigActivity";
  static final String MAIN = "app.homeboard.kiosk.MainActivity";
  static final String HOME = "app.homeboard.kiosk.Home";

  // Every extra MainActivity read before 0.5.0.
  static final String[] ALL = {
    "url", "debug", "home", "dark_order", "backlight_path", "rootprobe", "test_godark_ms",
    "remove_screen_admin", "pir_kind", "pir_path", "pir_keycode", "test_crash_renderer",
  };

  static void run() {
    check("config component name", ConfigPolicy.CONFIG_COMPONENT.equals(CONFIG));
    for (String key : ALL) {
      check("config takes " + key, ConfigPolicy.extraAllowed(CONFIG, key));
      check("main refuses " + key, !ConfigPolicy.extraAllowed(MAIN, key));
      check("home alias refuses " + key, !ConfigPolicy.extraAllowed(HOME, key));
      check("no component refuses " + key, !ConfigPolicy.extraAllowed(null, key));
    }
    check("extras list is exactly the old set", ConfigPolicy.EXTRAS.size() == ALL.length);
    check("config refuses an unknown extra", !ConfigPolicy.extraAllowed(CONFIG, "evil"));
    check("config refuses a null key", !ConfigPolicy.extraAllowed(CONFIG, null));
    check("config refuses an empty key", !ConfigPolicy.extraAllowed(CONFIG, ""));
    check("config key is case-sensitive", !ConfigPolicy.extraAllowed(CONFIG, "URL"));
    check("config key no padding", !ConfigPolicy.extraAllowed(CONFIG, "url "));
    check("short class name is not the component", !ConfigPolicy.extraAllowed(".ConfigActivity", "url"));
    check("look-alike component", !ConfigPolicy.extraAllowed(CONFIG + "2", "url"));
    check("other package's ConfigActivity", !ConfigPolicy.extraAllowed("com.example.ConfigActivity", "url"));

    check("config takes a -d URL", ConfigPolicy.dataAllowed(CONFIG));
    check("main takes no -d URL", !ConfigPolicy.dataAllowed(MAIN));
    check("home alias takes no -d URL", !ConfigPolicy.dataAllowed(HOME));
    check("no component takes no -d URL", !ConfigPolicy.dataAllowed(null));

    // A renderer-crash recreate re-applies the rest, so these must not repeat (a crash loop, or a
    // dark panel again).
    check("one-shot test_crash_renderer", ConfigPolicy.oneShot("test_crash_renderer"));
    check("one-shot test_godark_ms", ConfigPolicy.oneShot("test_godark_ms"));
    check("one-shot rootprobe", ConfigPolicy.oneShot("rootprobe"));
    check("one-shot remove_screen_admin", ConfigPolicy.oneShot("remove_screen_admin"));
    check("url carries over", !ConfigPolicy.oneShot("url"));
    check("debug carries over", !ConfigPolicy.oneShot("debug"));
    check("home carries over", !ConfigPolicy.oneShot("home"));
    check("dark_order carries over", !ConfigPolicy.oneShot("dark_order"));
    check("one-shot null", !ConfigPolicy.oneShot(null));
    for (String key : ConfigPolicy.ONE_SHOT) {
      check("one-shot " + key + " is a config extra", ConfigPolicy.EXTRAS.contains(key));
    }
  }
}
