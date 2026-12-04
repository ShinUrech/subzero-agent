// Preview only: puts the service's name (from ?service=) into the label of the simulated account page.
(() => {
  let name = '';
  try { name = (new URLSearchParams(location.search).get('service') || '').trim().slice(0, 60); } catch { /* no query */ }
  if (name) document.getElementById('sim').textContent = 'Simulated ' + name + ' page (preview only, no real account)';
})();
