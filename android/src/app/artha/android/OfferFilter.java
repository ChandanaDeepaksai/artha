package app.artha.android;

import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Opt-in filter for "coupons from brand SMS" (off by default), run on the phone before anything
 * leaves it.
 *
 * <p>A message is forwarded as an offer only when ALL of these hold:
 *
 * <ol>
 *   <li>the user turned the option on (and the app is connected; the caller checks that);
 *   <li>the sender is one of the brand headers below: the DLT header after the "XX-" prefix (an
 *       optional "-P"/"-S"/"-T"/"-G" suffix is ignored), or the plain header, case-insensitive.
 *       Phone numbers and numeric short codes never match, so personal messages never qualify;
 *   <li>the text carries an offer: a % or ₹ discount / cashback ("50% off", "₹100 cashback", "save
 *       30%", "flat ₹125", "100 off") or coupon wording ("coupon", "voucher", "promo code", "use
 *       code TRYNEW", "code: ZOMATO50"; a purely numeric code doesn't count);
 *   <li>it has no OTP / verification / PIN / password wording ("never share your OTP" safety notes
 *       are ignored, as in {@link SmsFilter});
 *   <li>it isn't a receipt, order / booking / ride status or delivery update;
 *   <li>it isn't a transaction alert: those keep going through {@link SmsFilter} unchanged.
 * </ol>
 *
 * <p>Pure Java (no Android imports) so it can be tested on a plain JVM: see
 * test/OfferFilterTest.java. The server parses again and has the final word.
 */
public final class OfferFilter {
  private OfferFilter() {}

  /** Brand sender header (upper case) → platform, from the Deals v2 spec. Bank headers → "bank". */
  private static final Map<String, String> BRANDS;

  static {
    Map<String, String> m = new HashMap<>();
    brand(m, "swiggy", "SWIGGY");
    brand(m, "zomato", "ZOMATO");
    brand(m, "blinkit", "BLINKT", "BLNKIT");
    brand(m, "zepto", "ZEPTON", "ZEPTO");
    brand(m, "amazon", "AMAZON", "AMAZIN", "AMZNIN");
    brand(m, "flipkart", "FLPKRT", "FLIPKT");
    brand(m, "myntra", "MYNTRA");
    brand(m, "bookmyshow", "BMSHOW", "BKMYSH");
    brand(m, "district", "DSTRCT");
    brand(m, "uber", "UBERIN", "UBER");
    brand(m, "ola", "OLACAB");
    brand(m, "rapido", "RAPIDO");
    brand(m, "bigbasket", "BIGBKT", "BBASKT");
    brand(m, "pharmeasy", "PHRMEZ", "PHMESY");
    brand(m, "tata1mg", "TATA1M", "ONEMGT");
    brand(m, "apollo247", "APOLLO");
    brand(m, "netmeds", "NETMED");
    brand(m, "magicpin", "MAGICP");
    brand(m, "eatsure", "EATSUR");
    brand(m, "instamart", "INSTMT");
    brand(m, "bank", "HDFCBK", "ICICIB", "SBICRD", "SBIINB", "AXISBK", "KOTAKB", "IDFCFB", "INDUSB",
        "YESBNK", "RBLBNK", "HSBCIN", "SCBANK", "AMEXIN", "ONECRD");
    BRANDS = Collections.unmodifiableMap(m);
  }

  private static void brand(Map<String, String> m, String platform, String... headers) {
    for (String h : headers) m.put(h, platform);
  }

  // ----------------------------------------------------------------------------- offer value --
  private static final String MONEY = "(?:rs\\.?|inr|\u20b9)\\s*\\d[\\d,]*(?:\\.\\d{1,2})?";
  private static final String PERCENT = "\\d{1,3}(?:\\.\\d{1,2})?\\s*%";
  private static final String AMOUNT = "(?:" + PERCENT + "|" + MONEY + ")";
  private static final String DEAL = "(?:off|discount|cash\\s?back|savings?)";
  private static final String FILLER =
      "(?:\\s*(?:of|worth|up\\s?to|upto|flat|extra|instant|additional|assured|:|-))*\\s*";

  /** "50% off", "₹100 cashback", "save 30%", "cashback up to ₹50", "flat ₹125", "flat 100 off". */
  private static final Pattern VALUE = Pattern.compile(
      AMOUNT + "\\s*(?:flat\\s*|instant\\s*|extra\\s*)?" + DEAL + "\\b"
          + "|\\b(?:save|" + DEAL + ")" + FILLER + AMOUNT
          + "|\\bflat\\s*" + AMOUNT
          + "|(?<![\\d.,])\\d[\\d,]*\\s*off\\b");

  /** "coupon", "voucher", "promo code", "use code TRYNEW", "code: ZOMATO50" (not a numeric code). */
  private static final Pattern CODE = Pattern.compile(
      "\\bcoupons?\\b|\\bvouchers?\\b|\\bpromo\\s?codes?\\b"
          + "|\\b(?:use|apply|enter|redeem)\\s+(?:the\\s+)?(?:promo\\s+|coupon\\s+|discount\\s+|offer\\s+)?"
          + "code\\b(?![\\s:-]*\\d+\\b)"
          + "|\\bcode\\s*[:-]?\\s*[\"'\u2018\u2019\u201c\u201d]?(?=[a-z0-9]*[a-z])[a-z0-9]{4,20}\\b");

  // --------------------------------------------------------------------------------- rejects --
  /** Verification / PIN wording beyond SmsFilter's OTP check (safety notes are removed first). */
  private static final Pattern VERIFY = Pattern.compile(
      "\\bverif(?:y|ied|ication)\\b|\\bpin\\b|\\bpasscode\\b|\\bpassword\\b"
          + "|\\b(?:login|log-in|sign-?in|activation|security|access|confirmation|secret|delivery"
          + "|handover|pickup|pick-up|ride|trip|start)\\s+code\\b");

  /** Receipts, order / booking / ride status and delivery updates: personal details, not coupons. */
  private static final Pattern RECEIPT = Pattern.compile(
      "\\b(?:receipt|invoice)\\b"
          + "|\\byour (?:order|booking|trip|ride|payment|refund|delivery|parcel|package|shipment"
          + "|appointment)\\b[^.!?]{0,60}?\\b(?:is |has been |was |got |have been )?(?:confirmed|placed"
          + "|delivered|dispatched|shipped|completed|cancell?ed|refunded|successful|received"
          + "|on (?:its|the) way|arriving|picked up)\\b"
          + "|\\border\\s*(?:#|no\\b\\.?|id\\b|number\\b)\\s*[:.]?\\s*[a-z0-9-]*\\d"
          + "|\\bout for delivery\\b|\\bdelivery (?:partner|executive|agent|boy)\\b"
          + "|\\btrack (?:your )?(?:order|package|parcel|shipment)\\b");

  /**
   * True when the SMS should be forwarded as a brand coupon (see the class comment for the rules).
   *
   * @param optedIn whether the user turned on "coupons from brand SMS" (off by default)
   */
  public static boolean isOffer(boolean optedIn, String sender, String body) {
    if (!optedIn || body == null) return false;
    if (platformOf(sender) == null || !SmsFilter.isBankLikeSender(sender)) return false;
    String text = SmsFilter.normalize(body);
    if (text.isEmpty()) return false;
    if (SmsFilter.isOtp(text) || VERIFY.matcher(SmsFilter.withoutSafetyNotes(text)).find()) {
      return false;
    }
    if (!VALUE.matcher(text).find() && !CODE.matcher(text).find()) return false;
    if (RECEIPT.matcher(text).find()) return false;
    return !SmsFilter.isLikelyTransaction(sender, body);
  }

  /** The platform for a brand sender ("VM-SWIGGY-P" → "swiggy", "AX-HDFCBK" → "bank"), or null. */
  public static String platformOf(String sender) {
    return BRANDS.get(header(sender));
  }

  /** The DLT header inside a sender address: "VM-SWIGGY-P" → "SWIGGY", " swiggy " → "SWIGGY". */
  static String header(String sender) {
    if (sender == null) return "";
    String s = sender.trim().toUpperCase(Locale.ROOT);
    return s.replaceFirst("^[A-Z]{2}-", "").replaceFirst("-[A-Z]$", "");
  }
}
