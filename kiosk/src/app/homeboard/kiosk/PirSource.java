package app.homeboard.kiosk;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

/**
 * The presence sensor setting. Saves and validates the pir extras, and reports the kind that runs.
 * In v1 only none runs (touch is presence, see MainActivity): a saved key, getevent or sysfs kind
 * is accepted and kept, but logs a line and reports none. It never writes or executes the path.
 */
final class PirSource {
  static final String TAG = MainActivity.TAG;
  static final String PREF_KIND = "pir_kind";
  static final String PREF_PATH = "pir_path";
  static final String PREF_KEYCODE = "pir_keycode";

  private final SharedPreferences prefs;
  private PirPolicy.Kind running; // the kind in effect, resolved once at start

  PirSource(Context context) {
    prefs = context.getApplicationContext().getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
  }

  /**
   * Saves the pir extras that validate (each is checked whole; an invalid one is logged and the
   * old value kept). A path is checked against the new kind if one is given, else the saved kind.
   */
  void saveExtras(String kindExtra, String pathExtra, Integer keycodeExtra) {
    PirPolicy.Kind kind = savedKind();
    if (kindExtra != null) {
      PirPolicy.Kind k = PirPolicy.parseKind(kindExtra);
      if (k == null) {
        Log.w(TAG, "Ignoring invalid pir_kind (key, getevent, sysfs or none)");
      } else {
        kind = k;
        prefs.edit().putString(PREF_KIND, k.wireName()).apply();
        Log.i(TAG, "Saved pir_kind: " + k.wireName());
      }
    }
    if (pathExtra != null) {
      if (kind == null || !PirPolicy.validPath(kind, pathExtra)) {
        Log.w(TAG, "Ignoring invalid pir_path for kind " + (kind == null ? "unset" : kind.wireName()));
      } else {
        prefs.edit().putString(PREF_PATH, pathExtra).apply();
        Log.i(TAG, "Saved pir_path: " + pathExtra);
      }
    }
    if (keycodeExtra != null) {
      if (!PirPolicy.validKeycode(keycodeExtra)) {
        Log.w(TAG, "Ignoring invalid pir_keycode (1.." + PirPolicy.MAX_KEYCODE + ")");
      } else {
        prefs.edit().putInt(PREF_KEYCODE, keycodeExtra).apply();
        Log.i(TAG, "Saved pir_keycode: " + keycodeExtra);
      }
    }
  }

  /** Resolves the saved kind once and logs if it can't run. Call at start and after new extras. */
  void start() {
    PirPolicy.Kind saved = savedKind();
    running = PirPolicy.effectiveKind(saved);
    if (saved != null && saved != running) {
      Log.i(TAG, "pir_kind " + saved.wireName() + " isn't implemented in v1; using none");
    }
  }

  /** none|ok|error, for the health report. */
  String state() {
    PirPolicy.Kind k = running != null ? running : PirPolicy.effectiveKind(savedKind());
    return PirPolicy.health(k, false, false);
  }

  private PirPolicy.Kind savedKind() {
    return PirPolicy.parseKind(prefs.getString(PREF_KIND, null));
  }
}
