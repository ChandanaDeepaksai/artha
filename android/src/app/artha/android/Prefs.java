package app.artha.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

/** The app's private settings (SharedPreferences "artha"). Never contains logs of message text. */
final class Prefs {
  private Prefs() {}

  private static final String FILE = "artha";
  private static final String ENDPOINT = "endpoint";
  private static final String NOTIFICATIONS = "notifications";
  private static final String LAST_FORWARD_AT = "lastForwardAt";
  private static final String LAST_MESSAGE = "lastMessage";
  private static final String FORWARDED = "forwarded";
  private static final String NOTIFICATION_ID = "notificationId";
  private static final String OFFER_SMS = "offerSms";
  private static final String LINKEDIN = "linkedIn";
  private static final String ASKED_PREFIX = "asked:";
  private static final String HEALTH_DENIALS = "healthDenials";
  /** Persisted retry queue (JSON array), managed by {@link Forwarder}. */
  static final String QUEUE = "queue";

  static SharedPreferences get(Context c) {
    return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
  }

  // ------------------------------------------------------------------------------ endpoint --

  /** The saved capture URL (https://SITE_HOST/api/ingest?token=...), or null when not connected. */
  static String endpoint(Context c) {
    String e = get(c).getString(ENDPOINT, null);
    return e != null && Bridge.isValidEndpoint(e) ? e : null;
  }

  static boolean isConnected(Context c) {
    return endpoint(c) != null;
  }

  static void setEndpoint(Context c, String url) {
    get(c).edit().putString(ENDPOINT, url).commit();
  }

  static void clearEndpoint(Context c) {
    get(c).edit().remove(ENDPOINT).commit();
  }

  /** Last 6 characters of the saved capture token ("" when not connected). */
  static String endpointId(Context c) {
    String e = endpoint(c);
    if (e == null) return "";
    Uri u = Uri.parse(e);
    String token = u.getQueryParameter("token");
    if (token == null || token.isEmpty()) token = u.getQueryParameter("key");
    if (token == null) return "";
    return token.length() <= 6 ? token : token.substring(token.length() - 6);
  }

  // ------------------------------------------------------------------------- notifications --

  static boolean notificationsPref(Context c) {
    return get(c).getBoolean(NOTIFICATIONS, true);
  }

  static void setNotificationsPref(Context c, boolean on) {
    get(c).edit().putBoolean(NOTIFICATIONS, on).commit();
  }

  static synchronized int nextNotificationId(Context c) {
    SharedPreferences p = get(c);
    int id = p.getInt(NOTIFICATION_ID, 1000) + 1;
    if (id > 1_000_000) id = 1001;
    p.edit().putInt(NOTIFICATION_ID, id).commit();
    return id;
  }

  // ------------------------------------------------------------------------ brand coupons --

  /** Opt-in "coupons from brand SMS" (see OfferFilter). Off by default; cleared on disconnect. */
  static boolean offerSms(Context c) {
    return get(c).getBoolean(OFFER_SMS, false);
  }

  static void setOfferSms(Context c, boolean on) {
    get(c).edit().putBoolean(OFFER_SMS, on).commit();
  }

  // ------------------------------------------------------------------------------ LinkedIn --

  /** Opt-in "read LinkedIn's notifications" (Artha Jobs). Off by default; cleared on disconnect. */
  static boolean linkedIn(Context c) {
    return get(c).getBoolean(LINKEDIN, false);
  }

  static void setLinkedIn(Context c, boolean on) {
    get(c).edit().putBoolean(LINKEDIN, on).commit();
  }

  // ------------------------------------------------------------------------------- status --

  static long lastForwardAt(Context c) {
    return get(c).getLong(LAST_FORWARD_AT, 0L);
  }

  static String lastMessage(Context c) {
    return get(c).getString(LAST_MESSAGE, "");
  }

  static int forwarded(Context c) {
    return get(c).getInt(FORWARDED, 0);
  }

  /** A capture reached the server: remember when, what it replied, and bump the counter. */
  static synchronized void recordForward(Context c, String serverMessage) {
    SharedPreferences p = get(c);
    p.edit()
        .putLong(LAST_FORWARD_AT, System.currentTimeMillis())
        .putString(LAST_MESSAGE, serverMessage == null ? "" : serverMessage)
        .putInt(FORWARDED, p.getInt(FORWARDED, 0) + 1)
        .commit();
  }

  static void setLastMessage(Context c, String message) {
    get(c).edit().putString(LAST_MESSAGE, message == null ? "" : message).commit();
  }

  // --------------------------------------------------------------------------- permissions --

  static boolean wasAsked(Context c, String permission) {
    return get(c).getBoolean(ASKED_PREFIX + permission, false);
  }

  static void markAsked(Context c, String permission) {
    get(c).edit().putBoolean(ASKED_PREFIX + permission, true).apply();
  }

  /** Health Connect permission requests the user denied in a row (it stops asking after two). */
  static int healthDenials(Context c) {
    return get(c).getInt(HEALTH_DENIALS, 0);
  }

  static void setHealthDenials(Context c, int n) {
    get(c).edit().putInt(HEALTH_DENIALS, Math.max(0, n)).apply();
  }
}
