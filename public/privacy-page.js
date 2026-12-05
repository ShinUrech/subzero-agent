// /privacy: says which cloud browser the cancel agent uses on this site right now (from /api/config, the same answer the app uses), instead of naming both.
(() => {
  const el = document.getElementById('agent-by');
  if (!el) return;
  fetch('/api/config').then((r) => r.json()).then((c) => {
    if (c.agent === true && (c.agentBy === 'Kernel' || c.agentBy === 'Browserbase')) el.textContent = 'on this site: ' + c.agentBy;
    else if (c.agent === false) el.textContent = 'switched off on this site right now';
  }).catch(() => { /* keep the text that names both */ });
})();
