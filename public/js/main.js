// Entry point.
import { html, render } from './lib/ui.js';
import { App } from './app.js';
import { boot } from './data/store.js';

render(html`<${App} />`, document.getElementById('root'));
boot();

// Installable PWA + offline shell (only on secure origins).
if ('serviceWorker' in navigator && window.isSecureContext && location.hostname !== 'localhost') {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
