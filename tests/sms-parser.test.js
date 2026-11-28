import { eq, ok, near } from './assert.js';
import {
  parseSms, parseAmount, cleanMerchantName, splitMessages, parseSmsBackupXml,
  isLikelyFinancialSender, merchantFromNarration,
} from '../public/js/core/sms-parser.js';

// Deterministic defaults: every case is "received" at 15 Nov 2025, 20:00 IST.
const R = { receivedAt: '2025-11-15T20:00:00+05:30', timeZone: 'Asia/Kolkata' };
const KEYS = ['amount', 'currency', 'direction', 'method', 'isCard', 'isCreditCard', 'isCardBillPayment', 'isAtmWithdrawal',
  'merchant', 'merchantRaw', 'vpa', 'accountLast4', 'bank', 'date', 'time', 'ref', 'balance', 'availableLimit',
  'outstanding', 'app', 'confidence'];

function expectTxn(sms, expected, opts = {}) {
  const r = parseSms(sms, { ...R, ...opts });
  ok(r !== null, 'expected a transaction, got null');
  for (const [k, v] of Object.entries(expected)) {
    if (typeof v === 'number' && !Number.isInteger(v)) near(r[k], v, 0.001, k);
    else eq(r[k], v, k);
  }
  ok(typeof r.confidence === 'number' && r.confidence > 0 && r.confidence <= 1, 'confidence in (0, 1]');
  return r;
}

// [name, sms, partial expectation, extra opts]
const POS1 = [
  ['HDFC UPI sent (To NAME On)', 'Sent Rs.500.00 From HDFC Bank A/C *1234 To SWIGGY On 12/11/25 Ref 532812345678 Not You? Call 18002586161/SMS BLOCK UPI to 7308080808',
    { amount: 500, currency: 'INR', direction: 'debit', method: 'upi', bank: 'HDFC Bank', accountLast4: '1234', merchant: 'Swiggy', merchantRaw: 'SWIGGY', date: '2025-11-12', time: '20:00', ref: '532812345678', isCard: false, isCreditCard: false, isCardBillPayment: false, isAtmWithdrawal: false, app: null, vpa: null }],
  ['HDFC money sent to VPA', 'Money Sent! Rs.250.00 from HDFC Bank A/c **1234 to VPA zomato-order@ptybl on 12-11-25 UPI Ref No 532812345679.',
    { amount: 250, direction: 'debit', method: 'upi', merchant: 'Zomato', vpa: 'zomato-order@ptybl', accountLast4: '1234', ref: '532812345679', date: '2025-11-12', bank: 'HDFC Bank' }],
  ['HDFC card spend (ISO date-time)', 'Spent Rs.1,299 On HDFC Bank Card 5678 At AMAZON On 2025-11-12:14:22:10 Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 5678 to 7308080808',
    { amount: 1299, direction: 'debit', method: 'card', isCard: true, isCreditCard: true, merchant: 'Amazon', accountLast4: '5678', date: '2025-11-12', time: '14:22', bank: 'HDFC Bank' }],
  ['HDFC credit card alert: avl bal -> availableLimit, o/s', "ALERT: You've spent Rs.1,299.00 on CREDIT Card xx5678 at BIGTREE ENTERTAINMENT on 2025-11-12:21:05:44. Avl bal - Rs.98,701.00, curr o/s - Rs.12,299.00. Not you? Call 18002586161.",
    { amount: 1299, direction: 'debit', method: 'card', isCreditCard: true, merchant: 'BookMyShow', merchantRaw: 'BIGTREE ENTERTAINMENT', accountLast4: '5678', availableLimit: 98701, outstanding: 12299, balance: null, time: '21:05', bank: 'HDFC Bank' },
    { sender: 'VM-HDFCBK-S' }],
  ['ICICI UPI debit (; X credited)', 'ICICI Bank Acct XX123 debited for Rs 250.00 on 12-Nov-25; ZOMATO credited. UPI:532812345680. Call 18002662 for dispute. SMS BLOCK 123 to 9215676766.',
    { amount: 250, direction: 'debit', method: 'upi', merchant: 'Zomato', accountLast4: '123', ref: '532812345680', bank: 'ICICI Bank', date: '2025-11-12' }],
  ['ICICI credit card: on X. Avl Limit', 'INR 1,299.00 spent using ICICI Bank Card XX9012 on 12-Nov-25 on AMAZON PAY IN. Avl Limit: INR 1,23,456.00. If not you, call 1800 2662/SMS BLOCK 9012 to 9215676766.',
    { amount: 1299, direction: 'debit', method: 'card', isCreditCard: true, merchant: 'Amazon', availableLimit: 123456, accountLast4: '9012', bank: 'ICICI Bank', date: '2025-11-12' }],
  ['SBI UPI debit: bare amount, ddMonyy', 'Dear UPI user A/C X4321 debited by 250.0 on date 12Nov25 trf to SWIGGY Refno 532812345681. If not u? call 1800111109. -SBI',
    { amount: 250, direction: 'debit', method: 'upi', merchant: 'Swiggy', accountLast4: '4321', bank: 'SBI', ref: '532812345681', date: '2025-11-12' }],
  ['SBI UPI credit (A/cX4321)', 'Dear SBI UPI User, ur A/cX4321 credited by Rs500 on 12Nov25 by (Ref no 532812345682)',
    { amount: 500, direction: 'credit', method: 'upi', accountLast4: '4321', ref: '532812345682', bank: 'SBI', merchant: null, date: '2025-11-12' }],
  ['Axis UPI multi-line', 'INR 250.00 debited\nA/c no. XX7788\n12-11-25, 14:22:10\nUPI/P2M/532812345683/BOOKMYSHOW\nNot you? SMS BLOCKUPI Cust ID to 919951860002\nAxis Bank',
    { amount: 250, direction: 'debit', method: 'upi', merchant: 'BookMyShow', accountLast4: '7788', ref: '532812345683', date: '2025-11-12', time: '14:22', bank: 'Axis Bank' }],
  ['Axis credit card multi-line', 'Spent INR 1,299\nAxis Bank Card no. XX3344\n12-11-25 14:22:10 IST\nMYNTRA DESIGNS\nAvl Limit: INR 98,701\nNot you? SMS BLOCK 3344 to 919951860002',
    { amount: 1299, direction: 'debit', method: 'card', isCreditCard: true, merchant: 'Myntra', merchantRaw: 'MYNTRA DESIGNS', availableLimit: 98701, accountLast4: '3344', time: '14:22', bank: 'Axis Bank' }],
  ['Kotak UPI sent to brand VPA', 'Sent Rs.250.00 from Kotak Bank AC X5566 to swiggy.stores@axisbank on 12-11-25.UPI Ref 532812345684. Not you, https://kotak.com/KBANKT/Fraud',
    { amount: 250, direction: 'debit', method: 'upi', merchant: 'Swiggy', vpa: 'swiggy.stores@axisbank', accountLast4: '5566', bank: 'Kotak Mahindra Bank', ref: '532812345684', date: '2025-11-12' }],
  ['Kotak UPI received from personal VPA', 'Received Rs.500.00 in your Kotak Bank AC X5566 from john.doe@okaxis on 12-11-25.UPI Ref:532812345685.',
    { amount: 500, direction: 'credit', method: 'upi', merchant: 'John Doe', vpa: 'john.doe@okaxis', ref: '532812345685', bank: 'Kotak Mahindra Bank' }],
  ['Salary NEFT credit (lakh format)', 'Your A/c XX1234 is credited with INR 1,45,000.00 on 01-11-25 by NEFT from ACME TECHNOLOGIES PVT LTD. Avl Bal: INR 2,02,345.67',
    { amount: 145000, direction: 'credit', method: 'netbanking', merchant: 'Acme Technologies', balance: 202345.67, date: '2025-11-01', accountLast4: '1234', isCard: false }],
  ['ATM withdrawal', 'Rs.5000.00 withdrawn from A/c XX1234 at ATM on 12-11-25. Avl Bal Rs.12,345.00',
    { amount: 5000, direction: 'debit', method: 'atm', isAtmWithdrawal: true, merchant: 'ATM Withdrawal', balance: 12345, accountLast4: '1234' }],
  ['Credit card bill payment received (card side)', 'Payment of Rs 23,450.00 has been received towards your HDFC Bank Credit Card ending 5678 on 15-11-2025. Thank you.',
    { amount: 23450, direction: 'credit', isCard: true, isCreditCard: true, isCardBillPayment: true, accountLast4: '5678', date: '2025-11-15', bank: 'HDFC Bank' }],
  ['CRED bill payment from bank account (ICICI)', 'ICICI Bank Acct XX123 debited for Rs 10,000.00 on 14-Nov-25; CRED Club credited. UPI:532812345690. Call 18002662 for dispute.',
    { amount: 10000, direction: 'debit', isCardBillPayment: true, isCard: false, isCreditCard: false, merchant: 'CRED', method: 'upi', app: null }],
  ['Credit card bill via BillDesk (bank side)', 'Your a/c XX1234 is debited for Rs.8,500.00 on 14-11-25 towards Credit Card bill payment via BillDesk. Avl Bal Rs.40,000.00',
    { amount: 8500, direction: 'debit', isCardBillPayment: true, isCard: false, isCreditCard: false, balance: 40000, availableLimit: null }],
  ['Yes Bank UPI to VPA (Ref in parentheses)', 'INR 499.00 debited from A/c XX4455 on 13-NOV-25 to VPA netflix@ybl (UPI Ref No 532812345692). Avl Bal: INR 10,500.00 -Yes Bank',
    { amount: 499, direction: 'debit', merchant: 'Netflix', vpa: 'netflix@ybl', balance: 10500, bank: 'Yes Bank', date: '2025-11-13', ref: '532812345692', accountLast4: '4455' }],
  ['IDFC FIRST UPI with new balance', 'Your A/C XXXXXXX4567 has been debited with INR 650.00 on 13/11/2025 at 13:45 for UPI txn to BLINKIT. New balance: INR 23,456.78. UPI Ref: 532812345693 - IDFC FIRST Bank',
    { amount: 650, merchant: 'Blinkit', time: '13:45', balance: 23456.78, bank: 'IDFC FIRST Bank', accountLast4: '4567', ref: '532812345693', date: '2025-11-13', method: 'upi' }],
  ['IndusInd credit card used for', 'Your IndusInd Bank Credit Card XX1122 has been used for a transaction of INR 750.00 at DOMINOS PIZZA on 13-11-2025 20:15:30. Available limit INR 45,250.00',
    { amount: 750, direction: 'debit', merchant: "Domino's", isCreditCard: true, availableLimit: 45250, time: '20:15', bank: 'IndusInd Bank', accountLast4: '1122' }],
  ['AU Bank UPI to gateway VPA', 'Debited INR 300.00 from A/c XX9988 on 13-11-2025 to zepto.payu@hdfcbank. UPI Ref 532812345694. -AU Small Finance Bank',
    { amount: 300, direction: 'debit', merchant: 'Zepto', vpa: 'zepto.payu@hdfcbank', bank: 'AU Small Finance Bank', method: 'upi' }],
  ['Federal Bank UPI with time', 'Rs 1,250.00 debited from your A/c XX3456 to VPA bigbasket@icici on 13-11-2025 18:30:00. Ref: 532812345695. Bal Rs 8,750.00 - Federal Bank',
    { amount: 1250, merchant: 'BigBasket', balance: 8750, bank: 'Federal Bank', time: '18:30', ref: '532812345695' }],
  ['PNB IMPS to a person', 'Your A/c XX7766 debited INR 2,000.00 on 13-11-25 through IMPS to RAHUL KUMAR. Avl Bal INR 15,000.00 -PNB',
    { amount: 2000, merchant: 'Rahul Kumar', method: 'netbanking', bank: 'Punjab National Bank', balance: 15000 }],
  ['Bank of Baroda Dr./Cr. with yyyy:mm:dd', 'Rs.450 Dr. from A/C XXXXXX5544 and Cr. to swiggy@ybl. Ref:532812345696. AvlBal:Rs9550(2025:11:13 19:05:10) -Bank of Baroda',
    { amount: 450, direction: 'debit', merchant: 'Swiggy', balance: 9550, date: '2025-11-13', time: '19:05', accountLast4: '5544', bank: 'Bank of Baroda', ref: '532812345696' }],
  ['Canara towards UPI/ref/NAME', 'An amount of INR 500.00 has been DEBITED to your account XXX123 on 13/11/2025 towards UPI/532812345697/SWIGGY. Total Avail.bal INR 10,000.00. - Canara Bank',
    { amount: 500, direction: 'debit', merchant: 'Swiggy', accountLast4: '123', balance: 10000, bank: 'Canara Bank', ref: '532812345697', method: 'upi' }],
  ['Union Bank mobile banking (no merchant)', 'A/c *1234 Debited for Rs:500.00 on 13-11-2025 14:22:10 by Mob Bk ref no 532812345698 Avl Bal Rs:10000.00. If not you, Call 1800222243 -Union Bank of India',
    { amount: 500, ref: '532812345698', balance: 10000, bank: 'Union Bank of India', time: '14:22', accountLast4: '1234', method: 'netbanking', merchant: null }],
  ['Paytm wallet payment', 'Paid Rs.120 to Chai Point from Paytm Wallet. Txn ID 1234567890. Updated Balance: Rs 345.50',
    { amount: 120, direction: 'debit', merchant: 'Chai Point', method: 'wallet', app: 'Paytm', balance: 345.5, ref: '1234567890', bank: 'Paytm Payments Bank', date: '2025-11-15', time: '20:00' }],
  ['Airtel Payments Bank UPI', 'Rs.200.00 debited from your Airtel Payments Bank a/c for UPI txn to irctc@sbi on 13-11-2025. Bal: Rs.1,050.00. Ref: 532812345699',
    { amount: 200, merchant: 'IRCTC', vpa: 'irctc@sbi', bank: 'Airtel Payments Bank', balance: 1050, method: 'upi' }],
  ['OneCard used at', 'Your OneCard xx8877 was used for INR 1,234.00 at Amazon on 13-11-2025 21:10. Avl limit: INR 48,766.00',
    { amount: 1234, isCard: true, isCreditCard: true, bank: 'OneCard', merchant: 'Amazon', availableLimit: 48766, accountLast4: '8877', time: '21:10' }],
  ['Amex: 5-digit card, month-name date, PM time', "Alert: You've spent INR 2,499.00 on your AMEX card ** 41005 at SWIGGY on 13 November 2025 at 08:15 PM IST.",
    { amount: 2499, isCreditCard: true, bank: 'American Express', accountLast4: '41005', merchant: 'Swiggy', date: '2025-11-13', time: '20:15', method: 'card' }],
];

const POS2 = [
  ['Slice spend via slice', 'Rs 349 spent at ZOMATO via slice. Avl limit Rs 9,651',
    { amount: 349, bank: 'Slice', isCreditCard: true, merchant: 'Zomato', app: 'Slice', availableLimit: 9651 }],
  ['Kotak debit card POS', 'Rs 1,000.00 spent on your Kotak Debit Card XX9988 at DMART AVENUE on 13/11/2025. Avl bal Rs 5,000.00',
    { amount: 1000, isCard: true, isCreditCard: false, merchant: 'DMart', balance: 5000, method: 'card', bank: 'Kotak Mahindra Bank' }],
  ['SBI debit card ending, ddMonyy', 'Your SBI Debit Card ending 4321 was used for Rs.2,350.00 at RELIANCE SMART on 13Nov25. Avl Bal Rs.7,650.00',
    { amount: 2350, direction: 'debit', isCard: true, isCreditCard: false, merchant: 'Reliance Smart', accountLast4: '4321', balance: 7650, date: '2025-11-13' }],
  ['International USD spend', 'USD 12.99 spent on HDFC Bank Card xx5678 at NETFLIX.COM on 13-11-25. Avl Limit INR 87,654.32',
    { amount: 12.99, currency: 'USD', merchant: 'Netflix', availableLimit: 87654.32, isCreditCard: true }],
  ['EUR transaction', 'Transaction of EUR 45.50 at BOOKING.COM AMSTERDAM on your ICICI Bank Credit Card XX9012 on 13-Nov-25.',
    { amount: 45.5, currency: 'EUR', direction: 'debit', isCreditCard: true }],
  ['SIP via NACH', 'Rs.5,000.00 debited from A/c XX1234 on 05-11-25 towards SIP - GROWW MUTUAL FUND via NACH. Avl Bal Rs.20,000.00',
    { amount: 5000, method: 'auto_debit', merchant: 'Groww', date: '2025-11-05', balance: 20000 }],
  ['ACH debit with Info narration', 'Your a/c XX1234 has been debited by Rs.10,000.00 on 05-11-25 for ACH debit Info: ACH*ZERODHA BROKING*12345. Avl Bal: Rs 50,000.00',
    { amount: 10000, method: 'auto_debit', merchant: 'Zerodha', balance: 50000 }],
  ['Standing instruction on credit card', 'Rs.649.00 debited from your HDFC Bank Credit Card XX5678 towards SPOTIFY via standing instruction on 13-11-25.',
    { amount: 649, method: 'auto_debit', merchant: 'Spotify', isCreditCard: true, isCardBillPayment: false }],
  ['UPI AutoPay debit', 'Rs 199.00 debited via UPI AutoPay mandate for NETFLIX from A/c XX1234 on 13-11-25. UPI Ref 532812345700.',
    { amount: 199, method: 'auto_debit', merchant: 'Netflix', ref: '532812345700' }],
  ['Refund to credit card', 'Refund of Rs.499.00 from AMAZON has been credited to your HDFC Bank Credit Card XX5678 on 13-11-25.',
    { amount: 499, direction: 'credit', merchant: 'Amazon', isCreditCard: true, isCardBillPayment: false, accountLast4: '5678' }],
  ['Cashback to wallet', 'Cashback of Rs.25.00 credited to your Paytm Wallet for order at SWIGGY. Updated balance Rs 370.50',
    { amount: 25, direction: 'credit', method: 'wallet', balance: 370.5 }],
  ['UPI reversal for failed txn', 'Rs.300.00 reversed to your A/c XX1234 for failed UPI txn Ref 532812345701 on 13-11-25. -Axis Bank',
    { amount: 300, direction: 'credit', ref: '532812345701', bank: 'Axis Bank' }],
  ['IMPS credit from a person', 'Rs.2,500.00 credited to your A/c XX1234 on 13-11-25 by IMPS from RAMESH SINGH. IMPS Ref No 532812345702. Avl Bal Rs.12,500.00 -Kotak Bank',
    { amount: 2500, direction: 'credit', method: 'netbanking', merchant: 'Ramesh Singh', ref: '532812345702', balance: 12500, bank: 'Kotak Mahindra Bank' }],
  ['HDFC UPI money received', 'Money Received - INR 1,200.00 in your HDFC Bank A/c xx1234 from priya.sharma@oksbi on 13-11-25. UPI Ref 532812345703.',
    { amount: 1200, direction: 'credit', merchant: 'Priya Sharma', vpa: 'priya.sharma@oksbi', bank: 'HDFC Bank' }],
  ['Phone-number VPA kept as-is', 'Rs.150.00 debited from A/c XX1234 to VPA 9876543210@ybl on 13-11-25. UPI Ref 532812345704 -Federal Bank',
    { amount: 150, merchant: '9876543210@ybl', vpa: '9876543210@ybl', bank: 'Federal Bank' }],
  ['QR merchant VPA -> UPI Merchant', 'Sent Rs.80.00 from Kotak Bank AC X5566 to paytmqr281005050101abcd@paytm on 13-11-25.UPI Ref 532812345705.',
    { amount: 80, merchant: 'UPI Merchant', vpa: 'paytmqr281005050101abcd@paytm' }],
  ['PhonePe mention -> app', 'Paid Rs.350.00 to RAJU TEA STALL via PhonePe from HDFC Bank A/c XX1234 on 13-11-25. UPI Ref 532812345706',
    { amount: 350, app: 'PhonePe', merchant: 'Raju Tea Stall', bank: 'HDFC Bank' }],
  ['Google Pay mention -> app', 'You paid Rs 220 to Rapido using Google Pay. UPI Ref No. 532812345707. -ICICI Bank',
    { amount: 220, app: 'Google Pay', merchant: 'Rapido', ref: '532812345707', bank: 'ICICI Bank' }],
  ['Citi credit card charged', 'Your Citi Credit Card XX3210 was charged INR 3,200.00 at MAKEMYTRIP on 13-NOV-2025. Available limit INR 96,800.00',
    { amount: 3200, direction: 'debit', bank: 'Citi', merchant: 'MakeMyTrip', availableLimit: 96800, date: '2025-11-13' }],
  ['HSBC credit card, Avl Cr Limit', 'INR 899.00 spent on HSBC Credit Card XX4400 at URBANCLAP on 13/11/2025. Avl Cr Limit INR 1,99,101.00',
    { amount: 899, bank: 'HSBC', merchant: 'Urban Company', availableLimit: 199101, direction: 'debit' }],
  ['RBL credit card ending, Avl Lmt', 'Dear Cardholder, INR 2,100.00 spent on your RBL Bank Credit Card ending 6655 at LICIOUS on 13-11-2025. Avl Lmt: INR 47,900.00',
    { amount: 2100, bank: 'RBL Bank', merchant: 'Licious', availableLimit: 47900, accountLast4: '6655' }],
  ['Swiggy Instamart', 'Spent Rs.640.00 On HDFC Bank Card 5678 At SWIGGY INSTAMART On 2025-11-13:19:40:00',
    { amount: 640, merchant: 'Swiggy Instamart', time: '19:40', date: '2025-11-13' }],
  ['Gateway prefix RAZ*', 'Rs.799.00 spent on ICICI Bank Card XX9012 on 13-Nov-25 at RAZ*CULTFIT. Avl Limit: INR 1,22,657.00',
    { amount: 799, merchant: 'Cult.fit', merchantRaw: 'RAZ*CULTFIT', availableLimit: 122657 }],
  ['AED spend', 'AED 150.00 spent on your Axis Bank Credit Card XX3344 at DUBAI DUTY FREE on 13-11-25.',
    { amount: 150, currency: 'AED', merchant: 'Dubai Duty Free', bank: 'Axis Bank' }],
  ['ICICI NEFT credit with Info narration', 'ICICI Bank Account XX123 credited:Rs. 75,000.00 on 13-Nov-25. Info NEFT-HDFCN52025111312345-ACME CORP. Available Balance is Rs. 1,25,000.00.',
    { amount: 75000, direction: 'credit', merchant: 'Acme Corp', balance: 125000, method: 'netbanking' }],
  ['ICICI credit from NAME', 'Dear Customer, Acct XX123 is credited with Rs 500.00 on 13-Nov-25 from VIKRAM MEHTA. UPI:532812345708-ICICI Bank.',
    { amount: 500, direction: 'credit', merchant: 'Vikram Mehta', ref: '532812345708', accountLast4: '123', bank: 'ICICI Bank' }],
  ['Implausible SMS date -> receivedAt date', 'Rs.500.00 debited from A/c XX1234 on 01-01-24 to VPA swiggy@ybl. UPI Ref 532812345709',
    { date: '2025-11-15', merchant: 'Swiggy' }],
  ['No receivedAt: SMS date kept, time null', 'Sent Rs.500.00 From HDFC Bank A/C *1234 To SWIGGY On 12/11/25 Ref 532812345678',
    { date: '2025-11-12', time: null }, { receivedAt: undefined, now: new Date('2025-11-15T12:00:00+05:30') }],
  ['receivedAt (ms) converted to timeZone', 'Rs.75.00 debited from A/c XX1234 to VPA blinkit@hdfcbank. UPI Ref 532812345710',
    { date: '2025-11-15', time: '01:30', merchant: 'Blinkit' }, { receivedAt: Date.parse('2025-11-14T20:00:00Z') }],
  ['Bank from sender; VPA domain ignored', 'Rs.300.00 debited from A/c XX1234 to VPA zomato@hdfcbank on 13-11-25. UPI Ref 532812345711',
    { bank: 'ICICI Bank', merchant: 'Zomato' }, { sender: 'AD-ICICIT' }],
  ['HDFC UPDATE with Info: UPI narration (vpa + bare RRN)', 'UPDATE: INR 1,000.00 debited from HDFC Bank XX1234 on 13-NOV-25. Info: UPI-SWIGGY-swiggy@icici-532812345678. Avl bal:INR 5,000.00',
    { amount: 1000, direction: 'debit', method: 'upi', merchant: 'Swiggy', vpa: 'swiggy@icici', ref: '532812345678', balance: 5000, accountLast4: '1234' }],
  ['Debit card "Thank you for using"', 'Thank you for using your HDFC Bank Debit Card ending 1234 for Rs. 500.00 at DMART on 13-11-2025',
    { amount: 500, direction: 'debit', method: 'card', isCard: true, isCreditCard: false, merchant: 'DMart', accountLast4: '1234' }],
  ['RuPay card UPI "Txn Rs" with dd-mm date', 'Txn Rs.250.00 On HDFC Bank Card 5678 At swiggy@icici by UPI 532812345678 On 13-11 Not You? Call 18002586161',
    { amount: 250, direction: 'debit', method: 'upi', isCard: true, merchant: 'Swiggy', vpa: 'swiggy@icici', ref: '532812345678', date: '2025-11-13' }],
  ['SIP processed via NACH (AMC name is not the bank)', 'Your SIP of Rs.2,000 in ICICI Prudential Bluechip Fund has been processed via NACH on 05-11-25.',
    { amount: 2000, direction: 'debit', method: 'auto_debit', bank: null, date: '2025-11-05' }],
  ['NEFT debit to company (LLP stripped)', 'Rs.10000.00 debited from A/c **1234 on 13-11-25 for NEFT transaction to ACME LLP. Avl bal: Rs.20000',
    { amount: 10000, method: 'netbanking', merchant: 'Acme', balance: 20000 }],
  ['SBI credit by transfer from NAME', 'Dear Customer, Your A/C XXXXX4321 has a credit by transfer of Rs 25,000.00 on 13Nov25 by JOHN DOE. Avl Bal Rs 30000.00 -SBI',
    { amount: 25000, direction: 'credit', merchant: 'John Doe', balance: 30000, bank: 'SBI', accountLast4: '4321' }],
  ['Federal: received from NAME (vpa)', 'You have received Rs. 1,000.00 from MOHAN LAL (mohanlal@okhdfcbank) in your A/c XX1234. UPI Ref: 532812345678 -Federal Bank',
    { amount: 1000, direction: 'credit', merchant: 'Mohan Lal', vpa: 'mohanlal@okhdfcbank', bank: 'Federal Bank', method: 'upi' }],
  ['Axis UPI credit multi-line (P2A)', 'INR 500.00 credited\nA/c no. XX7788\n13-11-25, 10:00:00 IST\nUPI/P2A/532812345699/JOHN DOE\nNot you? SMS BLOCKUPI Cust ID to 919951860002\nAxis Bank',
    { amount: 500, direction: 'credit', merchant: 'John Doe', ref: '532812345699', time: '10:00', bank: 'Axis Bank' }],
  ['Refund credit from legal entity name', 'INR 2,000.00 credited to your A/c XX1234 on 13-11-25 towards refund from FLIPKART INTERNET PVT LTD. Avl Bal INR 5,000',
    { amount: 2000, direction: 'credit', merchant: 'Flipkart', balance: 5000 }],
];

const NEG = [
  ['OTP', '123456 is your OTP for txn of Rs 500.00 at AMAZON. Valid for 10 mins. Do not share. -HDFC Bank'],
  ['UPI collect request', 'Rahul Sharma has requested money from you on PhonePe. On approving, Rs 300 will be debited from your account.'],
  ['card statement generated', 'Your HDFC Bank Credit Card xx5678 statement is generated. Total amount due Rs 23,450, minimum amount due Rs 1,200, due on 22-11-2025.'],
  ['failed txn', 'Txn of Rs 1,500.00 on HDFC Bank Card xx5678 at AMAZON failed due to incorrect PIN.'],
  ['declined txn', 'Your transaction of INR 2,000.00 at FLIPKART using ICICI Bank Credit Card XX9012 was declined.'],
  ['marketing: pre-approved loan', 'Dear Customer, you are eligible for a pre-approved personal loan of up to Rs 5,00,000. Apply now: http://bit.ly/xyz'],
  ['EMI due reminder', 'Your EMI of Rs 5,000 for loan a/c XX9876 is due on 05-12-2025. Please maintain sufficient balance.'],
  ['pre-debit notice', 'Rs 199 will be debited from your a/c XX1234 on 15-11-25 towards Netflix UPI AutoPay mandate.'],
  ['mandate setup only', 'UPI AutoPay mandate of Rs 199 for Netflix has been successfully created on your HDFC Bank A/c XX1234.'],
  ['reward points credited', '500 reward points have been credited to your ICICI Bank Credit Card account XX9012. Redeem now!'],
  ['Rs 0.00', 'Rs 0.00 debited from your A/c XX1234 on 12-11-25.'],
  ['collect request pending', 'UPI collect request of Rs 1,200 from merchant@ybl is pending. Approve in your UPI app.'],
  ['statement ready / due date', 'Your OneCard statement for Nov is ready. Total due: Rs 5,432. Min due: Rs 272. Due date 05-12-2025.'],
  ['marketing: cashback up to', 'Get cashback up to Rs 500 on your first UPI payment with Paytm! T&C apply.'],
  ['balance-only', 'Your a/c XX1234 balance is INR 12,345.67 as of 12-Nov-25 10:00. -Axis Bank'],
  ['insufficient funds', 'Transaction of Rs 750.00 using your card XX1234 could not be processed due to insufficient funds.'],
  ['e-mandate scheduled', 'Your e-mandate for Rs 499 towards NETFLIX is scheduled for 15-11-2025.'],
  ['verification code', 'Dear Customer, your HDFC Bank NetBanking verification code is 482913. Do not share it with anyone.'],
];

const NARRATIONS = [
  ['UPI-SWIGGY-swiggy@icici-ICIC0000001-123456789012-Payment', { merchant: 'Swiggy', vpa: 'swiggy@icici', ref: '123456789012', method: 'upi' }],
  ['UPI/123456789012/ZOMATO/zomato@hdfcbank/Pay', { merchant: 'Zomato', vpa: 'zomato@hdfcbank', ref: '123456789012', method: 'upi' }],
  ['UPI/P2M/123456789012/BOOKMYSHOW/Payment for tickets', { merchant: 'BookMyShow', ref: '123456789012', method: 'upi' }],
  ['POS 512345XXXXXX1234 AMAZON PAY IN', { merchant: 'Amazon', method: 'card' }],
  ['NEFT CR-HDFC0000001-ACME CORP PVT LTD-NETBANK', { merchant: 'Acme Corp', method: 'netbanking' }],
  ['ATW-512345XXXXXX1234-S1ANBG12-BANGALORE', { merchant: 'ATM Withdrawal', method: 'atm' }],
  ['ACH D- TP ACH ZERODHA-12345', { merchant: 'Zerodha', method: 'auto_debit', ref: null }],
  ['IMPS-123456789012-JOHN DOE-HDFC-xxxx', { merchant: 'John Doe', ref: '123456789012', method: 'netbanking' }],
  ['UPI/DR/123456789012/RAMESH KUMAR/YESB/9876543210@ybl/Pay', { merchant: 'Ramesh Kumar', vpa: '9876543210@ybl', method: 'upi' }],
];

const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<smses count="3">
  <sms protocol="0" address="VM-HDFCBK" date="1731400000000" type="1" subject="null" body="Sent Rs.500.00 From HDFC Bank A/C *1234 To SWIGGY &amp; Co On 12/11/25&#10;Ref 532812345678" read="1" status="-1" readable_date="12 Nov 2024 2:16:40 pm" contact_name="(Unknown)" />
  <sms protocol="0" address="+919876543210" date="1731400100000" type="2" body="sent by me" />
  <sms address='AD-ICICIT' date='1731400200000' type='1' body='Quote &quot;x&quot; &lt;y&gt; &apos;z&apos; &#x20B9;5&#xA;end' />
</smses>`;

const tests = [
  ...[...POS1, ...POS2].map(([name, sms, exp, opts]) => ({ name: `parse: ${name}`, fn: () => expectTxn(sms, exp, opts) })),
  ...NEG.map(([name, sms]) => ({ name: `ignore: ${name}`, fn: () => eq(parseSms(sms, R), null, 'result') })),
  { name: 'result has every contract field', fn: () => {
    const r = parseSms(POS1[0][1], R);
    for (const k of KEYS) ok(k in r, `missing key ${k}`);
  } },
  { name: 'non-string / empty input -> null', fn: () => {
    eq(parseSms('', R), null); eq(parseSms(null), null); eq(parseSms(undefined), null); eq(parseSms('hello there'), null);
  } },
  { name: 'CRLF multi-line input works', fn: () => expectTxn('INR 250.00 debited\r\nA/c no. XX7788\r\n12-11-25, 14:22:10\r\nUPI/P2M/532812345683/BOOKMYSHOW\r\nAxis Bank',
    { merchant: 'BookMyShow', amount: 250, time: '14:22' }) },
  { name: 'parseAmount', fn: () => {
    eq(parseAmount('1,23,456.78'), 123456.78); eq(parseAmount('Rs.500'), 500); eq(parseAmount('INR 1,299.00'), 1299);
    eq(parseAmount('₹ 250'), 250); eq(parseAmount('Rs 1.5'), 1.5); eq(parseAmount('Rs.5000.00'), 5000);
    eq(parseAmount('abc'), null); eq(parseAmount(null), null); eq(parseAmount(12.345), 12.35);
  } },
  { name: 'cleanMerchantName: gateways, legal entities, title case', fn: () => {
    const cases = {
      'RAZORPAY*SWIGGY': 'Swiggy', 'BUNDL TECHNOLOGIES PVT LTD': 'Swiggy', 'ZOMATO MEDIA PVT LTD': 'Zomato',
      'AMAZON SELLER SERVICES': 'Amazon', 'AMAZON FRESH': 'Amazon Fresh', 'INNOVATIVE RETAIL CONCEPTS': 'BigBasket',
      'JUBILANT FOODWORKS': "Domino's", 'PYU*IRCTC': 'IRCTC', 'KFC': 'KFC', 'BMS': 'BookMyShow', 'PVR': 'PVR INOX',
      'ACME CORP PVT LTD': 'Acme Corp', 'SHARMA GENERAL STORE 12345': 'Sharma General Store', 'WWW.NETFLIX.COM': 'Netflix',
      'SQ *BLUE TOKAI COFFEE': 'Blue Tokai Coffee', 'TATA STARBUCKS PRIVATE LIMITED': 'Starbucks',
      'HARDCASTLE RESTAURANTS': "McDonald's", 'ANI TECHNOLOGIES': 'Ola', 'KIRANAKART TECHNOLOGIES': 'Zepto',
      'NOVI DIGITAL ENTERTAINMENT': 'JioHotstar', 'BLINK COMMERCE PVT LTD': 'Blinkit', 'ROPPEN TRANSPORTATION': 'Rapido',
      'DREAMPLUG TECHNOLOGIES': 'CRED', 'ONE97 COMMUNICATIONS': 'Paytm', 'FSN E-COMMERCE VENTURES': 'Nykaa',
      'AVENUE SUPERMARTS LTD': 'DMart', 'UPI-ZEPTO': 'Zepto', 'john.doe@okaxis': 'John Doe', 'q12345678@ybl': 'UPI Merchant',
    };
    for (const [raw, want] of Object.entries(cases)) eq(cleanMerchantName(raw), want, raw);
    eq(cleanMerchantName(''), null); eq(cleanMerchantName(null), null); eq(cleanMerchantName('  ***  '), null);
  } },
  { name: 'splitMessages', fn: () => {
    eq(splitMessages('msg one\nline2\n\n\nmsg two  \n \nmsg three\n\n'), ['msg one\nline2', 'msg two', 'msg three']);
    eq(splitMessages(''), []); eq(splitMessages(null), []);
  } },
  { name: 'parseSmsBackupXml: inbox only, entities decoded', fn: () => {
    const r = parseSmsBackupXml(XML);
    eq(r.length, 2, 'count');
    eq(r[0], { text: 'Sent Rs.500.00 From HDFC Bank A/C *1234 To SWIGGY & Co On 12/11/25\nRef 532812345678', sender: 'VM-HDFCBK', receivedAt: 1731400000000 });
    eq(r[1].text, 'Quote "x" <y> \'z\' ₹5\nend'); eq(r[1].sender, 'AD-ICICIT'); eq(r[1].receivedAt, 1731400200000);
    eq(parseSmsBackupXml(''), []);
    const p = parseSms(r[0].text, { receivedAt: r[0].receivedAt, sender: r[0].sender, timeZone: 'Asia/Kolkata' });
    eq(p && p.amount, 500, 'parsed amount'); eq(p && p.date, '2024-11-12', 'parsed date');
  } },
  { name: 'isLikelyFinancialSender', fn: () => {
    for (const s of ['VM-HDFCBK', 'AD-ICICIT', 'JD-SBIUPI', 'BZ-AXISBK-S', 'VK-KOTAKB-T', 'VM-IDFCFB', 'AX-PAYTMB', 'HDFCBK']) eq(isLikelyFinancialSender(s), true, s);
    for (const s of ['VM-SWIGGY', 'AD-ZOMATO', 'JM-JIOINF', '+919876543210', '', null]) eq(isLikelyFinancialSender(s), false, String(s));
  } },
  ...NARRATIONS.map(([n, exp]) => ({ name: `narration: ${n}`, fn: () => {
    const r = merchantFromNarration(n);
    for (const [k, v] of Object.entries(exp)) eq(r[k], v, k);
  } })),
  { name: 'merchantFromNarration: empty', fn: () => eq(merchantFromNarration(''), { merchant: null, vpa: null, ref: null, method: 'other' }) },
];

export default { name: 'sms-parser', tests };
