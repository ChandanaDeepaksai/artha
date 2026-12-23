// The small window behind the Artha icon: fills the form in the current tab when you press the button.
const $ = (id) => document.getElementById(id);
const say = (t) => { $('say').textContent = t; };
const list = (title, items, cls) => {
  if (!items.length) return;
  const p = document.createElement('p');
  p.className = cls;
  p.textContent = title;
  const ul = document.createElement('ul');
  const shown = items.length > 13 ? [...items.slice(0, 12), `and ${items.length - 12} more`] : items;
  for (const x of shown) { const li = document.createElement('li'); li.textContent = x; ul.append(li); }
  p.append(ul);
  $('result').append(p);
};

async function run(tab, kit) {
  const target = { tabId: tab.id, allFrames: true };
  await chrome.scripting.executeScript({ target, files: ['fill.js'] });
  const done = await chrome.scripting.executeScript({ target, func: (k) => window.__arthaFill(k), args: [kit] });
  return done.map((d) => d.result).filter(Boolean);
}

async function start() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { kit } = await chrome.storage.session.get('kit');
  const url = (tab && tab.url) || '';
  const host = /^https?:/.test(url) ? new URL(url).hostname : '';
  if (/(?:^|\.)linkedin\.com$/i.test(host)) { say('LinkedIn doesn’t allow form fillers, and using one can get an account restricted. Use the résumé and answers from Artha’s job page instead.'); return; }
  if (!kit) { say('Open a job in Artha Jobs and press “Open the form”. Then come to the form and click this icon again.'); return; }
  if (!host || (kit.from && url.startsWith(kit.from))) { say('Go to the company’s application form, then click this icon there.'); return; }
  $('title').textContent = kit.job || 'Artha form filler';
  say(`Fills in your details${kit.resume ? ` and attaches ${kit.resume.name}` : ''} on ${host}.`);
  const go = $('go');
  go.hidden = false;
  go.onclick = async () => {
    go.disabled = true;
    $('result').textContent = '';
    try {
      let r = await run(tab, kit);
      const top = r.find((x) => x.frames && x.frames.length);
      if (!r.some((x) => x.filled && (x.filled.length || x.resume)) && top) {
        // The form sits in a frame from the company's hiring system: ask for that one site only.
        const origin = top.frames[0];
        if (await chrome.permissions.request({ origins: [`${origin}/*`] })) r = await run(tab, kit);
      }
      const filled = r.flatMap((x) => x.filled || []);
      const left = [...new Set(r.flatMap((x) => x.left || []))];
      if (r.some((x) => x.resume)) filled.unshift(`Résumé: ${kit.resume.name}`);
      if (!filled.length) say('No empty fields Artha knows were found here. If the form has more pages, open the next one and try again.');
      else say('Done. Check every field, answer what’s left, then submit it yourself.');
      list('Still needs you', left, 'warn');
      list(`Filled (${filled.length})`, filled, 'ok');
      go.textContent = 'Fill again';
    } catch { say('This page can’t be filled. Copy the answers from Artha instead.'); }
    go.disabled = false;
  };
}
start();
