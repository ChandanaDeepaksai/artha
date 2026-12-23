// Artha form filler: puts the details Artha prepared into a job application form. It runs only after you press "Fill this
// form", fills only empty fields you can see, never presses Submit, leaves personal questions (gender, religion, ID numbers,
// consent) to you, and refuses to run on LinkedIn, which doesn't allow form fillers.
(() => {
  const tidy = (s) => String(s || '').replace(/[*✱]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = (s) => tidy(String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-[\].:]+/g, ' ')).toLowerCase();

  /** All fields on the page, also inside open web components. */
  function fields(root, out = []) {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) fields(el.shadowRoot, out);
      if (/^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) out.push(el);
    }
    return out;
  }

  /** What a field is called on the page: its label, or the nearest words above it. */
  function labelOf(el) {
    const root = el.getRootNode();
    const by = (id) => (root.getElementById ? root.getElementById(id) : document.getElementById(id));
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(by).filter(Boolean).map((x) => x.textContent);
    if (ids.length && tidy(ids.join(' '))) return tidy(ids.join(' '));
    if (el.id) { const l = [...root.querySelectorAll('label[for]')].find((x) => x.htmlFor === el.id); if (l && tidy(l.textContent)) return tidy(l.textContent); }
    const wrap = el.closest('label');
    if (wrap && tidy(wrap.textContent)) return tidy(wrap.textContent);
    if (tidy(el.getAttribute('aria-label'))) return tidy(el.getAttribute('aria-label'));
    let box = el.parentElement;
    for (let i = 0; i < 4 && box; i++, box = box.parentElement) {
      if (box.querySelectorAll('input:not([type=hidden]),textarea,select').length > 1) break;
      const t = [...box.querySelectorAll('label,legend,h2,h3,h4,h5,p,span,div')].filter((x) => !x.contains(el) && x.compareDocumentPosition(el) & 4).map((x) => tidy(x.textContent)).find((x) => x && x.length < 160);
      if (t) return t;
    }
    return '';
  }

  const NEVER = /\b(?:password|captcha|ssn|social security|a+dha+r|pan (?:no|number|card)|passport|gender|\bsex\b|race|ethnic|hispanic|veteran|disabilit|religion|caste|marital|father|mother|spouse|date of birth|\bdob\b|\bage\b|pronoun|orientation|agree|consent|terms|privacy|signature|otp|criminal|convicted)\b/i;
  const OTHERS = /\b(?:refer(?:rer|ral|red|ee|ence)(?:'?s)?|emergency|manager(?:'?s)?|supervisor|recruiter|guardian|nominee|alternat(?:e|ive)|secondary|newsletter|subscribe)\b/i;
  const SPECIFIC = /\b(?:with|using|in)\s+(?!years?\b|total\b|months?\b)[a-z][\w.+#/ -]*\s*\??$|\bexperience (?:with|using|in)\b/i; // "…experience with Kubernetes?"
  const RULES = [
    ['firstName', /\b(?:first|given|fore)\s*name\b/i, 'given-name'], ['lastName', /\b(?:last|family)\s*name\b|\bsurname\b/i, 'family-name'],
    ['email', /\be-?\s?mail\b/i, 'email'], ['phone', /\b(?:phone|mobile|telephone|whats ?app)\b|\bcontact (?:no|number)\b/i, 'tel'],
    ['linkedin', /\blinked\s?in\b/i], ['github', /\bgit\s?hub\b/i], ['website', /\b(?:portfolio|website|personal site|blog)\b/i, 'url'],
    ['ectc', /\bexpect(?:ed|ation|ations|ing)?\b.{0,24}\b(?:ctc|salary|compensation|package|pay)\b|\b(?:salary|compensation|ctc|pay)\b.{0,12}\bexpect|\bdesired (?:salary|ctc|compensation|pay)\b|\bectc\b/i],
    ['ctc', /\b(?:current|present|last|existing)\b.{0,24}\b(?:ctc|salary|compensation|package)\b|\bcctc\b/i],
    ['notice', /\bnotice period\b|\bhow soon\b|\bearliest (?:start|joining|date)\b|\bwhen can you (?:start|join)\b|\bavailab(?:le|ility) to (?:start|join)\b/i],
    ['relevantYears', /\brelevant\b.{0,20}\bexperience\b/i], ['years', /\b(?:total|overall)\b.{0,30}\bexperience\b|\byears? of (?:professional |work(?:ing)? |total )?experience\b|\bexperience\b.{0,6}\b(?:in )?\(?(?:years?|yrs)\b|\byoe\b/i],
    ['company', /\b(?:current|present|most recent) (?:company|employer|organi[sz]ation)\b|^(?:company|employer|organi[sz]ation)(?: name)?$/i, 'organization'], ['title', /\b(?:current|present) (?:job )?(?:title|role|designation|position)\b|^(?:job title|designation)$/i, 'organization-title'],
    ['city', /\b(?:current|present) (?:location|city)\b|^(?:location|city)\b|\bwhere (?:are you|do you)\b.{0,20}\b(?:based|live|located)\b/i, 'address-level2'],
    ['reason', /\breason for (?:job )?(?:change|leaving|looking)\b/i], ['cover', /\bcover (?:letter|note)\b|\badditional information\b|\banything else\b|\bmessage to the\b|\bintroduce yourself\b/i],
    ['fullName', /\bname\b/i, 'name'],
  ];
  const NOT_NAME = /\b(?:company|employer|father|mother|school|college|university|institut|refer|manager|user|file|preferred|middle|event|project)\b/i;

  /** → the kit's key for a field, or null when it's a question only you can answer. */
  function keyFor(el, label) {
    const attrs = words([el.name, el.id, el.placeholder].join(' '));
    if (NEVER.test(label) || NEVER.test(attrs)) return null;
    const others = OTHERS.test(label) || OTHERS.test(attrs); // your referrer's email, an emergency contact, a newsletter
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).pop();
    for (const text of [label, attrs]) {
      if (!text) continue;
      for (const [key, re] of RULES) {
        if (!re.test(text) || (key === 'fullName' && NOT_NAME.test(text)) || (/^(?:years|relevantYears)$/.test(key) && SPECIFIC.test(text.replace(/\s*\(.*?\)\s*$/, '')))) continue;
        if (key === 'cover' ? el.tagName !== 'TEXTAREA' : others) continue;
        return key;
      }
      if (label && text === label && label.length > 3) break; // a clear label that isn't one of ours: leave it to you
    }
    const hit = !others && RULES.find(([, , a]) => a && a === auto);
    return hit ? hit[0] : null;
  }

  const numeric = (el) => el.type === 'number' || /numeric|decimal/.test(el.inputMode || '');
  function valueFor(key, kit, el, label) {
    const v = kit[key];
    if (v == null || v === '') return '';
    if (el.type === 'date') return key === 'notice' && kit.noticeDays != null ? new Date(Date.now() + Number(kit.noticeDays) * 864e5).toLocaleDateString('en-CA') : '';
    if (/^(?:month|week|time|datetime-local)$/.test(el.type)) return '';
    if (key === 'ctc' || key === 'ectc') {
      const n = Number(v);
      if (!Number.isFinite(n)) return numeric(el) ? '' : String(v);
      if (/\b(?:lpa|lakhs?|lacs?)\b/i.test(label)) return String(n);
      if (numeric(el) || /\b(?:inr|rupees|annual|per annum|rs)\b|₹/i.test(label)) return String(Math.round(n * 100000));
      return `${n} LPA`;
    }
    if (key === 'notice') return numeric(el) || /\bdays\b/i.test(label) ? String(kit.noticeDays ?? '') : String(v);
    if (/^(?:years|relevantYears)$/.test(key)) return numeric(el) && el.step !== 'any' && !/\./.test(el.step || '') ? String(Math.floor(Number(v))) : String(v);
    return String(v);
  }

  /** The option of a drop-down that says the same thing, or null. */
  function optionFor(el, key, kit) {
    const options = [...el.options].filter((o) => o.value !== '' && !o.disabled);
    const days = (t) => { if (/\bimmediate|\bnow\b|\b0 days?\b|serving/i.test(t)) return [0, 0]; const m = /(\d+)\s*(?:-|–|to)?\s*(\d+)?\s*(day|week|month)/i.exec(t); if (!m) return null; const k = { day: 1, week: 7, month: 30 }[m[3].toLowerCase()]; const a = Number(m[1]) * k; const b = m[2] ? Number(m[2]) * k : a; return /more|above|\+|over/i.test(t) ? [a + 1, 999] : /less|within|up ?to|below|under/i.test(t) ? [0, b] : m[2] ? [a, b] : [a, a]; };
    const years = (t) => { const m = /(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/.exec(t); if (m) return [Number(m[1]), Number(m[2])]; const p = /(\d+(?:\.\d+)?)\s*\+|(?:more than|over)\s*(\d+)/i.exec(t); if (p) return [Number(p[1] || p[2]), 99]; const s = /(?:less than|under|<)\s*(\d+)/i.exec(t); return s ? [0, Number(s[1])] : null; };
    const inside = (range, v) => range && v >= range[0] && v <= range[1];
    if (key === 'notice' && kit.noticeDays != null) { const d = Number(kit.noticeDays); return options.find((o) => { const r = days(o.text); return r && r[0] === d && r[1] === d; }) || options.find((o) => inside(days(o.text), d)) || null; }
    if (key === 'years' || key === 'relevantYears') return options.find((o) => inside(years(o.text), Number(kit[key]))) || null;
    const want = words(kit[key]);
    return want ? options.find((o) => words(o.text) === want) || options.find((o) => words(o.text).split(' ').includes(want)) || null : null;
  }

  function put(el, value) {
    const w = el.ownerDocument.defaultView || window;
    const proto = { TEXTAREA: w.HTMLTextAreaElement, SELECT: w.HTMLSelectElement }[el.tagName] || w.HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value); // the page's own framework notices this
    for (const type of ['input', 'change']) el.dispatchEvent(new w.Event(type, { bubbles: true, composed: true }));
    el.dispatchEvent(new w.FocusEvent('blur', { composed: true }));
    el.dispatchEvent(new w.FocusEvent('focusout', { bubbles: true, composed: true }));
    el.style.outline = '2px solid #5fae8f';
    el.style.outlineOffset = '1px';
  }

  /** Can a person see it? Hidden fields are often there to catch robots, so they must stay empty. */
  function visible(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.right + scrollX < 1 || r.bottom + scrollY < 1 || getComputedStyle(el).visibility === 'hidden') return false;
    for (let x = el; x; x = x.parentElement || (x.getRootNode().host || null)) {
      const s = getComputedStyle(x);
      if (x.getAttribute('aria-hidden') === 'true' || Number(s.opacity) < 0.05) return false;
      if (x !== el && s.overflow !== 'visible') { const b = x.getBoundingClientRect(); if (b.width < 4 || b.height < 4) return false; }
    }
    return true;
  }
  const required = (el, label, raw) => el.required || el.getAttribute('aria-required') === 'true' || /[*✱]/.test(raw);

  /** The question above a group of radio buttons or checkboxes. */
  function questionOf(el, group) {
    const set = el.closest('fieldset,[role=radiogroup],[role=group]');
    const legend = set && set.querySelector('legend');
    if (legend && tidy(legend.textContent)) return tidy(legend.textContent);
    if (group.length < 2) return labelOf(el);
    const ids = set ? (set.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)).filter(Boolean) : [];
    if (ids.length) return tidy(ids.map((x) => x.textContent).join(' '));
    let box = el.parentElement;
    while (box && !group.every((x) => box.contains(x))) box = box.parentElement;
    for (let i = 0; i < 3 && box; i++, box = box.parentElement) {
      if ([...box.querySelectorAll('input:not([type=hidden]),textarea,select')].some((x) => !group.includes(x))) break;
      const t = [...box.querySelectorAll('legend,label,h2,h3,h4,h5,p,span,div')].filter((x) => !group.some((g) => x.contains(g)) && x.compareDocumentPosition(group[0]) & 4).map((x) => tidy(x.textContent)).find((x) => x && x.length < 200);
      if (t) return t;
    }
    return labelOf(el);
  }

  window.__arthaFill = (kit) => {
    if (/(?:^|\.)linkedin\.com$/i.test(location.hostname)) return { refused: 'linkedin' };
    const out = { filled: [], left: [], resume: false, frames: [] };
    const all = fields(document);
    let files = 0;
    for (const el of all) {
      if (el.type === 'file') {
        files++;
        const label = `${labelOf(el)} ${words([el.name, el.id].join(' '))}`;
        if (out.resume || !kit.resume || el.files.length || /cover|photo|picture|image|certificate|transcript|id proof|portfolio/i.test(label)) continue;
        if (!/resume|résumé|\bcv\b|curriculum/i.test(label) && !(all.filter((x) => x.type === 'file').length === 1 && (!el.accept || /pdf|doc/i.test(el.accept)))) continue;
        const bin = atob(kit.resume.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], kit.resume.name, { type: kit.resume.mime }));
        el.files = dt.files;
        for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
        out.resume = true;
        continue;
      }
      if (/^(?:radio|checkbox)$/.test(el.type)) {
        const group = el.name ? all.filter((x) => x.type === el.type && x.name === el.name && x.form === el.form) : [el];
        if (group[0] === el && !el.disabled && group.some((x) => x.required || x.getAttribute('aria-required') === 'true' || (x.closest('[role=radiogroup],[role=group]') || x).getAttribute('aria-required') === 'true') && !group.some((x) => x.checked)) out.left.push(questionOf(el, group).slice(0, 80));
        continue;
      }
      if (/^(?:hidden|submit|button|reset|image|password|range|color|search)$/.test(el.type) || el.disabled || el.readOnly || el.closest('[role=search],nav,footer') || !visible(el)) continue;
      const label = labelOf(el);
      const own = el.closest('div,li,fieldset');
      const raw = `${label}${own && own.textContent.length < 200 ? own.textContent : ''}`;
      const name = label || tidy(el.placeholder) || tidy(el.name);
      const key = keyFor(el, label);
      const combo = el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list'; // must be picked from its own list
      if (el.tagName === 'SELECT') {
        if (el.selectedIndex > 0 && el.value) continue;
        const o = key && optionFor(el, key, kit);
        if (o) { put(el, o.value); out.filled.push(name); continue; }
      } else if (!tidy(el.value) && key && !combo) {
        const v = valueFor(key, kit, el, label);
        if (v && !(el.maxLength > 0 && v.length > el.maxLength && key !== 'cover')) { put(el, el.maxLength > 0 ? v.slice(0, el.maxLength) : v); out.filled.push(name); continue; }
      } else if (tidy(el.value)) continue;
      if (required(el, label, raw)) { out.left.push(name.slice(0, 80)); el.style.outline = '2px dashed #d9a640'; el.style.outlineOffset = '1px'; }
    }
    out.fields = all.filter((el) => el.type !== 'hidden').length;
    out.files = files;
    if (window === window.top) for (const f of document.querySelectorAll('iframe[src]')) { try { const u = new URL(f.src, location.href); if (/^https:$/.test(u.protocol) && u.origin !== location.origin && f.clientWidth > 250 && f.clientHeight > 200) out.frames.push(u.origin); } catch { /* not a page */ } }
    return out;
  };
})();
