package app.artha.android;

import android.app.Notification;
import android.content.ComponentName;
import android.content.Context;
import android.os.Bundle;
import android.os.Parcelable;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.Collections;

/**
 * Reads notifications of the LinkedIn app - and only that app - for Artha Jobs, when the user turned
 * it on in Artha and allowed Artha in Android's "Device &amp; app notifications". Everything else is
 * dropped on the first line, unread. What passes {@link LinkedInFilter} goes to the user's own site
 * through {@link Forwarder}, like bank SMS. While the option is off the service asks Android not to
 * be connected at all.
 */
public final class LinkedInListener extends NotificationListenerService {
  /** Shared by restarts of the service within one process, so re-posted notifications aren't resent. */
  private static final LinkedInFilter FILTER = new LinkedInFilter();

  @Override
  public void onListenerConnected() {
    if (!Prefs.linkedIn(this)) requestUnbind();
  }

  @Override
  public void onNotificationPosted(StatusBarNotification sbn) {
    if (sbn == null || !LinkedInFilter.PACKAGE.equals(sbn.getPackageName())) return;
    if (!Prefs.linkedIn(this) || !Prefs.isConnected(this)) return;
    Notification n = sbn.getNotification();
    if (n == null || (n.flags & (Notification.FLAG_GROUP_SUMMARY | Notification.FLAG_ONGOING_EVENT
        | Notification.FLAG_FOREGROUND_SERVICE)) != 0) {
      return;
    }
    final String title;
    final String text;
    try {
      Bundle x = n.extras == null ? Bundle.EMPTY : n.extras;
      title = LinkedInFilter.clip(string(x, Notification.EXTRA_TITLE), LinkedInFilter.MAX_TITLE);
      text = LinkedInFilter.clip(textOf(x), LinkedInFilter.MAX_TEXT);
    } catch (RuntimeException e) {
      return; // malformed extras
    }
    final long at = sbn.getPostTime() > 0 ? sbn.getPostTime() : System.currentTimeMillis();
    if (!LinkedInFilter.isNews(title, text) || !FILTER.isNew(title, text, System.currentTimeMillis())) return;
    final Context app = getApplicationContext();
    new Thread(() -> Forwarder.capture(app,
        Collections.singletonList(new Forwarder.Sms(text.isEmpty() ? title : text, title, at, Forwarder.KIND_LINKEDIN)),
        System.currentTimeMillis() + 20_000L), "artha-linkedin").start();
  }

  /** The longest text the notification carries: the last chat message, the expanded text, or the line. */
  @SuppressWarnings("deprecation") // the typed getParcelableArray needs API 33
  private static String textOf(Bundle x) {
    Parcelable[] messages = x.getParcelableArray(Notification.EXTRA_MESSAGES);
    if (messages != null && messages.length > 0 && messages[messages.length - 1] instanceof Bundle) {
      CharSequence last = ((Bundle) messages[messages.length - 1]).getCharSequence("text");
      if (last != null && last.length() > 0) return last.toString();
    }
    String big = string(x, Notification.EXTRA_BIG_TEXT);
    String line = string(x, Notification.EXTRA_TEXT);
    if (big.length() > line.length()) return big;
    if (!line.isEmpty()) return line;
    CharSequence[] lines = x.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
    if (lines == null) return "";
    StringBuilder all = new StringBuilder();
    for (CharSequence l : lines) {
      if (l != null) all.append(all.length() == 0 ? "" : "\n").append(l);
    }
    return all.toString();
  }

  private static String string(Bundle x, String key) {
    CharSequence s = x.getCharSequence(key);
    return s == null ? "" : s.toString();
  }

  static ComponentName component(Context c) {
    return new ComponentName(c, LinkedInListener.class);
  }

  /** Whether the user allowed Artha in Android's notification access list. */
  static boolean hasAccess(Context c) {
    String on = Settings.Secure.getString(c.getContentResolver(), "enabled_notification_listeners");
    if (on == null) return false;
    ComponentName me = component(c);
    for (String s : on.split(":")) {
      if (me.equals(ComponentName.unflattenFromString(s))) return true;
    }
    return false;
  }

  /** Connects or disconnects the service after the option changed. */
  static void apply(Context c) {
    if (Prefs.linkedIn(c) && hasAccess(c)) requestRebind(component(c));
  }
}
