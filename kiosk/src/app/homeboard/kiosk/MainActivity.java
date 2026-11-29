package app.homeboard.kiosk;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.admin.DevicePolicyManager;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Full-screen kiosk WebView for the Homeboard wall tablet.
 * - Immersive mode hides the status + navigation bars (true 1280x800).
 * - Controls: hold two fingers still on the screen for 1.5s for launcher/settings/Wi-Fi/reload.
 * - Offline: a failed page load shows a native screen instead of WebView's error page (which
 *   prints the full URL, including any token in it). With no Wi-Fi it offers Wi-Fi settings.
 * - Configuration comes only from ConfigActivity, which only ADB can start (see deliverConfig).
 *   This activity is exported (launcher and Home), so it reads no extra and no data URI from any
 *   intent it receives.
 * - Remote debugging is OFF unless configured with the debug extra (every app on this device
 *   gets root, so the devtools socket should only exist while actively debugging):
 *     adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez debug true
 * - Show a URL without saving it: adb shell am start -n app.homeboard.kiosk/.ConfigActivity -d <url>
 * - Set the saved URL, used on every later launch: adb shell am start -n app.homeboard.kiosk/.ConfigActivity --es url <url>
 * - A site bundled at build time (KIOSK_SITE) is answered at http://127.0.0.1:8765/ from the
 *   APK's assets/site/, with no server; every other URL goes to the network as usual.
 * - Offer the kiosk as a Home app (--ez home false undoes it), then pick it:
 *     adb shell am start -n app.homeboard.kiosk/.ConfigActivity --ez home true
 *     adb shell cmd package set-home-activity app.homeboard.kiosk/.Home
 */
public class MainActivity extends Activity {
  static final String TAG = "Homeboard";
  static final String DEFAULT_URL = "http://127.0.0.1:8765/";
  static final String PREFS = "kiosk";
  static final String PREF_URL = "url";
  static final long EXIT_HOLD_MS = 1500;
  static final int CANCEL_POINTER_IDS = 10; // touch ids 0-9
  static final long RETRY_MS = 5000;
  static final long STALL_MS = 15000;
  static final long NAV_CHECK_MS = 5000;
  static final long NAV_REBIND_MS = 1000;
  static final float EXIT_SLOP_PX = 60;
  static final long PRESENCE_DEBOUNCE_MS = 2000;
  static final long CONTROLS_TIMEOUT_MS = 60000;
  static final String LOCAL_HOST = "127.0.0.1";
  static final int LOCAL_PORT = 8765;
  static final String LOCAL_ASSETS = "site";

  private WebView web;
  // Renderer deaths survive recreate() (same process): recent times for the cap, and how many
  // times in a row the cap was hit, for the backoff.
  private static String rendererGone;
  private static int rendererOverCap;
  // Configuration from ConfigActivity, waiting for the next onCreate or onNewIntent (same process).
  private static Intent pendingConfig;
  // What a renderer-crash recreate() applies again: the last configuration, minus its one-shot
  // extras. Set just before recreate(), as getIntent() was reused before 0.5.0.
  private static Intent carriedConfig;
  // The configuration this activity applied last; null after a plain launch (Home, launcher, a
  // crash relaunch), which, like a launch with no extras before, turns debugging off.
  private Intent config;
  private long activityStartedAt;
  private final Handler handler = new Handler(Looper.getMainLooper());
  // Not cleared in onDestroy, so a navigation rebind that has started always finishes.
  private final Handler rebindHandler = new Handler(Looper.getMainLooper());
  private final int[] exitIds = new int[2];
  private final float[] exitX = new float[2];
  private final float[] exitY = new float[2];
  private boolean exitArmed;
  // Presence: debounced on the UI thread with the monotonic clock; see presence().
  private final PresenceDebouncer presenceDebounce = new PresenceDebouncer(PRESENCE_DEBOUNCE_MS);
  private PirSource pir;
  // Read on the bridge thread too (goDark is refused while the kiosk isn't in front).
  private volatile boolean resumed;
  private long pendingPresenceAt; // epoch ms of the latest event not yet sent to the page, 0 if none
  // A touch that began while the panel was dark is kept from the page until it ends (the exit
  // hold still watches it).
  private boolean consumingDarkTouch;
  private String retryUrl;
  private String mainUrl;
  private boolean pageFailed;
  // A retry is queued: keep the offline screen up until it runs, even if the failed load "finishes".
  private boolean retryPending;
  private LinearLayout offline;
  private TextView offlineTitle, offlineText;

  private final Runnable retry = new Runnable() {
    @Override
    public void run() {
      retryPending = false;
      if (retryUrl == null) return;
      load(retryUrl);
      // A retry started while Wi-Fi is joining can hang for about a minute with no error and no
      // finish, so no further retry is posted. Start a new one if it is still pending.
      handler.removeCallbacks(stall);
      handler.postDelayed(stall, STALL_MS);
    }
  };

  private final Runnable stall = new Runnable() {
    @Override
    public void run() {
      if (retryUrl == null || offline.getVisibility() != View.VISIBLE) return;
      Log.w(TAG, "Retry still pending after " + STALL_MS + " ms, starting a new one");
      retry.run();
    }
  };

  // On frames that start Wi-Fi after boot, the error screen is up when Wi-Fi connects. Retry then,
  // and correct the "Connect to Wi-Fi?" text, instead of waiting for the next error.
  private final BroadcastReceiver networkChange = new BroadcastReceiver() {
    @Override
    public void onReceive(Context context, Intent intent) {
      if (retryUrl == null || offline.getVisibility() != View.VISIBLE || !wifiConnected()) return;
      Log.i(TAG, "Wi-Fi connected or clock changed, retrying now");
      showOffline();
      handler.removeCallbacks(retry);
      handler.removeCallbacks(stall);
      retryPending = true;
      handler.post(retry);
    }
  };

  private AlertDialog controls;

  private final Runnable showControls = new Runnable() {
    @Override
    public void run() {
      exitArmed = false;
      Log.i(TAG, "Two-finger hold: opening controls");
      cancelPageTouches();
      AlertDialog d = new AlertDialog.Builder(MainActivity.this)
          .setTitle("Homeboard")
          .setItems(new String[] {"Open launcher", "Android settings", "Wi-Fi settings", "Reload dashboard"},
              (dialog, which) -> {
                if (which == 0) openLauncher();
                else if (which == 1) openSettings();
                else if (which == 2) openWifiSettings();
                else loadNow(savedUrl()); // the dashboard, not whatever page is showing
              })
          .setNegativeButton("Back to dashboard", null)
          .setOnDismissListener(dialog -> {
            handler.removeCallbacks(closeControls);
            if (controls == dialog) controls = null;
          })
          .create();
      controls = d;
      d.show();
      handler.removeCallbacks(closeControls);
      handler.postDelayed(closeControls, CONTROLS_TIMEOUT_MS);
    }
  };

  // Ruling AX: the activity stays resumed under the dialog, so the page can still go dark, and a
  // dialog left open over a dark panel takes the night's touches (they never reach the kiosk's
  // wake). Close it after a minute.
  private final Runnable closeControls = new Runnable() {
    @Override
    public void run() {
      if (controls == null || !controls.isShowing()) return;
      Log.i(TAG, "Controls open for " + CONTROLS_TIMEOUT_MS / 1000 + " s; closing them");
      controls.dismiss();
    }
  };

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    CrashRelauncher.install(this);
    activityStartedAt = SystemClock.elapsedRealtime();
    config = takeConfig();
    applyDebugFlag(config);
    applyHomeFlag(config);
    // Night mode first: a saved dark period is re-applied in the background, so the WebView load
    // below isn't held up (a bright frame before it takes effect is possible).
    Darkness dark = Darkness.get(this);
    dark.attachWindow(windowBrightness);
    applyDarkExtras(config);
    dark.restoreOnStart();
    pir = new PirSource(this);
    applyPirExtras(config);
    pir.start();
    keepNavigationEnabled();
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        | WindowManager.LayoutParams.FLAG_FULLSCREEN);

    web = new WebView(this);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setUseWideViewPort(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    // Nothing loads from file: or content: (the bundled site is answered at http://127.0.0.1:8765/
    // by localAsset), so a page or link can't read local files through them.
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    // window.Homeboard: every method checks the page origin against the saved URL first.
    web.addJavascriptInterface(new HomeboardBridge(this, web, handler, pir, () -> savedUrl(),
        () -> resumed), "Homeboard");
    // Keep navigation inside the kiosk. When the kiosk starts at boot before Wi-Fi is up, the
    // first load fails and would stay on the error page, so retry failed main-frame loads.
    // The offline screen covers WebView's error page until a load succeeds.
    web.setWebViewClient(new WebViewClient() {
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
        return localAsset(req.getUrl());
      }

      // The renderer process died (killed for memory, or crashed). The WebView is unusable, so
      // drop it and rebuild everything through onCreate; nothing may keep the dead one.
      @Override
      public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        Log.e(TAG, "Renderer gone (didCrash=" + detail.didCrash() + "), recreating");
        handler.removeCallbacksAndMessages(null);
        retryPending = false;
        if (view != null) {
          ViewGroup parent = (ViewGroup) view.getParent();
          if (parent != null) parent.removeView(view);
          view.destroy();
        }
        web = null;
        long now = SystemClock.elapsedRealtime();
        if (CrashPolicy.stableEnough(now - activityStartedAt)) rendererOverCap = 0;
        CrashPolicy p = CrashPolicy.decide(rendererGone, now);
        rendererGone = p.stored;
        if (p.allowed) {
          recreateWithConfig();
        } else {
          // The renderer keeps dying: don't loop. Wait, with a growing delay, then try again.
          long delay = CrashPolicy.backoffMs(++rendererOverCap);
          Log.e(TAG, "Renderer keeps dying, recreating in " + (delay / 1000) + " s");
          showOffline();
          offlineTitle.setText("The page keeps crashing");
          offlineText.setText("Trying again shortly.");
          handler.postDelayed(new Runnable() {
            @Override
            public void run() {
              recreateWithConfig();
            }
          }, delay);
        }
        return true;
      }

      @Override
      public void onPageStarted(WebView view, String url, Bitmap icon) {
        pageFailed = false;
        mainUrl = url;
      }

      @Override
      public void onPageCommitVisible(WebView view, String url) {
        // The retry reached the server and is drawing; let a slow page finish.
        handler.removeCallbacks(stall);
      }

      @Override
      public void onPageFinished(WebView view, String url) {
        if (!pageFailed && !retryPending) {
          offline.setVisibility(View.GONE);
          handler.removeCallbacks(stall);
        }
      }

      @Override
      @SuppressWarnings("deprecation")
      public void onReceivedError(WebView view, int code, String desc, String failingUrl) {
        Log.w(TAG, "Load failed (" + desc + "), retrying in " + RETRY_MS + " ms");
        pageFailed = true;
        showOffline();
        retryUrl = failingUrl;
        handler.removeCallbacks(retry);
        handler.removeCallbacks(stall);
        retryPending = true;
        handler.postDelayed(retry, RETRY_MS);
      }

      @Override
      public void onReceivedSslError(WebView view, SslErrorHandler h, SslError error) {
        // Never bypass a certificate error. Frames without a clock battery boot with an old date
        // after a power cut, so every certificate looks invalid until network time arrives. Treat
        // it as a failed load and retry the saved page until the clock is right.
        h.cancel();
        // Images and scripts report certificate errors here too. Android 6 doesn't trust every
        // CA, so one such image must not cover a working page; only the page itself counts.
        if (mainUrl != null && !mainUrl.equals(error.getUrl())) {
          Log.w(TAG, "Certificate error " + error.getPrimaryError() + " on a subresource; blocked");
          return;
        }
        Log.w(TAG, "Certificate error " + error.getPrimaryError() + ", retrying in " + RETRY_MS + " ms");
        pageFailed = true;
        showOffline();
        if (error.hasError(SslError.SSL_NOTYETVALID) || error.hasError(SslError.SSL_EXPIRED)
            || error.hasError(SslError.SSL_DATE_INVALID)) {
          offlineTitle.setText("Setting the clock\u2026");
          offlineText.setText("The frame's date is wrong after a power cut. It reloads once the time is set.");
        }
        retryUrl = error.getUrl() != null ? error.getUrl() : savedUrl();
        handler.removeCallbacks(retry);
        handler.removeCallbacks(stall);
        retryPending = true;
        handler.postDelayed(retry, RETRY_MS);
      }
    });
    FrameLayout root = new FrameLayout(this);
    root.addView(web);
    root.addView(buildOffline());
    setContentView(root);

    String url = urlFrom(config);
    load(url != null ? url : savedUrl());
    applyCrashExtra(config);
    @SuppressWarnings("deprecation")
    IntentFilter connectivity = new IntentFilter(ConnectivityManager.CONNECTIVITY_ACTION);
    connectivity.addAction(Intent.ACTION_TIME_CHANGED); // network time arrived after a power cut
    registerReceiver(networkChange, connectivity);
  }

  @Override
  protected void onResume() {
    super.onResume();
    resumed = true;
    NavigationService.setDashboardVisible(true);
    flushPresence();
  }

  @Override
  protected void onPause() {
    resumed = false;
    cancelExit();
    NavigationService.setDashboardVisible(false);
    super.onPause();
  }

  /**
   * Hands ConfigActivity's configuration to the next onCreate or onNewIntent of this activity, in
   * this process. ConfigActivity then brings the dashboard to the front. Never called with
   * anything from MainActivity's own intents.
   */
  static synchronized void deliverConfig(Intent allowed) {
    pendingConfig = allowed;
  }

  /** The configuration to apply now: ConfigActivity's if one is waiting, else a recreate's. */
  private static synchronized Intent takeConfig() {
    Intent c = pendingConfig != null ? pendingConfig : carriedConfig;
    pendingConfig = null;
    carriedConfig = null;
    return c;
  }

  /** recreate(), carrying the last configuration without its one-shot extras, which mustn't run again. */
  private void recreateWithConfig() {
    if (config != null) {
      for (String key : ConfigPolicy.ONE_SHOT) config.removeExtra(key);
    }
    synchronized (MainActivity.class) {
      carriedConfig = config;
    }
    recreate();
  }

  /**
   * The intent itself is never read: any app can start this activity. A configuration waiting from
   * ConfigActivity is applied; with none (Home, the launcher, the Dashboard button), debugging
   * turns off and nothing else changes.
   */
  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    config = takeConfig();
    applyDebugFlag(config);
    applyHomeFlag(config);
    applyDarkExtras(config);
    applyPirExtras(config);
    pir.start();
    String url = urlFrom(config);
    if (url != null) loadNow(url);
    applyCrashExtra(config);
  }

  /** Loads a URL now, in place of any queued retry. */
  private void loadNow(String url) {
    handler.removeCallbacks(retry);
    handler.removeCallbacks(stall);
    retryPending = false;
    retryUrl = url;
    load(url);
  }

  /**
   * Debug only (from ConfigActivity): --ez test_crash_renderer true loads chrome://crash, which
   * kills the renderer.
   */
  private void applyCrashExtra(Intent intent) {
    if (intent == null || web == null || !intent.getBooleanExtra("test_crash_renderer", false)) return;
    intent.removeExtra("test_crash_renderer");
    Log.w(TAG, "test_crash_renderer: loading chrome://crash");
    web.loadUrl("chrome://crash");
  }

  /**
   * From ConfigActivity's configuration: a "url" extra is saved for later launches; a -d URL is
   * shown, not saved. Both must pass BridgePolicy.kioskUrl: never javascript: (it would run in the
   * display origin, with the device cookie and the bridge), file:, content:, data: or intent:, and
   * plain http only to 127.0.0.1 (the bridge trusts the saved origin, and on the Wi-Fi anyone can
   * answer for an http one; the network security config blocks it anyway).
   */
  private String urlFrom(Intent intent) {
    if (intent == null) return null;
    String saved = intent.getStringExtra(PREF_URL);
    if (saved == null) {
      String data = intent.getDataString();
      if (data == null || BridgePolicy.kioskUrl(data)) return data;
      Log.w(TAG, "Ignoring a -d link (only https, or http to 127.0.0.1, loads)");
      return null;
    }
    if (!BridgePolicy.kioskUrl(saved)) {
      Log.w(TAG, "Ignoring kiosk URL (only https, or http to 127.0.0.1, is saved)");
      return null;
    }
    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(PREF_URL, saved).apply();
    // Scheme and port only: the host is household data, and the path or query can hold a token.
    Log.i(TAG, "Saved kiosk URL: " + BridgePolicy.originForLog(saved));
    return saved;
  }

  // Some WebViews report the page's certificate error before onPageStarted, so remember the
  // page here too.
  private void load(String url) {
    mainUrl = url;
    if (web == null) return; // renderer is down; the pending recreate loads the saved page
    web.loadUrl(url);
  }

  private String savedUrl() {
    return getSharedPreferences(PREFS, MODE_PRIVATE).getString(PREF_URL, DEFAULT_URL);
  }

  /**
   * Answers http://127.0.0.1:8765/<path> from assets/site/<path> (bundled by build.sh from
   * KIOSK_SITE). Any other URL returns null and goes to the network as usual. Nothing listens on
   * the port; only this WebView sees these responses. Paths ending in / get index.html.
   */
  private WebResourceResponse localAsset(Uri u) {
    if (u == null || !"http".equalsIgnoreCase(u.getScheme()) || !LOCAL_HOST.equals(u.getHost())
        || u.getPort() != LOCAL_PORT) return null;
    String path = u.getPath();
    if (path == null || path.isEmpty()) path = "/";
    if (path.endsWith("/")) path += "index.html";
    Map<String, String> headers = new HashMap<>();
    headers.put("Cache-Control", "no-cache");
    if (path.contains("..") || path.contains("//")) {
      return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, null);
    }
    try {
      InputStream in = getAssets().open(LOCAL_ASSETS + path);
      return new WebResourceResponse(mimeFor(path), "utf-8", 200, "OK", headers, in);
    } catch (IOException e) {
      Log.w(TAG, "No bundled file for " + path);
      return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, null);
    }
  }

  static String mimeFor(String path) {
    String p = path.toLowerCase(Locale.ROOT);
    if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
    if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
    if (p.endsWith(".css")) return "text/css";
    if (p.endsWith(".json")) return "application/json";
    if (p.endsWith(".svg")) return "image/svg+xml";
    if (p.endsWith(".png")) return "image/png";
    if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
    if (p.endsWith(".webp")) return "image/webp";
    if (p.endsWith(".gif")) return "image/gif";
    if (p.endsWith(".woff2")) return "font/woff2";
    if (p.endsWith(".txt")) return "text/plain";
    return "application/octet-stream";
  }

  private int dp(float v) {
    return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
  }

  private View buildOffline() {
    offline = new LinearLayout(this);
    offline.setOrientation(LinearLayout.VERTICAL);
    offline.setGravity(Gravity.CENTER);
    offline.setBackgroundColor(Color.rgb(17, 17, 17));
    offline.setVisibility(View.GONE);
    offline.setClickable(true); // keep taps off the error page underneath

    offlineTitle = new TextView(this);
    offlineTitle.setTextColor(Color.WHITE);
    offlineTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
    offlineTitle.setGravity(Gravity.CENTER);
    offline.addView(offlineTitle);

    offlineText = new TextView(this);
    offlineText.setTextColor(Color.rgb(170, 170, 170));
    offlineText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
    offlineText.setGravity(Gravity.CENTER);
    offlineText.setPadding(dp(24), dp(12), dp(24), dp(28));
    offline.addView(offlineText);

    Button wifi = new Button(this);
    wifi.setText("Open Wi-Fi settings");
    wifi.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
    wifi.setPadding(dp(32), dp(16), dp(32), dp(16));
    wifi.setOnClickListener(v -> openWifiSettings());
    offline.addView(wifi, new LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
    return offline;
  }

  private boolean wifiConnected() {
    ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
    @SuppressWarnings("deprecation")
    NetworkInfo n = cm != null ? cm.getNetworkInfo(ConnectivityManager.TYPE_WIFI) : null;
    return n != null && n.isConnected();
  }

  private void showOffline() {
    if (wifiConnected()) {
      offlineTitle.setText("Can't reach the dashboard");
      offlineText.setText("Wi-Fi is connected. Retrying every few seconds.");
    } else {
      offlineTitle.setText("Connect to Wi-Fi?");
      offlineText.setText("The frame isn't on Wi-Fi. The dashboard comes back by itself once it is.");
    }
    offline.setVisibility(View.VISIBLE);
  }

  private void openWifiSettings() {
    try {
      startActivity(new Intent(Settings.ACTION_WIFI_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    } catch (Exception e) {
      Log.w(TAG, "No Wi-Fi settings screen, opening Settings", e);
      openSettings();
    }
  }

  /**
   * Settings in its own task, so the Home task keeps the dashboard on top and the Dashboard button
   * can return to it (frame notes, Step 7).
   */
  private void openSettings() {
    startActivity(new Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
  }

  /**
   * The intent that brings the dashboard back after a crash or from the Dashboard button: the
   * package's own Home activity (the .Home alias), in a new task only if none exists. An explicit
   * MainActivity start with NEW_TASK would make a second task beside the Home task (Android 8.1
   * doesn't reuse a Home task for a non-Home launch): two WebViews, doubled polls. Falls back to
   * the explicit start only while .Home doesn't resolve (the alias is off).
   */
  static Intent dashboardIntent(Context ctx) {
    Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        .setPackage(ctx.getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    try {
      if (home.resolveActivity(ctx.getPackageManager()) != null) return home;
    } catch (RuntimeException e) {
      Log.w(TAG, "Could not resolve the Home alias; starting MainActivity directly", e);
    }
    return new Intent(ctx, MainActivity.class).setAction(Intent.ACTION_MAIN)
        .addCategory(Intent.CATEGORY_LAUNCHER)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
  }

  /**
   * Some frames (PF1007L) run a vendor BackgroundManagerService that drops the navigation service
   * after the kiosk is updated or force-stopped, leaving no way back from Settings. If the owner
   * opted in by granting WRITE_SECURE_SETTINGS, put the service back on the enabled list:
   *   adb shell pm grant app.homeboard.kiosk android.permission.WRITE_SECURE_SETTINGS
   * Android 6 also leaves the service listed but unbound after the kiosk's process is killed (the
   * Denver PFF-1015's low-RAM mode kills it on every app switch), so rebind it if it isn't running.
   */
  private void keepNavigationEnabled() {
    if (checkSelfPermission("android.permission.WRITE_SECURE_SETTINGS") != PackageManager.PERMISSION_GRANTED) return;
    String cur = Settings.Secure.getString(getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
    String others = withoutNavigation(cur);
    if (!isNavigationListed(cur)) {
      setNavigationServices(others.isEmpty() ? navigationService() : others + ":" + navigationService());
      Log.i(TAG, "Re-enabled navigation service");
      return;
    }
    // Some firmware keeps the selected service but resets only the master switch at boot.
    int enabled = Settings.Secure.getInt(getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, 0);
    if (enabled != 1) {
      setAccessibilityEnabled();
      return;
    }
    handler.postDelayed(() -> {
      if (NavigationService.isConnected()) return;
      // Writing the same list doesn't notify Android, so take the service off and put it back.
      setNavigationServices(others);
      rebindHandler.postDelayed(() -> setNavigationServices(cur), NAV_REBIND_MS);
      Log.i(TAG, "Navigation service listed but not running, rebinding");
    }, NAV_CHECK_MS);
  }

  private String navigationService() {
    return getPackageName() + "/" + NavigationService.class.getName();
  }

  private boolean isNavigationEntry(String entry) {
    return new ComponentName(this, NavigationService.class).equals(ComponentName.unflattenFromString(entry));
  }

  private boolean isNavigationListed(String services) {
    if (services == null) return false;
    for (String entry : services.split(":")) {
      if (isNavigationEntry(entry)) return true;
    }
    return false;
  }

  /** The enabled services list without the navigation service. */
  private String withoutNavigation(String services) {
    if (services == null) return "";
    StringBuilder rest = new StringBuilder();
    for (String entry : services.split(":")) {
      if (entry.isEmpty() || isNavigationEntry(entry)) continue;
      if (rest.length() > 0) rest.append(':');
      rest.append(entry);
    }
    return rest.toString();
  }

  private void setNavigationServices(String services) {
    try {
      Settings.Secure.putString(getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, services);
      if (Settings.Secure.getInt(getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, 0) != 1) {
        Settings.Secure.putString(getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, "1");
      }
    } catch (SecurityException e) {
      Log.w(TAG, "Could not update navigation service", e);
    }
  }

  /** Master switch only: a correct services list is left untouched. */
  private void setAccessibilityEnabled() {
    try {
      Settings.Secure.putString(getContentResolver(), Settings.Secure.ACCESSIBILITY_ENABLED, "1");
    } catch (SecurityException e) {
      Log.w(TAG, "Could not update accessibility master switch", e);
    }
  }

  private void openLauncher() {
    Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
    for (ResolveInfo info : getPackageManager().queryIntentActivities(home, 0)) {
      String pkg = info.activityInfo.packageName;
      if (pkg.equals(getPackageName()) || pkg.equals("com.android.settings")) continue;
      // Its own task too, so the Dashboard button doesn't bring back a Home task with it on top.
      startActivity(new Intent(home).setComponent(new ComponentName(pkg, info.activityInfo.name))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
      return;
    }
    openSettings();
  }

  @Override
  protected void onDestroy() {
    // Only this activity's window: a newer MainActivity may already have attached its own.
    Darkness.get(this).detachWindow(windowBrightness);
    if (controls != null) controls.dismiss();
    unregisterReceiver(networkChange);
    handler.removeCallbacksAndMessages(null);
    if (web != null) web.destroy();
    web = null;
    super.onDestroy();
  }

  /**
   * Remote debugging only when ConfigActivity asked for it; any normal launch (null: no
   * configuration waiting) turns it back off.
   */
  private void applyDebugFlag(Intent intent) {
    boolean debug = intent != null && intent.getBooleanExtra("debug", false);
    WebView.setWebContentsDebuggingEnabled(debug);
    Log.i(TAG, "WebView remote debugging " + (debug ? "ON" : "off"));
  }

  /**
   * Window brightness for the strategies that dim the page itself, and the last-resort wake when
   * every strategy fails; posts to the UI thread.
   */
  private final Darkness.WindowBrightness windowBrightness = new Darkness.WindowBrightness() {
    @Override
    public void set(final float brightness) {
      handler.post(new Runnable() {
        @Override
        public void run() {
          WindowManager.LayoutParams lp = getWindow().getAttributes();
          lp.screenBrightness = brightness;
          getWindow().setAttributes(lp);
        }
      });
    }
  };

  /**
   * Night-mode extras from ConfigActivity, saved when valid (an invalid one is logged and ignored):
   *   --es dark_order backlight-root,screen-sleep,min-brightness
   *   --es backlight_path /sys/class/backlight/backlight/brightness
   * Debug only: --ez rootprobe true logs "rootprobe=true|false"; --el test_godark_ms 120000
   * goes dark for that long (1000..86400000 ms); --ez remove_screen_admin true deactivates the
   * force-lock admin (see removeScreenAdmin).
   */
  private void applyDarkExtras(Intent intent) {
    if (intent == null) return;
    Darkness dark = Darkness.get(this);
    String order = intent.getStringExtra("dark_order");
    if (order != null) dark.saveOrder(order);
    String path = intent.getStringExtra("backlight_path");
    if (path != null) dark.saveBacklightPath(path);
    if (intent.getBooleanExtra("rootprobe", false)) dark.rootProbeAsync();
    if (intent.hasExtra("test_godark_ms")) {
      long ms = intent.getLongExtra("test_godark_ms", -1);
      if (DarkPolicy.validTestGodarkMs(ms)) dark.goDarkForAsync(ms);
      else Log.w(TAG, "Ignoring test_godark_ms outside 1000..86400000");
    }
    if (intent.getBooleanExtra("remove_screen_admin", false)) removeScreenAdmin();
  }

  /**
   * The way back from activating ScreenAdmin over ADB: Android 8.1 refuses dpm remove-active-admin
   * for an admin that isn't a test admin, but an app may remove its own. Logs the result.
   */
  private void removeScreenAdmin() {
    final DevicePolicyManager dpm = (DevicePolicyManager) getSystemService(DEVICE_POLICY_SERVICE);
    final ComponentName admin = new ComponentName(this, ScreenAdmin.class);
    if (dpm == null || !dpm.isAdminActive(admin)) {
      Log.i(TAG, "remove_screen_admin: the screen admin isn't active");
      return;
    }
    try {
      dpm.removeActiveAdmin(admin);
    } catch (SecurityException e) {
      Log.w(TAG, "remove_screen_admin: refused", e);
      return;
    }
    Log.i(TAG, "remove_screen_admin: removal requested");
    // Android removes it once its disable broadcast is handled, so check a moment later.
    handler.postDelayed(() -> Log.i(TAG, "remove_screen_admin: active=" + dpm.isAdminActive(admin)), 2000);
  }

  /**
   * Presence extras from ConfigActivity, saved when valid (an invalid one is logged and ignored):
   *   --es pir_kind key|getevent|sysfs|none   --es pir_path <path>   --ei pir_keycode <n>
   * Only touch presence runs in v1; any other kind is saved and reports none.
   */
  private void applyPirExtras(Intent intent) {
    if (intent == null) return;
    Integer code = intent.hasExtra("pir_keycode") ? Integer.valueOf(intent.getIntExtra("pir_keycode", -1)) : null;
    pir.saveExtras(intent.getStringExtra("pir_kind"), intent.getStringExtra("pir_path"), code);
  }

  /**
   * A person is here (a touch down). Waking a dark panel ignores the debounce; only the page event
   * is debounced, on the monotonic clock. The event goes now if resumed, else the latest one waits
   * for onResume. UI thread only.
   */
  private void presence(boolean dark) {
    if (dark) Darkness.get(this).wakeOnPresenceAsync();
    if (!presenceDebounce.shouldEmit(SystemClock.elapsedRealtime())) return;
    long at = System.currentTimeMillis();
    Log.i(TAG, "presence at=" + at + " dark=" + dark);
    pendingPresenceAt = at;
    if (resumed) flushPresence();
  }

  private void flushPresence() {
    long at = pendingPresenceAt;
    if (at == 0 || web == null) return;
    pendingPresenceAt = 0;
    // `at` is a long we made; nothing from outside goes into the script. Runs on WebView 106.
    web.evaluateJavascript("window.dispatchEvent(new CustomEvent('homeboard:presence',{detail:{at:"
        + at + "}}))", null);
  }

  /** Turns the Home alias on or off. The shell can't enable a component of a release app. */
  private void applyHomeFlag(Intent intent) {
    if (intent == null || !intent.hasExtra("home")) return;
    boolean home = intent.getBooleanExtra("home", false);
    getPackageManager().setComponentEnabledSetting(new ComponentName(this, getPackageName() + ".Home"),
        home ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
        PackageManager.DONT_KILL_APP);
    Log.i(TAG, "Home alias " + (home ? "on" : "off"));
  }

  /**
   * Every touch is presence, and every touch is watched for the two-finger exit hold. A touch that
   * starts on a dark panel wakes it and never reaches the page (a blind tap must not press
   * anything), through its UP or CANCEL. Every other touch goes to the page, after a stale-touch
   * reset.
   */
  @Override
  public boolean dispatchTouchEvent(MotionEvent e) {
    int action = e.getActionMasked();
    if (action == MotionEvent.ACTION_DOWN) {
      boolean dark = Darkness.get(this).isDark();
      consumingDarkTouch = dark;
      presence(dark);
    }
    if (consumingDarkTouch) {
      // Ruling AW: a second finger hands the sequence to the exit hold, so the controls stay
      // reachable at night (and if a wake keeps failing). The page still gets none of it: it never
      // saw this touch's DOWN, so it needs no synthesized one.
      trackExitHold(e, action);
      if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) consumingDarkTouch = false;
      return true;
    }
    if (action == MotionEvent.ACTION_DOWN) {
      // Android sends DOWN only when every earlier finger has lifted. If the page still holds a
      // touch from before (see cancelPageTouches), clear it first so this tap is not read as a
      // second finger. With no stale touch the cancel is a no-op.
      cancelPageTouches();
    }
    trackExitHold(e, action);
    return super.dispatchTouchEvent(e);
  }

  /** The two-finger exit hold: two fingers held still for EXIT_HOLD_MS open the controls. */
  private void trackExitHold(MotionEvent e, int action) {
    switch (action) {
      case MotionEvent.ACTION_POINTER_DOWN:
        if (e.getPointerCount() == 2) {
          for (int i = 0; i < 2; i++) {
            exitIds[i] = e.getPointerId(i);
            exitX[i] = e.getX(i);
            exitY[i] = e.getY(i);
          }
          exitArmed = true;
          handler.removeCallbacks(showControls);
          handler.postDelayed(showControls, EXIT_HOLD_MS);
        } else {
          cancelExit(); // 3+ fingers
        }
        break;
      case MotionEvent.ACTION_MOVE:
        if (exitArmed) {
          for (int i = 0; i < 2; i++) {
            int idx = e.findPointerIndex(exitIds[i]);
            if (idx < 0 || Math.hypot(e.getX(idx) - exitX[i], e.getY(idx) - exitY[i]) > EXIT_SLOP_PX) {
              cancelExit();
              break;
            }
          }
        }
        break;
      case MotionEvent.ACTION_POINTER_UP:
      case MotionEvent.ACTION_UP:
      case MotionEvent.ACTION_CANCEL:
        cancelExit();
        break;
      default:
        break;
    }
  }

  private void cancelExit() {
    if (!exitArmed) return;
    exitArmed = false;
    handler.removeCallbacks(showControls);
  }

  /**
   * Ends any touch the page thinks is still down. On a PF1007L (2026-10-16) the WebView sometimes
   * kept one touch "down" for good after the two-finger controls opened (not every time), while
   * Android reported no touch at all. Every later tap then arrived as a second finger and the page
   * ignored it (no pointerdown). A cancel resets the page's touch state; with no touch active it
   * does nothing.
   */
  private void cancelPageTouches() {
    if (web == null) return;
    // The stuck touch was pointer id 1 (the second finger of the hold), so a single-pointer cancel
    // (id 0) left it in place. Name every id the panel can use; the page ignores ids it isn't holding.
    MotionEvent.PointerProperties[] props = new MotionEvent.PointerProperties[CANCEL_POINTER_IDS];
    MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[CANCEL_POINTER_IDS];
    for (int i = 0; i < CANCEL_POINTER_IDS; i++) {
      props[i] = new MotionEvent.PointerProperties();
      props[i].id = i;
      props[i].toolType = MotionEvent.TOOL_TYPE_FINGER;
      coords[i] = new MotionEvent.PointerCoords();
    }
    long now = SystemClock.uptimeMillis();
    MotionEvent cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, CANCEL_POINTER_IDS,
        props, coords, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
    web.dispatchTouchEvent(cancel);
    cancel.recycle();
  }

  @Override
  public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (hasFocus) hideSystemUi();
    else cancelPageTouches(); // a dialog or another app took over mid-touch
  }

  private void hideSystemUi() {
    getWindow().getDecorView().setSystemUiVisibility(
        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
  }

  @Override
  public void onBackPressed() {
    if (web != null && web.canGoBack()) web.goBack();
  }
}
