package app.artha.android;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Privacy pre-filter for SMS, run on the phone before anything leaves it.
 *
 * <p>Only messages that look like a completed bank / card / UPI money movement are forwarded to the
 * user's own Artha site; personal chats, OTPs, promotions, delivery updates, payment requests, dues
 * reminders and failed or future debits stay on the device. The server parses again and has the
 * final word, so this filter is deliberately simple and errs on the side of NOT forwarding.
 *
 * <p>Pure Java (no Android imports) so it can be tested on a plain JVM: see test/SmsFilterTest.java.
 */
public final class SmsFilter {
  private SmsFilter() {}

  // ---------------------------------------------------------------------------------- amounts --
  /** Currency then number: "Rs 500", "Rs.1,299.00", "INR 250", "Rs:500", "\u20b9349" (+ common foreign codes). */
  private static final Pattern AMOUNT_BEFORE = Pattern.compile(
      "(?<![a-z])(?:rs\\.?|inr|\u20b9|usd|us\\$|\\$|eur|\u20ac|gbp|\u00a3|aed|sgd|aud|cad|jpy|chf|thb|myr|hkd|sar|qar|lkr|npr)"
          + "\\s*[:.]?\\s*\\d");

  /** Number then currency: "500 Rs", "2,450.00 INR". */
  private static final Pattern AMOUNT_AFTER =
      Pattern.compile("(?<![\\d.,])\\d[\\d,]*(?:\\.\\d{1,2})?\\s*(?:rs|inr)\\b");

  /** SBI-style bare amount right after the verb: "debited by 250.0", "credited with 1,000". */
  private static final Pattern AMOUNT_BARE = Pattern.compile(
      "\\b(?:debited|credited)\\s+(?:by|with|for)\\s+\\d[\\d,]*(?:\\.\\d{1,2})?"
          + "(?![\\d,]|\\.\\d|\\s*(?:reward|points?|pts|coins|miles|%))");

  // --------------------------------------------------------------------------------- keywords --
  private static final Pattern KEYWORD = Pattern.compile(
      "\\b(?:debited|credited|spent|paid|sent|received|withdrawn|withdrawal|purchased?|purchases|txns?"
          + "|transactions?|transferred|upi|neft|imps|rtgs|refund(?:ed|s)?|reversed|deducted|charged|cards?)\\b"
          + "|\\ba/c|\\bacct");

  // ------------------------------------------------------------------------------------- OTPs --
  private static final String SECRET =
      "(?:card details|card number|otp|pin|cvv|password|upi pin|mpin|one[\\s-]?time[\\s-]?password)";

  /**
   * Safety boilerplate that many genuine alerts end with ("Never share your OTP/PIN with anyone").
   * It is removed before the OTP check. The possessive tail plus the look-ahead mean it is never
   * stripped when a code follows it ("do not share this OTP with anyone: 482913").
   */
  private static final Pattern OTP_DISCLAIMER = Pattern.compile(
      "(?:never|do not|don't|dont|please do not|pls do not|pls don't|kindly do not)\\s+(?:ever\\s+)?"
          + "(?:share|disclose|reveal|tell)\\s+(?:your\\s+|the\\s+|this\\s+|any\\s+)?" + SECRET
          + "[a-z\\s/,&'-]*+(?![\\s:]*\\d)"
          + "|\\bnever\\s+(?:asks?|calls?)\\s+(?:you\\s+)?(?:for\\s+)?(?:your\\s+)?" + SECRET
          + "[a-z\\s/,&'-]*+(?![\\s:]*\\d)");

  private static final Pattern OTP = Pattern.compile(
      "\\botp\\b|one[\\s-]?time[\\s-]?pass(?:word|code)|verification code|\\bsecure code\\b"
          + "|\\bauth(?:entication|orization)? code\\b");

  // ------------------------------------------------------------------- always-reject phrases --
  private static final Pattern MONEY_REQUEST = Pattern.compile(
      "\\bha(?:s|ve) requested\\b|requested (?:rs|inr|\u20b9|money|payment|for)|requesting (?:rs|inr|\u20b9|money|payment)"
          + "|collect request|payment request|money request|request(?:ed)? to pay");

  private static final Pattern FUTURE = Pattern.compile(
      "will be (?:debited|deducted|charged|credited|auto[\\s-]?debited|processed|presented)|would be debited"
          + "|to be (?:debited|credited|charged|deducted)|\\bpre[\\s-]?debit\\b|\\bupcoming\\b");

  private static final Pattern FAILED = Pattern.compile(
      "\\b(?:failed|declined|unsuccessful|could not be processed|not processed|rejected"
          + "|insufficient (?:funds|balance|bal))\\b");
  private static final Pattern REFUND_OR_REVERSAL = Pattern.compile("\\brefund(?:ed)?\\b|\\brevers(?:ed|al)\\b");

  private static final Pattern PROMO = Pattern.compile(
      "pre[\\s-]?approved|apply now|loan of up to|upgrade your card|cashback (?:of )?up to"
          + "|click (?:here )?to (?:apply|avail|claim)|limited period|\\bavail (?:now|the offer)\\b");

  // ------------------------------------- rejected unless the text is clearly a completed txn --
  private static final Pattern SOFT_NEGATIVE = Pattern.compile(
      // promotions
      "\\bget (?:up ?to |flat |extra |instant )*(?:rs\\.?|inr|\u20b9)\\s*\\d|\\bwin\\b|\\bwinner\\b|t&c|\\buse (?:promo )?code\\b"
          + "|\\bcoupon\\b|\\bdiscount\\b|\\d\\s*% off\\b|\\boffers?\\b|\\bexclusive\\b|\\bvoucher\\b|\\bshop now\\b|\\bbuy now\\b"
          // deliveries / orders
          + "|out for delivery|\\bshipped\\b|\\bdispatched\\b|\\bdelivered\\b|\\barriving\\b"
          + "|track (?:your )?(?:order|package|parcel|shipment)|\\bcash on delivery\\b|\\bcod\\b"
          // dues and reminders
          + "|\\bis due\\b|\\bdue (?:on|by|date)\\b|(?:minimum|min\\.?|total) (?:amount|amt)\\.? due\\b|\\bamount due\\b"
          + "|\\bscheduled\\b|\\breminder\\b|\\bpay (?:now|your|before|by|online)\\b");

  private static final Pattern MANDATE =
      Pattern.compile("\\b(?:mandate|autopay|auto[\\s-]?pay|standing instruction|e-?nach)\\b");

  // ------------------------------------------------------------------ evidence of a real alert --
  private static final Pattern PAST_TXN = Pattern.compile(
      "\\b(?:debited|credited|spent|sent|paid|withdrawn|received|deducted|transferred|deposited|refunded"
          + "|reversed|purchased|charged|used for|used at)\\b");

  /** Masked account / card numbers: "XX1234", "A/C *1234", "A/cX4321", "Card no. XX3344", "ending 5678". */
  private static final Pattern MASKED_NUMBER = Pattern.compile(
      "(?<![a-z0-9])[x*\u2022]{1,12}\\s?\\d{3,6}\\b"
          + "|\\b(?:a/c|acct|ac|account|card)(?:\\s*(?:no|number|num)\\.?)?\\s*[:.-]?\\s*(?:ending\\s*(?:with|in)?\\s*)?"
          + "[x*\u2022]*\\s?\\d{3,6}\\b"
          + "|\\bending\\s*(?:with|in)?\\s*[x*\u2022]*\\d{3,6}\\b");

  /** Reference numbers: "Ref 5328…", "UPI Ref No 5328…", "UPI:5328…", "UTR …", "IMPS Ref no …". */
  private static final Pattern REFERENCE = Pattern.compile(
      "\\b(?:ref|refno|reference|utr|rrn|txn\\s*id|transaction\\s*(?:id|no|number)|imps\\s*ref|upi\\s*ref)\\b"
          + "\\.?\\s*(?:no|number|id)?\\.?\\s*[:#.-]?\\s*[a-z0-9]*\\d{6,}"
          + "|\\bupi[\\s:/-]*(?:ref\\s*)?(?:no\\.?\\s*)?[:#-]?\\s*\\d{9,}");

  /**
   * True when the SMS looks like a bank / card / UPI transaction alert that should be forwarded.
   *
   * <p>Rules: (1) an amount (Rs / Rs. / INR / ₹ + number, number + Rs/INR, or "debited by 250");
   * (2) at least one transaction keyword; (3) no OTP phrase (safety boilerplate such as "never share
   * your OTP" is ignored); (4) not a money request, future / failed debit or loan / card promotion;
   * (5) offers, deliveries and dues reminders only pass when they clearly report a completed
   * movement (past-tense verb + masked account/card number or reference); (6) a bank-like
   * alphanumeric sender is preferred but not required - from a phone-number sender the text must
   * carry a masked account/card number or a reference number, which personal chats almost never do.
   */
  public static boolean isLikelyTransaction(String sender, String body) {
    if (body == null) return false;
    String text = normalize(body);
    if (text.isEmpty()) return false;
    if (!hasAmount(text)) return false;
    if (!KEYWORD.matcher(text).find()) return false;
    if (isOtp(text)) return false;
    if (MONEY_REQUEST.matcher(text).find() || FUTURE.matcher(text).find() || PROMO.matcher(text).find()) {
      return false;
    }
    if (FAILED.matcher(text).find() && !REFUND_OR_REVERSAL.matcher(text).find()) return false;

    boolean past = PAST_TXN.matcher(text).find();
    boolean masked = MASKED_NUMBER.matcher(text).find();
    boolean reference = REFERENCE.matcher(text).find();
    boolean completedMovement = past && (masked || reference);
    if (!completedMovement && SOFT_NEGATIVE.matcher(text).find()) return false;
    if (!past && MANDATE.matcher(text).find()) return false;

    return isBankLikeSender(sender) || masked || reference;
  }

  /**
   * DLT / business sender IDs such as "VM-HDFCBK", "AD-ICICIB", "JD-SBIUPI", "BZ-AXISBK-S" or
   * "HDFCBK". Phone numbers, numeric short codes and e-mail gateways are not bank-like.
   */
  public static boolean isBankLikeSender(String sender) {
    if (sender == null) return false;
    String s = sender.trim().toUpperCase(Locale.ROOT);
    if (s.isEmpty() || s.indexOf('@') >= 0) return false;
    if (s.matches("\\+?[\\d\\s().-]+")) return false;
    String core = s.replaceFirst("^[A-Z]{2}-", "").replaceFirst("-[A-Z]$", "");
    return core.matches("[A-Z0-9]{3,11}") && core.matches(".*[A-Z].*");
  }

  static boolean hasAmount(String text) {
    return AMOUNT_BEFORE.matcher(text).find()
        || AMOUNT_AFTER.matcher(text).find()
        || AMOUNT_BARE.matcher(text).find();
  }

  static boolean isOtp(String text) {
    return OTP.matcher(withoutSafetyNotes(text)).find();
  }

  /** The (normalized) text with "never share your OTP / PIN"-style safety notes blanked out. */
  static String withoutSafetyNotes(String text) {
    return OTP_DISCLAIMER.matcher(text).replaceAll(" ");
  }

  static String normalize(String body) {
    return body.replace('\u00a0', ' ').replaceAll("\\s+", " ").trim().toLowerCase(Locale.ROOT);
  }
}
