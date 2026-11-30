package app.artha.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Reports medicine doses marked Taken / Skipped from a notification to the user's own site:
 * POST https://SITE_HOST/api/health?token=&lt;capture key&gt; with {kind:'dose', medId, date, time,
 * status, at}. The URL is derived from the connected capture URL (same key; see
 * ReminderMath.healthEndpoint), so nothing is sent unless the app is connected. Same retry pattern
 * as {@link Forwarder}: a small persisted queue (at most 100, one entry per dose), JobScheduler retry
 * on offline / 5xx / 408 / 429, other 4xx dropped. The page also logs the dose from
 * takeReminderEvents(), and the server upserts on (medicine, date, time), so a dose reported twice
 * is stored once. The token is never logged.
 */
final class DoseSync {
  private DoseSync() {}

  private static final String KEY_QUEUE = "doseQueue";
  private static final int QUEUE_CAP = 100;
  private static final int MAX_ATTEMPTS = 30;
  private static final int TIMEOUT_MS = 8000;

  private static final Object LOCK = new Object();
  private static final AtomicBoolean FLUSHING = new AtomicBoolean(false);

  private static final int SENT = 0;
  private static final int DROPPED = 1;
  private static final int RETRY = 2;

  /** Queues a dose report (replacing an older report of the same dose). */
  static void enqueue(Context c, Map<String, Object> body) {
    synchronized (LOCK) {
      List<Object> queue = load(c);
      String key = doseKey(body);
      for (int i = queue.size() - 1; i >= 0; i--) {
        Object o = queue.get(i);
        if (!(o instanceof Map) || key.equals(doseKey(((Map<?, ?>) o).get("body")))) queue.remove(i);
      }
      Map<String, Object> item = new LinkedHashMap<>();
      item.put("id", UUID.randomUUID().toString());
      item.put("body", body);
      item.put("attempts", 0L);
      queue.add(item);
      while (queue.size() > QUEUE_CAP) queue.remove(0);
      save(c, queue);
    }
  }

  static int size(Context c) {
    synchronized (LOCK) {
      return load(c).size();
    }
  }

  static void clear(Context c) {
    synchronized (LOCK) {
      Reminders.prefs(c).edit().remove(KEY_QUEUE).commit();
    }
  }

  /** Flushes off the UI thread (when Artha opens). */
  static void flushInBackground(Context context) {
    final Context app = context.getApplicationContext();
    if (size(app) == 0) return;
    new Thread(() -> {
      if (flush(app, System.currentTimeMillis() + 60_000L)) QueueJobService.schedule(app);
    }, "artha-dose-flush").start();
  }

  /** Sends queued reports oldest-first. Returns true when something is left for a later retry. */
  static boolean flush(Context c, long deadlineMillis) {
    if (!FLUSHING.compareAndSet(false, true)) return true; // another flush is running
    try {
      while (true) {
        String endpoint = ReminderMath.healthEndpoint(Prefs.endpoint(c), Config.SITE_HOST);
        if (endpoint == null) {
          clear(c); // not connected: the page logs these doses from takeReminderEvents()
          return false;
        }
        Map<?, ?> item = peek(c);
        if (item == null) return false;
        if (System.currentTimeMillis() >= deadlineMillis || !Forwarder.isOnline(c)) return true;
        String id = String.valueOf(item.get("id"));
        int outcome = send(endpoint, item.get("body"));
        if (outcome == RETRY && bumpAttempts(c, id) < MAX_ATTEMPTS) return true;
        remove(c, id);
      }
    } finally {
      FLUSHING.set(false);
    }
  }

  private static int send(String endpoint, Object body) {
    if (!(body instanceof Map)) return DROPPED;
    HttpURLConnection conn = null;
    try {
      byte[] bytes = MiniJson.stringify(body).getBytes(StandardCharsets.UTF_8);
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
      drain(status >= 400 ? conn.getErrorStream() : conn.getInputStream());
      if (status >= 200 && status < 300) return SENT;
      if (status >= 400 && status < 500 && status != 408 && status != 429) return DROPPED;
      return RETRY; // 5xx, 408, 429, unexpected 1xx/3xx
    } catch (IOException | RuntimeException e) {
      return RETRY; // offline, timeout, TLS failure...
    } finally {
      if (conn != null) conn.disconnect();
    }
  }

  private static void drain(InputStream in) {
    if (in == null) return;
    try (InputStream is = in) {
      byte[] buf = new byte[1024];
      int total = 0;
      int n;
      while ((n = is.read(buf)) != -1 && total < 16 * 1024) total += n;
    } catch (IOException ignored) {
      // the status code is all we need
    }
  }

  private static String doseKey(Object body) {
    if (!(body instanceof Map)) return "";
    Map<?, ?> b = (Map<?, ?>) body;
    return b.get("medId") + "|" + b.get("date") + "|" + b.get("time");
  }

  private static Map<?, ?> peek(Context c) {
    synchronized (LOCK) {
      List<Object> queue = load(c);
      for (Object o : queue) if (o instanceof Map) return (Map<?, ?>) o;
      return null;
    }
  }

  private static void remove(Context c, String id) {
    synchronized (LOCK) {
      List<Object> queue = load(c);
      for (int i = 0; i < queue.size(); i++) {
        Object o = queue.get(i);
        if (!(o instanceof Map) || id.equals(String.valueOf(((Map<?, ?>) o).get("id")))) {
          queue.remove(i);
          save(c, queue);
          return;
        }
      }
    }
  }

  @SuppressWarnings("unchecked")
  private static int bumpAttempts(Context c, String id) {
    synchronized (LOCK) {
      List<Object> queue = load(c);
      for (Object o : queue) {
        if (o instanceof Map && id.equals(String.valueOf(((Map<?, ?>) o).get("id")))) {
          Map<String, Object> m = (Map<String, Object>) o;
          Object a = m.get("attempts");
          int attempts = (a instanceof Number ? ((Number) a).intValue() : 0) + 1;
          m.put("attempts", (long) attempts);
          save(c, queue);
          return attempts;
        }
      }
      return MAX_ATTEMPTS;
    }
  }

  private static List<Object> load(Context c) {
    String raw = Reminders.prefs(c).getString(KEY_QUEUE, null);
    if (raw == null || raw.isEmpty()) return new ArrayList<>();
    try {
      Object v = MiniJson.parse(raw);
      if (v instanceof List) return new ArrayList<Object>((List<?>) v);
    } catch (IllegalArgumentException e) {
      // corrupt: start over
    }
    return new ArrayList<>();
  }

  private static void save(Context c, List<Object> queue) {
    SharedPreferences.Editor e = Reminders.prefs(c).edit();
    if (queue.isEmpty()) {
      e.remove(KEY_QUEUE);
    } else {
      e.putString(KEY_QUEUE, MiniJson.stringify(queue));
    }
    e.commit();
  }
}
