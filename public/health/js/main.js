// Artha Health entry point.
import { html, render } from '../../js/lib/ui.js';
import { App } from './app.js';
import { bootHealth } from './store.js';

render(html`<${App} />`, document.getElementById('app'));
bootHealth();

// Installable as its own app ("Artha Health"); the shared service worker keeps the shell available offline.
if ('serviceWorker' in navigator && window.isSecureContext && location.hostname !== 'localhost') {
  window.addEventListener('load', () => navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {}));
}
