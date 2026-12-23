// Keeps the details for one form in memory (never on disk) until you close the browser or open the next form from Artha.
chrome.runtime.onMessage.addListener((m, sender) => {
  if (m && m.type === 'kit' && m.kit && sender.id === chrome.runtime.id) chrome.storage.session.set({ kit: { ...m.kit, at: Date.now(), from: sender.origin || '' } });
});
