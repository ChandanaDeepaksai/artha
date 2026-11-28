// Browser alert engine: samples live prices for sudden moves and polls candles for big bars.
import { priceMove, bigCandle, moveMessage, candleMessage, createCooldown, trimSamples, mergeAlerts, TF_SECONDS, levelHits, levelMessage } from './core/alerts.js';
import { fetchCandles } from './market.js';
import { MARKETS } from './core/markets.js';

export function createAlertEngine({ getSettings, getPrices, onAlert, onLevelHit, now = () => Date.now(), candles = fetchCandles }) {
  const samples = {};
  const seen = new Set();
  let coolMin = null;
  let allow = null;
  let timers = [];

  function settings() {
    const a = mergeAlerts(getSettings());
    if (a.cooldown_min !== coolMin) { coolMin = a.cooldown_min; allow = createCooldown(coolMin); }
    return a;
  }

  function tickPrices() {
    const a = settings();
    const t = now();
    const px = getPrices() || {};
    // Your own price alerts fire even when the automatic ones are switched off.
    for (const { level, price } of levelHits(a.levels, px)) {
      const key = `level:${level.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      onAlert({ kind: 'level', asset: level.asset, direction: level.dir === 'below' ? 'down' : 'up', title: key, message: levelMessage(level, price), data: { levelId: level.id, price } });
      if (onLevelHit) onLevelHit(level.id, price);
    }
    if (!a.enabled) return;
    for (const [asset, p] of Object.entries(px)) {
      if (!(p > 0)) continue;
      const arr = (samples[asset] ||= []);
      arr.push({ t, p });
      trimSamples(arr, t, Math.max(70, a.move_window_min + 5));
      const mv = priceMove(arr, { windowMin: a.move_window_min, pct: a.move_pct, now: t });
      if (mv && allow(`${asset}:move:${mv.direction}`, t)) onAlert({ kind: 'move', asset, direction: mv.direction, message: moveMessage(asset, mv), data: mv });
    }
  }

  async function tickCandles() {
    const a = settings();
    if (!a.enabled) return;
    const nowSec = Math.floor(now() / 1000);
    for (const asset of Object.keys(MARKETS)) {
      for (const tf of a.timeframes || []) {
        const tfSec = TF_SECONDS[tf];
        if (!tfSec) continue;
        try {
          const bc = bigCandle(await candles(MARKETS[asset].symbol, tf, 40), { atrMult: a.big_candle_atr, minPct: a.big_candle_min_pct, tfSec, nowSec });
          if (!bc) continue;
          const key = `${asset}:${tf}:${bc.time}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (nowSec - (bc.time + tfSec) > tfSec) continue; // closed too long ago (e.g. right after opening the app)
          onAlert({ kind: 'candle', asset, direction: bc.direction, message: candleMessage(asset, tf, bc), data: { ...bc, tf } });
        } catch { /* offline — try next time */ }
      }
    }
  }

  return {
    start() {
      if (timers.length) return;
      timers.push(setInterval(tickPrices, 5000));
      timers.push(setInterval(tickCandles, 60000));
      timers.push(setTimeout(tickCandles, 9000));
    },
    stop() { timers.forEach((t) => { clearInterval(t); clearTimeout(t); }); timers = []; },
    tickPrices,
    tickCandles,
  };
}

let audio = null;
// Browsers only allow sound after the user has clicked or pressed a key on the page, so the
// AudioContext is created on that first gesture; until then alerts are silent (toast + bell only).
if (typeof window !== 'undefined') {
  const unlock = () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx && !audio) audio = new Ctx();
      if (audio && audio.state === 'suspended') audio.resume().catch(() => {});
    } catch { /* audio unsupported */ }
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, unlock, { capture: true, passive: true }));
}

/** Short chime: higher for up-moves, lower for down-moves. Silently does nothing if audio is blocked. */
export function chime(direction) {
  try {
    if (!audio || audio.state !== 'running') return;
    const t0 = audio.currentTime;
    [0, 0.14].forEach((dt, i) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.type = 'sine';
      o.frequency.value = direction === 'up' ? [740, 988][i] : direction === 'down' ? [622, 466][i] : [660, 660][i];
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(0.09, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.28);
      o.connect(g).connect(audio.destination);
      o.start(t0 + dt);
      o.stop(t0 + dt + 0.3);
    });
  } catch { /* autoplay blocked */ }
}
