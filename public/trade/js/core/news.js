// Live crypto + macro news engine for Artha Trade (pure ES module; Node 20 and browsers).
//
//   parseFeed(xml, feed)        RSS 2.0 / RSS 1.0 / Atom -> plain items (string/regex based, no XML library)
//   analyzeItem(item, ctx)      assets, topics, sentiment, impact and a one-line "expected effect"
//   analyzeAll(items, ctx)      analyze -> de-duplicate across sources -> newest first
//   marketMood(items, opts)     impact-weighted sentiment over a time window, overall and per asset
//   priceReaction(item, ...)    how price has moved since a headline, from candles
//   briefPrompt(items, opts)    chat messages asking an LLM for a short market brief
//
// Everything is deterministic and never throws on garbage input. The network side lives in
// api/news.js: the feeds send no CORS headers, so browsers cannot fetch them directly.
// Text fields are plain text (tags stripped, entities decoded): render them with textContent.

export const NEWS_ASSETS = ['BTC', 'ETH', 'XRP', 'SOL'];
const ASSET_NAMES = { BTC: 'Bitcoin', ETH: 'Ethereum', XRP: 'XRP', SOL: 'Solana' };

const GNEWS = 'https://news.google.com/rss/search?q=';

/** News sources, all verified reachable without API keys. Google News links are news.google.com redirects. */
export const FEEDS = [
  { id: 'coindesk', name: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss', kind: 'rss' },
  { id: 'cointelegraph', name: 'Cointelegraph', url: 'https://cointelegraph.com/rss', kind: 'rss' },
  { id: 'theblock', name: 'The Block', url: 'https://www.theblock.co/rss.xml', kind: 'rss' },
  { id: 'decrypt', name: 'Decrypt', url: 'https://decrypt.co/feed', kind: 'rss' },
  { id: 'bitcoinmagazine', name: 'Bitcoin Magazine', url: 'https://bitcoinmagazine.com/feed/atom', kind: 'atom' },
  {
    id: 'gnews-crypto',
    name: 'Google News: crypto',
    url: `${GNEWS}bitcoin+OR+ethereum+OR+XRP+OR+solana+OR+crypto+when:1d&hl=en-IN&gl=IN&ceid=IN:en`,
    kind: 'rss',
  },
  {
    id: 'gnews-macro',
    name: 'Google News: macro',
    url: `${GNEWS}Fed+%22rate+cut%22+OR+FOMC+OR+%22Treasury+yields%22+OR+%22US+inflation%22+OR+%22jobs+report%22+when:1d&hl=en-US&gl=US&ceid=US:en`,
    kind: 'rss',
  },
  { id: 'fed', name: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_monetary.xml', kind: 'rss' },
];

// ------------------------------------------------------------------------------------------ helpers

const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const round2 = (x) => {
  const r = Math.round(x * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
};
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const uniq = (xs) => [...new Set(xs)];
const iso = (ms) => new Date(ms).toISOString();

function listJoin(xs, last = 'and') {
  if (!xs.length) return '';
  if (xs.length === 1) return xs[0];
  return `${xs.slice(0, -1).join(', ')} ${last} ${xs[xs.length - 1]}`;
}

function trackedAssets(ctx) {
  const want = isObj(ctx) && Array.isArray(ctx.assets) ? ctx.assets.map((a) => str(a).toUpperCase()) : null;
  const list = want ? NEWS_ASSETS.filter((a) => want.includes(a)) : NEWS_ASSETS;
  return list.length ? list : NEWS_ASSETS;
}

/** Milliseconds since epoch from an ISO string, Date, or seconds/milliseconds number; null if unknown. */
function toMs(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v === 'number') return Number.isFinite(v) ? (Math.abs(v) < 1e11 ? v * 1000 : v) : null;
  const iso8601 = parseDate(v);
  return iso8601 ? Date.parse(iso8601) : null;
}

// ------------------------------------------------------------------------------------- text cleanup

const NAMED = new Map(Object.entries({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  zwnj: '\u200c', zwj: '\u200d', shy: '', ndash: '–', mdash: '—', minus: '−', lsquo: '‘', rsquo: '’', sbquo: '‚',
  ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', hellip: '…', bull: '•',
  middot: '·', prime: '′', Prime: '″', dagger: '†', Dagger: '‡', permil: '‰', trade: '™', copy: '©', reg: '®',
  deg: '°', plusmn: '±', times: '×', divide: '÷', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²',
  sup3: '³', micro: 'µ', para: '¶', sect: '§', cent: '¢', pound: '£', yen: '¥', euro: '€', curren: '¤', iexcl: '¡',
  iquest: '¿', ordf: 'ª', ordm: 'º', not: '¬', macr: '¯', acute: '´', cedil: '¸', uml: '¨', larr: '←', rarr: '→',
  uarr: '↑', darr: '↓', harr: '↔', check: '✓', hearts: '♥', Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã',
  Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë', Igrave: 'Ì',
  Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', Ntilde: 'Ñ', Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö',
  Oslash: 'Ø', Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý', szlig: 'ß', agrave: 'à', aacute: 'á',
  acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê',
  euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô',
  otilde: 'õ', ouml: 'ö', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ',
}));
// Windows-1252 code points that feeds often emit as &#146; and friends.
const CP1252 = new Map([[128, 8364], [130, 8218], [131, 402], [132, 8222], [133, 8230], [134, 8224], [135, 8225],
  [136, 710], [137, 8240], [138, 352], [139, 8249], [140, 338], [142, 381], [145, 8216], [146, 8217], [147, 8220],
  [148, 8221], [149, 8226], [150, 8211], [151, 8212], [152, 732], [153, 8482], [154, 353], [155, 8250], [156, 339],
  [158, 382], [159, 376]]);

/** Decode numeric (&#8217; &#x2019;) and named (&amp; &nbsp; &hellip; ...) entities in one pass. */
export function decodeEntities(input) {
  const s = str(input);
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/g, (m, dec, hex, name) => {
    if (name) return NAMED.get(name) ?? NAMED.get(name.toLowerCase()) ?? m;
    let cp = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    cp = CP1252.get(cp) ?? cp;
    if (!(cp > 0 && cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) return m;
    if (cp < 32 && cp !== 9 && cp !== 10 && cp !== 13) return ' ';
    return String.fromCodePoint(cp);
  });
}

const BLOCK_TAGS = /<\/?(?:p|div|br|li|ul|ol|h[1-6]|tr|td|th|table|blockquote|section|article|figure|figcaption|hr|header|footer|pre|dd|dt)\b[^>]*>/gi;

/** HTML (or plain text) -> one line of plain text: drops scripts/styles/tags, decodes entities, collapses spaces. */
export function cleanText(html) {
  let s = str(html);
  if (!s) return '';
  s = s
    .replace(/<(script|style|noscript|iframe|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(BLOCK_TAGS, ' ')
    .replace(/<\/?[A-Za-z][\w:-]*(?:\s[^>]*)?\/?>/g, '');
  return decodeEntities(s)
    .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]/g, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncate(s, max) {
  if (s.length <= max) return s;
  let cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  if (space > max * 0.6) cut = cut.slice(0, space);
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.replace(/[\s,;:.\-–—]+$/, '')}…`;
}

const startsWithLoose = (s, prefix) => !!prefix && s.toLowerCase().startsWith(prefix.toLowerCase());

/** Plain-text summary without the boilerplate WordPress / Google News wrap around it. */
function makeSummary(html, title, source) {
  let s = cleanText(html);
  if (!s) return '';
  s = s.replace(/^[^\p{L}\p{N}"'“‘$(]+/u, '');
  for (let i = 0; i < 2; i++) {
    if (startsWithLoose(s, title)) s = s.slice(title.length).replace(/^[\s:|·•–—-]+/, '');
    if (startsWithLoose(s, source)) s = s.slice(source.length).replace(/^[\s:|·•–—-]+/, '');
  }
  s = s
    .replace(/\s*(?:The|This) post .{0,400}? (?:first )?appeared (?:first )?on .{0,160}$/i, '')
    .replace(/\s*(?:Continue reading|Read more|Read the full (?:story|article)).{0,160}$/i, '')
    .replace(/\s*\[(?:…|\.\.\.)\]\s*$/, '…')
    .trim();
  const loose = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (!s || loose(s) === loose(source) || loose(s) === loose(title)) return '';
  return truncate(s, 320);
}

// ------------------------------------------------------------------------------------------- dates

const MONTHS = new Map(Object.entries({
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
  january: 0, february: 1, march: 2, april: 3, june: 5, july: 6, august: 7, september: 8, october: 9,
  november: 10, december: 11,
}));
const ZONES = new Map(Object.entries({
  z: 0, ut: 0, utc: 0, gmt: 0, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420,
  akst: -540, akdt: -480, hst: -600, ist: 330, cet: 60, cest: 120, eet: 120, eest: 180, wet: 0, west: 60, bst: 60,
  msk: 180, jst: 540, kst: 540, hkt: 480, sgt: 480, aest: 600, aedt: 660, awst: 480, nzst: 720, nzdt: 780,
}));

function zoneOffset(z) {
  if (!z) return 0;
  const m = /^([+-])(\d{2}):?(\d{2})?$/.exec(z);
  if (m) return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
  return ZONES.get(z.toLowerCase()) ?? 0;
}

function utcFrom(y, mon, d, h, mi, se, ampm, zone) {
  let year = Number(y);
  if (year < 100) year += year < 70 ? 2000 : 1900;
  let hour = Number(h || 0);
  if (ampm) hour = (hour % 12) + (/p/i.test(ampm) ? 12 : 0);
  if (mon < 0 || mon > 11 || d < 1 || d > 31 || hour > 23 || Number(mi || 0) > 59 || Number(se || 0) > 60) return null;
  return Date.UTC(year, mon, Number(d), hour, Number(mi || 0), Number(se || 0)) - zoneOffset(zone) * 60000;
}

const ISO_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|UTC|GMT|[+-]\d{2}(?::?\d{2})?)?$/i;
const DMY_RE = /^(?:[A-Za-z]{2,9}\.?,?\s+)?(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{2,4})(?:,?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?\s*\(?([A-Za-z]{1,5}|[+-]\d{2}:?\d{2})?\)?\s*$/;
const MDY_RE = /^(?:[A-Za-z]{2,9}\.?,?\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:,?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?\s*\(?([A-Za-z]{1,5}|[+-]\d{2}:?\d{2})?\)?\s*$/;

/** Feed date (RFC 822, ISO 8601, epoch) -> ISO string in UTC, or null. Zone-less times are read as UTC. */
export function parseDate(value) {
  if (value == null || value === '') return null;
  let ms = null;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = Math.abs(value) < 1e11 ? value * 1000 : value;
  else {
    const s = str(value).trim();
    if (!s) return null;
    let m;
    if (/^\d{9,13}$/.test(s)) {
      const n = Number(s);
      ms = n < 1e11 ? n * 1000 : n;
    } else if ((m = ISO_RE.exec(s))) {
      const [, y, mo, d, h, mi, se, frac, z] = m;
      const base = utcFrom(y, Number(mo) - 1, Number(d), h, mi, se, null, z || 'Z');
      ms = base == null ? null : base + Math.round(Number(`0.${frac || 0}`) * 1000);
    } else if ((m = DMY_RE.exec(s)) && MONTHS.has(m[2].toLowerCase())) {
      ms = utcFrom(m[3], MONTHS.get(m[2].toLowerCase()), Number(m[1]), m[4], m[5], m[6], m[7], m[8]);
    } else if ((m = MDY_RE.exec(s)) && MONTHS.has(m[1].toLowerCase())) {
      ms = utcFrom(m[3], MONTHS.get(m[1].toLowerCase()), Number(m[2]), m[4], m[5], m[6], m[7], m[8]);
    } else {
      ms = Date.parse(s);
    }
  }
  if (!Number.isFinite(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  return year >= 1995 && year <= 2100 ? iso(ms) : null;
}

// -------------------------------------------------------------------------------------- XML access

const TAG_CACHE = new Map();
function tagRegexes(name) {
  let hit = TAG_CACHE.get(name);
  if (!hit) {
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    hit = { open: new RegExp(`<${n}(?=[\\s/>])([^>]*)>`, 'gi'), close: new RegExp(`</${n}\\s*>`, 'gi') };
    TAG_CACHE.set(name, hit);
  }
  return hit;
}

/** All <name ...>body</name> (or self-closing) elements in a CDATA-masked string. */
function findAll(src, name, limit = Infinity) {
  const { open, close } = tagRegexes(name);
  const out = [];
  open.lastIndex = 0;
  let m;
  while (out.length < limit && (m = open.exec(src))) {
    const attrs = m[1] || '';
    if (/\/\s*$/.test(attrs)) {
      out.push({ attrs: attrs.replace(/\/\s*$/, ''), body: '' });
      continue;
    }
    close.lastIndex = open.lastIndex;
    const c = close.exec(src);
    const end = c ? c.index : src.length;
    out.push({ attrs, body: src.slice(open.lastIndex, end) });
    open.lastIndex = c ? c.index + c[0].length : src.length;
  }
  return out;
}

function attrsOf(s) {
  const out = new Map();
  str(s).replace(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_, k, a, b) => {
    out.set(k.toLowerCase(), decodeEntities(a ?? b ?? '').trim());
    return '';
  });
  return out;
}

/** Element body -> its text value: entities decoded outside CDATA, CDATA kept literally. */
function textValue(raw, parts) {
  let out = '';
  let last = 0;
  const re = /\u0001(\d+)\u0002/g;
  let m;
  while ((m = re.exec(raw))) {
    out += decodeEntities(raw.slice(last, m.index)) + (parts[Number(m[1])] ?? '');
    last = m.index + m[0].length;
  }
  return out + decodeEntities(raw.slice(last));
}

function firstText(block, parts, names) {
  for (const n of names) {
    for (const el of findAll(block, n, 4)) {
      const v = textValue(el.body, parts);
      if (v.trim()) return v;
    }
  }
  return '';
}

function safeUrl(u) {
  const s = str(u).trim();
  if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
  if (/^\/\/[^\s"'<>]+$/.test(s)) return `https:${s}`;
  return null;
}

const IMG_EXT = /\.(?:jpe?g|png|gif|webp|avif)(?:[?#@]|$)/i;

function pickImage(block, htmls) {
  for (const el of findAll(block, 'media:content', 8)) {
    const a = attrsOf(el.attrs);
    const type = a.get('type') || '';
    const medium = a.get('medium') || '';
    const looksImage = medium === 'image' || type.startsWith('image/') || (!medium && !type && IMG_EXT.test(a.get('url') || ''));
    const url = looksImage && safeUrl(a.get('url'));
    if (url) return url;
  }
  for (const el of findAll(block, 'media:thumbnail', 4)) {
    const url = safeUrl(attrsOf(el.attrs).get('url'));
    if (url) return url;
  }
  for (const el of findAll(block, 'enclosure', 4)) {
    const a = attrsOf(el.attrs);
    const type = a.get('type') || '';
    const url = (type.startsWith('image/') || (!type && IMG_EXT.test(a.get('url') || ''))) && safeUrl(a.get('url'));
    if (url) return url;
  }
  for (const el of findAll(block, 'link', 8)) {
    const a = attrsOf(el.attrs);
    const url = a.get('rel') === 'enclosure' && (a.get('type') || '').startsWith('image/') && safeUrl(a.get('href'));
    if (url) return url;
  }
  for (const html of htmls) {
    const m = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(html || '');
    const url = m && safeUrl(decodeEntities(m[1] || m[2] || m[3]));
    if (url) return url;
  }
  return null;
}

function categoriesOf(block, parts) {
  const out = [];
  for (const el of findAll(block, 'category', 20)) {
    const a = attrsOf(el.attrs);
    const v = cleanText(textValue(el.body, parts)) || a.get('label') || a.get('term') || '';
    if (v && v.length <= 80) out.push(v);
  }
  return uniq(out).slice(0, 12);
}

function isGoogleNews(feed, link) {
  return /(^|\.)news\.google\.com/i.test(str(feed.url).replace(/^https?:\/\//i, '')) || /^https?:\/\/news\.google\.com\//i.test(link);
}

function buildItem({ title, link, published, summaryHtml, contentHtml, image, categories, source, feed, gsource }) {
  let cleanTitle = cleanText(title);
  let src = source;
  if (isGoogleNews(feed, link)) {
    // Google News titles end with " - Publisher"; prefer the <source> element, fall back to the suffix.
    const pub = cleanText(gsource);
    if (pub && cleanTitle.toLowerCase().endsWith(` - ${pub.toLowerCase()}`)) {
      cleanTitle = cleanTitle.slice(0, -(pub.length + 3)).trim();
      src = pub;
    } else {
      const m = /^(.*\S)\s+[-–—]\s+([^-–—]{2,60})$/.exec(cleanTitle);
      if (m) {
        cleanTitle = m[1];
        src = pub || m[2].trim();
      } else if (pub) src = pub;
    }
  }
  const url = safeUrl(link) || '';
  if (!cleanTitle && !url) return null;
  return {
    title: cleanTitle,
    link: url,
    published: parseDate(published),
    summary: makeSummary(summaryHtml || contentHtml, cleanTitle, src),
    image: image || null,
    source: src,
    categories,
  };
}

function rssItem(block, parts, feed, source) {
  let link = firstText(block, parts, ['link', 'feedburner:origLink']).trim();
  if (!link) {
    const href = findAll(block, 'link', 4).map((el) => attrsOf(el.attrs).get('href')).find(Boolean);
    const guid = findAll(block, 'guid', 1)[0];
    const guidText = guid ? textValue(guid.body, parts).trim() : '';
    link = href || (guid && attrsOf(guid.attrs).get('ispermalink') !== 'false' ? guidText : '') || '';
  }
  const summaryHtml = firstText(block, parts, ['description', 'summary', 'dc:description']);
  const contentHtml = firstText(block, parts, ['content:encoded', 'content']);
  return buildItem({
    title: firstText(block, parts, ['title', 'dc:title']),
    link,
    published: firstText(block, parts, ['pubDate', 'dc:date', 'published', 'updated', 'a10:updated', 'dc:created']).trim(),
    summaryHtml,
    contentHtml,
    image: pickImage(block, [summaryHtml, contentHtml]),
    categories: categoriesOf(block, parts),
    source,
    feed,
    gsource: firstText(block, parts, ['source']),
  });
}

function atomItem(block, parts, feed, source) {
  const links = findAll(block, 'link', 10).map((el) => attrsOf(el.attrs));
  const alt = links.find((a) => a.get('href') && (!a.get('rel') || a.get('rel') === 'alternate') && /html|^$/.test(a.get('type') || ''))
    || links.find((a) => a.get('href') && (!a.get('rel') || a.get('rel') === 'alternate'))
    || links.find((a) => a.get('href') && a.get('rel') !== 'self' && a.get('rel') !== 'enclosure');
  let link = alt ? alt.get('href') : '';
  if (link && !/^https?:/i.test(link)) {
    // Relative Atom links: resolve "//host/x" and "/x" against the feed URL; drop anything else.
    const origin = /^(https?:)\/\/[^/?#]+/i.exec(str(feed.url));
    link = link.startsWith('//') ? `https:${link}` : link.startsWith('/') && origin ? `${origin[0]}${link}` : '';
  }
  const summaryHtml = firstText(block, parts, ['summary']);
  const contentHtml = firstText(block, parts, ['content']);
  return buildItem({
    title: firstText(block, parts, ['title']),
    link,
    published: firstText(block, parts, ['published', 'issued', 'updated', 'modified', 'dc:date']).trim(),
    summaryHtml,
    contentHtml,
    image: pickImage(block, [summaryHtml, contentHtml]),
    categories: categoriesOf(block, parts),
    source,
    feed,
    gsource: '',
  });
}

const MAX_XML = 3_000_000;
const MAX_FEED_ITEMS = 200;

/**
 * Parse an RSS 2.0 / RSS 1.0 / Atom document into raw items:
 * { title, link, published (ISO|null), summary (<= 320 chars), image|null, source, categories }.
 * `feed` is one of FEEDS (or any { name, url, kind }); garbage in -> [].
 */
export function parseFeed(xmlString, feed) {
  try {
    if (typeof xmlString !== 'string' || !xmlString) return [];
    const meta = isObj(feed) ? feed : typeof feed === 'string' ? { name: feed } : {};
    const parts = [];
    const masked = xmlString
      .slice(0, MAX_XML)
      .replace(/[\u0001\u0002]/g, '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner) => `\u0001${parts.push(inner) - 1}\u0002`)
      .replace(/<!--[\s\S]*?-->/g, '');
    const preferAtom = meta.kind === 'atom';
    let atom = preferAtom;
    let blocks = findAll(masked, preferAtom ? 'entry' : 'item', MAX_FEED_ITEMS);
    if (!blocks.length) {
      atom = !preferAtom;
      blocks = findAll(masked, atom ? 'entry' : 'item', MAX_FEED_ITEMS);
    }
    if (!blocks.length) return [];
    const head = masked.slice(0, masked.search(atom ? /<entry[\s>]/i : /<item[\s>]/i));
    const source = cleanText(str(meta.name)) || cleanText(firstText(head, parts, ['title'])) || 'News';
    const out = [];
    for (const b of blocks) {
      const it = atom ? atomItem(b.body, parts, meta, source) : rssItem(b.body, parts, meta, source);
      if (it) out.push(it);
    }
    return out;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------- ids & dedupe

const TRACKING = /^(?:utm_\w*|fbclid|gclid|dclid|mc_cid|mc_eid|oc|ref|ref_src|cmpid|ncid|guccounter|_hsenc|_hsmi|mkt_tok|ocid|rss|ito|taid)$/i;

/** Link without tracking params, fragment, scheme, "www." or trailing slash (stable across feeds and runtimes). */
export function canonicalLink(link) {
  const raw = str(link).trim();
  if (!raw) return '';
  const m = /^([a-z][a-z0-9+.-]*:)?\/\/([^/?#\s]+)([^?#\s]*)(\?[^#\s]*)?/i.exec(raw);
  if (!m || (m[1] && !/^https?:$/i.test(m[1]))) return raw.toLowerCase();
  const host = m[2].toLowerCase().replace(/^www\./, '').replace(/:(?:80|443)$/, '');
  const path = m[3].replace(/\/+$/, '');
  const params = (m[4] || '').slice(1).split('&')
    .filter((kv) => kv && !TRACKING.test(kv.split('=')[0]))
    .sort();
  return `${host}${path}${params.length ? `?${params.join('&')}` : ''}`;
}

// cyrb53: fast, well-distributed 53-bit string hash (identical in every JS engine).
function hash53(s, seed = 0) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const titleKey = (t) => cleanText(str(t)).toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Stable short id from the canonical link (tracking params stripped) or, failing that, the title. */
export function itemId(item) {
  const it = isObj(item) ? item : {};
  const key = canonicalLink(it.link) || `title:${titleKey(it.title)}`;
  return `n${hash53(key).toString(36)}`;
}

const STOP = new Set(('a an the to of in on for and or as is are at by with from after over amid into its it this that be '
  + 'has have was were will says say said new vs via up out than more about how why what here heres now just').split(' '));

function titleWords(t) {
  const words = cleanText(str(t)).toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/[^a-z0-9$%.]+/g, ' ')
    .replace(/(^|\s)\.+|\.+(?=\s|$)/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w));
  return new Set(words);
}

function jaccard(a, b) {
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
}

const isRedirect = (link) => /^https?:\/\/news\.google\.com\//i.test(str(link));
const completeness = (it) => (it.summary ? 2 : 0) + (it.image ? 1 : 0) + (it.link && !isRedirect(it.link) ? 1.5 : 0) + (it.published ? 0.5 : 0);

/**
 * Remove duplicates: same id/canonical link, same normalized title, or near-identical titles
 * (Jaccard >= 0.7 on content words). Keeps the most complete copy, dated at the earliest sighting,
 * and lists the other publishers in `alsoIn`. Order follows each story's first appearance.
 */
export function dedupe(items) {
  const list = (Array.isArray(items) ? items : []).filter(isObj);
  const n = list.length;
  const parent = list.map((_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  const byId = new Map();
  const byTitle = new Map();
  const words = list.map((it) => titleWords(it.title));
  list.forEach((it, i) => {
    const id = str(it.id) || itemId(it);
    if (byId.has(id)) union(i, byId.get(id));
    else byId.set(id, i);
    const tk = titleKey(it.title);
    if (tk.length >= 12) {
      if (byTitle.has(tk)) union(i, byTitle.get(tk));
      else byTitle.set(tk, i);
    }
  });
  for (let i = 0; i < n; i++) {
    if (words[i].size < 4) continue;
    for (let j = i + 1; j < n; j++) {
      if (words[j].size >= 4 && find(i) !== find(j) && jaccard(words[i], words[j]) >= 0.7) union(i, j);
    }
  }
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(list[i]);
  }
  const out = [];
  for (const members of groups.values()) {
    if (members.length === 1) {
      out.push(members[0]);
      continue;
    }
    const time = (it) => toMs(it.published) ?? Infinity;
    const best = members.reduce((a, b) => (completeness(b) > completeness(a) || (completeness(b) === completeness(a) && time(b) < time(a)) ? b : a));
    const earliest = members.reduce((a, b) => (time(b) < time(a) ? b : a));
    const others = uniq(members.flatMap((m) => [str(m.source), ...(Array.isArray(m.alsoIn) ? m.alsoIn.map(str) : [])]))
      .filter((s) => s && s !== str(best.source));
    const merged = { ...best, image: best.image || members.find((m) => m.image)?.image || null };
    if (Number.isFinite(time(earliest)) && time(earliest) < time(best)) merged.published = earliest.published;
    if (others.length) merged.alsoIn = others;
    out.push(merged);
  }
  return out;
}

// ---------------------------------------------------------------------------------- asset tagging

const ASSET_RULES = {
  BTC: [/\bbitcoin(?!\s+(?:cash|sv|gold)\b)/i, /\bbtc\b/i, /\bbtc(?:usdt?|usd|perp)\b/i, /\bxbt\b/i, /\bsatoshis?\b/i,
    /\bsaylor\b/i, /\bmicrostrategy\b/i, /\bmstr\b/i, /\bibit\b/i, /\bgbtc\b/i, /\blightning network\b/i, /\bordinals\b/i],
  ETH: [/\bethereum\b/i, /\bether\b/i, /\beth\b(?!\s+z[uü]rich)/i, /\beth(?:usdt?|usd|perp)\b/i, /\bvitalik\b/i,
    /\bbuterin\b/i, /\bsteth\b/i, /\b(?:pectra|fusaka|dencun|glamsterdam|hegot[aá])\b/i],
  XRP: [/\bxrpl?\b/i, /\bxrp(?:usdt?|usd|perp)\b/i, /\bripple\b(?!\s+(?:effects?|through|across|out|into)\b)/i,
    /\bgarlinghouse\b/i, /\brlusd\b/i],
  SOL: [/\bsolana\b/i, /\$sol\b/i, /\bsol(?:usdt?|usd|perp)\b/i, /\b(?:firedancer|alpenglow|pump\.fun)\b/i],
};
const SOL_CAPS = /(?:^|[^\w$])SOL\b(?![.-]\w)/;
const CRYPTO_HINT = /\b(?:crypto\w*|tokens?|coins?|price|etfs?|blockchain|bitcoin|btc|eth|xrp|altcoins?|defi|staking)\b/i;

/** Tracked assets mentioned in the text, in canonical order. "SOL" must be $SOL, upper-case SOL or "Solana". */
export function tagAssets(text, assets = NEWS_ASSETS) {
  const t = Array.isArray(text) ? text.map(str).join(' \n ') : str(text);
  if (!t) return [];
  const wanted = trackedAssets({ assets });
  const letters = (t.match(/[A-Za-z]/g) || []).length;
  const upper = (t.match(/[A-Z]/g) || []).length;
  const shouting = letters > 12 && upper / letters > 0.7;
  return wanted.filter((a) => {
    if (ASSET_RULES[a].some((re) => re.test(t))) return true;
    return a === 'SOL' && SOL_CAPS.test(t) && (!shouting || CRYPTO_HINT.test(t));
  });
}

// Untracked coins: news about them is "other" (little direct effect on the tracked assets).
const OTHER_COINS = /\b(?:dogecoin|cardano|chainlink|polkadot|avalanche|tron|toncoin|litecoin|monero|zcash|shiba inu|pepe|bonk|hyperliquid|world liberty|wlfi|aptos|arbitrum|optimism|polygon|uniswap|aave|lido|stellar|hedera|kaspa|injective|celestia|bittensor|ethereum classic|bitcoin cash|pi network|bnb|memecoins?|meme coins?)\b/i;
const OTHER_TICKERS = /\b(?:DOGE|ADA|LINK|DOT|AVAX|TRX|TON|LTC|XMR|ZEC|SHIB|PEPE|HYPE|SUI|APT|ARB|POL|UNI|AAVE|LDO|XLM|HBAR|KAS|INJ|TIA|TAO|ETC|BCH|ENA|ONDO|JUP|WIF)\b/;
const CRYPTO_CONTEXT = /\b(?:crypto\w*|bitcoin|btc|ether(?:eum)?|eth|xrp|ripple|solana|blockchain|defi|web3|tokeni[sz]\w*|stablecoins?|altcoins?|digital assets?|nfts?|memecoins?|on ?chain|binance|coinbase|kraken|okx|bybit|tether|usdt|usdc|hash ?rate|satoshi|self custody|crypto wallets?)\b/i;

// ------------------------------------------------------------------------------------ topic rules
// Rules are matched against normalized lower-case text (curly quotes straightened, hyphens -> spaces).
// dir: signed strength -1..1 of the usual price reaction; impact: 0..1 how market-moving the event is.

const re = (strings, ...vals) => new RegExp(String.raw(strings, ...vals), 'g');
const rule = (tag, regex, dir, impact, why, opts = {}) => ({ tag, re: regex, dir, impact, why, ...opts });
const topic = (label, dir, impact, rules) => ({ label, dir, impact, rules });

const TRACKED_WORDS = String.raw`bitcoin|btc|ether|ethereum|eth|xrp|solana|sol`;
const COINS = String.raw`${TRACKED_WORDS}|crypto|cryptos|cryptocurrenc(?:y|ies)|tokens?|coins?|altcoins?|memecoins?`;
const EXCH = String.raw`exchanges?|binance|coinbase|kraken|okx|bybit|bitfinex|bitstamp|htx|kucoin|upbit|bitget|crypto\.com`;
const FUNDS = String.raw`etfs?|etps?|funds?|products|ibit|gbtc|fbtc|etha|trusts?`;
const EXPECT = String.raw`(?:forecasts?|estimates?|expectations?|consensus)`;
const ASSET_SUBJ = String.raw`bitcoin|btc|ether|ethereum|eth|xrp|solana|sol|token|tokens|coin|coins`;
const METRIC = String.raw`supply|hash ?rate|dominance|volume|open interest|reserves?|balances?|fees|addresses|holders|sentiment|difficulty|outflows?|inflows?|etfs?|etps?|treasur\w+|miners?|whales?|stocks?|shares|premium|funding|correlation`;
// Up to 30 characters that never cross a metric noun ("bitcoin's dormant supply rises" is not a price move).
const NEAR = String.raw`(?:(?!\b(?:${METRIC})\b).){0,30}?`;
const PRICE_SUBJ = String.raw`(?:${ASSET_SUBJ}|crypto|cryptos|cryptocurrenc(?:y|ies)|altcoins?|sentiment|supply|metric|market cap|fear (?:and|&) greed)`;
const MARKET_SUBJ = String.raw`crypto|cryptos|cryptocurrenc(?:y|ies)|crypto markets?|digital assets?|altcoins?|alts|memecoins?|defi tokens?|crypto stocks?|the market|markets|total market cap`;
const UP = String.raw`rises?|rose|rising|jumps?|jumped|climbs?|climbed|gains?|gained|rall(?:y|ies|ied)|rebounds?|rebounded|recovers?|recovered|bounces?|bounced|surges?|surged|soars?|soared|spikes?|spiked|pumps?|pumped|rockets?|skyrockets?|tops?|topped|breaks? above|reclaims?|reclaimed|higher|advances?|advanced|extends? gains|holds? above|edges? up|ticks? up|up \d`;
const DOWN = String.raw`falls?|fell|drops?|dropped|slides?|slid|slips?|slipped|sinks?|sank|tumbles?|tumbled|slumps?|slumped|dips?|dipped|declines?(?! to)|declined(?! to)|retreats?|retreated|sheds?|loses|lost|lower|weakens?|weakened|breaks? below|bleeds?|bleeding|struggl\w*|fades?|faded|sell ?offs?|sells? off|edges? down|ticks? down|down \d`;
const CRASH = String.raw`crash(?:es|ed)?|plunges?|plunged|plummets?|plummeted|tanks?|tanked|nosedives?|nosedived|collapses?|collapsed|craters?|cratered|bloodbath|meltdown|freefall|free fall`;

export const TOPICS = {
  stablecoin: topic('Stablecoins', 0, 0.4, [
    rule('peg restored', re`\b(?:holds?|held|keeps?|kept|maintains?|regains?|regained|restores?|restored|back to|returns? to)\s+(?:its\s+|the\s+|a\s+)?(?:\$1\s+|dollar\s+|usd\s+)?peg\b|\bre ?peg(?:s|ged)?\b`, 0.3, 0.5, 'a restored peg eases contagion fears'),
    rule('stablecoin depeg', re`\bde ?peg(?:s|ged|ging)?\b|\b(?:loses?|lost|losing|breaks?|broke|breaking|slips? off|falls? off|fell off)\s+(?:its\s+|the\s+|a\s+)?(?:\$1\s+|dollar\s+|usd\s+)?peg\b|\boff (?:its|the) peg\b`, -0.85, 0.9, 'a stablecoin losing its peg can spark market-wide deleveraging'),
    rule('stablecoin supply growth', re`\b(?:stablecoins?|usdt|usdc|tether)\b.{0,30}?\b(?:supply|market cap(?:italization)?|issuance|float)\b.{0,25}?(?:\b(?:grows?|grew|growth|rises?|rose|jumps?|jumped|surges?|surged|expands?|expanded|swells?|increases?|increased|record|all time high|tops?)\b|\bhits? \$)`, 0.4, 0.5, 'growing stablecoin supply means more dry powder to buy {assets}'),
    rule('stablecoin minting', re`\b(?:mints?|minted|minting|prints?|printed)\b.{0,25}?\b(?:usdt|usdc|stablecoins?)\b`, 0.35, 0.45, 'fresh stablecoin minting often comes before buying of {assets}'),
    rule('stablecoin supply shrinking', re`\b(?:stablecoins?|usdt|usdc)\b.{0,30}?\b(?:supply|market cap)\b.{0,20}?\b(?:shrinks?|shrank|falls?|fell|drops?|dropped|declines?|declined|contracts?|contracted)\b|\b(?:burns?|burned|burnt|redeems?|redeemed|redemptions? of)\b.{0,20}?\b(?:usdt|usdc|stablecoins?)\b`, -0.3, 0.45, 'shrinking stablecoin supply drains buying power from crypto'),
    rule('stablecoins', re`\b(?:stablecoins?|usdt|usdc|tether|rlusd|pyusd|usde|genius act)\b`, 0, 0.35, 'stablecoin news matters for crypto liquidity'),
  ]),
  security: topic('Security & outages', -0.45, 0.5, [
    rule('withdrawals restored', re`\b(?:resumes?|resumed|restores?|restored|reopens?|reopened|re enables?|re enabled|lifts?|lifted|ends?|ended)\b.{0,30}?\b(?:withdrawals?|deposits?|trading|suspension|freeze|halt|pause|outage)\b|\b(?:withdrawals?|deposits?|suspension|freeze|halt|pause)\b.{0,30}?\b(?:resume[sd]?|restored|reopen(?:s|ed)?|back online|lifted|ended|removed)\b|\b(?:completes?|completed|finishes|finished)\s+(?:its\s+)?(?:withdrawal|recovery)\b`, 0.4, 0.45, 'restored withdrawals ease fears of contagion', { recovery: true }),
    rule('data breach', re`\bdata (?:breach|leak)(?:es)?\b|\b(?:customer|client|user|personal)(?: contact)? (?:data|information|details)\b`, -0.25, 0.4, 'a data leak hurts trust but is far less damaging than lost funds'),
    rule('outage', re`\b(?:outages?|downtime|goes down|went down|offline|stalls?|stalled|halts?|halted|halting|paus(?:es|ed)|suspends?|suspended|freezes?|froze|frozen)\b.{0,25}?\b(?:network|blockchain|chain|block production|withdrawals?|deposits?|trading|mainnet|transactions)\b|\b(?:network|blockchain|block production|withdrawals?|deposits?|mainnet)\b.{0,15}?\b(?:outage|halted|paused|suspended|stalled|down|offline|frozen)\b`, -0.55, 0.6, 'outages and frozen withdrawals hurt confidence in {assets}'),
    rule('security flaw', re`\b(?:vulnerabilit(?:y|ies)|critical (?:bugs?|flaws?|issues?)|security flaws?|zero day|malware|backdoor)\b`, -0.35, 0.4, 'security flaws raise the risk of losses until patched'),
    rule('AI or quantum threat', re`\b(?:quantum|ai)\b.{0,30}?\b(?:threats?|risks?|break(?:s|ing)?|cracks?|cracking|fears?|attacks?)\b|\b(?:threats?|risks?|fears?)\b.{0,15}?\b(?:from )?(?:quantum|ai)\b`, -0.25, 0.35, 'long-term security fears can weigh on sentiment for {assets}'),
    rule('congestion', re`\b(?:congestion|congested|network (?:issues?|problems?|disruption))\b`, -0.3, 0.4, 'network congestion can slow activity and dent sentiment'),
  ]),
  hack: topic('Hacks & exploits', -0.75, 0.8, [
    rule('stolen funds recovered', re`\b(?:recover(?:s|ed|ing)?|recovery of|returns?|returned|refunds?|refunded|reimburs\w+|claws? back|clawed back|retrieves?|retrieved|freezes?|froze|freeze)\b.{0,25}?\b(?:stolen|hacked|lost|drained|exploited)\b`, 0.4, 0.5, 'recovering stolen funds eases contagion fears', { recovery: true }),
    rule('hack', re`\b(?:hack(?:s|ed|er|ers|ing)?|exploit(?:s|ed|er|ers)?|drained|drainers?|stolen|steals?|stole|theft|heists?|breach(?:es|ed)?|rug ?pull(?:s|ed)?|compromised|phishing|attackers?)\b`, -0.75, 0.8, 'hacks and exploits trigger risk-off selling and contagion fears', { past: true }),
    rule('scam or fraud', re`\b(?:scams?|scammers?|scammed|ponzi|fraud(?:ulent|ster|sters)?|exit scam)\b`, -0.1, 0.35, 'fraud headlines dent confidence but rarely move major coins much'),
  ]),
  liquidation: topic('Liquidations', -0.3, 0.55, [
    rule('short squeeze', re`\bshort squeeze\b|\bshorts? (?:get |got |are |were )?(?:liquidated|squeezed|wiped out|rekt|crushed|burned|burnt)\b|\bshort (?:liquidations?|sellers? (?:liquidated|wiped out))\b|\bliquidat\w+ (?:of )?shorts\b`, 0.55, 0.6, 'short liquidations force buying, which can extend the move up in {assets}'),
    rule('long liquidations', re`\blong (?:liquidations?|squeeze)\b|\blongs? (?:get |got |are |were )?(?:liquidated|wiped out|rekt|crushed|flushed|squeezed)\b|\bliquidat\w+ (?:of )?longs\b|\bleveraged longs?\b.{0,20}?\b(?:wiped|liquidated|flushed)\b`, -0.55, 0.6, 'forced selling from long liquidations can extend the drop in {assets}'),
    rule('liquidations', re`\bliquidations?\b|\bliquidated\b|\bwiped out\b|\bdeleverag\w+|\bmargin calls?\b`, -0.3, 0.5, 'heavy liquidations signal forced selling and high volatility'),
  ]),
  whale: topic('Whales & exchange flows', 0, 0.45, [
    rule('coins sent to exchanges', re`\b(?:whales?|wallets?|holders?|miners?|address(?:es)?|hodlers?|investors?|dormant)\b.{0,50}?\b(?:moves?|moved|moving|sends?|sent|transfers?|transferred|deposits?|deposited|shifts?|shifted|dumps?|dumped)\b.{0,40}?\b(?:to|into|onto)\s+(?:an?\s+|the\s+)?(?:${EXCH})\b`, -0.5, 0.5, 'coins moving onto exchanges often come before selling of {assets}'),
    rule('exchange balances rising', re`\bexchange (?:inflows?|deposits?)\b|\bexchange (?:reserves?|balances?)\b.{0,25}?\b(?:rise|rises|rising|rose|climb|climbs|climbed|jump|jumps|jumped|increase|increases|increased|grow|grows|swell|swells)\b`, -0.4, 0.45, 'rising exchange balances suggest more {assets} is available to sell'),
    rule('coins withdrawn from exchanges', re`\b(?:withdraw(?:s|n|als?)?|withdrew|moves?|moved|pulls?|pulled|outflows?)\b.{0,40}?\bfrom\s+(?:an?\s+|the\s+)?(?:${EXCH})\b`, 0.45, 0.45, 'coins leaving exchanges usually signal holding, which supports {assets}'),
    rule('exchange balances falling', re`\bexchange (?:outflows?|withdrawals?)\b|\bexchange (?:reserves?|balances?)\b.{0,25}?\b(?:fall|falls|falling|fell|drop|drops|dropped|decline|declines|declined|shrink|shrinks|hit (?:a )?(?:multi year |record |\d+ year )?lows?)\b`, 0.4, 0.45, 'falling exchange balances leave less {assets} available to sell'),
    rule('whales buying', re`\bwhales?\b.{0,30}?\b(?:buy|buys|bought|buying|accumulat\w+|scoop\w*|add|adds|added|adding|pile into|piles into|piling into|load\w* up|snap\w* up)\b`, 0.45, 0.45, 'whale accumulation tends to support {assets}'),
    rule('whales selling', re`\bwhales?\b.{0,30}?\b(?:sell|sells|sold|selling|dump|dumps|dumped|dumping|offload\w*|distribut\w+|unload\w*|cash\w* out)\b`, -0.45, 0.45, 'whale selling adds supply and can weigh on {assets}'),
    rule('dormant coins moving', re`\b(?:dormant|ancient|satoshi era|\d{4} era|decade old|long dormant)\b.{0,30}?\b(?:wallets?|address(?:es)?|coins|bitcoin|btc)\b.{0,30}?\b(?:wakes? up|woke up|awakens?|awoke|moves?|moved|reactivat\w+|stirs?)\b|\b(?:wallets?|address(?:es)?)\b.{0,25}?\b(?:wakes? up|woke up|awakens?|reactivat\w+)\b`, -0.25, 0.4, 'long-dormant coins moving can add supply and spook traders'),
    rule('whales', re`\bwhales?\b`, 0, 0.35, 'whale activity is worth watching for {assets}'),
  ]),
  etf: topic('ETFs & fund flows', 0, 0.5, [
    rule('ETF rejection', re`\b(?:rejects?|rejected|denies|denied|disapproves?|disapproved|blocks?|blocked|turns? down|turned down)\b.{0,40}?\b(?:etfs?|etps?)\b|\b(?:etfs?|etps?)\b.{0,40}?\b(?:rejected|denied|disapproved|blocked|turned down)\b`, -0.7, 0.7, 'an ETF rejection removes an expected source of demand for {assets}', { noNeg: true }),
    rule('ETF approval', re`\b(?:approves?|approved|approval of|greenlights?|greenlit|green lights?|green lit|clears?|cleared|authori[sz]es?|authori[sz]ed)\b.{0,40}?\b(?:etfs?|etps?)\b|\b(?:etfs?|etps?)\b.{0,40}?\b(?:approved|approval|greenlit|green lit|gets? (?:the )?(?:green light|nod)|wins? approval|cleared)\b`, 0.8, 0.85, 'an ETF approval opens the door to fresh institutional demand for {assets}'),
    rule('ETF delay', re`\b(?:delays?|delayed|postpones?|postponed|pushes back|pushed back|extends? (?:its )?(?:review|deadline))\b.{0,40}?\b(?:etfs?|etps?|decision)\b`, -0.3, 0.45, 'ETF delays push back expected inflows into {assets}'),
    rule('ETF outflows', re`\b(?:${FUNDS})\b.{0,40}?\b(?:outflows?|bleed(?:s|ing)?|exodus|redemptions?|hemorrhag\w+|flees?|fled)\b|\b(?:outflows?|exodus|redemptions?)\b.{0,40}?\b(?:${FUNDS})\b|\b(?:flees?|fled|pull(?:s|ed)? out of|exits?)\s+(?:spot\s+)?(?:bitcoin\s+|ether\s+|crypto\s+)?(?:etfs?|funds?)\b|\b(?:etfs?|etps?|ibit|gbtc|fbtc|funds?)\b.{0,12}?\b(?:loses?|lost|sheds?|shed)\s+\$`, -0.6, 0.6, 'ETF outflows mean funds are net sellers of {assets}, adding supply'),
    rule('ETF inflows', re`\b(?:${FUNDS})\b.{0,40}?\b(?:inflows?|attracts?|attracted|draws?|drew|pulls? in|pulled in|takes? in|took in|hauls?)\b|\binflows?\b.{0,40}?\b(?:${FUNDS})\b`, 0.6, 0.6, 'ETF inflows mean funds are buying spot {assets}, which tends to support price'),
    rule('fund outflows', re`\boutflows?\b`, -0.45, 0.5, 'fund outflows signal investors pulling money out of {assets}'),
    rule('fund inflows', re`\binflows?\b`, 0.45, 0.5, 'fund inflows signal fresh money coming into {assets}'),
    rule('ETF launch', re`\b(?:etfs?|etps?)\b.{0,30}?\b(?:launch(?:es|ed)?|debuts?|debuted|starts? trading|started trading|begins? trading|began trading|goes live|went live)\b|\b(?:launch(?:es|ed)?|debuts?|introduces?|rolls? out)\b.{0,30}?\b(?:etfs?|etps?)\b`, 0.45, 0.55, 'new ETF products widen access and can draw fresh inflows into {assets}'),
    rule('ETF filing', re`\b(?:files?|filed|filing|applies|applied|applications?|seeks?|sought|proposes?|proposed)\b.{0,30}?\b(?:etfs?|etps?)\b|\b(?:etfs?|etps?)\b.{0,15}?\b(?:filings?|applications?|bids?|proposals?)\b`, 0.3, 0.4, 'ETF filings show institutional interest, though approval is not guaranteed'),
    rule('ETFs', re`\b(?:spot )?(?:etfs?|etps?|exchange traded (?:funds?|products?))\b`, 0, 0.4, 'ETF headlines can shift institutional demand for {assets}'),
  ]),
  regulation: topic('Regulation & legal', 0, 0.5, [
    rule('court setback for regulators', re`\b(?:rejects?|rejected|denies|denied|refuses?|refused|dismiss(?:es|ed)?|throws? out|threw out|tosses?|tossed)\b.{0,15}?\b(?:the\s+)?(?:sec|cftc|doj|government|regulators?|prosecutors?)(?:'s)?\b.{0,20}?\b(?:appeal|motion|request|case|bid|lawsuit|suit|claims?|charges)\b`, 0.55, 0.65, 'a court setback for regulators is usually positive for {assets}', { noNeg: true }),
    rule('case dropped', re`\b(?:drops?|dropped|dismiss(?:es|ed)?|withdraws?|withdrew|ends?|ended|closes?|closed|abandons?|abandoned|scraps?|scrapped|tosses?|tossed|throws? out|threw out|vacates?|vacated)\b.{0,30}?\b(?:case|cases|lawsuits?|suits?|charges|probe|investigation|appeal|enforcement action|claims)\b|\b(?:case|lawsuit|suit|charges|probe|investigation|appeal)\b.{0,20}?\b(?:dropped|dismissed|withdrawn|closed|ended|tossed|vacated)\b`, 0.6, 0.7, 'a dropped case lifts a major overhang on {assets}', { noNeg: true }),
    rule('enforcement win', re`\b(?:sec|cftc|doj|ftc|irs|prosecutors?|regulators?|government|state|states|attorney general|ag|new york|authorities|police)\b.{0,15}?\b(?:wins?|won|secures?|secured|obtains?|obtained)\b.{0,40}?\b(?:judgment|judgement|case|lawsuit|ruling|conviction|settlement|order|fine)\b`, 0, 0.35, 'enforcement wins against bad actors rarely move major coins', { first: true }),
    rule('legal win', re`\b(?:wins?|won|winning|victory|prevails?|prevailed|triumphs?)\b.{0,40}?\b(?:against|over|vs|versus)\s+(?:the\s+)?(?:sec|cftc|doj|regulators?|government|irs|ftc)\b|\b(?:wins?|won|victory|prevails?)\b.{0,30}?\b(?:sec|cftc|doj|regulatory)\s+(?:case|lawsuit|suit|battle|fight|appeal)\b|\b(?:court|judge|jury)\b.{0,30}?\b(?:rules?|ruled|sides?|sided)\s+(?:in favou?r of|for|with)\s+(?:ripple|coinbase|grayscale|binance|kraken|crypto|the industry|${TRACKED_WORDS})\b`, 0.6, 0.7, 'a legal win removes regulatory overhang for {assets}'),
    rule('court win', re`\b(?:wins?|won|prevails?|prevailed)\b.{0,30}?\b(?:case|lawsuit|suit|appeal|ruling|judgment|judgement|battle)\b`, 0.15, 0.35, 'court wins help sentiment at the margin'),
    rule('settlement', re`\b(?:settles?|settled)\s+(?:with|charges|allegations|claims|a case|the case|case|lawsuits?|suits?|probe)\b|\b(?:reach(?:es|ed)?|agree(?:s|d)? to|announces?|announced|pays?|paid)\s+(?:an?\s+)?(?:\$[\d.,]+\s*\w*\s+)?settlement\b|\bsettlement (?:with|over|deal|agreement)\b`, 0.3, 0.55, 'a settlement ends legal uncertainty, which markets usually welcome'),
    rule('pardon', re`\bpardon(?:s|ed|ing)?\b|\bclemency\b`, 0.3, 0.45, 'a pardon is read as a friendlier stance toward crypto'),
    rule('regulatory clarity', re`\b(?:regulatory |legal )?clarity\b`, 0.4, 0.55, 'regulatory clarity tends to draw institutional money into {assets}'),
    rule('crypto legislation advances', re`\b(?:bill|act|law|legislation|framework)\b.{0,40}?\b(?:pass(?:es|ed)?|advances?|advanced|signed|clears?|cleared|enacted|approved|takes? effect|took effect)\b|\b(?:pass(?:es|ed)?|advances?|advanced|signs?|signed|enacts?|enacted|approves?|approved)\b.{0,30}?\b(?:bill|act|law|legislation|framework)\b`, 0.45, 0.6, 'progress on crypto legislation is generally supportive for {assets}'),
    rule('legalization', re`\blegali[sz](?:es|ed|e|ing|ation)\b|\blegal tender\b`, 0.45, 0.55, 'legalization widens access to {assets}'),
    rule('license or approval', re`\b(?:secures?|secured|wins?|won|obtains?|obtained|receives?|received|gets?|got|granted|grants?|awarded)\b.{0,25}?\b(?:licen[cs]es?|registration|authori[sz]ation|(?:preliminary |regulatory |in principle )?approvals?)\b|\b(?:licen[cs]e|registration|authori[sz]ation|approval)\b.{0,10}?\b(?:granted|secured)\b|\bafter (?:receiving )?regulatory approval\b`, 0.35, 0.4, 'licenses and approvals expand where {assets} can be offered'),
    rule('rules eased', re`\b(?:eases?|eased|relax(?:es|ed)?|lifts?|lifted|repeals?|repealed|rescinds?|rescinded|scraps?|scrapped|rolls? back|rolled back)\b.{0,25}?\b(?:rules?|ban|restrictions?|guidance|requirements?|sab ?121|limits?)\b|\b(?:pro crypto|crypto friendly)\b`, 0.4, 0.5, 'looser rules reduce friction for crypto adoption'),
    rule('lawsuit', re`\b(?:sues?|sued|suing|lawsuits?|charged with|criminal charges|fil(?:es|ed|ing) charges|faces? charges|charges against|indicts?|indicted|indictment|complaint|subpoenas?|subpoenaed|wells notice|legal battles?|legal fights?|legal action|countersuit)\b`, -0.6, 0.65, 'legal action usually weighs on {assets} in the short term'),
    rule('appeal', re`(?<!broad |mass |wide |growing |investor |retail |sex )\bappeal(?:s|ed|ing)?\b(?!\s+(?:to|for|among)\b)`, -0.4, 0.55, 'a fresh appeal prolongs legal uncertainty, which usually weighs on {assets} in the short term'),
    rule('ban or crackdown', re`\bbans?\b|\bbanned\b|\bbanning\b|\bprohibit(?:s|ed|ing|ion)?\b|\boutlaws?\b|\boutlawed\b|\bcrack(?:s|ing)? down\b|\bcrackdowns?\b|\bclamp(?:s|ing)? down\b|\bclampdown\b`, -0.6, 0.7, 'bans and crackdowns cut access and usually hit {assets} in the short term'),
    rule('fines or sanctions', re`\bfined\b|\bfines\b|\bfine of\b|\bpenalt(?:y|ies)\b|\benforcement actions?\b|\bcease and desist\b|\bsanction(?:s|ed)?\b|\bblacklist(?:s|ed)?\b`, -0.45, 0.5, 'fines and sanctions signal tougher enforcement, a mild negative for {assets}'),
    rule('probe', re`\b(?:launch(?:es|ed)?|opens?|opened|starts?|started)\s+(?:an?\s+)?(?:investigation|probe|inquiry)\b|\bprobes?\b|\bprobing\b|\binvestigat(?:es|ed|ing|ion|ions)\b|\binquir(?:y|ies)\b|\bscrutiny\b`, -0.35, 0.45, 'regulatory probes add uncertainty for {assets}'),
    rule('asset freeze', re`\b(?:freeze|freezes|froze|frozen|seize[sd]?|seizure|confiscat\w+)\b`, -0.35, 0.45, 'asset freezes and seizures add regulatory risk'),
    rule('tighter rules', re`\b(?:tighter|tougher|stricter|strict|tighten(?:s|ing|ed)?)\b.{0,25}?\b(?:rules?|oversight|regulations?|requirements?|controls?|scrutiny|regime)\b`, -0.4, 0.45, 'tighter rules raise compliance costs and can slow adoption'),
    rule('crime', re`\b(?:arrest(?:s|ed)?|guilty|convicted|sentenced|jailed|prison)\b|(?<!anti |anti money )\b(?:money laundering|launder(?:s|ed|ing|ers)?)\b`, -0.35, 0.4, 'crime and enforcement headlines dent confidence in crypto'),
    rule('regulators', re`\b(?:sec|cftc|doj|finra|fca|esma|mica|fatf|regulators?|regulation|regulations|regulatory|lawmakers?|congress|senate|senators?|house committee|court|judge|legislation|watchdog)\b`, 0, 0.35, 'regulatory headlines can swing sentiment for {assets} either way'),
  ]),
  macro: topic('Macro & rates', 0, 0.45, [
    rule('rate-cut hopes fading', re`\b(?:rate cut|cut|easing)\s+(?:hopes|bets|odds|expectations|chances|prospects)\b.{0,15}?\b(?:fade[sd]?|fading|dim(?:s|med)?|slip(?:s|ped)?|fall(?:s|ing)?|fell|drop(?:s|ped)?|recede[sd]?|shrinks?|shrank|evaporat\w+|dwindl\w+|cool(?:s|ed)?|pared|trimmed)\b|\b(?:pares?|pared|trims?|trimmed|dials? back|scales? back|pushes? back|pushed back)\b.{0,20}?\b(?:rate cut|cut|easing)\s+(?:bets|hopes|expectations)\b`, -0.5, 0.65, 'fading rate-cut hopes tend to weigh on risk assets like {assets}'),
    rule('rate-cut odds rising', re`\b(?:rate cut|cut|easing)\s+(?:hopes|bets|odds|expectations|chances)\b.{0,15}?\b(?:rise[sd]?|rising|jump(?:s|ed)?|climb(?:s|ed)?|grow(?:s|ing)?|grew|surge[sd]?|increase[sd]?|build(?:s|ing)?|firm(?:s|ed)?)\b`, 0.5, 0.65, 'rising rate-cut odds tend to lift risk assets like {assets}'),
    rule('hot CPI', re`\b(?:hot|hotter|sticky|stubborn|higher|firmer)(?: than expected)?\s+(?:core\s+)?cpi\b|\bcpi\b.{0,30}?\b(?:rises?|rose|jumps?|jumped|climbs?|climbed|accelerat\w+|heats? up|surges?|surged|tops? ${EXPECT}|beats? ${EXPECT}|above ${EXPECT}|hotter|hot|higher than)\b`, -0.6, 0.8, 'a hot CPI print lowers rate-cut odds, which tends to weigh on {assets}'),
    rule('cool CPI', re`\b(?:cool|cooler|cooling|soft|softer|benign|tame|tamer|lower|weaker)(?: than expected)?\s+(?:core\s+)?cpi\b|\bcpi\b.{0,30}?\b(?:cools?|cooled|eases?|eased|slows?|slowed|falls?|fell|drops?|dropped|declines?|declined|softens?|softened|below ${EXPECT}|misses? ${EXPECT}|cooler|softer|lower than)\b`, 0.6, 0.8, 'a cooler CPI print tends to lift {assets}'),
    rule('hot inflation', re`\b(?:hot|hotter|sticky|stubborn|elevated|rising|accelerating|higher|surging|soaring|persistent|resurgent)(?: than expected)?\s+(?:us\s+|core\s+)*(?:inflation|pce|price pressures?)\b|\b(?:inflation|pce|price pressures?)\b.{0,30}?\b(?:rises?|rose|rising|jumps?|jumped|climbs?|climbed|accelerat\w+|heats? up|heated up|surges?|surged|soars?|soared|tops? ${EXPECT}|above ${EXPECT}|hotter|stays? (?:hot|high|elevated|sticky)|stayed (?:hot|high|elevated|sticky)|remains? (?:\w+ )?(?:hot|high|elevated|sticky)|back near \d)`, -0.5, 0.7, 'hot inflation lowers rate-cut odds, which tends to weigh on {assets}'),
    rule('cooling inflation', re`\b(?:cool|cooler|cooling|soft|softer|easing|slowing|falling|lower|tame|tamer|benign|moderating|weaker)(?: than expected)?\s+(?:us\s+|core\s+)*(?:inflation|pce|price pressures?)\b|\b(?:inflation|pce|price pressures?)\b.{0,30}?\b(?:cools?|cooled|eases?|eased|slows?|slowed|falls?|fell|drops?|dropped|declines?|declined|retreats?|retreated|softens?|softened|moderates?|moderated|weakens?|weaker|below ${EXPECT}|misses? ${EXPECT}|cooler|softer)\b`, 0.5, 0.7, 'cooling inflation raises rate-cut odds, which tends to lift {assets}'),
    rule('rate cut', re`\b(?:rate|rates|interest rate)\s+cuts?\b|\bcut(?:s|ting)?\s+(?:interest\s+)?rates?\b|\blower(?:s|ed|ing)?\s+(?:interest\s+)?rates\b|\beasing cycle\b|\bmonetary easing\b`, 0.6, 0.75, 'easier policy tends to lift risk assets like {assets}'),
    rule('rate hike', re`\b(?:rate|rates|interest rate)\s+(?:hikes?|increases?)\b|\bhik(?:e|es|ed|ing)\s+(?:interest\s+)?rates?\b|\brais(?:e|es|ed|ing)\s+(?:interest\s+)?rates\b|\btighter (?:monetary |fed |federal reserve )?policy\b|(?<!price |fee |fees |tax |wage |fare |toll )\bhik(?:e|es|ed|ing)\b|\bquantitative tightening\b|\bhigher for longer\b`, -0.6, 0.75, 'tighter policy tends to weigh on risk assets like {assets}'),
    rule('dovish', re`\bdovish\b|\bdoves?\b`, 0.5, 0.6, 'a dovish tone supports risk appetite, which tends to lift {assets}'),
    rule('hawkish', re`\bhawkish\b|\bhawks?\b`, -0.5, 0.6, 'a hawkish tone tends to pressure {assets}'),
    rule('stronger dollar and yields', re`\b(?:dollar|dxy|greenback|dollar index|yields?|treasuries)\b.{0,25}?\b(?:rises?|rose|rising|jumps?|jumped|climbs?|climbed|surges?|surged|soars?|soared|gains?|gained|strengthens?|strengthened|spikes?|spiked|rall(?:y|ies|ied)|extends? gains|ticks? up|ticked up|moves? higher|higher|hits? (?:a )?(?:\d+ (?:week|month|year) )?high)\b|\b(?:strong|stronger|surging|soaring|rising|firm|firmer|higher)\s+(?:us\s+)?(?:dollar|dxy|greenback|(?:treasury |bond )?yields)\b`, -0.4, 0.55, 'a stronger dollar and higher yields tighten financial conditions, which tends to weigh on {assets}'),
    rule('weaker dollar and yields', re`\b(?:dollar|dxy|greenback|dollar index|yields?|treasuries)\b.{0,25}?\b(?:falls?|fell|drops?|dropped|slides?|slid|slumps?|slumped|weakens?|weakened|retreats?|retreated|tumbles?|tumbled|declines?|declined|eases?|eased|sinks?|sank|dips?|dipped|ticks? down|ticked down|moves? lower|lower)\b|\b(?:weak|weaker|falling|sliding|softer|lower)\s+(?:us\s+)?(?:dollar|dxy|greenback|(?:treasury |bond )?yields)\b`, 0.4, 0.55, 'a weaker dollar and lower yields ease financial conditions, which tends to help {assets}'),
    rule('liquidity injection', re`\b(?:quantitative easing|qe|stimulus|liquidity injections?|money printing|balance sheet expansion|bailouts?)\b`, 0.45, 0.6, 'more liquidity tends to flow into risk assets like {assets}'),
    rule('liquidity shrinking', re`\b(?:m2|money supply|liquidity)\b.{0,25}?\b(?:contracts?|contracted|contraction|shrinks?|shrank|falls?|fell|drains?|drained|tightens?|tightened|declines?|declined|concerns?)\b`, -0.4, 0.5, 'shrinking liquidity tends to weigh on {assets}'),
    rule('liquidity expanding', re`\b(?:m2|money supply|global liquidity)\b.{0,25}?\b(?:expands?|expanded|grows?|grew|rises?|rose|surges?|surged|jumps?|record)\b`, 0.4, 0.5, 'expanding liquidity tends to support {assets}'),
    rule('risk-off macro', re`\b(?:recession|stagflation|tariffs?|trade war|government shutdown|risk off|risk aversion|stocks? (?:slump|slide|tumble|plunge|sell ?off)\w*|equit(?:y|ies) sell ?off|ai sell ?off|tech sell ?off|market turmoil)\b`, -0.35, 0.5, 'risk-off macro news tends to weigh on {assets}'),
    rule('risk-on macro', re`\b(?:soft landing|risk on|(?:stocks?|equit(?:y|ies)|tech stocks?|stock futures|equity futures|wall street) (?:rall\w+|surge\w*|jump\w*|rebound\w*|climb\w*)|tech (?:stock )?rebound|stock (?:market )?rebound|nasdaq (?:futures )?(?:rall\w+|jumps?|surges?|climbs?|gains?|rebound\w*|extends?)|s&p 500 (?:rall\w+|jumps?|record))\b`, 0.3, 0.4, 'a risk-on mood in stocks tends to spill over into {assets}'),
    rule('jobs data', re`\b(?:jobs report|nonfarm payrolls?|non farm payrolls?|payrolls|jobless claims|unemployment rate|labor market)\b`, 0, 0.55, 'jobs data shifts rate expectations and can move {assets} either way'),
    rule('scheduled macro event', re`\b(?:fomc|federal open market committee|rate decision|cpi|pce|fed minutes|powell|jackson hole|fed chair)\b`, 0, 0.6, 'big macro events often bring volatility to {assets}; the direction depends on the outcome'),
    rule('macro backdrop', re`\b(?:federal reserve|the fed|fed(?!\s+(?:up|into|by)\b)|interest rates?|discount rate|central banks?|ecb|boj|bank of japan|bank of england|treasury yields?|bond yields?|treasuries|inflation|gdp|us dollar|the dollar|dollar index|dxy|greenback|macro|economy|economic data)\b`, 0, 0.35, 'macro news can shift risk appetite for {assets} either way'),
  ]),
  unlock: topic('Token unlocks', -0.5, 0.5, [
    rule('token unlock', re`\b(?:token|tokens|supply|cliff|team|investor|vesting)\s+unlocks?\b|\bunlocks?\b.{0,30}?\b(?:tokens|of (?:the )?supply|circulating supply|worth \$)|\$[\d.,]+\s*(?:k|m|b|bn|million|billion)?\s+(?:in\s+|worth of\s+)?(?:token\s+)?unlocks?\b|\bunlock(?:s|ed|ing)?\s+(?:of\s+)?[\d.,]+\s*(?:m|b|million|billion)?\s+(?:tokens|${TRACKED_WORDS})\b`, -0.5, 0.5, 'new supply from token unlocks often weighs on {assets}'),
    rule('vesting', re`\bvesting\b`, -0.2, 0.3, 'vesting releases add supply over time'),
  ]),
  listing: topic('Listings', 0, 0.45, [
    rule('delisting', re`\bdelist(?:s|ed|ing|ings)?\b|\bde listing\b|\b(?:suspends?|halts?|ends?|ceases?)\s+(?:\w+\s+)?trading\b|\b(?:moves?|plans?|set|sets|decides?) to drop\b|\bdrops? support for\b|\bremoves? (?:support for|trading pairs?)\b`, -0.5, 0.5, 'delistings cut liquidity and access for {assets}'),
    rule('listing', re`\b(?:lists|to list|will list|plans? to list|adds? support for|added support for|now available on)\b|(?<!nasdaq |nyse |us |publicly |dual |cross |exchange )\blisted\b(?!\s+(?:compan\w*|firms?|miners?|shares|entit\w*|stocks?|on (?:nasdaq|nyse)))|\blistings?\b(?!\s+(?:rules|requirements|standards))`, 0.4, 0.45, 'new listings widen access and can bring fresh demand for {assets}'),
    rule('new derivatives', re`\b(?:launch(?:es|ed)?|debuts?|introduces?|introduced|rolls? out|rolled out|lists?|listed|adds?|added)\b.{0,25}?\b(?:futures|options|perpetuals?|perps|derivatives)\b`, 0.3, 0.4, 'new derivatives products deepen liquidity for {assets}'),
  ]),
  institutional: topic('Institutions & treasuries', 0, 0.5, [
    rule('large holders selling', re`\b(?:sells?|sold|selling|dumps?|dumped|dumping|offloads?|offloaded|liquidates?|unloads?|unloaded|cashes? out|dispos(?:es|ed) of)\b.{0,35}?\b(?:${COINS})\b`, -0.5, 0.55, 'large holders selling adds supply and can pressure {assets}'),
    rule('large holders buying', re`\b(?:buys?|bought|buying|acquires?|acquired|acquisition of|adds?|added|adding|purchases?|purchased|scoops? up|snaps? up|accumulat\w+|piles? into|loads? up on|stacks?|stacking|invests? in|invested in|allocates?|allocated)\b.{0,35}?\b(?:${COINS})\b`, 0.5, 0.55, 'big buyers absorbing supply tends to support {assets}'),
    rule('crypto treasury', re`\b(?:bitcoin|btc|ether|eth|ethereum|crypto|digital asset|xrp|solana|sol)\s+treasur(?:y|ies)\b|\btreasury (?:compan(?:y|ies)|firms?|strateg(?:y|ies)|play|vehicles?)\b|\bstrategic (?:bitcoin|crypto|xrp|ether|digital asset) reserves?\b|\b(?:bitcoin|crypto) reserves?\b`, 0.4, 0.55, 'corporate and government treasury buying adds steady demand for {assets}'),
    rule('selling pressure', re`\bselling pressure\b|\bcapitulat\w+|\bdistribution phase\b|\bprofit taking\b`, -0.4, 0.45, 'capitulation and selling pressure signal weak demand for {assets}'),
    rule('institutions', re`\b(?:institutional|institutions|blackrock|fidelity|vanguard|jpmorgan|goldman sachs|morgan stanley|citi(?:group)?|state street|franklin templeton|invesco|ark invest|grayscale|bitwise|vaneck|21shares|wisdomtree|microstrategy|saylor|metaplanet)\b`, 0, 0.4, 'institutional moves can sway sentiment for {assets}'),
  ]),
  upgrade: topic('Upgrades & forks', 0.15, 0.4, [
    rule('upgrade delay', re`\b(?:upgrade|hard fork|fork|mainnet|testnet|launch|rollout|activation)s?\b.{0,25}?\b(?:delayed|postponed|pushed back|slips?)\b|\b(?:delays?|delayed|postpones?|postponed|pushes back|pushed back)\b.{0,30}?\b(?:upgrade|hard fork|fork|mainnet|testnet|launch|rollout|activation)\b|\bafter delays\b`, -0.25, 0.4, 'upgrade delays can disappoint holders of {assets}'),
    rule('upgrade goes live', re`\b(?:upgrade|hard fork|fork|mainnet)\b.{0,30}?\b(?:goes live|went live|is live|activat\w+|completed?|succeeds?|succeeded|successful|ships?|shipped)\b|\b(?:activates?|activated|completes?|completed|ships?|shipped|deploys?|deployed)\b.{0,30}?\b(?:upgrade|hard fork|fork)\b`, 0.35, 0.5, 'a successful upgrade improves the network and tends to support {assets}'),
    rule('upgrade scheduled', re`\b(?:sets?|schedules?|scheduled|clears?|cleared|confirms?|confirmed|locks? in|locked in|targets?|greenlights?)\b.{0,40}?\b(?:upgrade|hard fork|fork|mainnet|testnet|rollout|activation|date)\b|\b(?:upgrade|hard fork|fork|mainnet|testnet|rollout|activation)\b.{0,30}?\b(?:cleared|scheduled|confirmed|locked in|greenlit|set for)\b`, 0.25, 0.45, 'a firm upgrade date reduces uncertainty for {assets}'),
    rule('software release', re`\b(?:bitcoin core|geth|nethermind|prysm|lighthouse|rippled|agave|firedancer|client)\s+v?\d+(?:\.\d+)+\b|\b(?:release candidate|point release)\b`, 0.1, 0.25, 'routine software releases rarely move price'),
    rule('network upgrade', re`\b(?:upgrade|upgrades|hard fork|soft fork|network upgrade|mainnet|testnet|eip \d+|bip \d+|pectra|fusaka|dencun|glamsterdam|hegot[aá]|alpenglow|firedancer|taproot|roadmap)\b`, 0.15, 0.4, 'network upgrades are usually a mild positive for {assets}'),
  ]),
  mining: topic('Mining & hashrate', 0, 0.35, [
    rule('mining attack', re`\b(?:hash ?rate hijack\w*|51% attack|selfish mining|reorg(?:s|anization)?)\b`, -0.4, 0.45, 'attacks on mining raise security concerns'),
    rule('hashrate rising', re`\b(?:hash ?rate|difficulty)\b.{0,30}?\b(?:record|all time high|ath|new high|hits? (?:a )?high|rises?|rose|climbs?|climbed|jumps?|jumped|surges?|surged)\b`, 0.3, 0.35, 'a rising hashrate shows miners are investing in the network'),
    rule('hashrate falling', re`\b(?:hash ?rate|difficulty)\b.{0,30}?\b(?:drops?|dropped|falls?|fell|plunges?|plunged|declines?|declined|tumbles?|tumbled|slumps?)\b`, -0.3, 0.35, 'a falling hashrate can signal miner stress and selling'),
    rule('miners selling', re`\bminers?\b.{0,30}?\b(?:sell|sells|sold|selling|dump\w*|capitulat\w+|offload\w*|unload\w*|liquidat\w*)\b|\bminer (?:capitulation|selling|outflows?)\b`, -0.4, 0.4, 'miner selling adds supply and can weigh on {assets}'),
    rule('mining margins squeezed', re`\b(?:profitability|revenue|hashprice|margins?)\b.{0,30}?\b(?:deteriorat\w+|drops?|dropped|falls?|fell|plunges?|squeez\w+|record lows?|lows?)\b|\bshutdown prices?\b|\bunprofitable\b`, -0.3, 0.35, 'squeezed mining margins can force miners to sell'),
    rule('halving', re`\bhalving\b`, 0.15, 0.35, 'halvings cut new supply, a long-term positive'),
    rule('mining', re`\b(?:mining|miners?|hash ?rate|hashprice|asics?|mining rigs?)\b`, 0, 0.3, 'mining news rarely moves price on its own'),
  ]),
  adoption: topic('Adoption & partnerships', 0.3, 0.3, [
    rule('launch delayed', re`\b(?:delays?|delayed|postpones?|postponed|push(?:es|ed)? (?:\w+ ){0,3}back)\b.{0,30}?\b(?:launch|rollout|debut|release|listing)\b|\b(?:launch|rollout|debut|release)\b.{0,20}?\b(?:delayed|postponed|pushed back|back to \d{4})\b`, -0.25, 0.3, 'launch delays push back expected adoption'),
    rule('partnership', re`\b(?:partners? with|partnership|partnered|teams? up|teamed up|joins? forces|collaborat\w+|alliance|integrat(?:es|ed|ion|ing))\b`, 0.3, 0.3, 'partnerships help sentiment but rarely move price much'),
    rule('adoption', re`\b(?:adopts?|adopted|adoption|accepts?|accepted|accepting|opens? (?:\w+ )?(?:trading|access)|opened (?:\w+ )?(?:trading|access)|allows? (?:\w+ )?(?:to )?(?:buy|trade|hold|pay)|payments? (?:in|with) (?:bitcoin|crypto|xrp|solana|ether))\b`, 0.35, 0.35, 'adoption news is a slow-burn positive for {assets}'),
    rule('product launch', re`\b(?:launch(?:es|ed|ing)?|rolls? out|rolled out|unveils?|unveiled|goes live|went live|debuts?|pilots?|piloting)\b`, 0.2, 0.3, 'new products add utility but rarely move price much'),
    rule('tokenization', re`\b(?:tokeni[sz]ed|tokeni[sz]ation|rwas?|real world assets?)\b`, 0.15, 0.3, 'tokenization growth is a slow-burn positive for crypto'),
  ]),
  price: topic('Price action', 0, 0.35, [
    rule('rebound fading', re`\b(?:gains?|rally|rebound|recovery|bounce|upswing)\s+(?:proves?\s+|proved\s+|is\s+|was\s+)?(?:fleeting|short lived|fades?|faded|fizzles?|fizzled|stalls?|stalled|evaporates?|evaporated|reverses?|reversed)\b`, -0.35, 0.35, 'fading rebounds show sellers are still in control of {assets}'),
    rule('losing streak snapped', re`\b(?:ends?|ending|ended|snaps?|snapped|breaks?|broke|halts?|halted)\b.{0,25}?\blosing streak\b`, 0.35, 0.35, 'snapping a losing streak can mark a turn in sentiment for {assets}'),
    rule('price crash', re`\b(?:${ASSET_SUBJ})\b${NEAR}\b(?:${CRASH})\b`, -0.6, 0.45, 'sharp drops can trigger more stop-outs and liquidations in {assets}', { hypo: true }),
    rule('price falling', re`\b(?:${ASSET_SUBJ})\b${NEAR}\b(?:${DOWN})\b`, -0.4, 0.35, 'falling prices often feed short-term bearish momentum in {assets}', { hypo: true }),
    rule('price rising', re`\b(?:${ASSET_SUBJ})\b${NEAR}\b(?:${UP})\b`, 0.4, 0.35, 'rising prices often feed short-term bullish momentum in {assets}', { hypo: true }),
    rule('record high', re`\b${PRICE_SUBJ}\b.{0,40}?\b(?:all time highs?|record highs?|new highs?|ath|fresh highs?)\b`, 0.5, 0.5, 'record highs attract momentum buyers into {assets}', { hypo: true }),
    rule('fresh lows', re`\b${PRICE_SUBJ}\b.{0,40}?\b(?:all time lows?|record lows?|new lows?|fresh lows?|multi year lows?|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (?:year|month|week) lows?)\b`, -0.45, 0.45, 'fresh lows signal weak demand for {assets}', { hypo: true }),
    rule('death cross', re`\bdeath cross\b`, -0.35, 0.35, 'a death cross is a bearish technical signal for {assets}'),
    rule('golden cross', re`\bgolden cross\b`, 0.35, 0.35, 'a golden cross is a bullish technical signal for {assets}'),
    rule('bottoming signal', re`\bbear market (?:bottom\w*|lows?)\b|\bbottom(?:ing)? (?:signal|phase|formation)s?\b|\bnear(?:ing)? (?:a |the )?bottom\b|\bmarket bottom\b`, 0.2, 0.3, 'bottoming signals hint that selling may be exhausted in {assets}'),
    rule('bearish sentiment', re`\b(?:extreme fear|fear grips|panic|bearish|bear markets?|bear trap|sell signal|downtrend|pessimis\w+|gloom\w*|doom|losing streak|sentiment (?:sours|plunges|hits|is plumbing|sinks))\b`, -0.35, 0.35, 'gloomy sentiment can become self-reinforcing in the short term'),
    rule('bullish sentiment', re`\b(?:extreme greed|bullish|bull markets?|bull run|uptrend|optimis\w+|breakout|euphoria|buy signal|winning streak)\b`, 0.35, 0.35, 'upbeat sentiment can attract momentum buyers into {assets}'),
    rule('analyst warning', re`\b(?:warns?|warning|risk of (?:further )?(?:declines?|drops?|losses|a crash)|could (?:fall|drop|slide|crash|tumble) to|(?:slide|drop|fall|plunge) to (?:the )?(?:low )?\$|further declines|deeper losses|more downside|downside risk)\b`, -0.3, 0.3, 'analyst warnings can weigh on sentiment for {assets}'),
    rule('price target', re`\b(?:could|may|might|set to|poised to|eyes|targets?|predicts?|forecasts?|sees)\b.{0,25}?(?:\b(?:hit|reach|reclaim|rally to|surge to|soar to|climb to)\b|\$[\d.,]+\s*(?:k|m)?\b)|\bupside\b`, 0.2, 0.25, 'price targets are opinions, not catalysts'),
  ]),
  market: topic('Crypto market', 0, 0.3, [
    rule('crypto sell-off', re`\b(?:${MARKET_SUBJ})\b${NEAR}\b(?:${CRASH})\b|\bcrypto (?:crash|meltdown|bloodbath|rout)\b`, -0.55, 0.5, 'a broad crypto sell-off tends to drag {assets} lower', { hypo: true }),
    rule('crypto pullback', re`\b(?:${MARKET_SUBJ})\b${NEAR}\b(?:${DOWN}|downturn|pullback|correction|rout|slump|turmoil)\b|\bbroad(?:er)? (?:crypto )?(?:market )?(?:pullback|decline|downturn|sell ?off|slump)\b`, -0.4, 0.4, 'a broad crypto pullback tends to weigh on {assets}', { hypo: true }),
    rule('crypto rally', re`\b(?:${MARKET_SUBJ})\b${NEAR}\b(?:${UP})\b|\bbroad(?:er)? (?:crypto )?(?:market )?(?:rally|rebound|recovery|bounce)\b`, 0.4, 0.4, 'a broad crypto rally tends to lift {assets}', { hypo: true }),
    rule('crypto news', re`\b(?:crypto\w*|digital assets?|altcoins?|defi|web3|blockchain|tokens?|nfts?|memecoins?|meme coins?|on ?chain|total market cap)\b`, 0, 0.25, 'general crypto news with no single clear price driver'),
  ]),
  exchange: topic('Exchanges', 0, 0.3, [
    rule('exchange news', re`\b(?:binance|coinbase|kraken|okx|bybit|bitfinex|bitstamp|gemini exchange|crypto\.com|kucoin|upbit|robinhood|htx|huobi|bitget|gate\.io|mexc|bitmart|delta exchange|wazirx|coindcx|coinswitch|hyperliquid|crypto exchanges?)\b`, 0, 0.3, 'exchange news can sway sentiment across crypto'),
  ]),
};

const PRIORITY = ['stablecoin', 'security', 'hack', 'liquidation', 'whale', 'etf', 'regulation', 'macro', 'unlock', 'listing',
  'institutional', 'upgrade', 'mining', 'adoption', 'price', 'market', 'exchange'];
for (const id of Object.keys(TOPICS)) {
  const t = TOPICS[id];
  t.id = id;
  for (const r of t.rules) {
    r.topic = id;
    if (typeof r.dir !== 'number') r.dir = t.dir; // rules may lean on the topic's default direction/impact
    if (typeof r.impact !== 'number') r.impact = t.impact;
  }
}
// Directional rules claim their words first, then neutral topic rules fill in the gaps.
const ORDERED_RULES = [
  ...PRIORITY.flatMap((t) => TOPICS[t].rules.filter((r) => r.dir !== 0 || r.first)),
  ...PRIORITY.flatMap((t) => TOPICS[t].rules.filter((r) => r.dir === 0 && !r.first)),
];

// --------------------------------------------------------------------------------------- matching

const NEGATION_BEFORE = /\b(?:not|no\b(?![.\d])|never|without|nor|denies|denied|deny|denying|rules? out|ruled out|won't|wont|isn't|isnt|aren't|arent|wasn't|wasnt|weren't|werent|didn't|didnt|doesn't|doesnt|don't|dont|hasn't|hasnt|haven't|havent|hadn't|cannot|can't|cant|fails? to|failed to|unlikely to|no sign of|false|fake|debunks?|debunked|dismiss(?:es|ed)? (?:fears|talk|reports|rumou?rs) of)\b[^,;:]*$/;
const NEGATION_AFTER = /^(?:[\s"')]*(?:(?:is|was|were|are|has been|have been|claims?|reports?|rumou?rs?|fears?)\s+)?(?:denied|debunked|ruled out|false|fake|unfounded|unconfirmed|averted|overblown|unproven)\b|(?:\W*[\w$']+){0,2}?\s*\?\s*(?:not yet|no|unlikely|doubtful)\b)/;
const PAST_BEFORE = /\b(?:after|since|following|post|anniversary of|last (?:month|year|week)(?:'s)?|earlier|previous|prior|cites?|citing|in the wake of|blamed on|lessons? from|reports? (?:into|on)|post ?mortem (?:of|on|into)|probe into|investigation into|tied to|linked to)\b[^,;:]*$/;
const PAST_AFTER = /^[\s"']*(?:post ?mortem|report|probe|investigation|anniversary|recovery|aftermath|victims?|haul|loot|launderers?|laundering|suspects?|response)\b/;
const HYPOTHETICAL = /\b(?:could|may|might|would|if|whether|will|predicts?|forecasts?|expects?|eyes|sees|names the year|to reclaim|path to)\b[^,;:]*$/;
const SIDE_CLAUSE = [
  [/\b(?:despite|even as|in spite of|though|although)\b/g, 0.35],
  [/\b(?:amid|amidst|as|while|ahead of|after|following)\b/g, 0.5],
];
const LOC_WEIGHT = { title: 1, summary: 0.5 };

/** Lower-case text with straight quotes and hyphens turned into spaces, for rule matching. */
function normText(s) {
  return str(s)
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201a\u201b\u2032`\u00b4]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .toLowerCase()
    .replace(/\bu\.s\.(?:a\.)?/g, 'us ')
    .replace(/(\w)-(?=\w)/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sideClauseFactor(sentence, start) {
  let f = 1;
  for (const [marker, weight] of SIDE_CLAUSE) {
    marker.lastIndex = 0;
    let m;
    while ((m = marker.exec(sentence)) && m.index < start) {
      if (m.index >= 3) f = Math.min(f, weight);
    }
  }
  return f;
}

/** All rule hits in one field; overlapping hits are resolved in favour of the earlier (more specific) rule. */
function scanField(text, field) {
  const hits = [];
  if (!text) return hits;
  const sentences = field === 'title' ? [text] : text.split(/(?<=[.!?])\s+(?=[a-z0-9$"'(])/);
  for (const sentence of sentences) {
    const taken = [];
    for (const r of ORDERED_RULES) {
      for (const m of sentence.matchAll(r.re)) {
        const start = m.index;
        const end = start + m[0].length;
        if (end === start || taken.some(([a, b]) => start < b && end > a)) continue;
        taken.push([start, end]);
        const before = sentence.slice(Math.max(0, start - 36), start);
        const after = sentence.slice(end, end + 36);
        hits.push({
          rule: r,
          field,
          text: m[0],
          negated: !r.noNeg && (NEGATION_BEFORE.test(before) || NEGATION_AFTER.test(after)),
          past: !!r.past && (PAST_BEFORE.test(before) || PAST_AFTER.test(after)),
          hypothetical: !!r.hypo && HYPOTHETICAL.test(before),
          side: sideClauseFactor(sentence, start),
        });
      }
    }
  }
  return hits;
}

// Story-level context: a hack mentioned in a recovery story (or flagged as past in the headline) is old
// news everywhere in the item, and a "hack" that only exposed customer data is a minor event.
function applyContext(hits) {
  const recovery = hits.some((h) => h.rule.recovery && !h.negated);
  const pastHeadline = hits.some((h) => h.rule.past && h.field === 'title' && h.past);
  const dataOnly = hits.some((h) => h.rule.tag === 'data breach');
  for (const h of hits) {
    if (h.rule.topic !== 'hack' || h.rule.dir >= 0) continue;
    if (recovery || pastHeadline) h.past = true;
    if (dataOnly) h.minor = true;
  }
  return hits;
}

function scoreHits(rawHits) {
  const best = new Map();
  for (const h of applyContext(rawHits)) {
    let d = h.rule.dir;
    if (h.negated) d = d > 0 ? -d * 0.6 : -d * 0.15; // "not approved" hurts more than "no hack" helps
    if (h.past) d *= 0.1;
    if (h.minor) d *= 0.25;
    if (h.hypothetical) d *= 0.5;
    h.dir = d;
    h.contribution = d * LOC_WEIGHT[h.field] * h.side;
    h.impact = h.rule.impact * (h.field === 'title' ? 1 : 0.8) * (h.negated ? 0.4 : 1) * (h.past ? 0.6 : 1)
      * (h.minor ? 0.6 : 1) * (h.hypothetical ? 0.7 : 1);
    const key = `${h.field}:${h.rule.topic}:${h.rule.tag}`;
    const prev = best.get(key);
    if (!prev || Math.abs(h.contribution) > Math.abs(prev.contribution) || (h.contribution === prev.contribution && h.impact > prev.impact)) best.set(key, h);
  }
  return [...best.values()];
}

/** Topic ids found in a piece of text (asset-agnostic). */
export function tagTopics(text) {
  const hits = scoreHits(scanField(normText(Array.isArray(text) ? text.map(str).join(' ') : text), 'title'));
  return orderTopics(hits);
}

function orderTopics(hits) {
  const rank = new Map();
  hits.forEach((h, i) => {
    const w = Math.max(Math.abs(h.contribution), h.impact * 0.5);
    const cur = rank.get(h.rule.topic);
    if (!cur || w > cur.w) rank.set(h.rule.topic, { w, i: cur ? Math.min(cur.i, i) : i });
  });
  return [...rank.entries()].sort((a, b) => b[1].w - a[1].w || a[1].i - b[1].i).map(([t]) => t);
}

// --------------------------------------------------------------------------------------- analysis

const SPECULATIVE = /\?|\b(?:could|might|may|prediction|predicts?|forecasts?|what to know|explained|here's|heres|how to|what is|guide|opinion|podcast|video|interview|watch)\b/;
const ROUNDUP = /\b(?:and more|the daily|newsletter|roundup|round up|recap|week in review|weekly wrap|live updates|what happened in crypto today|asia express)\b/;
const BIG_AMOUNT = /\$\s?\d[\d,.]*\s?(?:b|bn|billion|t|tn|trillion)\b|\b\d[\d,.]*\s?(?:billion|trillion)\b/;
const MID_AMOUNT = /\$\s?\d{3}[\d,.]*\s?(?:m|mn|million)\b|\b\d{3}\s?million\b/;
const SUPERLATIVE = /\b(?:record|all time|historic|largest|biggest|unprecedented|first ever|worst|best)\b/;
// Topics whose effect reads naturally as "... BTC and ETH" when no asset is named; others say "crypto".
const MARKET_PAIR_TOPICS = new Set(['macro', 'market', 'liquidation', 'stablecoin', 'etf', 'price', 'whale', 'institutional']);
// Topics that only appear in crypto stories, so they count as crypto context on their own.
const CRYPTO_TOPICS = new Set(['stablecoin', 'liquidation', 'whale', 'exchange', 'unlock', 'market']);

const labelFor = (s) => (s > 0.15 ? 'bullish' : s < -0.15 ? 'bearish' : 'neutral');
const impactLabel = (x) => (x >= 0.65 ? 'high' : x >= 0.4 ? 'medium' : 'low');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function whyOf(h, scope, assets, tracked) {
  if (!h) return '';
  if (h.negated) return h.rule.dir > 0 ? `no ${h.rule.tag} yet, which disappoints bulls` : `the news plays down ${h.rule.tag} fears`;
  if (h.past && h.rule.dir < 0) return `the ${h.rule.tag} itself is old news`;
  const assetsText = scope === 'asset' ? listJoin(assets)
    : scope === 'market' ? (MARKET_PAIR_TOPICS.has(h.rule.topic) ? listJoin(tracked.slice(0, 2)) : 'crypto')
      : 'the token involved';
  return h.rule.why.replace(/\{assets\}/g, assetsText);
}

function effectLine(label, scope, assets, hits, tracked) {
  const trackedText = listJoin(tracked, 'or');
  if (scope === 'none') return `No clear link to ${trackedText}`;
  const why = (h) => whyOf(h, scope, assets, tracked);
  const directional = hits.filter((h) => h.contribution !== 0);
  const live = directional.filter((h) => !h.past);
  const strongestOf = (list, sign) => list.filter((h) => Math.sign(h.contribution) === sign)
    .sort((a, b) => sign * (b.contribution - a.contribution))[0];
  const pos = strongestOf(live, 1) || strongestOf(directional, 1);
  const neg = strongestOf(live, -1) || strongestOf(directional, -1);
  const livePos = strongestOf(live, 1);
  const liveNeg = strongestOf(live, -1);
  const strongest = [...hits].sort((a, b) => b.impact - a.impact)[0];
  let text;
  let mixed = false;
  if (label === 'bullish') text = why(pos);
  else if (label === 'bearish') text = why(neg);
  else if (livePos && liveNeg && Math.min(livePos.contribution, -liveNeg.contribution) >= 0.15) {
    mixed = true;
    text = `${why(livePos)}, but ${why(liveNeg)}`;
  } else {
    const loudest = [...live].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))[0];
    text = why(loudest || strongest) || 'no clear price driver in this headline';
  }
  if (scope === 'other') return `Little direct effect on ${trackedText} — ${text}`;
  if (scope === 'market') return `${mixed ? 'Market-wide, mixed' : 'Market-wide'}: ${text}`;
  return `${mixed ? 'Mixed' : cap(label)} for ${listJoin(assets)} — ${text}`;
}

function describeHit(h) {
  const kind = h.contribution > 0 ? 'bullish' : h.contribution < 0 ? 'bearish' : 'topic';
  const flags = [h.field === 'title' ? 'headline' : 'summary', h.negated && 'negated', h.past && 'old news',
    h.minor && 'data only', h.hypothetical && 'hypothetical', h.side < 1 && 'side clause'];
  return `${kind}: ${h.rule.tag} (${flags.filter(Boolean).join(', ')})`;
}

const EMPTY_ITEM = { title: '', link: '', published: null, summary: '', image: null, source: '', categories: [] };

/**
 * Score one item. Returns a NEW object: the item plus { id, assets, topics, scope, sentiment (-1..1),
 * sentimentLabel, impact, impactScore (0..1), effect, reasons }. Only the raw text fields are read, so
 * re-analysing an analysed item gives the same result. `scope` is 'asset' (names a tracked asset),
 * 'market' (market-wide), 'other' (about another coin) or 'none' (not crypto/macro news).
 * ctx: { assets?: string[] } limits the tracked assets.
 */
export function analyzeItem(item, ctx) {
  const base = isObj(item) ? item : EMPTY_ITEM;
  const tracked = trackedAssets(ctx);
  const title = cleanText(str(base.title));
  const summary = cleanText(str(base.summary));
  const categories = Array.isArray(base.categories) ? base.categories.map(str).filter(Boolean) : [];
  const full = `${title} \n ${summary}`;
  const titleOther = OTHER_COINS.test(title) || OTHER_TICKERS.test(title);
  let assets = tagAssets([title, summary, categories.join(', ')], tracked);
  // A headline about another coin keeps tracked assets only if the headline itself names them.
  if (titleOther && !tagAssets(title, tracked).length) assets = [];
  const hits = scoreHits([...scanField(normText(title), 'title'), ...scanField(normText(summary), 'summary')]);

  const macroDirectional = hits.some((h) => h.rule.topic === 'macro' && h.dir !== 0);
  const macroSignal = hits.some((h) => h.rule.topic === 'macro' && h.field === 'title');
  const cryptoContext = assets.length > 0 || CRYPTO_CONTEXT.test(full) || hits.some((h) => CRYPTO_TOPICS.has(h.rule.topic));
  let scope;
  if (assets.length) scope = 'asset';
  else if (!hits.length || (!cryptoContext && !macroSignal)) scope = 'none';
  else if ((titleOther || OTHER_COINS.test(full) || OTHER_TICKERS.test(full)) && !macroDirectional) scope = 'other';
  else scope = 'market';

  const sentiment = round2(Math.tanh(hits.reduce((acc, h) => acc + h.contribution, 0)));
  const sentimentLabel = labelFor(sentiment);

  const reasons = [];
  const ranked = [...hits].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution) || b.impact - a.impact);
  let impact = hits.reduce((acc, h) => Math.max(acc, h.impact), 0);
  const top = ranked.find((h) => h.impact === impact);
  if (top && impact >= 0.6) reasons.push(`impact: ${top.rule.tag} is usually market-moving`);
  if (!hits.length) impact = 0.1;
  const directional = new Set(hits.filter((h) => h.dir !== 0).map((h) => h.rule.tag));
  if (directional.size > 1) impact += Math.min(0.1, 0.03 * (directional.size - 1));
  if (directional.size) {
    const norm = normText(full);
    if (BIG_AMOUNT.test(norm)) {
      impact += 0.1;
      reasons.push('impact +: billion-dollar scale');
    } else if (MID_AMOUNT.test(norm)) {
      impact += 0.05;
      reasons.push('impact +: hundreds of millions involved');
    }
    if (SUPERLATIVE.test(normText(title))) {
      impact += 0.05;
      reasons.push('impact +: record or superlative in headline');
    }
  }
  if (SPECULATIVE.test(normText(title))) {
    impact *= 0.85;
    reasons.push('impact −: speculative or explainer headline');
  }
  if (ROUNDUP.test(normText(title))) {
    impact *= 0.75;
    reasons.push('impact −: news roundup');
  }
  if (scope === 'other') {
    impact = Math.min(impact * 0.7, 0.4);
    reasons.push('impact capped: about a coin you do not track');
  } else if (scope === 'none') {
    impact = Math.min(impact, 0.1);
    reasons.push('impact capped: no link to crypto or macro');
  }
  const impactScore = round2(clamp(impact, 0, 1));
  reasons.unshift(...ranked.slice(0, 6).map(describeHit));

  return {
    ...base,
    id: itemId(base),
    assets,
    topics: orderTopics(hits),
    scope,
    sentiment,
    sentimentLabel,
    impact: impactLabel(impactScore),
    impactScore,
    effect: effectLine(sentimentLabel, scope, assets, hits, tracked),
    reasons: reasons.slice(0, 9),
  };
}

function newestFirst(a, b) {
  const ta = toMs(a.published);
  const tb = toMs(b.published);
  if (ta !== tb) {
    if (ta == null) return 1;
    if (tb == null) return -1;
    return tb - ta;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Analyze every item, merge duplicates across sources and sort newest first. */
export function analyzeAll(items, ctx) {
  const analyzed = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!isObj(it) || (!str(it.title).trim() && !str(it.link).trim())) continue;
    analyzed.push(analyzeItem(it, ctx));
  }
  return dedupe(analyzed).sort(newestFirst);
}

// ------------------------------------------------------------------------------------ market mood

const MOOD_SHRINK = 0.25; // pulls thin evidence toward neutral
const moodLabel = (s) => (s > 0.1 ? 'bullish' : s < -0.1 ? 'bearish' : 'neutral');

/**
 * Impact-weighted sentiment of the items published in the last `hours` (default 6) before `now`.
 * Market-wide items count for every asset at half weight; items about other coins are ignored.
 * -> { overall: { score, label, count, bullish, bearish }, byAsset: { BTC: {...}, ... }, topTopics: [{ topic, label, count, direction, score }] }
 */
export function marketMood(items, opts) {
  const o = isObj(opts) ? opts : {};
  const hours = Number(o.hours) > 0 ? Number(o.hours) : 6;
  const nowMs = toMs(o.now) ?? Date.now();
  const from = nowMs - hours * 3600000;
  const tracked = trackedAssets(o);
  const list = dedupe((Array.isArray(items) ? items : []).filter(isObj).map((it) => analyzeItem(it, o)))
    .filter((it) => {
      const t = toMs(it.published);
      return t != null && t >= from && t <= nowMs + 5 * 60000;
    });
  const bucket = () => ({ sw: 0, w: 0, count: 0, bullish: 0, bearish: 0 });
  const add = (b, it, k) => {
    const w = Math.max(0.05, it.impactScore) * k;
    b.sw += it.sentiment * w;
    b.w += w;
    b.count++;
    if (it.sentimentLabel === 'bullish') b.bullish++;
    else if (it.sentimentLabel === 'bearish') b.bearish++;
  };
  const overall = bucket();
  const per = Object.fromEntries(tracked.map((a) => [a, bucket()]));
  const topics = new Map();
  for (const it of list) {
    if (it.scope !== 'asset' && it.scope !== 'market') continue;
    add(overall, it, 1);
    for (const a of tracked) {
      if (it.assets.includes(a)) add(per[a], it, 1);
      else if (it.scope === 'market') add(per[a], it, 0.5);
    }
    for (const t of it.topics) {
      if (t === 'market' || !hasOwn(TOPICS, t)) continue;
      if (!topics.has(t)) topics.set(t, bucket());
      add(topics.get(t), it, 1);
    }
  }
  const finish = (b) => {
    const score = round2(b.w ? b.sw / (b.w + MOOD_SHRINK) : 0);
    return { score, label: moodLabel(score), count: b.count, bullish: b.bullish, bearish: b.bearish };
  };
  const topTopics = [...topics.entries()]
    .map(([t, b]) => {
      const score = round2(b.w ? b.sw / b.w : 0);
      return { topic: t, label: TOPICS[t].label, count: b.count, direction: moodLabel(score), score };
    })
    .sort((a, b) => b.count - a.count || Math.abs(b.score) - Math.abs(a.score) || (a.topic < b.topic ? -1 : 1))
    .slice(0, 5);
  return {
    overall: finish(overall),
    byAsset: Object.fromEntries(tracked.map((a) => [a, finish(per[a])])),
    topTopics,
  };
}

// --------------------------------------------------------------------------------- price reaction

/**
 * Move since a headline: from = open of the candle containing item.published, to = nowPrice
 * (or the last close). candles: [{ time (unix s), open, high, low, close }] oldest first.
 * Returns { pct (percent, 2.35 = +2.35%), from, to } or null when the time is before the data,
 * in the future (opts.now, default Date.now()) or inputs are unusable.
 */
export function priceReaction(item, candles, nowPrice, opts) {
  const t = toMs(isObj(item) ? item.published : null);
  if (t == null) return null;
  const o = isObj(opts) ? opts : {};
  const nowMs = toMs(o.now) ?? Date.now();
  if (t > nowMs) return null;
  const cs = (Array.isArray(candles) ? candles : [])
    .filter(isObj)
    .map((c) => {
      const raw = typeof c.time === 'number' ? c.time : Number(c.time);
      const time = Number.isFinite(raw) ? (raw > 1e11 ? raw / 1000 : raw) : (toMs(c.time) ?? NaN) / 1000;
      return { time, open: Number(c.open), close: Number(c.close) };
    })
    .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.open) && c.open > 0)
    .sort((a, b) => a.time - b.time);
  if (!cs.length) return null;
  const ts = t / 1000;
  if (ts < cs[0].time) return null;
  // Candle interval = smallest gap between candles (missing candles only make gaps larger).
  const step = cs.slice(1).map((c, i) => c.time - cs[i].time).filter((d) => d > 0).reduce((a, d) => Math.min(a, d), Infinity);
  let idx = cs.length - 1;
  while (idx > 0 && cs[idx].time > ts) idx--;
  let candle = cs[idx];
  if (Number.isFinite(step) && ts >= candle.time + step) {
    if (idx === cs.length - 1) return null; // after the last candle closed: no data yet
    candle = cs[idx + 1]; // inside a data gap: first price after the news
  }
  const last = cs[cs.length - 1];
  const np = Number(nowPrice);
  const to = nowPrice != null && Number.isFinite(np) && np > 0 ? np : Number.isFinite(last.close) && last.close > 0 ? last.close : null;
  if (to == null) return null;
  return { pct: round2((to / candle.open - 1) * 100), from: candle.open, to };
}

// ------------------------------------------------------------------------------------ LLM brief

const stamp = (published) => {
  const p = parseDate(published);
  return p ? `${p.slice(0, 16).replace('T', ' ')} UTC` : 'time unknown';
};

/**
 * Chat messages for a 4–6 bullet market brief grounded only in the given headlines.
 * opts: { assets?: string[], max?: number (default 20) } -> { system, user }
 */
export function briefPrompt(items, opts) {
  const o = isObj(opts) ? opts : {};
  const assets = trackedAssets(o);
  const max = Number.isInteger(o.max) && o.max > 0 ? Math.min(o.max, 50) : 20;
  const pool = dedupe((Array.isArray(items) ? items : []).filter(isObj).map((it) => analyzeItem(it, { assets })))
    .filter((it) => it.title && it.scope !== 'none');
  const top = [...pool].sort((a, b) => b.impactScore - a.impactScore || newestFirst(a, b)).slice(0, max).sort(newestFirst);
  const lines = top.map((it, i) => {
    const scope = it.assets.length ? it.assets.join('/') : it.scope === 'market' ? 'market-wide' : 'other coins';
    const head = `${i + 1}. [${stamp(it.published)}] ${it.title} (${it.source || 'unknown source'})`;
    const tags = `   tags: ${it.sentimentLabel}, ${it.impact} impact, ${scope}`;
    return it.summary ? `${head}\n${tags}\n   ${truncate(it.summary, 220)}` : `${head}\n${tags}`;
  });
  const names = assets.map((a) => `${a} (${ASSET_NAMES[a]})`).join(', ');
  const system = [
    'You are a careful crypto market analyst writing a short brief for an active trader.',
    `Using ONLY the headlines the user provides, write 4 to 6 concise bullet points covering: what matters most right now; the likely short-term effect on each of ${assets.join(', ')} (say "no clear driver" when the headlines do not support a view); and what to watch next.`,
    'Do not invent facts, numbers, prices, dates or events that are not in the headlines. If the headlines are thin or conflict, say so. Use hedged language such as "could" or "tends to".',
    'Plain text only: start each bullet with "- ", no headings or preamble.',
    'End with a final line that says exactly: Not financial advice.',
  ].join(' ');
  const user = [
    `Tracked assets: ${names}.`,
    top.length
      ? 'Latest headlines (newest first; tags are automatic keyword estimates, not facts):'
      : 'No headlines are available right now; say so briefly and keep the brief generic.',
    ...lines,
    '',
    `Write the brief now: 4-6 bullets including the likely effect on ${assets.join(', ')} and what to watch, then "Not financial advice."`,
  ].join('\n');
  return { system, user };
}
