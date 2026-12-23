package app.artha.android;

import java.util.Locale;

/**
 * Pure-Java rules for the Deals share target (no Android types, so test/ShareRulesTest.java runs
 * them on the JVM): which shared URIs may be read, how large images are decoded and scaled, how
 * shared text and file names are trimmed, and when the page is already on the Deals route.
 */
public final class ShareRules {
  private ShareRules() {}

  /** The web app's Deals route (hash path), e.g. https://site/#/deals?shared=1. */
  public static final String DEALS_PATH = "/deals";

  /** Longest file-name stem kept for a shared image (before ".jpg"). */
  public static final int MAX_NAME_CHARS = 100;

  /** Content providers Artha must never read on another app's behalf (Artha holds READ_SMS). */
  private static final String[] BLOCKED_AUTHORITIES = {
    "sms", "mms", "mms-sms", "sms-changes", "telephony",
  };

  /**
   * Shared images are read only from content:// URIs of other apps. Never file:// (it could point
   * at Artha's own private files), never Artha's own authorities, and never the SMS/MMS providers,
   * which Artha could otherwise open with its own READ_SMS permission for an app that has none.
   */
  public static boolean isReadableShareUri(String scheme, String authority, String ownPackage) {
    if (!"content".equalsIgnoreCase(scheme) || authority == null) return false;
    String a = authority.toLowerCase(Locale.ROOT);
    int at = a.lastIndexOf('@'); // cross-profile shares look like content://10@authority/...
    if (at >= 0) a = a.substring(at + 1);
    if (a.isEmpty()) return false;
    for (String blocked : BLOCKED_AUTHORITIES) {
      if (a.equals(blocked)) return false;
    }
    if (ownPackage != null && !ownPackage.isEmpty()) {
      String own = ownPackage.toLowerCase(Locale.ROOT);
      if (a.equals(own) || a.startsWith(own + ".")) return false;
    }
    return true;
  }

  /** Formats whose EXIF orientation is worth reading (screenshots are PNG and always upright). */
  public static boolean mayHaveExifOrientation(String mimeType) {
    if (mimeType == null) return false;
    switch (mimeType.toLowerCase(Locale.ROOT)) {
      case "image/jpeg":
      case "image/heif":
      case "image/heic":
      case "image/webp":
        return true;
      default:
        return false;
    }
  }

  /**
   * BitmapFactory inSampleSize (a power of two). JPEG decoders scale cleanly, so a JPEG is sampled
   * down to just above maxSide. Other formats are sampled by skipping pixels, which blurs small
   * text, so they are sampled only to stay within maxPixels; the rest of the downscale is filtered.
   */
  public static int sampleSize(int width, int height, int maxSide, long maxPixels, boolean jpeg) {
    if (width <= 0 || height <= 0 || maxSide <= 0) return 1;
    int sample = 1;
    if (jpeg) {
      int longSide = Math.max(width, height);
      while (longSide / (sample * 2) >= maxSide) sample *= 2;
    }
    while (sample < (1 << 20) && (long) (width / sample) * (height / sample) > maxPixels) {
      sample *= 2;
    }
    return sample;
  }

  /** {width, height} scaled so the long side is at most maxSide (never scaled up). */
  public static int[] fitWithin(int width, int height, int maxSide) {
    int longSide = Math.max(width, height);
    if (longSide <= 0 || longSide <= maxSide) return new int[] {width, height};
    double scale = (double) maxSide / longSide;
    return new int[] {
      Math.max(1, (int) Math.round(width * scale)), Math.max(1, (int) Math.round(height * scale))
    };
  }

  /** Trims surrounding whitespace and keeps at most maxChars chars without splitting a surrogate pair. */
  public static String clip(String text, int maxChars) {
    if (text == null) return "";
    String t = text.trim();
    if (t.length() <= maxChars) return t;
    int end = Math.max(0, maxChars);
    if (end > 0 && Character.isHighSurrogate(t.charAt(end - 1))) end--;
    return t.substring(0, end);
  }

  /**
   * A display name for a shared image that is re-encoded as JPEG: the original name without its
   * folder and extension, unusual characters replaced by '_', at most {@link #MAX_NAME_CHARS}
   * chars, plus ".jpg". "shared-image.jpg" when nothing usable is left.
   */
  public static String imageName(String displayName) {
    String s = displayName == null ? "" : displayName;
    int slash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    if (slash >= 0) s = s.substring(slash + 1);
    int dot = s.lastIndexOf('.');
    if (dot > 0) s = s.substring(0, dot);
    StringBuilder b = new StringBuilder();
    for (int i = 0; i < s.length(); ) {
      int cp = s.codePointAt(i);
      i += Character.charCount(cp);
      boolean keep = isNameChar(cp);
      int add = keep ? Character.charCount(cp) : 1;
      if (b.length() + add > MAX_NAME_CHARS) break;
      if (keep) {
        b.appendCodePoint(cp);
      } else {
        b.append('_');
      }
    }
    String stem = b.toString().trim();
    int start = 0;
    while (start < stem.length() && stem.charAt(start) == '.') start++;
    stem = stem.substring(start).trim();
    return (stem.isEmpty() ? "shared-image" : stem) + ".jpg";
  }

  /** File types the page may save to Downloads (résumés, calendar entries, exports, the form filler). */
  public static String downloadType(String mime) {
    String m = mime == null ? "" : mime.trim().toLowerCase(Locale.ROOT);
    int semi = m.indexOf(';');
    if (semi >= 0) m = m.substring(0, semi).trim();
    switch (m) {
      case "application/pdf":
      case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      case "text/calendar":
      case "text/csv":
      case "application/json":
      case "application/zip":
        return m;
      default:
        return null;
    }
  }

  /** A safe file name for Downloads: no folders, no leading dots, unusual characters as '_'. */
  public static String downloadName(String name) {
    String s = name == null ? "" : name;
    int slash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    if (slash >= 0) s = s.substring(slash + 1);
    int dot = s.lastIndexOf('.');
    String ext = dot > 0 && s.length() - dot <= 6 ? s.substring(dot + 1).replaceAll("[^A-Za-z0-9]", "") : "";
    String stem = imageName(ext.isEmpty() ? s + ".x" : s);
    stem = stem.substring(0, stem.length() - ".jpg".length());
    if ("shared-image".equals(stem)) stem = "artha";
    return ext.isEmpty() ? stem : stem + "." + ext.toLowerCase(Locale.ROOT);
  }

  private static boolean isNameChar(int cp) {
    if (Character.isLetterOrDigit(cp)) return true;
    switch (Character.getType(cp)) {
      case Character.NON_SPACING_MARK: // Indic vowel signs, viramas, ...
      case Character.COMBINING_SPACING_MARK:
      case Character.ENCLOSING_MARK:
        return true;
      default:
        return " -_.()+,".indexOf(cp) >= 0;
    }
  }

  /**
   * True when a URL fragment is the Deals route, matching the web app's router: "/deals",
   * "/deals/", "/deals?shared=1" (a leading '#' is ignored). "/deals/123" is not.
   */
  public static boolean isDealsRoute(String fragment) {
    if (fragment == null) return false;
    String f = fragment.startsWith("#") ? fragment.substring(1) : fragment;
    int q = f.indexOf('?');
    String path = q >= 0 ? f.substring(0, q) : f;
    int end = path.length();
    while (end > 1 && path.charAt(end - 1) == '/') end--;
    return DEALS_PATH.equals(path.substring(0, end));
  }
}
