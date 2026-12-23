// Runs one research job on its own thread, so half a minute of number crunching never holds up the trading loop.
// Started by lib/research.js. Reads the long public archive; if that can't be reached, Delta's own (shorter) history.
import { parentPort, workerData } from 'node:worker_threads';
import { futuresHistory, deltaHistory } from './lib/history.js';
import { createDelta } from './lib/delta.js';
import { buildPanel, createLab } from '../public/trade/js/core/quant/panel.js';
import { runResearch } from '../public/trade/js/core/quant/research.js';
import { ASSETS } from '../public/trade/js/core/markets.js';

const say = (m) => parentPort.postMessage(m);
const now = workerData && workerData.now ? workerData.now : Date.now() / 1000;

try {
  let h;
  let note = '';
  try {
    say({ progress: { done: 0, total: 100, text: 'Downloading price history' } });
    h = await futuresHistory({ coins: ASSETS, from: Date.UTC(2020, 0, 1) / 1000, now, onProgress: (p) => say({ progress: { done: Math.round((p.done / p.total) * 50), total: 100, text: 'Downloading price history' } }) });
  } catch (e) {
    note = `The long price archive could not be read (${e.message}); this run used Delta's own, shorter history.`;
    h = await deltaHistory({ delta: createDelta({ env: 'prod' }), coins: ASSETS, now });
  }
  const lab = createLab(buildPanel(h.candles, { funding: h.funding, now }));
  const report = runResearch(lab, { source: h.source }, (p) => say({ progress: { done: 50 + Math.round((p.done / p.total) * 50), total: 100, text: p.text } }));
  say({ report: note ? { ...report, note } : report });
} catch (e) {
  say({ error: e && e.message ? e.message : String(e) });
}
