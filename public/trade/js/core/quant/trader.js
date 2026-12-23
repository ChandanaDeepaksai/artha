// Artha Trade — Quant lab: from votes to orders. Compares what the strategies want with what is open and lists the
// moves to make. Pure: the server (worker/quant.js) and the in-browser demo both call planMoves() and carry out its
// answer, so they can't drift apart. It never sends anything itself, and every order it suggests still goes through the
// normal risk checks, your rules, the kill switch and the live-trading limits.
import { MARKETS } from '../markets.js';
import { mergeRisk, sizePosition, takerCostRate } from '../risk.js';
import { buildPlan } from '../engine.js';
import { decide, stopFor, levelFor, BOOK_RULES } from './book.js';
import { familyById } from './strategies.js';
import { quantRisk } from './settings.js';
import { STEP, HOUR } from './panel.js';

const ACTIVE = ['pending_approval', 'approved', 'placed', 'open'];
/** Votes older than this are not traded on (the next bar's candles are late or missing). */
export const VIEW_MAX_AGE = STEP * HOUR + 45 * 60;

const word = (side) => (side > 0 ? 'long' : 'short');
export const isStrategy = (p) => p.source === 'strategy';
/** Closed by something other than the strategies themselves (a stop, you, the kill switch): start the cool-down. */
export const isOutside = (reason) => !String(reason || '').startsWith('strategy');

/** May the strategies open new trades at all? → { ok, why } */
export function mayOpen(settings, quant, { liveReady = false } = {}) {
  if (!quant.on) return { ok: false, why: 'Strategies are switched off' };
  if (settings.kill_switch) return { ok: false, why: 'The kill switch is on' };
  if (!settings.bot_enabled) return { ok: false, why: 'Autopilot is paused' };
  if (settings.mode === 'live') {
    if (!quant.live) return { ok: false, why: 'Not approved for live trading: the strategies only watch' };
    if (!liveReady) return { ok: false, why: 'The paper trial isn’t finished: no real orders yet' };
    if (!settings.auto_execute) return { ok: false, why: 'Automatic trading permission is off (Autopilot page)' };
  }
  return { ok: true, why: '' };
}

/** Leverage that keeps the liquidation price at least twice as far away as the stop. */
export const safeLeverage = (stopDistance, max) => Math.max(1, Math.min(Math.floor(Number(max) || 1), Math.floor(1 / (2 * Math.max(0.005, stopDistance)))));

/** "trend, breakout and burst" for the strategies that push the vote its way. */
export function whoAgrees(coin) {
  const side = Math.sign(coin.vote);
  const names = coin.votes.filter((v) => v.weight > 0 && Math.sign(v.vote) === side && Math.abs(v.vote) >= 0.1).sort((a, b) => Math.abs(b.vote) - Math.abs(a.vote))
    .map((v) => (familyById(String(v.id).split('-')[0]) || { name: v.id }).name.toLowerCase());
  const list = [...new Set(names)];
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0] || 'none';
}

/**
 * What to do now.
 * input: { view (book.js bookView), quant (normalized), settings, plans (active plans), prices, equity, nowMs,
 *          last: { BTC: { side, at (ms), reason } } (latest closed strategy trade), liveReady }
 * → { moves: [{ asset, do: 'close' | 'trim' | 'open', planId?, percent?, reason, plan?, note }], coins: { BTC: { … } } }
 *   Moves are in order: everything that lowers risk first, then new trades, strongest vote first.
 */
export function planMoves({ view, quant, settings, plans = [], prices = {}, equity = 0, nowMs = Date.now(), last = {}, liveReady = false, rules = BOOK_RULES }) {
  const risk = mergeRisk(settings.risk);
  const riskPct = quantRisk(quant, risk);
  const gate = mayOpen(settings, quant, { liveReady });
  const late = !view || nowMs / 1000 - view.at > VIEW_MAX_AGE;
  const cut = [];
  const open = [];
  const coins = {};
  for (const [asset, c] of Object.entries((view && view.coins) || {})) {
    const m = MARKETS[asset];
    const price = Number(prices[asset]) || 0;
    if (!m) continue;
    const mine = plans.find((p) => p.asset === asset && isStrategy(p) && ACTIVE.includes(p.status)) || null;
    const other = plans.find((p) => p.asset === asset && !isStrategy(p) && ['approved', 'placed', 'open'].includes(p.status) && (p.mode || 'paper') === settings.mode) || null;
    const side = mine && mine.status === 'open' ? (mine.side === 'long' ? 1 : -1) : 0;
    const out = { asset, vote: c.vote, side, planId: mine ? mine.id : null, size: 0, level: 0, state: 'wait', text: '' };
    coins[asset] = out;
    if (!(price > 0) || !(c.range > 0)) { out.state = 'late'; out.text = 'Waiting for prices'; continue; }
    const wantSide = side || Math.sign(c.vote) || 1;
    const dist = (rules.stopAtr * c.range) / price;
    const leverage = safeLeverage(dist, Math.min(risk.max_leverage, m.maxLeverage));
    const full = sizePosition({
      equity, riskPct, entry: price, stop: Math.max(price * 0.01, stopFor(wantSide, price, c.range, rules)), contractValue: m.contractValue, leverage, maxLeverage: risk.max_leverage,
      maxNotional: risk.max_notional_usd, feeRate: takerCostRate(risk), slippageBps: risk.slippage_bps,
    }).contracts;
    out.size = side ? (Number(mine.remaining) || 0) / Math.max(1, full) : 0;
    const l = last[asset] || null;
    const outside = l && isOutside(l.reason);
    const d = decide({ vote: c.ready ? c.vote : 0, side, size: out.size, stoppedSide: outside ? (l.side === 'long' ? 1 : -1) : 0, sinceStop: outside ? (nowMs - l.at) / 36e5 : Infinity }, rules);
    out.level = d.level;
    const agree = whoAgrees(c);
    const strength = `${Math.round(Math.abs(c.vote) * 100)}%`;
    const settling = mine && mine.orders && (mine.orders.close_intent || mine.orders.pnl_pending_since);
    if (mine && (mine.status !== 'open' || settling)) { out.state = 'busy'; out.text = 'An order is on its way'; continue; }
    if (side && !c.ready) { out.state = 'hold'; out.text = 'Waiting for full price history'; continue; }
    if (d.do === 'hold') { out.state = 'hold'; out.text = `Holding ${word(side)}: ${agree} still agree (${strength})`; continue; }
    if (d.do === 'close') {
      out.state = 'close';
      out.text = d.why === 'flip' ? `Closing: the vote turned ${word(-side)}` : 'Closing: the strategies no longer agree';
      cut.push({ asset, do: 'close', planId: mine.id, percent: 100, reason: d.why === 'flip' ? 'strategy_flip' : 'strategy_exit', again: d.why === 'flip', note: out.text });
      continue;
    }
    if (d.do === 'trim') {
      const percent = Math.round((1 - d.level / out.size) * 100);
      out.state = 'trim';
      out.text = `Trimming: the ${word(side)} vote weakened to ${strength}`;
      cut.push({ asset, do: 'trim', planId: mine.id, percent, reason: 'strategy_trim', note: out.text });
      continue;
    }
    // From here on the move adds risk, so every permission counts.
    if (d.do === 'wait') {
      out.state = d.why === 'cool' ? 'cool' : 'wait';
      out.text = !c.ready ? 'Not enough price history yet' : d.why === 'cool' ? `Cooling down after the last ${l.side} was closed` : `No clear agreement (${c.vote >= 0 ? 'long' : 'short'} ${strength}, needs ${Math.round(rules.enter * 100)}%)`;
      continue;
    }
    const to = d.side;
    const blocked = !gate.ok ? gate.why : late ? 'The latest candles are late' : !quant.coins.includes(asset) ? `${asset} is switched off here` : !risk.allowed_assets.includes(asset) ? `${asset} is not in your tradable assets (Autopilot page)`
      : other ? `You already have a ${asset} trade open: the strategies stay out until it is closed` : '';
    if (d.do === 'grow') {
      if (blocked || Math.floor(full * d.level) <= Number(mine.remaining)) { out.state = 'hold'; out.text = `Holding ${word(side)}: ${agree} agree (${strength})`; continue; }
      out.state = 'grow';
      out.text = `Making the ${word(side)} bigger: the vote grew to ${strength}`;
      cut.push({ asset, do: 'close', planId: mine.id, percent: 100, reason: 'strategy_resize', again: true, note: out.text });
      continue;
    }
    if (blocked) { out.state = 'blocked'; out.want = to; out.text = `Wants to go ${word(to)} (${strength}). ${blocked}`; continue; }
    const contracts = Math.floor(full * levelFor(c.vote, rules));
    if (contracts < 1) {
      const need = (m.contractValue * price * dist) / ((riskPct / 100) * d.level);
      out.state = 'small';
      out.want = to;
      out.text = `Wants to go ${word(to)}, but one ${asset} contract is too big for this account at ${riskPct}% risk (needs about $${Math.ceil(need / 50) * 50})`;
      continue;
    }
    const { plan } = buildPlan({ symbol: asset, side: word(to), entry: { type: 'market', low: null, high: null }, stopLoss: stopFor(to, price, c.range, rules), takeProfits: [], leverage, confidence: 1 }, {
      settings: { ...settings, risk: { ...risk, risk_pct: riskPct * d.level } }, price, equity, now: new Date(nowMs).toISOString(), source: 'strategy',
    });
    plan.size_contracts = Math.min(plan.size_contracts, contracts);
    plan.remaining = plan.size_contracts;
    out.state = 'open';
    out.text = `Going ${word(to)}: ${agree} agree (${strength})`;
    plan.notes = `Quant lab: ${agree} agree, vote ${c.vote > 0 ? '+' : '−'}${strength}`;
    plan.orders = { quant: { vote: Math.round(c.vote * 1000) / 1000, level: Math.round(d.level * 100) / 100, bar: view.at, votes: Object.fromEntries(c.votes.filter((v) => v.weight > 0).map((v) => [v.id, Math.round(v.vote * 100) / 100])) } };
    if (plan.size_contracts < 1) { out.state = 'small'; out.text = `Wants to go ${word(to)}, but the size rounds to zero for this account`; continue; }
    open.push({ asset, do: 'open', plan, reason: 'strategy_entry', note: out.text, strength: Math.abs(c.vote) });
  }
  open.sort((a, b) => b.strength - a.strength);
  // Only as many new trades as your limit leaves room for; the rest would be blocked anyway.
  const closing = new Set(cut.filter((x) => x.do === 'close').map((x) => x.planId));
  const used = plans.filter((p) => ['approved', 'placed', 'open'].includes(p.status) && !closing.has(p.id)).length;
  const room = Math.max(0, risk.max_positions - used);
  for (const x of open.slice(room)) { const c = coins[x.asset]; c.state = 'blocked'; c.want = x.plan.side === 'long' ? 1 : -1; c.text = `Wants to go ${x.plan.side}. Your limit of ${risk.max_positions} open trades is full (Autopilot page)`; }
  return { moves: [...cut, ...open.slice(0, room)], coins, gate, riskPct };
}
