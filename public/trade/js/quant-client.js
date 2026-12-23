// Starts Quant lab jobs in a Web Worker (quant-worker.js). Browsers that can't start one run them on the page instead.
let worker = null;
let broken = false;
let seq = 0;
const jobs = new Map(); // id → { type, payload, resolve, reject, onProgress }

async function here(job) {
  try {
    const { runJob } = await import('./quant-jobs.js');
    job.resolve(await runJob(job.type, job.payload, job.onProgress));
  } catch (e) { job.reject(e); }
}

/** The worker never came up: finish everything it was given on the page. */
function giveUp() {
  if (broken) return;
  broken = true;
  if (worker) worker.terminate();
  worker = null;
  const left = [...jobs.values()];
  jobs.clear();
  for (const j of left) here(j);
}

function start() {
  if (worker || broken) return;
  try {
    worker = new Worker(new URL('./quant-worker.js', import.meta.url), { type: 'module' });
  } catch { giveUp(); return; }
  const slow = setTimeout(giveUp, 15000);
  worker.onmessage = (e) => {
    const m = e.data || {};
    if (m.ready) { clearTimeout(slow); return; }
    const j = jobs.get(m.id);
    if (!j) return;
    if (m.progress) { j.onProgress(m.progress); return; }
    jobs.delete(m.id);
    if (m.error) j.reject(new Error(m.error));
    else j.resolve(m.result);
  };
  worker.onerror = (e) => { clearTimeout(slow); if (e && e.preventDefault) e.preventDefault(); giveUp(); };
}

/** Run a job: 'assess' (votes now), 'test' (one strategy) or 'research' (everything). */
export function quantJob(type, payload = {}, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const job = { type, payload: JSON.parse(JSON.stringify(payload)), resolve, reject, onProgress };
    start();
    if (!worker) { here(job); return; }
    seq += 1;
    jobs.set(seq, job);
    worker.postMessage({ id: seq, type, payload: job.payload });
  });
}
