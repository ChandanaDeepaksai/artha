package app.artha.android;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Handler;
import android.os.Parcelable;
import android.provider.OpenableColumns;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Deals share target: turns an ACTION_SEND / ACTION_SEND_MULTIPLE intent from another app into the
 * one pending share that the page collects with {@code ArthaAndroid.takeShared()}.
 *
 * <p>Shares live in memory only (never on disk), and there is at most one: a new share replaces the
 * previous one, even while that one is still being prepared. Images are read through the URI
 * permission granted with the share and re-encoded off the main thread (EXIF orientation applied,
 * long side at most {@link #MAX_IMAGE_SIDE} px, JPEG quality {@link #JPEG_QUALITY}) into a data: URL.
 * Text keeps at most {@link #MAX_TEXT_CHARS} chars plus the subject.
 */
final class ShareInbox {
  private ShareInbox() {}

  static final int MAX_TEXT_CHARS = 20_000;
  static final int MAX_SUBJECT_CHARS = 1_000;
  static final int MAX_IMAGE_SIDE = 1600;
  static final int JPEG_QUALITY = 80;
  /** Larger JPEGs (after downscaling and compression) are rejected. */
  static final int MAX_JPEG_BYTES = 3 * 1024 * 1024;
  /** Pixels decoded at full size before inSampleSize is used for non-JPEG images (~32 MB ARGB). */
  static final long MAX_DECODE_PIXELS = 8_000_000L;

  /** {@link #receive} results. */
  static final int REJECTED = 0;
  static final int READY = 1;
  static final int PREPARING = 2;

  /** Main-thread outcome of an accepted share: 0 when it is ready, else a toast message. */
  interface Listener {
    void onShare(int errorMessage);
  }

  private static final Object LOCK = new Object();
  /** The pending share as JSON, or "" (guarded by LOCK). */
  private static String pending = "";
  /** Bumped by every new share and by clear(), so superseded image jobs are dropped (LOCK). */
  private static int generation;

  static boolean isShareIntent(Intent intent) {
    if (intent == null) return false;
    String action = intent.getAction();
    return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
  }

  /** An image share: SEND_MULTIPLE (images only), or SEND with an image/* type. */
  static boolean isImageShare(Intent intent) {
    if (!isShareIntent(intent)) return false;
    String type = intent.getType();
    return Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())
        || (type != null && type.toLowerCase(Locale.ROOT).startsWith("image/"));
  }

  /** Returns the pending share as JSON and clears it; "" when nothing is waiting. */
  static String take() {
    synchronized (LOCK) {
      String share = pending;
      pending = "";
      return share;
    }
  }

  /** Drops the pending share and any image still being prepared. */
  static void clear() {
    synchronized (LOCK) {
      pending = "";
      generation++;
    }
  }

  /**
   * Receives a share intent (main thread). Any earlier share is dropped first.
   *
   * <ul>
   *   <li>{@link #READY}: text, stored before this returns;
   *   <li>{@link #PREPARING}: an image, decoded on a background thread;
   *   <li>{@link #REJECTED}: nothing usable (no readable image URI, no text). The listener is not
   *       called.
   * </ul>
   *
   * For READY and PREPARING the listener is called later on {@code main}, unless a newer share or
   * {@link #clear()} came first.
   */
  static int receive(Context context, Intent intent, Handler main, Listener listener) {
    if (!isShareIntent(intent)) return REJECTED;
    final int job;
    synchronized (LOCK) {
      pending = "";
      job = ++generation;
    }
    boolean multiple = Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction());
    final Uri image = isImageShare(intent) ? firstImageUri(intent, context.getPackageName()) : null;
    if (image != null) {
      final Context app = context.getApplicationContext();
      new Thread(() -> {
        Prepared result = prepareImage(app, image);
        main.post(() -> deliver(job, result.json, result.error, listener));
      }, "artha-share").start();
      return PREPARING;
    }
    String text = multiple ? null : textJson(intent);
    if (text == null) return REJECTED;
    synchronized (LOCK) {
      if (job == generation) pending = text;
    }
    main.post(() -> deliver(job, null, 0, listener));
    return READY;
  }

  private static void deliver(int job, String json, int error, Listener listener) {
    synchronized (LOCK) {
      if (job != generation) return; // superseded by a newer share, or cleared
      if (json != null) pending = json;
    }
    listener.onShare(error);
  }

  // ---------------------------------------------------------------------------------- intent --

  /** The first readable image URI from EXTRA_STREAM (a list for SEND_MULTIPLE) or the ClipData. */
  @SuppressWarnings("deprecation") // the typed getParcelable*Extra overloads need API 33
  private static Uri firstImageUri(Intent intent, String ownPackage) {
    List<Uri> uris = new ArrayList<>();
    try {
      if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
        ArrayList<Parcelable> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
        if (streams != null) {
          for (Parcelable p : streams) {
            if (p instanceof Uri) uris.add((Uri) p);
          }
        }
      } else {
        Parcelable p = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (p instanceof Uri) uris.add((Uri) p);
      }
    } catch (RuntimeException e) {
      // Malformed extras from the sending app; the ClipData below may still have the image.
    }
    ClipData clip = intent.getClipData();
    if (clip != null) {
      for (int i = 0; i < clip.getItemCount(); i++) {
        Uri u = clip.getItemAt(i).getUri();
        if (u != null) uris.add(u);
      }
    }
    for (Uri u : uris) {
      if (ShareRules.isReadableShareUri(u.getScheme(), u.getAuthority(), ownPackage)) return u;
    }
    return null;
  }

  /** {"kind":"text","text":...,"subject":...} or null when both are empty. */
  private static String textJson(Intent intent) {
    String text;
    String subject;
    try {
      text = string(intent.getCharSequenceExtra(Intent.EXTRA_TEXT));
      subject = string(intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT));
    } catch (RuntimeException e) {
      return null; // malformed extras from the sending app
    }
    if (text.trim().isEmpty()) {
      ClipData clip = intent.getClipData();
      if (clip != null && clip.getItemCount() > 0) text = string(clip.getItemAt(0).getText());
    }
    text = ShareRules.clip(text, MAX_TEXT_CHARS);
    subject = ShareRules.clip(subject, MAX_SUBJECT_CHARS);
    if (text.isEmpty() && subject.isEmpty()) return null;
    try {
      return new JSONObject()
          .put("kind", "text")
          .put("text", text)
          .put("subject", subject)
          .toString();
    } catch (JSONException e) {
      return null;
    }
  }

  private static String string(CharSequence s) {
    return s == null ? "" : s.toString();
  }

  // ----------------------------------------------------------------------------------- image --

  /** Outcome of preparing an image: json on success, otherwise error is a toast message. */
  private static final class Prepared {
    final String json;
    final int error;

    Prepared(String json, int error) {
      this.json = json;
      this.error = error;
    }
  }

  /** Background thread: decode, orient, downscale, JPEG-encode and wrap as a data: URL. */
  private static Prepared prepareImage(Context c, Uri uri) {
    ContentResolver cr = c.getContentResolver();
    Bitmap bitmap = null;
    try {
      BitmapFactory.Options bounds = new BitmapFactory.Options();
      bounds.inJustDecodeBounds = true;
      try (InputStream in = cr.openInputStream(uri)) {
        if (in == null) return failed();
        BitmapFactory.decodeStream(in, null, bounds);
      }
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return failed(); // not an image
      int orientation = ShareRules.mayHaveExifOrientation(bounds.outMimeType)
          ? readOrientation(cr, uri)
          : ExifInterface.ORIENTATION_NORMAL;
      int sample = ShareRules.sampleSize(bounds.outWidth, bounds.outHeight, MAX_IMAGE_SIDE,
          MAX_DECODE_PIXELS, "image/jpeg".equalsIgnoreCase(bounds.outMimeType));
      for (int attempt = 0; bitmap == null; attempt++) {
        try {
          bitmap = decode(cr, uri, sample);
          if (bitmap == null) return failed();
        } catch (OutOfMemoryError e) {
          if (attempt >= 2) return failed();
          sample *= 2; // try again at half the size
        }
      }
      bitmap = halveWhileLarge(bitmap);
      bitmap = orientAndFit(bitmap, orientation);
      ByteArrayOutputStream jpeg = new ByteArrayOutputStream(256 * 1024);
      if (!bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, jpeg)) return failed();
      bitmap.recycle();
      bitmap = null;
      if (jpeg.size() > MAX_JPEG_BYTES) return new Prepared(null, R.string.share_too_large);
      String dataUrl =
          "data:image/jpeg;base64," + Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP);
      jpeg = null;
      String json = new JSONObject()
          .put("kind", "image")
          .put("dataUrl", dataUrl)
          .put("mime", "image/jpeg")
          .put("name", ShareRules.imageName(displayName(cr, uri)))
          .toString();
      return new Prepared(json, 0);
    } catch (Exception | OutOfMemoryError e) {
      // No permission for the URI, unreadable or not an image, or out of memory.
      return failed();
    } finally {
      if (bitmap != null) bitmap.recycle();
    }
  }

  private static Prepared failed() {
    return new Prepared(null, R.string.share_failed);
  }

  private static Bitmap decode(ContentResolver cr, Uri uri, int sample) throws IOException {
    BitmapFactory.Options options = new BitmapFactory.Options();
    options.inSampleSize = sample;
    options.inPreferredConfig = Bitmap.Config.ARGB_8888;
    try (InputStream in = cr.openInputStream(uri)) {
      return in == null ? null : BitmapFactory.decodeStream(in, null, options);
    }
  }

  private static int readOrientation(ContentResolver cr, Uri uri) {
    try (InputStream in = cr.openInputStream(uri)) {
      if (in != null) {
        return new ExifInterface(in)
            .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
      }
    } catch (Exception | OutOfMemoryError e) {
      // No readable EXIF: keep the pixels as they are.
    }
    return ExifInterface.ORIENTATION_NORMAL;
  }

  /** Halves (filtered) while the long side is at least twice the target, so text stays crisp. */
  private static Bitmap halveWhileLarge(Bitmap b) {
    while (Math.max(b.getWidth(), b.getHeight()) >= 2 * MAX_IMAGE_SIDE) {
      Bitmap half = Bitmap.createScaledBitmap(
          b, Math.max(1, b.getWidth() / 2), Math.max(1, b.getHeight() / 2), true);
      if (half != b) b.recycle();
      b = half;
    }
    return b;
  }

  /**
   * Applies the EXIF orientation and fits the long side to MAX_IMAGE_SIDE, drawn over white (JPEG
   * has no transparency). Returns src when nothing changes; otherwise src is recycled.
   */
  private static Bitmap orientAndFit(Bitmap src, int orientation) {
    Matrix m = orientationMatrix(orientation);
    RectF box = new RectF(0, 0, src.getWidth(), src.getHeight());
    m.mapRect(box);
    int width = Math.round(box.width());
    int height = Math.round(box.height());
    int[] size = ShareRules.fitWithin(width, height, MAX_IMAGE_SIDE);
    if (m.isIdentity() && size[0] == width && size[1] == height && !src.hasAlpha()) return src;
    m.postTranslate(-box.left, -box.top);
    m.postScale((float) size[0] / width, (float) size[1] / height);
    Bitmap out = Bitmap.createBitmap(size[0], size[1], Bitmap.Config.ARGB_8888);
    Canvas canvas = new Canvas(out);
    canvas.drawColor(Color.WHITE);
    canvas.drawBitmap(src, m, new Paint(Paint.FILTER_BITMAP_FLAG | Paint.DITHER_FLAG));
    src.recycle();
    return out;
  }

  private static Matrix orientationMatrix(int orientation) {
    Matrix m = new Matrix();
    switch (orientation) {
      case ExifInterface.ORIENTATION_FLIP_HORIZONTAL:
        m.setScale(-1, 1);
        break;
      case ExifInterface.ORIENTATION_ROTATE_180:
        m.setRotate(180);
        break;
      case ExifInterface.ORIENTATION_FLIP_VERTICAL:
        m.setScale(1, -1);
        break;
      case ExifInterface.ORIENTATION_TRANSPOSE:
        m.setRotate(90);
        m.postScale(-1, 1);
        break;
      case ExifInterface.ORIENTATION_ROTATE_90:
        m.setRotate(90);
        break;
      case ExifInterface.ORIENTATION_TRANSVERSE:
        m.setRotate(-90);
        m.postScale(-1, 1);
        break;
      case ExifInterface.ORIENTATION_ROTATE_270:
        m.setRotate(-90);
        break;
      default: // ORIENTATION_NORMAL / ORIENTATION_UNDEFINED
        break;
    }
    return m;
  }

  /** The provider's display name (e.g. "Screenshot_20261129-101500_Swiggy.png"), or null. */
  private static String displayName(ContentResolver cr, Uri uri) {
    try (Cursor cursor =
        cr.query(uri, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
      if (cursor != null && cursor.moveToFirst()) {
        int i = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
        if (i >= 0 && !cursor.isNull(i)) return cursor.getString(i);
      }
    } catch (RuntimeException e) {
      // Some providers don't support queries: fall back to a generic name.
    }
    return null;
  }
}
