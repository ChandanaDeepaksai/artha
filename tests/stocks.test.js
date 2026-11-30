// Stocks: holdings files (CSV + Excel), broker API normalisers, live prices and valuation.
import { eq, ok, near } from './assert.js';
import {
  toNumber, cleanSymbol, parseHoldingsRows, parseHoldingsSheets, mergeHoldings, valueHoldings, portfolioSummary, quoteSymbol, BROKERS, brokerById,
} from '../public/js/core/holdings.js';
import { readXlsx, isZip, parseSheet, parseSharedStrings, xmlText } from '../public/js/core/xlsx.js';
import { parseCSV } from '../public/js/core/csv.js';
import {
  normalizeKite, normalizeUpstox, normalizeFyers, normalizeAngel, normalizeDhan, normalizeGroww, sha256, enabledBrokers,
} from '../api/broker.js';
import { parseChart, parseAmfi } from '../api/quotes.js';
import { authError } from '../public/js/core/auth-errors.js';
import { DEMO_HOLDINGS, generateDemo } from '../public/js/core/demo-data.js';

// Minimal workbook with an "Equity" sheet (Zerodha Console layout: preamble rows, header on row 23,
// pledged quantity, rich-text + inline strings) and a "Combined" sheet with Instrument Type.
const XLSX_B64 = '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';
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

const KITE_CSV = [
  'Instrument,Qty.,Avg. cost,LTP,Invested,Cur. val,P&L,Net chg.,Day chg.',
  'RELIANCE,10,1210.50,1382.60,12105.00,13826.00,1721.00,14.22%,-0.97%',
  'NIFTYBEES,"1,000",240,273.41,240000,273410,33410,13.92%,0.48%',
  'IDEA-BE,50,12.3,8.1,615,405,-210,-34.15%,1.25%',
  'Total,,,,252720.00,287641.00,34921.00,,',
].join('\n');

const GROWW_ROWS = [
  ['Name', 'Aarav Sharma'], ['Unique Client Code', '1234567'], [], ['Holdings statement for stocks as on 28-11-2026'], [], ['Summary'],
  ['Invested Value', '52100'], ['Closing Value', '60312'], ['Unrealised P&L', '8212'], [],
  ['Stock Name', 'ISIN', 'Quantity', 'Average buy price', 'Buy value', 'Closing price', 'Closing value', 'Unrealised P&L'],
  ['Infosys Ltd', 'INE009A01021', '20', '1,420.00', '28,400.00', '1,610.00', '32,200.00', '3,800.00'],
  ['ITC Ltd', 'INE154A01025', '60', '395', '23700', '405', '24300', '600'],
].map((r) => r.map(String));

const tests = [
  { name: 'toNumber understands ₹, commas, %, brackets and dashes', fn() {
    eq(toNumber('₹1,23,456.70'), 123456.7); eq(toNumber('(1,200)'), -1200); eq(toNumber('-12.5%'), -12.5); eq(toNumber('−3'), -3);
    ok(Number.isNaN(toNumber('--'))); ok(Number.isNaN(toNumber('abc'))); eq(toNumber(42), 42);
  } },
  { name: 'cleanSymbol strips exchange prefixes and series suffixes', fn() {
    eq(cleanSymbol('NSE:RELIANCE-EQ'), 'RELIANCE'); eq(cleanSymbol(' idea-be '), 'IDEA'); eq(cleanSymbol('M&M'), 'M&M'); eq(cleanSymbol('500325'), '500325');
    eq(cleanSymbol('Parag Parikh Flexi Cap Fund Direct Growth Plan'), '');
  } },
  { name: 'Zerodha Kite CSV → holdings (totals skipped, day change → previous close)', fn() {
    const r = parseHoldingsRows(parseCSV(KITE_CSV));
    eq(r.holdings.length, 3); eq(r.skipped, 1);
    const rel = r.holdings.find((h) => h.symbol === 'RELIANCE');
    eq([rel.qty, rel.avg, rel.ltp, rel.exchange, rel.kind], [10, 1210.5, 1382.6, 'NSE', 'equity']);
    near(rel.prev, 1382.6 / (1 - 0.0097), 0.01, 'previous close from Day chg.');
    const etf = r.holdings.find((h) => h.symbol === 'NIFTYBEES');
    eq([etf.qty, etf.kind], [1000, 'etf']);
    eq(r.holdings.find((h) => h.symbol === 'IDEA').qty, 50);
  } },
  { name: 'Groww holdings statement → ISIN-keyed holdings with names (preamble skipped)', fn() {
    const r = parseHoldingsRows(GROWW_ROWS);
    eq(r.holdings.length, 2);
    const infy = r.holdings[0];
    eq([infy.symbol, infy.isin, infy.name, infy.qty, infy.avg, infy.ltp], [null, 'INE009A01021', 'Infosys Ltd', 20, 1420, 1610]);
    eq(quoteSymbol(infy), null);
  } },
  { name: 'Tickers in a "Scrip Name" column are recognised; company names stay names', fn() {
    const r = parseHoldingsRows([['Scrip Name', 'ISIN', 'Quantity', 'Avg Price'], ['INFY', 'INE009A01021', '10', '1500'], ['Tata Power Company Ltd', 'INE245A01021', '5', '300']]);
    eq([r.holdings[0].symbol, r.holdings[0].name, r.holdings[0].isin], ['INFY', null, 'INE009A01021']);
    eq([r.holdings[1].symbol, r.holdings[1].name], [null, 'Tata Power Company Ltd']);
  } },
  { name: 'Holdings combine across brokers once an ISIN resolves to the same ticker', fn() {
    const s = portfolioSummary({
      zerodha: { holdings: [{ symbol: 'INFY', exchange: 'NSE', qty: 10, avg: 1400, ltp: 1600 }] },
      groww: { holdings: [{ symbol: null, isin: 'INE009A01021', name: 'Infosys Ltd', exchange: 'NSE', qty: 5, avg: 1500, ltp: 1600 }] },
    }, {}, { INE009A01021: 'INFY.NS' });
    eq(s.combined.length, 1); eq(s.combined[0].qty, 15); eq(s.combined[0].brokers, ['zerodha', 'groww']);
  } },
  { name: 'Duplicate rows merge with a quantity-weighted average price', fn() {
    const m = mergeHoldings([{ symbol: 'TCS', exchange: 'NSE', qty: 10, avg: 3000 }, { symbol: 'TCS', exchange: 'NSE', qty: 30, avg: 3400 }, { symbol: 'TCS', exchange: 'BSE', qty: 1, avg: 1 }]);
    eq(m.length, 2); eq(m[0].qty, 40); eq(m[0].avg, 3300);
  } },
  { name: 'Excel reader: shared, rich-text and inline strings, numbers, sheet names', async fn() {
    const buf = bytes(XLSX_B64);
    ok(isZip(buf), 'zip signature');
    const sheets = await readXlsx(buf.buffer);
    eq(sheets.map((s) => s.name), ['Equity', 'Combined']);
    const eqRows = sheets[0].rows;
    eq(eqRows[0], ['', 'Client ID', 'AB1234']);
    const header = eqRows.find((r) => r.includes('Symbol'));
    eq(header.slice(1, 4), ['Symbol', 'ISIN', 'Sector']);
    const rel = eqRows.find((r) => r[1] === 'RELIANCE');
    eq([rel[3], rel[4], rel[5]], ['Energy', '10', '2']);
    eq(eqRows.find((r) => r[1] === 'TCS')[2], 'INE467B01029');
  } },
  { name: 'Zerodha Console workbook: pledged shares counted, Combined sheet preferred, fund rows kept as funds', async fn() {
    const sheets = await readXlsx(bytes(XLSX_B64).buffer);
    const equity = parseHoldingsRows(sheets[0].rows).holdings;
    eq(equity.find((h) => h.symbol === 'RELIANCE').qty, 12, 'available 10 + pledged 2');
    eq(equity.find((h) => h.symbol === 'TCS').ltp, null);
    const all = parseHoldingsSheets(sheets).holdings;
    eq(all.length, 2, 'only the Combined sheet is used');
    const fund = all.find((h) => h.kind === 'mf');
    eq([fund.symbol, fund.isin, fund.name, fund.qty], [null, 'INF879O01027', 'Parag Parikh Flexi Cap Fund - Direct Plan', 150.5]);
    eq(all.find((h) => h.symbol === 'RELIANCE').prev, 1396.2);
  } },
  { name: 'XML helpers decode entities and sheets without r attributes', fn() {
    eq(xmlText('M&amp;M &lt;3 &#8377; &#x20B9;'), 'M&M <3 ₹ ₹');
    eq(parseSharedStrings('<sst><si><t>a</t></si><si><r><t>b</t></r><r><t xml:space="preserve"> c</t></r></si></sst>'), ['a', 'b c']);
    eq(parseSheet('<row><c t="s"><v>1</v></c><c><v>5</v></c></row>', ['x', 'y']), [['y', '5']]);
  } },
  { name: 'Valuation: live quote → saved price → average; ISINs resolve to tickers', fn() {
    const holdings = [
      { symbol: 'RELIANCE', exchange: 'NSE', qty: 10, avg: 1200, ltp: 1300, prev: 1290 },
      { symbol: null, isin: 'INE009A01021', name: 'Infosys Ltd', exchange: 'NSE', qty: 5, avg: 1400, ltp: 1500, prev: null },
      { symbol: 'XYZ', exchange: 'NSE', qty: 2, avg: 100, ltp: null, prev: null },
    ];
    const v = valueHoldings(holdings, { 'RELIANCE.NS': { price: 1400, prevClose: 1350 }, 'INFY.NS': { price: 1600, prevClose: 1580, name: 'Infosys Limited' } }, { INE009A01021: 'INFY.NS' });
    eq([v[0].ltp, v[0].value, v[0].pnl, v[0].day, v[0].live], [1400, 14000, 2000, 500, true]);
    eq([v[1].quoteSymbol, v[1].ltp, v[1].value], ['INFY.NS', 1600, 8000]);
    eq([v[2].ltp, v[2].value, v[2].pnl, v[2].live], [100, 200, 0, false]);
  } },
  { name: 'Portfolio summary combines the same stock across brokers', fn() {
    const s = portfolioSummary({
      zerodha: { holdings: [{ symbol: 'TCS', exchange: 'NSE', qty: 10, avg: 3000, ltp: 3500 }] },
      groww: { holdings: [{ symbol: 'TCS', exchange: 'NSE', qty: 10, avg: 4000, ltp: 3500 }, { symbol: 'ITC', exchange: 'NSE', qty: 100, avg: 400, ltp: 450 }] },
    });
    eq([s.value, s.invested, s.pnl], [115000, 110000, 5000]);
    eq(s.combined.length, 2); eq(s.rows.length, 3);
    const tcs = s.combined.find((r) => r.symbol === 'TCS');
    eq([tcs.qty, tcs.avg, tcs.brokers], [20, 3500, ['zerodha', 'groww']]);
    near(tcs.weight, 70000 / 115000, 1e-9);
    eq(s.byBroker.map((b) => b.id), ['groww', 'zerodha']);
  } },
  { name: 'Broker catalogue: every broker has a name, colour and download instructions', fn() {
    ok(BROKERS.length >= 12);
    for (const b of BROKERS) ok(b.id && b.name && /^#[0-9A-F]{6}$/i.test(b.color) && b.file.length > 20, b.id);
    eq(brokerById('dhan').token.clientId, true); eq(brokerById('nope').name, 'nope');
  } },
  { name: 'Kite / Upstox API holdings normalise (T1 shares included, funds kept by ISIN)', fn() {
    const k = normalizeKite([{ tradingsymbol: 'INFY', exchange: 'NSE', isin: 'INE009A01021', quantity: 10, t1_quantity: 2, average_price: 1400, last_price: 1600, close_price: 1590 }],
      [{ tradingsymbol: 'INF879O01027', fund: 'Parag Parikh Flexi Cap', quantity: 12.5, average_price: 70, last_price: 95.8 }]);
    eq(k[0], { symbol: 'INFY', exchange: 'NSE', isin: 'INE009A01021', name: null, qty: 12, avg: 1400, ltp: 1600, prev: 1590, kind: 'equity' });
    eq([k[1].symbol, k[1].isin, k[1].kind, k[1].qty], [null, 'INF879O01027', 'mf', 12.5]);
    const u = normalizeUpstox([{ trading_symbol: 'GOLDBEES', exchange: 'NSE', isin: 'INF204KB17I5', company_name: 'Nippon Gold ETF', quantity: 30, t1_quantity: 0, average_price: 60, last_price: 75, close_price: 74 }]);
    eq([u[0].symbol, u[0].kind, u[0].name, u[0].qty], ['GOLDBEES', 'etf', 'Nippon Gold ETF', 30]);
  } },
  { name: 'Fyers / Angel One / Dhan / Groww API holdings normalise', fn() {
    const f = normalizeFyers([{ symbol: 'NSE:IDEA-EQ', isin: 'INE669E01016', quantity: 100, remainingQuantity: 100, qty_t1: 5, costPrice: 10, ltp: 8, holdingType: 'HLD' }]);
    eq([f[0].symbol, f[0].qty, f[0].avg, f[0].ltp], ['IDEA', 105, 10, 8]);
    const a = normalizeAngel([{ tradingsymbol: 'TATASTEEL-EQ', exchange: 'NSE', isin: 'INE081A01020', quantity: 40, t1quantity: 0, averageprice: 120, ltp: 150, close: 148 }]);
    eq([a[0].symbol, a[0].qty, a[0].prev], ['TATASTEEL', 40, 148]);
    const d = normalizeDhan([{ exchange: 'ALL', tradingSymbol: 'HDFCBANK', isin: 'INE040A01034', totalQty: 7, avgCostPrice: 900 }, { tradingSymbol: 'ZERO', totalQty: 0 }]);
    eq(d.length, 1); eq([d[0].symbol, d[0].qty, d[0].avg, d[0].ltp], ['HDFCBANK', 7, 900, null]);
    const g = normalizeGroww([{ isin: 'INE002A01018', trading_symbol: 'RELIANCE', quantity: 3, average_price: 1300 }]);
    eq([g[0].symbol, g[0].qty], ['RELIANCE', 3]);
  } },
  { name: 'Broker checksums use SHA-256 and live brokers depend on the site settings', async fn() {
    eq(await sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    eq(enabledBrokers({}), ['dhan', 'groww']);
    eq(enabledBrokers({ KITE_API_KEY: 'k', KITE_API_SECRET: 's', FYERS_APP_ID: 'A-100', FYERS_SECRET_KEY: 'f', ANGEL_API_KEY: 'x' }), ['zerodha', 'fyers', 'angelone', 'dhan', 'groww']);
    eq(enabledBrokers({ FYERS_APP_ID: 'A-100' }), ['dhan', 'groww'], 'both Fyers keys are needed');
  } },
  { name: 'Yahoo chart → price and the previous session close (not chartPreviousClose)', fn() {
    const day = 86400;
    const t0 = 1795498500; // a 09:15 IST session open
    const json = { chart: { result: [{ meta: { currency: 'INR', regularMarketPrice: 1382.6, chartPreviousClose: 1377.5, regularMarketTime: t0 + 4 * day + 22000, gmtoffset: 19800, longName: 'Reliance Industries Limited' },
      timestamp: [t0, t0 + day, t0 + 2 * day, t0 + 3 * day, t0 + 4 * day], indicators: { quote: [{ close: [1377.5, 1351, null, 1396.2, 1382.6] }] } }] } };
    eq(parseChart(json), { price: 1382.6, prevClose: 1396.2, currency: 'INR', name: 'Reliance Industries Limited', time: (t0 + 4 * day + 22000) * 1000 });
    eq(parseChart({ chart: { result: null, error: { code: 'Not Found' } } }), null);
  } },
  { name: 'AMFI NAV file: 8-column and legacy 6-column lines', fn() {
    const m = parseAmfi([
      'Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date', ' ', 'Open Ended Schemes(Equity)',
      '122639;INF879O01027;-;Parag Parikh Flexi Cap Fund;Direct Plan;Growth;95.8566;27-Nov-2026',
      '100033;INF209K01165;INF209K01CE5;Aditya Birla SL Large Cap Fund - Growth;512.31;27-Nov-2026',
      '999999;-;-;Broken;N.A.;27-Nov-2026',
    ].join('\r\n'));
    eq(m.get('INF879O01027'), { price: 95.8566, name: 'Parag Parikh Flexi Cap Fund · Direct Plan · Growth', date: '27-Nov-2026' });
    eq(m.get('INF209K01CE5').price, 512.31); eq(m.size, 3);
  } },
  { name: 'Sign-in errors become friendly messages under the right field', fn() {
    eq(authError('Invalid login credentials'), { field: 'password', message: 'Wrong email or password. Try again, or reset your password.' });
    eq(authError('User already registered').field, 'email');
    eq(authError('Email not confirmed').field, 'email');
    eq(authError('Email rate limit exceeded').field, null);
    eq(authError('Failed to fetch').field, null);
    eq(authError('Password should be at least 6 characters').field, 'password');
    eq(authError('', 'email'), { field: null, message: 'Something went wrong. Please try again.' });
  } },
  { name: 'Demo: sample Zerodha holdings add up to the Zerodha account balance', fn() {
    const demo = generateDemo('2026-11-28');
    const zb = demo.profile.settings.portfolio.brokers.zerodha;
    const acc = demo.accounts.find((a) => a.id === zb.account_id);
    eq(acc.name, 'Zerodha stocks');
    near(portfolioSummary(demo.profile.settings.portfolio.brokers).value, acc.balance, 0.01);
    eq(zb.holdings.length, DEMO_HOLDINGS.length);
    ok(demo.categories.every((c) => !c.is_restricted), 'no cut-back category is pre-selected for new users');
  } },
];

export default { name: 'stocks', tests };
