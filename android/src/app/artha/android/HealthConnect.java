package app.artha.android;

import android.annotation.TargetApi;
import android.content.Context;
import android.content.pm.PackageManager;
import android.health.connect.AggregateRecordsRequest;
import android.health.connect.AggregateRecordsResponse;
import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.ReadRecordsRequestUsingFilters;
import android.health.connect.ReadRecordsResponse;
import android.health.connect.TimeInstantRangeFilter;
import android.health.connect.datatypes.ActiveCaloriesBurnedRecord;
import android.health.connect.datatypes.AggregationType;
import android.health.connect.datatypes.BodyFatRecord;
import android.health.connect.datatypes.DataOrigin;
import android.health.connect.datatypes.DistanceRecord;
import android.health.connect.datatypes.ExerciseSessionRecord;
import android.health.connect.datatypes.HeartRateRecord;
import android.health.connect.datatypes.HydrationRecord;
import android.health.connect.datatypes.Metadata;
import android.health.connect.datatypes.Record;
import android.health.connect.datatypes.RestingHeartRateRecord;
import android.health.connect.datatypes.SleepSessionRecord;
import android.health.connect.datatypes.StepsRecord;
import android.health.connect.datatypes.TotalCaloriesBurnedRecord;
import android.health.connect.datatypes.WeightRecord;
import android.health.connect.datatypes.units.Energy;
import android.health.connect.datatypes.units.Length;
import android.health.connect.datatypes.units.Mass;
import android.health.connect.datatypes.units.Percentage;
import android.health.connect.datatypes.units.Volume;
import android.os.OutcomeReceiver;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Reads Health Connect through the Android 14+ framework API ({@code android.health.connect}; no
 * Jetpack library, so no Gradle). This is the only class that touches {@code android.health.*}
 * types: callers check {@code Build.VERSION.SDK_INT >= 34} first, so older Android versions never
 * load it.
 *
 * <p>Reads happen only while Artha is in the foreground (the page asks for them), never in the
 * background. Totals (steps, distance, calories, heart rate, water) use Health Connect's per-day
 * aggregation, which de-duplicates data written by several apps according to the user's
 * app-priority settings. Sleep, weight, body fat and workouts are read as records and shaped by the
 * pure {@link HealthDays}. Nothing is written to Health Connect.
 */
@TargetApi(34)
final class HealthConnect {
  private HealthConnect() {}

  static final int MIN_SDK = 34;

  private static final long CALL_TIMEOUT_S = 20;
  private static final int PAGE_SIZE = 1000;
  private static final int MAX_PAGES = 10;
  /** Calories are looked up for at most this many of the most recent workouts per read. */
  private static final int MAX_WORKOUT_CALORIE_LOOKUPS = 40;
  private static final Executor DIRECT = Runnable::run;

  /** Health Connect is part of this Android build (system service present, permissions defined). */
  static boolean isAvailable(Context c) {
    try {
      return c.getSystemService(HealthConnectManager.class) != null
          && isPermissionDefined(c, HealthDays.permissionOf("steps"));
    } catch (RuntimeException | LinkageError e) {
      return false;
    }
  }

  /** READ_HEALTH_DATA_HISTORY exists on Android 15+ (and on 14 with a Health Connect update). */
  static boolean isPermissionDefined(Context c, String permission) {
    try {
      c.getPackageManager().getPermissionInfo(permission, 0);
      return true;
    } catch (PackageManager.NameNotFoundException | RuntimeException e) {
      return false;
    }
  }

  /** Names (HealthDays.TYPES) of the data types the user has allowed. */
  static Set<String> grantedTypes(Context c) {
    Set<String> out = new LinkedHashSet<>();
    for (String[] t : HealthDays.TYPES) {
      if (c.checkSelfPermission(t[1]) == PackageManager.PERMISSION_GRANTED) out.add(t[0]);
    }
    return out;
  }

  // ----------------------------------------------------------------------------------- read --

  /**
   * Daily summaries for the last {@code requestedDays} days (today included) in the device time
   * zone, as the {@code health-data} event (see HealthDays.event). Blocks; call off the UI thread.
   */
  static Map<String, Object> read(Context c, int requestedDays) {
    TimeZone tz = TimeZone.getDefault();
    long now = System.currentTimeMillis();
    boolean history = c.checkSelfPermission(HealthDays.HISTORY_PERMISSION) == PackageManager.PERMISSION_GRANTED;
    int days = HealthDays.clampDays(requestedDays, history);
    long today = CivilTime.epochDay(now, tz);
    long from = today - (days - 1);
    Set<String> types = grantedTypes(c);
    if (types.isEmpty()) return HealthDays.event(from, today, tz.getID(), null, "permission", null);
    HealthConnectManager hc = c.getSystemService(HealthConnectManager.class);
    if (hc == null) return HealthDays.event(from, today, tz.getID(), null, "unavailable", null);

    long rangeStart = CivilTime.startOfDay(from, tz);
    long rangeEnd = CivilTime.startOfDay(today + 1, tz);
    Reader r = new Reader(hc, types);

    Map<Long, HealthDays.Totals> totals = new HashMap<>();
    for (long d = from; d <= today; d++) totals.put(d, new HealthDays.Totals());
    if (r.wantsAggregates()) {
      r.part("totals");
      try {
        for (long d = from; d <= today; d++) {
          long s = CivilTime.startOfDay(d, tz);
          long e = Math.min(CivilTime.startOfDay(d + 1, tz), now);
          if (e > s) r.aggregateDay(s, e, totals.get(d));
        }
        r.ok();
      } catch (Exception e) {
        r.fail("totals", e);
      }
      if (r.totalNeedsFallback()) {
        try {
          List<HealthDays.Amount> amounts = new ArrayList<>();
          for (TotalCaloriesBurnedRecord rec : r.readAll(TotalCaloriesBurnedRecord.class, rangeStart, rangeEnd)) {
            Energy energy = rec.getEnergy();
            if (energy == null) continue;
            amounts.add(new HealthDays.Amount(ms(rec.getStartTime()), ms(rec.getEndTime()),
                energy.getInCalories(), origin(rec)));
          }
          for (Map.Entry<Long, Double> e : HealthDays.sumPerDayBestOrigin(amounts, tz).entrySet()) {
            HealthDays.Totals t = totals.get(e.getKey());
            if (t != null) t.totalCalories = e.getValue();
          }
        } catch (Exception e) {
          r.fail("totalCalories", e);
        }
      }
    }

    Map<Long, HealthDays.SleepDay> sleep = Collections.emptyMap();
    if (types.contains("sleep")) {
      r.part("sleep");
      try {
        List<HealthDays.Sleep> sessions = new ArrayList<>();
        // A night that ends on the first day started the evening before.
        for (SleepSessionRecord rec : r.readAll(SleepSessionRecord.class, rangeStart - CivilTime.DAY_MS, rangeEnd)) {
          List<long[]> stages = new ArrayList<>();
          List<SleepSessionRecord.Stage> list = rec.getStages();
          if (list != null) {
            for (SleepSessionRecord.Stage st : list) {
              stages.add(new long[] {ms(st.getStartTime()), ms(st.getEndTime()), st.getType()});
            }
          }
          sessions.add(new HealthDays.Sleep(ms(rec.getStartTime()), ms(rec.getEndTime()), origin(rec), stages));
        }
        sleep = HealthDays.sleepByWakeDay(sessions, tz);
        r.ok();
      } catch (Exception e) {
        r.fail("sleep", e);
      }
    }

    Map<Long, Double> weight = Collections.emptyMap();
    if (types.contains("weight")) {
      r.part("weight");
      try {
        List<HealthDays.Sample> samples = new ArrayList<>();
        for (WeightRecord rec : r.readAll(WeightRecord.class, rangeStart, rangeEnd)) {
          Mass m = rec.getWeight();
          if (m != null) samples.add(new HealthDays.Sample(ms(rec.getTime()), m.getInGrams()));
        }
        weight = HealthDays.latestPerDay(samples, tz);
        r.ok();
      } catch (Exception e) {
        r.fail("weight", e);
      }
    }

    Map<Long, Double> fat = Collections.emptyMap();
    if (types.contains("bodyFat")) {
      r.part("bodyFat");
      try {
        List<HealthDays.Sample> samples = new ArrayList<>();
        for (BodyFatRecord rec : r.readAll(BodyFatRecord.class, rangeStart, rangeEnd)) {
          Percentage p = rec.getPercentage();
          if (p != null) samples.add(new HealthDays.Sample(ms(rec.getTime()), p.getValue()));
        }
        fat = HealthDays.latestPerDay(samples, tz);
        r.ok();
      } catch (Exception e) {
        r.fail("bodyFat", e);
      }
    }

    Map<Long, List<HealthDays.Exercise>> workouts = Collections.emptyMap();
    if (types.contains("exercise")) {
      r.part("exercise");
      try {
        List<HealthDays.Exercise> list = new ArrayList<>();
        for (ExerciseSessionRecord rec : r.readAll(ExerciseSessionRecord.class, rangeStart, rangeEnd)) {
          Metadata md = rec.getMetadata();
          CharSequence title = rec.getTitle();
          list.add(new HealthDays.Exercise(md == null ? "" : md.getId(), ms(rec.getStartTime()),
              ms(rec.getEndTime()), rec.getExerciseType(), title == null ? null : title.toString(), null));
        }
        workouts = HealthDays.exercisesByDay(list, tz);
        r.workoutCalories(workouts);
        r.ok();
      } catch (Exception e) {
        r.fail("exercise", e);
      }
    }

    if (r.nothingRead()) return HealthDays.event(from, today, tz.getID(), null, r.firstError, null);
    List<Map<String, Object>> out = new ArrayList<>();
    for (long d = from; d <= today; d++) {
      out.add(HealthDays.day(d, totals.get(d), sleep.get(d), weight.get(d), fat.get(d), workouts.get(d), tz));
    }
    return HealthDays.event(from, today, tz.getID(), out, null, r.failed);
  }

  /** Error code for the page: permission | rate-limit | busy | unavailable | timeout | failed. */
  static String errorCode(Throwable e) {
    if (e instanceof HealthConnectException) {
      switch (((HealthConnectException) e).getErrorCode()) {
        case HealthConnectException.ERROR_SECURITY:
          return "permission";
        case HealthConnectException.ERROR_RATE_LIMIT_EXCEEDED:
          return "rate-limit";
        case HealthConnectException.ERROR_DATA_SYNC_IN_PROGRESS:
          return "busy";
        case HealthConnectException.ERROR_UNSUPPORTED_OPERATION:
          return "unavailable";
        default:
          return "failed";
      }
    }
    if (e instanceof SecurityException) return "permission";
    if (e instanceof TimeoutException) return "timeout";
    return "failed";
  }

  private static boolean isSecurityError(Throwable e) {
    return e instanceof SecurityException
        || (e instanceof HealthConnectException
            && ((HealthConnectException) e).getErrorCode() == HealthConnectException.ERROR_SECURITY);
  }

  private static boolean isInvalidArgument(Throwable e) {
    return e instanceof IllegalArgumentException
        || (e instanceof HealthConnectException
            && ((HealthConnectException) e).getErrorCode() == HealthConnectException.ERROR_INVALID_ARGUMENT);
  }

  private static long ms(Instant i) {
    return i == null ? 0L : i.toEpochMilli();
  }

  private static String origin(Record rec) {
    Metadata md = rec.getMetadata();
    DataOrigin o = md == null ? null : md.getDataOrigin();
    String p = o == null ? null : o.getPackageName();
    return p == null ? "" : p;
  }

  private static TimeInstantRangeFilter range(long startMs, long endMs) {
    return new TimeInstantRangeFilter.Builder()
        .setStartTime(Instant.ofEpochMilli(startMs))
        .setEndTime(Instant.ofEpochMilli(endMs))
        .build();
  }

  @SuppressWarnings("unchecked")
  private static AggregationType<Object> any(AggregationType<?> type) {
    return (AggregationType<Object>) type;
  }

  private interface Call<R> {
    void start(OutcomeReceiver<R, HealthConnectException> callback);
  }

  /** Runs one asynchronous Health Connect call and waits for its result (or error / timeout). */
  private static <R> R await(Call<R> call) throws Exception {
    final CountDownLatch done = new CountDownLatch(1);
    final AtomicReference<R> result = new AtomicReference<>();
    final AtomicReference<HealthConnectException> error = new AtomicReference<>();
    call.start(new OutcomeReceiver<R, HealthConnectException>() {
      @Override
      public void onResult(R value) {
        result.set(value);
        done.countDown();
      }

      @Override
      public void onError(HealthConnectException e) {
        error.set(e);
        done.countDown();
      }
    });
    if (!done.await(CALL_TIMEOUT_S, TimeUnit.SECONDS)) throw new TimeoutException("Health Connect did not answer");
    if (error.get() != null) throw error.get();
    return result.get();
  }

  /** One read: which metrics to ask for, and what failed along the way. */
  private static final class Reader {
    final HealthConnectManager hc;
    final Set<String> types;
    final List<String> failed = new ArrayList<>();
    String firstError;
    int parts;
    int okParts;
    /** Combined requests mix value types (as the Jetpack client does); split if refused. */
    boolean splitAggregates;
    /** Total calories: in the combined request (needs BMR too), separately, or from raw records. */
    boolean totalInCombined;
    boolean totalSeparate;
    boolean totalFallback;

    Reader(HealthConnectManager hc, Set<String> types) {
      this.hc = hc;
      this.types = types;
      boolean total = types.contains("totalCalories");
      totalInCombined = total && types.contains("basalMetabolicRate");
      totalSeparate = total && !totalInCombined;
    }

    void part(String name) {
      parts++;
    }

    void ok() {
      okParts++;
    }

    void fail(String part, Exception e) {
      failed.add(part);
      if (firstError == null) firstError = errorCode(e);
    }

    boolean nothingRead() {
      return parts > 0 && okParts == 0;
    }

    boolean totalNeedsFallback() {
      return totalFallback;
    }

    boolean wantsAggregates() {
      return !combinedTypes().isEmpty() || totalSeparate;
    }

    List<AggregationType<Object>> combinedTypes() {
      List<AggregationType<Object>> list = new ArrayList<>();
      if (types.contains("steps")) list.add(any(StepsRecord.STEPS_COUNT_TOTAL));
      if (types.contains("distance")) list.add(any(DistanceRecord.DISTANCE_TOTAL));
      if (types.contains("activeCalories")) list.add(any(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL));
      if (totalInCombined) list.add(any(TotalCaloriesBurnedRecord.ENERGY_TOTAL));
      if (types.contains("heartRate")) list.add(any(HeartRateRecord.BPM_AVG));
      if (types.contains("restingHeartRate")) list.add(any(RestingHeartRateRecord.BPM_AVG));
      if (types.contains("hydration")) list.add(any(HydrationRecord.VOLUME_TOTAL));
      return list;
    }

    void aggregateDay(long startMs, long endMs, HealthDays.Totals t) throws Exception {
      List<AggregationType<Object>> metrics = combinedTypes();
      if (!metrics.isEmpty()) {
        if (!splitAggregates) {
          try {
            AggregateRecordsResponse<Object> res = aggregate(metrics, startMs, endMs);
            for (AggregationType<Object> m : metrics) store(m, res.get(m), t);
          } catch (Exception e) {
            if (!isInvalidArgument(e)) throw e;
            splitAggregates = true; // this Android build wants one value type per request
          }
        }
        if (splitAggregates) {
          for (AggregationType<Object> m : metrics) {
            store(m, aggregate(Collections.singletonList(m), startMs, endMs).get(m), t);
          }
        }
      }
      if (totalSeparate) {
        try {
          AggregationType<Object> m = any(TotalCaloriesBurnedRecord.ENERGY_TOTAL);
          store(m, aggregate(Collections.singletonList(m), startMs, endMs).get(m), t);
        } catch (Exception e) {
          if (!isSecurityError(e)) throw e;
          // Health Connect's total also needs the basal-metabolic-rate permission: sum records instead.
          totalSeparate = false;
          totalFallback = true;
        }
      }
    }

    AggregateRecordsResponse<Object> aggregate(List<AggregationType<Object>> metrics, long startMs, long endMs)
        throws Exception {
      AggregateRecordsRequest.Builder<Object> b = new AggregateRecordsRequest.Builder<>(range(startMs, endMs));
      for (AggregationType<Object> m : metrics) b.addAggregationType(m);
      final AggregateRecordsRequest<Object> request = b.build();
      return await(cb -> hc.aggregate(request, DIRECT, cb));
    }

    void store(AggregationType<Object> m, Object value, HealthDays.Totals t) {
      if (value == null) return;
      if (m == any(StepsRecord.STEPS_COUNT_TOTAL) && value instanceof Long) {
        t.steps = (Long) value;
      } else if (m == any(DistanceRecord.DISTANCE_TOTAL) && value instanceof Length) {
        t.distanceMeters = ((Length) value).getInMeters();
      } else if (m == any(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL) && value instanceof Energy) {
        t.activeCalories = ((Energy) value).getInCalories();
      } else if (m == any(TotalCaloriesBurnedRecord.ENERGY_TOTAL) && value instanceof Energy) {
        t.totalCalories = ((Energy) value).getInCalories();
      } else if (m == any(HeartRateRecord.BPM_AVG) && value instanceof Long) {
        t.avgHr = (Long) value;
      } else if (m == any(RestingHeartRateRecord.BPM_AVG) && value instanceof Long) {
        t.restingHr = (Long) value;
      } else if (m == any(HydrationRecord.VOLUME_TOTAL) && value instanceof Volume) {
        t.hydrationLiters = ((Volume) value).getInLiters();
      }
    }

    /** All records of a type in [startMs, endMs), following page tokens (bounded). */
    <T extends Record> List<T> readAll(Class<T> type, long startMs, long endMs) throws Exception {
      List<T> out = new ArrayList<>();
      long token = -1;
      int pages = 0;
      do {
        ReadRecordsRequestUsingFilters.Builder<T> b = new ReadRecordsRequestUsingFilters.Builder<>(type)
            .setTimeRangeFilter(range(startMs, endMs))
            .setPageSize(PAGE_SIZE);
        if (token != -1) b.setPageToken(token); // the sort order must not be set with a page token
        final ReadRecordsRequestUsingFilters<T> request = b.build();
        ReadRecordsResponse<T> res = HealthConnect.<ReadRecordsResponse<T>>await(cb -> hc.readRecords(request, DIRECT, cb));
        out.addAll(res.getRecords());
        token = res.getNextPageToken();
      } while (token != -1 && ++pages < MAX_PAGES);
      return out;
    }

    /** Active calories (or total, if that's all there is) during each recent workout. */
    void workoutCalories(Map<Long, List<HealthDays.Exercise>> byDay) {
      boolean active = types.contains("activeCalories");
      boolean total = totalInCombined || totalSeparate;
      if (!active && !total) return;
      List<HealthDays.Exercise> recent = new ArrayList<>();
      for (List<HealthDays.Exercise> l : byDay.values()) recent.addAll(l);
      Collections.sort(recent, (a, b) -> Long.compare(b.start, a.start));
      int lookups = 0;
      for (HealthDays.Exercise e : recent) {
        if (lookups++ >= MAX_WORKOUT_CALORIE_LOOKUPS) break;
        try {
          if (active) {
            AggregationType<Object> m = any(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL);
            Object v = aggregate(Collections.singletonList(m), e.start, e.end).get(m);
            if (v instanceof Energy && ((Energy) v).getInCalories() > 0) e.calories = ((Energy) v).getInCalories();
          }
          if (e.calories == null && total) {
            AggregationType<Object> m = any(TotalCaloriesBurnedRecord.ENERGY_TOTAL);
            Object v = aggregate(Collections.singletonList(m), e.start, e.end).get(m);
            if (v instanceof Energy && ((Energy) v).getInCalories() > 0) e.calories = ((Energy) v).getInCalories();
          }
        } catch (Exception ex) {
          if (isSecurityError(ex) || errorCode(ex).equals("rate-limit")) return; // keep what we have
        }
      }
    }
  }
}
