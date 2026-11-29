package app.homeboard.kiosk;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The morning alarm set by Darkness.goDark. Not exported: only the kiosk's own PendingIntent reaches it. */
public class WakeReceiver extends BroadcastReceiver {
  @Override
  public void onReceive(Context context, Intent intent) {
    Darkness.get(context).onWakeAlarm();
  }
}
