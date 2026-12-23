import app.artha.android.ShareRules;
import java.util.Arrays;

/**
 * Plain-JVM test runner for {@link ShareRules} (no JUnit), the Android-free part of the Deals share
 * target. Exits with status 1 on any failure.
 *
 * <pre>
 *   javac --release 11 -d build/test src/app/artha/android/ShareRules.java test/ShareRulesTest.java
 *   java -cp build/test ShareRulesTest
 * </pre>
 */
public final class ShareRulesTest {
  private static final String PKG = "app.artha.android";
  private static final int SIDE = 1600;
  private static final long PIXELS = 8_000_000L;

  private static int checks;
  private static int failures;

  public static void main(String[] args) {
    System.out.println("ShareRulesTest");

    System.out.println("Readable shared-image URIs:");
    expect("content://media (MediaStore)", true, ShareRules.isReadableShareUri("content", "media", PKG));
    expect("content:// FileProvider of another app", true,
        ShareRules.isReadableShareUri("content", "com.whatsapp.provider.media", PKG));
    expect("CONTENT scheme is case-insensitive", true, ShareRules.isReadableShareUri("CONTENT", "media", PKG));
    expect("cross-profile content://10@media", true, ShareRules.isReadableShareUri("content", "10@media", PKG));
    expect("look-alike authority of another app", true,
        ShareRules.isReadableShareUri("content", "app.artha.androidx.files", PKG));
    expect("file:// is refused", false, ShareRules.isReadableShareUri("file", null, PKG));
    expect("file:// with a host is refused", false, ShareRules.isReadableShareUri("file", "localhost", PKG));
    expect("https:// is refused", false, ShareRules.isReadableShareUri("https", "example.com", PKG));
    expect("no scheme is refused", false, ShareRules.isReadableShareUri(null, "media", PKG));
    expect("empty authority is refused", false, ShareRules.isReadableShareUri("content", "", PKG));
    expect("content://sms is refused", false, ShareRules.isReadableShareUri("content", "sms", PKG));
    expect("content://mms (MMS parts) is refused", false, ShareRules.isReadableShareUri("content", "mms", PKG));
    expect("content://MMS-SMS is refused", false, ShareRules.isReadableShareUri("content", "MMS-SMS", PKG));
    expect("content://10@mms is refused", false, ShareRules.isReadableShareUri("content", "10@mms", PKG));
    expect("Artha's own authority is refused", false, ShareRules.isReadableShareUri("content", PKG, PKG));
    expect("Artha's own sub-authority is refused", false,
        ShareRules.isReadableShareUri("content", PKG + ".fileprovider", PKG));

    System.out.println("EXIF orientation is read for:");
    expect("image/jpeg", true, ShareRules.mayHaveExifOrientation("image/jpeg"));
    expect("IMAGE/JPEG", true, ShareRules.mayHaveExifOrientation("IMAGE/JPEG"));
    expect("image/heif", true, ShareRules.mayHaveExifOrientation("image/heif"));
    expect("image/webp", true, ShareRules.mayHaveExifOrientation("image/webp"));
    expect("not image/png (screenshots)", false, ShareRules.mayHaveExifOrientation("image/png"));
    expect("not null", false, ShareRules.mayHaveExifOrientation(null));

    System.out.println("inSampleSize:");
    expectInt("1080x2400 PNG screenshot decodes at full size", 1, ShareRules.sampleSize(1080, 2400, SIDE, PIXELS, false));
    expectInt("1440x3200 PNG screenshot decodes at full size", 1, ShareRules.sampleSize(1440, 3200, SIDE, PIXELS, false));
    expectInt("1440x3200 JPEG screenshot -> 720x1600", 2, ShareRules.sampleSize(1440, 3200, SIDE, PIXELS, true));
    expectInt("4000x3000 JPEG photo -> 2000x1500", 2, ShareRules.sampleSize(4000, 3000, SIDE, PIXELS, true));
    expectInt("8000x6000 JPEG photo -> 2000x1500", 4, ShareRules.sampleSize(8000, 6000, SIDE, PIXELS, true));
    expectInt("3199x3199 JPEG stays within the pixel budget", 2, ShareRules.sampleSize(3199, 3199, SIDE, PIXELS, true));
    expectInt("1600x1200 JPEG is not sampled", 1, ShareRules.sampleSize(1600, 1200, SIDE, PIXELS, true));
    expectInt("12000x9000 PNG -> 3000x2250", 4, ShareRules.sampleSize(12000, 9000, SIDE, PIXELS, false));
    expectInt("1080x20000 scroll capture -> 540x10000", 2, ShareRules.sampleSize(1080, 20000, SIDE, PIXELS, false));
    expectInt("tiny 640x480 JPEG", 1, ShareRules.sampleSize(640, 480, SIDE, PIXELS, true));
    expectInt("unknown size", 1, ShareRules.sampleSize(-1, -1, SIDE, PIXELS, true));

    System.out.println("Output size (long side <= 1600, never upscaled):");
    expectSize("1080x2400 -> 720x1600", 720, 1600, ShareRules.fitWithin(1080, 2400, SIDE));
    expectSize("2400x1080 -> 1600x720", 1600, 720, ShareRules.fitWithin(2400, 1080, SIDE));
    expectSize("3000x2250 -> 1600x1200", 1600, 1200, ShareRules.fitWithin(3000, 2250, SIDE));
    expectSize("1600x1600 unchanged", 1600, 1600, ShareRules.fitWithin(1600, 1600, SIDE));
    expectSize("1000x800 unchanged", 1000, 800, ShareRules.fitWithin(1000, 800, SIDE));
    expectSize("1x20000 keeps at least 1 px", 1, 1600, ShareRules.fitWithin(1, 20000, SIDE));

    System.out.println("Shared text:");
    expectStr("null -> empty", "", ShareRules.clip(null, 20_000));
    expectStr("trimmed", "Rs 499 Swiggy deal", ShareRules.clip("  Rs 499 Swiggy deal \n", 20_000));
    expectInt("25,000 chars -> 20,000", 20_000, ShareRules.clip(repeat('a', 25_000), 20_000).length());
    String emojiAtLimit = repeat('a', 19_999) + "\uD83D\uDE00" + "tail"; // pair at index 19999-20000
    String clipped = ShareRules.clip(emojiAtLimit, 20_000);
    expectInt("never splits a surrogate pair", 19_999, clipped.length());
    expect("no lone high surrogate at the end", false,
        Character.isHighSurrogate(clipped.charAt(clipped.length() - 1)));
    expectStr("short text unchanged", "₹1,299 on Flipkart", ShareRules.clip("₹1,299 on Flipkart", 20_000));

    System.out.println("Image names:");
    expectStr("Samsung screenshot", "Screenshot_20261129-101500_Swiggy.jpg",
        ShareRules.imageName("Screenshot_20261129-101500_Swiggy.png"));
    expectStr("JPEG keeps its stem", "IMG 1.jpg", ShareRules.imageName("IMG 1.JPEG"));
    expectStr("dots inside the stem are kept", "Screenshot 2026-11-29 at 10.15.00.jpg",
        ShareRules.imageName("Screenshot 2026-11-29 at 10.15.00.png"));
    expectStr("null -> generic", "shared-image.jpg", ShareRules.imageName(null));
    expectStr("empty -> generic", "shared-image.jpg", ShareRules.imageName(""));
    expectStr("folders are dropped", "passwd.jpg", ShareRules.imageName("../../etc/passwd"));
    expectStr("Windows folders are dropped", "cart.jpg", ShareRules.imageName("C:\\Users\\me\\cart.png"));
    expectStr("no extension", "photo.jpg", ShareRules.imageName("photo"));
    expectStr("odd characters replaced", "a_b__c_.jpg", ShareRules.imageName("a<b>:c?.webp"));
    expectStr("leading dots dropped", "png.jpg", ShareRules.imageName(".png"));
    expectStr("Hindi name kept (with vowel signs)", "स्क्रीनशॉट.jpg", ShareRules.imageName("स्क्रीनशॉट.png"));
    expectStr("control characters replaced", "a_b.jpg", ShareRules.imageName("a\nb.png"));
    expectInt("long names capped at 100 + .jpg", 104, ShareRules.imageName(repeat('x', 300) + ".png").length());

    expectStr("download name kept", "Aarav-Mehta-Data-Engineer.pdf", ShareRules.downloadName("Aarav-Mehta-Data-Engineer.pdf"));
    expectStr("download name: folders dropped", "passwd.pdf", ShareRules.downloadName("../../etc/passwd.pdf"));
    expectStr("download name: odd characters", "a_b_c.docx", ShareRules.downloadName("a:b*c.DOCX"));
    expectStr("download name: no extension", "interview", ShareRules.downloadName("interview"));
    expectStr("download name: nothing usable", "artha.pdf", ShareRules.downloadName("....pdf"));
    expectStr("download type: PDF", "application/pdf", ShareRules.downloadType("application/pdf; charset=x"));
    expect("download type: apps are refused", true, ShareRules.downloadType("application/vnd.android.package-archive") == null);
    expect("download type: web pages are refused", true, ShareRules.downloadType("text/html") == null && ShareRules.downloadType(null) == null);

    System.out.println("Deals route detection (URL fragment):");
    expect("/deals", true, ShareRules.isDealsRoute("/deals"));
    expect("/deals?shared=1", true, ShareRules.isDealsRoute("/deals?shared=1"));
    expect("/deals/", true, ShareRules.isDealsRoute("/deals/"));
    expect("/deals//?a=b", true, ShareRules.isDealsRoute("/deals//?a=b"));
    expect("#/deals", true, ShareRules.isDealsRoute("#/deals"));
    expect("not /deals/123", false, ShareRules.isDealsRoute("/deals/123"));
    expect("not /dealsx", false, ShareRules.isDealsRoute("/dealsx"));
    expect("not /Deals", false, ShareRules.isDealsRoute("/Deals"));
    expect("not /transactions?next=/deals", false, ShareRules.isDealsRoute("/transactions?next=/deals"));
    expect("not /", false, ShareRules.isDealsRoute("/"));
    expect("not empty", false, ShareRules.isDealsRoute(""));
    expect("not null (no fragment)", false, ShareRules.isDealsRoute(null));

    System.out.println(checks + " checks, " + failures + " failed");
    if (failures > 0) System.exit(1);
  }

  private static String repeat(char c, int n) {
    char[] chars = new char[n];
    Arrays.fill(chars, c);
    return new String(chars);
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

  private static void expectSize(String label, int w, int h, int[] got) {
    report(label, got.length == 2 && got[0] == w && got[1] == h,
        "expected " + w + "x" + h + ", got " + Arrays.toString(got));
  }
}
