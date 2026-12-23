// Artha Jobs entry point.
import { html, render } from '../../js/lib/ui.js';
import { App } from './app.js';
import { bootJobs } from './store.js';

render(html`<${App} />`, document.getElementById('app'));
bootJobs();

// Installable as its own app ("Artha Jobs"), so LinkedIn posts can be shared to it; the shared service worker keeps it
// opening offline.
if ('serviceWorker' in navigator && window.isSecureContext && location.hostname !== 'localhost') {
  window.addEventListener('load', () => navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {}));
}
