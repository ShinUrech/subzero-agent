// Preview only: a stand-in for the Stripe test checkout page. It marks the logged-in account as ad-free and returns to /preview.
(() => {
  const KEY = 'sz-preview-v2', PRICE = { p290: 2.9, p390: 3.9, p590: 5.9 };
  const get = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } };
  const account = () => { const d = get(); return d && d.current && d.accounts ? d.accounts[d.current] : null; };
  const a = account();
  // the account chip of the product header, here only a marker (the initial of the e-mail), not a control
  if (a && a.email) { const chip = document.createElement('span'); chip.className = 'acct-chip'; chip.setAttribute('aria-hidden', 'true'); chip.textContent = a.email.trim().charAt(0).toUpperCase() || '?'; document.getElementById('acct').append(chip); }
  document.getElementById('price').textContent = 'CHF ' + (PRICE[a && a.arm] || 3.9).toFixed(2) + ' per month';
  document.getElementById('pay').addEventListener('click', () => {
    const d = get(); if (d && a) { d.accounts[a.email] = { ...a, adFree: true }; try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* blocked storage */ } }
    location.href = '/preview?checkout=success';
  });
  document.getElementById('back').addEventListener('click', () => { location.href = '/preview?checkout=cancel'; });
})();
