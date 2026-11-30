package app.artha.android;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Receives incoming SMS (manifest-registered, guarded by BROADCAST_SMS). Messages that pass the
 * on-device {@link SmsFilter} are forwarded to the connected Artha site; so are brand coupons that
 * pass {@link OfferFilter}, only if the user opted in. Nothing happens when the app is not
 * connected. Message text is never logged.
 */
public class SmsReceiver extends BroadcastReceiver {
  /** Do not start a new upload after this long inside onReceive (the rest waits in the queue). */
  private static final long SEND_WINDOW_MS = 4_000L;

  @Override
  public void onReceive(Context context, Intent intent) {
    if (intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
    final Context app = context.getApplicationContext();
    if (!Prefs.isConnected(app)) return;

    SmsMessage[] parts;
    try {
      parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
    } catch (RuntimeException e) {
      return;
    }
    if (parts == null || parts.length == 0) return;

    // Multipart SMS arrive as several PDUs: group by sender and join the bodies in order.
    Map<String, StringBuilder> bodies = new LinkedHashMap<>();
    Map<String, Long> stamps = new LinkedHashMap<>();
    for (SmsMessage part : parts) {
      if (part == null) continue;
      String sender = part.getDisplayOriginatingAddress();
      if (sender == null) sender = "";
      String body = part.getDisplayMessageBody();
      StringBuilder sb = bodies.get(sender);
      if (sb == null) {
        sb = new StringBuilder();
        bodies.put(sender, sb);
        stamps.put(sender, part.getTimestampMillis());
      }
      if (body != null) sb.append(body);
    }

    // Transaction alerts go through SmsFilter as before. Only if the user opted in to coupons from
    // brand SMS, a message that isn't a transaction may still go as an offer (OfferFilter).
    final boolean offers = Prefs.offerSms(app);
    final ArrayList<Forwarder.Sms> captures = new ArrayList<>();
    for (Map.Entry<String, StringBuilder> e : bodies.entrySet()) {
      String text = e.getValue().toString();
      Long stamp = stamps.get(e.getKey());
      long receivedAt = stamp == null ? 0L : stamp;
      if (SmsFilter.isLikelyTransaction(e.getKey(), text)) {
        captures.add(new Forwarder.Sms(text, e.getKey(), receivedAt));
      } else if (OfferFilter.isOffer(offers, e.getKey(), text)) {
        captures.add(new Forwarder.Sms(text, e.getKey(), receivedAt, Forwarder.KIND_OFFER));
      }
    }
    if (captures.isEmpty()) return;

    final PendingResult pending = goAsync();
    final long deadline = System.currentTimeMillis() + SEND_WINDOW_MS;
    new Thread(() -> {
      try {
        Forwarder.capture(app, captures, deadline);
      } catch (RuntimeException ignored) {
        // Never crash the SMS broadcast; the queued copy is retried later.
      } finally {
        pending.finish();
      }
    }, "artha-sms").start();
  }
}
