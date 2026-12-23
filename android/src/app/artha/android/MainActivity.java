package app.artha.android;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.ClipDrawable;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.provider.Telephony;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebBackForwardList;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import java.io.IOException;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Hosts the Artha web app in a WebView and implements the native side of the ArthaAndroid bridge. */
public class MainActivity extends Activity {
  /** Notification taps carry a hash route here, e.g. "#/transactions". */
  static final String EXTRA_OPEN = "open";
  static final String ACTION_OPEN = "app.artha.android.action.OPEN";
  /**
   * Optional page of the site for EXTRA_OPEN, from reminder notifications: only {@link #PAGE_HEALTH}
   * ("health" = SITE_URL/health/, the Artha Health app) is accepted; anything else is ignored.
   */
  static final String EXTRA_PAGE = "page";
  static final String PAGE_HEALTH = "health";
  /** Reminder taps use their own action, so their PendingIntents never replace capture ones. */
  static final String ACTION_OPEN_HEALTH = "app.artha.android.action.OPEN_HEALTH";
  /** Where content shared from other apps lands in the web app (Deals). */
  static final String DEALS_ROUTE = "#/deals?shared=1";
  /** "Artha Jobs" in the share sheet: the same activity through this manifest alias, on SITE_URL/jobs/. */
  static final String SHARE_TO_JOBS = "ShareToJobs";
  static final String PAGE_JOBS = "jobs";
  static final String JOBS_ROUTE = "#/jobs?shared=1";
  /** Files the page may save to Downloads. */
  private static final int MAX_SAVE_BYTES = 8 * 1024 * 1024;
  /** Health Connect's framework API (android.health.connect) exists from Android 14. */
  static final int HEALTH_MIN_SDK = 34;

  /**
   * Third-party hosts (and their subdomains) that load INSIDE the WebView instead of the external
   * browser: the stock-broker login round trips started by the web app. Extend this list as needed.
   * window.ArthaAndroid is removed before any of these pages loads, and every bridge call also
   * re-checks that the top-level page is https://SITE_HOST.
   */
  static final String[] ALLOWED_INAPP_HOSTS = {
    "kite.zerodha.com", "kite.trade", "zerodha.com",
    "api.upstox.com", "login.upstox.com", "upstox.com",
    "api-t1.fyers.in", "api.fyers.in", "login.fyers.in", "fyers.in",
    "smartapi.angelbroking.com", "smartapi.angelone.in", "angelone.in", "angelbroking.com",
    "dhan.co", "web.dhan.co", "auth.dhan.co",
  };

  private static final String[] SMS_PERMISSIONS = {
    Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS
  };
  private static final int REQUEST_FILES = 41;
  private static final int REQUEST_PERMISSIONS = 42;
  private static final int REQUEST_HEALTH = 43;
  /** A health permission result this fast means no dialog was shown (Health Connect stopped asking). */
  private static final long HEALTH_AUTO_DENY_MS = 600L;
  private static final int HISTORY_MAX_ROWS = 2000;
  private static final long BRIDGE_CHECK_TIMEOUT_MS = 1500L;
  private static final String STATE_URL = "artha.url";
  /** Health Connect reads run one at a time. */
  private static final Object HEALTH_READ_LOCK = new Object();
  /** The live activity, for reminder actions tapped while the app is open. */
  private static volatile WeakReference<MainActivity> live = new WeakReference<>(null);

  private static final int SURFACE = 0xFFF6F5F1;
  private static final int BRAND = 0xFF0E5A4A;
  private static final int INK = 0xFF1B2A26;
  private static final int MUTED = 0xFF5F6B67;
  private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
  private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;

  private final Handler ui = new Handler(Looper.getMainLooper());
  private Bridge bridge;

  private FrameLayout root;
  private WebView webView;
  private ProgressBar progress;
  private View errorView;
  private TextView errorTitle;

  /** Whether window.ArthaAndroid will be injected into the next document (UI thread only). */
  private boolean bridgeInstalled;
  /** Last top-level URL seen by the navigation callbacks; read from bridge threads. */
  private volatile String currentUrl;
  private String failedUrl;
  private boolean mainFrameFailed;
  private ValueCallback<Uri[]> fileCallback;
  private boolean permissionRequestInFlight;
  private boolean awaitingSettingsReturn;
  private String lastPermissionState = "";
  /** Visible (started): Health Connect allows reads only from apps in the foreground. Read from bridge threads. */
  private volatile boolean visible;
  private boolean healthRequestInFlight;
  private long healthRequestStartedAt;
  private boolean awaitingHealthReturn;
  /** Health Connect's settings actually came to the front (we were stopped) since it was opened. */
  private boolean leftForHealthSettings;
  private boolean awaitingListenerReturn;
  private String lastHealthState = "";

  // ------------------------------------------------------------------------------ lifecycle --

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    live = new WeakReference<>(this);
    Notifier.ensureChannels(this);
    bridge = new Bridge(this);

    root = new FrameLayout(this);
    root.setBackgroundColor(SURFACE);
    webView = createWebView();
    progress = createProgressBar();
    errorView = createErrorView();
    root.addView(webView, new FrameLayout.LayoutParams(MATCH, MATCH));
    root.addView(progress, new FrameLayout.LayoutParams(MATCH, dp(3), Gravity.TOP));
    root.addView(errorView, new FrameLayout.LayoutParams(MATCH, MATCH));
    setContentView(root);
    applyWindowInsets(root);

    String page = pageFrom(getIntent());
    String route = routeFrom(getIntent());
    String saved = savedInstanceState == null ? null : savedInstanceState.getString(STATE_URL);
    // Recents relaunches the task with its original intent: restore where the user was instead.
    boolean replay = (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
    if (savedInstanceState == null && isNewShare(getIntent()) && receiveShare(getIntent(), false)) {
      // Opened from the share sheet: go straight to Deals, or to Artha Jobs when that was picked.
      navigate(isJobsShare(getIntent()) ? pageUrl(PAGE_JOBS, JOBS_ROUTE) : startUrl(DEALS_ROUTE));
    } else if (replay && isSiteHttpsUrl(saved)) {
      navigate(saved);
    } else if (page != null) {
      navigate(pageUrl(page, route)); // a reminder notification: the Health app
    } else {
      navigate(route == null && isSiteHttpsUrl(saved) ? saved : startUrl(route));
    }
    lastPermissionState = permissionState();
    lastHealthState = healthStateKey();
    try {
      Reminders.scheduleNext(this); // re-arm reminders (alarms are dropped when the app is force-stopped)
    } catch (RuntimeException ignored) {
      // the next boot or alarm re-arms them
    }
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    if (ShareInbox.isShareIntent(intent)) {
      if (isNewShare(intent)) receiveShare(intent, true);
      return;
    }
    String page = pageFrom(intent);
    String route = routeFrom(intent);
    if (webView == null) return;
    if (page != null) {
      openPageRoute(page, route);
      return;
    }
    if (route == null) return;
    openRoute(route);
  }

  @Override
  protected void onStart() {
    super.onStart();
    visible = true;
  }

  @Override
  protected void onStop() {
    visible = false;
    if (awaitingHealthReturn) leftForHealthSettings = true;
    super.onStop();
  }

  @Override
  protected void onResume() {
    super.onResume();
    if (webView != null) webView.onResume();
    Forwarder.flushInBackground(this);
    DoseSync.flushInBackground(this);
    // Coming back from system settings (or permissions changed meanwhile): tell the page.
    if (awaitingSettingsReturn || !permissionState().equals(lastPermissionState)) {
      awaitingSettingsReturn = false;
      emitPermission();
    }
    if (awaitingListenerReturn) {
      awaitingListenerReturn = false;
      LinkedInListener.apply(this);
      emitLinkedIn();
    }
    boolean backFromHealthSettings = awaitingHealthReturn && leftForHealthSettings;
    if (backFromHealthSettings || !healthStateKey().equals(lastHealthState)) {
      if (backFromHealthSettings) {
        awaitingHealthReturn = false;
        leftForHealthSettings = false;
      }
      emitHealthPermission();
    }
  }

  @Override
  protected void onPause() {
    if (webView != null) webView.onPause();
    super.onPause();
  }

  @Override
  protected void onSaveInstanceState(Bundle outState) {
    super.onSaveInstanceState(outState);
    String url = webView == null ? null : webView.getUrl();
    if (isSiteHttpsUrl(url)) outState.putString(STATE_URL, url);
  }

  @Override
  protected void onDestroy() {
    if (live.get() == this) live = new WeakReference<>(null);
    if (isFinishing()) ShareInbox.clear(); // a share nobody collected is dropped with the app
    if (fileCallback != null) {
      fileCallback.onReceiveValue(null);
      fileCallback = null;
    }
    if (webView != null) {
      root.removeView(webView);
      webView.destroy();
      webView = null;
    }
    super.onDestroy();
  }

  @Override
  @SuppressWarnings("deprecation") // targetSdk 35 still delivers onBackPressed (no predictive-back opt-in)
  public void onBackPressed() {
    if (webView == null) {
      finish();
      return;
    }
    WebBackForwardList history = webView.copyBackForwardList();
    int current = history.getCurrentIndex();
    boolean onSite = current >= 0 && isSiteHttpsUrl(history.getItemAtIndex(current).getUrl());
    for (int i = current - 1; i >= 0; i--) {
      String url = history.getItemAtIndex(i).getUrl();
      // From the site, skip back over finished broker-login pages; inside a broker flow, step back.
      if (isSiteHttpsUrl(url) || (!onSite && isAllowedInAppHttpsUrl(url))) {
        errorView.setVisibility(View.GONE);
        prepareBridgeFor(url);
        webView.goBackOrForward(i - current);
        return;
      }
    }
    finish();
  }

  // ------------------------------------------------------------------------------- WebView --

  private WebView createWebView() {
    WebView w = new WebView(this);
    w.setBackgroundColor(SURFACE);
    WebSettings s = w.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true); // Supabase keeps the session in localStorage
    s.setSupportMultipleWindows(false);
    s.setJavaScriptCanOpenWindowsAutomatically(false);
    s.setAllowFileAccess(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    s.setGeolocationEnabled(false);
    s.setUserAgentString(s.getUserAgentString() + " ArthaAndroid/" + Config.VERSION_NAME);
    w.setWebViewClient(new Client());
    w.setWebChromeClient(new Chrome());
    w.setDownloadListener(this::onDownload);
    bridgeInstalled = false; // added per navigation by prepareBridgeFor()
    return w;
  }

  /** Loads a site URL (or an allowed in-app URL); anything else falls back to the start page. */
  private void navigate(String url) {
    if (webView == null) return;
    if (!isSiteHttpsUrl(url) && !isAllowedInAppHttpsUrl(url)) url = startUrl(null);
    errorView.setVisibility(View.GONE);
    prepareBridgeFor(url);
    webView.loadUrl(url);
  }

  /**
   * Shows a hash route such as "#/deals": in place when the web app's own page is showing,
   * otherwise (error screen, broker page, or another page of the site such as /trade/) by loading
   * SITE_URL + route.
   */
  private void openRoute(String route) {
    if (webView == null) return;
    if (errorView.getVisibility() != View.VISIBLE && isAppPage(webView.getUrl())) {
      webView.evaluateJavascript("location.hash=" + JSONObject.quote(route) + ";", null);
    } else {
      navigate(startUrl(route));
    }
  }

  /**
   * Shows a hash route of another page of the site, e.g. "#/meds" of the Health app (SITE_URL/health/):
   * in place when that page is showing, otherwise by loading it. A null route just shows the page.
   */
  private void openPageRoute(String page, String route) {
    if (webView == null) return;
    if (errorView.getVisibility() != View.VISIBLE && isPage(webView.getUrl(), page)) {
      if (route != null) webView.evaluateJavascript("location.hash=" + JSONObject.quote(route) + ";", null);
    } else {
      navigate(pageUrl(page, route));
    }
  }

  /**
   * Adds window.ArthaAndroid for the next document when it is on the site, removes it when the
   * next document is anything else (WebView applies the change on the next page load).
   */
  private void prepareBridgeFor(String url) {
    if (webView == null) return;
    boolean site = isSiteHttpsUrl(url);
    if (site && !bridgeInstalled) {
      webView.addJavascriptInterface(bridge, Bridge.NAME);
      bridgeInstalled = true;
    } else if (!site && bridgeInstalled) {
      webView.removeJavascriptInterface(Bridge.NAME);
      bridgeInstalled = false;
    }
    if (site) currentUrl = url;
  }

  /**
   * Safety net for navigations that bypass shouldOverrideUrlLoading (e.g. history.back() from page
   * script): a third-party page must never keep the bridge, and the site must always have it.
   */
  private void enforceBridgePolicy(String url) {
    if (isSiteHttpsUrl(url) == bridgeInstalled) return;
    prepareBridgeFor(url);
    ui.post(() -> {
      if (webView != null) webView.reload();
    });
  }

  /**
   * True only when the WebView's current top-level page is https://SITE_HOST. Called from the
   * JavaBridge thread: the committed URL is read on the UI thread (fails closed on timeout).
   */
  boolean isTrustedPage() {
    if (!isSiteHttpsUrl(currentUrl)) return false;
    if (Looper.myLooper() == Looper.getMainLooper()) return isSiteHttpsUrl(committedUrl());
    FutureTask<String> task = new FutureTask<>(this::committedUrl);
    ui.post(task);
    try {
      return isSiteHttpsUrl(task.get(BRIDGE_CHECK_TIMEOUT_MS, TimeUnit.MILLISECONDS));
    } catch (Exception e) {
      task.cancel(false);
      return false;
    }
  }

  /** Runs a bridge action on the UI thread after re-checking the page there. */
  void onUiIfTrusted(Runnable action) {
    ui.post(() -> {
      if (isFinishing() || isDestroyed() || !isSiteHttpsUrl(committedUrl())) return;
      action.run();
    });
  }

  private String committedUrl() {
    WebView w = webView;
    return w == null ? null : w.getUrl();
  }

  private void recreateWebView() {
    if (webView != null) {
      root.removeView(webView);
      webView.destroy();
    }
    webView = createWebView();
    root.addView(webView, 0, new FrameLayout.LayoutParams(MATCH, MATCH));
    navigate(startUrl(null));
  }

  private final class Client extends WebViewClient {
    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
      return route(request.getUrl(), request.isForMainFrame());
    }

    @Override
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
      currentUrl = url;
      mainFrameFailed = false;
      enforceBridgePolicy(url);
      progress.setProgress(5);
      progress.setVisibility(View.VISIBLE);
    }

    @Override
    public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
      currentUrl = url;
    }

    @Override
    public void onPageFinished(WebView view, String url) {
      String committed = view.getUrl();
      if (committed != null) currentUrl = committed;
      progress.setVisibility(View.GONE);
      if (!mainFrameFailed) errorView.setVisibility(View.GONE);
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
      if (!request.isForMainFrame()) return;
      mainFrameFailed = true;
      failedUrl = request.getUrl().toString();
      showError();
    }

    @Override
    public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
      handler.cancel(); // never proceed past a certificate error
      String url = error.getUrl();
      if (isSiteHttpsUrl(url) || isAllowedInAppHttpsUrl(url)) {
        mainFrameFailed = true;
        failedUrl = url;
        showError();
      }
    }

    @Override
    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
      recreateWebView(); // renderer crashed or was reclaimed: replace the WebView instead of crashing
      return true;
    }
  }

  private final class Chrome extends WebChromeClient {
    @Override
    public void onProgressChanged(WebView view, int newProgress) {
      progress.setProgress(Math.max(5, newProgress));
      boolean done = newProgress >= 100 || errorView.getVisibility() == View.VISIBLE;
      progress.setVisibility(done ? View.GONE : View.VISIBLE);
    }

    @Override
    public boolean onShowFileChooser(
        WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
      if (fileCallback != null) fileCallback.onReceiveValue(null);
      fileCallback = callback;
      Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
      pick.addCategory(Intent.CATEGORY_OPENABLE);
      // CSV / XML / JSON files come with inconsistent MIME types on Android; the web app validates.
      pick.setType("*/*");
      if (params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
        pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
      }
      try {
        startActivityForResult(pick, REQUEST_FILES);
        return true;
      } catch (ActivityNotFoundException e) {
        fileCallback = null;
        toast(R.string.no_file_picker);
        return false;
      }
    }
  }

  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    if (requestCode != REQUEST_FILES) {
      super.onActivityResult(requestCode, resultCode, data);
      return;
    }
    ValueCallback<Uri[]> callback = fileCallback;
    fileCallback = null;
    if (callback == null) return;
    Uri[] result = null;
    if (resultCode == RESULT_OK && data != null) {
      ClipData clip = data.getClipData();
      if (clip != null && clip.getItemCount() > 0) {
        ArrayList<Uri> uris = new ArrayList<>();
        for (int i = 0; i < clip.getItemCount(); i++) {
          Uri u = clip.getItemAt(i).getUri();
          if (u != null) uris.add(u);
        }
        if (!uris.isEmpty()) result = uris.toArray(new Uri[0]);
      } else if (data.getData() != null) {
        result = new Uri[] {data.getData()};
      }
    }
    callback.onReceiveValue(result);
  }

  // ---------------------------------------------------------------------------- navigation --

  /** shouldOverrideUrlLoading: true = we handled it (do not load in the WebView). */
  private boolean route(Uri uri, boolean mainFrame) {
    if (uri == null) return true;
    String scheme = lower(uri.getScheme());
    switch (scheme) {
      case "https":
      case "http":
        if (!mainFrame) return false; // sub-frames are governed by the site's CSP
        String host = uri.getHost();
        if (isSiteHost(host) || isAllowedInAppHost(host)) {
          if ("http".equals(scheme)) {
            navigate(uri.buildUpon().scheme("https").build().toString());
            return true;
          }
          prepareBridgeFor(uri.toString());
          return false;
        }
        openExternal(uri);
        return true;
      case "tel":
        startSafely(new Intent(Intent.ACTION_DIAL, uri));
        return true;
      case "mailto":
      case "sms":
      case "smsto":
        startSafely(new Intent(Intent.ACTION_SENDTO, uri));
        return true;
      case "intent":
        openIntentUri(uri.toString());
        return true;
      case "about":
      case "blob":
      case "data":
        return mainFrame; // fine inside frames, never as the app's top-level page
      case "javascript":
      case "file":
      case "content":
        return true; // blocked
      default:
        openExternal(uri); // upi:, whatsapp:, market: ... handled by other apps
        return true;
    }
  }

  private void openExternal(Uri uri) {
    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
    intent.addCategory(Intent.CATEGORY_BROWSABLE);
    startSafely(intent);
  }

  /** intent:// links: only BROWSABLE activities of other apps, never explicit components. */
  private void openIntentUri(String url) {
    Intent intent;
    try {
      intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME);
    } catch (Exception e) {
      return;
    }
    String fallback = intent.getStringExtra("browser_fallback_url");
    intent.addCategory(Intent.CATEGORY_BROWSABLE);
    intent.setComponent(null);
    intent.setSelector(null);
    intent.setFlags(0);
    if (!getPackageName().equals(intent.getPackage())) {
      try {
        startActivity(intent);
        return;
      } catch (ActivityNotFoundException | SecurityException e) {
        // fall back below
      }
    }
    if (fallback == null) return;
    Uri f = Uri.parse(fallback);
    String scheme = lower(f.getScheme());
    if (!"https".equals(scheme) && !"http".equals(scheme)) return;
    if (isSiteHost(f.getHost()) || isAllowedInAppHost(f.getHost())) {
      navigate(f.buildUpon().scheme("https").build().toString());
    } else {
      openExternal(f);
    }
  }

  private void startSafely(Intent intent) {
    try {
      startActivity(intent);
    } catch (ActivityNotFoundException | SecurityException e) {
      toast(R.string.open_failed);
    }
  }

  private void onDownload(
      String url, String userAgent, String contentDisposition, String mimeType, long length) {
    Uri uri = Uri.parse(url);
    String scheme = lower(uri.getScheme());
    if ("blob".equals(scheme) || "data".equals(scheme)) {
      toast(R.string.export_on_web); // backups are exported as blob: links
      return;
    }
    if (!"https".equals(scheme) && !"http".equals(scheme)) return;
    try {
      String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
      DownloadManager.Request request = new DownloadManager.Request(uri);
      if (mimeType != null && !mimeType.isEmpty()) request.setMimeType(mimeType);
      if (userAgent != null) request.addRequestHeader("User-Agent", userAgent);
      String cookies = CookieManager.getInstance().getCookie(url);
      if (cookies != null) request.addRequestHeader("Cookie", cookies);
      request.setTitle(name);
      request.setNotificationVisibility(
          DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
      if (Build.VERSION.SDK_INT >= 29) {
        request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
      } else {
        request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);
      }
      DownloadManager dm = getSystemService(DownloadManager.class);
      if (dm == null) throw new IllegalStateException("no DownloadManager");
      dm.enqueue(request);
      toast(R.string.download_started);
    } catch (RuntimeException e) {
      toast(R.string.download_failed);
    }
  }

  // ------------------------------------------------------------------------- bridge actions --

  JSONObject info() throws JSONException {
    Context c = getApplicationContext();
    JSONObject o = new JSONObject();
    o.put("app", "artha-android");
    o.put("version", Config.VERSION_NAME);
    o.put("versionCode", Config.VERSION_CODE);
    o.put("sdk", Build.VERSION.SDK_INT);
    o.put("device", (Build.MANUFACTURER + " " + Build.MODEL).trim());
    o.put("connected", Prefs.isConnected(c));
    o.put("endpointId", Prefs.endpointId(c));
    o.put("sms", smsState());
    o.put("notifications", Notifier.enabled(c));
    o.put("lastForwardAt", Prefs.lastForwardAt(c));
    o.put("lastMessage", Prefs.lastMessage(c));
    o.put("forwarded", Prefs.forwarded(c));
    o.put("pending", Forwarder.queueSize(c));
    o.put("offerSms", Prefs.offerSms(c) && Prefs.isConnected(c));
    o.put("linkedIn", Prefs.linkedIn(c) && Prefs.isConnected(c) && LinkedInListener.hasAccess(c));
    JSONObject health = new JSONObject();
    health.put("available", healthAvailable());
    o.put("health", health);
    JSONObject reminders = new JSONObject();
    reminders.put("count", Reminders.count(c));
    o.put("reminders", reminders);
    return o;
  }

  void doConnect(String endpointUrl) {
    Prefs.setEndpoint(this, endpointUrl);
    JSONObject connected = new JSONObject();
    put(connected, "type", "connected");
    put(connected, "endpointId", Prefs.endpointId(this));
    emit(connected);
    if (!hasSmsPermissions()) {
      requestAppPermissions(true, true); // + POST_NOTIFICATIONS on Android 13+
    } else {
      emitPermission();
    }
  }

  void doDisconnect() {
    Prefs.clearEndpoint(this);
    Prefs.setOfferSms(this, false); // reconnecting never resumes coupon forwarding by itself
    Prefs.setLinkedIn(this, false);
    Forwarder.clearQueue(this);
    DoseSync.clear(this); // dose reports need the capture key too
    QueueJobService.cancel(this);
    JSONObject disconnected = new JSONObject();
    put(disconnected, "type", "disconnected");
    emit(disconnected);
  }

  /** Coupons from brand SMS: on only while connected. Emits {type:"offerSms", on}. */
  void doSetOfferSms(boolean on) {
    boolean enabled = on && Prefs.isConnected(this);
    Prefs.setOfferSms(this, enabled);
    JSONObject event = new JSONObject();
    put(event, "type", "offerSms");
    put(event, "on", enabled);
    emit(event);
  }

  // ---------------------------------------------------------------------------- Artha Jobs --

  JSONObject linkedInInfo() throws JSONException {
    Context c = getApplicationContext();
    return new JSONObject()
        .put("on", Prefs.linkedIn(c) && Prefs.isConnected(c))
        .put("access", LinkedInListener.hasAccess(c))
        .put("connected", Prefs.isConnected(c));
  }

  private void emitLinkedIn() {
    try {
      emit(linkedInInfo().put("type", "linkedIn"));
    } catch (JSONException ignored) {
      // the page asks again when it is shown
    }
  }

  /** LinkedIn notifications: on only while connected. Emits {type:"linkedIn", on, access, connected}. */
  void doSetLinkedIn(boolean on) {
    Prefs.setLinkedIn(this, on && Prefs.isConnected(this));
    LinkedInListener.apply(this);
    emitLinkedIn();
  }

  /** Android's notification access: straight to Artha's switch (Android 11+), else the list of apps. */
  void openNotificationAccessPage() {
    awaitingListenerReturn = true;
    if (Build.VERSION.SDK_INT >= 30) {
      try {
        startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
            .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                LinkedInListener.component(this).flattenToString()));
        return;
      } catch (ActivityNotFoundException | SecurityException e) {
        // some phones only have the list
      }
    }
    startSafely(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
  }

  /** Writes a file made by the page into Downloads (Android 10+; needs no storage permission). Bridge thread. */
  void saveFile(String name, String mime, String base64) {
    final String file = ShareRules.downloadName(name);
    final String type = ShareRules.downloadType(mime);
    if (Build.VERSION.SDK_INT < 29) {
      ui.post(() -> toast(R.string.save_in_browser));
      return;
    }
    if (type == null || base64 == null || base64.length() > MAX_SAVE_BYTES * 4L / 3 + 8) {
      ui.post(() -> toast(R.string.save_failed));
      return;
    }
    new Thread(() -> {
      ContentResolver cr = getApplicationContext().getContentResolver();
      Uri uri = null;
      boolean ok = false;
      try {
        byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, file);
        v.put(MediaStore.MediaColumns.MIME_TYPE, type);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri != null) {
          try (OutputStream out = cr.openOutputStream(uri)) {
            if (out != null) {
              out.write(bytes);
              ok = true;
            }
          }
        }
      } catch (IOException | RuntimeException e) {
        ok = false;
      }
      if (!ok && uri != null) {
        try {
          cr.delete(uri, null, null);
        } catch (RuntimeException ignored) {
          // an empty entry stays behind
        }
      }
      final int message = ok ? R.string.save_done : R.string.save_failed;
      ui.post(() -> toast(message));
    }, "artha-save").start();
  }

  void doRequestSmsPermission() {
    if (hasSmsPermissions()) {
      emitPermission();
      return;
    }
    for (String p : SMS_PERMISSIONS) {
      if (!granted(p) && Prefs.wasAsked(this, p) && !shouldShowRequestPermissionRationale(p)) {
        // Permanently denied (or blocked as a "restricted setting" on Android 15+ sideloads):
        // only the app's settings page can change it. The permission event follows on return.
        openAppSettingsPage();
        return;
      }
    }
    requestAppPermissions(true, false);
  }

  void doSetNotifications(boolean on) {
    Prefs.setNotificationsPref(this, on);
    if (on && Build.VERSION.SDK_INT >= 33
        && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
      requestAppPermissions(false, true);
    } else {
      emitPermission();
    }
  }

  void openAppSettingsPage() {
    awaitingSettingsReturn = true;
    startSafely(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.fromParts("package", getPackageName(), null)));
  }

  /** Reads recent inbox SMS that pass the transaction filter (background thread). */
  void readSmsHistory(int days) {
    final int window = Math.max(1, Math.min(365, days));
    final Context app = getApplicationContext();
    new Thread(() -> {
      JSONObject event = new JSONObject();
      put(event, "type", "sms-history");
      try {
        if (app.checkSelfPermission(Manifest.permission.READ_SMS)
            != PackageManager.PERMISSION_GRANTED) {
          put(event, "error", "permission");
        } else {
          put(event, "items", readInbox(app, window));
        }
      } catch (SecurityException e) {
        put(event, "error", "permission");
      } catch (Exception e) {
        put(event, "error", "failed");
      }
      emit(event);
    }, "artha-sms-history").start();
  }

  private static JSONArray readInbox(Context c, int days) throws JSONException {
    JSONArray items = new JSONArray();
    long since = System.currentTimeMillis() - days * 86_400_000L;
    String[] projection = {Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE};
    try (Cursor cursor = c.getContentResolver().query(Telephony.Sms.Inbox.CONTENT_URI, projection,
        Telephony.Sms.DATE + " >= ?", new String[] {Long.toString(since)},
        Telephony.Sms.DATE + " DESC")) {
      if (cursor == null) return items;
      int iAddress = cursor.getColumnIndex(Telephony.Sms.ADDRESS);
      int iBody = cursor.getColumnIndex(Telephony.Sms.BODY);
      int iDate = cursor.getColumnIndex(Telephony.Sms.DATE);
      int rows = 0;
      while (rows < HISTORY_MAX_ROWS && cursor.moveToNext()) {
        rows++;
        String body = iBody >= 0 ? cursor.getString(iBody) : null;
        String sender = iAddress >= 0 ? cursor.getString(iAddress) : null;
        if (body == null || !SmsFilter.isLikelyTransaction(sender, body)) continue;
        JSONObject item = new JSONObject();
        item.put("text", body);
        item.put("sender", sender == null ? "" : sender);
        item.put("date", iDate >= 0 ? cursor.getLong(iDate) : 0L);
        items.put(item);
      }
    }
    return items;
  }

  /** Native -> web: window 'artha-android' CustomEvent, on the UI thread, only on site pages. */
  void emit(final JSONObject detail) {
    ui.post(() -> {
      if (webView == null || !isSiteHttpsUrl(webView.getUrl())) return;
      webView.evaluateJavascript(
          "window.dispatchEvent(new CustomEvent('artha-android',{detail:" + detail + "}));", null);
    });
  }

  private void emitPermission() {
    JSONObject event = new JSONObject();
    try {
      event.put("type", "permission");
      event.put("sms", smsState());
      event.put("notifications", Notifier.enabled(this));
    } catch (JSONException e) {
      return;
    }
    lastPermissionState = permissionState();
    emit(event);
  }

  // ------------------------------------------------------------------------- Health Connect --

  /** Health Connect's framework API is present (Android 14+, system service and permissions exist). */
  boolean healthAvailable() {
    return Build.VERSION.SDK_INT >= HEALTH_MIN_SDK && HealthConnect.isAvailable(getApplicationContext());
  }

  /**
   * healthInfo(): {available, reason?: "sdk"|"unavailable", sdk, granted: [type], missing: [type],
   * history, historySupported}. Types are the names in HealthDays.TYPES.
   */
  JSONObject healthInfo() throws JSONException {
    boolean sdk = Build.VERSION.SDK_INT >= HEALTH_MIN_SDK;
    boolean available = sdk && HealthConnect.isAvailable(getApplicationContext());
    JSONObject o = new JSONObject();
    o.put("available", available);
    if (!available) o.put("reason", sdk ? "unavailable" : "sdk");
    o.put("sdk", Build.VERSION.SDK_INT);
    JSONArray granted = new JSONArray();
    JSONArray missing = new JSONArray();
    for (String[] t : HealthDays.TYPES) {
      if (available && granted(t[1])) {
        granted.put(t[0]);
      } else {
        missing.put(t[0]);
      }
    }
    o.put("granted", granted);
    o.put("missing", missing);
    o.put("history", available && granted(HealthDays.HISTORY_PERMISSION));
    o.put("historySupported", available
        && HealthConnect.isPermissionDefined(getApplicationContext(), HealthDays.HISTORY_PERMISSION));
    return o;
  }

  /** Granted health permissions as a string, to notice changes made in Health Connect meanwhile. */
  private String healthStateKey() {
    if (Build.VERSION.SDK_INT < HEALTH_MIN_SDK) return "";
    StringBuilder sb = new StringBuilder();
    for (String[] t : HealthDays.TYPES) sb.append(granted(t[1]) ? '1' : '0');
    return sb.append(granted(HealthDays.HISTORY_PERMISSION) ? '1' : '0').toString();
  }

  private void emitHealthPermission() {
    JSONObject event;
    try {
      event = healthInfo();
      event.put("type", "health-permission");
    } catch (JSONException e) {
      return;
    }
    lastHealthState = healthStateKey();
    emit(event);
  }

  /**
   * requestHealth(): asks for the missing read permissions with the normal runtime-permission
   * request, which Android 14+ hands to Health Connect's own permission screen (health permissions
   * are never mixed with other permissions in one request). Health Connect stops showing it after two
   * denials; then (or when a result comes back too fast for a dialog to have been shown) Health
   * Connect's settings page for Artha opens instead. Emits {type:"health-permission", ...}.
   */
  void doRequestHealth() {
    if (!healthAvailable()) {
      emitHealthPermission();
      return;
    }
    ArrayList<String> wanted = new ArrayList<>();
    for (String[] t : HealthDays.TYPES) {
      if (!granted(t[1])) wanted.add(t[1]);
    }
    // Past data (Android 15+): asked with the data types, or once on its own.
    String history = HealthDays.HISTORY_PERMISSION;
    if (!granted(history) && HealthConnect.isPermissionDefined(this, history)
        && (!wanted.isEmpty() || !Prefs.wasAsked(this, history))) {
      wanted.add(history);
    }
    if (wanted.isEmpty()) {
      emitHealthPermission();
      return;
    }
    if (Prefs.healthDenials(this) >= 2) {
      openHealthSettingsPage();
      return;
    }
    if (healthRequestInFlight) return; // its result emits the event
    healthRequestInFlight = true;
    healthRequestStartedAt = SystemClock.elapsedRealtime();
    requestPermissions(wanted.toArray(new String[0]), REQUEST_HEALTH);
  }

  /**
   * openHealthSettings(): Health Connect's permission page for Artha
   * (android.health.connect.action.MANAGE_HEALTH_PERMISSIONS with EXTRA_PACKAGE_NAME), else Health
   * Connect's home, else the app's system settings. A health-permission event follows on return.
   */
  void openHealthSettingsPage() {
    if (!healthAvailable()) {
      emitHealthPermission();
      return;
    }
    awaitingHealthReturn = true;
    leftForHealthSettings = false;
    Intent manage = new Intent("android.health.connect.action.MANAGE_HEALTH_PERMISSIONS")
        .putExtra(Intent.EXTRA_PACKAGE_NAME, getPackageName());
    if (tryStart(manage)) return;
    if (tryStart(new Intent("android.health.connect.action.HEALTH_HOME_SETTINGS"))) return;
    if (tryStart(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.fromParts("package", getPackageName(), null)))) {
      return;
    }
    awaitingHealthReturn = false;
    emitHealthPermission();
  }

  private boolean tryStart(Intent intent) {
    try {
      startActivity(intent);
      return true;
    } catch (ActivityNotFoundException | SecurityException e) {
      return false;
    }
  }

  /**
   * readHealth(days): reads Health Connect in the background and emits {type:"health-data", ...}
   * (see HealthDays.event). Reads run one at a time, and only while Artha is in the foreground.
   */
  void readHealth(final int days) {
    final Context app = getApplicationContext();
    final boolean foreground = visible;
    new Thread(() -> {
      Map<String, Object> result;
      synchronized (HEALTH_READ_LOCK) {
        result = healthRead(app, days, foreground);
      }
      Object json = toJson(result);
      if (json instanceof JSONObject) emit((JSONObject) json);
    }, "artha-health-read").start();
  }

  private static Map<String, Object> healthRead(Context app, int days, boolean foreground) {
    TimeZone tz = TimeZone.getDefault();
    long today = CivilTime.epochDay(System.currentTimeMillis(), tz);
    long from = today - (HealthDays.clampDays(days, false) - 1);
    String error;
    try {
      if (Build.VERSION.SDK_INT < HEALTH_MIN_SDK) {
        error = "sdk";
      } else if (!HealthConnect.isAvailable(app)) {
        error = "unavailable";
      } else if (!foreground) {
        error = "background"; // Health Connect refuses reads from apps in the background
      } else {
        return HealthConnect.read(app, days);
      }
    } catch (RuntimeException | LinkageError e) {
      error = "failed";
    }
    return HealthDays.event(from, today, tz.getID(), null, error, null);
  }

  // ------------------------------------------------------------------------------ reminders --

  /**
   * setReminders(json): validates and saves the list (see ReminderMath), schedules the next alarm,
   * and returns {ok:true, count, skipped} or {ok:false, error:"invalid"} (nothing changed then).
   * Runs on the bridge thread; the first time there are reminders on Android 13+, the notification
   * permission is requested (the usual permission event follows).
   */
  String setReminders(String json) {
    ReminderMath.ParseResult r = ReminderMath.parseList(json);
    JSONObject out = new JSONObject();
    if (r.error != null) {
      put(out, "ok", false);
      put(out, "error", r.error);
      return out.toString();
    }
    Reminders.save(getApplicationContext(), r.reminders);
    put(out, "ok", true);
    put(out, "count", r.reminders.size());
    put(out, "skipped", r.skipped);
    if (!r.reminders.isEmpty()) onUiIfTrusted(this::askNotificationsForReminders);
    return out.toString();
  }

  private void askNotificationsForReminders() {
    if (Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS)
        || Prefs.wasAsked(this, Manifest.permission.POST_NOTIFICATIONS)) {
      return;
    }
    requestAppPermissions(false, true);
  }

  /** A Taken / Snooze / Skip tap while Artha is open: {type:"reminder-action", id, kind, ...}. */
  static void deliverReminderEvent(Map<String, Object> item) {
    MainActivity a = live.get();
    if (a == null) return;
    JSONObject event = new JSONObject();
    put(event, "type", "reminder-action");
    for (Map.Entry<String, Object> e : item.entrySet()) put(event, e.getKey(), toJson(e.getValue()));
    a.emit(event);
  }

  /** Map / List / String / Number / Boolean / null (from MiniJson shapes) to org.json values. */
  static Object toJson(Object v) {
    if (v == null) return JSONObject.NULL;
    if (v instanceof Map) {
      JSONObject o = new JSONObject();
      for (Map.Entry<?, ?> e : ((Map<?, ?>) v).entrySet()) put(o, String.valueOf(e.getKey()), toJson(e.getValue()));
      return o;
    }
    if (v instanceof List) {
      JSONArray a = new JSONArray();
      for (Object item : (List<?>) v) a.put(toJson(item));
      return a;
    }
    if (v instanceof Double || v instanceof Float) {
      double d = ((Number) v).doubleValue();
      return Double.isNaN(d) || Double.isInfinite(d) ? JSONObject.NULL : v;
    }
    return v;
  }

  // --------------------------------------------------------------------------- share target --

  /**
   * Deals and Jobs share target (see ShareInbox). Text is ready at once; an image is prepared in the
   * background, with the top progress bar showing meanwhile if the app was already open. Each
   * ready share gets exactly one nudge, so the page collects it once with takeShared(): if the
   * web app's #/deals route is showing, a {type:"shared"} event; otherwise (openDealsWhenReady)
   * the app opens #/deals?shared=1, which the Deals page reads when it opens. On a cold start the
   * caller loads #/deals?shared=1 itself, right away. Picking "Artha Jobs" in the share sheet does
   * the same with /jobs/#/jobs?shared=1. Returns false (after a toast) when the share
   * carried nothing usable.
   */
  private boolean receiveShare(Intent intent, boolean openDealsWhenReady) {
    final boolean forJobs = isJobsShare(intent);
    int state = ShareInbox.receive(this, intent, ui, error -> {
      if (isFinishing() || isDestroyed()) return;
      showShareProgress(false);
      if (error != 0) {
        toast(error);
        return;
      }
      if (forJobs ? isOnJobsPage() : isOnDealsRoute()) {
        JSONObject shared = new JSONObject();
        put(shared, "type", "shared");
        emit(shared);
      } else if (openDealsWhenReady) {
        if (forJobs) openPageRoute(PAGE_JOBS, JOBS_ROUTE);
        else openRoute(DEALS_ROUTE);
      }
    });
    if (state == ShareInbox.REJECTED) {
      showShareProgress(false); // an earlier image share may have shown it
      toast(ShareInbox.isImageShare(intent) ? R.string.share_failed : R.string.share_empty);
      return false;
    }
    if (state == ShareInbox.PREPARING && openDealsWhenReady) showShareProgress(true);
    return true;
  }

  /** A share that is not a replay: Recents relaunches a task with its original (share) intent. */
  private static boolean isNewShare(Intent intent) {
    return ShareInbox.isShareIntent(intent)
        && (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0;
  }

  /** The share came through the "Artha Jobs" entry of the share sheet. */
  private static boolean isJobsShare(Intent intent) {
    ComponentName via = intent == null ? null : intent.getComponent();
    return via != null && via.getClassName().endsWith("." + SHARE_TO_JOBS);
  }

  /** Whether Artha Jobs is showing (any of its routes takes a share). */
  private boolean isOnJobsPage() {
    String url = webView == null ? null : webView.getUrl();
    return errorView.getVisibility() != View.VISIBLE && isPage(url, PAGE_JOBS);
  }

  /** Whether the web app's #/deals route is showing (not the error screen or another page). */
  private boolean isOnDealsRoute() {
    String url = webView == null ? null : webView.getUrl();
    return errorView.getVisibility() != View.VISIBLE
        && isAppPage(url)
        && ShareRules.isDealsRoute(Uri.parse(url).getEncodedFragment());
  }

  /** Top progress bar while a shared image is prepared; a page load in progress keeps it. */
  private void showShareProgress(boolean on) {
    if (on) {
      if (progress.getVisibility() != View.VISIBLE) progress.setProgress(10);
      progress.setVisibility(View.VISIBLE);
    } else if (webView == null || webView.getProgress() >= 100) {
      progress.setVisibility(View.GONE);
    }
  }

  // --------------------------------------------------------------------------- permissions --

  private void requestAppPermissions(boolean sms, boolean notifications) {
    ArrayList<String> wanted = new ArrayList<>();
    if (sms) {
      for (String p : SMS_PERMISSIONS) {
        if (!granted(p)) wanted.add(p);
      }
    }
    if (notifications && Build.VERSION.SDK_INT >= 33
        && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
      wanted.add(Manifest.permission.POST_NOTIFICATIONS);
    }
    if (wanted.isEmpty()) {
      emitPermission();
      return;
    }
    if (permissionRequestInFlight) return; // its result will emit the permission event
    permissionRequestInFlight = true;
    requestPermissions(wanted.toArray(new String[0]), REQUEST_PERMISSIONS);
  }

  @Override
  public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
    if (requestCode == REQUEST_HEALTH) {
      onHealthPermissionsResult(permissions, results);
      return;
    }
    if (requestCode != REQUEST_PERMISSIONS) {
      super.onRequestPermissionsResult(requestCode, permissions, results);
      return;
    }
    permissionRequestInFlight = false;
    for (String p : permissions) Prefs.markAsked(this, p);
    emitPermission();
  }

  private void onHealthPermissionsResult(String[] permissions, int[] results) {
    healthRequestInFlight = false;
    // Empty arrays: the request was cancelled (e.g. another permission request was showing).
    if (permissions.length > 0) {
      boolean anyGranted = false;
      for (int i = 0; i < permissions.length; i++) {
        Prefs.markAsked(this, permissions[i]);
        if (i < results.length && results[i] == PackageManager.PERMISSION_GRANTED) anyGranted = true;
      }
      if (anyGranted) {
        Prefs.setHealthDenials(this, 0);
      } else {
        Prefs.setHealthDenials(this, Prefs.healthDenials(this) + 1);
        if (SystemClock.elapsedRealtime() - healthRequestStartedAt < HEALTH_AUTO_DENY_MS) {
          openHealthSettingsPage(); // no dialog was shown: Health Connect's own page instead
          return;
        }
      }
    }
    emitHealthPermission();
  }

  private boolean granted(String permission) {
    return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
  }

  private boolean hasSmsPermissions() {
    return granted(Manifest.permission.RECEIVE_SMS) && granted(Manifest.permission.READ_SMS);
  }

  private JSONObject smsState() throws JSONException {
    JSONObject sms = new JSONObject();
    sms.put("receive", granted(Manifest.permission.RECEIVE_SMS));
    sms.put("read", granted(Manifest.permission.READ_SMS));
    return sms;
  }

  private String permissionState() {
    return granted(Manifest.permission.RECEIVE_SMS) + "," + granted(Manifest.permission.READ_SMS)
        + "," + Notifier.enabled(this);
  }

  // ------------------------------------------------------------------------------------ UI --

  /** Edge-to-edge (enforced at targetSdk 35): keep content clear of system bars and the keyboard. */
  @SuppressWarnings("deprecation") // getSystemWindowInset*/consumeSystemWindowInsets below API 30
  private static void applyWindowInsets(View container) {
    container.setOnApplyWindowInsetsListener((v, insets) -> {
      if (Build.VERSION.SDK_INT >= 30) {
        Insets i = insets.getInsets(WindowInsets.Type.systemBars()
            | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
        v.setPadding(i.left, i.top, i.right, i.bottom);
        return WindowInsets.CONSUMED;
      }
      v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
          insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
      return insets.consumeSystemWindowInsets();
    });
    container.requestApplyInsets();
  }

  private ProgressBar createProgressBar() {
    ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
    bar.setIndeterminate(false);
    bar.setMax(100);
    bar.setProgressDrawable(
        new ClipDrawable(new ColorDrawable(BRAND), Gravity.START, ClipDrawable.HORIZONTAL));
    bar.setVisibility(View.GONE);
    return bar;
  }

  private View createErrorView() {
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER);
    box.setBackgroundColor(SURFACE);
    box.setPadding(dp(32), dp(32), dp(32), dp(32));
    box.setClickable(true); // swallow touches meant for the WebView underneath
    box.setVisibility(View.GONE);

    ImageView badge = new ImageView(this);
    badge.setImageResource(R.drawable.ic_artha_badge);
    badge.setContentDescription(getString(R.string.app_name));
    box.addView(badge, new LinearLayout.LayoutParams(dp(72), dp(72)));

    errorTitle = label(getString(R.string.error_title), 20, INK, true);
    LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(WRAP, WRAP);
    titleLp.topMargin = dp(20);
    box.addView(errorTitle, titleLp);

    TextView body = label(getString(R.string.error_body), 15, MUTED, false);
    body.setMaxWidth(dp(320));
    LinearLayout.LayoutParams bodyLp = new LinearLayout.LayoutParams(WRAP, WRAP);
    bodyLp.topMargin = dp(8);
    box.addView(body, bodyLp);

    Button retry = new Button(this);
    retry.setText(R.string.retry);
    retry.setAllCaps(false);
    retry.setTextColor(0xFFFFFFFF);
    retry.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
    retry.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
    GradientDrawable pill = new GradientDrawable();
    pill.setColor(BRAND);
    pill.setCornerRadius(dp(24));
    retry.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), pill, null));
    retry.setStateListAnimator(null);
    retry.setPadding(dp(28), dp(12), dp(28), dp(12));
    retry.setOnClickListener(v -> retry());
    LinearLayout.LayoutParams retryLp = new LinearLayout.LayoutParams(WRAP, WRAP);
    retryLp.topMargin = dp(24);
    box.addView(retry, retryLp);
    return box;
  }

  private TextView label(String text, int sp, int color, boolean bold) {
    TextView t = new TextView(this);
    t.setText(text);
    t.setTextColor(color);
    t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
    t.setGravity(Gravity.CENTER);
    if (bold) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
    return t;
  }

  private void showError() {
    errorTitle.setText(Forwarder.isOnline(this) ? R.string.error_title : R.string.error_offline);
    progress.setVisibility(View.GONE);
    errorView.setVisibility(View.VISIBLE);
  }

  private void retry() {
    mainFrameFailed = false;
    String target = failedUrl;
    failedUrl = null;
    navigate(target != null ? target : startUrl(null));
  }

  private void toast(int message) {
    Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
  }

  private int dp(int value) {
    return Math.round(value * getResources().getDisplayMetrics().density);
  }

  // ------------------------------------------------------------------------------- helpers --

  static boolean isSiteHost(String host) {
    return host != null && Config.SITE_HOST.equalsIgnoreCase(host);
  }

  static boolean isAllowedInAppHost(String host) {
    if (host == null) return false;
    String h = host.toLowerCase(Locale.ROOT);
    for (String allowed : ALLOWED_INAPP_HOSTS) {
      if (h.equals(allowed) || h.endsWith("." + allowed)) return true;
    }
    return false;
  }

  static boolean isSiteHttpsUrl(String url) {
    if (url == null) return false;
    Uri u = Uri.parse(url);
    return "https".equalsIgnoreCase(u.getScheme()) && isSiteHost(u.getHost());
  }

  static boolean isAllowedInAppHttpsUrl(String url) {
    if (url == null) return false;
    Uri u = Uri.parse(url);
    return "https".equalsIgnoreCase(u.getScheme()) && isAllowedInAppHost(u.getHost());
  }

  /**
   * True for the web app's own page (the document at SITE_URL, where hash routes such as
   * "#/deals" work in place); false for other pages of the site such as /trade/ or /connect/.
   */
  static boolean isAppPage(String url) {
    if (!isSiteHttpsUrl(url)) return false;
    return pagePath(Uri.parse(url).getPath()).equals(pagePath(Uri.parse(startUrl(null)).getPath()));
  }

  /** "/", "/index.html" and "" are the same page; a missing trailing slash is ignored. */
  private static String pagePath(String path) {
    String p = path == null || path.isEmpty() ? "/" : path;
    if (p.endsWith("/index.html")) p = p.substring(0, p.length() - "index.html".length());
    return p.endsWith("/") ? p : p + "/";
  }

  /** Only hash routes such as "#/transactions" are accepted from intents. */
  private static String routeFrom(Intent intent) {
    if (intent == null) return null;
    String route;
    try {
      route = intent.getStringExtra(EXTRA_OPEN);
    } catch (RuntimeException e) {
      return null;
    }
    if (route == null || route.length() > 200 || !route.matches("#/[A-Za-z0-9/_.~?=&%-]*")) {
      return null;
    }
    return route;
  }

  /** Only the pages listed here can be opened from intents: "health" (SITE_URL/health/). */
  private static String pageFrom(Intent intent) {
    if (intent == null) return null;
    String page;
    try {
      page = intent.getStringExtra(EXTRA_PAGE);
    } catch (RuntimeException e) {
      return null;
    }
    return PAGE_HEALTH.equals(page) ? PAGE_HEALTH : null;
  }

  /** SITE_URL/<page>/ (+ hash route), e.g. https://site/health/#/meds. */
  private static String pageUrl(String page, String route) {
    String base = startUrl(null) + page + "/";
    return route == null ? base : base + route;
  }

  /** True when url is that page of the site ("/health/", "/health", "/health/index.html"). */
  static boolean isPage(String url, String page) {
    if (!isSiteHttpsUrl(url)) return false;
    return pagePath(Uri.parse(url).getPath()).equals(pagePath(Uri.parse(pageUrl(page, null)).getPath()));
  }

  private static String startUrl(String route) {
    String base = Config.SITE_URL.endsWith("/") ? Config.SITE_URL : Config.SITE_URL + "/";
    return route == null ? base : base + route;
  }

  private static String lower(String s) {
    return s == null ? "" : s.toLowerCase(Locale.ROOT);
  }

  private static void put(JSONObject o, String key, Object value) {
    try {
      o.put(key, value);
    } catch (JSONException ignored) {
      // only thrown for non-finite numbers / null keys
    }
  }
}
