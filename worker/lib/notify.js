// Optional Telegram notifications.
export function createNotifier({ token, fetchImpl = (...a) => fetch(...a) } = {}) {
  const configured = !!token;
  async function send(chatId, text) {
    if (!configured || !chatId) return false;
    const r = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 3900), disable_web_page_preview: true }),
    });
    return r.ok;
  }
  return { configured, send };
}
