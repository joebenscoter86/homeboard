package app.homeboard.kiosk;

import android.app.admin.DeviceAdminReceiver;

/**
 * A device admin whose only policy is force-lock (res/xml/screen_admin.xml). The screen-sleep
 * night strategy uses it to turn the panel off with DevicePolicyManager.lockNow(). Don't activate
 * it on a frame you can't reach Settings on. Activate:
 *   adb shell dpm set-active-admin --user 0 app.homeboard.kiosk/.ScreenAdmin
 * Undo: Settings > Security > Device admin apps > Homeboard > Deactivate. Android 8.1 refuses
 * dpm remove-active-admin for an admin that isn't a test admin. Over ADB the kiosk can remove its
 * own admin (MainActivity.removeScreenAdmin):
 *   adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez remove_screen_admin true
 */
public class ScreenAdmin extends DeviceAdminReceiver {
}
