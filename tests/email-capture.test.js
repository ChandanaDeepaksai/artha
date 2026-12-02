// Email capture (Option A): bank alert emails forwarded to u-<token>@<domain> → parseEmail → the SMS
// pipeline (parseSms → buildTransaction). Realistic raw MIME fixtures (quoted-printable, base64,
// windows-1252 / iso-8859-1, nested multiparts, RFC 2047 headers), the classifier's ignore reasons, the
// sender allow-list, Gmail's forwarding confirmation, recipient tokens and the Cloudflare Email Worker.
import { eq, ok } from './assert.js';
import { seedCategoriesAndRules } from '../public/js/core/defaults.js';
import { buildTransaction } from '../public/js/core/categorize.js';
import { parseSms } from '../public/js/core/sms-parser.js';
import {
  parseMime, htmlToText, senderAddress, senderDomain, BANK_SENDER_DOMAINS, BANK_SENDER_CODES, isBankSender, bankSenderCode,
  classifyEmail, extractAlertText, parseEmail, gmailForwardingConfirmation, emailTokenFromRecipient, fingerprintForDedupe,
  fingerprintsMatch,
} from '../public/js/core/email-parser.js';
import emailWorker, { tokenFrom, ingestUrl } from '../cloudflare/email-worker.js';

const TOKEN = 'a3f9c2b1d4e5f60718293a4b';
const ADDRESS = `u-${TOKEN}@example.com`;
const RX = { receivedAt: Date.UTC(2026, 11, 1, 9, 0), timeZone: 'Asia/Kolkata' }; // 1 Dec 2026, 14:30 IST
const eml = (lines) => lines.join('\r\n');

let n = 0;
const { categories, rules } = seedCategoriesAndRules(() => `e${++n}`);
const keyOf = (id) => (categories.find((c) => c.id === id) || {}).key || null;
const accounts = [
  { id: 'hdfc', name: 'HDFC Savings', type: 'bank', institution: 'HDFC Bank', last4: '4521', balance: 10000 },
  { id: 'icici', name: 'ICICI Savings', type: 'bank', institution: 'ICICI Bank', last4: '0917', balance: 5000 },
  { id: 'amzcc', name: 'Amazon Pay ICICI', type: 'credit_card', institution: 'ICICI Bank', last4: '1203', balance: 14000, credit_limit: 150000 },
];
// What api/ingest.js does with a parsed email: the extracted alert sentence is the only text kept (`raw`).
const toTx = (r) => buildTransaction(r.parsed, { rules, categories, accounts, defaultUpiApp: 'PhonePe', raw: r.alertText, source: 'email' });

function expectAlert(raw, expected, opts = RX) {
  const r = parseEmail(raw, opts);
  ok(r.ok, `expected an alert, got ${JSON.stringify({ reason: r.reason, from: r.from, subject: r.subject })}`);
  eq(r.kind, 'alert', 'kind');
  for (const [k, v] of Object.entries(expected)) eq(r.parsed[k], v, k);
  ok(r.alertText.length > 0 && r.alertText.length <= 600, `alert text length ${r.alertText.length}`);
  return r;
}

let mid = 0;
/** A small single-part message from a bank sender (used for the classifier cases). */
function mail({ from = '"HDFC Bank InstaAlerts" <alerts@hdfcbank.net>', subject, text, html }) {
  const head = [`From: ${from}`, `To: ${ADDRESS}`, `Subject: ${subject}`, 'Date: Tue, 01 Dec 2026 10:32:11 +0530',
    `Message-ID: <t${++mid}.20261201@mail.test>`, 'MIME-Version: 1.0'];
  const type = html ? 'text/html' : 'text/plain';
  return eml([...head, `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: 8bit', '', html || text]);
}

// ---------------------------------------------------------------- fixtures
// HDFC InstaAlert, UPI debit: HTML, quoted-printable, windows-1252 (=96 en dash, =92 apostrophe), UTF-8 B subject.
const HDFC_UPI = eml([
  'Delivered-To: me@gmail.com',
  'Received: from mail1.hdfcbank.net (mail1.hdfcbank.net. [203.0.113.10])',
  '        by mx.google.com with ESMTPS id k12si4417861pgc.112.2026.12.01.21.02.14',
  '        for <me@gmail.com>; Tue, 01 Dec 2026 21:02:14 -0800 (PST)',
  'DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=hdfcbank.net; s=alerts;',
  '\th=from:to:subject:date:message-id; bh=47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=; b=dGVzdA==',
  `X-Forwarded-To: ${ADDRESS}`,
  `X-Forwarded-For: me@gmail.com ${ADDRESS}`,
  'From: "HDFC Bank InstaAlerts" <alerts@hdfcbank.net>',
  'To: me@gmail.com',
  'Subject: =?UTF-8?B?4p2XICBZb3UgaGF2ZSBkb25lIGEgVVBJIHR4bi4gQ2hlY2sgZGV0YWlscyE=?=',
  'Date: Tue, 01 Dec 2026 10:32:11 +0530',
  'Message-ID: <20261201103211.4521.433512345678@hdfcbank.net>',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset="windows-1252"',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<html><head><meta http-equiv=3D"Content-Type" content=3D"text/html; charset=3D=',
  'windows-1252"><style>p {font-family:Arial; font-size:13px}</style></head>',
  '<body>',
  '<p>Dear Customer,</p>',
  '<p>Rs.499.00 has been debited from account **4521 to VPA swiggy@icici SWIGG=',
  'Y on 01-12-26.</p>',
  '<p>Your UPI transaction reference number is 433512345678.</p>',
  '<p>If you did not authorize this transaction, please report it immediately b=',
  'y calling 18002586161 or SMS BLOCK UPI to 7308080808.</p>',
  '<p>Warm Regards,<br>HDFC Bank</p>',
  '<p style=3D"font-size:10px;color:#777777">This is a system generated e-mail =',
  '=96 please do not reply. Never share your OTP, PIN or CVV with anyone. HDFC B=',
  'ank=92s privacy policy: https://www.hdfcbank.com/personal/privacy</p>',
  '</body></html>',
]);

// ICICI Bank credit card spend: base64 HTML with &#8377; / &#x20B9; and an image logo.
const ICICI_CARD = eml([
  'From: ICICI Bank <credit_cards@icicibank.com>',
  'To: me@gmail.com',
  'Subject: Transaction alert for your ICICI Bank Credit Card',
  'Date: Tue, 01 Dec 2026 10:33:05 +0530',
  'Message-ID: <CC.9012.20261201103305.88123@icicibank.com>',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=UTF-8',
  'Content-Transfer-Encoding: base64',
  '',
  'PCFET0NUWVBFIGh0bWw+PGh0bWw+PGhlYWQ+PG1ldGEgY2hhcnNldD0idXRmLTgiPjx0aXRsZT5J',
  'Q0lDSSBCYW5rPC90aXRsZT48c3R5bGU+dGR7Zm9udC1mYW1pbHk6QXJpYWwsc2Fucy1zZXJpZjtm',
  'b250LXNpemU6MTNweH08L3N0eWxlPjwvaGVhZD4KPGJvZHk+PHRhYmxlIHdpZHRoPSI2MDAiIGNl',
  'bGxwYWRkaW5nPSIwIiBjZWxsc3BhY2luZz0iMCI+Cjx0cj48dGQ+PGltZyBzcmM9Imh0dHBzOi8v',
  'd3d3LmljaWNpYmFuay5jb20vbG9nby5wbmciIGFsdD0iSUNJQ0kgQmFuayIgd2lkdGg9IjEyMCI+',
  'PC90ZD48L3RyPgo8dHI+PHRkPkRlYXIgQ3VzdG9tZXIsPC90ZD48L3RyPgo8dHI+PHRkPllvdXIg',
  'SUNJQ0kgQmFuayBDcmVkaXQgQ2FyZCBYWDkwMTIgaGFzIGJlZW4gdXNlZCBmb3IgYSB0cmFuc2Fj',
  'dGlvbiBvZiAmIzgzNzc7IDIsNDk5LjAwIG9uIERlYyAwMSwgMjAyNiBhdCAxMDozMjo1MS4gSW5m',
  'bzogQU1BWk9OIFBBWSBJTi48L3RkPjwvdHI+Cjx0cj48dGQ+QXZhaWxhYmxlIENyZWRpdCBMaW1p',
  'dDogJiN4MjBCOTsgMSwyMyw0NTYuMDAuPC90ZD48L3RyPgo8dHI+PHRkPkluIGNhc2UgeW91IGhh',
  'dmUgbm90IGRvbmUgdGhpcyB0cmFuc2FjdGlvbiwgcGxlYXNlIGNhbGwgMTgwMDI2NjIgb3IgU01T',
  'IEJMT0NLIDkwMTIgdG8gOTIxNTY3Njc2NiBmcm9tIHlvdXIgcmVnaXN0ZXJlZCBtb2JpbGUgbnVt',
  'YmVyLjwvdGQ+PC90cj4KPHRyPjx0ZD5TaW5jZXJlbHksPGJyPklDSUNJIEJhbmsgTGltaXRlZDwv',
  'dGQ+PC90cj4KPHRyPjx0ZCBzdHlsZT0iZm9udC1zaXplOjEwcHgiPlRoaXMgaXMgYSBzeXN0ZW0t',
  'Z2VuZXJhdGVkIGUtbWFpbC4gUGxlYXNlIGRvIG5vdCByZXBseSB0byB0aGlzIGUtbWFpbC4gJmNv',
  'cHk7IElDSUNJIEJhbmsgTHRkLjwvdGQ+PC90cj4KPC90YWJsZT48L2JvZHk+PC9odG1sPg==',
]);

// SBI debit: plain RFC 822 text, no MIME headers at all, hard-wrapped at ~70 columns, from a subdomain.
const SBI_PLAIN = eml([
  'Return-Path: <cbssbi.cas@alerts.sbi.co.in>',
  'From: "State Bank of India" <cbssbi.cas@alerts.sbi.co.in>',
  'To: me@gmail.com',
  'Subject: Transaction Alert from State Bank of India',
  'Date: Tue, 1 Dec 2026 14:05:40 +0530',
  'Message-ID: <20261201140540.XXXXX4321@alerts.sbi.co.in>',
  '',
  'Dear Customer,',
  '',
  'Your A/C XXXXX4321 has been debited by Rs.1,250.00 on 01-12-2026 for',
  'UPI transfer to RAMESH KUMAR (UPI Ref No 633512345678). Avl Bal',
  'Rs.30,000.00.',
  '',
  'If not done by you, forward this SMS to 7400165218 or call 1800111109.',
  '',
  'This is a system generated e-mail. Please do not reply.',
]);

// Axis Bank credit: multipart/alternative — a text/plain stub and the real HTML label/value table (QP, utf-8).
const AXIS_CREDIT = eml([
  'From: Axis Bank Alerts <alerts@axisbank.com>',
  `To: ${ADDRESS}`,
  'Subject: INR 2500.00 credited to A/c no. XX7788',
  'Date: Tue, 01 Dec 2026 09:15:40 +0530',
  'Message-ID: <0100018c2a7b.axis.7788@axisbank.com>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/alternative; boundary="----=_Part_8812_1170.1764560740"',
  '',
  'This is a multi-part message in MIME format.',
  '',
  '------=_Part_8812_1170.1764560740',
  'Content-Type: text/plain; charset=us-ascii',
  'Content-Transfer-Encoding: 7bit',
  '',
  'To view this message, please use an HTML-capable email client.',
  '------=_Part_8812_1170.1764560740',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<html><body><table cellpadding=3D"4">',
  '<tr><td colspan=3D"2">Dear Customer,</td></tr>',
  '<tr><td colspan=3D"2">Here=E2=80=99s the summary of your Axis Bank Account transaction:</td></tr>',
  '<tr><td>Amount Credited:</td><td>INR 2,500.00</td></tr>',
  '<tr><td>Account Number:</td><td>XX7788</td></tr>',
  '<tr><td>Date &amp; Time:</td><td>01-12-26, 09:15:22 IST</td></tr>',
  '<tr><td>Transaction Info:</td><td>UPI/P2A/433512345699/JOHN DOE</td></tr>',
  '<tr><td>Available Balance:</td><td>INR 52,500.00</td></tr>',
  '<tr><td colspan=3D"2">If this transaction was not initiated by you, please call 18=',
  '604195555 or SMS BLOCK to 919951860002.</td></tr>',
  '<tr><td colspan=3D"2">Always open to help you,<br>Axis Bank Ltd.</td></tr>',
  '</table></body></html>',
  '------=_Part_8812_1170.1764560740--',
  '',
]);

// Kotak NEFT credit: HTML, quoted-printable, iso-8859-1 (=A0 no-break space after "Rs.").
const KOTAK_NEFT = eml([
  'From: "Kotak Mahindra Bank" <BankAlerts@kotak.com>',
  'To: me@gmail.com',
  'Subject: Credit Alert: Your Kotak Bank account XX5566',
  'Date: Tue, 01 Dec 2026 11:02:09 +0530',
  'Message-ID: <KMBL.5566.20261201110209@kotak.com>',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=ISO-8859-1',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<html><body>',
  '<p>Dear Customer,</p>',
  '<p>Your Kotak Bank account XX5566 has been credited with Rs.=A075,000.00 on 01-D=',
  'ec-2026 by NEFT from ACME TECHNOLOGIES PVT LTD (UTR No. HDFCN52026120112345).</p>',
  '<p>Available balance is Rs.1,25,000.00.</p>',
  '<p>Kotak Mahindra Bank never asks for your PIN, OTP or password. Beware of fraudulent calls.</p>',
  '<p>Regards,<br>Kotak Mahindra Bank Ltd.</p>',
  '</body></html>',
]);

// SBI Card spend: plain 7bit HTML.
const SBI_CARD = eml([
  'From: SBI Card <onlinesbicard@sbicard.com>',
  'To: me@gmail.com',
  'Subject: Transaction Alert on your SBI Credit Card',
  'Date: Tue, 01 Dec 2026 19:21:45 +0530',
  'Message-ID: <alert.4455.20261201192145@sbicard.com>',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset="us-ascii"',
  'Content-Transfer-Encoding: 7bit',
  '',
  '<html><body>',
  '<p>Dear Cardholder,</p>',
  '<p>Rs.1,299.00 spent on your SBI Credit Card ending 4455 at FLIPKART on 01/12/26. Trxn. Ref No. 7346123456. Available credit limit is Rs.48,701.00.</p>',
  '<p>If you have not done this transaction, please call 1860 180 1290.</p>',
  '<p>Warm Regards,<br>Team SBI Card</p>',
  '</body></html>',
]);

// Amazon Pay ICICI credit card: the card side "payment received" email.
const AMAZON_PAY_CARD_PAYMENT = eml([
  'From: ICICI Bank <credit_cards@icicibank.com>',
  'To: me@gmail.com',
  'Subject: Payment received on your Amazon Pay ICICI Bank Credit Card',
  'Date: Tue, 01 Dec 2026 12:15:00 +0530',
  'Message-ID: <CC.1203.PAY.20261201121500@icicibank.com>',
  'MIME-Version: 1.0',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'Dear Customer,',
  '',
  'We have received payment of INR 14,000.00 on 01-Dec-26 towards your Amazon Pa=',
  'y ICICI Bank Credit Card XX1203. Thank you for your payment.',
  '',
  'Your total amount due is now INR 0.00.',
  '',
  'Sincerely,',
  'ICICI Bank Limited',
]);

// The bank side of the same bill: paid from a savings account through the Amazon Pay app, with an Amazon
// shopping banner in the footer (which must never reach categorisation).
const CC_BILL_VIA_AMAZON_PAY = eml([
  'From: ICICI Bank <alerts@icicibank.com>',
  'To: me@gmail.com',
  'Subject: Transaction alert for your ICICI Bank Account',
  'Date: Tue, 01 Dec 2026 12:14:31 +0530',
  'Message-ID: <SB.0917.20261201121431@icicibank.com>',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<html><body>',
  '<p>Dear Customer,</p>',
  '<p>Your ICICI Bank Account XX0917 has been debited with INR 14,000.00 on 01-Dec-26. Info: UPI/433512345678/AMAZ=',
  'ON PAY/Credit Card Bill Payment. The Available Balance in your Account is INR 21,500.00.</p>',
  '<p style=3D"background:#fff3e0">Shop on Amazon.in with your Amazon Pay ICICI Bank Credit Card and get 5% back on every order! T&amp;C apply.</p>',
  '<p>Never share your OTP, PIN or CVV with anyone.</p>',
  '<p><a href=3D"https://www.icicibank.com/unsubscribe">To unsubscribe from promotional e-mails, click here.</a></p>',
  '</body></html>',
]);

// Nested multipart/mixed → related → alternative, with a text attachment placed first, an inline logo and a PDF.
const NESTED = eml([
  'From: IDFC FIRST Bank <noreply@idfcfirstbank.com>',
  'To: me@gmail.com',
  'Subject: Debit alert from IDFC FIRST Bank',
  'Date: Tue, 01 Dec 2026 13:46:02 +0530',
  'Message-ID: <idfc.4567.20261201134602@idfcfirstbank.com>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed;',
  '\tboundary="mixed_7f3a"',
  '',
  '--mixed_7f3a',
  'Content-Type: text/plain; charset=us-ascii; name="terms.txt"',
  'Content-Disposition: attachment; filename="terms.txt"',
  '',
  'Rs.99,999.00 debited from A/c XX0000 on 01-12-26 (this attachment must be ignored).',
  '--mixed_7f3a',
  'Content-Type: multipart/related; type="multipart/alternative"; boundary="rel_2b9c"',
  '',
  '--rel_2b9c',
  'Content-Type: multipart/alternative; boundary=alt_51de',
  '',
  '--alt_51de',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: base64',
  '',
  'RGVhciBDdXN0b21lciwgWW91ciBBL0MgWFhYWFhYWDQ1NjcgaGFzIGJlZW4gZGViaXRlZCB3aXRo',
  'IElOUiA2NTAuMDAgb24gMDEvMTIvMjAyNiBhdCAxMzo0NSBmb3IgVVBJIHR4biB0byBCTElOS0lU',
  'LiBOZXcgYmFsYW5jZTogSU5SIDIzLDQ1Ni43OC4gVVBJIFJlZjogNDMzNTEyMzQ1NjkzIC0gSURG',
  'QyBGSVJTVCBCYW5rCgpSZWdhcmRzLApJREZDIEZJUlNUIEJhbms=',
  '--alt_51de',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<html><body><img src=3D"cid:logo@idfc" alt=3D"IDFC FIRST Bank"><p>Dear Customer, Your A/C XXXXXXX4567 has b=',
  'een debited with INR 650.00 on 01/12/2026 at 13:45 for UPI txn to BLINKIT.</p></body></html>',
  '--alt_51de--',
  '--rel_2b9c',
  'Content-Type: image/png',
  'Content-ID: <logo@idfc>',
  'Content-Transfer-Encoding: base64',
  '',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  '--rel_2b9c--',
  '--mixed_7f3a',
  'Content-Type: application/pdf; name="advice.pdf"',
  'Content-Disposition: attachment; filename="advice.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmoKPDwvTGVuZ3RoIDMgMCBSL0ZpbHRlci9GbGF0ZURlY29kZT4+',
  '--mixed_7f3a--',
]);

// HDFC debit card spend whose footer is full of marketing (offers, pre-approved loan, unsubscribe).
const DEBIT_CARD_WITH_PROMO_FOOTER = mail({
  subject: 'Alert : Update on your HDFC Bank Debit Card',
  html: [
    '<html><body><table>',
    '<tr><td>Dear Customer,</td></tr>',
    '<tr><td>Thank you for using your HDFC Bank Debit Card ending 1234 for Rs. 500.00 at DMART on 01-12-2026 18:42:10.</td></tr>',
    '<tr><td>After this transaction, the available balance in your account is Rs. 9,500.00.</td></tr>',
    '<tr><td><b>Exclusive offers for you!</b> Get a pre-approved personal loan of up to Rs 10,00,000 in 10 seconds. Apply now!</td></tr>',
    '<tr><td>Upgrade your card today and enjoy 5% cashback on Amazon, Swiggy and Zomato.</td></tr>',
    '<tr><td><a href="https://hdfcbank.com/u">Unsubscribe</a> | <a href="https://hdfcbank.com/p">Privacy Policy</a></td></tr>',
    '<tr><td>&copy; 2026 HDFC Bank Ltd. Registered office: HDFC Bank House, Senapati Bapat Marg, Lower Parel, Mumbai 400013.</td></tr>',
    '</table></body></html>',
  ].join('\n'),
});

// Gmail's forwarding confirmation (sent to the new forwarding address), quoted-printable with a wrapped link.
const GMAIL_CONFIRMATION = eml([
  'Delivered-To: u-a3f9c2b1d4e5f60718293a4b@example.com',
  'From: Gmail Team <forwarding-noreply@google.com>',
  `To: ${ADDRESS}`,
  'Subject: (#123456789) Gmail Forwarding Confirmation - Receive Mail from me@gmail.com',
  'Date: Tue, 01 Dec 2026 08:00:01 -0800',
  'Message-ID: <0000000000004a7c1d05f2@google.com>',
  'MIME-Version: 1.0',
  'Content-Type: text/plain; charset="UTF-8"; format=flowed; delsp=yes',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'me@gmail.com has requested to automatically forward mail to your email',
  `address ${ADDRESS}.`,
  '',
  'Confirmation code: 123456789',
  '',
  'To allow me@gmail.com to automatically forward mail to your address,',
  'please click the link below to confirm the request:',
  '',
  'https://mail-settings.google.com/mail/vf-%5BANGjdJ_l3k9x2PqR7wZt%5D-Yh5Tq0x=',
  'Lm2Nc8Vb4Kd1Rf6',
  '',
  'If you click the link and it appears to be broken, please copy and paste it',
  'into a new browser window. If you aren\'t able to access the link, you can',
  'send the confirmation code 123456789 to me@gmail.com.',
  '',
  'Thanks for using Gmail!',
  '',
  'Sincerely,',
  '',
  'The Gmail Team',
  '',
  'If you do not approve this request, no further action is required.',
  'me@gmail.com cannot automatically forward messages to your email address',
  'unless you confirm the request by clicking the link above. If you',
  'accidentally clicked the link, but you do not want to allow me@gmail.com to',
  'automatically forward messages to your address, click this link to cancel',
  'this verification:',
  'https://mail-settings.google.com/mail/uf-%5BANGjdJ_l3k9x2PqR7wZt%5D-Yh5Tq0xLm2N=',
  'c8Vb4Kd1Rf6',
]);

// ---------------------------------------------------------------- worker helpers
function mockMessage({ to = ADDRESS, from = 'me@gmail.com', raw = HDFC_UPI, rawSize } = {}) {
  const bytes = new TextEncoder().encode(raw);
  return {
    to, from, rawSize: rawSize != null ? rawSize : bytes.length,
    raw: new Response(bytes).body,
    headers: new Headers({ subject: 'test' }),
    rejected: null,
    setReject(reason) { this.rejected = reason; },
  };
}
const WORKER_ENV = { ARTHA_INGEST_URL: 'https://artha.example.app/api/ingest', EMAIL_INGEST_SECRET: 's3cr3t-shared', RETRY_DELAY_MS: '0' };

async function runWorker(message, env, replies) {
  const calls = [];
  const logs = [];
  const realFetch = globalThis.fetch;
  const realError = console.error;
  const realLog = console.log;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const next = replies.length > 1 ? replies.shift() : replies[0];
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify({ ok: next < 300 }), { status: next, headers: { 'content-type': 'application/json' } });
  };
  console.error = (...a) => logs.push(a.join(' '));
  console.log = (...a) => logs.push(a.join(' '));
  let error = null;
  try {
    await emailWorker.email(message, env, { waitUntil() {} });
  } catch (e) {
    error = e;
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    console.log = realLog;
  }
  return { calls, logs, error };
}

// ---------------------------------------------------------------- tests
const tests = [
  // ---------------------------------------------------------------- bank samples
  { name: 'HDFC InstaAlert UPI debit (HTML, quoted-printable, windows-1252) → exact transaction', fn: () => {
    const r = expectAlert(HDFC_UPI, {
      amount: 499, currency: 'INR', direction: 'debit', method: 'upi', accountLast4: '4521', date: '2026-12-01', time: '10:32',
      merchant: 'Swiggy', vpa: 'swiggy@icici', ref: '433512345678', bank: 'HDFC Bank', isCard: false,
    });
    eq([r.from, r.subject, r.messageId, r.date], ['alerts@hdfcbank.net', '❗ You have done a UPI txn. Check details!',
      '20261201103211.4521.433512345678@hdfcbank.net', '2026-12-01T05:02:11.000Z']);
    eq(r.alertText, 'Rs.499.00 has been debited from account **4521 to VPA swiggy@icici SWIGGY on 01-12-26. Your UPI transaction reference number is 433512345678.');
    const m = parseMime(HDFC_UPI);
    ok(m.html.includes('HDFC Bank’s privacy policy') && m.html.includes('e-mail – please'), 'cp1252 =92 / =96 decoded');
    ok(m.html.includes('content="text/html; charset=windows-1252"'), 'QP soft break + =3D decoded');
    const t = toTx(r);
    eq([t.type, t.amount, t.account_id, keyOf(t.category_id), t.merchant, t.method, t.source, t.ref], ['expense', 499, 'hdfc', 'eating_out', 'Swiggy', 'upi', 'email', '433512345678']);
    ok(!/privacy|system generated|OTP/i.test(t.raw), 'footer never stored');
  } },
  { name: 'ICICI credit card spend (base64 HTML, &#8377; and &#x20B9;) → card spend with limit', fn: () => {
    const r = expectAlert(ICICI_CARD, {
      amount: 2499, direction: 'debit', method: 'card', isCard: true, isCreditCard: true, accountLast4: '9012', merchant: 'Amazon',
      bank: 'ICICI Bank', date: '2026-12-01', time: '10:32', availableLimit: 123456,
    });
    ok(r.alertText.startsWith('Your ICICI Bank Credit Card XX9012 has been used for a transaction of ₹ 2,499.00'), r.alertText);
    ok(!/18002662|system-generated/.test(r.alertText), 'help line and disclaimer stripped');
    eq(toTx(r).account_id, 'amzcc', 'the ICICI credit card account');
  } },
  { name: 'SBI debit: plain non-MIME RFC 822 mail, hard-wrapped lines, alerts.sbi.co.in subdomain', fn: () => {
    const m = parseMime(SBI_PLAIN);
    eq([m.headers.from, m.html], ['"State Bank of India" <cbssbi.cas@alerts.sbi.co.in>', '']);
    ok(m.text.startsWith('Dear Customer,'), 'body is text/plain by default');
    const r = expectAlert(SBI_PLAIN, {
      amount: 1250, direction: 'debit', method: 'upi', accountLast4: '4321', merchant: 'Ramesh Kumar', ref: '633512345678',
      balance: 30000, bank: 'SBI', date: '2026-12-01', time: '14:05',
    });
    ok(!/forward this SMS|system generated/.test(r.alertText), r.alertText);
    eq(r.from, 'cbssbi.cas@alerts.sbi.co.in');
  } },
  { name: 'Axis credit: multipart/alternative, text stub → HTML label/value table is used', fn: () => {
    const r = expectAlert(AXIS_CREDIT, {
      amount: 2500, direction: 'credit', method: 'upi', accountLast4: '7788', merchant: 'John Doe', ref: '433512345699',
      balance: 52500, bank: 'Axis Bank', date: '2026-12-01', time: '09:15',
    });
    eq(r.alertText, 'Amount Credited: INR 2,500.00. Account Number: XX7788. Date & Time: 01-12-26, 09:15:22 IST. Transaction Info: UPI/P2A/433512345699/JOHN DOE. Available Balance: INR 52,500.00');
    eq(toTx(r).type, 'income');
  } },
  { name: 'Kotak NEFT credit (iso-8859-1 quoted-printable, no-break space) → salary-style credit', fn: () => {
    const r = expectAlert(KOTAK_NEFT, {
      amount: 75000, direction: 'credit', method: 'netbanking', accountLast4: '5566', merchant: 'Acme Technologies',
      ref: 'HDFCN52026120112345', balance: 125000, bank: 'Kotak Mahindra Bank', date: '2026-12-01', time: '11:02',
    });
    ok(!/never asks|fraudulent/i.test(r.alertText), r.alertText);
    eq(r.from, 'bankalerts@kotak.com', 'sender address is lowercased');
  } },
  { name: 'SBI Card spend → merchant, card digits, reference and available limit', fn: () => {
    const r = expectAlert(SBI_CARD, {
      amount: 1299, direction: 'debit', isCreditCard: true, accountLast4: '4455', merchant: 'Flipkart', ref: '7346123456',
      availableLimit: 48701, bank: 'SBI', date: '2026-12-01', time: '19:21',
    });
    eq(r.alertText, 'Rs.1,299.00 spent on your SBI Credit Card ending 4455 at FLIPKART on 01/12/26. Trxn. Ref No. 7346123456. Available credit limit is Rs.48,701.00.');
  } },
  { name: 'Amazon Pay ICICI card "payment received" → transfer into the card, never income', fn: () => {
    const r = expectAlert(AMAZON_PAY_CARD_PAYMENT, {
      amount: 14000, direction: 'credit', isCardBillPayment: true, isCreditCard: true, accountLast4: '1203', bank: 'ICICI Bank', date: '2026-12-01',
    });
    ok(!/amount due/i.test(r.alertText), `the due-amount line is not part of the alert: ${r.alertText}`);
    const t = toTx(r);
    eq([t.type, keyOf(t.category_id), t.to_account_id, t.account_id], ['transfer', 'cc_bill', 'amzcc', null]);
  } },
  { name: 'card bill paid from a bank account through Amazon Pay → Credit Card Bill transfer, never groceries', fn: () => {
    const r = expectAlert(CC_BILL_VIA_AMAZON_PAY, {
      amount: 14000, direction: 'debit', isCardBillPayment: true, isCard: false, accountLast4: '0917', ref: '433512345678', bank: 'ICICI Bank',
    });
    ok(!/shop on amazon|5% back|unsubscribe/i.test(r.alertText), `marketing kept out of the alert text: ${r.alertText}`);
    const t = toTx(r);
    eq([t.type, keyOf(t.category_id), t.account_id, t.merchant], ['transfer', 'cc_bill', 'icici', 'Amazon Pay']);
    ok(keyOf(t.category_id) !== 'groceries', 'never Amazon → groceries');
  } },
  { name: 'nested multipart/mixed → related → alternative: attachments and images ignored', fn: () => {
    const m = parseMime(NESTED);
    ok(m.text.startsWith('Dear Customer, Your A/C XXXXXXX4567'), `text: ${m.text.slice(0, 40)}`);
    ok(m.html.includes('UPI txn to BLINKIT'), 'html from the nested alternative part');
    ok(!/99,999/.test(m.text + m.html), 'the text attachment is not the body');
    expectAlert(NESTED, {
      amount: 650, direction: 'debit', method: 'upi', accountLast4: '4567', merchant: 'Blinkit', time: '13:45', balance: 23456.78,
      ref: '433512345693', bank: 'IDFC FIRST Bank', date: '2026-12-01',
    });
  } },
  { name: 'a transaction alert with a marketing footer is still an alert (footer never decides)', fn: () => {
    const body = htmlToText(parseMime(DEBIT_CARD_WITH_PROMO_FOOTER).html);
    eq(classifyEmail({ subject: 'Alert : Update on your HDFC Bank Debit Card', text: body }), 'alert');
    const r = expectAlert(DEBIT_CARD_WITH_PROMO_FOOTER, {
      amount: 500, direction: 'debit', method: 'card', isCard: true, isCreditCard: false, merchant: 'DMart', accountLast4: '1234', time: '18:42',
    });
    ok(!/pre-approved|cashback|unsubscribe|registered office/i.test(r.alertText), r.alertText);
    ok(!/amazon|swiggy|zomato/i.test(toTx(r).raw), 'brand names from the banner never reach categorisation');
  } },
  { name: 'raw bytes (Uint8Array / ArrayBuffer) parse the same as the decoded string', fn: () => {
    const bytes = new TextEncoder().encode(HDFC_UPI);
    const a = parseEmail(HDFC_UPI, RX);
    const b = parseEmail(bytes, RX);
    const c = parseEmail(bytes.buffer, RX);
    eq([b.ok, b.alertText, b.parsed.amount, b.subject], [true, a.alertText, 499, a.subject]);
    eq([c.ok, c.parsed.ref], [true, '433512345678']);
    // 8bit windows-1252 body given as bytes: decoded losslessly.
    const latin = new Uint8Array([...new TextEncoder().encode(eml(['From: alerts@hdfcbank.net', 'Subject: x', 'Content-Type: text/plain; charset=windows-1252', 'Content-Transfer-Encoding: 8bit', '', 'HDFC Bank'])), 0x92, 0x73]);
    eq(parseMime(latin).text, 'HDFC Bank’s');
  } },

  // ---------------------------------------------------------------- headers
  { name: 'RFC 2047 subjects: B / Q, utf-8 / iso-8859-1 / windows-1252, adjacent and split words, folding', fn: () => {
    const head = (subject) => parseMime(eml(['From: alerts@hdfcbank.net', `Subject: ${subject}`, '', 'x'])).headers.subject;
    eq(head('=?UTF-8?B?4p2XICBZb3UgaGF2ZSBkb25lIGEgVVBJIHR4bi4gQ2hlY2sgZGV0YWlscyE=?='), '❗ You have done a UPI txn. Check details!');
    eq(head('=?ISO-8859-1?Q?Caf=E9_payment_received?='), 'Café payment received');
    eq(head('=?windows-1252?Q?Rs.499_debited_=96_HDFC_Bank=92s_alert?='), 'Rs.499 debited – HDFC Bank’s alert');
    eq(head('=?utf-8?q?Rs=2E499?= =?utf-8?q?_debited?='), 'Rs.499 debited', 'whitespace between encoded words is dropped');
    eq(head('=?UTF-8?Q?=E2=82?= =?UTF-8?Q?=B9499_spent?='), '₹499 spent', 'a multi-byte char split across two words');
    eq(head('Alert: =?utf-8?b?4oK5NTAw?= debited from =?UTF-8?Q?A/c_XX1234?='), 'Alert: ₹500 debited from A/c XX1234');
    eq(head('INR 2,500.00 credited to\r\n your A/c no. XX7788'), 'INR 2,500.00 credited to your A/c no. XX7788', 'folded header');
    eq(head('=?UTF-8?B?bad base64?= ok'), '=?UTF-8?B?bad base64?= ok', 'a malformed word is left as is');
    const m = parseMime(eml(['FROM: =?UTF-8?Q?HDFC_Bank_InstaAlerts?= <alerts@hdfcbank.net>', 'Subject: hi', '', 'x']));
    eq(m.headers.from, 'HDFC Bank InstaAlerts <alerts@hdfcbank.net>', 'keys are lowercase, display names decoded');
    eq(senderAddress(m.headers.from), 'alerts@hdfcbank.net');
  } },
  { name: 'sender address / domain parsing ignores display names, comments and encoded tricks', fn: () => {
    eq(senderAddress('"HDFC Bank InstaAlerts" <alerts@hdfcbank.net>'), 'alerts@hdfcbank.net');
    eq(senderAddress('ALERTS@HDFCBANK.NET'), 'alerts@hdfcbank.net');
    eq(senderAddress('alerts@hdfcbank.net (HDFC Bank)'), 'alerts@hdfcbank.net');
    eq(senderAddress('"alerts@hdfcbank.net" <x@evil.example>'), 'x@evil.example', 'a quoted display name is never the address');
    eq(senderAddress('HDFC <alerts@hdfcbank.net> <x@evil.example>'), 'x@evil.example', 'the real angle-addr ends the mailbox');
    eq([senderAddress(''), senderAddress(null), senderAddress('HDFC Bank'), senderAddress(42)], [null, null, null, null]);
    eq([senderDomain('SBI <cbssbi.cas@alerts.sbi.co.in>'), senderDomain('no address here')], ['alerts.sbi.co.in', null]);
    // An RFC 2047 display name can't smuggle in an address: parseEmail reads the undecoded From header.
    const spoof = mail({ from: '=?UTF-8?Q?HDFC_=3Calerts=40hdfcbank.net=3E?= <x@evil.example>', subject: 'Alert', text: 'Rs.500.00 debited from A/c XX4521 to VPA swiggy@icici on 01-12-26. UPI Ref 433512345678.' });
    eq([parseEmail(spoof, RX).ok, parseEmail(spoof, RX).reason, parseEmail(spoof, RX).from], [false, 'not_bank_sender', 'x@evil.example']);
  } },

  // ---------------------------------------------------------------- senders
  { name: 'bank sender allow-list: exact domains and subdomains only, never lookalikes', fn: () => {
    for (const d of ['hdfcbank.net', 'hdfcbank.bank.in', 'icicibank.com', 'sbi.co.in', 'onlinesbi.sbi', 'sbicard.com', 'axisbank.com', 'kotak.com',
      'idfcfirstbank.com', 'yesbank.in', 'americanexpress.com', 'onecard.app', 'amazonpay.in', 'cred.club', 'fi.money', 'au.bank.in', 'ujjivansfb.in']) {
      ok(BANK_SENDER_DOMAINS.includes(d), `listed: ${d}`);
    }
    for (const f of ['alerts@hdfcbank.net', 'HDFC <InstaAlerts@HDFCBANK.NET>', 'cbssbi.cas@alerts.sbi.co.in', 'credit_cards@icicibank.com',
      'BankAlerts@kotak.com', 'x@mail.axisbank.com', 'alerts@newbank.bank.in']) ok(isBankSender(f), `bank: ${f}`);
    for (const f of ['alerts@hdfcbank.net.evil.com', 'alerts@myhdfcbank.net', 'alerts@hdfcbank-secure.com', 'alerts@hdfcbanknet.com', 'x@icicibank.co',
      'x@evilsbi.co.in', 'x@notsc.com', 'hdfcbank.net', 'HDFC Bank', '', null, 'friend@gmail.com']) ok(!isBankSender(f), `not a bank: ${f}`);
    const lookalike = parseEmail(HDFC_UPI.replace('From: "HDFC Bank InstaAlerts" <alerts@hdfcbank.net>', 'From: "HDFC Bank InstaAlerts" <alerts@hdfcbank.net.evil.com>'), RX);
    eq([lookalike.ok, lookalike.reason, lookalike.from], [false, 'not_bank_sender', 'alerts@hdfcbank.net.evil.com']);
    eq(parseEmail(mail({ from: 'Rahul <rahul@gmail.com>', subject: 'Paid you back', text: 'Sent Rs.500.00 to you via UPI on 01-12-26.' }), RX).reason, 'not_bank_sender');
  } },
  { name: 'amazon.in is accepted only for Amazon Pay emails', fn: () => {
    const order = mail({ from: 'Amazon.in <auto-confirm@amazon.in>', subject: 'Your Amazon.in order of boAt Airdopes 141 has shipped', text: 'Order total: Rs. 1,499.00 paid by HDFC Bank card ending 1234 on 01-12-2026.' });
    eq(parseEmail(order, RX).reason, 'not_bank_sender');
    const pay = mail({ from: 'Amazon Pay <no-reply@amazon.in>', subject: 'Payment successful', text: 'You paid ₹299.00 to Jio Prepaid using Amazon Pay UPI from HDFC Bank A/c XX4521 on 01-12-2026. UPI Ref No. 433512345611.' });
    const r = expectAlert(pay, { amount: 299, direction: 'debit', merchant: 'Jio', accountLast4: '4521', app: 'Amazon Pay', ref: '433512345611' });
    eq(toTx(r).account_id, 'hdfc');
  } },
  { name: 'bankSenderCode emits only DLT ids that sms-parser recognises', fn: () => {
    // No bank name in the text: the bank can only come from the sender id.
    const generic = 'Rs.500.00 debited from A/c XX1234 on 01-12-26 to VPA shop@ybl. UPI Ref 433512345678';
    for (const [domain, code] of Object.entries(BANK_SENDER_CODES)) {
      const p = parseSms(generic, { ...RX, sender: code });
      ok(p && p.bank, `${domain} → ${code} is not recognised by sms-parser`);
    }
    eq([bankSenderCode('alerts@hdfcbank.net'), bankSenderCode('x@icicibank.com'), bankSenderCode('cbssbi.cas@alerts.sbi.co.in'),
      bankSenderCode('x@sbicard.com'), bankSenderCode('x@axisbank.com'), bankSenderCode('x@kotak.com')],
    ['VM-HDFCBK', 'VM-ICICIT', 'VM-SBIINB', 'VM-SBICRD', 'VM-AXISBK', 'VM-KOTAKB']);
    eq([bankSenderCode('x@dbs.com'), bankSenderCode('x@cred.club'), bankSenderCode('x@gmail.com'), bankSenderCode(null)], [null, null, null, null]);
    const p = parseSms(generic, { ...RX, sender: bankSenderCode('x@kotak.bank.in') });
    eq(p.bank, 'Kotak Mahindra Bank');
  } },

  // ---------------------------------------------------------------- ignored emails
  { name: 'ignored with the right reason: otp, statement, promo, reminder, request', fn: () => {
    const cases = [
      ['otp', mail({ subject: 'OTP for your transaction', text: '123456 is your One Time Password for a transaction of Rs. 999.00 at AMAZON. Do not share it with anyone.' })],
      ['otp', mail({ subject: 'Transaction verification', text: 'Use 482913 as your verification code to complete your transaction of INR 5,000.00 at FLIPKART on your HDFC Bank Credit Card ending 1234.' })],
      ['statement', mail({ from: 'HDFC Bank <emailstatements.cards@hdfcbank.net>', subject: 'Your HDFC Bank Credit Card Statement for November 2026',
        text: 'Dear Customer, your credit card statement for the period 01-Nov-2026 to 30-Nov-2026 is attached. Total amount due: Rs. 23,450.00. Minimum amount due: Rs. 1,200.00. Payment due date: 22-Dec-2026.' })],
      ['statement', mail({ from: 'SBI <cbssbi.cas@alerts.sbi.co.in>', subject: 'Account update', text: 'Dear Customer, your e-statement for A/c XXXXX4321 for November 2026 is ready. Closing balance Rs. 30,000.00.' })],
      ['promo', mail({ from: 'Axis Bank <offers@axisbank.com>', subject: 'Exclusive offers for you, Rahul!',
        html: '<p>Get up to 10% cashback on Flipkart with your Axis Bank Credit Card.</p><p>Apply now for a pre-approved personal loan of up to Rs 5,00,000.</p><p><a href="#">Unsubscribe</a></p>' })],
      ['reminder', mail({ from: 'ICICI Bank <credit_cards@icicibank.com>', subject: 'Payment reminder for your ICICI Bank Credit Card',
        text: 'Your ICICI Bank Credit Card XX9012 bill of INR 8,240.00 is due on 05-Dec-2026. Minimum amount due is INR 412.00. Please pay by the due date to avoid late payment charges.' })],
      ['reminder', mail({ subject: 'Upcoming AutoPay debit', text: 'Rs 649.00 will be debited from your HDFC Bank A/c XX4521 on 05-12-2026 towards NETFLIX UPI AutoPay.' })],
      ['request', mail({ subject: 'UPI collect request from RAHUL SHARMA', text: 'RAHUL SHARMA (rahul.sharma@okaxis) has requested Rs.300.00 from you. Approve the request in your UPI app to pay.' })],
      ['request', mail({ subject: 'UPI AutoPay mandate created', text: 'Your UPI AutoPay mandate for NETFLIX of Rs.649.00 has been successfully created on your HDFC Bank A/c XX4521. The amount will be debited on the 5th of every month.' })],
      ['request', mail({ subject: 'Important update on your account', text: 'Dear Customer, your e-mandate for SIP of Rs.5,000.00 with ICICI Prudential Mutual Fund has been successfully registered on A/c XX4521.' })],
    ];
    for (const [reason, raw] of cases) {
      const r = parseEmail(raw, RX);
      eq([r.ok, r.reason], [false, reason], r.subject);
      ok(r.from && typeof r.subject === 'string', 'from / subject reported');
    }
    eq(parseEmail(mail({ subject: 'Login alert', text: 'You logged in to HDFC Bank NetBanking on 01-12-2026 at 10:32 from Chrome on Windows.' }), RX).reason, 'no_transaction');
  } },
  { name: 'classifyEmail decides on the main sentence; extractAlertText strips greetings, URLs and footers', fn: () => {
    eq(classifyEmail({ subject: 'Alert', text: 'Rs.500.00 debited from A/c XX4521 on 01-12-26 to VPA swiggy@icici. UPI Ref 433512345678.\nExplore exclusive offers! Unsubscribe.' }), 'alert');
    eq(classifyEmail({ subject: 'Big Billion Days', text: 'Exclusive deals on HDFC Bank cards. Shop now! To unsubscribe click here.' }), 'promo');
    eq(classifyEmail({ subject: 'Your OTP', text: 'Never share your OTP.' }), 'otp');
    eq(classifyEmail({ subject: '', text: '' }), null);
    eq(classifyEmail({ subject: 'Welcome to HDFC Bank', text: 'Your debit card has been dispatched.' }), null);
    const text = [
      'Dear Customer,',
      'Greetings from HDFC Bank!',
      'Rs.1,000.00 has been debited from your account XX4521 on 01-12-26 towards ELECTRICITY BILL via BillDesk. View details at https://hdfcbank.com/txn?id=1 or write to support@hdfcbank.net.',
      'Available balance: Rs.9,000.00.',
      'This is a system generated email. Please do not reply.',
    ].join('\n');
    eq(extractAlertText({ subject: 'Alert', text }), 'Rs.1,000.00 has been debited from your account XX4521 on 01-12-26 towards ELECTRICITY BILL via BillDesk. Available balance: Rs.9,000.00.');
    // Subject carries the amount, the body sentence doesn't.
    const a = extractAlertText({ subject: 'Rs.499.00 debited from your A/c XX4521', text: 'Dear Customer,\nA debit transaction has occurred on your account XX4521 at SWIGGY on 01-12-26.\nRegards' });
    eq(a, 'Rs.499.00 debited from your A/c XX4521. A debit transaction has occurred on your account XX4521 at SWIGGY on 01-12-26.');
    const p = parseSms(a, RX);
    eq([p.amount, p.merchant, p.accountLast4], [499, 'Swiggy', '4521']);
    eq(extractAlertText({ subject: 'Welcome', text: 'Thanks for opening an account with us.' }), '');
    const long = extractAlertText({ subject: '', text: `${'Lorem ipsum dolor sit amet '.repeat(60)}Rs.750.00 debited from A/c XX4521 at ZOMATO on 01-12-26 ${'and more words '.repeat(60)}` });
    ok(long.length <= 600 && long.includes('Rs.750.00 debited from A/c XX4521 at ZOMATO'), `window around the amount (${long.length})`);
  } },

  // ---------------------------------------------------------------- robustness
  { name: 'garbage, empty and huge input → ok:false, never throws, finishes fast', fn: () => {
    const t0 = Date.now();
    const junk = [undefined, null, '', '   ', 42, {}, [], true, '\u0000\u0001\u0002\u0003', 'hello there', 'From:', '\r\n\r\n\r\n',
      new Uint8Array([0xff, 0xfe, 0x00, 0x01, 0x80, 0x81]), 'x'.repeat(2000000), `From: alerts@hdfcbank.net\r\nSubject: x\r\n\r\n${'a'.repeat(1500000)}`,
      `From: alerts@hdfcbank.net\r\nSubject: x\r\nContent-Type: text/html\r\n\r\n${'<'.repeat(600000)}`,
      `From: alerts@hdfcbank.net\r\nSubject: x\r\nContent-Type: text/html\r\n\r\n${'<script'.repeat(100000)}`,
      `From: alerts@hdfcbank.net\r\nSubject: x\r\nContent-Type: text/html\r\n\r\n${'<head>'.repeat(100000)}<body>Hello`,
      `From: alerts@hdfcbank.net\r\nSubject: ${'=?utf-8?q?'.repeat(50000)}\r\n\r\nx`,
      `From: alerts@hdfcbank.net\r\nSubject: x\r\nContent-Type: text/plain\r\n\r\n${'1,'.repeat(400000)}`,
      `From: ${'"'.repeat(20000)}\r\nSubject: x\r\n\r\nx`, `From: ${'<'.repeat(20000)}@hdfcbank.net\r\n\r\nx`,
      `${'Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n'.repeat(400)}x`,
      `From: alerts@hdfcbank.net\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Transfer-Encoding: base64\r\n\r\n${'@@@@'.repeat(100000)}`,
      `From: alerts@hdfcbank.net\r\nContent-Type: text/plain; charset=x-unknown\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${'=ZZ=4'.repeat(100000)}`,
    ];
    for (const raw of junk) {
      const r = parseEmail(raw, RX);
      eq(r.ok, false, `ok for ${typeof raw === 'string' ? JSON.stringify(raw.slice(0, 30)) : String(raw)}`);
      ok(typeof r.reason === 'string', 'a reason is given');
    }
    eq(parseEmail(null).reason, 'unreadable');
    eq(parseEmail('').reason, 'unreadable');
    eq(parseEmail('Just a pasted alert: Rs.500 debited from A/c XX1234').reason, 'unreadable', 'no headers: not an email');
    const buried = parseEmail(`From: alerts@hdfcbank.net\r\nSubject: x\r\nContent-Type: text/html\r\n\r\n${'<head>'.repeat(100000)}<body>Rs.5.00 debited from A/c XX4521 to VPA tea@ybl on 01-12-26`, RX);
    eq([buried.ok, buried.parsed && buried.parsed.amount], [true, 5], 'an alert after 600 KB of broken markup is still found');
    for (const f of [parseMime, htmlToText, senderAddress, senderDomain, isBankSender, bankSenderCode, gmailForwardingConfirmation, emailTokenFromRecipient, fingerprintForDedupe]) {
      for (const v of [undefined, null, 0, {}, [], 'x'.repeat(300000), Symbol.iterator]) {
        try { f(v); } catch (e) { throw new Error(`${f.name}(${typeof v}) threw ${e.message}`); }
      }
    }
    for (const v of [undefined, null, {}, { subject: 1, text: {} }]) { classifyEmail(v); extractAlertText(v); }
    eq(parseMime(42), { headers: {}, text: '', html: '' });
    ok(Date.now() - t0 < 8000, `took ${Date.now() - t0} ms`);
  } },
  { name: 'parseMime: bare (non-MIME) text, mislabelled charsets, unterminated parts and quoted boundaries', fn: () => {
    eq(parseMime('Rs.500 debited from A/c XX1234 on 01-12-26'), { headers: {}, text: 'Rs.500 debited from A/c XX1234 on 01-12-26', html: '' });
    eq(parseMime('<html><body><p>Hi</p></body></html>').html, '<html><body><p>Hi</p></body></html>');
    const labelled = (cs, body, cte = '8bit') => parseMime(eml(['From: a@hdfcbank.net', `Content-Type: text/plain; charset=${cs}`, `Content-Transfer-Encoding: ${cte}`, '', body])).text;
    eq(labelled('utf-8', '\u00e2\u0082\u00b9500 debited'), '₹500 debited', 'UTF-8 bytes read as latin-1 are repaired');
    eq(labelled('"us-ascii"', 'Rs=2E500 debited', 'quoted-printable'), 'Rs.500 debited');
    eq(labelled('windows-1252', 'caf=E9 =80', 'quoted-printable'), 'café €');
    eq(labelled('x-made-up', '=E2=82=B9 9', 'Quoted-Printable'), '₹ 9', 'unknown charset → utf-8');
    eq(labelled('utf-8', 'Rs.=A0500 debited', 'quoted-printable'), 'Rs.\u00a0500 debited', 'bytes with no UTF-8 sequence → windows-1252');
    const truncated = eml(['From: a@hdfcbank.net', 'Content-Type: multipart/alternative; boundary="=_b 1"', '', '--=_b 1', 'Content-Type: text/plain', '', 'Rs.12 debited (truncated mail)']);
    eq(parseMime(truncated).text, 'Rs.12 debited (truncated mail)');
    const noBoundary = eml(['From: a@hdfcbank.net', 'Content-Type: multipart/alternative', '', '--xyz', 'Content-Type: text/plain', '', 'guessed boundary', '--xyz--']);
    eq(parseMime(noBoundary).text, 'guessed boundary');
  } },
  { name: 'htmlToText: structure, entities, tables and hidden content', fn: () => {
    const html = '<!DOCTYPE html><html><head><title>Alert</title><style>.x{color:red}</style><script>var a="Rs.1";</script></head>' +
      '<body><!-- tracking --><div>Dear&nbsp;Customer,</div><p>Paid &#8377;&nbsp;1,250.00 &amp; &#x20B9;5 &rupee;9 &mdash; ' +
      'it&rsquo;s &lsquo;done&rsquo; &ndash; &bull; &quot;ok&quot; &#39;x&#39; &lt;b&gt; &#150;</p><table><tr><th>Amount</th><td>Rs.&nbsp;500</td></tr>' +
      '<tr><td>Merchant:</td><td>DMART</td></tr><tr><td>₹</td><td>9</td></tr><tr><td>a</td><td>b</td><td>c</td></tr></table>' +
      '<ul><li>one</li><li>two</li></ul>Line<br>break<span>joined</span>text <img src="r.png" alt="Rs."> 7<![if !mso]>x<![endif]>' +
      '<p>a &lt; b and c > d</p><noscript>hidden</noscript></body></html>';
    eq(htmlToText(html).split('\n'), [
      'Dear Customer,', 'Paid ₹ 1,250.00 & ₹5 ₹9 — it’s ‘done’ – • "ok" \'x\' <b> –', 'Amount: Rs. 500', 'Merchant: DMART', '₹ 9', 'a b c',
      'one', 'two', 'Line', 'breakjoinedtext Rs. 7x', 'a < b and c > d',
    ]);
    eq([htmlToText(''), htmlToText(null), htmlToText('<p>&unknown; &amp</p>')], ['', '', '&unknown; &']);
  } },

  // ---------------------------------------------------------------- helpers
  { name: 'Gmail forwarding confirmation → code + verification link (never the cancel link)', fn: () => {
    eq(gmailForwardingConfirmation(GMAIL_CONFIRMATION), { code: '123456789', url: 'https://mail-settings.google.com/mail/vf-%5BANGjdJ_l3k9x2PqR7wZt%5D-Yh5Tq0xLm2Nc8Vb4Kd1Rf6' });
    eq(parseEmail(GMAIL_CONFIRMATION, RX).reason, 'not_bank_sender', 'never a transaction');
    const fake = GMAIL_CONFIRMATION.replace('From: Gmail Team <forwarding-noreply@google.com>', 'From: Gmail Team <forwarding-noreply@google.com.evil.example>');
    eq(gmailForwardingConfirmation(fake), null, 'only Google’s own sender counts');
    const phish = GMAIL_CONFIRMATION.replace(/https:\/\/mail-settings\.google\.com\/mail\/vf-/g, 'https://mail-settings.google.com.evil.example/mail/vf-');
    eq(gmailForwardingConfirmation(phish), { code: '123456789', url: null }, 'a link to any other host is dropped');
    const html = eml(['From: forwarding-noreply@google.com', 'Subject: (#555123456) Gmail Forwarding Confirmation - Receive Mail from me@gmail.com', 'Content-Type: text/html; charset=UTF-8', '',
      '<p>Confirmation code: 555123456</p><p><a href="https://mail.google.com/mail/vf-%5BAB%5D-xy?a=1&amp;b=2">https://mail.google.com/mail/vf-%5BAB%5D-xy?a=1&amp;b=2</a></p>']);
    eq(gmailForwardingConfirmation(html), { code: '555123456', url: 'https://mail.google.com/mail/vf-%5BAB%5D-xy?a=1&b=2' });
    eq([gmailForwardingConfirmation(HDFC_UPI), gmailForwardingConfirmation(''), gmailForwardingConfirmation(null)], [null, null, null]);
  } },
  { name: 'recipient token extraction: header styles, lists, plus-addressing, case and bad local parts', fn: () => {
    eq(emailTokenFromRecipient(`"Me" <u-${TOKEN}@example.com>`), TOKEN);
    eq(emailTokenFromRecipient(`U-${TOKEN.toUpperCase()}@EXAMPLE.COM`), TOKEN, 'case-insensitive, lowercase result');
    eq(emailTokenFromRecipient(`me@gmail.com, "Artha" <u-${TOKEN}+hdfc@example.com>`), TOKEN, 'list + plus-addressing');
    eq(emailTokenFromRecipient([`friend@x.com`, `u-${TOKEN}@example.com`]), TOKEN, 'array of recipients');
    eq(emailTokenFromRecipient(`u-${'a'.repeat(16)}@example.com`), 'a'.repeat(16));
    eq(emailTokenFromRecipient(`u-${'b'.repeat(64)}@example.com`), 'b'.repeat(64));
    for (const bad of [`u-${'a'.repeat(15)}@example.com`, `u-${'a'.repeat(65)}@example.com`, `u-${TOKEN.slice(0, 20)}_x@example.com`, `xu-${TOKEN}@example.com`,
      `user-u-${TOKEN}@example.com`, `u_${TOKEN}@example.com`, `u-${TOKEN}`, `"u-${TOKEN}@example.com" <me@gmail.com>`, `me@gmail.com (u-${TOKEN}@example.com)`,
      `u-${TOKEN}.x@example.com`, '', null, 'undisclosed-recipients:;']) {
      eq(emailTokenFromRecipient(bad), null, `no token in ${bad}`);
    }
    eq(emailTokenFromRecipient(`u-${TOKEN}@example.com`, { domain: 'example.com' }), TOKEN);
    eq(emailTokenFromRecipient(`u-${TOKEN}@other.example`, { domain: 'example.com' }), null, 'other domains refused when a domain is given');
  } },
  { name: 'fingerprints spot the same payment arriving by SMS and by email', fn: () => {
    const email = parseEmail(HDFC_UPI, RX).parsed;
    const sms = parseSms('Sent Rs.499.00 From HDFC Bank A/C *4521 To SWIGGY On 01/12/26 Ref 433512345678 Not You? Call 18002586161/SMS BLOCK UPI to 7308080808', { receivedAt: Date.UTC(2026, 11, 1, 5, 2), timeZone: 'Asia/Kolkata' });
    eq(fingerprintForDedupe(email), { amount: 499, last4: '4521', date: '2026-12-01', time: '10:32', direction: 'debit' });
    eq(fingerprintForDedupe({ amount: '1,250', accountLast4: 'XX917', date: '2026-12-01', time: '9:05', direction: 'credit' }), { amount: null, last4: '917', date: '2026-12-01', time: '09:05', direction: 'credit' });
    eq(fingerprintForDedupe(null), { amount: null, last4: null, date: null, time: null, direction: null });
    ok(fingerprintsMatch(email, sms), 'same payment');
    ok(fingerprintsMatch({ amount: 499, last4: '917', date: '2026-12-01', time: null, direction: 'debit' }, { amount: 499, last4: '0917', date: '2026-12-01', time: '23:10', direction: 'debit' }), 'short masks and a missing time');
    ok(!fingerprintsMatch(email, { ...sms, amount: 500 }), 'different amount');
    ok(!fingerprintsMatch(email, { ...sms, direction: 'credit' }), 'different direction');
    ok(!fingerprintsMatch(email, { ...sms, accountLast4: '9999' }), 'different account');
    ok(!fingerprintsMatch(email, { ...sms, time: '18:30' }), 'hours apart');
    ok(!fingerprintsMatch(null, email), 'nothing to compare');
  } },

  // ---------------------------------------------------------------- Cloudflare Email Worker
  { name: 'worker: tokenFrom matches emailTokenFromRecipient; ingest URL gets ?source=email', fn: () => {
    for (const to of [ADDRESS, `U-${TOKEN.toUpperCase()}@Example.com`, `"Me" <u-${TOKEN}+x@example.com>`, `a@b.com, ${ADDRESS}`, `"${ADDRESS}" <me@gmail.com>`,
      `u-${'a'.repeat(15)}@example.com`, `xu-${TOKEN}@example.com`, '', null]) {
      eq(tokenFrom(to), emailTokenFromRecipient(to), String(to));
    }
    eq(ingestUrl('https://artha.example.app/api/ingest'), 'https://artha.example.app/api/ingest?source=email');
    eq(ingestUrl('https://artha.example.app/api/ingest?source=email'), 'https://artha.example.app/api/ingest?source=email');
    eq([ingestUrl(''), ingestUrl('not a url'), ingestUrl('ftp://x.example/api')], [null, null, null]);
  } },
  { name: 'worker: rejects oversized mail and unknown recipients without calling Artha', fn: async () => {
    const big = mockMessage({ rawSize: 1048577 });
    const r1 = await runWorker(big, WORKER_ENV, [200]);
    eq([r1.calls.length, big.rejected, r1.error], [0, 'Message too large for Artha email capture', null]);
    const stranger = mockMessage({ to: 'postmaster@example.com' });
    const r2 = await runWorker(stranger, WORKER_ENV, [200]);
    eq([r2.calls.length, stranger.rejected], [0, 'No such Artha address']);
    const r3 = await runWorker(mockMessage(), { ARTHA_INGEST_URL: '' }, [200]);
    ok(r3.error && r3.calls.length === 0 && r3.logs.length === 1 && /not configured/.test(r3.logs[0]), 'missing config: logged, temporary failure');
  } },
  { name: 'worker: POSTs the raw MIME with the secret headers; retries once on 5xx and network errors', fn: async () => {
    const msg = mockMessage();
    const r = await runWorker(msg, WORKER_ENV, [503, 200]);
    eq([r.calls.length, r.error, msg.rejected], [2, null, null]);
    const { url, init } = r.calls[1];
    eq(url, 'https://artha.example.app/api/ingest?source=email');
    eq([init.method, init.headers['content-type'], init.headers['x-artha-format'], init.headers['x-artha-email-secret'], init.headers['x-artha-recipient'], init.headers['x-artha-envelope-from']],
      ['POST', 'text/plain; charset=utf-8', 'rfc822', 's3cr3t-shared', ADDRESS, 'me@gmail.com']);
    eq(init.body, HDFC_UPI, 'the exact raw message');
    ok(parseEmail(init.body, RX).ok, 'and Artha can parse it');
    ok(r.logs.every((l) => !l.includes('433512345678') && !l.includes('Dear Customer')), 'the body is never logged');
    const down = await runWorker(mockMessage(), WORKER_ENV, [new Error('connect ECONNREFUSED')]);
    ok(down.error && down.calls.length === 2, 'network error: one retry, then a temporary failure');
    const failing = await runWorker(mockMessage(), WORKER_ENV, [500]);
    ok(failing.error && failing.calls.length === 2, '5xx twice: temporary failure');
  } },
  { name: 'worker: 401/403 logs a one-line config error (no retry); 404 bounces a rotated address', fn: async () => {
    const r = await runWorker(mockMessage(), WORKER_ENV, [401]);
    eq(r.calls.length, 1, 'no retry on 401');
    ok(r.error, 'temporary failure, so the mail arrives once the secret is fixed');
    eq(r.logs.length, 1);
    ok(/EMAIL_INGEST_SECRET/.test(r.logs[0]) && !r.logs[0].includes('\n'), r.logs[0]);
    const gone = mockMessage();
    const r404 = await runWorker(gone, WORKER_ENV, [404]);
    eq([r404.calls.length, gone.rejected, r404.error], [1, 'This Artha address is not active', null]);
    const fine = mockMessage();
    const r200 = await runWorker(fine, WORKER_ENV, [200]);
    eq([r200.calls.length, fine.rejected, r200.error, r200.logs.length], [1, null, null, 0]);
  } },
];

export default { name: 'email-capture', tests };
