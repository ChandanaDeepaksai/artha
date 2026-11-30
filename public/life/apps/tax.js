// Artha Tax — India FY 2025-26 / 2026-27 Old vs New Regime comparison, Equity STCG/LTCG + Tax-Loss Harvesting
// from Artha Stocks, Crypto VDA 30% + 1% TDS from Artha Trade, Advance Tax schedule & CA export.
import { html, useMemo, cx } from '../../js/lib/ui.js';
import { Card, Icon, Button, Badge, Field, Toggle, Empty } from '../../js/components/common.js';
import { money, pct } from '../../js/lib/format.js';
import { todayStr } from '../../js/lib/dates.js';
import { useL, updateData, toast } from '../store.js';
import { mountLifeApp, Kpi } from '../shell.js';
import { compareRegimes, vdaTax, harvestingIdeas, advanceTaxSchedule, detectFromTransactions } from '../core/tax.js';

function seedTax(bridge, { empty } = {}) {
  const det = detectFromTransactions((bridge && bridge.money && bridge.money.transactions) || []);
  const fx = Number(((bridge && bridge.trade && bridge.trade.settings) || {}).fx_usd_inr) || 88;
  const vda = vdaTax((bridge && bridge.trade && bridge.trade.plans) || [], fx);
  if (empty) {
    return {
      salary: det.salaryAnnual || 0, otherIncome: 0, basic: Math.round((det.salaryAnnual || 0) * 0.4), hraReceived: 0,
      rentPaid: det.rentAnnual || 0, metro: true, sec80c: det.sec80c || 0, sec80ccd1b: det.nps || 0, sec80d: det.sec80d || 0,
      homeLoanInterest: 0, savingsInterest: 0, employerNps: 0, stcg: 0, ltcg: 0, vdaOverride: null, tdsPaid: 0,
    };
  }
  return {
    salary: det.salaryAnnual || 1850000,
    otherIncome: 38000,
    basic: 740000,
    hraReceived: 296000,
    rentPaid: det.rentAnnual || 336000,
    metro: true,
    sec80c: 150000,
    sec80ccd1b: 50000,
    sec80d: 35000,
    homeLoanInterest: 0,
    savingsInterest: 10000,
    employerNps: 0,
    stcg: 42000,
    ltcg: 165000,
    vdaOverride: null,
    tdsPaid: 145000,
    detectedVdaSample: vda.taxableGains,
  };
}

function stockHoldingsFromBridge(bridge) {
  const prof = (bridge && bridge.money && bridge.money.profile) || {};
  const brokers = ((prof.settings || {}).portfolio || {}).brokers || {};
  const list = [];
  for (const b of Object.values(brokers)) for (const h of (b && b.holdings) || []) list.push(h);
  if (!list.length) {
    // Realistic sample holdings if user hasn't imported a broker yet in demo mode
    return [
      { symbol: 'HDFCBANK', name: 'HDFC Bank', qty: 40, avg: 1680, ltp: 1745 },
      { symbol: 'INFY', name: 'Infosys', qty: 30, avg: 1840, ltp: 1690 },
      { symbol: 'TCS', name: 'TCS', qty: 18, avg: 3820, ltp: 4120 },
      { symbol: 'TATAMOTORS', name: 'Tata Motors', qty: 65, avg: 940, ltp: 815 },
    ];
  }
  return list;
}

function useTaxModel() {
  const s = useL();
  const d = s.data || {};
  const fx = Number(((s.bridge.trade && s.bridge.trade.settings) || {}).fx_usd_inr) || 88;
  const vdaLive = useMemo(() => vdaTax((s.bridge.trade && s.bridge.trade.plans) || [], fx), [s.bridge.trade, fx]);
  const vdaGains = d.vdaOverride != null && d.vdaOverride !== '' ? Number(d.vdaOverride) : vdaLive.taxableGains;
  const res = useMemo(() => compareRegimes({ ...d, vdaGains }), [d, vdaGains]);
  const holdings = useMemo(() => stockHoldingsFromBridge(s.bridge), [s.bridge]);
  const harvest = useMemo(() => harvestingIdeas(holdings, d.stcg, d.ltcg), [holdings, d.stcg, d.ltcg]);
  const adv = useMemo(() => advanceTaxSchedule(res.balanceDue, todayStr()), [res.balanceDue]);
  return { s, d, vdaLive, vdaGains, res, harvest, adv };
}

function RegimePage() {
  const { d, vdaLive, res } = useTaxModel();
  const set = (patch) => updateData((x) => ({ ...x, ...patch }));
  const numField = (label, key, hint) => html`<${Field} label=${label} hint=${hint}>
    <input class="input" type="number" min="0" step="1000" value=${d[key] ?? 0} onInput=${(e) => set({ [key]: Number(e.currentTarget.value) || 0 })} />
  <//>`;

  const winner = res.recommended === 'new' ? 'New Regime' : 'Old Regime';
  const bestTax = res.recommended === 'new' ? res.newRegime.totalTax : res.oldRegime.totalTax;

  return html`<div class="stack">
    <section class="card l-hero">
      <span class="label">FY 2025–26 / 2026–27 Recommendation</span>
      <div class="h-val">${winner} saves ${money(res.savings)}</div>
      <p class="h-sub">Estimated total tax (incl. capital gains, crypto VDA and 4% cess): <b>${money(bestTax)}</b> · TDS paid ${money(res.tdsPaid)} · ${res.balanceDue > 0 ? `balance due ${money(res.balanceDue)}` : `refund est. ${money(-res.balanceDue)}`}.</p>
    </section>

    <div class="l-regime-grid">
      <div class=${cx('l-regime', res.recommended === 'new' && 'best')}>
        <div class="row between"><b>New Tax Regime</b>${res.recommended === 'new' && html`<${Badge} tone="pos" icon="check_circle">Saves ${money(res.savings)}<//>`}</div>
        <div class="l-regime-amt">${money(res.newRegime.totalTax)}</div>
        <div class="l-kv">
          <div><span>Standard deduction (+ Employer NPS)</span><b>${money(res.newRegime.deductions)}</b></div>
          <div><span>Taxable normal income</span><b>${money(res.newRegime.taxableNormal)}</b></div>
          <div><span>Slab tax (after ₹12L 87A rebate)</span><b>${money(res.newRegime.slabTax)}</b></div>
          <div><span>Capital gains + Crypto VDA tax</span><b>${money(res.newRegime.specialTax)}</b></div>
          <div><span>4% Health & Education Cess${res.newRegime.surcharge ? ' + surcharge' : ''}</span><b>${money(res.newRegime.cess + res.newRegime.surcharge)}</b></div>
          <div class="tot"><span>Effective tax rate</span><b>${pct(res.newRegime.effectiveRate, 1)}</b></div>
        </div>
      </div>
      <div class=${cx('l-regime', res.recommended === 'old' && 'best')}>
        <div class="row between"><b>Old Tax Regime</b>${res.recommended === 'old' && html`<${Badge} tone="pos" icon="check_circle">Saves ${money(res.savings)}<//>`}</div>
        <div class="l-regime-amt">${money(res.oldRegime.totalTax)}</div>
        <div class="l-kv">
          <div><span>Total deductions (HRA + 80C + 80D + NPS…)</span><b>${money(res.oldRegime.deductions)}</b></div>
          <div><span>Taxable normal income</span><b>${money(res.oldRegime.taxableNormal)}</b></div>
          <div><span>Slab tax (after 87A rebate)</span><b>${money(res.oldRegime.slabTax)}</b></div>
          <div><span>Capital gains + Crypto VDA tax</span><b>${money(res.oldRegime.specialTax)}</b></div>
          <div><span>4% Health & Education Cess${res.oldRegime.surcharge ? ' + surcharge' : ''}</span><b>${money(res.oldRegime.cess + res.oldRegime.surcharge)}</b></div>
          <div class="tot"><span>Effective tax rate</span><b>${pct(res.oldRegime.effectiveRate, 1)}</b></div>
        </div>
      </div>
    </div>

    <${Card} title="Your income & deductions" sub="Pre-filled from your Artha Money transactions and Artha Trade — edit any number to compare live">
      <div class="form-grid">
        ${numField('Annual salary (gross ₹)', 'salary', 'Std deduction ₹75k New / ₹50k Old')}
        ${numField('Interest / dividends / other income (₹)', 'otherIncome')}
        ${numField('Basic salary (for HRA)', 'basic')}
        ${numField('HRA received (annual ₹)', 'hraReceived')}
        ${numField('Rent paid (annual ₹)', 'rentPaid', `HRA exemption: ${money(res.oldRegime.breakdown.hra)}`)}
        ${numField('80C (PF, ELSS, PPF, LIC — max ₹1.5L)', 'sec80c')}
        ${numField('80CCD(1B) NPS self (max ₹50k)', 'sec80ccd1b')}
        ${numField('80D Health insurance (self + parents)', 'sec80d')}
        ${numField('Section 24(b) Home loan interest (max ₹2L)', 'homeLoanInterest')}
        ${numField('TDS / Advance tax already paid (₹)', 'tdsPaid')}
      </div>
      <div class="mt-12"><${Toggle} id="tx-metro" checked=${d.metro !== false} onChange=${(v) => set({ metro: v })} label="Metro city (Mumbai, Delhi, Kolkata, Chennai — 50% basic HRA rule)" /></div>
      <div class="l-note mt-12"><${Icon} name="candlestick_chart" /><span>Synced <b>${money(vdaLive.taxableGains)}</b> of profitable crypto trades from Artha Trade (${vdaLive.winningTrades} winning trades · 30% VDA tax applies).</span></div>
    <//>
  </div>`;
}

function GainsPage() {
  const { d, vdaLive, res, harvest } = useTaxModel();
  const set = (patch) => updateData((x) => ({ ...x, ...patch }));
  return html`<div class="stack">
    <div class="l-kpis">
      <${Kpi} label="Equity STCG tax (20%)" value=${money(res.cg.stcgTax)} sub=${`On ${money(res.cg.stcg)} short-term gains`} icon="trending_up" />
      <${Kpi} label="Equity LTCG tax (12.5%)" value=${money(res.cg.ltcgTax)} sub=${`${money(res.cg.ltcgExemption)} exempt (₹1.25L limit)`} icon="savings" tone="pos" />
      <${Kpi} label="Crypto VDA tax (30%)" value=${money(vdaLive.taxBeforeCess)} sub=${`Sec 115BBH · ${vdaLive.winningTrades} winning trades`} icon="currency_bitcoin" tone=${vdaLive.taxBeforeCess > 0 ? 'warn' : ''} />
      <${Kpi} label="Disallowed crypto losses" value=${money(vdaLive.disallowedLosses)} sub="Cannot offset gains under Indian VDA rules" icon="block" tone=${vdaLive.disallowedLosses > 0 ? 'neg' : ''} />
    </div>

    <div class="grid">
      <${Card} class="span-6" title="Realised equity gains (FY)" sub="Updated for post-Budget 2024 Indian rates (20% STCG, 12.5% LTCG above ₹1.25L)">
        <div class="form-grid">
          <${Field} label="Short-term equity gains (≤12 mo, ₹)"><input class="input" type="number" min="0" value=${d.stcg || 0} onInput=${(e) => set({ stcg: Number(e.currentTarget.value) || 0 })} /><//>
          <${Field} label="Long-term equity gains (>12 mo, ₹)"><input class="input" type="number" min="0" value=${d.ltcg || 0} onInput=${(e) => set({ ltcg: Number(e.currentTarget.value) || 0 })} /><//>
        </div>
        <div class="l-note pos mt-12"><${Icon} name="lightbulb" /><span>You still have <b>${money(harvest.ltcgRoom)}</b> of tax-free LTCG room left this FY (₹1,25,000 exemption).</span></div>
      <//>

      <${Card} class="span-6" title="Crypto / VDA summary (from Artha Trade)" sub="Section 115BBH (30% on profitable trades only) & Section 194S (1% TDS)">
        <div class="l-kv">
          <div><span>Profitable crypto trades (${vdaLive.winningTrades})</span><b>${money(vdaLive.taxableGains)}</b></div>
          <div><span>Losing crypto trades (${vdaLive.losingTrades} — not deductible)</span><b class="neg">${money(vdaLive.disallowedLosses)}</b></div>
          <div><span>Net trading P&L</span><b>${money(vdaLive.netPnlInr, { sign: true })}</b></div>
          <div><span>Flat 30% VDA tax (before cess)</span><b class="warn">${money(vdaLive.taxBeforeCess)}</b></div>
          <div><span>Estimated 1% TDS (Sec 194S)</span><b>${money(vdaLive.tdsEstimate)}</b></div>
        </div>
      <//>
    </div>

    <${Card} title="Tax-loss harvesting ideas (before 31 Mar)" sub="Holdings currently in red that could offset realised STCG/LTCG if booked before FY close">
      ${harvest.losers.length ? html`<div class="l-tbl-wrap"><table class="l-tbl">
        <thead><tr><th>Stock</th><th class="r">Qty</th><th class="r">Avg</th><th class="r">LTP</th><th class="r">Unrealised loss</th></tr></thead>
        <tbody>${harvest.losers.map((h) => html`<tr key=${h.symbol}>
          <td><b>${h.symbol}</b> <span class="xs muted">${h.name}</span></td>
          <td class="r">${h.qty}</td><td class="r">${money(h.avg)}</td><td class="r">${money(h.ltp)}</td>
          <td class="r neg"><b>−${money(h.unrealizedLoss)}</b></td>
        </tr>`)}</tbody>
      </table></div>
      <div class="l-note gold mt-12"><${Icon} name="tips_and_updates" /><span>Booking up to <b>${money(harvest.totalHarvestableLoss)}</b> of losses could save roughly <b>${money(harvest.potentialTaxSaved)}</b> in equity capital gains tax.</span></div>`
        : html`<${Empty} icon="celebration" title="No losing stock positions to harvest">All tracked holdings are currently in profit.<//>`}
    <//>
  </div>`;
}

function AdvancePage() {
  const { res, adv, vdaLive } = useTaxModel();
  function downloadCsv() {
    const rows = [
      ['Section', 'Item', 'Amount_INR'],
      ['Regime', 'Recommended', res.recommended === 'new' ? 'New' : 'Old'],
      ['New Regime', 'Taxable Normal Income', res.newRegime.taxableNormal],
      ['New Regime', 'Total Tax (incl cess)', res.newRegime.totalTax],
      ['Old Regime', 'Total Deductions', res.oldRegime.deductions],
      ['Old Regime', 'Total Tax (incl cess)', res.oldRegime.totalTax],
      ['Capital Gains', 'Equity STCG (20%)', res.cg.stcgTax],
      ['Capital Gains', 'Equity LTCG (12.5%)', res.cg.ltcgTax],
      ['Crypto VDA', 'Taxable VDA Gains (30%)', vdaLive.taxableGains],
      ['Crypto VDA', 'VDA Tax Before Cess', vdaLive.taxBeforeCess],
      ['Payments', 'TDS Paid', res.tdsPaid],
      ['Payments', 'Balance Due', res.balanceDue],
    ];
    const blob = new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `artha-tax-ca-pack-${adv.fyLabel.replace(/\s+/g, '')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('CA summary CSV downloaded', { tone: 'success', icon: 'download' });
  }
  return html`<div class="stack">
    <${Card} title=${`Advance tax schedule (${adv.fyLabel})`} sub=${adv.required ? 'Required when net tax payable after TDS is ₹10,000 or more' : 'Net balance is under ₹10,000 — no advance tax instalments needed'}
      action=${html`<div class="row gap-8"><${Button} size="sm" variant="secondary" icon="print" onClick=${() => window.print()}>Print<//><${Button} size="sm" icon="download" onClick=${downloadCsv}>CA CSV<//></div>`}>
      <div class="l-tbl-wrap"><table class="l-tbl">
        <thead><tr><th>Due date</th><th>Cumulative %</th><th class="r">Instalment</th><th class="r">Cumulative</th><th>Status</th></tr></thead>
        <tbody>${adv.instalments.map((x) => html`<tr key=${x.id}>
          <td><b>${x.label}</b> <span class="xs muted">(${x.date})</span></td>
          <td>${Math.round(x.cumPct * 100)}%</td>
          <td class="r"><b>${money(x.due)}</b></td>
          <td class="r">${money(x.cumAmt)}</td>
          <td><${Badge} tone=${x.status === 'soon' ? 'warn' : x.status === 'past' ? '' : 'pos'}>${x.status}<//></td>
        </tr>`)}</tbody>
      </table></div>
    <//>
    <${Card} title="ITR filing checklist" sub="Before submitting on incometax.gov.in">
      <div class="list">
        ${['Verify Form 26AS & AIS / TIS match your salary TDS and bank interest',
          'Download broker Tax P&L statement (STCG/LTCG + Dividend summary)',
          'Keep your Artha Trade journal CSV for Schedule VDA (30% + 1% TDS)',
          'Verify HRA rent receipts, 80C/80D/NPS proofs if choosing Old Regime'].map((item) => html`<div class="list-row"><${Icon} name="check_circle" class="pos" /><span>${item}</span></div>`)}
      </div>
    <//>
  </div>`;
}

mountLifeApp({
  id: 'tax',
  name: 'Tax',
  seed: seedTax,
  disclaimer: 'Estimates based on FY 2025–26 / 2026–27 Indian Income Tax Act slabs (incl. Sec 115BBH VDA & post-2024 capital gains). Verify with a Chartered Accountant before filing.',
  routes: [
    { path: '/', label: 'Regime compare', short: 'Regimes', icon: 'balance', title: 'Old vs New Tax Regime', sub: 'Side-by-side Indian tax calculation from your salary, stocks and crypto', page: RegimePage },
    { path: '/gains', label: 'Stocks & Crypto', short: 'Gains', icon: 'candlestick_chart', title: 'Capital gains & Crypto VDA', sub: '20% STCG, 12.5% LTCG, 30% VDA + tax-loss harvesting before 31 March', page: GainsPage },
    { path: '/advance', label: 'Advance tax & CA', short: 'CA Pack', icon: 'event', title: 'Advance tax & CA pack', sub: 'Quarterly instalments and a printable/CSV pack for your CA', page: AdvancePage },
  ],
  ai: {
    prompts: ['Should I pick Old or New regime?', 'How much crypto VDA tax do I owe?', 'Can I harvest any stock losses?'],
    intro: 'Ask about Old vs New regime, crypto 30% VDA tax, LTCG exemption, or advance tax.',
    context: (s) => {
      const fx = Number(((s.bridge.trade && s.bridge.trade.settings) || {}).fx_usd_inr) || 88;
      const vda = vdaTax((s.bridge.trade && s.bridge.trade.plans) || [], fx);
      const cmp = compareRegimes({ ...s.data, vdaGains: vda.taxableGains });
      return { today: todayStr(), comparison: cmp, vda, advance: advanceTaxSchedule(cmp.balanceDue, todayStr()) };
    },
    suggestions: (s) => {
      const cmp = compareRegimes(s.data);
      return [{ title: `${cmp.recommended === 'new' ? 'New' : 'Old'} regime saves ${money(cmp.savings)}`, body: 'Ask why or how to optimise deductions', prompt: 'Should I pick Old or New regime?' }];
    },
    answer: (q, ctx) => {
      const c = ctx.comparison || {};
      const v = ctx.vda || {};
      if (/crypto|vda|tds/i.test(q)) {
        return `From your Artha Trade closed trades, profitable trades total **${money(v.taxableGains || 0)}** → **${money(v.taxBeforeCess || 0)}** flat 30% VDA tax (before 4% cess). Losing trades (**${money(v.disallowedLosses || 0)}**) cannot be set off under Section 115BBH. Verify with your CA.`;
      }
      const win = c.recommended === 'new' ? 'New Regime' : 'Old Regime';
      return `**${win}** is cheaper by **${money(c.savings || 0)}** (New: **${money(c.newRegime?.totalTax || 0)}** vs Old: **${money(c.oldRegime?.totalTax || 0)}**). Balance payable after TDS: **${money(c.balanceDue || 0)}**. Verify with a CA before filing.`;
    },
  },
});
