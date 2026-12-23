import app.artha.android.LinkedInFilter;

/**
 * Plain-JVM test runner for {@link LinkedInFilter} (no JUnit): which LinkedIn notifications go to the
 * user's own Artha. Exits with status 1 on any failure. People and companies are made up.
 */
public final class LinkedInFilterTest {
  private static int checks;
  private static int failures;

  private static final String[][] NEWS = {
    {"message", "Meera Kulkarni", "Hi Aarav, we have an opening for an ML Engineer. Could you share your notice period?"},
    {"job alert", "New job for you", "Data Engineer at Banyan Data in Hyderabad and 12 others"},
    {"is hiring", "LinkedIn", "Nimbus Analytics is hiring a Data Engineer in Bengaluru"},
    {"application viewed", "Your application was viewed", "Orbit Health viewed your application"},
    {"invitation", "LinkedIn", "Kabir Sethi wants to connect"},
    {"title only", "Your application was viewed by Orbit Health", ""},
    {"a message that mentions a code review", "Rohit Sen", "Can you do a code review tomorrow? I liked your last post."},
    {"emoji", "Ananya Rao", "Congratulations \uD83C\uDF89 on the launch"},
  };

  private static final String[][] DROP = {
    {"sign-in code", "LinkedIn", "Your LinkedIn verification code is 482913"},
    {"OTP", "LinkedIn", "123456 is your one-time password. Don't share it with anyone."},
    {"PIN", "LinkedIn", "Here's your PIN: 552211"},
    {"new device", "Security alert", "New device signed in to your account"},
    {"unusual activity", "LinkedIn", "We noticed unusual activity on your account"},
    {"upload progress", "LinkedIn", "Uploading your video"},
    {"posting", "Posting to LinkedIn", "Posting\u2026 42%"},
    {"summary", "LinkedIn", "You have 5 new notifications"},
    {"summary 2", "LinkedIn", "12 new messages"},
    {"empty", "", ""},
    {"nothing", null, null},
  };

  public static void main(String[] args) {
    for (String[] n : NEWS) check("keeps: " + n[0], LinkedInFilter.isNews(n[1], n[2]));
    for (String[] n : DROP) check("drops: " + n[0], !LinkedInFilter.isNews(n[1], n[2]));

    LinkedInFilter f = new LinkedInFilter();
    long t = 1_800_000_000_000L;
    check("first time", f.isNew("Meera", "Hello", t));
    check("the same again an hour later", !f.isNew("Meera", " hello ", t + 3_600_000L));
    check("another text", f.isNew("Meera", "Hello again", t));
    check("the same after a day", f.isNew("Meera", "Hello", t + 26 * 3_600_000L));
    for (int i = 0; i < 200; i++) f.isNew("x", "n" + i, t);
    check("memory stays small", f.isNew("x", "n0", t));

    check("clip keeps short text", "abc".equals(LinkedInFilter.clip(" abc ", 10)));
    check("clip cuts", LinkedInFilter.clip("abcdef", 3).equals("abc"));
    check("clip never splits an emoji", LinkedInFilter.clip("ab\uD83C\uDF89", 3).equals("ab"));
    check("clip null", LinkedInFilter.clip(null, 3).isEmpty());

    System.out.println((failures == 0 ? "PASS " : "FAIL ") + (checks - failures) + "/" + checks);
    if (failures > 0) System.exit(1);
  }

  private static void check(String what, boolean ok) {
    checks++;
    if (ok) return;
    failures++;
    System.out.println("  FAILED: " + what);
  }
}
