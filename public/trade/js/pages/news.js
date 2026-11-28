// News: live crypto & macro headlines (refreshed every 5 minutes), which coins they touch, the likely
// price effect, how price has actually reacted since, and an overall market mood.
import { html, useState, useEffect, useMemo } from '../../../js/lib/ui.js';
import { useT, refreshNews, prices, selectAsset } from '../store.js';
import { Panel, Seg, Icon, Badge, Button, Empty, Coin, timeAgo } from '../kit.js';
import { marketMood, priceReaction, TOPICS } from '../core/news.js';
import { fetchCandles } from '../market.js';
import { MARKETS, ASSETS } from '../core/markets.js';

const SENT_TONE = { bullish: 'up', bearish: 'down', neutral: '' };
const IMPACT_TONE = { high: 'amber', medium: 'blue', low: '' };

export function Countdown({ at }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  if (!at) return null;
  const s = Math.max(0, Math.round((at - Date.now()) / 1000));
  return html`<span class="num">${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}</span>`;
}

/** 5-minute candles for all markets (≈ 2 days) to measure the price reaction after each headline. */
function useReactionCandles(enabled) {
  const [data, setData] = useState({});
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const load = async () => {
      const out = {};
      await Promise.all(ASSETS.map(async (a) => { try { out[a] = await fetchCandles(MARKETS[a].symbol, '5m', 576); } catch { out[a] = []; } }));
      if (alive) setData(out);
    };
    load();
    const t = setInterval(load, 5 * 60000);
    return () => { alive = false; clearInterval(t); };
  }, [enabled]);
  return data;
}

function Reaction({ item, candles, px }) {
  const list = (item.assets && item.assets.length ? item.assets : ['BTC']).filter((a) => MARKETS[a]).slice(0, 3);
  return list.map((a) => {
    const r = candles[a] && candles[a].length ? priceReaction(item, candles[a], px[a]) : null;
    if (!r || !Number.isFinite(r.pct)) return null;
    return html`<span class=${`react ${r.pct >= 0 ? 'up' : 'down'}`} key=${a} title=${`${a} price when published → now`}>${a} ${r.pct >= 0 ? '+' : '−'}${Math.abs(r.pct).toFixed(2)}% since</span>`;
  });
}

export function NewsCard({ n, candles = {}, px = {} }) {
  const initials = String(n.source || '?').replace(/^the\s+/i, '').slice(0, 2).toUpperCase();
  const sent = n.sentimentLabel || 'neutral';
  return html`<article class="news-item">
    <div style="min-width:0">
      <div class="news-src"><span class="src-dot">${initials}</span><b class="text2">${n.source}</b><span>· ${n.published ? `${timeAgo(n.published)} ago` : 'recent'}</span>${(n.alsoIn || []).length > 0 && html`<span class="hide-sm" title=${`Also reported by ${n.alsoIn.join(', ')}`}>· also in ${n.alsoIn.slice(0, 2).join(', ')}${n.alsoIn.length > 2 ? ` +${n.alsoIn.length - 2}` : ''}</span>`}</div>
      <h4><a href=${n.link} target="_blank" rel="noopener noreferrer">${n.title}</a></h4>
      ${n.summary && html`<p class="news-sum">${n.summary}</p>`}
      <div class="news-tags">
        ${(n.assets || []).map((a) => html`<button class="chip" key=${a} onClick=${() => { selectAsset(a); location.hash = '#/'; }} title=${`Open ${a} chart`}><${Coin} asset=${a} size=${16} />${a}</button>`)}
        <${Badge} tone=${SENT_TONE[sent]} icon=${sent === 'bullish' ? 'trending_up' : sent === 'bearish' ? 'trending_down' : 'trending_flat'}>${sent}${Number.isFinite(n.sentiment) ? ` ${n.sentiment > 0 ? '+' : ''}${n.sentiment.toFixed(2)}` : ''}<//>
        <${Badge} tone=${IMPACT_TONE[n.impact]}>${n.impact || 'low'} impact<//>
        <${Reaction} item=${n} candles=${candles} px=${px} />
        ${(n.topics || []).slice(0, 3).map((t) => html`<span class="xs muted" key=${t}>#${(TOPICS[t] && TOPICS[t].label) || t}</span>`)}
      </div>
      ${n.effect && html`<div class="effect"><${Icon} name="auto_awesome" /><span>${n.effect}</span></div>`}
    </div>
    ${n.image && html`<img class="news-img" src=${n.image} alt="" loading="lazy" referrerpolicy="no-referrer" onError=${(e) => { e.currentTarget.style.display = 'none'; }} />`}
  </article>`;
}

function MoodPanel({ items }) {
  const mood = useMemo(() => marketMood(items, { hours: 12 }), [items]);
  const row = (label, m, coin) => {
    const sc = m ? Number(m.score) || 0 : 0;
    const w = Math.min(50, Math.abs(sc) * 50);
    return html`<div class="mood-row" key=${label}>
      <span class="row gap-6">${coin ? html`<${Coin} asset=${label} size=${18} />` : ''}<b>${label}</b></span>
      <div class="mood-bar"><i class=${sc >= 0 ? 'pos' : 'neg'} style=${`width:${w}%`}></i></div>
      <span class=${`xs right ${m && m.label === 'bullish' ? 'up' : m && m.label === 'bearish' ? 'down' : 'muted'}`}>${m && m.count ? `${m.label} · ${m.count}` : 'no news'}</span>
    </div>`;
  };
  return html`<${Panel} title="Market mood" icon="speed" action=${html`<span class="xs muted">last 12 h · impact-weighted</span>`}>
    <div class="panel-body mood">
      ${row('All', mood.overall, false)}
      ${ASSETS.map((a) => row(a, mood.byAsset && mood.byAsset[a], true))}
      ${(mood.topTopics || []).length > 0 && html`<div class="row wrap gap-6 mt-4">${mood.topTopics.slice(0, 6).map((t) => html`<span class=${`badge ${t.direction === 'bullish' ? 'up' : t.direction === 'bearish' ? 'down' : ''}`} key=${t.topic}>${t.label || t.topic} · ${t.count}</span>`)}</div>`}
    </div>
  <//>`;
}

function Brief({ news }) {
  const b = news.brief;
  const text = b && (typeof b === 'string' ? b : b.text || b.content || '');
  const lines = text ? String(text).split(/\n+/).map((l) => l.trim()).filter(Boolean) : [];
  const items = lines.filter((l) => /^[-*•]/.test(l)).map((l) => l.replace(/^[-*•]\s*/, ''));
  const intro = lines.filter((l) => !/^[-*•]/.test(l));
  const strip = (s) => s.replace(/\*\*(.+?)\*\*/g, '$1');
  return html`<${Panel} title="AI market brief" icon="auto_awesome" action=${news.briefAt ? html`<span class="xs muted">${timeAgo(news.briefAt)} ago</span>` : ''}>
    <div class="panel-body brief">
      ${text ? html`${intro.map((l) => html`<p>${strip(l)}</p>`)}${items.length ? html`<ul>${items.map((l) => html`<li>${strip(l)}</li>`)}</ul>` : ''}`
        : html`<p class="muted">Add an AI key (<code>LLM_API_KEY</code>) in your Vercel settings to get a 5-minute AI summary of what the news means for BTC, ETH, XRP and SOL. The rule-based effect is shown on every headline meanwhile.</p>`}
      <p class="xs faint mt-8">Not financial advice — headlines move fast and can be wrong.</p>
    </div>
  <//>`;
}

export default function News() {
  const s = useT();
  const news = s.news;
  const [asset, setAsset] = useState('all');
  const [impact, setImpact] = useState('all');
  const candles = useReactionCandles(true);
  const px = prices();
  const list = news.items.filter((n) => (asset === 'all' || (asset === 'macro' ? n.scope === 'market' : (n.assets || []).includes(asset))) && (impact === 'all' || n.impact === 'high' || (impact === 'medium' && n.impact === 'medium')));
  const okSources = (news.sources || []).filter((x) => x.ok).length;
  return html`<div>
    <div class="page-head">
      <div><h1 class="page-title">Market news</h1>
        <p class="page-sub row gap-8"><span class=${`dot-live ${news.status === 'error' ? 'bad' : ''}`}></span>${news.status === 'error' && !news.items.length ? 'News unavailable' : 'Live'} · updated ${news.updatedAt ? `${timeAgo(news.updatedAt)} ago` : '—'} · next refresh in <${Countdown} at=${news.nextAt} /></p>
      </div>
      <div class="row gap-8 wrap">
        <${Seg} options=${[{ value: 'all', label: 'All' }, ...ASSETS.map((a) => ({ value: a, label: a })), { value: 'macro', label: 'Macro' }]} value=${asset} onChange=${setAsset} />
        <${Seg} options=${[{ value: 'all', label: 'Any impact' }, { value: 'medium', label: 'Medium +' }, { value: 'high', label: 'High' }]} value=${impact} onChange=${setImpact} />
        <${Button} size="sm" icon="refresh" loading=${news.status === 'loading' || news.status === 'refreshing'} onClick=${refreshNews}>Refresh<//>
      </div>
    </div>
    <div class="grid">
      <div class="s8"><div class="panel">
        <div class="panel-head"><h3><${Icon} name="newspaper" />Headlines</h3><span class="xs muted">${list.length} stories${okSources ? ` · ${okSources} sources` : ''}</span></div>
        ${news.error && !news.items.length ? html`<${Empty} icon="cloud_off" title="Couldn’t load news">${news.error}<//>`
          : !news.items.length ? html`<${Empty} icon="hourglass_top" title="Fetching the latest headlines…" />`
            : list.length ? list.slice(0, 60).map((n) => html`<${NewsCard} key=${n.id} n=${n} candles=${candles} px=${px} />`)
              : html`<${Empty} icon="filter_alt_off" title="Nothing matches these filters" />`}
      </div></div>
      <div class="s4 stack">
        <${MoodPanel} items=${news.items} />
        <${Brief} news=${news} />
        <${Panel} title="How to read this" icon="help">
          <div class="panel-body col gap-8 small text2">
            <div class="row start gap-8"><${Badge} tone="amber">high impact<//><span>ETF flows, regulation, hacks, rate decisions and stablecoin scares — these move prices most.</span></div>
            <div class="row start gap-8"><span class="react up">BTC +0.4% since</span><span>The actual move from when the story was published until now.</span></div>
            <div class="row start gap-8"><${Icon} name="notifications_active" class="gold" /><span>High-impact stories about your coins also arrive as alerts (bell icon and Telegram).</span></div>
          </div>
        <//>
      </div>
    </div>
  </div>`;
}

/** Compact headlines for the Terminal sidebar. */
export function NewsMini({ asset }) {
  const s = useT();
  const items = s.news.items.filter((n) => (n.assets || []).includes(asset) || n.scope === 'market').slice(0, 5);
  return html`<${Panel} title=${`${asset} news`} icon="newspaper" action=${html`<a class="xs" href="#/news">All news →</a>`}>
    <div class="panel-body news-mini">
      ${items.length ? html`<ul>${items.map((n) => html`<li key=${n.id}>
        <div class="row gap-6 xs muted"><span class=${`badge ${SENT_TONE[n.sentimentLabel] || ''}`}>${n.sentimentLabel || 'neutral'}</span>${n.impact === 'high' ? html`<span class="badge amber">high</span>` : ''}<span>${n.source} · ${n.published ? timeAgo(n.published) : ''}</span></div>
        <a href=${n.link} target="_blank" rel="noopener noreferrer" class="small">${n.title}</a>
      </li>`)}</ul>` : html`<p class="xs muted">${s.news.status === 'error' ? s.news.error : 'Loading headlines…'}</p>`}
    </div>
  <//>`;
}
