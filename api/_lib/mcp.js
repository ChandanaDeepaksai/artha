// Minimal MCP (Model Context Protocol) Streamable-HTTP client plus the OAuth 2.1 helpers (PKCE, Dynamic
// Client Registration, token exchange / refresh) used by /api/deals. It talks ONLY to the official Swiggy and
// Zomato MCP servers, with the user's own OAuth token. Vercel does not turn files under api/_lib into
// functions (underscore prefix). Pure ESM with no Node-only imports, so the browser test suite can load it.

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const CALL_TIMEOUT_MS = 12 * 1000;
export const SESSION_TTL_MS = 30 * 60 * 1000;
const CLIENT_INFO = { name: 'artha-deals', version: '1.0.0' };
const MAX_SESSIONS = 2000;

/** Official endpoints. Swiggy Food, Instamart, Dineout and Scenes share one Swiggy login. */
export const MCP_SERVERS = {
  food: 'https://mcp.swiggy.com/food',
  im: 'https://mcp.swiggy.com/im',
  dineout: 'https://mcp.swiggy.com/dineout',
  scenes: 'https://mcp.swiggy.com/scenes',
  zomato: 'https://mcp-server.zomato.com/mcp',
};

export const OAUTH = {
  swiggy: {
    name: 'Swiggy',
    register: 'https://mcp.swiggy.com/auth/register',
    authorize: 'https://mcp.swiggy.com/auth/authorize',
    token: 'https://mcp.swiggy.com/auth/token',
    revoke: 'https://mcp.swiggy.com/auth/logout',
    scope: 'mcp:tools',
    tokenFormat: 'json', // Swiggy's docs show a JSON token body
  },
  zomato: {
    name: 'Zomato',
    register: 'https://mcp-server.zomato.com/register',
    authorize: 'https://mcp-server.zomato.com/authorize',
    token: 'https://mcp-server.zomato.com/token',
    revoke: null,
    scope: 'mcp:tools',
    tokenFormat: 'form', // standard OAuth form encoding (falls back to JSON)
  },
};

/** Error with a `kind`: auth · forbidden · session · rate · timeout · network · upstream · tool · oauth. */
export class McpError extends Error {
  constructor(message, { kind = 'upstream', status = 0, code = null, retryAfter = null, oauthError = null } = {}) {
    super(message);
    this.name = 'McpError';
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.oauthError = oauthError;
  }
}

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

function headerOf(headers, name) {
  if (!headers) return '';
  const v = typeof headers.get === 'function' ? headers.get(name) : headers[name] ?? headers[name.toLowerCase()];
  return v == null ? '' : String(v);
}

function safeJson(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

/** Removes anything that looks like a token or key from a message before it is logged or shown. */
export function scrub(message) {
  return String(message == null ? '' : message)
    .replace(/eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}/g, '[token]')
    .replace(/\b(?:Bearer|token|key|secret)\s*[:=]?\s*[\w.~+/-]{16,}/gi, '[redacted]')
    .replace(/\b[\w-]{48,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/**
 * Reads a response body. For an SSE reply to JSON-RPC request `rpcId`, stops as soon as that response has
 * arrived (a Streamable-HTTP server may keep the stream open afterwards).
 */
async function readText(r, rpcId) {
  const body = r.body;
  if (rpcId == null || !/event-stream/i.test(headerOf(r.headers, 'content-type')) || !body || typeof body.getReader !== 'function') {
    return typeof r.text === 'function' ? r.text() : '';
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let all = '';
  let scanned = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    all += typeof value === 'string' ? value : decoder.decode(value, { stream: true });
    const end = Math.max(all.lastIndexOf('\n\n'), all.lastIndexOf('\r\n\r\n'));
    if (end > scanned) {
      scanned = end;
      const hit = pickRpcResponse(parseSseMessages(all.slice(0, end + 2)), rpcId);
      if (hit && hit.id === rpcId) {
        const p = reader.cancel();
        if (p && typeof p.catch === 'function') p.catch(() => {});
        return all;
      }
    }
  }
  return all + decoder.decode();
}

/**
 * fetch with a per-call timeout (and an optional outer abort signal). Reads the whole body (or, with `rpcId`,
 * an SSE body up to that JSON-RPC response). → { status, ok, headers, text } — throws McpError 'timeout' | 'network'.
 */
export async function fetchText(fetchImpl, url, init = {}, { timeoutMs = CALL_TIMEOUT_MS, signal, rpcId } = {}) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), Math.max(1, timeoutMs));
  try {
    const r = await fetchImpl(url, { ...init, signal: ctrl.signal });
    const text = await readText(r, rpcId);
    return { status: r.status, ok: r.status >= 200 && r.status < 300, headers: r.headers, text: text || '' };
  } catch (e) {
    if (ctrl.signal.aborted) throw new McpError('The request timed out', { kind: 'timeout' });
    throw new McpError(scrub((e && e.message) || e) || 'Network error', { kind: 'network' });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// ---------------------------------------------------------------- JSON-RPC over Streamable HTTP

/** Every JSON message in a server-sent-event body (multi-line `data:` fields are joined with "\n"). */
export function parseSseMessages(text) {
  const out = [];
  let data = [];
  const flush = () => {
    if (!data.length) return;
    const raw = data.join('\n');
    data = [];
    const j = safeJson(raw);
    if (j != null) out.push(j);
  };
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line === '') flush();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  flush();
  return out;
}

/** The JSON-RPC response for `id` (streams may carry notifications first), else the first response. */
export function pickRpcResponse(messages, id) {
  const list = (Array.isArray(messages) ? messages : [messages]).flat().filter(isObj);
  const isResponse = (m) => 'result' in m || 'error' in m;
  return list.find((m) => m.id === id && isResponse(m)) || list.find(isResponse) || null;
}

/** Parses a JSON or SSE response body into the JSON-RPC response message for `id`. */
export function parseRpcBody(text, contentType, id) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/event-stream/i.test(contentType || '') || (!/^[[{]/.test(t) && /^(?:data|event|id|retry):|^:/m.test(t))) {
    return pickRpcResponse(parseSseMessages(t), id);
  }
  const j = safeJson(t);
  return j != null ? pickRpcResponse(j, id) : pickRpcResponse(parseSseMessages(t), id);
}

function toolFailure(p) {
  if (!isObj(p)) return null;
  if (p.success === false || p.successful === false) {
    const e = p.error;
    const msg = (isObj(e) ? e.message : e) || p.error_message || p.message || p.statusMessage || p.titleMessage;
    return typeof msg === 'string' && msg ? msg : 'The tool call failed';
  }
  if (p.error_code && p.error_message) return String(p.error_message);
  return null;
}

/** Unwraps the `{ success, data, message }` envelope (keeping fields next to `data`) and FastMCP `{ result }`. */
export function unwrapEnvelope(payload) {
  let v = payload;
  if (isObj(v) && Object.keys(v).length === 1 && 'result' in v) v = v.result;
  if (isObj(v) && 'data' in v && ('success' in v || Object.keys(v).length === 1)) {
    const { success, message, data, ...siblings } = v; // eslint-disable-line no-unused-vars
    if (isObj(data)) return { ...siblings, ...data };
    return data === undefined || data === null ? siblings : data;
  }
  return v;
}

/**
 * Machine-readable data of an MCP CallToolResult: `structuredContent` when present, else the JSON envelope in
 * the first text block. Throws McpError kind 'tool' for failed calls (isError or `success: false`).
 */
export function readToolData(result) {
  if (!isObj(result)) throw new McpError('The tool returned nothing', { kind: 'tool' });
  const structured = isObj(result.structuredContent) ? result.structuredContent : null;
  const block = Array.isArray(result.content) ? result.content.find((b) => b && b.type === 'text' && typeof b.text === 'string') : null;
  const text = block ? block.text : '';
  const envelope = text ? safeJson(text) : null;
  const failure = toolFailure(structured) || toolFailure(envelope);
  if (result.isError || failure) {
    const msg = failure || (isObj(envelope) && (envelope.message || envelope.error_message)) || text || 'The tool call failed';
    throw new McpError(scrub(msg), { kind: 'tool' });
  }
  if (structured && Object.keys(structured).length) return unwrapEnvelope(structured);
  if (envelope != null && typeof envelope === 'object') return unwrapEnvelope(envelope);
  throw new McpError('The tool returned no machine-readable data', { kind: 'tool' });
}

let rpcSeq = 0;
const nextId = () => (rpcSeq = (rpcSeq + 1) % 1e9) || (rpcSeq = 1);

function httpMessage(r) {
  const j = safeJson(r.text);
  const m = j && (j.error_description || (isObj(j.error) ? j.error.message : j.error) || j.message);
  return scrub(typeof m === 'string' && m ? m : r.text.slice(0, 200));
}

async function rpc(opts, method, params, session, { notification = false } = {}) {
  const { fetchImpl, url, token, timeoutMs = CALL_TIMEOUT_MS, signal } = opts;
  const id = notification ? undefined : nextId();
  const body = notification ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', id, method, params: params || {} };
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${token}`,
  };
  if (session && session.protocolVersion) headers['MCP-Protocol-Version'] = session.protocolVersion;
  if (session && session.sessionId) headers['Mcp-Session-Id'] = session.sessionId;
  const r = await fetchText(fetchImpl, url, { method: 'POST', headers, body: JSON.stringify(body) }, { timeoutMs, signal, rpcId: id });
  if (r.status === 401 || r.status === 419) throw new McpError('Not authorised', { kind: 'auth', status: r.status });
  if (r.status === 403) throw new McpError(httpMessage(r) || 'Forbidden', { kind: 'forbidden', status: 403 });
  if (r.status === 429) {
    const ra = Number(headerOf(r.headers, 'retry-after'));
    throw new McpError('Too many requests', { kind: 'rate', status: 429, retryAfter: Number.isFinite(ra) ? ra : null });
  }
  if (r.status === 404 && session && session.sessionId) throw new McpError('The MCP session expired', { kind: 'session', status: 404 });
  if (notification) return null; // 202 Accepted — nothing to read
  if (r.status >= 500) throw new McpError(httpMessage(r) || `HTTP ${r.status}`, { kind: 'upstream', status: r.status });
  const msg = parseRpcBody(r.text, headerOf(r.headers, 'content-type'), id);
  if (!msg) {
    if (r.status >= 400 && session && /session/i.test(r.text)) throw new McpError('The MCP session expired', { kind: 'session', status: r.status });
    throw new McpError(r.status >= 400 ? httpMessage(r) || `HTTP ${r.status}` : 'Empty response', { kind: 'upstream', status: r.status });
  }
  if (msg.error) {
    const code = Number(msg.error.code);
    const text = scrub(msg.error.message || '');
    if (code === -32001 || /unauthori[sz]ed|unauthenticated|invalid[_ ]token|token (?:has )?expired/i.test(text)) throw new McpError(text || 'Not authorised', { kind: 'auth', code });
    if (code === -32003) throw new McpError(text || 'Forbidden', { kind: 'forbidden', code });
    if (code === -32000 && /too many|rate/i.test(text)) throw new McpError(text, { kind: 'rate', code });
    if (session && /session|not initiali[sz]ed/i.test(text)) throw new McpError(text, { kind: 'session', code });
    throw new McpError(text || `Error ${code}`, { kind: 'upstream', code });
  }
  return { result: msg.result, headers: r.headers };
}

/** initialize → capture Mcp-Session-Id + negotiated version → notifications/initialized. */
export async function mcpInitialize(opts) {
  const now = opts.now || Date.now;
  const { result, headers } = await rpc(opts, 'initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO }, null);
  const sid = headerOf(headers, 'mcp-session-id');
  const session = {
    sessionId: sid && sid.length <= 512 && /^[\x21-\x7e]+$/.test(sid) ? sid : null,
    protocolVersion: (isObj(result) && typeof result.protocolVersion === 'string' && /^[\w.-]{4,20}$/.test(result.protocolVersion) && result.protocolVersion) || MCP_PROTOCOL_VERSION,
    at: now(),
  };
  try {
    await rpc(opts, 'notifications/initialized', null, session, { notification: true });
  } catch (e) {
    if (e.kind === 'auth') throw e; // anything else is harmless for stateless servers
  }
  return session;
}

/**
 * tools/call with a cached handshake. `sessions` (a Map) keeps the initialize state per user + server for the
 * life of a warm instance (Swiggy asks clients not to re-initialize per tool call); an expired session is
 * re-initialized once. Returns the tool's data (see readToolData), or { data, text } with `withText` (text =
 * the result's text blocks, e.g. Scenes' "Location context: latitude=…" line). Auth failures are kind 'auth'.
 */
export async function mcpCallTool({ fetchImpl, url, token, name, args, sessions, sessionKey, timeoutMs, signal, now = Date.now, withText = false }) {
  const opts = { fetchImpl, url, token, timeoutMs, signal, now };
  const key = sessionKey || url;
  let session = sessions ? sessions.get(key) : null;
  if (session && now() - session.at > SESSION_TTL_MS) {
    sessions.delete(key);
    session = null;
  }
  let fresh = false;
  const remember = (s) => {
    if (!sessions) return;
    sessions.set(key, s);
    if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  };
  if (!session) {
    session = await mcpInitialize(opts);
    fresh = true;
    remember(session);
  }
  const call = () => rpc(opts, 'tools/call', { name, arguments: args || {} }, session);
  let out;
  try {
    out = await call();
  } catch (e) {
    if (e.kind === 'auth' && sessions) sessions.delete(key);
    if (e.kind !== 'session' || fresh) throw e;
    if (sessions) sessions.delete(key);
    session = await mcpInitialize(opts);
    remember(session);
    out = await call();
  }
  const data = readToolData(out.result);
  if (!withText) return data;
  const blocks = isObj(out.result) && Array.isArray(out.result.content) ? out.result.content : [];
  return { data, text: blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') };
}

// ---------------------------------------------------------------- OAuth 2.1 (PKCE, DCR)

function oauthFailure(j, r, fallback) {
  const code = j && typeof j.error === 'string' ? j.error : null;
  const desc = j && (j.error_description || j.message || (isObj(j.error) ? j.error.message : null));
  return new McpError(scrub(desc || code || fallback || `HTTP ${r.status}`), { kind: 'oauth', status: r.status, oauthError: code });
}

/** RFC 7591 Dynamic Client Registration as a public client (PKCE, no secret). → { clientId, clientSecret|null } */
export async function registerClient({ fetchImpl, platform, redirectUri, clientName = 'Artha', signal, timeoutMs }) {
  const cfg = OAUTH[platform];
  const r = await fetchText(fetchImpl, cfg.register, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: cfg.scope,
    }),
  }, { signal, timeoutMs });
  const j = safeJson(r.text);
  if (!r.ok || !isObj(j) || typeof j.client_id !== 'string' || !j.client_id) throw oauthFailure(j, r, 'Registration failed');
  return { clientId: j.client_id, clientSecret: typeof j.client_secret === 'string' && j.client_secret ? j.client_secret : null };
}

/** The authorization URL the browser opens (PKCE S256; the browser keeps the verifier and checks `state`). */
export function authorizeUrl({ platform, clientId, redirectUri, codeChallenge, state }) {
  const cfg = OAUTH[platform];
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    scope: cfg.scope,
  });
  return `${cfg.authorize}?${q.toString()}`;
}

/**
 * POST to the token endpoint (authorization_code or refresh_token grant). Tries the platform's documented
 * encoding first and the other one if that is rejected as malformed; `invalid_grant` is final.
 * → { accessToken, refreshToken|null, expiresIn|null }
 */
export async function tokenRequest({ fetchImpl, platform, params, signal, timeoutMs }) {
  const cfg = OAUTH[platform];
  const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v != null && v !== ''));
  const formats = cfg.tokenFormat === 'json' ? ['json', 'form'] : ['form', 'json'];
  let last = null;
  for (const format of formats) {
    const r = await fetchText(fetchImpl, cfg.token, {
      method: 'POST',
      headers: { 'Content-Type': format === 'json' ? 'application/json' : 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: format === 'json' ? JSON.stringify(clean) : new URLSearchParams(clean).toString(),
    }, { signal, timeoutMs });
    const j = safeJson(r.text);
    if (r.ok && isObj(j) && typeof j.access_token === 'string' && j.access_token) {
      const exp = Number(j.expires_in);
      return {
        accessToken: j.access_token,
        refreshToken: typeof j.refresh_token === 'string' && j.refresh_token ? j.refresh_token : null,
        expiresIn: Number.isFinite(exp) && exp > 0 ? exp : null,
      };
    }
    last = oauthFailure(j, r, 'The token request failed');
    if (r.status >= 500 || ['invalid_grant', 'invalid_client', 'unauthorized_client', 'access_denied'].includes(last.oauthError)) break;
  }
  throw last;
}
