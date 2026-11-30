// X (Twitter) API v2 — recent search for posts from the followed accounts.
// Pay-per-use pricing: you are billed per post returned, so polling with since_id is cheap.
import { fetchWithTimeout } from './http.js';

export function createX({ bearer, fetchImpl: rawFetchImpl = (...a) => fetch(...a), base = 'https://api.x.com/2', timeoutMs = 10000 } = {}) {
  const configured = !!bearer;
  const fetchImpl = (url, options) => fetchWithTimeout(rawFetchImpl, url, options, { timeoutMs, message: `X API request timed out after ${timeoutMs}ms` });

  async function recentFromUsers(handles, { sinceId, startTime } = {}) {
    if (!configured) throw new Error('X_BEARER_TOKEN not configured');
    const list = (Array.isArray(handles) ? handles : [])
      .map((h) => String(h).replace(/^@/, ''))
      .filter((h) => /^[A-Za-z0-9_]{1,15}$/.test(h));
    if (!list.length) return { tweets: [], newestId: null };
    const params = new URLSearchParams({
      query: `(${list.map((h) => `from:${h}`).join(' OR ')}) -is:retweet`,
      max_results: '25',
      'tweet.fields': 'created_at,author_id,conversation_id,referenced_tweets,note_tweet',
      expansions: 'author_id,referenced_tweets.id',
      'user.fields': 'username',
    });
    if (sinceId) params.set('since_id', sinceId);
    else if (startTime) params.set('start_time', startTime);
    const r = await fetchImpl(`${base}/tweets/search/recent?${params}`, { headers: { Authorization: `Bearer ${bearer}` } });
    if (r.status === 429) {
      const reset = Number(r.headers && r.headers.get ? r.headers.get('x-rate-limit-reset') : 0);
      const e = new Error('X API rate limit reached');
      e.retryAt = reset ? reset * 1000 : Date.now() + 60000;
      throw e;
    }
    const text = await r.text();
    if (!r.ok) throw new Error(`X API ${r.status}: ${text.slice(0, 200)}`);
    const j = JSON.parse(text || '{}');
    const users = Object.fromEntries(((j.includes && j.includes.users) || []).map((u) => [u.id, u.username]));
    const refs = Object.fromEntries(((j.includes && j.includes.tweets) || []).map((t) => [t.id, t]));
    const tweets = (j.data || []).map((t) => {
      const ref = (type) => (t.referenced_tweets || []).find((x) => x.type === type);
      const replied = ref('replied_to');
      const quoted = ref('quoted');
      const author = users[t.author_id] || t.author_id;
      return {
        id: t.id,
        author,
        text: (t.note_tweet && t.note_tweet.text) || t.text || '',
        created_at: t.created_at,
        conversation_id: t.conversation_id || null,
        in_reply_to_id: replied ? replied.id : null,
        quoted_text: quoted && refs[quoted.id] ? refs[quoted.id].text : null,
        url: `https://x.com/${author}/status/${t.id}`,
      };
    }).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    return { tweets, newestId: (j.meta && j.meta.newest_id) || null };
  }

  return { configured, recentFromUsers };
}
