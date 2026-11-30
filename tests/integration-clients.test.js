import { eq, ok } from './assert.js';
import { createDb } from '../worker/lib/db.js';
import { createDelta } from '../worker/lib/delta.js';
import { createNotifier } from '../worker/lib/notify.js';
import { createX } from '../worker/lib/x.js';

const response = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  async text() { return typeof body === 'string' ? body : JSON.stringify(body); },
  async json() { return body; },
  headers: { get() { return null; } },
});

function hangingFetch(_url, { signal }) {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  });
}

async function rejects(fn, pattern) {
  try {
    await fn();
  } catch (error) {
    ok(pattern.test(error.message), `unexpected error: ${error.message}`);
    return error;
  }
  throw new Error('expected operation to reject');
}

const tests = [
  { name: 'Delta REST requests return parsed results', async fn() {
    const delta = createDelta({ fetchImpl: async () => response(200, { success: true, result: [{ symbol: 'BTCUSD' }] }) });
    eq(await delta.publicGet('/v2/tickers'), [{ symbol: 'BTCUSD' }]);
  } },
  { name: 'Delta write timeout is bounded and warns against blind order retries', async fn() {
    let calls = 0;
    const delta = createDelta({
      apiKey: 'key',
      apiSecret: 'secret',
      timeoutMs: 5,
      fetchImpl: (...args) => { calls++; return hangingFetch(...args); },
    });
    const error = await rejects(() => delta.post('/v2/orders', { size: 1 }), /may have accepted the request.*reconcile orders before retrying/);
    eq(error.code, 'ETIMEDOUT');
    eq(calls, 1, 'order submission is not retried');
  } },
  { name: 'Supabase worker client bounds requests and parses responses', async fn() {
    const db = createDb({ url: 'https://project.supabase.co/', key: 'secret', fetchImpl: async () => response(200, '[{"id":"one"}]') });
    eq(await db.select('trade_settings'), [{ id: 'one' }]);
  } },
  { name: 'Supabase write timeout warns that the write may have completed', async fn() {
    const db = createDb({ url: 'https://project.supabase.co', key: 'secret', timeoutMs: 5, fetchImpl: hangingFetch });
    const error = await rejects(() => db.insert('trade_events', { kind: 'test' }), /write may have completed.*reconcile before retrying/);
    eq(error.code, 'ETIMEDOUT');
  } },
  { name: 'X search validates handles and ignores malformed entries', async fn() {
    let requestedUrl = '';
    const x = createX({
      bearer: 'test',
      fetchImpl: async (url) => { requestedUrl = url; return response(200, { data: [], meta: {} }); },
    });
    const result = await x.recentFromUsers(['@good_name', 'bad name', 'verylonghandle123456']);
    eq(result, { tweets: [], newestId: null });
    const query = new URL(requestedUrl).searchParams.get('query');
    ok(query.includes('from:good_name'));
    ok(!query.includes('bad'));
  } },
  { name: 'X request timeout is surfaced to the worker', async fn() {
    const x = createX({ bearer: 'test', timeoutMs: 5, fetchImpl: hangingFetch });
    const error = await rejects(() => x.recentFromUsers(['good_name']), /X API request timed out/);
    eq(error.code, 'ETIMEDOUT');
  } },
  { name: 'Telegram API rejection is not reported as a successful send', async fn() {
    const notifier = createNotifier({ token: 'test', fetchImpl: async () => response(200, { ok: false }) });
    await rejects(() => notifier.send('42', 'hello'), /Telegram rejected the message/);
  } },
  { name: 'Telegram success is confirmed from the API response', async fn() {
    const notifier = createNotifier({ token: 'test', fetchImpl: async () => response(200, { ok: true, result: { message_id: 1 } }) });
    eq(await notifier.send('42', 'hello'), true);
  } },
];

export default { name: 'integration-clients', tests };
