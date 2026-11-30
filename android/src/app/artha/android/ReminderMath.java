package app.artha.android;

import java.io.UnsupportedEncodingException;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.TreeSet;

/**
 * Pure-Java rules for phone reminders (no Android types; test/ReminderMathTest.java runs them on the
 * JVM): validating the list the web app passes to {@code ArthaAndroid.setReminders(json)}, the next
 * trigger time of a reminder in a time zone, which occurrences are due when an alarm fires, snooze,
 * water series, and the JSON of reminder events and dose reports.
 *
 * <p>Input item: {@code {id, kind:'med'|'water'|'workout'|'weigh', title, body, times:['HH:MM'],
 * days:[0-6] (0 = Sunday), start?:'YYYY-MM-DD', end?:'YYYY-MM-DD', medId?}}. A water reminder may
 * give {@code every} (minutes) with {@code from}/{@code to} ('HH:MM') instead of, or as well as,
 * times.
 */
public final class ReminderMath {
  private ReminderMath() {}

  public static final int MAX_REMINDERS = 100;
  public static final int MAX_TIMES = 48;
  public static final int MAX_JSON_CHARS = 200_000;
  public static final int MAX_ID_CHARS = 100;
  public static final int MAX_TITLE_CHARS = 100;
  public static final int MAX_BODY_CHARS = 300;
  public static final int ALL_DAYS = 0x7F;
  public static final int SNOOZE_MINUTES = 10;
  /** A reminder is still shown up to this late (alarm delayed, phone was off, clock changed). */
  public static final long LATE_LIMIT_MS = 60 * CivilTime.MINUTE_MS;
  /** Occurrences up to this far ahead of "now" count as due when an alarm fires. */
  public static final long GRACE_MS = 2_000L;
  public static final int MIN_EVERY_MINUTES = 15;

  public static final String KIND_MED = "med";
  public static final String KIND_WATER = "water";
  public static final String KIND_WORKOUT = "workout";
  public static final String KIND_WEIGH = "weigh";

  public static final String ACTION_TAKEN = "taken";
  public static final String ACTION_SKIPPED = "skipped";
  public static final String ACTION_SNOOZED = "snoozed";

  /** One validated reminder. Times are sorted unique minutes since midnight. */
  public static final class Reminder {
    public final String id;
    public final String kind;
    public final String title;
    public final String body;
    /** For kind "med": the medicine id used in dose reports; null otherwise. */
    public final String medId;
    public final int[] times;
    /** Bit d set = fires on day d (0 = Sunday). Never 0. */
    public final int daysMask;
    /** First / last day (epoch days, inclusive) or {@link CivilTime#NO_DAY}. */
    public final long start;
    public final long end;

    Reminder(String id, String kind, String title, String body, String medId, int[] times,
        int daysMask, long start, long end) {
      this.id = id;
      this.kind = kind;
      this.title = title;
      this.body = body;
      this.medId = medId;
      this.times = times;
      this.daysMask = daysMask;
      this.start = start;
      this.end = end;
    }

    public boolean isMed() {
      return KIND_MED.equals(kind);
    }

    public boolean firesOn(long epochDay) {
      if (start != CivilTime.NO_DAY && epochDay < start) return false;
      if (end != CivilTime.NO_DAY && epochDay > end) return false;
      return (daysMask & (1 << CivilTime.dayOfWeek(epochDay))) != 0;
    }

    /** Normalized form (also what the app stores): series expanded, days listed. */
    public Map<String, Object> toMap() {
      Map<String, Object> m = new LinkedHashMap<>();
      m.put("id", id);
      m.put("kind", kind);
      m.put("title", title);
      m.put("body", body);
      List<Object> t = new ArrayList<>();
      for (int minute : times) t.add(CivilTime.formatTime(minute));
      m.put("times", t);
      List<Object> d = new ArrayList<>();
      for (int i = 0; i < 7; i++) if ((daysMask & (1 << i)) != 0) d.add((long) i);
      m.put("days", d);
      m.put("start", start == CivilTime.NO_DAY ? null : CivilTime.formatDate(start));
      m.put("end", end == CivilTime.NO_DAY ? null : CivilTime.formatDate(end));
      if (medId != null) m.put("medId", medId);
      return m;
    }
  }

  /** One firing of a reminder: its local date and time and the instant. */
  public static final class Occurrence {
    public final Reminder reminder;
    public final String date;
    public final String time;
    public final long at;

    Occurrence(Reminder reminder, String date, String time, long at) {
      this.reminder = reminder;
      this.date = date;
      this.time = time;
      this.at = at;
    }
  }

  /** Result of {@link #parseList}: the valid reminders, how many items were dropped, or an error. */
  public static final class ParseResult {
    public final List<Reminder> reminders;
    public final int skipped;
    /** null, or "invalid" when the input is not a JSON array (nothing is changed then). */
    public final String error;

    ParseResult(List<Reminder> reminders, int skipped, String error) {
      this.reminders = reminders;
      this.skipped = skipped;
      this.error = error;
    }
  }

  // ------------------------------------------------------------------------------ validation --

  /**
   * Validates the web app's reminder list. Invalid items are skipped (counted in {@code skipped});
   * duplicates of an id keep the first. At most {@link #MAX_REMINDERS} are kept.
   */
  public static ParseResult parseList(String json) {
    if (json == null || json.length() > MAX_JSON_CHARS) {
      return new ParseResult(Collections.<Reminder>emptyList(), 0, "invalid");
    }
    Object root;
    try {
      root = MiniJson.parse(json);
    } catch (IllegalArgumentException e) {
      return new ParseResult(Collections.<Reminder>emptyList(), 0, "invalid");
    }
    if (!(root instanceof List)) return new ParseResult(Collections.<Reminder>emptyList(), 0, "invalid");
    List<Reminder> out = new ArrayList<>();
    Set<String> ids = new HashSet<>();
    int skipped = 0;
    for (Object item : (List<?>) root) {
      Reminder r = fromObject(item);
      if (r == null || out.size() >= MAX_REMINDERS || !ids.add(r.id)) {
        skipped++;
        continue;
      }
      out.add(r);
    }
    return new ParseResult(out, skipped, null);
  }

  /** Reads back the stored (normalized) list; anything unreadable is dropped. */
  public static List<Reminder> fromStored(String json) {
    if (json == null || json.isEmpty()) return new ArrayList<>();
    ParseResult r = parseList(json);
    return r.error == null ? new ArrayList<>(r.reminders) : new ArrayList<Reminder>();
  }

  public static String toJson(List<Reminder> reminders) {
    List<Object> list = new ArrayList<>();
    for (Reminder r : reminders) list.add(r.toMap());
    return MiniJson.stringify(list);
  }

  /** One reminder from a parsed JSON object, or null when it can't be used. */
  public static Reminder fromObject(Object o) {
    if (!(o instanceof Map)) return null;
    Map<?, ?> m = (Map<?, ?>) o;
    String id = text(m.get("id"), MAX_ID_CHARS + 1);
    if (id.isEmpty() || id.length() > MAX_ID_CHARS || hasControl(id)) return null;
    String kind = text(m.get("kind"), 20).toLowerCase(Locale.ROOT);
    if (!KIND_MED.equals(kind) && !KIND_WATER.equals(kind) && !KIND_WORKOUT.equals(kind)
        && !KIND_WEIGH.equals(kind)) {
      return null;
    }

    TreeSet<Integer> minutes = new TreeSet<>();
    Object rawTimes = m.get("times");
    if (rawTimes instanceof List) {
      for (Object t : (List<?>) rawTimes) {
        int minute = t instanceof String ? CivilTime.parseTime((String) t) : -1;
        if (minute >= 0) minutes.add(minute);
      }
    }
    Object every = m.get("every");
    if (every instanceof Number && m.get("from") instanceof String) {
      int from = CivilTime.parseTime((String) m.get("from"));
      int to = m.get("to") instanceof String ? CivilTime.parseTime((String) m.get("to")) : from;
      if (from >= 0) minutes.addAll(series(from, to < 0 ? from : to, ((Number) every).intValue()));
    }
    if (minutes.isEmpty()) return null;
    int[] times = new int[Math.min(MAX_TIMES, minutes.size())];
    int i = 0;
    for (Integer minute : minutes) {
      if (i >= times.length) break;
      times[i++] = minute;
    }

    int mask = 0;
    Object rawDays = m.get("days");
    if (rawDays instanceof List) {
      for (Object d : (List<?>) rawDays) {
        if (!(d instanceof Number)) continue;
        double v = ((Number) d).doubleValue();
        if (v == Math.rint(v) && v >= 0 && v <= 6) mask |= 1 << (int) v;
      }
    }
    if (mask == 0) mask = ALL_DAYS; // missing or empty: every day

    long start = m.get("start") instanceof String ? CivilTime.parseDate((String) m.get("start")) : CivilTime.NO_DAY;
    long end = m.get("end") instanceof String ? CivilTime.parseDate((String) m.get("end")) : CivilTime.NO_DAY;
    if (start != CivilTime.NO_DAY && end != CivilTime.NO_DAY && end < start) return null;

    String medId = null;
    if (KIND_MED.equals(kind)) {
      medId = text(m.get("medId"), MAX_ID_CHARS + 1);
      if (medId.isEmpty()) medId = id.startsWith("med:") ? id.substring(4).trim() : id;
      if (medId.isEmpty() || medId.length() > MAX_ID_CHARS || hasControl(medId)) return null;
    }
    String title = clip(text(m.get("title"), 10_000), MAX_TITLE_CHARS);
    String body = clip(text(m.get("body"), 10_000), MAX_BODY_CHARS);
    return new Reminder(id, kind, title, body, medId, times, mask, start, end);
  }

  /** Water series: from, from + every, ... up to and including to (at most {@link #MAX_TIMES}). */
  public static List<Integer> series(int from, int to, int everyMinutes) {
    List<Integer> out = new ArrayList<>();
    if (from < 0 || from > 1439) return out;
    int every = Math.max(MIN_EVERY_MINUTES, everyMinutes);
    int last = to < from || to > 1439 ? from : to;
    for (int t = from; t <= last && out.size() < MAX_TIMES; t += every) out.add(t);
    return out;
  }

  // ------------------------------------------------------------------------------ scheduling --

  /** The first occurrence strictly after {@code afterMs}, or -1 when the reminder has ended. */
  public static long nextTrigger(Reminder r, long afterMs, TimeZone tz) {
    long day = CivilTime.epochDay(afterMs, tz) - 1; // yesterday too: DST can shift late times
    if (r.start != CivilTime.NO_DAY && day < r.start) day = r.start;
    for (int i = 0; i < 9; i++, day++) {
      if (r.end != CivilTime.NO_DAY && day > r.end) return -1;
      if (!r.firesOn(day)) continue;
      long best = Long.MAX_VALUE;
      for (int minute : r.times) {
        long at = CivilTime.atLocal(day, minute, tz);
        if (at > afterMs && at < best) best = at;
      }
      if (best != Long.MAX_VALUE) return best;
    }
    return -1;
  }

  /** The earliest next trigger over all reminders, or -1. */
  public static long nextTrigger(List<Reminder> reminders, long afterMs, TimeZone tz) {
    long best = -1;
    for (Reminder r : reminders) {
      long at = nextTrigger(r, afterMs, tz);
      if (at >= 0 && (best < 0 || at < best)) best = at;
    }
    return best;
  }

  /** Occurrences with fromExclusive &lt; at &lt;= toInclusive, oldest first, at most max. */
  public static List<Occurrence> due(Reminder r, long fromExclusive, long toInclusive, TimeZone tz, int max) {
    List<Occurrence> out = new ArrayList<>();
    if (toInclusive <= fromExclusive || max <= 0) return out;
    long last = CivilTime.epochDay(toInclusive, tz) + 1;
    long first = Math.max(CivilTime.epochDay(fromExclusive, tz) - 1, last - 400);
    for (long day = first; day <= last; day++) {
      if (!r.firesOn(day)) continue;
      for (int minute : r.times) {
        long at = CivilTime.atLocal(day, minute, tz);
        if (at > fromExclusive && at <= toInclusive) {
          out.add(new Occurrence(r, CivilTime.formatDate(day), CivilTime.formatTime(minute), at));
        }
      }
    }
    Collections.sort(out, new Comparator<Occurrence>() {
      @Override
      public int compare(Occurrence a, Occurrence b) {
        return Long.compare(a.at, b.at);
      }
    });
    return out.size() > max ? new ArrayList<>(out.subList(0, max)) : out;
  }

  /**
   * Start (exclusive) of the window of occurrences to show when an alarm fires at {@code now}:
   * everything since the last run, but never more than {@link #LATE_LIMIT_MS} late. The first run,
   * or a clock that moved backwards, shows nothing old.
   */
  public static long windowStart(long lastRun, long now) {
    if (lastRun <= 0 || lastRun > now + GRACE_MS) return now;
    return Math.max(lastRun, now - LATE_LIMIT_MS);
  }

  public static long snoozeUntil(long now) {
    return now + SNOOZE_MINUTES * CivilTime.MINUTE_MS;
  }

  /** Hash route of the Health app that a reminder opens. */
  public static String routeFor(String kind) {
    if (KIND_MED.equals(kind)) return "#/meds";
    if (KIND_WORKOUT.equals(kind)) return "#/train";
    if (KIND_WEIGH.equals(kind)) return "#/body";
    return "#/";
  }

  /**
   * Notification id: one per dose for medicines (several doses may be waiting), one per reminder
   * for the rest (a new water reminder replaces the previous one).
   */
  public static int notificationId(String reminderId, String kind, String date, String time) {
    String key = KIND_MED.equals(kind) ? reminderId + "|" + date + "|" + time : reminderId;
    return key.hashCode();
  }

  // ------------------------------------------------------------------------------ JSON shapes --

  /** An item of takeReminderEvents() / the reminder-action event: {id, kind, date, time, action, at, medId?}. */
  public static Map<String, Object> event(String id, String kind, String medId, String date, String time,
      String action, long atMs, TimeZone tz) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("id", id);
    m.put("kind", kind);
    m.put("date", date);
    m.put("time", time);
    m.put("action", action);
    m.put("at", CivilTime.iso(atMs, tz));
    if (medId != null && !medId.isEmpty()) m.put("medId", medId);
    return m;
  }

  /** Body of POST /api/health?token=...: {kind:'dose', medId, date, time, status, at}. */
  public static Map<String, Object> doseBody(String medId, String date, String time, String status,
      long atMs, TimeZone tz) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("kind", "dose");
    m.put("medId", medId);
    m.put("date", date);
    m.put("time", time);
    m.put("status", status);
    m.put("at", CivilTime.iso(atMs, tz));
    return m;
  }

  /**
   * The site's health endpoint for the connected capture URL: https://SITE_HOST/api/health?token=…
   * (same capture key). Null unless the capture URL is https on siteHost with a token.
   */
  public static String healthEndpoint(String captureUrl, String siteHost) {
    if (captureUrl == null || siteHost == null || siteHost.isEmpty()) return null;
    try {
      URI u = new URI(captureUrl.trim());
      if (!"https".equalsIgnoreCase(u.getScheme()) || u.getRawUserInfo() != null
          || u.getHost() == null || !siteHost.equalsIgnoreCase(u.getHost())
          || (u.getPort() != -1 && u.getPort() != 443)) {
        return null;
      }
      String token = queryParam(u.getRawQuery(), "token");
      if (token == null || token.isEmpty()) token = queryParam(u.getRawQuery(), "key");
      if (token == null || token.isEmpty() || hasControl(token)) return null;
      return "https://" + siteHost.toLowerCase(Locale.ROOT) + "/api/health?token="
          + URLEncoder.encode(token, "UTF-8");
    } catch (Exception e) {
      return null;
    }
  }

  private static String queryParam(String rawQuery, String name) throws UnsupportedEncodingException {
    if (rawQuery == null) return null;
    for (String pair : rawQuery.split("&")) {
      int eq = pair.indexOf('=');
      String key = eq < 0 ? pair : pair.substring(0, eq);
      if (URLDecoder.decode(key, "UTF-8").equals(name)) {
        return eq < 0 ? "" : URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------------- helpers --

  private static String text(Object v, int max) {
    if (!(v instanceof String)) return "";
    String s = ((String) v).trim();
    return s.length() > max ? s.substring(0, max) : s;
  }

  private static boolean hasControl(String s) {
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c < 0x20 || c == 0x7F) return true;
    }
    return false;
  }

  /** Trims, turns line breaks/tabs into spaces and caps the length without splitting a surrogate pair. */
  static String clip(String s, int max) {
    StringBuilder b = new StringBuilder(s.length());
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      b.append(c < 0x20 || c == 0x7F ? ' ' : c);
    }
    String t = b.toString().trim();
    if (t.length() <= max) return t;
    int end = Character.isHighSurrogate(t.charAt(max - 1)) ? max - 1 : max;
    return t.substring(0, end).trim();
  }

  /** Days (0 = Sunday) of a mask, for tests and display. */
  public static int[] days(int mask) {
    int[] out = new int[Integer.bitCount(mask & ALL_DAYS)];
    int n = 0;
    for (int i = 0; i < 7; i++) if ((mask & (1 << i)) != 0) out[n++] = i;
    return Arrays.copyOf(out, n);
  }
}
