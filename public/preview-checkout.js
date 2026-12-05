// Preview only: a stand-in for the Stripe test checkout page. It marks the logged-in account as ad-free and returns to /preview.
(() => {
  const KEY = 'sz-preview-v2', PRICE = { p290: 2.9, p390: 3.9, p590: 5.9 };
  const get = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } };
  const account = () => { const d = get(); return d && d.current && d.accounts ? d.accounts[d.current] : null; };
  const a = account();
  // the product header has no account area since Dec 2026 (the test has no accounts): #acct stays empty here too
  document.getElementById('price').textContent = 'CHF ' + (PRICE[a && a.arm] || 3.9).toFixed(2) + ' per month';
  document.getElementById('pay').addEventListener('click', () => {
    const d = get(); if (d && a) { d.accounts[a.email] = { ...a, adFree: true }; try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* blocked storage */ } }
    location.href = '/preview?checkout=success';
  });
  document.getElementById('back').addEventListener('click', () => { location.href = '/preview?checkout=cancel'; });
})();
