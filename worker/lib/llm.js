// Any OpenAI-compatible chat API (OpenAI, Gemini's OpenAI endpoint, Groq, OpenRouter, a local model …).
export function createLlm({ baseUrl, apiKey, model, fetchImpl = (...a) => fetch(...a), timeoutMs = 12000 } = {}) {
  const configured = !!(apiKey && model && baseUrl);

  async function json({ system, user, schema }) {
    if (!configured) throw new Error('LLM not configured');
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const r = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        signal: ctrl ? ctrl.signal : undefined,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: `${system}\n\nRespond with ONLY a JSON object matching this JSON schema:\n${JSON.stringify(schema)}` },
            { role: 'user', content: user },
          ],
        }),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`LLM ${r.status}: ${text.slice(0, 200)}`);
      const j = JSON.parse(text);
      const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      return parseJsonLoose(content);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return { configured, model, json };
}

export function parseJsonLoose(s) {
  if (s && typeof s === 'object') return s;
  const str = String(s || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(str); } catch { /* try to extract */ }
  const a = str.indexOf('{');
  const b = str.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(str.slice(a, b + 1));
  throw new Error('LLM returned no JSON');
}
