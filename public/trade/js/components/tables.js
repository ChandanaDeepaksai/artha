// Tables & feeds shared by several pages.
import { html, useState } from '../../../js/lib/ui.js';
import { Button, Icon, Badge, Coin, Pnl, Empty, Modal, Field, timeAgo } from '../kit.js';
import { useT, runCommand, confirmT, preTradeT, prices } from '../store.js';
import { MARKETS, fmtPrice, fmtUsd } from '../core/markets.js';
import { unrealizedPnl } from '../core/paper.js';
import { hedgeMark, hedgePnl } from '../core/hedge.js';
import { sourceLabel } from '../core/stats.js';
import { describeAction, planSummary } from '../core/engine.js';
import { tradeCheck } from './pretrade.js';

export const STATUS_TONE = { pending_approval: 'amber', approved: 'blue', placed: 'blue', open: 'up', closed: '', cancelled: '', expired: '', rejected: '', blocked: 'down', error: 'down' };
export const statusLabel = (s) => ({ pending_approval: 'Needs approval', placed: 'Order resting', open: 'Open' }[s] || s.replace(/_/g, ' '));

function Side({ side }) {
  return html`<${Badge} tone=${side === 'long' ? 'up' : 'down'} icon=${side === 'long' ? 'north_east' : 'south_east'}>${side}<//>`;
}

function MoveSl({ plan, onClose }) {
  const [v, setV] = useState(String(plan.stop_loss || ''));
  const [busy, setBusy] = useState(false);
  return html`<${Modal} title=${`Move stop · ${plan.side} ${plan.asset}`} onClose=${onClose} footer=${html`
    <${Button} variant="ghost" onClick=${onClose}>Cancel<//>
    ${plan.entry_fill && html`<${Button} onClick=${() => setV(String(plan.entry_fill))}>Breakeven<//>`}
    <${Button} variant="primary" loading=${busy} onClick=${async () => { setBusy(true); try { await runCommand('move_sl', { planId: plan.id, price: Number(v) }, { success: 'Stop updated' }); onClose(); } catch { setBusy(false); } }}>Update stop<//>`}>
    <${Field} label="New stop price" hint=${`Current ${fmtPrice(plan.asset, prices()[plan.asset])} · entry ${fmtPrice(plan.asset, plan.entry_fill)}`}><input class="input mono" value=${v} onInput=${(e) => setV(e.currentTarget.value)} autofocus /><//>
  <//>`;
}

export function PlanActions({ plan, compact }) {
  const [modal, setModal] = useState(false);
  const act = async (type, payload, msg, conf) => {
    if (conf && !(await confirmT(conf))) return;
    try { await runCommand(type, { planId: plan.id, ...payload }, { success: msg }); } catch { /* toast */ }
  };
  // Approving is a manual trade decision: the same rules checklist and mistake warnings as the order ticket.
  const approve = async () => {
    const pre = tradeCheck(plan, { excludeId: plan.id });
    if (pre.evals.length || pre.warnings.length) {
      const ok = await preTradeT({ title: `Approve ${plan.side} ${plan.asset}?`, body: `${planSummary(plan)}${plan.author ? ` · from @${plan.author}` : ''}`, evals: pre.evals, warnings: pre.warnings, confirmLabel: 'Approve & execute' });
      if (!ok) return;
    }
    act('approve_plan', {}, 'Approved — executing');
  };
  return html`<div class="row gap-6" style="justify-content:flex-end">
    ${plan.status === 'pending_approval' && html`
      <${Button} size="xs" variant="up" icon="check" onClick=${approve}>Approve<//>
      <${Button} size="xs" variant="ghost" onClick=${() => act('reject_plan', {}, 'Rejected')}>Reject<//>`}
    ${plan.pending_update && html`<${Button} size="xs" variant="primary" icon="edit" title=${describeAction(plan.pending_update, plan)} onClick=${() => act('apply_update', {}, 'Update applied')}>Apply update<//>`}
    ${plan.status === 'open' && html`
      ${!compact && html`<${Button} size="xs" icon="shield" onClick=${() => setModal(true)}>Stop<//>`}
      ${!compact && html`<${Button} size="xs" onClick=${() => act('close_plan', { percent: 50 }, 'Closed 50%')}>50%<//>`}
      <${Button} size="xs" variant="danger" onClick=${() => act('close_plan', { percent: 100 }, 'Position closed', { title: `Close ${plan.side} ${plan.asset}?`, body: 'Closes the remaining position at market.', confirmLabel: 'Close position', danger: true })}>Close<//>`}
    ${(plan.status === 'placed' || plan.status === 'approved') && html`<${Button} size="xs" variant="danger" onClick=${() => act('cancel_plan', {}, 'Order cancelled')}>Cancel<//>`}
    ${modal && html`<${MoveSl} plan=${plan} onClose=${() => setModal(false)} />`}
  </div>`;
}

export function PositionsTable({ plans }) {
  const px = prices();
  const open = plans.filter((p) => p.status === 'open');
  if (!open.length) return html`<${Empty} icon="stacked_line_chart" title="No open positions">Signals and manual orders show up here once filled.<//>`;
  return html`<div class="tbl-wrap"><table class="tbl compact">
    <thead><tr><th>Market</th><th>Side</th><th class="r">Size</th><th class="r">Entry</th><th class="r">Mark</th><th class="r">Stop</th><th class="r">Targets</th><th class="r">uPnL</th><th class="r"></th></tr></thead>
    <tbody>${open.map((p) => {
      const u = unrealizedPnl(p, px[p.asset]);
      const h = p.hedge && p.hedge.status === 'open' ? p.hedge : null;
      const hp = h ? hedgePnl(h, hedgeMark(h, { spot: px[p.asset] })) : null;
      return html`<tr key=${p.id}>
        <td><div class="row gap-8"><${Coin} asset=${p.asset} size=${22} /><div class="col" style="gap:1px"><span class="row gap-6"><b>${MARKETS[p.asset].symbol}</b>${p.mode === 'live' && html`<${Badge} tone="down">live<//>`}${h && html`<${Badge} tone="violet" icon="shield">${h.type} ${h.strike}<//>`}</span><span class="xs faint">${p.author ? `@${p.author}` : sourceLabel(p.source)} · ${p.leverage}x</span></div></div></td>
        <td><${Side} side=${p.side} /></td>
        <td class="r num">${p.remaining}/${p.size_contracts}</td>
        <td class="r num">${fmtPrice(p.asset, p.entry_fill)}</td>
        <td class="r num">${fmtPrice(p.asset, px[p.asset])}</td>
        <td class="r num down">${fmtPrice(p.asset, p.stop_loss)}</td>
        <td class="r num up">${(p.take_profits || []).map((t, i) => html`<span style=${i < p.tp_index ? 'text-decoration:line-through;opacity:.5' : ''}>${fmtPrice(p.asset, t)}${i < p.take_profits.length - 1 ? ' / ' : ''}</span>`)}</td>
        <td class="r"><${Pnl} value=${u} />${h ? html`<div class="xs muted" title="Protective option, marked with Black-Scholes">hedge ${fmtUsd(hp, { sign: true })}</div>` : ''}</td>
        <td><${PlanActions} plan=${p} /></td>
      </tr>`;
    })}</tbody></table></div>`;
}

export function PlansTable({ plans, limit = 50 }) {
  const list = plans.slice(0, limit);
  if (!list.length) return html`<${Empty} icon="list_alt" title="No trade plans yet">Plans from posts and the ticket appear here.<//>`;
  return html`<div class="tbl-wrap"><table class="tbl">
    <thead><tr><th>When</th><th>Market</th><th>Side</th><th>Entry</th><th class="r">Stop</th><th class="r">Targets</th><th class="r">Size</th><th>Status</th><th class="r">P&L</th><th class="r"></th></tr></thead>
    <tbody>${list.map((p) => html`<tr key=${p.id}>
      <td class="small text2">${timeAgo(p.created_at)} ago<div class="xs faint">${p.author ? `@${p.author}` : sourceLabel(p.source)}</div></td>
      <td><div class="row gap-8"><${Coin} asset=${p.asset} size=${20} /><b>${p.asset}</b>${p.mode === 'live' && html`<${Badge} tone="down">live<//>`}</div></td>
      <td><${Side} side=${p.side} /></td>
      <td class="num small">${p.entry_type === 'market' ? 'market' : `${fmtPrice(p.asset, p.entry_low)}${p.entry_high && p.entry_high !== p.entry_low ? `–${fmtPrice(p.asset, p.entry_high)}` : ''}`}</td>
      <td class="r num down">${fmtPrice(p.asset, p.stop_loss)}</td>
      <td class="r num up">${(p.take_profits || []).map((t) => fmtPrice(p.asset, t)).join(' / ') || '—'}</td>
      <td class="r num">${p.size_contracts ?? '—'}</td>
      <td><${Badge} tone=${STATUS_TONE[p.status]}>${statusLabel(p.status)}<//>${p.blockers && p.blockers.length ? html`<div class="xs down" style="max-width:240px;white-space:normal">${p.blockers[0]}</div>` : ''}</td>
      <td class="r">${p.status === 'closed' || Number(p.realized_pnl) ? html`<${Pnl} value=${p.realized_pnl} />` : html`<span class="faint">—</span>`}</td>
      <td><${PlanActions} plan=${p} compact /></td>
    </tr>`)}</tbody></table></div>`;
}

const EV_ICON = { alert: 'notifications_active', news: 'newspaper', tweet: 'chat', analysis: 'psychology', order: 'receipt', fill: 'done_all', modify: 'edit', cancel: 'block', close: 'logout', risk: 'gpp_maybe', error: 'error', info: 'info', command: 'terminal' };
const EV_TONE = { alert: 'amber', news: 'blue', fill: 'up', close: 'gold', risk: 'down', error: 'down', analysis: 'gold', modify: 'blue' };

export function EventsFeed({ events, limit = 60 }) {
  if (!events.length) return html`<${Empty} icon="history" title="Nothing yet">Every decision the bot makes is logged here.<//>`;
  return html`<div>${events.slice(0, limit).map((e) => html`<div class="feed-item" key=${e.id}>
    <${Icon} name=${EV_ICON[e.kind] || 'info'} class=${EV_TONE[e.kind] || 'muted'} />
    <span class="text2" style="word-break:break-word">${e.message}</span>
    <time>${timeAgo(e.created_at)}</time>
  </div>`)}</div>`;
}

export function LevelChips({ a }) {
  if (!a) return null;
  const P = (v) => fmtPrice(a.symbol, v);
  return html`<div class="levels">
    ${a.side && html`<span class=${`badge ${a.side === 'long' ? 'up' : 'down'}`}>${a.side} ${a.symbol || ''}</span>`}
    ${a.entry && (a.entry.low != null || a.entry.type === 'market') && html`<span class="lvl en"><em>ENTRY</em>${a.entry.type === 'market' ? 'market' : `${P(a.entry.low)}${a.entry.high && a.entry.high !== a.entry.low ? ` – ${P(a.entry.high)}` : ''}`}</span>`}
    ${a.stopLoss != null && html`<span class="lvl sl"><em>SL</em>${P(a.stopLoss)}</span>`}
    ${(a.takeProfits || []).map((t, i) => html`<span class="lvl tp"><em>TP${i + 1}</em>${P(t)}</span>`)}
    ${a.leverage && html`<span class="lvl"><em>LEV</em>${a.leverage}x</span>`}
  </div>`;
}

export function fmtR(v) {
  return v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}R`;
}
export { fmtUsd };
