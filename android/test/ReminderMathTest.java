import app.artha.android.CivilTime;
import app.artha.android.MiniJson;
import app.artha.android.ReminderMath;
import app.artha.android.ReminderMath.Occurrence;
import app.artha.android.ReminderMath.ParseResult;
import app.artha.android.ReminderMath.Reminder;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

/**
 * Plain-JVM test runner (no JUnit) for the Android-free reminder logic: {@link MiniJson},
 * {@link CivilTime} and {@link ReminderMath}. java.time is used here only as the reference.
 * Exits with status 1 on any failure.
 */
public final class ReminderMathTest {
  private static final String IST_ID = "Asia/Kolkata";
  private static final TimeZone IST = TimeZone.getTimeZone(IST_ID);
  private static final TimeZone NY = TimeZone.getTimeZone("America/New_York");
  private static final TimeZone UTC = TimeZone.getTimeZone("UTC");
  private static final String SITE = "artha-worker.vercel.app";

  private static int checks;
  private static int failures;

  public static void main(String[] args) {
    System.out.println("ReminderMathTest");
    miniJson();
    civilTime();
    parsing();
    scheduling();
    shapes();
    System.out.println(checks + " checks, " + failures + " failed");
    if (failures > 0) System.exit(1);
  }

  // ------------------------------------------------------------------------------- MiniJson --

  private static void miniJson() {
    System.out.println("MiniJson:");
    Object o = MiniJson.parse(" {\"a\": [1, 2.5, -3e2, true, false, null], \"b\": \"x\\\"y\\\\z\\n\\u00e9\\u20b9\"} ");
    expect("parses an object", true, o instanceof Map);
    Map<?, ?> m = (Map<?, ?>) o;
    expectStr("keeps key order and values", "[1, 2.5, -300.0, true, false, null]", String.valueOf(m.get("a")));
    expectStr("decodes escapes", "x\"y\\z\n\u00e9\u20b9", String.valueOf(m.get("b")));
    expect("integers are Long", true, ((List<?>) m.get("a")).get(0) instanceof Long);
    expect("fractions are Double", true, ((List<?>) m.get("a")).get(1) instanceof Double);
    expectStr("empty containers", "{\"x\":[],\"y\":{}}", MiniJson.stringify(MiniJson.parse("{\"x\":[],\"y\":{}}")));
    expectThrows("rejects trailing comma", "[1,2,]");
    expectThrows("rejects trailing data", "[1] 2");
    expectThrows("rejects single quotes", "['a']");
    expectThrows("rejects bad literal", "[nul]");
    expectThrows("rejects unterminated string", "[\"abc");
    expectThrows("rejects raw newline in string", "[\"a\nb\"]");
    expectThrows("rejects leading zeros", "[01]");
    expectThrows("rejects bare minus", "[-]");
    expectThrows("rejects empty input", "");
    StringBuilder deep = new StringBuilder();
    for (int i = 0; i < 40; i++) deep.append('[');
    for (int i = 0; i < 40; i++) deep.append(']');
    expectThrows("rejects nesting deeper than 32", deep.toString());
    Map<String, Object> w = new java.util.LinkedHashMap<>();
    w.put("q", "say \"hi\"\\ \n\t</script>\u2028");
    w.put("n", null);
    w.put("whole", 72.0);
    w.put("frac", 6.12);
    w.put("nan", Double.NaN);
    w.put("long", 1234567890123L);
    w.put("list", Arrays.asList(1, "two", false));
    expectStr("stringify escapes and numbers",
        "{\"q\":\"say \\\"hi\\\"\\\\ \\n\\t\\u003c/script>\\u2028\",\"n\":null,\"whole\":72,\"frac\":6.12,"
            + "\"nan\":null,\"long\":1234567890123,\"list\":[1,\"two\",false]}",
        MiniJson.stringify(w));
    String round = MiniJson.stringify(MiniJson.parse(MiniJson.stringify(w)));
    expectStr("stringify -> parse -> stringify is stable", MiniJson.stringify(w), round);
  }

  // ------------------------------------------------------------------------------ CivilTime --

  private static void civilTime() {
    System.out.println("CivilTime:");
    int bad = 0;
    for (long day = LocalDate.of(1950, 1, 1).toEpochDay(); day < LocalDate.of(2101, 1, 1).toEpochDay(); day += 13) {
      LocalDate ref = LocalDate.ofEpochDay(day);
      int[] c = CivilTime.civil(day);
      if (c[0] != ref.getYear() || c[1] != ref.getMonthValue() || c[2] != ref.getDayOfMonth()) bad++;
      if (CivilTime.epochDayOf(ref.getYear(), ref.getMonthValue(), ref.getDayOfMonth()) != day) bad++;
      if (!CivilTime.formatDate(day).equals(ref.toString())) bad++;
      if (CivilTime.parseDate(ref.toString()) != day) bad++;
      if (CivilTime.dayOfWeek(day) != ref.getDayOfWeek().getValue() % 7) bad++;
    }
    expectInt("dates 1950-2100 match java.time (civil, epoch day, text, weekday)", 0, bad);

    String[] zones = {"Asia/Kolkata", "America/New_York", "Europe/London", "Australia/Lord_Howe",
      "America/Sao_Paulo", "Pacific/Chatham", "UTC", "Asia/Kathmandu", "America/Santiago"};
    int[] minutes = {0, 30, 90, 150, 540, 1439};
    int mismatches = 0;
    for (String id : zones) {
      TimeZone tz = TimeZone.getTimeZone(id);
      ZoneId zone = ZoneId.of(id);
      for (long day = LocalDate.of(2026, 1, 1).toEpochDay(); day <= LocalDate.of(2026, 12, 31).toEpochDay(); day++) {
        for (int minute : minutes) {
          long want = ZonedDateTime.of(LocalDateTime.of(LocalDate.ofEpochDay(day),
              java.time.LocalTime.of(minute / 60, minute % 60)), zone).toInstant().toEpochMilli();
          if (CivilTime.atLocal(day, minute, tz) != want) mismatches++;
        }
        long startWant = LocalDate.ofEpochDay(day).atStartOfDay(zone).toInstant().toEpochMilli();
        if (CivilTime.startOfDay(day, tz) != startWant) mismatches++;
      }
    }
    expectInt("local times of 2026 in 9 zones (DST gaps and overlaps) match java.time", 0, mismatches);

    long t = ms(2026, 11, 30, 9, 0, IST_ID);
    expectStr("iso in IST", "2026-11-30T09:00:00+05:30", CivilTime.iso(t, IST));
    expectStr("iso in UTC uses Z", "2026-11-30T03:30:00Z", CivilTime.iso(t, UTC));
    expectStr("iso with a negative offset", "2026-11-29T22:30:00-05:00", CivilTime.iso(t, NY));
    expectInt("epoch day of an IST instant", LocalDate.of(2026, 11, 30).toEpochDay(), CivilTime.epochDay(t, IST));
    expectInt("minute of day", 540, CivilTime.minuteOfDay(t, IST));
    expectInt("NY 2026-03-08 02:30 is skipped -> 03:30 EDT", ms(2026, 3, 8, 3, 30, "America/New_York"),
        CivilTime.atLocal(LocalDate.of(2026, 3, 8).toEpochDay(), 150, NY));

    expectInt("parseTime 09:00", 540, CivilTime.parseTime("09:00"));
    expectInt("parseTime 9:05", 545, CivilTime.parseTime("9:05"));
    expectInt("parseTime 23:59", 1439, CivilTime.parseTime("23:59"));
    expectInt("parseTime ' 06:30 '", 390, CivilTime.parseTime(" 06:30 "));
    expectInt("parseTime 08:00:00 (Postgres time)", 480, CivilTime.parseTime("08:00:00"));
    expectInt("parseTime 24:00", -1, CivilTime.parseTime("24:00"));
    expectInt("parseTime 12:60", -1, CivilTime.parseTime("12:60"));
    expectInt("parseTime 7", -1, CivilTime.parseTime("7"));
    expectInt("parseTime 7pm", -1, CivilTime.parseTime("7pm"));
    expectInt("parseTime ab:cd", -1, CivilTime.parseTime("ab:cd"));
    expectInt("parseTime null", -1, CivilTime.parseTime(null));
    expectStr("formatTime", "07:05", CivilTime.formatTime(425));
    expectInt("parseDate 2026-02-29 (not a leap year)", CivilTime.NO_DAY, CivilTime.parseDate("2026-02-29"));
    expectInt("parseDate 2028-02-29", LocalDate.of(2028, 2, 29).toEpochDay(), CivilTime.parseDate("2028-02-29"));
    expectInt("parseDate 2026-13-01", CivilTime.NO_DAY, CivilTime.parseDate("2026-13-01"));
    expectInt("parseDate keeps the date of a timestamp", LocalDate.of(2026, 11, 30).toEpochDay(),
        CivilTime.parseDate("2026-11-30T00:00:00Z"));
    expectInt("parseDate 30-11-2026", CivilTime.NO_DAY, CivilTime.parseDate("30-11-2026"));
    expectInt("parseDate empty", CivilTime.NO_DAY, CivilTime.parseDate(""));
  }

  // -------------------------------------------------------------------------------- parsing --

  private static void parsing() {
    System.out.println("setReminders validation:");
    String json = "["
        + "{\"id\":\"med:abc\",\"kind\":\"med\",\"title\":\"Metformin 500 mg\",\"body\":\"After food\","
        + "\"times\":[\"21:00\",\"08:00\",\"08:00\",\"bad\"],\"days\":[0,1,2,3,4,5,6],\"start\":\"2026-11-01\",\"end\":\"2026-12-31\"},"
        + "{\"id\":\"water\",\"kind\":\"water\",\"title\":\"Drink water\",\"body\":\"\",\"every\":120,\"from\":\"09:00\",\"to\":\"21:00\",\"days\":[]},"
        + "{\"id\":\"workout\",\"kind\":\"workout\",\"title\":\"Leg day\",\"times\":[\"20:30\"],\"days\":[1,3,5,9,\"2\"]},"
        + "{\"id\":\"weigh\",\"kind\":\"weigh\",\"times\":[\"07:30\"]},"
        + "{\"id\":\"x1\",\"kind\":\"alarm\",\"times\":[\"07:30\"]},"
        + "{\"id\":\"\",\"kind\":\"med\",\"times\":[\"07:30\"]},"
        + "{\"id\":\"x2\",\"kind\":\"med\",\"times\":[\"7pm\"]},"
        + "{\"id\":\"x3\",\"kind\":\"med\",\"times\":[\"08:00\"],\"start\":\"2026-12-10\",\"end\":\"2026-12-01\"},"
        + "{\"id\":\"water\",\"kind\":\"water\",\"times\":[\"10:00\"]},"
        + "{\"id\":\"med:def\",\"kind\":\"med\",\"medId\":\"uuid-def\",\"times\":[\"13:00\"],\"start\":\"not a date\"},"
        + "42, null, \"text\""
        + "]";
    ParseResult r = ReminderMath.parseList(json);
    expect("no error for a valid array", true, r.error == null);
    expectInt("5 reminders kept", 5, r.reminders.size());
    expectInt("8 items skipped (bad kind/id/times/dates, duplicate id, non-objects)", 8, r.skipped);
    Reminder med = r.reminders.get(0);
    expectStr("med times sorted, deduped, bad ones dropped", "[480, 1260]", Arrays.toString(med.times));
    expectStr("medId from 'med:<id>'", "abc", med.medId);
    expectStr("title kept", "Metformin 500 mg", med.title);
    expectStr("start date", "2026-11-01", CivilTime.formatDate(med.start));
    Reminder water = r.reminders.get(1);
    expectStr("water series 09:00..21:00 every 120 min", "[540, 660, 780, 900, 1020, 1140, 1260]", Arrays.toString(water.times));
    expectStr("empty days -> every day", "[0, 1, 2, 3, 4, 5, 6]", Arrays.toString(ReminderMath.days(water.daysMask)));
    expect("water has no medId", true, water.medId == null);
    Reminder workout = r.reminders.get(2);
    expectStr("invalid day entries ignored", "[1, 3, 5]", Arrays.toString(ReminderMath.days(workout.daysMask)));
    Reminder weigh = r.reminders.get(3);
    expectStr("missing days -> every day", "[0, 1, 2, 3, 4, 5, 6]", Arrays.toString(ReminderMath.days(weigh.daysMask)));
    expectStr("missing title -> empty (the app uses a default)", "", weigh.title);
    Reminder def = r.reminders.get(4);
    expectStr("explicit medId wins", "uuid-def", def.medId);
    expect("unparseable start is ignored", true, def.start == CivilTime.NO_DAY);

    expectStr("not an array -> invalid", "invalid", ReminderMath.parseList("{\"id\":\"a\"}").error);
    expectStr("broken JSON -> invalid", "invalid", ReminderMath.parseList("[{").error);
    expectStr("null -> invalid", "invalid", ReminderMath.parseList(null).error);
    expectInt("empty array -> 0 reminders", 0, ReminderMath.parseList("[]").reminders.size());

    StringBuilder many = new StringBuilder("[");
    for (int i = 0; i < 130; i++) {
      if (i > 0) many.append(',');
      many.append("{\"id\":\"r").append(i).append("\",\"kind\":\"water\",\"times\":[\"10:00\"]}");
    }
    ParseResult capped = ReminderMath.parseList(many.append(']').toString());
    expectInt("at most 100 reminders", 100, capped.reminders.size());
    expectInt("the rest are counted as skipped", 30, capped.skipped);

    StringBuilder longTitle = new StringBuilder();
    for (int i = 0; i < 150; i++) longTitle.append('x');
    Reminder clipped = ReminderMath.parseList("[{\"id\":\"a\",\"kind\":\"weigh\",\"times\":[\"07:00\"],\"title\":\"  "
        + longTitle + "\",\"body\":\"line1\\nline2\"}]").reminders.get(0);
    expectInt("title capped at 100 chars", 100, clipped.title.length());
    expectStr("line breaks in body become spaces", "line1 line2", clipped.body);

    StringBuilder every15 = new StringBuilder("[{\"id\":\"w\",\"kind\":\"water\",\"every\":5,\"from\":\"00:00\",\"to\":\"23:59\"}]");
    expectInt("series uses at least 15 min and at most 48 times", 48,
        ReminderMath.parseList(every15.toString()).reminders.get(0).times.length);

    String stored = ReminderMath.toJson(r.reminders);
    expectStr("normalized JSON of the med reminder",
        "{\"id\":\"med:abc\",\"kind\":\"med\",\"title\":\"Metformin 500 mg\",\"body\":\"After food\","
            + "\"times\":[\"08:00\",\"21:00\"],\"days\":[0,1,2,3,4,5,6],\"start\":\"2026-11-01\",\"end\":\"2026-12-31\",\"medId\":\"abc\"}",
        MiniJson.stringify(med.toMap()));
    expectStr("stored list reads back identically", stored, ReminderMath.toJson(ReminderMath.fromStored(stored)));
    expectInt("corrupt stored list reads back empty", 0, ReminderMath.fromStored("[{]").size());
  }

  // ----------------------------------------------------------------------------- scheduling --

  private static void scheduling() {
    System.out.println("Next trigger and due reminders:");
    Reminder twice = one("{\"id\":\"m\",\"kind\":\"med\",\"times\":[\"08:00\",\"21:00\"]}");
    long now = ms(2026, 11, 30, 8, 30, IST_ID);
    expectInt("later today", ms(2026, 11, 30, 21, 0, IST_ID), ReminderMath.nextTrigger(twice, now, IST));
    expectInt("exactly at a time -> the next one", ms(2026, 12, 1, 8, 0, IST_ID),
        ReminderMath.nextTrigger(twice, ms(2026, 11, 30, 21, 0, IST_ID), IST));
    expectInt("one minute before", ms(2026, 11, 30, 8, 0, IST_ID),
        ReminderMath.nextTrigger(twice, ms(2026, 11, 30, 7, 59, IST_ID), IST));

    LocalDate monday = LocalDate.of(2026, 11, 30);
    expect("2026-11-30 is a Monday (fixture)", true, monday.getDayOfWeek() == DayOfWeek.MONDAY);
    Reminder sunday = one("{\"id\":\"s\",\"kind\":\"weigh\",\"times\":[\"07:30\"],\"days\":[0]}");
    expectInt("Sunday only -> next Sunday", ms(2026, 12, 6, 7, 30, IST_ID), ReminderMath.nextTrigger(sunday, now, IST));
    Reminder monOnly = one("{\"id\":\"mo\",\"kind\":\"workout\",\"times\":[\"06:00\"],\"days\":[1]}");
    expectInt("Monday 06:00 already passed -> next Monday", ms(2026, 12, 7, 6, 0, IST_ID),
        ReminderMath.nextTrigger(monOnly, now, IST));
    Reminder future = one("{\"id\":\"f\",\"kind\":\"med\",\"times\":[\"08:00\"],\"start\":\"2026-12-05\"}");
    expectInt("start date in the future", ms(2026, 12, 5, 8, 0, IST_ID), ReminderMath.nextTrigger(future, now, IST));
    Reminder ended = one("{\"id\":\"e\",\"kind\":\"med\",\"times\":[\"08:00\"],\"end\":\"2026-11-29\"}");
    expectInt("ended yesterday -> none", -1, ReminderMath.nextTrigger(ended, now, IST));
    Reminder endsToday = one("{\"id\":\"t\",\"kind\":\"med\",\"times\":[\"08:00\"],\"end\":\"2026-11-30\"}");
    expectInt("ends today, time passed -> none", -1, ReminderMath.nextTrigger(endsToday, now, IST));
    expectInt("ends today, time ahead -> today", ms(2026, 11, 30, 8, 0, IST_ID),
        ReminderMath.nextTrigger(endsToday, ms(2026, 11, 30, 6, 0, IST_ID), IST));
    List<Reminder> all = new ArrayList<>(Arrays.asList(sunday, monOnly, future, twice));
    expectInt("earliest over a list", ms(2026, 11, 30, 21, 0, IST_ID), ReminderMath.nextTrigger(all, now, IST));
    expectInt("empty list -> none", -1, ReminderMath.nextTrigger(new ArrayList<Reminder>(), now, IST));
    Reminder ny = one("{\"id\":\"n\",\"kind\":\"med\",\"times\":[\"02:30\"]}");
    expectInt("New York DST night: 02:30 fires at 03:30 EDT", ms(2026, 3, 8, 3, 30, "America/New_York"),
        ReminderMath.nextTrigger(ny, ms(2026, 3, 8, 0, 0, "America/New_York"), NY));
    expectInt("same time in another zone (travel)", ms(2026, 11, 30, 21, 0, "America/New_York"),
        ReminderMath.nextTrigger(twice, ms(2026, 11, 30, 9, 0, "America/New_York"), NY));

    long t0800 = ms(2026, 11, 30, 8, 0, IST_ID);
    Reminder pair = one("{\"id\":\"p\",\"kind\":\"med\",\"times\":[\"08:00\",\"08:15\"]}");
    List<Occurrence> due = ReminderMath.due(pair, t0800 - 60_000, t0800 + 16 * 60_000, IST, 10);
    expectInt("both doses in the window", 2, due.size());
    expectStr("occurrence date/time", "2026-11-30 08:00", due.get(0).date + " " + due.get(0).time);
    expectInt("occurrence instant", t0800, due.get(0).at);
    expectInt("window start is exclusive", 1, ReminderMath.due(pair, t0800, t0800 + 16 * 60_000, IST, 10).size());
    expectInt("window end is inclusive", 1, ReminderMath.due(pair, t0800 - 1, t0800, IST, 10).size());
    expectInt("max limits the count", 1, ReminderMath.due(pair, t0800 - 60_000, t0800 + 16 * 60_000, IST, 1).size());
    Reminder midnight = one("{\"id\":\"mn\",\"kind\":\"water\",\"times\":[\"23:59\",\"00:01\"]}");
    List<Occurrence> across = ReminderMath.due(midnight, ms(2026, 11, 30, 23, 58, IST_ID), ms(2026, 12, 1, 0, 2, IST_ID), IST, 10);
    expectStr("window across midnight", "2026-11-30 23:59, 2026-12-01 00:01",
        across.get(0).date + " " + across.get(0).time + ", " + across.get(1).date + " " + across.get(1).time);
    expectInt("no occurrences for an ended reminder", 0,
        ReminderMath.due(ended, now - 86_400_000L, now, IST, 10).size());

    long n = ms(2026, 11, 30, 12, 0, IST_ID);
    expectInt("first run shows nothing old", n, ReminderMath.windowStart(0, n));
    expectInt("since the last run", n - 10 * 60_000, ReminderMath.windowStart(n - 10 * 60_000, n));
    expectInt("but at most 60 minutes late", n - 60 * 60_000, ReminderMath.windowStart(n - 5 * 3_600_000L, n));
    expectInt("clock moved back -> nothing old", n, ReminderMath.windowStart(n + 3_600_000L, n));
    expectInt("snooze is 10 minutes", n + 600_000, ReminderMath.snoozeUntil(n));
  }

  // --------------------------------------------------------------------------------- shapes --

  private static void shapes() {
    System.out.println("Routes, ids, endpoint and JSON:");
    expectStr("med opens #/meds", "#/meds", ReminderMath.routeFor("med"));
    expectStr("workout opens #/train", "#/train", ReminderMath.routeFor("workout"));
    expectStr("weigh-in opens #/body", "#/body", ReminderMath.routeFor("weigh"));
    expectStr("water opens #/", "#/", ReminderMath.routeFor("water"));
    expect("med notification per dose", true,
        ReminderMath.notificationId("med:a", "med", "2026-11-30", "08:00")
            != ReminderMath.notificationId("med:a", "med", "2026-11-30", "21:00"));
    expectInt("water notification replaces the previous one", "water".hashCode(),
        ReminderMath.notificationId("water", "water", "2026-11-30", "11:00"));

    expectStr("health endpoint from the capture URL", "https://" + SITE + "/api/health?token=abc123",
        ReminderMath.healthEndpoint("https://" + SITE + "/api/ingest?token=abc123", SITE));
    expectStr("host is case-insensitive", "https://" + SITE + "/api/health?token=abc123",
        ReminderMath.healthEndpoint("https://ARTHA-worker.vercel.app/api/ingest?token=abc123", SITE));
    expectStr("key= also works", "https://" + SITE + "/api/health?token=k1",
        ReminderMath.healthEndpoint("https://" + SITE + "/api/ingest?key=k1", SITE));
    expectStr("token is URL-encoded", "https://" + SITE + "/api/health?token=a+b%26c",
        ReminderMath.healthEndpoint("https://" + SITE + "/api/ingest?x=1&token=a%20b%26c", SITE));
    expect("http is refused", true, ReminderMath.healthEndpoint("http://" + SITE + "/api/ingest?token=a", SITE) == null);
    expect("another host is refused", true,
        ReminderMath.healthEndpoint("https://evil.example/api/ingest?token=a", SITE) == null);
    expect("look-alike host is refused", true,
        ReminderMath.healthEndpoint("https://" + SITE + ".evil.example/api/ingest?token=a", SITE) == null);
    expect("user info is refused", true,
        ReminderMath.healthEndpoint("https://u@" + SITE + "/api/ingest?token=a", SITE) == null);
    expect("odd port is refused", true,
        ReminderMath.healthEndpoint("https://" + SITE + ":8443/api/ingest?token=a", SITE) == null);
    expect("no token -> null", true, ReminderMath.healthEndpoint("https://" + SITE + "/api/ingest", SITE) == null);
    expect("not connected -> null", true, ReminderMath.healthEndpoint(null, SITE) == null);

    long at = ms(2026, 11, 30, 8, 2, IST_ID) + 15_000;
    expectStr("reminder event JSON",
        "{\"id\":\"med:abc\",\"kind\":\"med\",\"date\":\"2026-11-30\",\"time\":\"08:00\",\"action\":\"taken\","
            + "\"at\":\"2026-11-30T08:02:15+05:30\",\"medId\":\"abc\"}",
        MiniJson.stringify(ReminderMath.event("med:abc", "med", "abc", "2026-11-30", "08:00", "taken", at, IST)));
    expectStr("non-med event has no medId",
        "{\"id\":\"water\",\"kind\":\"water\",\"date\":\"2026-11-30\",\"time\":\"11:00\",\"action\":\"snoozed\","
            + "\"at\":\"2026-11-30T08:02:15+05:30\"}",
        MiniJson.stringify(ReminderMath.event("water", "water", null, "2026-11-30", "11:00", "snoozed", at, IST)));
    expectStr("dose report JSON",
        "{\"kind\":\"dose\",\"medId\":\"abc\",\"date\":\"2026-11-30\",\"time\":\"08:00\",\"status\":\"skipped\","
            + "\"at\":\"2026-11-30T08:02:15+05:30\"}",
        MiniJson.stringify(ReminderMath.doseBody("abc", "2026-11-30", "08:00", "skipped", at, IST)));
  }

  // -------------------------------------------------------------------------------- helpers --

  private static Reminder one(String json) {
    ParseResult r = ReminderMath.parseList("[" + json + "]");
    if (r.reminders.size() != 1) throw new IllegalStateException("fixture did not parse: " + json);
    return r.reminders.get(0);
  }

  private static long ms(int y, int mo, int d, int h, int mi, String zone) {
    return ZonedDateTime.of(y, mo, d, h, mi, 0, 0, ZoneId.of(zone)).toInstant().toEpochMilli();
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

  private static void expectThrows(String label, String json) {
    boolean threw = false;
    try {
      MiniJson.parse(json);
    } catch (IllegalArgumentException e) {
      threw = true;
    }
    report(label, threw, "expected IllegalArgumentException");
  }
}
