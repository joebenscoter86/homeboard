package app.homeboard.kiosk;

import android.app.ActivityManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.SystemClock;
import android.util.Log;
import java.io.BufferedReader;
import java.io.FileReader;

/** Gathers the six KioskHealth fields. Android code; the JSON itself is BridgePolicy.healthJson. */
final class Health {
  private static final String TAG = MainActivity.TAG;
  private static final String THERMAL = "/sys/class/thermal/thermal_zone0/temp";

  private Health() {}

  static String json(Context ctx, PirSource pir) {
    return BridgePolicy.healthJson(socTempC(), freeMemMb(ctx), SystemClock.elapsedRealtime() / 1000,
        versionName(ctx), pir.state(), darkStrategy(ctx));
  }

  static String versionName(Context ctx) {
    try {
      return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
    } catch (PackageManager.NameNotFoundException e) {
      return "unknown";
    }
  }

  private static Double socTempC() {
    try (BufferedReader r = new BufferedReader(new FileReader(THERMAL))) {
      return BridgePolicy.parseSocTemp(r.readLine());
    } catch (Exception e) {
      return null;
    }
  }

  private static long freeMemMb(Context ctx) {
    ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
    ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
    am.getMemoryInfo(mi);
    return mi.availMem / 1048576;
  }

  /** The chosen strategy, else the first of the saved order, so the value is always in the enum. */
  private static String darkStrategy(Context ctx) {
    Darkness dark = Darkness.get(ctx);
    DarkPolicy.Strategy s = dark.chosen();
    if (s == null) {
      s = dark.firstOfOrder();
      Log.i(TAG, "health: no dark strategy chosen yet; reporting " + s.wireName() + " from the order");
    }
    return s.wireName();
  }
}
