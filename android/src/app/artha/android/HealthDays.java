package app.artha.android;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.TreeMap;

/**
 * Pure-Java shaping of Health Connect data into daily summaries (no Android types;
 * test/HealthDaysTest.java runs it on the JVM). The Android side ({@code HealthConnect}) reads the
 * records and per-day aggregates; this class buckets them into local days of the device time zone,
 * attributes sleep to the wake-up date, keeps the latest weight / body fat per day, removes
 * duplicate workouts recorded by two apps, and builds the JSON of the {@code health-data} event.
 *
 * <p>Units in: Health Connect's (metres, calories = 1/1000 kcal, litres, grams, percent).
 * Units out: km (2 decimals), kcal, ml, kg (2 decimals), percent (1 decimal), minutes.
 */
public final class HealthDays {
  private HealthDays() {}

  /** Data types the app reads: {name used in JSON, Health Connect read permission}. */
  public static final String[][] TYPES = {
    {"steps", "android.permission.health.READ_STEPS"},
    {"distance", "android.permission.health.READ_DISTANCE"},
    {"activeCalories", "android.permission.health.READ_ACTIVE_CALORIES_BURNED"},
    {"totalCalories", "android.permission.health.READ_TOTAL_CALORIES_BURNED"},
    // Health Connect derives total calories from basal metabolic rate where an app didn't write
    // totals, so its total-calories aggregate also needs this permission.
    {"basalMetabolicRate", "android.permission.health.READ_BASAL_METABOLIC_RATE"},
    {"heartRate", "android.permission.health.READ_HEART_RATE"},
    {"restingHeartRate", "android.permission.health.READ_RESTING_HEART_RATE"},
    {"sleep", "android.permission.health.READ_SLEEP"},
    {"weight", "android.permission.health.READ_WEIGHT"},
    {"bodyFat", "android.permission.health.READ_BODY_FAT"},
    {"hydration", "android.permission.health.READ_HYDRATION"},
    {"exercise", "android.permission.health.READ_EXERCISE"},
  };
  /** Reading data older than 30 days before the first grant (Android 15+, or 14 with the update). */
  public static final String HISTORY_PERMISSION = "android.permission.health.READ_HEALTH_DATA_HISTORY";

  public static final int MAX_DAYS = 30;
  public static final int MAX_DAYS_WITH_HISTORY = 365;
  public static final int MAX_EXERCISES_PER_DAY = 20;
  /** Sleep sessions longer than this are treated as bad data. */
  public static final long MAX_SLEEP_MS = 24 * CivilTime.HOUR_MS;

  // Health Connect SleepSessionRecord.StageType values (platform constants).
  static final int STAGE_UNKNOWN = 0;
  static final int STAGE_AWAKE = 1;
  static final int STAGE_SLEEPING = 2;
  static final int STAGE_AWAKE_OUT_OF_BED = 3;
  static final int STAGE_SLEEPING_LIGHT = 4;
  static final int STAGE_SLEEPING_DEEP = 5;
  static final int STAGE_SLEEPING_REM = 6;
  static final int STAGE_AWAKE_IN_BED = 7;

  public static String permissionOf(String type) {
    for (String[] t : TYPES) if (t[0].equals(type)) return t[1];
    return null;
  }

  /** readHealth(days): 1..30, or 1..365 with the history permission. */
  public static int clampDays(int requested, boolean history) {
    int max = history ? MAX_DAYS_WITH_HISTORY : MAX_DAYS;
    return Math.max(1, Math.min(max, requested));
  }

  // ---------------------------------------------------------------------------------- inputs --

  /** Per-day aggregate totals as Health Connect returns them (null = no data). */
  public static final class Totals {
    public Long steps;
    public Double distanceMeters;
    public Double activeCalories;
    public Double totalCalories;
    public Long avgHr;
    public Long restingHr;
    public Double hydrationLiters;
  }

  /** A sleep session; stages are {start, end, type} (may be empty). */
  public static final class Sleep {
    public final long start;
    public final long end;
    public final String origin;
    public final List<long[]> stages;

    public Sleep(long start, long end, String origin, List<long[]> stages) {
      this.start = start;
      this.end = end;
      this.origin = origin == null ? "" : origin;
      this.stages = stages == null ? Collections.<long[]>emptyList() : stages;
    }
  }

  /** A point measurement (weight in grams, body fat in percent). */
  public static final class Sample {
    public final long time;
    public final double value;

    public Sample(long time, double value) {
      this.time = time;
      this.value = value;
    }
  }

  /** An exercise session; calories in Health Connect calories (null = unknown). */
  public static final class Exercise {
    public final String id;
    public final long start;
    public final long end;
    public final int type;
    public final String title;
    public Double calories;

    public Exercise(String id, long start, long end, int type, String title, Double calories) {
      this.id = id == null ? "" : id;
      this.start = start;
      this.end = end;
      this.type = type;
      this.title = title;
      this.calories = calories;
    }
  }

  /** An amount recorded over an interval by one app (fallback summing when aggregation is refused). */
  public static final class Amount {
    public final long start;
    public final long end;
    public final double value;
    public final String origin;

    public Amount(long start, long end, double value, String origin) {
      this.start = start;
      this.end = end;
      this.value = value;
      this.origin = origin == null ? "" : origin;
    }
  }

  /** Sleep attributed to a wake-up date: total minutes asleep and the main session's start/end. */
  public static final class SleepDay {
    public final long minutes;
    public final long start;
    public final long end;

    SleepDay(long minutes, long start, long end) {
      this.minutes = minutes;
      this.start = start;
      this.end = end;
    }
  }

  // ------------------------------------------------------------------------------------ sleep --

  static boolean isAsleepStage(int type) {
    return type == STAGE_SLEEPING || type == STAGE_SLEEPING_LIGHT || type == STAGE_SLEEPING_DEEP
        || type == STAGE_SLEEPING_REM;
  }

  static boolean isKnownStage(int type) {
    return type >= STAGE_AWAKE && type <= STAGE_AWAKE_IN_BED;
  }

  static boolean hasStages(Sleep s) {
    for (long[] st : s.stages) if (st != null && st.length >= 3 && isKnownStage((int) st[2])) return true;
    return false;
  }

  /**
   * Time asleep in a session: the union of its asleep stages (light, deep, REM, "sleeping") within
   * the session, or the whole session when it has no stage data.
   */
  public static long asleepMillis(Sleep s) {
    if (s.end <= s.start) return 0;
    if (!hasStages(s)) return s.end - s.start;
    List<long[]> asleep = new ArrayList<>();
    for (long[] st : s.stages) {
      if (st == null || st.length < 3 || !isAsleepStage((int) st[2])) continue;
      long a = Math.max(s.start, st[0]);
      long b = Math.min(s.end, st[1]);
      if (b > a) asleep.add(new long[] {a, b});
    }
    return unionLength(asleep);
  }

  /**
   * Sleep per wake-up date (local date of the session's end). Overlapping sessions (the same night
   * recorded by two apps) count once: the one with stage data wins, then the one with more sleep.
   * Separate sessions ending the same day (a nap) add up; start/end are those of the longest.
   */
  public static Map<Long, SleepDay> sleepByWakeDay(List<Sleep> sessions, TimeZone tz) {
    List<Sleep> valid = new ArrayList<>();
    for (Sleep s : sessions) {
      if (s != null && s.end > s.start && s.end - s.start <= MAX_SLEEP_MS) valid.add(s);
    }
    Collections.sort(valid, new Comparator<Sleep>() {
      @Override
      public int compare(Sleep a, Sleep b) {
        return a.start != b.start ? Long.compare(a.start, b.start) : Long.compare(a.end, b.end);
      }
    });
    List<Sleep> chosen = new ArrayList<>();
    Sleep best = null;
    long clusterEnd = Long.MIN_VALUE;
    for (Sleep s : valid) {
      if (best != null && s.start < clusterEnd) {
        if (better(s, best)) best = s;
        clusterEnd = Math.max(clusterEnd, s.end);
      } else {
        if (best != null) chosen.add(best);
        best = s;
        clusterEnd = s.end;
      }
    }
    if (best != null) chosen.add(best);

    Map<Long, long[]> acc = new TreeMap<>(); // day -> {asleepMs, mainAsleepMs, mainStart, mainEnd}
    for (Sleep s : chosen) {
      long asleep = asleepMillis(s);
      long day = CivilTime.epochDay(s.end, tz);
      long[] a = acc.get(day);
      if (a == null) {
        acc.put(day, new long[] {asleep, asleep, s.start, s.end});
      } else {
        a[0] += asleep;
        if (asleep > a[1]) {
          a[1] = asleep;
          a[2] = s.start;
          a[3] = s.end;
        }
      }
    }
    Map<Long, SleepDay> out = new TreeMap<>();
    for (Map.Entry<Long, long[]> e : acc.entrySet()) {
      long[] a = e.getValue();
      out.put(e.getKey(), new SleepDay(Math.round(a[0] / (double) CivilTime.MINUTE_MS), a[2], a[3]));
    }
    return out;
  }

  private static boolean better(Sleep a, Sleep b) {
    boolean sa = hasStages(a);
    boolean sb = hasStages(b);
    if (sa != sb) return sa;
    long da = asleepMillis(a);
    long db = asleepMillis(b);
    if (da != db) return da > db;
    return a.end - a.start > b.end - b.start;
  }

  private static long unionLength(List<long[]> intervals) {
    Collections.sort(intervals, new Comparator<long[]>() {
      @Override
      public int compare(long[] a, long[] b) {
        return Long.compare(a[0], b[0]);
      }
    });
    long total = 0;
    long curStart = Long.MIN_VALUE;
    long curEnd = Long.MIN_VALUE;
    for (long[] iv : intervals) {
      if (iv[0] > curEnd) {
        if (curEnd > curStart) total += curEnd - curStart;
        curStart = iv[0];
        curEnd = iv[1];
      } else if (iv[1] > curEnd) {
        curEnd = iv[1];
      }
    }
    if (curEnd > curStart) total += curEnd - curStart;
    return total;
  }

  // ----------------------------------------------------------------------- samples, workouts --

  /** The latest sample of each local day (weight, body fat). */
  public static Map<Long, Double> latestPerDay(List<Sample> samples, TimeZone tz) {
    Map<Long, Sample> latest = new TreeMap<>();
    for (Sample s : samples) {
      if (s == null || Double.isNaN(s.value) || Double.isInfinite(s.value) || s.value <= 0) continue;
      long day = CivilTime.epochDay(s.time, tz);
      Sample cur = latest.get(day);
      if (cur == null || s.time >= cur.time) latest.put(day, s);
    }
    Map<Long, Double> out = new TreeMap<>();
    for (Map.Entry<Long, Sample> e : latest.entrySet()) out.put(e.getKey(), e.getValue().value);
    return out;
  }

  /**
   * Drops a workout that another app recorded too: same type and overlapping by at least half of
   * the shorter one. The one with calories, then a title, then the longer one is kept.
   */
  public static List<Exercise> dedupeExercises(List<Exercise> list) {
    List<Exercise> sorted = new ArrayList<>();
    for (Exercise e : list) if (e != null && e.end > e.start) sorted.add(e);
    Collections.sort(sorted, new Comparator<Exercise>() {
      @Override
      public int compare(Exercise a, Exercise b) {
        return Long.compare(a.start, b.start);
      }
    });
    List<Exercise> kept = new ArrayList<>();
    for (Exercise e : sorted) {
      int dup = -1;
      for (int i = kept.size() - 1; i >= 0; i--) {
        Exercise k = kept.get(i);
        if (k.type != e.type) continue;
        long overlap = Math.min(k.end, e.end) - Math.max(k.start, e.start);
        long shorter = Math.min(k.end - k.start, e.end - e.start);
        if (overlap > 0 && overlap * 2 >= shorter) {
          dup = i;
          break;
        }
      }
      if (dup < 0) {
        kept.add(e);
      } else if (preferExercise(e, kept.get(dup))) {
        kept.set(dup, e);
      }
    }
    return kept;
  }

  private static boolean preferExercise(Exercise a, Exercise b) {
    boolean ca = a.calories != null && a.calories > 0;
    boolean cb = b.calories != null && b.calories > 0;
    if (ca != cb) return ca;
    boolean ta = a.title != null && !a.title.trim().isEmpty();
    boolean tb = b.title != null && !b.title.trim().isEmpty();
    if (ta != tb) return ta;
    return a.end - a.start > b.end - b.start;
  }

  /** Workouts by the local date they started on, in start order (at most 20 a day). */
  public static Map<Long, List<Exercise>> exercisesByDay(List<Exercise> list, TimeZone tz) {
    Map<Long, List<Exercise>> out = new TreeMap<>();
    for (Exercise e : dedupeExercises(list)) {
      long day = CivilTime.epochDay(e.start, tz);
      List<Exercise> l = out.get(day);
      if (l == null) {
        l = new ArrayList<>();
        out.put(day, l);
      }
      if (l.size() < MAX_EXERCISES_PER_DAY) l.add(e);
    }
    return out;
  }

  /**
   * Fallback daily totals from raw interval records: each amount is split across local days in
   * proportion to its overlap, summed per app, and the app with the largest total that day is used
   * (so two apps recording the same calories don't double them).
   */
  public static Map<Long, Double> sumPerDayBestOrigin(List<Amount> amounts, TimeZone tz) {
    Map<Long, Map<String, Double>> perDay = new TreeMap<>();
    for (Amount a : amounts) {
      if (a == null || Double.isNaN(a.value) || Double.isInfinite(a.value) || a.value < 0) continue;
      if (a.end <= a.start) {
        add(perDay, CivilTime.epochDay(a.start, tz), a.origin, a.value);
        continue;
      }
      long firstDay = CivilTime.epochDay(a.start, tz);
      long lastDay = CivilTime.epochDay(a.end - 1, tz);
      if (lastDay - firstDay > 366) continue; // nonsense interval
      for (long day = firstDay; day <= lastDay; day++) {
        long from = Math.max(a.start, CivilTime.startOfDay(day, tz));
        long to = Math.min(a.end, CivilTime.startOfDay(day + 1, tz));
        if (to > from) add(perDay, day, a.origin, a.value * (to - from) / (double) (a.end - a.start));
      }
    }
    Map<Long, Double> out = new TreeMap<>();
    for (Map.Entry<Long, Map<String, Double>> e : perDay.entrySet()) {
      double best = 0;
      for (double v : e.getValue().values()) best = Math.max(best, v);
      out.put(e.getKey(), best);
    }
    return out;
  }

  private static void add(Map<Long, Map<String, Double>> perDay, long day, String origin, double v) {
    Map<String, Double> m = perDay.get(day);
    if (m == null) {
      m = new HashMap<>();
      perDay.put(day, m);
    }
    Double cur = m.get(origin);
    m.put(origin, cur == null ? v : cur + v);
  }

  // ------------------------------------------------------------------------------------- JSON --

  /**
   * One entry of {@code health-data.days}: {date, steps, distanceKm, activeKcal, totalKcal,
   * restingHr, avgHr, sleepMin, sleepStart, sleepEnd, weightKg, bodyFat, hydrationMl, exercises}.
   * Missing values are null; exercises is always an array.
   */
  public static Map<String, Object> day(long epochDay, Totals t, SleepDay sleep, Double weightGrams,
      Double bodyFatPercent, List<Exercise> exercises, TimeZone tz) {
    Totals x = t == null ? new Totals() : t;
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("date", CivilTime.formatDate(epochDay));
    m.put("steps", x.steps == null || x.steps < 0 ? null : x.steps);
    m.put("distanceKm", round(x.distanceMeters, 1000.0, 2));
    m.put("activeKcal", whole(x.activeCalories, 1000.0));
    m.put("totalKcal", whole(x.totalCalories, 1000.0));
    m.put("restingHr", bpm(x.restingHr));
    m.put("avgHr", bpm(x.avgHr));
    m.put("sleepMin", sleep == null ? null : sleep.minutes);
    m.put("sleepStart", sleep == null ? null : CivilTime.iso(sleep.start, tz));
    m.put("sleepEnd", sleep == null ? null : CivilTime.iso(sleep.end, tz));
    m.put("weightKg", round(weightGrams, 1000.0, 2));
    m.put("bodyFat", round(bodyFatPercent, 1.0, 1));
    m.put("hydrationMl", whole(x.hydrationLiters, 0.001));
    List<Object> list = new ArrayList<>();
    if (exercises != null) {
      for (Exercise e : exercises) {
        Map<String, Object> ex = new LinkedHashMap<>();
        ex.put("id", e.id);
        ex.put("start", CivilTime.iso(e.start, tz));
        ex.put("end", CivilTime.iso(e.end, tz));
        ex.put("type", exerciseType(e.type));
        String title = e.title == null ? "" : ReminderMath.clip(e.title, 100);
        ex.put("title", title.isEmpty() ? null : title);
        ex.put("kcal", whole(e.calories, 1000.0));
        list.add(ex);
      }
    }
    m.put("exercises", list);
    return m;
  }

  /**
   * The {@code health-data} event: {type, from, to, tz, source, days, error?, failed?}. error is set
   * only when nothing could be read; failed lists the parts that couldn't be read when the rest was.
   */
  public static Map<String, Object> event(long fromDay, long toDay, String tzId, List<Map<String, Object>> days,
      String error, List<String> failed) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("type", "health-data");
    m.put("from", CivilTime.formatDate(fromDay));
    m.put("to", CivilTime.formatDate(toDay));
    m.put("tz", tzId);
    m.put("source", "health_connect");
    m.put("days", days == null ? new ArrayList<Object>() : days);
    if (error != null) m.put("error", error);
    if (failed != null && !failed.isEmpty()) m.put("failed", failed);
    return m;
  }

  private static Object round(Double v, double divisor, int decimals) {
    if (v == null || Double.isNaN(v) || Double.isInfinite(v) || v < 0) return null;
    double scale = Math.pow(10, decimals);
    return Math.round(v / divisor * scale) / scale;
  }

  private static Object whole(Double v, double divisor) {
    if (v == null || Double.isNaN(v) || Double.isInfinite(v) || v < 0) return null;
    return Math.round(v / divisor);
  }

  private static Object bpm(Long v) {
    return v == null || v <= 0 || v > 300 ? null : v;
  }

  /** Health Connect exercise type constant -> snake_case name ("other" for unknown values). */
  public static String exerciseType(int type) {
    String name = EXERCISE_TYPES.get(type);
    return name == null ? "other" : name;
  }

  private static final Map<Integer, String> EXERCISE_TYPES = new HashMap<>();

  static {
    String[] names = {
      "0:unknown", "1:badminton", "2:baseball", "3:basketball", "4:biking", "5:biking_stationary",
      "6:boot_camp", "7:boxing", "8:calisthenics", "9:cricket", "10:dancing", "11:exercise_class",
      "12:fencing", "13:football_american", "14:football_australian", "15:frisbee_disc", "16:golf",
      "17:guided_breathing", "18:gymnastics", "19:handball", "20:hiit", "21:hiking", "22:ice_hockey",
      "23:ice_skating", "24:martial_arts", "25:paddling", "26:paragliding", "27:pilates",
      "28:racquetball", "29:rock_climbing", "30:roller_hockey", "31:rowing", "32:rugby", "33:running",
      "34:running_treadmill", "35:sailing", "36:scuba_diving", "37:skating", "38:skiing",
      "39:snowboarding", "40:snowshoeing", "41:soccer", "42:softball", "43:squash",
      "44:stair_climbing", "45:strength_training", "46:stretching", "47:surfing",
      "48:swimming_open_water", "49:swimming_pool", "50:table_tennis", "51:tennis", "52:volleyball",
      "53:walking", "54:water_polo", "55:weightlifting", "56:wheelchair", "57:yoga",
      "58:other_workout", "59:stair_climbing_machine", "60:elliptical", "61:rowing_machine",
    };
    for (String n : names) {
      int colon = n.indexOf(':');
      EXERCISE_TYPES.put(Integer.parseInt(n.substring(0, colon)), n.substring(colon + 1));
    }
  }
}
