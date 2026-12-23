package app.artha.android;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Sends captured SMS (and, for Artha Jobs, LinkedIn notifications) to the user's own Artha site (POST JSON to the saved capture URL), with a
 * small persisted retry queue for offline / 5xx moments. Never logs message text.
 *
 * <p>Three kinds share the queue: transaction alerts ({@link SmsFilter}; body {text, sender,
 * receivedStamp}) and, only when the user opted in, brand coupons ({@link OfferFilter}; body {text,
 * sender, receivedAt, kind:"offer"}) and LinkedIn notifications ({@link LinkedInFilter}; body {text,
 * title, receivedAt, kind:"linkedin"}). Coupons and LinkedIn news are evicted first when the queue
 * is full, so they never push transactions out.
 */
final class Forwarder {
  private Forwarder() {}

  static final String KEY_REJECTED = "Capture key rejected \u2014 open Artha to reconnect";
  /** Queue / request "kind" of a brand coupon; transactions carry no kind. */
  static final String KIND_OFFER = "offer";
  /** Queue / request "kind" of a LinkedIn notification; its title travels in {@link Sms#sender}. */
  static final String KIND_LINKEDIN = "linkedin";

  private static final int QUEUE_CAP = 200;
  /** At most this many coupons and LinkedIn items wait in the queue; the oldest is dropped first. */
  private static final int EXTRA_QUEUE_CAP = 60;
  private static final int MAX_ATTEMPTS = 30;
  private static final int TIMEOUT_MS = 8000;
  private static final int MAX_REPLY_BYTES = 64 * 1024;

  private static final int SENT = 0;
  private static final int DROPPED = 1;
  private static final int RETRY = 2;

  private static final Object QUEUE_LOCK = new Object();
  private static final AtomicBoolean FLUSHING = new AtomicBoolean(false);

  /** One received SMS (multipart bodies already joined). */
  static final class Sms {
    final String text;
    final String sender;
    final long receivedAt;
    /** "" for a transaction alert, else {@link #KIND_OFFER} or {@link #KIND_LINKEDIN}. */
    final String kind;

    Sms(String text, String sender, long receivedAt) {
      this(text, sender, receivedAt, "");
    }

    Sms(String text, String sender, long receivedAt, String kind) {
      this.text = text;
      this.sender = sender == null ? "" : sender;
      this.receivedAt = receivedAt > 0 ? receivedAt : System.currentTimeMillis();
      this.kind = kind == null ? "" : kind;
    }
  }

  // ---------------------------------------------------------------------------- entry points --

  /**
   * Called on SmsReceiver's goAsync() thread. Each message is persisted first, then sent in order;
   * anything that cannot be delivered now stays queued and a JobScheduler retry is scheduled.
   */
  static void capture(Context ctx, List<Sms> messages, long deadlineMillis) {
    for (Sms m : messages) enqueue(ctx, m);
    if (flush(ctx, deadlineMillis)) QueueJobService.schedule(ctx);
  }

  /** Flushes the queue off the UI thread (used when MainActivity resumes). */
  static void flushInBackground(Context context) {
    final Context app = context.getApplicationContext();
    if (!Prefs.isConnected(app) || queueSize(app) == 0) return;
    new Thread(() -> {
      if (flush(app, System.currentTimeMillis() + 60_000L)) QueueJobService.schedule(app);
    }, "artha-flush").start();
  }

  /** Sends queued captures oldest-first. Returns true when something is left for a later retry. */
  static boolean flush(Context ctx, long deadlineMillis) {
    do {
      if (!FLUSHING.compareAndSet(false, true)) return true; // another flush is running
      boolean more;
      try {
        more = drain(ctx, deadlineMillis);
      } finally {
        FLUSHING.set(false);
      }
      if (more) return true;
      // Re-check after releasing the flag: a capture may have been queued while we were finishing.
    } while (Prefs.isConnected(ctx) && queueSize(ctx) > 0 && System.currentTimeMillis() < deadlineMillis);
    return Prefs.isConnected(ctx) && queueSize(ctx) > 0;
  }

  private static boolean drain(Context ctx, long deadlineMillis) {
    while (true) {
      String endpoint = Prefs.endpoint(ctx);
      if (endpoint == null) {
        clearQueue(ctx);
        return false;
      }
      JSONObject item = peek(ctx);
      if (item == null) return false;
      if ((isOffer(item) && !Prefs.offerSms(ctx)) || (isLinkedIn(item) && !Prefs.linkedIn(ctx))) {
        remove(ctx, item.optString("id")); // turned off meanwhile: never send it
        continue;
      }
      if (System.currentTimeMillis() >= deadlineMillis || !isOnline(ctx)) return true;

      String id = item.optString("id");
      int outcome = send(ctx, endpoint, item);
      if (outcome == RETRY) {
        if (bumpAttempts(ctx, id) < MAX_ATTEMPTS) return true;
        // Give up on a message that has failed for days rather than block the queue forever.
      }
      remove(ctx, id);
    }
  }

  // ------------------------------------------------------------------------------- network --

  private static int send(Context ctx, String endpoint, JSONObject item) {
    HttpURLConnection conn = null;
    try {
      boolean offer = isOffer(item);
      boolean linkedIn = isLinkedIn(item);
      long received = item.optLong("receivedStamp", System.currentTimeMillis());
      JSONObject body = new JSONObject();
      body.put("text", item.optString("text", ""));
      body.put(linkedIn ? "title" : "sender", item.optString("sender", ""));
      if (offer || linkedIn) {
        body.put("receivedAt", received);
        body.put("kind", offer ? KIND_OFFER : KIND_LINKEDIN);
      } else {
        body.put("receivedStamp", received);
      }
      byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);

      conn = (HttpURLConnection) new URL(endpoint).openConnection();
      conn.setConnectTimeout(TIMEOUT_MS);
      conn.setReadTimeout(TIMEOUT_MS);
      conn.setInstanceFollowRedirects(false);
      conn.setUseCaches(false);
      conn.setDoOutput(true);
      conn.setRequestMethod("POST");
      conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
      conn.setRequestProperty("Accept", "application/json");
      conn.setRequestProperty("User-Agent",
          "ArthaAndroid/" + Config.VERSION_NAME + " (Android " + Build.VERSION.RELEASE + ")");
      conn.setFixedLengthStreamingMode(bytes.length);
      try (OutputStream out = conn.getOutputStream()) {
        out.write(bytes);
      }

      int status = conn.getResponseCode();
      if (status >= 200 && status < 300) {
        JSONObject reply = parse(read(conn.getInputStream()));
        if (offer) {
          offerDelivered(ctx, reply);
        } else if (!linkedIn) { // LinkedIn already showed its own notification: stay quiet
          delivered(ctx, reply);
        }
        return SENT;
      }
      if (status >= 400 && status < 500 && status != 408 && status != 429) {
        // 401 "invalid capture key" and friends: retrying will not help. A coupon the server can't
        // use (any other 4xx) is dropped quietly, so the capture status keeps describing transactions.
        if ((!offer && !linkedIn) || status == 401 || status == 403) {
          Prefs.setLastMessage(ctx, KEY_REJECTED);
        }
        return DROPPED;
      }
      return RETRY; // 5xx, 408, 429, unexpected 1xx/3xx
    } catch (IOException | JSONException | RuntimeException e) {
      return RETRY; // offline, timeout, TLS failure...
    } finally {
      if (conn != null) conn.disconnect();
    }
  }

  /** Server reply: { ok, message, level: ok|warn|over, ignored?, duplicate? }. */
  private static void delivered(Context ctx, JSONObject reply) {
    boolean ok = reply.optBoolean("ok", false);
    String message = string(reply, "message");
    if (message.isEmpty()) message = string(reply, "error");
    String level = string(reply, "level");
    boolean ignored = reply.optBoolean("ignored", false);
    boolean duplicate = reply.optBoolean("duplicate", false);
    Prefs.recordForward(ctx, message);
    if (ok && !ignored && !duplicate && !message.isEmpty() && Notifier.enabled(ctx)) {
      Notifier.capture(ctx, message, level);
    }
  }

  /**
   * Coupon reply: { ok, offer: { title, code, validUntil, platform } } or { ok, ignored }. Quiet
   * unless the server saved a coupon with a title (then "Coupon saved: …", if notifications are on).
   * The transaction capture status (lastForwardAt / lastMessage / forwarded) is not touched.
   */
  private static void offerDelivered(Context ctx, JSONObject reply) {
    if (!reply.optBoolean("ok", false) || reply.optBoolean("ignored", false)
        || reply.optBoolean("duplicate", false)) {
      return;
    }
    JSONObject offer = reply.optJSONObject("offer");
    String title = string(offer, "title").trim();
    if (!title.isEmpty() && Notifier.enabled(ctx)) {
      Notifier.coupon(ctx, title, string(offer, "code").trim());
    }
  }

  private static String string(JSONObject o, String key) {
    if (o == null || !o.has(key) || o.isNull(key)) return "";
    Object v = o.opt(key);
    return v == null ? "" : String.valueOf(v);
  }

  private static JSONObject parse(String s) {
    try {
      return new JSONObject(s);
    } catch (JSONException | RuntimeException e) {
      return new JSONObject();
    }
  }

  private static String read(InputStream in) throws IOException {
    if (in == null) return "";
    try (InputStream is = in) {
      ByteArrayOutputStream buf = new ByteArrayOutputStream();
      byte[] chunk = new byte[4096];
      int n;
      while ((n = is.read(chunk)) != -1) {
        buf.write(chunk, 0, n);
        if (buf.size() > MAX_REPLY_BYTES) break;
      }
      return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }
  }

  static boolean isOnline(Context ctx) {
    try {
      ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
      if (cm == null) return true;
      Network network = cm.getActiveNetwork();
      if (network == null) return false;
      NetworkCapabilities caps = cm.getNetworkCapabilities(network);
      return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    } catch (RuntimeException e) {
      return true;
    }
  }

  // --------------------------------------------------------------------------------- queue --

  static int queueSize(Context ctx) {
    synchronized (QUEUE_LOCK) {
      return load(ctx).length();
    }
  }

  static void clearQueue(Context ctx) {
    synchronized (QUEUE_LOCK) {
      Prefs.get(ctx).edit().remove(Prefs.QUEUE).commit();
    }
  }

  private static void enqueue(Context ctx, Sms m) {
    synchronized (QUEUE_LOCK) {
      JSONArray queue = load(ctx);
      try {
        JSONObject item = new JSONObject();
        item.put("id", UUID.randomUUID().toString());
        item.put("text", m.text);
        item.put("sender", m.sender);
        item.put("receivedStamp", m.receivedAt);
        item.put("attempts", 0);
        if (!m.kind.isEmpty()) item.put("kind", m.kind);
        queue.put(item);
      } catch (JSONException e) {
        return;
      }
      // Over a cap: drop the oldest coupon or LinkedIn item first (they never push transactions
      // out), otherwise the oldest message.
      while (queue.length() > QUEUE_CAP || countExtras(queue) > EXTRA_QUEUE_CAP) {
        int oldestExtra = firstExtra(queue);
        queue.remove(oldestExtra >= 0 ? oldestExtra : 0);
      }
      save(ctx, queue);
    }
  }

  private static boolean isOffer(JSONObject item) {
    return item != null && KIND_OFFER.equals(item.optString("kind"));
  }

  private static boolean isLinkedIn(JSONObject item) {
    return item != null && KIND_LINKEDIN.equals(item.optString("kind"));
  }

  private static boolean isExtra(JSONObject item) {
    return isOffer(item) || isLinkedIn(item);
  }

  private static int firstExtra(JSONArray queue) {
    for (int i = 0; i < queue.length(); i++) {
      if (isExtra(queue.optJSONObject(i))) return i;
    }
    return -1;
  }

  private static int countExtras(JSONArray queue) {
    int n = 0;
    for (int i = 0; i < queue.length(); i++) {
      if (isExtra(queue.optJSONObject(i))) n++;
    }
    return n;
  }

  private static JSONObject peek(Context ctx) {
    synchronized (QUEUE_LOCK) {
      JSONArray queue = load(ctx);
      return queue.length() == 0 ? null : queue.optJSONObject(0);
    }
  }

  private static void remove(Context ctx, String id) {
    synchronized (QUEUE_LOCK) {
      JSONArray queue = load(ctx);
      for (int i = 0; i < queue.length(); i++) {
        JSONObject item = queue.optJSONObject(i);
        if (item == null || id.equals(item.optString("id"))) {
          queue.remove(i);
          save(ctx, queue);
          return;
        }
      }
    }
  }

  private static int bumpAttempts(Context ctx, String id) {
    synchronized (QUEUE_LOCK) {
      JSONArray queue = load(ctx);
      for (int i = 0; i < queue.length(); i++) {
        JSONObject item = queue.optJSONObject(i);
        if (item != null && id.equals(item.optString("id"))) {
          int attempts = item.optInt("attempts", 0) + 1;
          try {
            item.put("attempts", attempts);
          } catch (JSONException ignored) {
            // keep the old count
          }
          save(ctx, queue);
          return attempts;
        }
      }
      return MAX_ATTEMPTS;
    }
  }

  private static JSONArray load(Context ctx) {
    String raw = Prefs.get(ctx).getString(Prefs.QUEUE, null);
    if (raw == null || raw.isEmpty()) return new JSONArray();
    try {
      return new JSONArray(raw);
    } catch (JSONException e) {
      return new JSONArray();
    }
  }

  private static void save(Context ctx, JSONArray queue) {
    Prefs.get(ctx).edit().putString(Prefs.QUEUE, queue.toString()).commit();
  }
}
