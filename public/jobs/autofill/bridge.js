// Runs only on your own Artha Jobs pages: takes the details for the form you're about to open and hands them to the filler.
document.documentElement.dataset.arthaFiller = chrome.runtime.getManifest().version;
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin || !e.data || e.data.source !== 'artha-jobs' || !e.data.kit) return;
  chrome.runtime.sendMessage({ type: 'kit', kit: e.data.kit });
});
