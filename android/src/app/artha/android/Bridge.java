package app.artha.android;

import android.webkit.JavascriptInterface;
import java.net.URI;

/**
 * {@code window.ArthaAndroid} - the JavaScript bridge used by the Artha web app (contract in
 * README.md; method names must not change).
 *
 * <p>Every method first checks that the WebView's current top-level page is
 * https://{@link Config#SITE_HOST}; otherwise it does nothing (getInfo, healthInfo, linkedInInfo,
 * setReminders and reminderInfo return "{}", takeShared returns "", takeReminderEvents returns "[]"). In addition the
 * object is removed from the WebView before it navigates to an allowed third-party page (broker
 * logins), so those pages never even see it. Methods run on WebView's JavaBridge thread; anything
 * touching the UI is posted to the main thread and re-checked there.
 */
final class Bridge {
  static final String NAME = "ArthaAndroid";

  private final MainActivity activity;

  Bridge(MainActivity activity) {
    this.activity = activity;
  }

  @JavascriptInterface
  public String getInfo() {
    if (!activity.isTrustedPage()) return "{}";
    try {
      return activity.info().toString();
    } catch (Exception e) {
      return "{}";
    }
  }

  @JavascriptInterface
  public void connect(String endpointUrl) {
    if (!activity.isTrustedPage() || !isValidEndpoint(endpointUrl)) return;
    final String url = endpointUrl.trim();
    activity.onUiIfTrusted(() -> activity.doConnect(url));
  }

  @JavascriptInterface
  public void disconnect() {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(activity::doDisconnect);
  }

  @JavascriptInterface
  public void requestSmsPermission() {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(activity::doRequestSmsPermission);
  }

  @JavascriptInterface
  public void readSmsHistory(int days) {
    if (!activity.isTrustedPage()) return;
    activity.readSmsHistory(days);
  }

  @JavascriptInterface
  public void setNotifications(boolean on) {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(() -> activity.doSetNotifications(on));
  }

  @JavascriptInterface
  public void openAppSettings() {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(activity::openAppSettingsPage);
  }

  /**
   * Opt-in "coupons from brand SMS" (off by default; see OfferFilter). It can only be turned on
   * while connected; emits {type:"offerSms", on} with the resulting state.
   */
  @JavascriptInterface
  public void setOfferSms(boolean on) {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(() -> activity.doSetOfferSms(on));
  }

  /**
   * Deals and Jobs: returns the one pending share as a JSON string and clears it -
   * {"kind":"image","dataUrl":"data:image/jpeg;base64,...","mime":"image/jpeg","name":"..."} or
   * {"kind":"text","text":"...","subject":"..."} - or "" when nothing is waiting (already taken,
   * or an image is still being prepared).
   */
  @JavascriptInterface
  public String takeShared() {
    if (!activity.isTrustedPage()) return "";
    return ShareInbox.take();
  }

  // ------------------------------------------------------------------------- Artha Health --

  /**
   * Health Connect status: {"available":bool,"reason":"sdk"|"unavailable" (when not available),
   * "sdk":int,"granted":[type],"missing":[type],"history":bool,"historySupported":bool}.
   */
  @JavascriptInterface
  public String healthInfo() {
    if (!activity.isTrustedPage()) return "{}";
    try {
      return activity.healthInfo().toString();
    } catch (Exception e) {
      return "{}";
    }
  }

  /** Asks for the Health Connect read permissions; emits {type:"health-permission", ...healthInfo}. */
  @JavascriptInterface
  public void requestHealth() {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(activity::doRequestHealth);
  }

  /** Daily summaries for the last `days` days (max 30, or 365 with history access); emits health-data. */
  @JavascriptInterface
  public void readHealth(int days) {
    if (!activity.isTrustedPage()) return;
    activity.readHealth(days);
  }

  /** Opens Health Connect's permission page for Artha; emits health-permission on return. */
  @JavascriptInterface
  public void openHealthSettings() {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(activity::openHealthSettingsPage);
  }

  /**
   * Replaces the phone reminders: a JSON array of {id, kind, title, body, times, days, start?, end?}
   * ("[]" turns them off). Returns {"ok":true,"count":n,"skipped":k} or {"ok":false,"error":"invalid"}.
   */
  @JavascriptInterface
  public String setReminders(String json) {
    if (!activity.isTrustedPage()) return "{}";
    try {
      return activity.setReminders(json);
    } catch (Exception e) {
      return "{\"ok\":false,\"error\":\"failed\"}";
    }
  }

  /** {"exact":bool,"notifications":bool,"channels":{"meds":bool,"health":bool},"count":n,"next":iso|null}. */
  @JavascriptInterface
  public String reminderInfo() {
    if (!activity.isTrustedPage()) return "{}";
    try {
      return Reminders.info(activity.getApplicationContext()).toString();
    } catch (Exception e) {
      return "{}";
    }
  }

  /** Taken / Skip / Snooze taps since the last call: [{id, kind, date, time, action, at, medId?}]; clears them. */
  @JavascriptInterface
  public String takeReminderEvents() {
    if (!activity.isTrustedPage()) return "[]";
    try {
      return Reminders.takeEvents(activity.getApplicationContext());
    } catch (Exception e) {
      return "[]";
    }
  }

  // --------------------------------------------------------------------------- Artha Jobs --

  /** {"on":bool,"access":bool,"connected":bool}: turned on in Artha, allowed in Android, app connected. */
  @JavascriptInterface
  public String linkedInInfo() {
    if (!activity.isTrustedPage()) return "{}";
    try {
      return activity.linkedInInfo().toString();
    } catch (Exception e) {
      return "{}";
    }
  }

  /** Opt-in "read LinkedIn's notifications" (off by default; only while connected). Emits {type:"linkedIn", ...}. */
  @JavascriptInterface
  public void setLinkedInAlerts(boolean on) {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(() -> activity.doSetLinkedIn(on));
  }

  /** Opens Android's notification access list; emits {type:"linkedIn", ...} on return. */
  @JavascriptInterface
  public void openNotificationAccess() {
    if (!activity.isTrustedPage()) return;
    activity.onUiIfTrusted(activity::openNotificationAccessPage);
  }

  /** Saves a file the page made (a résumé, a calendar entry, an export) to Downloads and says so in a toast. */
  @JavascriptInterface
  public void saveFile(String name, String mime, String base64) {
    if (!activity.isTrustedPage()) return;
    activity.saveFile(name, mime, base64);
  }

  /** The capture URL must be https on the app's own site host (e.g. https://site/api/ingest?token=...). */
  static boolean isValidEndpoint(String url) {
    if (url == null) return false;
    String s = url.trim();
    if (s.isEmpty() || s.length() > 2048) return false;
    try {
      URI u = new URI(s);
      return "https".equalsIgnoreCase(u.getScheme())
          && u.getRawUserInfo() == null
          && u.getHost() != null
          && Config.SITE_HOST.equalsIgnoreCase(u.getHost())
          && (u.getPort() == -1 || u.getPort() == 443);
    } catch (Exception e) {
      return false;
    }
  }
}
