package app.artha.android;

import java.util.TimeZone;

/**
 * Local dates and times in a time zone, in plain Java without java.time (minSdk 24 has no
 * java.time), so reminders work on every supported Android version and run in the JVM tests.
 *
 * <p>Dates are "epoch days" (days since 1970-01-01, as a long), times are minutes since local
 * midnight (0..1439). Text forms: "YYYY-MM-DD", "HH:MM" and ISO-8601 instants with the local offset,
 * e.g. "2026-11-30T09:00:00+05:30" ("Z" when the offset is zero).
 */
public final class CivilTime {
  private CivilTime() {}

  public static final long MINUTE_MS = 60_000L;
  public static final long HOUR_MS = 60 * MINUTE_MS;
  public static final long DAY_MS = 24 * HOUR_MS;
  /** "No date" marker for optional epoch days (start/end of a reminder). */
  public static final long NO_DAY = Long.MIN_VALUE;

  /** The local date (epoch day) of an instant. */
  public static long epochDay(long epochMs, TimeZone tz) {
    return Math.floorDiv(epochMs + tz.getOffset(epochMs), DAY_MS);
  }

  /** Minutes since local midnight of an instant (0..1439). */
  public static int minuteOfDay(long epochMs, TimeZone tz) {
    long local = epochMs + tz.getOffset(epochMs);
    return (int) (Math.floorMod(local, DAY_MS) / MINUTE_MS);
  }

  /** 0 = Sunday ... 6 = Saturday (1970-01-01 was a Thursday). */
  public static int dayOfWeek(long epochDay) {
    return (int) Math.floorMod(epochDay + 4L, 7L);
  }

  /**
   * The instant of a local wall-clock time, resolved like java.time's ZonedDateTime.of: a time
   * skipped by a daylight-saving jump moves forward by the jump (02:30 on a 02:00 -> 03:00 night is
   * 03:30), and a time that occurs twice resolves to the earlier instant.
   */
  public static long atLocal(long epochDay, int minuteOfDay, TimeZone tz) {
    long local = epochDay * DAY_MS + minuteOfDay * MINUTE_MS;
    long guess = local - tz.getRawOffset();
    long best = Long.MAX_VALUE;
    for (int k = -1; k <= 1; k++) {
      int offset = tz.getOffset(guess + k * 3 * HOUR_MS);
      long utc = local - offset;
      if (tz.getOffset(utc) == offset && utc < best) best = utc;
    }
    if (best != Long.MAX_VALUE) return best;
    return local - tz.getOffset(guess - 3 * HOUR_MS); // in a gap: the offset before the jump
  }

  /** Local midnight that starts {@code epochDay} (moved forward if midnight was skipped). */
  public static long startOfDay(long epochDay, TimeZone tz) {
    return atLocal(epochDay, 0, tz);
  }

  /** {year, month 1-12, day 1-31} of an epoch day (proleptic Gregorian). */
  public static int[] civil(long epochDay) {
    long z = epochDay + 719_468L;
    long era = Math.floorDiv(z, 146_097L);
    long doe = z - era * 146_097L;
    long yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    long doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    long mp = (5 * doy + 2) / 153;
    long d = doy - (153 * mp + 2) / 5 + 1;
    long m = mp < 10 ? mp + 3 : mp - 9;
    long y = yoe + era * 400 + (m <= 2 ? 1 : 0);
    return new int[] {(int) y, (int) m, (int) d};
  }

  /** Epoch day of a calendar date (no validation; see {@link #parseDate}). */
  public static long epochDayOf(int year, int month, int day) {
    long y = month <= 2 ? year - 1 : year;
    long era = Math.floorDiv(y, 400L);
    long yoe = y - era * 400;
    long mp = month > 2 ? month - 3 : month + 9;
    long doy = (153 * mp + 2) / 5 + day - 1;
    long doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146_097L + doe - 719_468L;
  }

  /** "YYYY-MM-DD". */
  public static String formatDate(long epochDay) {
    int[] c = civil(epochDay);
    StringBuilder sb = new StringBuilder(10);
    pad(sb, c[0], 4).append('-');
    pad(sb, c[1], 2).append('-');
    return pad(sb, c[2], 2).toString();
  }

  /**
   * Epoch day of "YYYY-MM-DD" (a longer ISO timestamp such as "2026-11-30T00:00:00Z" uses its date
   * part), or {@link #NO_DAY} when it is not a real calendar date.
   */
  public static long parseDate(String s) {
    if (s == null) return NO_DAY;
    String t = s.trim();
    if (t.length() > 10 && (t.charAt(10) == 'T' || t.charAt(10) == ' ')) t = t.substring(0, 10);
    if (t.length() != 10 || t.charAt(4) != '-' || t.charAt(7) != '-') return NO_DAY;
    int y = digits(t, 0, 4);
    int m = digits(t, 5, 7);
    int d = digits(t, 8, 10);
    if (y < 1900 || y > 2999 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return NO_DAY;
    return epochDayOf(y, m, d);
  }

  /** "HH:MM" for minutes since midnight. */
  public static String formatTime(int minuteOfDay) {
    StringBuilder sb = new StringBuilder(5);
    pad(sb, minuteOfDay / 60, 2).append(':');
    return pad(sb, minuteOfDay % 60, 2).toString();
  }

  /** Minutes since midnight of "HH:MM", "H:MM" or "HH:MM:SS" (seconds ignored), or -1. */
  public static int parseTime(String s) {
    if (s == null) return -1;
    String t = s.trim();
    int colon = t.indexOf(':');
    if (colon < 1 || colon > 2) return -1;
    if (t.length() == colon + 6 && t.charAt(colon + 3) == ':') {
      if (digits(t, colon + 4, colon + 6) < 0) return -1;
      t = t.substring(0, colon + 3);
    }
    if (t.length() != colon + 3) return -1;
    int h = digits(t, 0, colon);
    int m = digits(t, colon + 1, colon + 3);
    if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
    return h * 60 + m;
  }

  /** ISO-8601 with the local offset at that instant, second precision. */
  public static String iso(long epochMs, TimeZone tz) {
    int offset = tz.getOffset(epochMs);
    long local = epochMs + offset;
    long day = Math.floorDiv(local, DAY_MS);
    long msOfDay = Math.floorMod(local, DAY_MS);
    int secs = (int) (msOfDay / 1000);
    StringBuilder sb = new StringBuilder(25);
    sb.append(formatDate(day)).append('T');
    pad(sb, secs / 3600, 2).append(':');
    pad(sb, secs / 60 % 60, 2).append(':');
    pad(sb, secs % 60, 2);
    if (offset == 0) return sb.append('Z').toString();
    int mins = Math.abs(offset) / 60_000;
    sb.append(offset < 0 ? '-' : '+');
    pad(sb, mins / 60, 2).append(':');
    return pad(sb, mins % 60, 2).toString();
  }

  public static int daysInMonth(int year, int month) {
    switch (month) {
      case 2:
        boolean leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
        return leap ? 29 : 28;
      case 4:
      case 6:
      case 9:
      case 11:
        return 30;
      default:
        return 31;
    }
  }

  /** Non-negative integer from ASCII digits s[from, to), or -1. */
  private static int digits(String s, int from, int to) {
    if (from >= to) return -1;
    int n = 0;
    for (int i = from; i < to; i++) {
      char c = s.charAt(i);
      if (c < '0' || c > '9') return -1;
      n = n * 10 + (c - '0');
    }
    return n;
  }

  private static StringBuilder pad(StringBuilder sb, int value, int width) {
    String v = Integer.toString(value);
    for (int i = v.length(); i < width; i++) sb.append('0');
    return sb.append(v);
  }
}
