package app.artha.android;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Phone reminders for Artha Health (medicines, water, workout, weigh-in), set by the web app with
 * {@code ArthaAndroid.setReminders(json)} and kept in the app's private storage, so they work
 * offline and without the page open.
 *
 * <p>Alarm strategy: one exact alarm ({@code setExactAndAllowWhileIdle}, RTC_WAKEUP) for the
 * earliest upcoming occurrence of any reminder or snooze. When it fires, {@link #check} shows every
 * occurrence due since the last run (never more than an hour late, see ReminderMath.windowStart) and
 * schedules the next one. It is re-armed after boot, time / time-zone changes, app updates and
 * whenever the app opens. Without exact-alarm access (Android 12 with the permission revoked) it
 * falls back to an inexact {@code setAndAllowWhileIdle}.
 *
 * <p>Medicine notifications (high-importance "Medicines" channel) have Taken / Snooze 10 min / Skip
 * actions; the rest use the default-importance "Health reminders" channel. Actions are queued for
 * the page ({@link #takeEvents}), emitted as {@code reminder-action} when the page is open, and
 * taken / skipped doses are also reported to the site ({@link DoseSync}).
 */
final class Reminders {
  private Reminders() {}

  static final String CHANNEL_MEDS = "meds";
  static final String CHANNEL_HEALTH = "health";

  static final String ACTION_ALARM = "app.artha.android.reminder.ALARM";
  static final String ACTION_TAKEN = "app.artha.android.reminder.TAKEN";
  static final String ACTION_SNOOZE = "app.artha.android.reminder.SNOOZE";
  static final String ACTION_SKIP = "app.artha.android.reminder.SKIP";

  static final String EXTRA_ID = "reminderId";
  static final String EXTRA_KIND = "kind";
  static final String EXTRA_MED_ID = "medId";
  static final String EXTRA_DATE = "date";
  static final String EXTRA_TIME = "time";
  static final String EXTRA_NOTIFICATION = "notificationId";

  /** Notification tag, so reminder ids never collide with capture notification ids. */
  static final String TAG = "artha-reminder";
  private static final String FILE = "reminders";
  private static final String KEY_LIST = "list";
  private static final String KEY_LAST_RUN = "lastRun";
  private static final String KEY_NEXT = "nextAt";
  private static final String KEY_SNOOZES = "snoozes";
  private static final String KEY_EVENTS = "events";
  private static final int EVENTS_CAP = 100;
  private static final int SNOOZES_CAP = 50;
  /** At most this many notifications are posted by one alarm (e.g. after the phone was off). */
  private static final int MAX_POSTS_PER_RUN = 20;
  private static final int BRAND = 0xFF0E5A4A;
  private static final Object LOCK = new Object();

  static SharedPreferences prefs(Context c) {
    return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
  }

  static List<ReminderMath.Reminder> load(Context c) {
    return ReminderMath.fromStored(prefs(c).getString(KEY_LIST, null));
  }

  static int count(Context c) {
    return load(c).size();
  }

  /**
   * Replaces the reminder list (an empty list turns phone reminders off), drops snoozes of removed
   * reminders and schedules the next alarm. Nothing that is already due fires immediately.
   */
  static void save(Context c, List<ReminderMath.Reminder> reminders) {
    synchronized (LOCK) {
      SharedPreferences p = prefs(c);
      List<Object> keep = new ArrayList<>();
      for (Object o : array(p.getString(KEY_SNOOZES, null))) {
        if (o instanceof Map && find(reminders, str(((Map<?, ?>) o).get("id"))) != null) keep.add(o);
      }
      p.edit()
          .putString(KEY_LIST, ReminderMath.toJson(reminders))
          .putLong(KEY_LAST_RUN, System.currentTimeMillis() + ReminderMath.GRACE_MS)
          .putString(KEY_SNOOZES, MiniJson.stringify(keep))
          .commit();
    }
    if (!reminders.isEmpty()) ensureChannels(c);
    scheduleNext(c);
  }

  /**
   * The alarm fired (or the phone booted, the clock or time zone changed, the app was updated):
   * shows what is due and schedules the next alarm.
   */
  static void check(Context c) {
    TimeZone tz = TimeZone.getDefault();
    long now = System.currentTimeMillis();
    List<ReminderMath.Occurrence> due = new ArrayList<>();
    List<ReminderMath.Occurrence> snoozed = new ArrayList<>();
    synchronized (LOCK) {
      SharedPreferences p = prefs(c);
      List<ReminderMath.Reminder> list = ReminderMath.fromStored(p.getString(KEY_LIST, null));
      long from = ReminderMath.windowStart(p.getLong(KEY_LAST_RUN, 0L), now);
      long to = now + ReminderMath.GRACE_MS;
      for (ReminderMath.Reminder r : list) due.addAll(ReminderMath.due(r, from, to, tz, 5));
      List<Object> keep = new ArrayList<>();
      for (Object o : array(p.getString(KEY_SNOOZES, null))) {
        if (!(o instanceof Map)) continue;
        Map<?, ?> s = (Map<?, ?>) o;
        long at = num(s.get("at"));
        if (at > to) {
          keep.add(o);
          continue;
        }
        ReminderMath.Reminder r = find(list, str(s.get("id")));
        String date = str(s.get("date"));
        String time = str(s.get("time"));
        if (r != null && at > now - ReminderMath.LATE_LIMIT_MS
            && CivilTime.parseDate(date) != CivilTime.NO_DAY && CivilTime.parseTime(time) >= 0) {
          snoozed.add(new ReminderMath.Occurrence(r, date, time, at));
        }
      }
      p.edit().putLong(KEY_LAST_RUN, to).putString(KEY_SNOOZES, MiniJson.stringify(keep)).commit();
    }
    Collections.sort(due, new Comparator<ReminderMath.Occurrence>() {
      @Override
      public int compare(ReminderMath.Occurrence a, ReminderMath.Occurrence b) {
        return Long.compare(a.at, b.at);
      }
    });
    int posted = 0;
    for (ReminderMath.Occurrence o : due) {
      if (posted++ >= MAX_POSTS_PER_RUN) break;
      post(c, o, false);
    }
    for (ReminderMath.Occurrence o : snoozed) post(c, o, true);
    scheduleNext(c);
  }

  /** Arms the one exact alarm for the earliest upcoming reminder or snooze (or cancels it). */
  static void scheduleNext(Context c) {
    TimeZone tz = TimeZone.getDefault();
    long now = System.currentTimeMillis();
    long next;
    synchronized (LOCK) {
      SharedPreferences p = prefs(c);
      long lastRun = p.getLong(KEY_LAST_RUN, 0L);
      // Occurrences up to lastRun were shown already; a lastRun far ahead means the clock went back.
      long after = lastRun > now && lastRun <= now + ReminderMath.GRACE_MS ? lastRun : now;
      next = ReminderMath.nextTrigger(ReminderMath.fromStored(p.getString(KEY_LIST, null)), after, tz);
      for (Object o : array(p.getString(KEY_SNOOZES, null))) {
        if (!(o instanceof Map)) continue;
        long at = Math.max(num(((Map<?, ?>) o).get("at")), now + 1000L); // overdue: right away
        if (next < 0 || at < next) next = at;
      }
      p.edit().putLong(KEY_NEXT, next).apply();
    }
    AlarmManager am = c.getSystemService(AlarmManager.class);
    if (am == null) return;
    PendingIntent alarm = alarmIntent(c);
    if (next < 0) {
      am.cancel(alarm);
      return;
    }
    try {
      if (canScheduleExact(c)) {
        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, alarm);
        return;
      }
    } catch (SecurityException e) {
      // exact-alarm access was revoked between the check and the call
    }
    try {
      am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, alarm);
    } catch (RuntimeException e) {
      // too many alarms / no alarm service: the next app open or boot re-arms it
    }
  }

  /** Exact alarms are allowed (always below Android 12; USE_EXACT_ALARM on 13+). */
  static boolean canScheduleExact(Context c) {
    if (Build.VERSION.SDK_INT < 31) return true;
    AlarmManager am = c.getSystemService(AlarmManager.class);
    return am != null && am.canScheduleExactAlarms();
  }

  private static PendingIntent alarmIntent(Context c) {
    Intent i = new Intent(c, ReminderReceiver.class).setAction(ACTION_ALARM);
    return PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
  }

  // --------------------------------------------------------------------------- notification --

  static void ensureChannels(Context c) {
    if (Build.VERSION.SDK_INT < 26) return;
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    if (nm == null) return;
    NotificationChannel meds = new NotificationChannel(
        CHANNEL_MEDS, c.getString(R.string.channel_meds), NotificationManager.IMPORTANCE_HIGH);
    meds.setDescription(c.getString(R.string.channel_meds_desc));
    meds.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
    NotificationChannel health = new NotificationChannel(
        CHANNEL_HEALTH, c.getString(R.string.channel_health), NotificationManager.IMPORTANCE_DEFAULT);
    health.setDescription(c.getString(R.string.channel_health_desc));
    nm.createNotificationChannel(meds);
    nm.createNotificationChannel(health);
  }

  /** Notifications are allowed for the app (POST_NOTIFICATIONS on 13+ and the app's system toggle). */
  static boolean notificationsAllowed(Context c) {
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    return nm != null && nm.areNotificationsEnabled();
  }

  /** A reminder channel the user switched off in system settings (false if it doesn't exist yet). */
  static boolean channelBlocked(Context c, String channel) {
    if (Build.VERSION.SDK_INT < 26) return false;
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    NotificationChannel ch = nm == null ? null : nm.getNotificationChannel(channel);
    return ch != null && ch.getImportance() == NotificationManager.IMPORTANCE_NONE;
  }

  @SuppressWarnings("deprecation") // Notification.Builder(Context) / setPriority / setDefaults for API 24-25
  static void post(Context c, ReminderMath.Occurrence o, boolean snoozed) {
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    if (nm == null || !nm.areNotificationsEnabled()) return; // respects POST_NOTIFICATIONS
    ensureChannels(c);
    ReminderMath.Reminder r = o.reminder;
    boolean med = r.isMed();
    int id = ReminderMath.notificationId(r.id, r.kind, o.date, o.time);
    String title = r.title.isEmpty() ? c.getString(defaultTitle(r.kind)) : r.title;
    String text = med ? c.getString(R.string.reminder_dose_at, o.time) : "";
    if (!r.body.isEmpty()) text = text.isEmpty() ? r.body : text + " \u00b7 " + r.body;
    if (snoozed) text = text.isEmpty() ? c.getString(R.string.reminder_snoozed) : c.getString(R.string.reminder_snoozed) + " \u00b7 " + text;

    Intent open = new Intent(c, MainActivity.class)
        .setAction(MainActivity.ACTION_OPEN_HEALTH)
        .putExtra(MainActivity.EXTRA_PAGE, MainActivity.PAGE_HEALTH)
        .putExtra(MainActivity.EXTRA_OPEN, ReminderMath.routeFor(r.kind))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
    PendingIntent tap = PendingIntent.getActivity(
        c, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

    // Lock screen: no medicine names or details, just "Medicine reminder" / "Health reminder".
    Notification.Builder pub = builder(c, med)
        .setSmallIcon(R.drawable.ic_stat_artha)
        .setColor(BRAND)
        .setContentTitle(c.getString(med ? R.string.reminder_public_med : R.string.reminder_public_health));

    Notification.Builder b = builder(c, med)
        .setSmallIcon(R.drawable.ic_stat_artha)
        .setColor(BRAND)
        .setContentTitle(title)
        .setContentIntent(tap)
        .setAutoCancel(true)
        .setShowWhen(true)
        .setWhen(o.at)
        .setCategory(Notification.CATEGORY_REMINDER)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setPublicVersion(pub.build());
    if (!text.isEmpty()) b.setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text));
    if (med) {
      b.addAction(action(c, ACTION_TAKEN, R.string.action_taken, r, o, id));
      b.addAction(action(c, ACTION_SNOOZE, R.string.action_snooze, r, o, id));
      b.addAction(action(c, ACTION_SKIP, R.string.action_skip, r, o, id));
    }
    if (Build.VERSION.SDK_INT < 26) b.setDefaults(Notification.DEFAULT_ALL);
    try {
      nm.notify(TAG, id, b.build());
    } catch (RuntimeException e) {
      // POST_NOTIFICATIONS revoked between the check and now
    }
  }

  @SuppressWarnings("deprecation")
  private static Notification.Builder builder(Context c, boolean med) {
    if (Build.VERSION.SDK_INT >= 26) return new Notification.Builder(c, med ? CHANNEL_MEDS : CHANNEL_HEALTH);
    return new Notification.Builder(c).setPriority(med ? Notification.PRIORITY_HIGH : Notification.PRIORITY_DEFAULT);
  }

  private static Notification.Action action(Context c, String action, int label, ReminderMath.Reminder r,
      ReminderMath.Occurrence o, int notificationId) {
    Intent i = new Intent(c, ReminderReceiver.class)
        .setAction(action)
        .setData(Uri.parse("artha-reminder://dose/" + notificationId)) // one PendingIntent per notification
        .putExtra(EXTRA_ID, r.id)
        .putExtra(EXTRA_KIND, r.kind)
        .putExtra(EXTRA_MED_ID, r.medId)
        .putExtra(EXTRA_DATE, o.date)
        .putExtra(EXTRA_TIME, o.time)
        .putExtra(EXTRA_NOTIFICATION, notificationId);
    PendingIntent pi = PendingIntent.getBroadcast(
        c, notificationId, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    return new Notification.Action.Builder(
        Icon.createWithResource(c, R.drawable.ic_stat_artha), c.getString(label), pi).build();
  }

  private static int defaultTitle(String kind) {
    switch (kind) {
      case ReminderMath.KIND_MED:
        return R.string.reminder_med_default;
      case ReminderMath.KIND_WORKOUT:
        return R.string.reminder_workout_default;
      case ReminderMath.KIND_WEIGH:
        return R.string.reminder_weigh_default;
      default:
        return R.string.reminder_water_default;
    }
  }

  // -------------------------------------------------------------------------------- actions --

  /**
   * Taken / Snooze / Skip from a medicine notification: clears it, queues the event for the page
   * (and emits it if the page is open), snoozes, and queues a dose report for taken / skipped.
   * Returns true when a dose report was queued (the caller sends it in the background).
   */
  static boolean onAction(Context c, Intent intent) {
    String action = intent.getAction();
    String id = intent.getStringExtra(EXTRA_ID);
    String kind = intent.getStringExtra(EXTRA_KIND);
    String medId = intent.getStringExtra(EXTRA_MED_ID);
    String date = intent.getStringExtra(EXTRA_DATE);
    String time = intent.getStringExtra(EXTRA_TIME);
    if (id == null || kind == null || CivilTime.parseDate(date) == CivilTime.NO_DAY || CivilTime.parseTime(time) < 0) {
      return false;
    }
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    if (nm != null) nm.cancel(TAG, intent.getIntExtra(EXTRA_NOTIFICATION, ReminderMath.notificationId(id, kind, date, time)));

    String what = ACTION_TAKEN.equals(action) ? ReminderMath.ACTION_TAKEN
        : ACTION_SKIP.equals(action) ? ReminderMath.ACTION_SKIPPED : ReminderMath.ACTION_SNOOZED;
    long now = System.currentTimeMillis();
    TimeZone tz = TimeZone.getDefault();
    Map<String, Object> event = ReminderMath.event(id, kind, medId, date, time, what, now, tz);
    synchronized (LOCK) {
      SharedPreferences p = prefs(c);
      List<Object> snoozes = new ArrayList<>();
      for (Object o : array(p.getString(KEY_SNOOZES, null))) {
        if (!(o instanceof Map)) continue;
        Map<?, ?> s = (Map<?, ?>) o;
        boolean sameDose = id.equals(str(s.get("id"))) && date.equals(str(s.get("date"))) && time.equals(str(s.get("time")));
        if (!sameDose) snoozes.add(o); // acting on a dose replaces its earlier snooze
      }
      if (ReminderMath.ACTION_SNOOZED.equals(what)) {
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("id", id);
        s.put("date", date);
        s.put("time", time);
        s.put("at", ReminderMath.snoozeUntil(now));
        snoozes.add(s);
        while (snoozes.size() > SNOOZES_CAP) snoozes.remove(0);
      }
      List<Object> events = array(p.getString(KEY_EVENTS, null));
      events.add(event);
      while (events.size() > EVENTS_CAP) events.remove(0);
      p.edit()
          .putString(KEY_SNOOZES, MiniJson.stringify(snoozes))
          .putString(KEY_EVENTS, MiniJson.stringify(events))
          .commit();
    }
    if (ReminderMath.ACTION_SNOOZED.equals(what)) scheduleNext(c);
    MainActivity.deliverReminderEvent(event);
    if (ReminderMath.KIND_MED.equals(kind) && medId != null && !medId.isEmpty()
        && !ReminderMath.ACTION_SNOOZED.equals(what)) {
      DoseSync.enqueue(c, ReminderMath.doseBody(medId, date, time, what, now, tz));
      return true;
    }
    return false;
  }

  /** takeReminderEvents(): the queued actions as a JSON array (oldest first); the queue is cleared. */
  static String takeEvents(Context c) {
    synchronized (LOCK) {
      SharedPreferences p = prefs(c);
      String raw = p.getString(KEY_EVENTS, null);
      List<Object> events = array(raw);
      if (raw != null) p.edit().remove(KEY_EVENTS).commit();
      return MiniJson.stringify(events);
    }
  }

  /** reminderInfo(): {exact, notifications, channels:{meds, health}, count, next}. */
  static JSONObject info(Context c) throws JSONException {
    JSONObject o = new JSONObject();
    o.put("exact", canScheduleExact(c));
    o.put("notifications", notificationsAllowed(c));
    JSONObject channels = new JSONObject();
    channels.put("meds", !channelBlocked(c, CHANNEL_MEDS));
    channels.put("health", !channelBlocked(c, CHANNEL_HEALTH));
    o.put("channels", channels);
    o.put("count", count(c));
    long next = prefs(c).getLong(KEY_NEXT, -1L);
    o.put("next", next > 0 ? CivilTime.iso(next, TimeZone.getDefault()) : JSONObject.NULL);
    return o;
  }

  // -------------------------------------------------------------------------------- helpers --

  private static ReminderMath.Reminder find(List<ReminderMath.Reminder> list, String id) {
    if (id == null) return null;
    for (ReminderMath.Reminder r : list) if (r.id.equals(id)) return r;
    return null;
  }

  private static List<Object> array(String raw) {
    if (raw == null || raw.isEmpty()) return new ArrayList<>();
    try {
      Object v = MiniJson.parse(raw);
      if (v instanceof List) return new ArrayList<Object>((List<?>) v);
    } catch (IllegalArgumentException e) {
      // corrupt: start over
    }
    return new ArrayList<>();
  }

  private static String str(Object v) {
    return v instanceof String ? (String) v : null;
  }

  private static long num(Object v) {
    return v instanceof Number ? ((Number) v).longValue() : 0L;
  }
}
