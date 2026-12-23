// Web Worker for the Quant lab: keeps the page smooth while thousands of rules are tested.
import { runJob } from './quant-jobs.js';

self.onmessage = async (e) => {
  const { id, type, payload } = e.data || {};
  try {
    const result = await runJob(type, payload, (progress) => self.postMessage({ id, progress }));
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: (err && err.message) || String(err) });
  }
};
self.postMessage({ ready: true });
