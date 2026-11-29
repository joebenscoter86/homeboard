package app.homeboard.kiosk;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * window.Homeboard for the display page. Methods run on WebView's JavaBridge thread. Each one
 * reads the page URL on the UI thread (waiting at most 2 s, denying on a timeout) and runs only if
 * its origin matches the saved display URL; a foreign origin gets false, "{}" or "". The blocking
 * Darkness calls stay on the bridge thread, never the UI thread. The page must carry a
 * frame-src 'none' CSP, because this object is exposed to every frame but only the top URL is
 * checked. goDark is also refused while the kiosk isn't in front (Settings or another app on top).
 */
public final class HomeboardBridge {
  private static final String TAG = MainActivity.TAG;
  private static final long URL_WAIT_MS = 2000;

  /** The saved display URL, read on the bridge thread. */
  public interface SavedUrl {
    String get();
  }

  /** Whether MainActivity is resumed (a volatile read), on the bridge thread. */
  public interface InFront {
    boolean get();
  }

  private final Context ctx;
  private final WebView web;
  private final Handler ui;
  private final PirSource pir;
  private final SavedUrl savedUrl;
  private final InFront inFront;

  HomeboardBridge(Context ctx, WebView web, Handler ui, PirSource pir, SavedUrl savedUrl,
      InFront inFront) {
    this.ctx = ctx.getApplicationContext();
    this.web = web;
    this.ui = ui;
    this.pir = pir;
    this.savedUrl = savedUrl;
    this.inFront = inFront;
  }

  @JavascriptInterface
  public boolean setBrightness(int level) {
    if (!allowed()) return false;
    try {
      return Darkness.get(ctx).setLevel(BridgePolicy.pageLevel(level));
    } catch (RuntimeException e) {
      Log.w(TAG, "setBrightness failed", e);
      return false;
    }
  }

  @JavascriptInterface
  public boolean goDark(long wakeAtEpochMs) {
    if (!allowed()) return false;
    // Ruling AX: the page keeps running behind Settings. Dark under it, night touches would land on
    // Settings and nothing would wake the panel until morning. The page falls back to its lowest
    // level and tries again about once a minute. setBrightness is unaffected.
    if (!inFront.get()) {
      Log.w(TAG, "goDark refused: kiosk not in front");
      return false;
    }
    if (!DarkPolicy.validWakeAt(wakeAtEpochMs, System.currentTimeMillis())) {
      Log.w(TAG, "goDark refused: wake time not within the next 24 h");
      return false;
    }
    try {
      return Darkness.get(ctx).goDark(wakeAtEpochMs);
    } catch (RuntimeException e) {
      Log.w(TAG, "goDark failed", e);
      return false;
    }
  }

  @JavascriptInterface
  public String getHealth() {
    if (!allowed()) return "{}";
    try {
      return Health.json(ctx, pir);
    } catch (RuntimeException e) {
      Log.w(TAG, "getHealth failed", e);
      return "{}";
    }
  }

  @JavascriptInterface
  public String version() {
    if (!allowed()) return "";
    return Health.versionName(ctx);
  }

  /** True if the WebView's current page is on the saved display URL's origin. */
  private boolean allowed() {
    if (Looper.myLooper() == Looper.getMainLooper()) return false; // never block the UI thread
    final String[] url = new String[1];
    final CountDownLatch done = new CountDownLatch(1);
    boolean posted = ui.post(new Runnable() {
      @Override
      public void run() {
        try {
          url[0] = web.getUrl();
        } catch (RuntimeException e) {
          // leave null: denied
        } finally {
          done.countDown();
        }
      }
    });
    boolean ok = false;
    try {
      ok = posted && done.await(URL_WAIT_MS, TimeUnit.MILLISECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
    String page = ok ? url[0] : null;
    if (BridgePolicy.originAllowed(page, savedUrl.get())) return true;
    Log.w(TAG, "bridge-denied " + BridgePolicy.originForLog(page));
    return false;
  }
}
