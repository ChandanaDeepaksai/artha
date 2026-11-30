import app.artha.android.CivilTime;
import app.artha.android.HealthDays;
import app.artha.android.HealthDays.Amount;
import app.artha.android.HealthDays.Exercise;
import app.artha.android.HealthDays.Sample;
import app.artha.android.HealthDays.Sleep;
import app.artha.android.HealthDays.SleepDay;
import app.artha.android.HealthDays.Totals;
import app.artha.android.MiniJson;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

/**
 * Plain-JVM test runner (no JUnit) for {@link HealthDays}: bucketing Health Connect records into
 * local days, sleep attribution, latest-per-day, duplicate workouts and the health-data JSON.
 * Exits with status 1 on any failure.
 */
public final class HealthDaysTest {
  private static final String IST_ID = "Asia/Kolkata";
  private static final TimeZone IST = TimeZone.getTimeZone(IST_ID);
  private static final long MIN = 60_000L;

  private static int checks;
  private static int failures;

  public static void main(String[] args) {
    System.out.println("HealthDaysTest");
    basics();
    sleep();
    samplesAndWorkouts();
    json();
    System.out.println(checks + " checks, " + failures + " failed");
    if (failures > 0) System.exit(1);
  }

  private static void basics() {
    System.out.println("Days and permissions:");
    expectInt("readHealth(0) -> 1 day", 1, HealthDays.clampDays(0, false));
    expectInt("readHealth(-5) -> 1 day", 1, HealthDays.clampDays(-5, true));
    expectInt("readHealth(7) -> 7", 7, HealthDays.clampDays(7, false));
    expectInt("readHealth(90) without history -> 30", 30, HealthDays.clampDays(90, false));
    expectInt("readHealth(90) with history -> 90", 90, HealthDays.clampDays(90, true));
    expectInt("readHealth(1000) with history -> 365", 365, HealthDays.clampDays(1000, true));
    expectInt("12 data types", 12, HealthDays.TYPES.length);
    expectStr("steps permission", "android.permission.health.READ_STEPS", HealthDays.permissionOf("steps"));
    expectStr("total calories permission", "android.permission.health.READ_TOTAL_CALORIES_BURNED",
        HealthDays.permissionOf("totalCalories"));
    expect("unknown type -> null", true, HealthDays.permissionOf("blood") == null);
    expectStr("history permission", "android.permission.health.READ_HEALTH_DATA_HISTORY", HealthDays.HISTORY_PERMISSION);
    expectStr("exercise type 33", "running", HealthDays.exerciseType(33));
    expectStr("exercise type 45", "strength_training", HealthDays.exerciseType(45));
    expectStr("exercise type 55", "weightlifting", HealthDays.exerciseType(55));
    expectStr("exercise type 57", "yoga", HealthDays.exerciseType(57));
    expectStr("exercise type 61", "rowing_machine", HealthDays.exerciseType(61));
    expectStr("exercise type 0", "unknown", HealthDays.exerciseType(0));
    expectStr("unknown exercise type -> other", "other", HealthDays.exerciseType(999));
  }

  private static void sleep() {
    System.out.println("Sleep:");
    long bed = ms(2026, 11, 29, 23, 0);
    long wake = ms(2026, 11, 30, 7, 0);
    Sleep plain = new Sleep(bed, wake, "com.sec.android.app.shealth", null);
    expectInt("no stages -> whole session asleep", 480, HealthDays.asleepMillis(plain) / MIN);

    List<long[]> stages = new ArrayList<>();
    stages.add(stage(ms(2026, 11, 29, 23, 10), ms(2026, 11, 30, 1, 0), 4)); // light 110
    stages.add(stage(ms(2026, 11, 30, 1, 0), ms(2026, 11, 30, 1, 20), 1)); // awake
    stages.add(stage(ms(2026, 11, 30, 1, 20), ms(2026, 11, 30, 3, 0), 5)); // deep 100
    stages.add(stage(ms(2026, 11, 30, 3, 0), ms(2026, 11, 30, 6, 50), 6)); // REM 230
    stages.add(stage(ms(2026, 11, 30, 6, 50), ms(2026, 11, 30, 7, 30), 2)); // past the end: clipped to 10
    stages.add(stage(ms(2026, 11, 30, 3, 0), ms(2026, 11, 30, 4, 0), 6)); // duplicate stage counted once
    Sleep staged = new Sleep(ms(2026, 11, 29, 23, 5), wake, "com.fitbit.FitbitMobile", stages);
    expectInt("stages: light + deep + REM + sleeping, awake excluded, clipped, union", 450,
        HealthDays.asleepMillis(staged) / MIN);
    List<long[]> unknownOnly = new ArrayList<>();
    unknownOnly.add(stage(bed, wake, 0));
    expectInt("only 'unknown' stages -> whole session", 480,
        HealthDays.asleepMillis(new Sleep(bed, wake, "x", unknownOnly)) / MIN);
    List<long[]> awakeOnly = new ArrayList<>();
    awakeOnly.add(stage(bed, wake, 7));
    expectInt("only awake-in-bed -> 0", 0, HealthDays.asleepMillis(new Sleep(bed, wake, "x", awakeOnly)) / MIN);

    long day30 = LocalDate.of(2026, 11, 30).toEpochDay();
    Map<Long, SleepDay> one = HealthDays.sleepByWakeDay(Arrays.asList(plain), IST);
    expect("attributed to the wake-up date", true, one.containsKey(day30) && one.size() == 1);
    expectInt("minutes", 480, one.get(day30).minutes);
    expectStr("start/end", "2026-11-29T23:00:00+05:30 2026-11-30T07:00:00+05:30",
        CivilTime.iso(one.get(day30).start, IST) + " " + CivilTime.iso(one.get(day30).end, IST));

    Map<Long, SleepDay> dup = HealthDays.sleepByWakeDay(Arrays.asList(plain, staged), IST);
    expectInt("same night from two apps counts once (stage data wins)", 450, dup.get(day30).minutes);
    expectStr("start of the chosen session", "2026-11-29T23:05:00+05:30", CivilTime.iso(dup.get(day30).start, IST));

    Sleep nap = new Sleep(ms(2026, 11, 30, 14, 0), ms(2026, 11, 30, 14, 45), "x", null);
    Map<Long, SleepDay> withNap = HealthDays.sleepByWakeDay(Arrays.asList(nap, plain), IST);
    expectInt("a nap adds to the day", 525, withNap.get(day30).minutes);
    expectStr("start/end stay those of the night", "2026-11-29T23:00:00+05:30",
        CivilTime.iso(withNap.get(day30).start, IST));

    Sleep pastMidnight = new Sleep(ms(2026, 11, 30, 21, 0), ms(2026, 12, 1, 0, 30), "x", null);
    expect("waking after midnight -> next date", true,
        HealthDays.sleepByWakeDay(Arrays.asList(pastMidnight), IST).containsKey(day30 + 1));
    Sleep huge = new Sleep(ms(2026, 11, 28, 0, 0), ms(2026, 11, 29, 6, 0), "x", null);
    Sleep backwards = new Sleep(wake, bed, "x", null);
    expectInt("sessions over 24 h or ending before they start are ignored", 0,
        HealthDays.sleepByWakeDay(Arrays.asList(huge, backwards), IST).size());
    Sleep shorter = new Sleep(ms(2026, 11, 29, 23, 30), ms(2026, 11, 30, 6, 0), "y", null);
    expectInt("two unstaged copies: the longer one", 480,
        HealthDays.sleepByWakeDay(Arrays.asList(shorter, plain), IST).get(day30).minutes);
  }

  private static void samplesAndWorkouts() {
    System.out.println("Weight, body fat and workouts:");
    long day29 = LocalDate.of(2026, 11, 29).toEpochDay();
    long day30 = day29 + 1;
    List<Sample> weights = Arrays.asList(
        new Sample(ms(2026, 11, 30, 7, 0), 72_400),
        new Sample(ms(2026, 11, 30, 21, 0), 72_900),
        new Sample(ms(2026, 11, 29, 8, 0), 73_100),
        new Sample(ms(2026, 11, 29, 9, 0), Double.NaN),
        new Sample(ms(2026, 11, 28, 9, 0), -1));
    Map<Long, Double> latest = HealthDays.latestPerDay(weights, IST);
    expectStr("latest weight of each day", "{" + day29 + "=73100.0, " + day30 + "=72900.0}", latest.toString());

    Exercise samsung = new Exercise("s1", ms(2026, 11, 30, 18, 0), ms(2026, 11, 30, 19, 0), 45, null, null);
    Exercise fit = new Exercise("f1", ms(2026, 11, 30, 18, 5), ms(2026, 11, 30, 18, 55), 45, "Push day", 310_000.0);
    Exercise walk = new Exercise("w1", ms(2026, 11, 30, 18, 10), ms(2026, 11, 30, 18, 40), 53, null, null);
    Exercise later = new Exercise("s2", ms(2026, 11, 30, 19, 0), ms(2026, 11, 30, 19, 40), 45, null, null);
    Exercise brief = new Exercise("s3", ms(2026, 11, 30, 19, 35), ms(2026, 11, 30, 20, 35), 45, null, null);
    List<Exercise> kept = HealthDays.dedupeExercises(Arrays.asList(samsung, walk, fit, later, brief));
    expectStr("same workout from two apps kept once (the one with calories)", "f1,w1,s2,s3", ids(kept));
    Exercise bad = new Exercise("b", ms(2026, 11, 30, 10, 0), ms(2026, 11, 30, 10, 0), 33, null, null);
    expectInt("zero-length sessions dropped", 0, HealthDays.dedupeExercises(Arrays.asList(bad)).size());

    Exercise lateNight = new Exercise("n1", ms(2026, 11, 29, 23, 30), ms(2026, 11, 30, 0, 30), 33, null, null);
    Map<Long, List<Exercise>> byDay = HealthDays.exercisesByDay(Arrays.asList(fit, lateNight, samsung), IST);
    expectStr("workouts by start date", "{" + day29 + "=n1, " + day30 + "=f1}",
        "{" + day29 + "=" + ids(byDay.get(day29)) + ", " + day30 + "=" + ids(byDay.get(day30)) + "}");

    List<Amount> amounts = Arrays.asList(
        new Amount(ms(2026, 11, 29, 23, 0), ms(2026, 11, 30, 1, 0), 120_000, "a"),
        new Amount(ms(2026, 11, 30, 9, 0), ms(2026, 11, 30, 10, 0), 1_940_000, "a"),
        new Amount(ms(2026, 11, 30, 0, 0), ms(2026, 11, 30, 23, 0), 1_800_000, "b"),
        new Amount(ms(2026, 11, 30, 12, 0), ms(2026, 11, 30, 12, 0), 5_000, "b"));
    Map<Long, Double> sums = HealthDays.sumPerDayBestOrigin(amounts, IST);
    expectStr("split across midnight; the larger app per day",
        "{" + day29 + "=60000.0, " + day30 + "=2000000.0}", sums.toString());
  }

  private static void json() {
    System.out.println("health-data JSON:");
    long day30 = LocalDate.of(2026, 11, 30).toEpochDay();
    Totals t = new Totals();
    t.steps = 8421L;
    t.distanceMeters = 6123.4;
    t.activeCalories = 412_300.0;
    t.totalCalories = 2_215_800.0;
    t.restingHr = 61L;
    t.avgHr = 78L;
    t.hydrationLiters = 1.75;
    Sleep night = new Sleep(ms(2026, 11, 29, 23, 0), ms(2026, 11, 30, 6, 20), "x", null);
    SleepDay sleep = HealthDays.sleepByWakeDay(Arrays.asList(night), IST).get(day30);
    Exercise push = new Exercise("ex1", ms(2026, 11, 30, 18, 5), ms(2026, 11, 30, 18, 55), 45, " Push day ", 310_400.0);
    Exercise run = new Exercise("ex2", ms(2026, 11, 30, 6, 30), ms(2026, 11, 30, 7, 0), 33, "", null);
    Map<String, Object> day = HealthDays.day(day30, t, sleep, 72_900.0, 21.46, Arrays.asList(run, push), IST);
    expectStr("a full day",
        "{\"date\":\"2026-11-30\",\"steps\":8421,\"distanceKm\":6.12,\"activeKcal\":412,\"totalKcal\":2216,"
            + "\"restingHr\":61,\"avgHr\":78,\"sleepMin\":440,\"sleepStart\":\"2026-11-29T23:00:00+05:30\","
            + "\"sleepEnd\":\"2026-11-30T06:20:00+05:30\",\"weightKg\":72.9,\"bodyFat\":21.5,\"hydrationMl\":1750,"
            + "\"exercises\":[{\"id\":\"ex2\",\"start\":\"2026-11-30T06:30:00+05:30\",\"end\":\"2026-11-30T07:00:00+05:30\","
            + "\"type\":\"running\",\"title\":null,\"kcal\":null},{\"id\":\"ex1\",\"start\":\"2026-11-30T18:05:00+05:30\","
            + "\"end\":\"2026-11-30T18:55:00+05:30\",\"type\":\"strength_training\",\"title\":\"Push day\",\"kcal\":310}]}",
        MiniJson.stringify(day));
    expectStr("an empty day",
        "{\"date\":\"2026-11-29\",\"steps\":null,\"distanceKm\":null,\"activeKcal\":null,\"totalKcal\":null,"
            + "\"restingHr\":null,\"avgHr\":null,\"sleepMin\":null,\"sleepStart\":null,\"sleepEnd\":null,"
            + "\"weightKg\":null,\"bodyFat\":null,\"hydrationMl\":null,\"exercises\":[]}",
        MiniJson.stringify(HealthDays.day(day30 - 1, null, null, null, null, null, IST)));
    Totals odd = new Totals();
    odd.steps = -5L;
    odd.avgHr = 0L;
    odd.restingHr = 400L;
    odd.distanceMeters = Double.NaN;
    Map<String, Object> cleaned = HealthDays.day(day30, odd, null, null, null, null, IST);
    expectStr("impossible values become null", "null null null null",
        cleaned.get("steps") + " " + cleaned.get("avgHr") + " " + cleaned.get("restingHr") + " " + cleaned.get("distanceKm"));

    List<Map<String, Object>> days = new ArrayList<>();
    days.add(HealthDays.day(day30, null, null, null, null, null, IST));
    expectStr("event with partial failure",
        "{\"type\":\"health-data\",\"from\":\"2026-11-30\",\"to\":\"2026-11-30\",\"tz\":\"Asia/Kolkata\","
            + "\"source\":\"health_connect\",\"days\":[{\"date\":\"2026-11-30\",\"steps\":null,\"distanceKm\":null,"
            + "\"activeKcal\":null,\"totalKcal\":null,\"restingHr\":null,\"avgHr\":null,\"sleepMin\":null,"
            + "\"sleepStart\":null,\"sleepEnd\":null,\"weightKg\":null,\"bodyFat\":null,\"hydrationMl\":null,"
            + "\"exercises\":[]}],\"failed\":[\"sleep\"]}",
        MiniJson.stringify(HealthDays.event(day30, day30, IST_ID, days, null, Arrays.asList("sleep"))));
    expectStr("event with an error",
        "{\"type\":\"health-data\",\"from\":\"2026-11-24\",\"to\":\"2026-11-30\",\"tz\":\"Asia/Kolkata\","
            + "\"source\":\"health_connect\",\"days\":[],\"error\":\"permission\"}",
        MiniJson.stringify(HealthDays.event(day30 - 6, day30, IST_ID, null, "permission", null)));
  }

  // -------------------------------------------------------------------------------- helpers --

  private static long[] stage(long start, long end, int type) {
    return new long[] {start, end, type};
  }

  private static String ids(List<Exercise> list) {
    StringBuilder sb = new StringBuilder();
    for (Exercise e : list) {
      if (sb.length() > 0) sb.append(',');
      sb.append(e.id);
    }
    return sb.toString();
  }

  private static long ms(int y, int mo, int d, int h, int mi) {
    return ZonedDateTime.of(y, mo, d, h, mi, 0, 0, ZoneId.of(IST_ID)).toInstant().toEpochMilli();
  }

  private static void report(String label, boolean ok, String detail) {
    checks++;
    if (!ok) failures++;
    System.out.println("  " + (ok ? "ok  " : "FAIL") + "  " + label + (ok ? "" : "   <-- " + detail));
  }

  private static void expect(String label, boolean want, boolean got) {
    report(label, want == got, "expected " + want + ", got " + got);
  }

  private static void expectInt(String label, long want, long got) {
    report(label, want == got, "expected " + want + ", got " + got);
  }

  private static void expectStr(String label, String want, String got) {
    report(label, want.equals(got), "expected \"" + want + "\", got \"" + got + "\"");
  }
}
