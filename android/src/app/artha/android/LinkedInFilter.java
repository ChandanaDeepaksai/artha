package app.artha.android;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Decides, on the phone, which notifications of the LinkedIn app are sent to the user's own Artha
 * (Artha Jobs). Off by default; see {@link LinkedInListener}.
 *
 * <p>Kept: messages, job alerts, application updates, invitations and other news from LinkedIn.
 * Never kept: sign-in codes and security messages, upload / download progress, "you have N new
 * notifications" summaries, empty ones, and the same notification posted again within a few hours
 * (Android re-posts them when an app updates its list).
 *
 * <p>Pure Java (no Android imports) so it can be tested on a plain JVM: test/LinkedInFilterTest.java.
 * The server reads the text again and has the final word.
 */
public final class LinkedInFilter {
  public static final String PACKAGE = "com.linkedin.android";
  static final int MAX_TITLE = 300;
  static final int MAX_TEXT = 4000;
  private static final long REPEAT_MS = 6 * 60 * 60 * 1000L;
  private static final int REMEMBER = 60;

  /** Codes, passwords and account-security wording: these must not leave the phone. */
  private static final Pattern SECRET = Pattern.compile(
      "\\b(?:otp|one[- ]time|verification code|security code|passcode|password|two[- ]step"
          + "|sign[- ]?in (?:code|attempt|request)|log[- ]?in (?:code|attempt)|new (?:device|sign[- ]?in)"
          + "|unusual (?:activity|sign)|your (?:pin|code)|(?:pin|code) (?:is|:))\\b");

  /** Progress and housekeeping, not news. */
  private static final Pattern NOISE = Pattern.compile(
      "^(?:uploading|downloading|posting|sending|syncing|checking for)\\b"
          + "|^you have \\d+\\+? (?:new|unread) (?:notifications?|updates?|messages?)\\b"
          + "|^\\d+\\+? (?:new|unread) (?:notifications?|updates?|messages?)$"
          + "|\\b(?:upload|download) (?:complete|failed|paused)\\b");

  private final Map<String, Long> seen = new LinkedHashMap<>();

  /** Is this worth sending? {@code title} and {@code text} as the notification shows them. */
  public static boolean isNews(String title, String text) {
    String all = SmsFilter.normalize((title == null ? "" : title) + " " + (text == null ? "" : text));
    if (all.length() < 4) return false;
    if (SECRET.matcher(all).find() || SmsFilter.isOtp(all)) return false;
    String body = SmsFilter.normalize(text == null || text.trim().isEmpty() ? String.valueOf(title) : text);
    return !NOISE.matcher(body).find() && !NOISE.matcher(all).find();
  }

  /** True the first time; false for the same notification again within six hours. */
  public synchronized boolean isNew(String title, String text, long now) {
    String key = SmsFilter.normalize(title == null ? "" : title) + "|" + SmsFilter.normalize(text == null ? "" : text);
    Long before = seen.remove(key);
    seen.put(key, now);
    while (seen.size() > REMEMBER) seen.remove(seen.keySet().iterator().next());
    return before == null || now - before > REPEAT_MS || now < before;
  }

  /** Trimmed to {@code max} characters without cutting an emoji in half. */
  public static String clip(String s, int max) {
    if (s == null) return "";
    String t = s.trim();
    if (t.length() <= max) return t;
    int end = Character.isHighSurrogate(t.charAt(max - 1)) ? max - 1 : max;
    return t.substring(0, end);
  }
}
