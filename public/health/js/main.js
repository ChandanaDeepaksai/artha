import { html, render } from '../../js/lib/ui.js';
import { App } from './app.js';
import { boot } from './store.js';

render(html`<${App} />`, document.getElementById('root'));
boot();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('../sw.js').catch(() => {});
}
