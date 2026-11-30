package app.artha.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import java.util.Locale;

/** Notification channels and the "transaction captured" / "budget alert" / "coupon saved" notes. */
final class Notifier {
  private Notifier() {}

  static final String CHANNEL_CAPTURES = "captures";
  static final String CHANNEL_ALERTS = "alerts";
  /** Created on first use, so it only shows up in system settings for people who use coupons. */
  static final String CHANNEL_COUPONS = "coupons";
  private static final int BRAND = 0xFF0E5A4A;

  static void ensureChannels(Context c) {
    if (Build.VERSION.SDK_INT < 26) return;
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    if (nm == null) return;
    NotificationChannel captures = new NotificationChannel(
        CHANNEL_CAPTURES, c.getString(R.string.channel_captures), NotificationManager.IMPORTANCE_LOW);
    captures.setDescription(c.getString(R.string.channel_captures_desc));
    NotificationChannel alerts = new NotificationChannel(
        CHANNEL_ALERTS, c.getString(R.string.channel_alerts), NotificationManager.IMPORTANCE_HIGH);
    alerts.setDescription(c.getString(R.string.channel_alerts_desc));
    nm.createNotificationChannel(captures);
    nm.createNotificationChannel(alerts);
  }

  /** On in Artha's own setting AND allowed by the system (runtime permission on 13+, app toggle). */
  static boolean enabled(Context c) {
    if (!Prefs.notificationsPref(c)) return false;
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    return nm != null && nm.areNotificationsEnabled();
  }

  /** Posts the server's reply for a newly recorded transaction; warn/over go to the alerts channel. */
  @SuppressWarnings("deprecation") // Notification.Builder(Context) / setPriority for API 24-25
  static void capture(Context c, String message, String level) {
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    if (nm == null) return;
    ensureChannels(c);
    boolean alert = "warn".equals(level) || "over".equals(level);

    Intent open = new Intent(c, MainActivity.class)
        .setAction(MainActivity.ACTION_OPEN)
        .putExtra(MainActivity.EXTRA_OPEN, "#/transactions")
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    int id = Prefs.nextNotificationId(c);
    PendingIntent tap = PendingIntent.getActivity(
        c, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

    Notification.Builder b = Build.VERSION.SDK_INT >= 26
        ? new Notification.Builder(c, alert ? CHANNEL_ALERTS : CHANNEL_CAPTURES)
        : new Notification.Builder(c).setPriority(
            alert ? Notification.PRIORITY_HIGH : Notification.PRIORITY_LOW);
    b.setSmallIcon(R.drawable.ic_stat_artha)
        .setColor(BRAND)
        .setContentTitle(c.getString(alert ? R.string.notif_title_alert : R.string.notif_title))
        .setContentText(message)
        .setStyle(new Notification.BigTextStyle().bigText(message))
        .setContentIntent(tap)
        .setAutoCancel(true)
        .setShowWhen(true)
        .setWhen(System.currentTimeMillis())
        .setCategory(alert ? Notification.CATEGORY_REMINDER : Notification.CATEGORY_STATUS);
    try {
      nm.notify(id, b.build());
    } catch (SecurityException e) {
      // POST_NOTIFICATIONS was revoked between the check and now.
    }
  }

  /**
   * Quiet "Coupon saved: …" note (low-importance "coupons" channel) for a coupon the server saved
   * from a brand SMS; tapping it opens Deals. Callers check {@link #enabled} first.
   */
  @SuppressWarnings("deprecation") // Notification.Builder(Context) / setPriority for API 24-25
  static void coupon(Context c, String title, String code) {
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    if (nm == null) return;
    if (Build.VERSION.SDK_INT >= 26) {
      NotificationChannel coupons = new NotificationChannel(
          CHANNEL_COUPONS, c.getString(R.string.channel_coupons), NotificationManager.IMPORTANCE_LOW);
      coupons.setDescription(c.getString(R.string.channel_coupons_desc));
      nm.createNotificationChannel(coupons);
    }
    String t = clip(title, 120);
    String k = clip(code, 40);
    String message = k.isEmpty() || t.toLowerCase(Locale.ROOT).contains(k.toLowerCase(Locale.ROOT))
        ? c.getString(R.string.notif_coupon, t)
        : c.getString(R.string.notif_coupon_code, t, k);

    Intent open = new Intent(c, MainActivity.class)
        .setAction(MainActivity.ACTION_OPEN)
        .putExtra(MainActivity.EXTRA_OPEN, "#/deals")
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    int id = Prefs.nextNotificationId(c);
    PendingIntent tap = PendingIntent.getActivity(
        c, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

    Notification.Builder b = Build.VERSION.SDK_INT >= 26
        ? new Notification.Builder(c, CHANNEL_COUPONS)
        : new Notification.Builder(c).setPriority(Notification.PRIORITY_LOW);
    b.setSmallIcon(R.drawable.ic_stat_artha)
        .setColor(BRAND)
        .setContentTitle(c.getString(R.string.notif_title))
        .setContentText(message)
        .setStyle(new Notification.BigTextStyle().bigText(message))
        .setContentIntent(tap)
        .setAutoCancel(true)
        .setShowWhen(true)
        .setWhen(System.currentTimeMillis())
        .setCategory(Notification.CATEGORY_STATUS);
    try {
      nm.notify(id, b.build());
    } catch (SecurityException e) {
      // POST_NOTIFICATIONS was revoked between the check and now.
    }
  }

  /** Trims and caps server-provided text, never splitting a surrogate pair. */
  private static String clip(String s, int max) {
    if (s == null) return "";
    String t = s.trim();
    if (t.length() <= max) return t;
    int end = Character.isHighSurrogate(t.charAt(max - 1)) ? max - 1 : max;
    return t.substring(0, end).trim() + "\u2026";
  }
}
