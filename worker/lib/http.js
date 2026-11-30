export async function fetchWithTimeout(fetchImpl, url, options = {}, { timeoutMs = 10000, message = 'Request timed out' } = {}) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const error = new Error(message);
      error.code = 'ETIMEDOUT';
      reject(error);
    }, timeoutMs);
  });
  try {
    const request = Promise.resolve().then(() => fetchImpl(url, { ...options, signal: controller.signal }));
    return await Promise.race([request, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
