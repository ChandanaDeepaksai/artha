// Optional Telegram notifications.
import { fetchWithTimeout } from './http.js';

export function createNotifier({ token, fetchImpl: rawFetchImpl = (...a) => fetch(...a), timeoutMs = 10000 } = {}) {
  const configured = !!token;
  const fetchImpl = (url, options) => fetchWithTimeout(rawFetchImpl, url, options, { timeoutMs, message: `Telegram send timed out after ${timeoutMs}ms` });
  async function send(chatId, text) {
    if (!configured || !chatId) return false;
    const r = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 3900), disable_web_page_preview: true }),
    });
    if (!r.ok) throw new Error(`Telegram send failed with HTTP ${r.status}`);
    const result = await r.json();
    if (!result || result.ok !== true) throw new Error('Telegram rejected the message');
    return true;
  }
  return { configured, send };
}
