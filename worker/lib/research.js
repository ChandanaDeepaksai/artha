// One research run at a time per server, shared by every user on it: the market is the same for everybody.
// `run` is replaceable so tests don't need threads or the network.
const LIMIT_MS = 15 * 60000;

/** Start the thread and resolve with its report. */
export async function threadRun({ onProgress }) {
  const { Worker } = await import('node:worker_threads');
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../quant-thread.js', import.meta.url), { workerData: {}, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    const stop = setTimeout(() => { w.terminate(); reject(new Error('The research run took too long and was stopped')); }, LIMIT_MS);
    const done = (fn, v) => { clearTimeout(stop); w.terminate(); fn(v); };
    w.on('message', (m) => { if (m.progress) onProgress(m.progress); else if (m.report) done(resolve, m.report); else if (m.error) done(reject, new Error(m.error)); });
    w.on('error', (e) => done(reject, e));
    w.on('exit', (code) => { clearTimeout(stop); if (code) reject(new Error(`The research run stopped unexpectedly (${code})`)); });
  });
}

export function createResearch({ run = threadRun, now = () => Date.now(), log = console } = {}) {
  let latest = null; // { at (unix s), report }
  let job = null;
  let error = null;
  let errorAt = 0;
  let runs = 0; // finished runs, failed ones included
  return {
    latest: () => latest,
    status: () => ({ running: !!job, done: job ? job.done : 0, total: job ? job.total : 0, text: job ? job.text : '', error, errorAt, runs }),
    /** A report saved earlier (for example in a user's row): keep it if it is newer than what we have. */
    offer(saved) { if (saved && saved.report && Array.isArray(saved.report.families) && (!latest || saved.at > latest.at)) latest = saved; },
    /** Begin a run unless one is going. → true when it was started now. */
    start(why = '') {
      if (job) return false;
      job = { done: 0, total: 100, text: 'Starting' };
      error = null;
      log.info(`[quant] research run started${why ? ` (${why})` : ''}`);
      job.promise = Promise.resolve().then(() => run({ onProgress: (p) => { if (job) Object.assign(job, p); } }))
        .then((report) => { latest = { at: Math.floor(now() / 1000), report }; log.info(`[quant] research run finished: passed ${report.passed.join(', ') || 'none'}`); })
        .catch((e) => { error = e.message; errorAt = Math.floor(now() / 1000); log.warn(`[quant] research run failed: ${e.message}`); })
        .finally(() => { job = null; runs += 1; });
      return true;
    },
    /** For tests and shutdown: wait for the running job. */
    settled: () => (job ? job.promise : Promise.resolve()),
  };
}
