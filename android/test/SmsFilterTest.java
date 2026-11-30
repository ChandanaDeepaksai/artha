import app.artha.android.SmsFilter;

/**
 * Plain-JVM test runner for {@link SmsFilter} (no JUnit). Exits with status 1 on any failure.
 *
 * <pre>
 *   javac --release 11 -d build/test src/app/artha/android/SmsFilter.java test/SmsFilterTest.java
 *   java -cp build/test SmsFilterTest
 * </pre>
 *
 * Samples are modelled on real Indian bank alert formats (account numbers / references are fake).
 * Decision documented here and in README.md: dues / statement reminders are NOT forwarded (they are
 * not money movements; the server would ignore them anyway).
 */
public final class SmsFilterTest {
  private static int checks;
  private static int failures;

  /** {label, sender, body} - MUST be forwarded. */
  private static final String[][] MUST_FORWARD = {
    {"HDFC UPI debit (multi-line)", "VM-HDFCBK-S",
        "Sent Rs.500.00\nFrom HDFC Bank A/C *1234\nTo SWIGGY\nOn 12/11/25\nRef 532812345678\nNot You?\n"
            + "Call 18002586161/SMS BLOCK UPI to 7308080808"},
    {"HDFC UPI credit", "AD-HDFCBK",
        "Credit Alert!\nRs.1,200.00 credited to HDFC Bank A/c XX1234 on 12-11-25 from VPA ramesh.k@okicici "
            + "(UPI 532812345611)"},
    {"HDFC credit card spend", "AX-HDFCBK",
        "Spent Rs.1,299 On HDFC Bank Card 5678 At AMAZON On 2025-11-12:14:22:10 Not You? To Block+Reissue "
            + "Call 18002586161/SMS BLOCK CC 5678 to 7308080808"},
    {"HDFC debit card POS", "AD-HDFCBK",
        "Rs.799.00 debited from HDFC Bank Debit Card XX9876 at DMART on 2025-11-13:18:05:11 Avl bal: "
            + "Rs.10,234.56 Not you? Call 18002586161"},
    {"HDFC bill pay (Info: BIL*ONL)", "VM-HDFCBK",
        "UPDATE: INR 8,500.00 debited from HDFC Bank XX1234 on 14-NOV-25. Info: BIL*ONL*001234*BESCOM. "
            + "Avl bal:INR 40,000.00"},
    {"HDFC card refund", "AD-HDFCBK",
        "Dear Customer, Rs.1,299.00 has been refunded to your HDFC Bank Credit Card XX5678 by AMAZON on "
            + "14-11-25. -HDFC Bank"},
    {"ICICI UPI debit", "JM-ICICIT",
        "ICICI Bank Acct XX123 debited for Rs 250.00 on 12-Nov-25; ZOMATO credited. UPI:532812345680. "
            + "Call 18002662 for dispute. SMS BLOCK 123 to 9215676766."},
    {"ICICI IMPS credit", "VK-ICICIB",
        "Dear Customer, Acct XX123 is credited with Rs 15,000.00 on 13-Nov-25 from RAHUL SHARMA. "
            + "IMPS Ref no 532812345699. -ICICI Bank"},
    {"ICICI credit card spend", "AD-ICICIT",
        "INR 1,299.00 spent using ICICI Bank Card XX9012 on 12-Nov-25 on AMAZON PAY IN. Avl Limit: "
            + "INR 1,23,456.00. If not you, call 1800 2662/SMS BLOCK 9012 to 9215676766."},
    {"ICICI ACH debit (debited with)", "AX-ICICIB",
        "Dear Customer, your ICICI Bank Account XX123 has been debited with INR 499.00 on 13-Nov-25. "
            + "Info: ACH*NETFLIX. The Available Balance is INR 10,500.00."},
    {"SBI UPI debit (bare amount)", "JD-SBIUPI",
        "Dear UPI user A/C X4321 debited by 250.0 on date 12Nov25 trf to SWIGGY Refno 532812345681. "
            + "If not u? call 1800111109. -SBI"},
    {"SBI UPI credit", "VM-SBIUPI",
        "Dear SBI UPI User, ur A/cX4321 credited by Rs500 on 12Nov25 by (Ref no 532812345682)"},
    {"SBI ATM withdrawal", "BZ-SBIINB",
        "Dear Customer, Rs.5000 withdrawn at SBI ATM S1AW000123401 from A/cX4321 on 12Nov25 Transaction "
            + "Number 2134. Available Balance Rs.12,345.00. If not withdrawn by you, forward this SMS to "
            + "7208933148 / call 1800111109 -SBI"},
    {"SBI NEFT credit + 'never asks for OTP'", "AX-SBIINB",
        "Rs 1,200.00 credited to your A/c XX4321 on 13-11-25 by NEFT from INFOSYS LTD. SBI never asks for "
            + "your OTP, PIN or CVV."},
    {"Axis UPI debit (multi-line)", "AX-AXISBK",
        "INR 250.00 debited\nA/c no. XX7788\n12-11-25, 14:22:10\nUPI/P2M/532812345683/BOOKMYSHOW\n"
            + "Not you? SMS BLOCKUPI Cust ID to 919951860002\nAxis Bank"},
    {"Axis credit card spend", "VM-AXISBK-S",
        "Spent INR 1,299\nAxis Bank Card no. XX3344\n12-11-25 14:22:10 IST\nMYNTRA DESIGNS\n"
            + "Avl Limit: INR 98,701\nNot you? SMS BLOCK 3344 to 919951860002"},
    {"Kotak UPI debit", "BP-KOTAKB",
        "Sent Rs.250.00 from Kotak Bank AC X5566 to swiggy.stores@axisbank on 12-11-25.UPI Ref "
            + "532812345684. Not you, https://kotak.com/KBANKT/Fraud"},
    {"Kotak UPI credit", "AD-KOTAKB",
        "Received Rs.500.00 in your Kotak Bank AC X5566 from john.doe@okaxis on 12-11-25.UPI Ref:532812345685."},
    {"Salary NEFT credit (lakh format)", "VM-IDFCFB",
        "Your A/c XX1234 is credited with INR 1,45,000.00 on 01-11-25 by NEFT from ACME TECHNOLOGIES PVT LTD. "
            + "Avl Bal: INR 2,02,345.67"},
    {"UPI reversal after failed txn", "JX-IDFCFB",
        "Rs 650.00 reversed to your A/c XX4567 for failed UPI txn Ref 532812345693 on 13-11-25. -IDFC FIRST Bank"},
    {"PNB IMPS + 'never share OTP' footer", "VK-PNBSMS",
        "Your A/c XX7766 debited INR 2,000.00 on 13-11-25 through IMPS to RAHUL KUMAR. Ref 532812345696. "
            + "Never share your OTP/PIN with anyone. -PNB"},
    {"Union Bank 'Rs:' amount", "AD-UNIONB",
        "A/c *1234 Debited for Rs:500.00 on 12-11-2025 15:22:10 by Mob Bk ref no 532812345697 Avl Bal "
            + "Rs:10,234.50. If not you, Call 1800222243 -Union Bank of India"},
    {"Canara amount-then-INR", "VM-CANBNK",
        "Dear Customer, 1,500.00 INR has been debited from your account XX4433 on 13-11-25 towards "
            + "UPI/532812345698. -Canara Bank"},
    {"Amex card spend", "AD-AMEXIN",
        "Alert: You've spent INR 2,345.00 on your AMEX card ** 31007 at UBER INDIA on 13 November 2025 "
            + "at 09:15 PM IST."},
    {"Federal Bank, rupee symbol", "JD-FEDBNK",
        "Paid \u20b9349.00 to ZOMATO from Federal Bank A/c XX1234 on 13-11-2025. UPI Ref 532812345701"},
    {"Phone-number sender, but a real alert", "+919000012345",
        "Rs.799.00 debited from A/c XX9876 on 13-11-25 to VPA dmart@ybl. UPI Ref 532812345702 -Bank"},
  };

  /** {label, sender, body} - MUST stay on the phone. */
  private static final String[][] MUST_REJECT = {
    {"OTP for card txn", "VM-HDFCBK",
        "123456 is OTP for txn of INR 1,299.00 at AMAZON on HDFC Bank card ending 5678. Valid till 21:30. "
            + "Do not share OTP for security reasons."},
    {"One Time Password", "AD-SBICRD",
        "Your One Time Password for transaction of Rs 5,000.00 on SBI Card ending 4321 is 845123. Valid for "
            + "3 mins. Do not share it with anyone."},
    {"Verification code", "AX-AXISBK",
        "Use verification code 482913 to authorise UPI payment of Rs 250 to SWIGGY from Axis Bank A/c XX7788."},
    {"OTP hidden behind 'do not share'", "VM-ICICIT",
        "Do not share this OTP with anyone: 482913. Txn of Rs 2,000 on ICICI Bank Card XX9012."},
    {"Promo: Get Rs 500 cashback", "AD-PHONPE",
        "Get Rs 500 cashback on your first UPI payment! Pay with PhonePe now. T&C apply. http://phon.pe/xyz"},
    {"Promo: pre-approved loan", "VM-HDFCBK",
        "Congratulations! You are pre-approved for a Personal Loan of up to Rs 5,00,000 on your HDFC Bank A/c. "
            + "Apply now: hdfcbk.io/xyz"},
    {"Promo: card offer with code", "JM-AXISBK",
        "Exclusive offer: get flat Rs 250 off on movie tickets with your Axis Bank Credit Card. Use code "
            + "MOVIE250. T&C apply."},
    {"Personal chat with Rs + 'paid'", "+919812345678",
        "Hey, I paid Rs 500 for the movie tickets yesterday. Send me your share when you can"},
    {"Personal chat, bare number", "9876543210",
        "Can you transfer 2000 to my account by tonight? Need it for rent"},
    {"Personal chat, 'salary credited'", "+91 98123 45678",
        "Finally got my salary credited, Rs 50,000! Party tonight?"},
    {"Personal chat, 'sent you 500'", "+918888812345", "Sent you 500 on GPay for lunch, check"},
    {"Delivery: out for delivery", "AX-AMAZON",
        "Your Amazon order #402-1234567-1234567 of Rs 1,299 paid by card is out for delivery today. "
            + "Track: amzn.in/d/xyz"},
    {"Delivery: shipped", "JD-DLVERY",
        "Shipped: your order of Rs 499 (paid via UPI) will be delivered by Friday. Track your package at "
            + "dlvry.in/abc"},
    {"Payment request: has requested money", "VM-ICICIT",
        "RAHUL KUMAR has requested money from you on Google Pay. On approving, Rs 500 will be debited from "
            + "your account. UPI"},
    {"Payment request: collect request", "AD-PAYTMB",
        "You have received a collect request of Rs 200 from rahul@paytm. Approve on Paytm to pay. UPI"},
    {"Dues reminder (decided: reject)", "VM-HDFCBK",
        "Your HDFC Bank Credit Card XX5678 statement: Total amount due Rs 12,345.00, minimum amount due "
            + "Rs 620.00, due date 25-11-2025. Pay now to avoid late charges."},
    {"Future auto-debit", "AD-HDFCBK",
        "Your A/c XX1234 will be debited with Rs 999.00 on 15-11-25 towards NETFLIX autopay mandate. -HDFC Bank"},
    {"Failed UPI txn", "JD-SBIUPI",
        "UPI txn of Rs 250.00 from A/c XX4321 to SWIGGY failed due to insufficient balance. Ref 532812345690"},
    {"Recharge confirmation (no txn keyword)", "VK-JIOPAY",
        "Recharge of Rs 299 successful for 98XXXXXX10. Validity 28 days. Enjoy!"},
    {"Empty body", "VM-HDFCBK", ""},
  };

  public static void main(String[] args) {
    System.out.println("SmsFilterTest");
    System.out.println("Transaction alerts that MUST be forwarded (" + MUST_FORWARD.length + "):");
    for (String[] c : MUST_FORWARD) expect(true, c);
    System.out.println("Messages that MUST stay on the phone (" + MUST_REJECT.length + "):");
    for (String[] c : MUST_REJECT) expect(false, c);

    System.out.println("Sender classification:");
    expectSender("VM-HDFCBK", true);
    expectSender("AD-ICICIB", true);
    expectSender("JD-SBIUPI", true);
    expectSender("BZ-AXISBK-S", true);
    expectSender("HDFCBK", true);
    expectSender("+919812345678", false);
    expectSender("98123 45678", false);
    expectSender("57575", false);
    expectSender("someone@example.com", false);
    expectSender(null, false);

    System.out.println(checks + " checks, " + failures + " failed");
    if (failures > 0) System.exit(1);
  }

  private static void expect(boolean forward, String[] c) {
    checks++;
    boolean got = SmsFilter.isLikelyTransaction(c[1], c[2]);
    boolean ok = got == forward;
    if (!ok) failures++;
    System.out.println("  " + (ok ? "ok  " : "FAIL") + "  " + c[0]
        + (ok ? "" : "   <-- expected " + (forward ? "forward" : "reject") + ", got " + (got ? "forward" : "reject")));
  }

  private static void expectSender(String sender, boolean bankLike) {
    checks++;
    boolean got = SmsFilter.isBankLikeSender(sender);
    boolean ok = got == bankLike;
    if (!ok) failures++;
    System.out.println("  " + (ok ? "ok  " : "FAIL") + "  " + sender + " -> " + (got ? "bank-like" : "not bank-like"));
  }
}
