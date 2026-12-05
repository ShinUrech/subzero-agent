// Local results page (npm run dev). The live version of these numbers is the "Summary" tab of the Google Sheet; on the live site
// this page says so and links the team page /results (the product's numbers, behind the team code).
(async () => {
  const out = document.getElementById('out'), sub = document.getElementById('sub');
  const el = (t, txt, cls) => { const e = document.createElement(t); if (txt != null) e.textContent = String(txt); if (cls) e.className = cls; return e; };
  let d;
  try { const r = await fetch('/api/study-summary'); if (!r.ok) throw new Error(); d = await r.json(); }
  catch {   // the live site has no /api/study-summary: say where the live numbers are
    const link = el('a', '/results'); link.href = '/results';
    sub.replaceChildren('This page only has numbers on the local test server (npm run dev). Live, the pilot\'s numbers (/pilot and /survey) are in the Summary tab of the study\'s Google Sheet. The numbers from people using the app are on the team page ', link, ', which needs the team code.');
    return;
  }
  sub.textContent = d.n + ' participants · updated ' + new Date(d.generated).toLocaleString('en-GB') + ' · reload for new answers';
  for (const s of d.sections) {
    out.append(el('h3', s.title));
    const tb = el('table');
    for (const [a, b, c] of s.rows) {
      const tr = el('tr'); tr.append(el('td', a), el('td', b), el('td', c, /^SUCCESS/.test(c) ? 'ok' : /^FAILURE/.test(c) ? 'bad' : /^INCONCLUSIVE/.test(c) ? 'inc' : ''));
      tb.append(tr);
    }
    out.append(tb);
  }
})();
