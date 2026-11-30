import app.artha.android.OfferFilter;

/**
 * Plain-JVM test runner for {@link OfferFilter} (no JUnit): the opt-in "coupons from brand SMS"
 * filter. Exits with status 1 on any failure.
 *
 * <pre>
 *   javac --release 11 -d build/test src/app/artha/android/SmsFilter.java \
 *     src/app/artha/android/OfferFilter.java test/OfferFilterTest.java
 *   java -cp build/test OfferFilterTest
 * </pre>
 *
 * Samples are modelled on real Indian brand and bank promo SMS (codes and links are made up).
 */
public final class OfferFilterTest {
  private static int checks;
  private static int failures;

  /** {label, sender, body} - MUST be forwarded as an offer when the user opted in. */
  private static final String[][] MUST_FORWARD = {
    {"Swiggy: % off + code", "VM-SWIGGY",
        "Hungry? Get FLAT 60% OFF up to \u20b9120 on your next order. Use code TRYNEW. T&C apply. "
            + "swig.gy/xyz"},
    {"Zomato: flat \u20b9 off + code (-P suffix)", "JD-ZOMATO-P",
        "Craving biryani? Flat \u20b9125 OFF on orders above \u20b9199 with code BIRYANI125. Valid till "
            + "30 Nov."},
    {"Blinkit: cashback + code", "AX-BLNKIT",
        "Get Rs.75 cashback on your next Blinkit order above Rs.499. Use code SAVE75 at checkout."},
    {"Zepto: % off, no code", "VK-ZEPTON", "Zepto Super Saver: 20% off on fruits & veggies today only!"},
    {"Amazon: up to % off + bank discount", "AD-AMAZON",
        "Great Indian Festival: up to 80% off on fashion + 10% instant discount with SBI Cards. "
            + "Shop: amzn.in/x"},
    {"Flipkart: extra \u20b9 off + coupon", "VM-FLPKRT",
        "Big Billion Days: Extra \u20b9500 off on smartphones with coupon BBD500. Hurry!"},
    {"Myntra: sale + code", "JM-MYNTRA",
        "End of Reason Sale: 50-80% OFF on 5000+ brands. Use code MYNTRA200 for extra Rs 200 off."},
    {"BookMyShow: BOGO with code", "VM-BMSHOW",
        "Buy 1 Get 1 on movie tickets this weekend with code BOGOWKND. T&C apply."},
    {"Uber: % off rides", "AD-UBERIN",
        "Get 50% off up to \u20b975 on your next 3 Uber rides. Offer auto-applied."},
    {"Rapido: % off with code", "VM-RAPIDO", "Ride for less! Flat 30% off on Bike Taxi with code RAPIDO30"},
    {"PharmEasy: save % + cashback", "AX-PHRMEZ",
        "Save 25% on medicines + extra 10% cashback via Paytm. Order now: pharmeasy.in/x"},
    {"Instamart: code with colon", "VM-INSTMT",
        "Instamart: \u20b9100 off on your first grocery order. Code: FIRST100"},
    {"Tata 1mg: coupon", "AD-TATA1M", "Up to 20% off on lab tests. Coupon LAB20 inside the app."},
    {"HDFC card offer with OTP safety note", "JM-HDFCBK",
        "Get 10% instant discount up to Rs 1,500 on Flipkart with HDFC Bank Credit Cards. Never share "
            + "your OTP or PIN with anyone. T&C"},
    {"Axis card offer (an SmsFilter reject)", "JM-AXISBK",
        "Exclusive offer: get flat Rs 250 off on movie tickets with your Axis Bank Credit Card. Use code "
            + "MOVIE250. T&C apply."},
    {"plain header, no prefix", "SWIGGY", "Weekend treat: 40% off on desserts. Use code SWEET40"},
    {"lower-case sender", "vm-zomato", "Zomato Gold members: extra 15% off tonight with code GOLD15"},
    {"4-letter header UBER", "UBER", "Your weekend pass: \u20b950 off your next ride with promo code WKND50"},
    {"5-letter header ZEPTO", "JX-ZEPTO", "Flat 100 OFF on orders above 599. Today only!"},
    {"'pincode' is not a PIN", "VM-BIGBKT",
        "Now delivering in your area - check your pincode! Flat \u20b9150 off on your first order with code "
            + "HELLO150"},
    {"bank offer with password safety note", "AD-ICICIB",
        "Flat 15% cashback up to Rs 300 on Zomato with ICICI Bank cards. ICICI Bank never asks for your "
            + "password or OTP."},
  };

  /** {label, sender, body} - MUST stay on the phone even when the user opted in. */
  private static final String[][] MUST_REJECT = {
    {"personal number with an offer", "+919812345678",
        "Bro use code TRYNEW on Swiggy, flat 60% off, works till tonight"},
    {"personal number, 10 digits", "9876543210", "Get 50% off on Zomato with code ZOMATO50"},
    {"brand not on the list (PhonePe)", "AD-PHONPE",
        "Get Rs 500 cashback on your first UPI payment! Pay with PhonePe now. T&C apply. http://phon.pe/xyz"},
    {"unknown header", "VM-RANDOM", "Flat 50% off on everything. Use code RANDOM50"},
    {"numeric promotional header", "561234", "Flat 50% off on everything. Use code SALE50"},
    {"look-alike header SWIGGYX", "VM-SWIGGYX", "Flat 60% off. Use code TRYNEW"},
    {"look-alike header SWIGG", "VM-SWIGG", "Flat 60% off. Use code TRYNEW"},
    {"brand OTP", "VM-SWIGGY", "482913 is your Swiggy OTP. Do not share it with anyone."},
    {"brand verification code", "AX-AMAZON",
        "553311 is your Amazon verification code. Use it to sign in. Get 10% off your first order!"},
    {"delivery PIN", "VM-ZOMATO",
        "Your order is almost there! Share PIN 4821 with the delivery partner to receive it."},
    {"ride PIN", "AD-OLACAB", "Your Ola ride PIN is 1234. Share it with your driver to start the trip."},
    {"numeric 'use code' for pickup", "VM-SWIGGY", "Use code 4821 to collect your Instamart order."},
    {"order receipt with savings", "VM-SWIGGY",
        "Your order of \u20b9349 from Meghana Foods has been delivered. You saved \u20b960 with code TRYNEW."},
    {"out for delivery", "AX-AMAZON",
        "Your Amazon order #402-1234567-1234567 of Rs 1,299 paid by card is out for delivery today. "
            + "Track: amzn.in/d/xyz"},
    {"ride receipt", "AD-UBERIN",
        "Thanks for riding with Uber. Your trip receipt: \u20b9245. You got \u20b930 off with Uber One."},
    {"bank cashback credit (a transaction)", "VM-HDFCBK",
        "Cashback of Rs.50 credited to your HDFC Bank A/c XX1234 for your Swiggy order. Ref 532812345678"},
    {"bank UPI debit (a transaction)", "VM-HDFCBK",
        "Sent Rs.500.00\nFrom HDFC Bank A/C *1234\nTo SWIGGY\nOn 12/11/25\nRef 532812345678"},
    {"card spend with cashback wording (a transaction)", "AX-HDFCBK",
        "Spent Rs.1,299 On HDFC Bank Card 5678 At AMAZON On 2025-11-12:14:22:10. You will earn 5% "
            + "cashback on this spend."},
    {"bank loan promo (no coupon)", "VM-HDFCBK",
        "Congratulations! You are pre-approved for a Personal Loan of up to Rs 5,00,000 on your HDFC Bank "
            + "A/c. Apply now: hdfcbk.io/xyz"},
    {"bank dues reminder", "VM-HDFCBK",
        "Your HDFC Bank Credit Card XX5678 statement: Total amount due Rs 12,345.00, minimum amount due "
            + "Rs 620.00, due date 25-11-2025. Pay now to avoid late charges."},
    {"brand marketing without a value or code", "VM-ZOMATO",
        "New restaurants just landed near you. Order now on Zomato!"},
    {"empty body", "VM-SWIGGY", ""},
    {"null body", "VM-SWIGGY", null},
    {"null sender", null, "Flat 60% off. Use code TRYNEW"},
  };

  public static void main(String[] args) {
    System.out.println("OfferFilterTest");
    System.out.println("Brand coupons that MUST be forwarded when opted in (" + MUST_FORWARD.length + "):");
    for (String[] c : MUST_FORWARD) expect(true, true, c);

    System.out.println("Off by default: nothing is forwarded without the opt-in (" + MUST_FORWARD.length + "):");
    for (String[] c : MUST_FORWARD) expect(false, false, c);

    System.out.println("Messages that MUST stay on the phone even when opted in (" + MUST_REJECT.length + "):");
    for (String[] c : MUST_REJECT) expect(true, false, c);

    System.out.println("Sender header -> platform:");
    expectPlatform("VM-SWIGGY-P", "swiggy");
    expectPlatform("AD-BLINKT", "blinkit");
    expectPlatform("BLNKIT", "blinkit");
    expectPlatform("JX-AMZNIN", "amazon");
    expectPlatform("vm-tata1m", "tata1mg");
    expectPlatform("AX-ONEMGT", "tata1mg");
    expectPlatform("VK-INSTMT", "instamart");
    expectPlatform("UBER", "uber");
    expectPlatform("JD-ZEPTO", "zepto");
    expectPlatform("VM-HDFCBK-S", "bank");
    expectPlatform("AD-ONECRD", "bank");
    expectPlatform("VM-PHONPE", null);
    expectPlatform("+919812345678", null);
    expectPlatform("57575", null);
    expectPlatform(null, null);

    System.out.println(checks + " checks, " + failures + " failed");
    if (failures > 0) System.exit(1);
  }

  private static void expect(boolean optedIn, boolean forward, String[] c) {
    checks++;
    boolean got = OfferFilter.isOffer(optedIn, c[1], c[2]);
    boolean ok = got == forward;
    if (!ok) failures++;
    System.out.println("  " + (ok ? "ok  " : "FAIL") + "  " + c[0] + (optedIn ? "" : " (not opted in)")
        + (ok ? "" : "   <-- expected " + (forward ? "forward" : "reject") + ", got " + (got ? "forward" : "reject")));
  }

  private static void expectPlatform(String sender, String platform) {
    checks++;
    String got = OfferFilter.platformOf(sender);
    boolean ok = platform == null ? got == null : platform.equals(got);
    if (!ok) failures++;
    System.out.println("  " + (ok ? "ok  " : "FAIL") + "  " + sender + " -> " + got
        + (ok ? "" : "   <-- expected " + platform));
  }
}
