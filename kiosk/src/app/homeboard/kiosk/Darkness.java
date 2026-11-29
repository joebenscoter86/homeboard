package app.homeboard.kiosk;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;

/**
 * Night mode: set the panel level (1-255) or go dark until a wake time, using the first strategy
 * in the saved order that works on this device. All work runs on one background executor, so the
 * public methods block (bounded) and may be called from any thread. Rules live in {@link DarkPolicy}.
 *
 * Every goDark schedules a wake alarm, whatever the strategy; on fire it re-applies the last level
 * and clears the saved dark state. The saved state survives a power cut, and restoreOnStart()
 * re-applies it. A state that a trusted clock puts more than 10 min past its wake time is stale
 * and is cleared (DarkPolicy.savedDark).
 */
public final class Darkness {
  static final String TAG = MainActivity.TAG;
  static final String PREF_ORDER = "dark_order";
  static final String PREF_PATH = "backlight_path";
  static final String PREF_LAST_LEVEL = "last_level";
  static final String PREF_WAKE_AT = "dark_wake_at";
  static final String PREF_SAVED_AT = "dark_saved_at";
  static final String PREF_STRATEGY = "dark_strategy";
  /** Written by builds before 0.4.0, which woke to the level that ended a dark period; removed on start. */
  static final String LEGACY_NIGHT_WAKE_LEVEL = "night_wake_level";
  static final long CALL_TIMEOUT_MS = 15000;
  static final long WAKE_LOCK_MS = 2000;
  private static final String BACKLIGHT_DIR = "/sys/class/backlight";

  /** The activity's window brightness (0..1); posts to the UI thread itself. */
  interface WindowBrightness {
    void set(float brightness);
  }

  private static Darkness instance;

  private final Context app;
  private final SharedPreferences prefs;
  private final RootShell root = new RootShell();
  private final ExecutorService exec = Executors.newSingleThreadExecutor(new ThreadFactory() {
    @Override
    public Thread newThread(Runnable r) {
      Thread t = new Thread(r, "Darkness");
      t.setDaemon(true);
      return t;
    }
  });
  private volatile WindowBrightness window;
  private volatile DarkPolicy.Strategy chosen;

  private Darkness(Context context) {
    app = context.getApplicationContext();
    prefs = app.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
    // Once per process start: a frame updated from an older build still holds the old key (the SSA
    // frame held the day level, 179), and nothing reads it any more.
    if (prefs.contains(LEGACY_NIGHT_WAKE_LEVEL)) {
      prefs.edit().remove(LEGACY_NIGHT_WAKE_LEVEL).apply();
      Log.i(TAG, "Removed the old night_wake_level; a wake now uses the last level");
    }
  }

  static synchronized Darkness get(Context context) {
    if (instance == null) instance = new Darkness(context);
    return instance;
  }

  synchronized void attachWindow(WindowBrightness w) {
    window = w;
  }

  /** Clears the window only if it is still the attached one (an older activity's onDestroy can run late). */
  synchronized void detachWindow(WindowBrightness w) {
    if (window == w) window = null;
  }

  /** The strategy chosen by the last call that picked one, or null. For the health report. */
  public DarkPolicy.Strategy chosen() {
    return chosen;
  }

  /** Saves a validated dark_order; an invalid list is rejected whole and the old one kept. */
  void saveOrder(String csv) {
    List<DarkPolicy.Strategy> order = DarkPolicy.parseOrder(csv);
    if (order == null) {
      Log.w(TAG, "Ignoring invalid dark_order (empty, or an unknown strategy name)");
      return;
    }
    String text = DarkPolicy.orderToString(order);
    prefs.edit().putString(PREF_ORDER, text).apply();
    Log.i(TAG, "Saved dark_order: " + text);
  }

  /** Saves a backlight node path if it passes BridgePolicy.validBacklightPath. */
  void saveBacklightPath(String path) {
    if (!BridgePolicy.validBacklightPath(path)) {
      Log.w(TAG, "Ignoring invalid backlight_path");
      return;
    }
    prefs.edit().putString(PREF_PATH, path).apply();
    Log.i(TAG, "Saved backlight_path: " + path);
  }

  /** Sets the panel level 1..255 with the chosen strategy; false if invalid or nothing works. */
  public boolean setLevel(final int level) {
    return call(new Callable<Boolean>() {
      @Override
      public Boolean call() {
        return setLevelNow(level);
      }
    });
  }

  /** Goes dark until wakeAtEpochMs (which must be in the future and within 24 h); false if it could not. */
  public boolean goDark(final long wakeAtEpochMs) {
    return call(new Callable<Boolean>() {
      @Override
      public Boolean call() {
        return goDarkNow(wakeAtEpochMs);
      }
    });
  }

  /** Re-applies the saved dark state or last level. Runs in the background; never blocks start-up. */
  public void restoreOnStart() {
    exec.execute(new Runnable() {
      @Override
      public void run() {
        restoreNow();
      }
    });
  }

  /**
   * True while a dark period is live (DarkPolicy.savedDark): a touch then wakes the panel and is
   * kept from the page. A stale one reads as not dark and is cleared in the background, so a wake
   * that never succeeds can't swallow touches for good. Cheap; any thread.
   */
  boolean isDark() {
    DarkPolicy.Saved saved = DarkPolicy.savedDark(prefs.getLong(PREF_WAKE_AT, 0),
        prefs.getLong(PREF_SAVED_AT, 0), System.currentTimeMillis());
    if (saved == DarkPolicy.Saved.STALE) {
      exec.execute(new Runnable() {
        @Override
        public void run() {
          clearIfStale();
        }
      });
    }
    return saved == DarkPolicy.Saved.LIVE;
  }

  /**
   * Presence while dark: ends the dark period with the last level the page set (goDark doesn't
   * overwrite it), in the background. Not debounced. A no-op if the period already ended.
   */
  void wakeOnPresenceAsync() {
    exec.execute(new Runnable() {
      @Override
      public void run() {
        if (prefs.getLong(PREF_WAKE_AT, 0) == 0) return;
        int level = DarkPolicy.wakeLevel(lastLevel());
        boolean ok = setLevelNow(level);
        Log.i(TAG, "Presence wake to level " + level + (ok ? "" : " (failed)"));
      }
    });
  }

  /** Debug: logs "rootprobe=true|false". */
  void rootProbeAsync() {
    exec.execute(new Runnable() {
      @Override
      public void run() {
        Log.i(TAG, "rootprobe=" + root.availableFresh());
      }
    });
  }

  /** Debug (test_godark_ms): goes dark for ms, in the background. */
  void goDarkForAsync(final long ms) {
    exec.execute(new Runnable() {
      @Override
      public void run() {
        boolean ok = goDarkNow(System.currentTimeMillis() + ms);
        Log.i(TAG, "test_godark_ms " + ms + " -> " + (ok ? "dark" : "failed"));
      }
    });
  }

  /** The wake alarm fired. Takes the wake lock now (the screen may be off), then restores. */
  void onWakeAlarm() {
    // Two alarms (RTC and elapsed-time backstop) can fire for one dark period. The second, or one
    // that outlived the period, finds no saved dark state and must not touch the screen.
    if (prefs.getLong(PREF_WAKE_AT, 0) == 0) return;
    wakeScreen();
    exec.execute(new Runnable() {
      @Override
      public void run() {
        wakeNow();
      }
    });
  }

  /** Turns the screen on for 2 s (it may be asleep from lockNow()). */
  private void wakeScreen() {
    PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
    if (pm == null) return;
    @SuppressWarnings("deprecation")
    PowerManager.WakeLock lock = pm.newWakeLock(
        PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP, "homeboard:wake");
    lock.acquire(WAKE_LOCK_MS);
  }

  // ---- everything below runs on the executor ----

  private boolean call(Callable<Boolean> task) {
    Future<Boolean> f = exec.submit(task);
    try {
      return f.get(CALL_TIMEOUT_MS, TimeUnit.MILLISECONDS);
    } catch (Exception e) {
      Log.w(TAG, "Darkness call failed or timed out", e);
      return false;
    }
  }

  private boolean setLevelNow(int level) {
    if (!DarkPolicy.validLevel(level)) return false;
    boolean ok;
    if (prefs.getLong(PREF_WAKE_AT, 0) != 0) {
      // Ending a dark period: the strategy that went dark must undo it, and the screen may be
      // asleep (screen-sleep), so wake it. The alarm is cancelled only after the level is applied.
      wakeScreen();
      ok = endDark(level);
    } else {
      DarkPolicy.Strategy s = pickStrategy();
      ok = s != null && applyLevel(s, level);
    }
    // Whether or not it ended a dark period, an applied level is the one the next wake uses.
    if (ok) prefs.edit().putInt(PREF_LAST_LEVEL, DarkPolicy.lastLevelAfterSet(lastLevel(), level, true)).apply();
    return ok;
  }

  /** Applies a level with the strategy that went dark, then the current one; then ends the dark state. */
  private boolean endDark(int level) {
    DarkPolicy.Strategy saved = DarkPolicy.Strategy.fromWire(prefs.getString(PREF_STRATEGY, null));
    boolean ok = false;
    for (DarkPolicy.Strategy s : DarkPolicy.endOrder(saved, pickStrategy())) {
      if (applyLevel(s, level)) {
        ok = true;
        break;
      }
    }
    if (!ok) {
      // Only a level that was applied ends the dark period. Keeping the state keeps isDark() true,
      // so the next touch retries; nothing retries by itself, so there is no loop. The state goes
      // stale 10 min past the wake time (isDark). Last resort, best effort: the window brightness
      // override, which Android may apply to the panel through its lights HAL. It doesn't count as
      // applied.
      Log.w(TAG, "Wake failed; staying in the dark period for a retry, window brightness "
          + level + " as a last resort");
      setWindow(level);
      return false;
    }
    cancelWake();
    clearDarkState();
    return true;
  }

  private boolean goDarkNow(long wakeAt) {
    if (!DarkPolicy.validWakeAt(wakeAt, System.currentTimeMillis())) return false;
    DarkPolicy.Strategy s = pickStrategy();
    if (s == null) return false;
    // The page's last level is kept for the wake; only a missing one is filled from Android's.
    int saved = lastLevel();
    int last = DarkPolicy.lastLevelForGoDark(saved, currentSystemLevel());
    if (last != saved) prefs.edit().putInt(PREF_LAST_LEVEL, last).apply();
    // Arm the wake before going dark, so a half-finished dark can't be left with no way back.
    prefs.edit().putLong(PREF_WAKE_AT, wakeAt).putLong(PREF_SAVED_AT, System.currentTimeMillis())
        .putString(PREF_STRATEGY, s.wireName()).apply();
    scheduleWake(wakeAt);
    if (applyLevel(s, 0)) return true;
    Log.w(TAG, "goDark failed with " + s.wireName() + "; restoring the last level");
    cancelWake();
    clearDarkState();
    applyLevel(s, last);
    return false;
  }

  private void restoreNow() {
    // Before the no-strategy return below: a stale state must not outlive a frame with none.
    clearIfStale();
    DarkPolicy.Strategy s = pickStrategy();
    long wakeAt = prefs.getLong(PREF_WAKE_AT, 0);
    int last = lastLevel();
    long savedAt = prefs.getLong(PREF_SAVED_AT, 0);
    long now = System.currentTimeMillis();
    DarkPolicy.Restore r = DarkPolicy.restoreDecision(wakeAt, savedAt, now, last);
    Log.i(TAG, "Restore on start: " + r + " (strategy " + (s == null ? "none" : s.wireName()) + ")");
    if (s == null) return;
    if (r == DarkPolicy.Restore.DARK) {
      prefs.edit().putString(PREF_STRATEGY, s.wireName()).apply();
      scheduleWake(wakeAt);
      if (DarkPolicy.clockUntrusted(savedAt, now)) {
        // No RTC battery: the clock is wrong until network time arrives, so the RTC alarm may be
        // months away. An elapsed-time alarm doesn't depend on the clock.
        long ms = DarkPolicy.backstopMs(wakeAt, savedAt);
        scheduleBackstop(ms);
        Log.i(TAG, "Clock untrusted after restart; wake backstop armed for " + ms / 1000 + " s");
      }
      if (!applyLevel(s, 0)) {
        Log.w(TAG, "Could not go dark again; restoring the last level");
        cancelWake();
        clearDarkState();
        if (DarkPolicy.validLevel(last)) applyLevel(s, last);
      }
    } else {
      // A wake that came due while the frame had no power ends the dark period here.
      if (wakeAt != 0) clearDarkState();
      if (r == DarkPolicy.Restore.LEVEL) applyLevel(s, last);
    }
  }

  private void wakeNow() {
    if (prefs.getLong(PREF_WAKE_AT, 0) == 0) return; // a later setLevel already ended it
    int level = DarkPolicy.wakeLevel(lastLevel());
    boolean ok = endDark(level);
    Log.i(TAG, "Woke to level " + level + (ok ? "" : " (failed)"));
  }

  /**
   * A dark state that a trusted clock puts more than 10 min past its wake time (DarkPolicy.savedDark)
   * is cleared, with both alarms cancelled and one log line. Anything else is left alone.
   */
  private void clearIfStale() {
    long wakeAt = prefs.getLong(PREF_WAKE_AT, 0);
    long now = System.currentTimeMillis();
    if (DarkPolicy.savedDark(wakeAt, prefs.getLong(PREF_SAVED_AT, 0), now) != DarkPolicy.Saved.STALE) return;
    cancelWake();
    clearDarkState();
    Log.w(TAG, "Dark state stale (" + Math.max(0, (now - wakeAt) / 60000) + " min past its wake time);"
        + " cleared, touches reach the page again");
  }

  private void clearDarkState() {
    prefs.edit().remove(PREF_WAKE_AT).remove(PREF_SAVED_AT).remove(PREF_STRATEGY).apply();
  }

  private int lastLevel() {
    return prefs.getInt(PREF_LAST_LEVEL, 0);
  }

  /** Android's own brightness setting (readable without a permission), else 128. */
  private int currentSystemLevel() {
    try {
      int v = Settings.System.getInt(app.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS);
      if (DarkPolicy.validLevel(v)) return v;
    } catch (Settings.SettingNotFoundException e) {
      // Fall through to the default.
    }
    return DarkPolicy.FALLBACK_LEVEL;
  }

  // ---- strategies ----

  private List<DarkPolicy.Strategy> savedOrder() {
    String saved = prefs.getString(PREF_ORDER, null);
    List<DarkPolicy.Strategy> order = saved == null ? null : DarkPolicy.parseOrder(saved);
    return order != null ? order : DarkPolicy.DEFAULT_ORDER;
  }

  /** First entry of the saved order (never null); the health report's fallback. */
  DarkPolicy.Strategy firstOfOrder() {
    return savedOrder().get(0);
  }

  private DarkPolicy.Strategy pickStrategy() {
    List<DarkPolicy.Strategy> order = savedOrder();
    Set<DarkPolicy.Strategy> available = EnumSet.noneOf(DarkPolicy.Strategy.class);
    for (DarkPolicy.Strategy s : order) { // only probe what is listed (su is slow to probe)
      if (isAvailable(s)) available.add(s);
    }
    DarkPolicy.Strategy pick = DarkPolicy.choose(order, available);
    if (pick != chosen) {
      Log.i(TAG, "Dark strategy: " + (pick == null ? "none available" : pick.wireName())
          + " (order " + DarkPolicy.orderToString(order) + ")");
    }
    chosen = pick;
    return pick;
  }

  private boolean isAvailable(DarkPolicy.Strategy s) {
    switch (s) {
      case BACKLIGHT_ROOT:
        return nodeMax() > 0 && root.available();
      case BRIGHTNESS_ZERO:
        return Settings.System.canWrite(app);
      case SCREEN_SLEEP: {
        DevicePolicyManager dpm = (DevicePolicyManager) app.getSystemService(Context.DEVICE_POLICY_SERVICE);
        return dpm != null && dpm.isAdminActive(adminComponent());
      }
      case SYSTEM_INIT: {
        // Only if an init script already made the node writable; the kiosk never writes /system.
        String path = backlightPath();
        return path != null && nodeMax() > 0 && new File(path).canWrite();
      }
      case MIN_BRIGHTNESS:
        return window != null;
      default:
        return false;
    }
  }

  /** Applies a level 0..255 (0 is dark) with one strategy and checks the result where it can. */
  private boolean applyLevel(DarkPolicy.Strategy s, int level) {
    switch (s) {
      case BACKLIGHT_ROOT:
      case SYSTEM_INIT: {
        String path = backlightPath();
        int v = DarkPolicy.nodeValue(level, nodeMax());
        if (path == null || v < 0) return false;
        boolean wrote = s == DarkPolicy.Strategy.BACKLIGHT_ROOT
            ? root.writeBacklight(path, v) : writeNodeDirect(path, v);
        return wrote && readInt(path) == v; // read every write back
      }
      case BRIGHTNESS_ZERO:
        try {
          Settings.System.putInt(app.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS_MODE,
              Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL);
          Settings.System.putInt(app.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, level);
          return true;
        } catch (SecurityException e) {
          Log.w(TAG, "No WRITE_SETTINGS for brightness-zero", e);
          return false;
        }
      case SCREEN_SLEEP:
        if (level == 0) {
          DevicePolicyManager dpm = (DevicePolicyManager) app.getSystemService(Context.DEVICE_POLICY_SERVICE);
          try {
            dpm.lockNow();
            return true;
          } catch (SecurityException e) {
            Log.w(TAG, "lockNow refused (is ScreenAdmin active?)", e);
            return false;
          }
        }
        return setWindow(level);
      case MIN_BRIGHTNESS:
        return setWindow(level);
      default:
        return false;
    }
  }

  private boolean setWindow(int level) {
    WindowBrightness w = window;
    if (w == null) {
      Log.w(TAG, "No window to set brightness on");
      return false;
    }
    w.set(level / 255f);
    return true;
  }

  // ---- sysfs ----

  /** The saved or default backlight node (the only one under /sys/class/backlight), else null. */
  private String backlightPath() {
    String saved = prefs.getString(PREF_PATH, null);
    if (saved != null && BridgePolicy.validBacklightPath(saved)) return saved;
    String[] names = new File(BACKLIGHT_DIR).list();
    List<String> candidates = new ArrayList<String>();
    if (names != null) {
      for (String n : names) candidates.add(BACKLIGHT_DIR + "/" + n + "/brightness");
    }
    return DarkPolicy.pickBacklightPath(candidates);
  }

  /** max_brightness of the node, validated to 1..65535, else -1. */
  private int nodeMax() {
    String path = backlightPath();
    String maxPath = path == null ? null : DarkPolicy.maxBrightnessPath(path);
    if (maxPath == null) return -1;
    String text = readFirstLine(maxPath);
    int max = DarkPolicy.parseMaxBrightness(text);
    if (max < 0) Log.w(TAG, "Backlight max_brightness is missing or out of range");
    return max;
  }

  private static int readInt(String path) {
    String text = readFirstLine(path);
    if (text == null) return -1;
    try {
      return Integer.parseInt(text.trim());
    } catch (NumberFormatException e) {
      return -1;
    }
  }

  private static String readFirstLine(String path) {
    BufferedReader r = null;
    try {
      r = new BufferedReader(new InputStreamReader(new FileInputStream(path), "UTF-8"));
      return r.readLine();
    } catch (IOException e) {
      return null;
    } finally {
      if (r != null) {
        try {
          r.close();
        } catch (IOException ignored) {
          // Nothing to do.
        }
      }
    }
  }

  private static boolean writeNodeDirect(String path, int value) {
    if (!BridgePolicy.validBacklightPath(path) || value < 0 || value > DarkPolicy.MAX_NODE_MAX) return false;
    FileOutputStream out = null;
    try {
      out = new FileOutputStream(path);
      out.write((value + "\n").getBytes("UTF-8"));
      return true;
    } catch (IOException e) {
      Log.w(TAG, "Direct backlight write failed", e);
      return false;
    } finally {
      if (out != null) {
        try {
          out.close();
        } catch (IOException ignored) {
          // Nothing to do.
        }
      }
    }
  }

  // ---- wake alarm ----

  private ComponentName adminComponent() {
    return new ComponentName(app, ScreenAdmin.class);
  }

  private PendingIntent wakeIntent() {
    return wakeIntent(0);
  }

  /** Request code 0 is the RTC alarm, 1 the elapsed-time backstop; both reach the same receiver. */
  private PendingIntent wakeIntent(int requestCode) {
    Intent i = new Intent(app, WakeReceiver.class); // explicit; the receiver is not exported
    return PendingIntent.getBroadcast(app, requestCode, i,
        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
  }

  private void scheduleWake(long wakeAt) {
    AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, wakeAt, wakeIntent());
    Log.i(TAG, "Wake alarm set for " + Math.max(0, (wakeAt - System.currentTimeMillis()) / 1000) + " s from now");
  }

  private void scheduleBackstop(long ms) {
    AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
    am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,
        SystemClock.elapsedRealtime() + ms, wakeIntent(1));
  }

  /** Cancels both the RTC alarm and the backstop. */
  private void cancelWake() {
    AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
    am.cancel(wakeIntent(0));
    am.cancel(wakeIntent(1));
  }
}
