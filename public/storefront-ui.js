(function (root) {
  'use strict';
  function uniqueOrderEntries(items) {
    const seen = new Set();
    return (Array.isArray(items) ? items : []).filter(entry => {
      if (!entry || typeof entry.reference !== 'string' || !entry.reference || typeof entry.token !== 'string' || !entry.token || seen.has(entry.reference)) return false;
      seen.add(entry.reference);
      return true;
    }).slice(0, 30);
  }
  function createRefreshQueue(work, onBusy) {
    let running = null;
    let again = false;
    return function refresh() {
      if (running) { again = true; return running; }
      onBusy(true);
      running = (async () => {
        do {
          again = false;
          await work(() => !again);
        } while (again);
      })().finally(() => { running = null; onBusy(false); });
      return running;
    };
  }
  const api = { uniqueOrderEntries, createRefreshQueue };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NextStockStorefrontUI = api;
})(typeof window === 'object' ? window : this);
