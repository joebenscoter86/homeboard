package app.homeboard.kiosk;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import java.util.ArrayList;

/**
 * The kiosk's settings and test switches, from ADB only:
 *   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url https://your-dashboard/
 * The manifest guards this activity with android.permission.DUMP. The ADB shell holds it; an
 * ordinary app doesn't, and can't get it without ADB. MainActivity, which any app can start, takes
 * nothing from an intent.
 *
 * It keeps only the extras ConfigPolicy allows (and a -d URL to show without saving), hands them
 * to MainActivity inside this process, and brings the dashboard to the front through its Home
 * intent. MainActivity applies them there with the same code as before 0.5.0. Nothing is shown:
 * the activity finishes in onCreate, as Theme.NoDisplay requires.
 */
public class ConfigActivity extends Activity {
  private static final String TAG = MainActivity.TAG;

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    try {
      MainActivity.deliverConfig(allowedPart(getIntent(), getComponentName().getClassName()));
      startActivity(MainActivity.dashboardIntent(this));
    } catch (RuntimeException e) {
      Log.e(TAG, "ConfigActivity: could not pass the configuration on", e);
    } finally {
      finish();
    }
  }

  /** A copy of the intent with only what ConfigPolicy allows at this component. */
  private static Intent allowedPart(Intent in, String component) {
    Intent out = new Intent();
    if (in == null) return out;
    if (in.getData() != null && ConfigPolicy.dataAllowed(component)) out.setData(in.getData());
    Bundle extras = in.getExtras(); // already a copy
    if (extras != null) {
      for (String key : new ArrayList<String>(extras.keySet())) {
        if (ConfigPolicy.extraAllowed(component, key)) continue;
        extras.remove(key);
        // A plain key is shown to help with typos; anything else might be a pasted value.
        Log.w(TAG, "Ignoring an unknown config extra"
            + (key != null && key.matches("[a-z_]{1,32}") ? " " + key : ""));
      }
      out.putExtras(extras);
    }
    return out;
  }
}
