// GET /api/news → the latest crypto + macro headlines from public RSS/Atom feeds (no API keys), each tagged
// with the assets it touches, bullish/bearish sentiment, likely impact and a one-line expected effect.
// The analysis lives in public/trade/js/core/news.js so the browser can re-run it on these items.
//
// Query:  ?brief=1  also asks an OpenAI-compatible LLM for a short market brief (only if LLM_API_KEY is set).
// Reply:  { updatedAt, nextUpdateAt, items, sources: [{ id, name, ok, count, error? }],
//           brief?, briefAt?, briefError?, stale? }
// Env:    LLM_API_KEY, LLM_BASE_URL (default: Gemini's OpenAI endpoint), LLM_MODEL (default: gemini-2.5-flash)
// Cache:  feeds are fetched at most once per 5 minutes per function instance (and the LLM is called at most
//         once per 5 minutes); the CDN caches responses too (s-maxage=300, stale-while-revalidate=600).
// Failure: a failing feed is reported in `sources`; only when every feed fails do we answer 502
//          (or the last good payload, marked `stale`, if this instance has one from the past hour).
import { FEEDS, NEWS_ASSETS, parseFeed, analyzeAll, briefPrompt } from '../public/trade/js/core/news.js';

const TTL_MS = 5 * 60 * 1000;
const STALE_MAX_MS = 60 * 60 * 1000;
const FEED_TIMEOUT_MS = 6000;
const LLM_TIMEOUT_MS = 9000;
const MAX_ITEMS = 80;
const MAX_AGE_MS = 72 * 3600 * 1000;
const FUTURE_SKEW_MS = 2 * 3600 * 1000;
const PER_FEED_MAX = 25; // keeps one busy source (Google News returns 100) from crowding out the rest
const MAX_FEED_CHARS = 2_000_000;
const BRIEF_ITEMS = 30;
const DEFAULT_LLM_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';
const DEFAULT_LLM_MODEL = 'gemini-2.5-flash';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5';
const CACHE_OK = 'public, s-maxage=300, stale-while-revalidate=600';
const CACHE_STALE = 'public, s-maxage=60';
const NO_STORE = 'no-store';

const iso = (ms) => new Date(ms).toISOString();

function send(res, status, obj, cacheControl, headOnly = false) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  res.end(headOnly ? '' : JSON.stringify(obj));
}

function readQuery(req) {
  if (req && req.query && typeof req.query === 'object') return req.query;
  const decode = (s) => {
    try {
      return decodeURIComponent(s.replace(/\+/g, ' '));
    } catch {
      return s;
    }
  };
  const qs = String((req && req.url) || '').split('#')[0].split('?')[1] || '';
  return Object.fromEntries(qs.split('&').filter(Boolean).map((kv) => {
    const i = kv.indexOf('=');
    return i < 0 ? [decode(kv), ''] : [decode(kv.slice(0, i)), decode(kv.slice(i + 1))];
  }));
}

function errText(e, secret) {
  const name = e && e.name;
  let msg = name === 'AbortError' ? 'Request timed out' : String((e && e.message) || e || 'Unknown error');
  if (secret) msg = msg.split(secret).join('***');
  return msg.replace(/\s+/g, ' ').slice(0, 160);
}

/** Run `task(signal)` with a hard deadline: aborts the request and rejects even if fetch ignores the signal. */
function withTimeout(task, ms, label) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (ctrl) ctrl.abort();
      reject(new Error(`${label} timed out after ${ms >= 1000 ? `${ms / 1000}s` : `${ms}ms`}`));
    }, ms);
  });
  const work = Promise.resolve().then(() => task(ctrl ? ctrl.signal : undefined));
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

const newestFirst = (a, b) => (Date.parse(b.published) || 0) - (Date.parse(a.published) || 0);

function contentOf(json) {
  const msg = json && Array.isArray(json.choices) && json.choices[0] && json.choices[0].message;
  const c = msg && msg.content;
  if (typeof c === 'string') return c.trim();
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : (p && p.text) || '')).join('').trim();
  return '';
}

/**
 * Build a news handler. Tests inject a fake fetch/clock/env; production uses the defaults.
 * @param {{ fetchImpl?: Function, now?: (() => number) | number, env?: object, feeds?: object[],
 *           timeoutMs?: number, llmTimeoutMs?: number }} [options]
 */
export function createNewsHandler({ fetchImpl, now, env, feeds = FEEDS, timeoutMs = FEED_TIMEOUT_MS, llmTimeoutMs = LLM_TIMEOUT_MS } = {}) {
  const doFetch = (...args) => (fetchImpl || globalThis.fetch)(...args);
  const clock = typeof now === 'function' ? () => Number(now()) : now != null ? () => Number(now) : () => Date.now();
  const getEnv = () => env || (typeof process !== 'undefined' && process.env) || {};
  let cache = null; // { at, payload }
  let inflight = null;
  let briefCache = null; // { at, result }
  let briefInflight = null;

  async function loadFeed(feed) {
    const base = { id: feed.id, name: feed.name };
    try {
      const xml = await withTimeout(async (signal) => {
        const r = await doFetch(feed.url, {
          method: 'GET',
          redirect: 'follow',
          signal,
          headers: { 'User-Agent': USER_AGENT, Accept: FEED_ACCEPT, 'Accept-Language': 'en-US,en;q=0.9' },
        });
        if (!r || !r.ok) throw new Error(`HTTP ${r ? r.status : 'error'}`);
        return String(await r.text());
      }, timeoutMs, 'Feed');
      if (!/<(?:rss|feed|rdf:RDF)[\s>]/i.test(xml.slice(0, 20000))) throw new Error('Not an RSS/Atom feed');
      const items = parseFeed(xml.slice(0, MAX_FEED_CHARS), feed);
      return { items: items.sort(newestFirst).slice(0, PER_FEED_MAX), source: { ...base, ok: true, count: items.length } };
    } catch (e) {
      return { items: [], source: { ...base, ok: false, count: 0, error: errText(e) } };
    }
  }

  async function refresh(t) {
    const results = await Promise.all(feeds.map(loadFeed));
    const sources = results.map((r) => r.source);
    if (!sources.some((s) => s.ok)) {
      const err = new Error('All news feeds failed');
      err.sources = sources;
      throw err;
    }
    const recent = results.flatMap((r) => r.items).filter((it) => {
      const ms = Date.parse(it.published);
      return Number.isFinite(ms) && ms >= t - MAX_AGE_MS && ms <= t + FUTURE_SKEW_MS;
    });
    // Items with no link to crypto or macro (e.g. a crypto site's AI stories) are dropped.
    const items = analyzeAll(recent, { assets: NEWS_ASSETS }).filter((it) => it.scope !== 'none').slice(0, MAX_ITEMS);
    return { updatedAt: iso(t), nextUpdateAt: iso(t + TTL_MS), items, sources };
  }

  async function getNews() {
    const t = clock();
    if (cache && t >= cache.at && t - cache.at < TTL_MS) return cache.payload;
    if (!inflight) {
      inflight = refresh(t)
        .then((payload) => {
          cache = { at: t, payload };
          return payload;
        })
        .finally(() => {
          inflight = null;
        });
    }
    try {
      return await inflight;
    } catch (e) {
      if (cache && t - cache.at < STALE_MAX_MS) return { ...cache.payload, stale: true };
      throw e;
    }
  }

  async function callLlm(items, e, key) {
    const base = String(e.LLM_BASE_URL || DEFAULT_LLM_BASE).trim().replace(/\/+$/, '');
    const model = String(e.LLM_MODEL || DEFAULT_LLM_MODEL).trim();
    const { system, user } = briefPrompt(items, { assets: NEWS_ASSETS, max: BRIEF_ITEMS });
    const text = await withTimeout(async (signal) => {
      const r = await doFetch(`${base}/chat/completions`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          temperature: 0.3,
        }),
      });
      const body = String(await r.text());
      if (!r.ok) throw new Error(`LLM HTTP ${r.status}: ${body.slice(0, 120)}`);
      return body;
    }, llmTimeoutMs, 'LLM');
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('LLM returned invalid JSON');
    }
    const content = contentOf(json);
    if (!content) throw new Error('LLM returned an empty brief');
    return content.slice(0, 4000);
  }

  // At most one LLM call per 5-minute window per instance; failures are cached for the window too.
  async function getBrief(payload) {
    const e = getEnv();
    const key = String(e.LLM_API_KEY || '').trim();
    if (!key) return { briefError: 'AI brief is off: set LLM_API_KEY to enable it' };
    const t = clock();
    if (briefCache && t >= briefCache.at && t - briefCache.at < TTL_MS) return briefCache.result;
    if (!briefInflight) {
      briefInflight = callLlm(payload.items, e, key)
        .then((brief) => ({ brief, briefAt: iso(t) }), (err) => ({ briefError: errText(err, key) }))
        .then((result) => {
          briefCache = { at: t, result };
          return result;
        })
        .finally(() => {
          briefInflight = null;
        });
    }
    return briefInflight;
  }

  return async function newsHandler(req, res) {
    const method = String((req && req.method) || 'GET').toUpperCase();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Cache-Control', NO_STORE);
      return res.end();
    }
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD, OPTIONS');
      return send(res, 405, { error: 'Use GET' }, NO_STORE);
    }
    const headOnly = method === 'HEAD';
    try {
      let payload;
      try {
        payload = await getNews();
      } catch (e) {
        return send(res, 502, { error: 'All news feeds failed — try again shortly', sources: e.sources || [] }, NO_STORE, headOnly);
      }
      const q = readQuery(req);
      const flag = Array.isArray(q.brief) ? q.brief[0] : q.brief;
      const body = /^(?:1|true|yes|on)$/i.test(String(flag ?? '')) ? { ...payload, ...(await getBrief(payload)) } : payload;
      return send(res, 200, body, payload.stale ? CACHE_STALE : CACHE_OK, headOnly);
    } catch (e) {
      console.error('[artha-news]', e);
      return send(res, 500, { error: 'News service error', detail: errText(e) }, NO_STORE, headOnly);
    }
  };
}

const defaultHandler = createNewsHandler();

export default async function handler(req, res) {
  return defaultHandler(req, res);
}
