package app.artha.android;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Reminder alarms and notification actions (explicit intents from the app's own PendingIntents),
 * plus the system broadcasts that require re-arming the alarm: boot, app update, clock and
 * time-zone changes, and exact-alarm permission changes. Not exported: other apps can't send to it;
 * the system's protected broadcasts are still delivered.
 */
public class ReminderReceiver extends BroadcastReceiver {
  /** Don't start a new dose upload after this long inside onReceive (the rest is retried later). */
  private static final long SEND_WINDOW_MS = 8_000L;

  @Override
  public void onReceive(Context context, Intent intent) {
    if (intent == null || intent.getAction() == null) return;
    final Context app = context.getApplicationContext();
    switch (intent.getAction()) {
      case Reminders.ACTION_ALARM:
      case Intent.ACTION_BOOT_COMPLETED:
      case Intent.ACTION_MY_PACKAGE_REPLACED:
      case Intent.ACTION_TIME_CHANGED:
      case Intent.ACTION_TIMEZONE_CHANGED:
      case "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED":
        try {
          Reminders.check(app); // shows what is due (at most an hour late), then re-arms the alarm
        } catch (RuntimeException ignored) {
          // never crash a system broadcast; the next app open re-arms the alarm
        }
        return;
      case Reminders.ACTION_TAKEN:
      case Reminders.ACTION_SNOOZE:
      case Reminders.ACTION_SKIP:
        boolean report;
        try {
          report = Reminders.onAction(app, intent);
        } catch (RuntimeException e) {
          return;
        }
        if (!report) return;
        final PendingResult pending = goAsync();
        final long deadline = System.currentTimeMillis() + SEND_WINDOW_MS;
        new Thread(() -> {
          try {
            if (DoseSync.flush(app, deadline)) QueueJobService.schedule(app);
          } catch (RuntimeException ignored) {
            // the queued report is retried by QueueJobService or when Artha opens
          } finally {
            pending.finish();
          }
        }, "artha-dose").start();
        return;
      default:
        // ignore anything else
    }
  }
}
