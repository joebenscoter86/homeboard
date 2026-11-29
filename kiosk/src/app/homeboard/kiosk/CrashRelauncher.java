package app.homeboard.kiosk;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.util.Log;

/**
 * Default uncaught-exception handler. Under CrashPolicy's cap it logs the stack trace, schedules
 * the dashboard 3 s later through AlarmManager (the alarm outlives this process; the intent is
 * MainActivity.dashboardIntent, so it returns to the Home task), then ends the process itself, with
 * no Android crash dialog. At the cap, or if the count can't be read, it hands the crash to the
 * previous handler, so Android's own crash-loop handling applies.
 */
final class CrashRelauncher implements Thread.UncaughtExceptionHandler {
  private static final String TAG = MainActivity.TAG;
  private static final String PREF_RELAUNCHES = "crash_relaunches";
  private static boolean installed;

  private final Context app;
  private final Thread.UncaughtExceptionHandler previous;

  private CrashRelauncher(Context app, Thread.UncaughtExceptionHandler previous) {
    this.app = app;
    this.previous = previous;
  }

  /** Once per process. */
  static synchronized void install(Context context) {
    if (installed) return;
    installed = true;
    Thread.setDefaultUncaughtExceptionHandler(
        new CrashRelauncher(context.getApplicationContext(), Thread.getDefaultUncaughtExceptionHandler()));
  }

  @Override
  public void uncaughtException(Thread t, Throwable e) {
    CrashPolicy.Action action = CrashPolicy.Action.CHAIN;
    try {
      Log.e(TAG, "Crash: uncaught exception on " + t.getName(), e);
      CrashPolicy p = record();
      action = p.action();
      if (p.allowed) scheduleRelaunch();
      else Log.e(TAG, "Crash: " + CrashPolicy.MAX_RELAUNCHES + " relaunches in the last "
          + (CrashPolicy.WINDOW_MS / 60000) + " min, not relaunching");
    } catch (Throwable inner) {
      Log.e(TAG, "Crash handling failed", inner);
    } finally {
      // Under the cap, end the process ourselves: Android's crash dialog would keep this process
      // alive and blocked, and clear the preferred Home app. At the cap (or with nothing to
      // chain to) Android's own handling or a plain kill takes over.
      if (action == CrashPolicy.Action.CHAIN && previous != null) {
        previous.uncaughtException(t, e);
      } else {
        android.os.Process.killProcess(android.os.Process.myPid());
        System.exit(10);
      }
    }
  }

  private CrashPolicy record() {
    SharedPreferences prefs = app.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
    CrashPolicy p = CrashPolicy.decide(prefs.getString(PREF_RELAUNCHES, null), System.currentTimeMillis());
    // commit(), not apply(): the process is about to die.
    prefs.edit().putString(PREF_RELAUNCHES, p.stored).commit();
    return p;
  }

  private void scheduleRelaunch() {
    // The Home intent, not an explicit MainActivity: Android restarts Home about 1 s after the
    // crash, and an explicit start 3 s later would add a second MainActivity in its own task.
    Intent launch = MainActivity.dashboardIntent(app);
    PendingIntent pi = PendingIntent.getActivity(app, 0, launch,
        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
    am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + CrashPolicy.RELAUNCH_DELAY_MS, pi);
    Log.e(TAG, "Crash: relaunching " + (launch.getComponent() == null ? "Home" : "MainActivity (no Home alias)")
        + " in " + CrashPolicy.RELAUNCH_DELAY_MS + " ms");
  }
}
