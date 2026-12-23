// Artha service worker: network-first with an offline fallback to the last good copy.
const CACHE = 'artha-v8';
const SHELL = ['./', './index.html', './css/app.css', './js/main.js', './manifest.webmanifest', './icons/icon.svg'];
const SUB_APPS = ['trade', 'health', 'jobs', 'split', 'tax', 'vault', 'focus', 'travel', 'home'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// PWA share targets (manifest "share_target"): a screenshot or text shared to the installed app from another app is kept
// for the Deals page, or for Artha Jobs when it was shared to that app. The page reads it once and deletes it.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'POST' || url.origin !== self.location.origin || !url.pathname.endsWith('/share-target/')) return;
  const forJobs = url.pathname.endsWith('/jobs/share-target/');
  const key = forJobs ? '/jobs/share-target' : '/share-target';
  event.respondWith((async () => {
    try {
      const form = await req.formData();
      const cache = await caches.open('artha-share');
      const file = form.get('file');
      if (file && typeof file === 'object' && file.size) await cache.put(`${key}/file`, new Response(file, { headers: { 'Content-Type': file.type || 'image/png' } }));
      const text = { title: String(form.get('title') || ''), text: String(form.get('text') || ''), url: String(form.get('url') || '') };
      if (text.title || text.text || text.url) await cache.put(`${key}/text`, new Response(JSON.stringify(text), { headers: { 'Content-Type': 'application/json' } }));
    } catch { /* nothing usable was shared */ }
    return Response.redirect(new URL(forJobs ? './jobs/#/jobs?shared=web' : './#/deals?shared=web', self.registration.scope).href, 303);
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Never cache API calls or broker-login returns (/connect/?code=… carries a one-time code).
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/connect/')) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
        if (hit) return hit;
        // Offline and this exact page wasn't cached: open the right app's last good shell.
        const sub = SUB_APPS.find((s) => url.pathname === `/${s}` || url.pathname.startsWith(`/${s}/`));
        if (sub) return (await caches.match(`./${sub}/`, { ignoreSearch: true })) || caches.match('./index.html');
        return caches.match('./index.html');
      }),
  );
});
