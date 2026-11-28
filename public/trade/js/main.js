// Artha Trade entry point.
import { html, render } from '../../js/lib/ui.js';
import { App } from './app.js';
import { bootTrade, initAppearance } from './store.js';

initAppearance();
render(html`<${App} />`, document.getElementById('app'));
bootTrade();

// Installable on phones as its own app ("Artha Trade"); the shared service worker keeps the shell available offline.
if ('serviceWorker' in navigator && window.isSecureContext && location.hostname !== 'localhost') {
  window.addEventListener('load', () => navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {}));
}
