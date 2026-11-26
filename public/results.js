(() => {
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (v !== false && v != null) e.setAttribute(k, v); } for (const c of kids.flat()) { if (c == null || c === false) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); } return e; };
  const pc = (x) => (x.n ? Math.round(x.p * 100) + '% (' + x.k + '/' + x.n + ', range ' + Math.round(x.lo * 100) + '–' + Math.round(x.hi * 100) + '%)' : 'no data');
  const table = (head, rows) => h('table', {}, h('thead', {}, h('tr', {}, head.map((t, i) => h('th', { class: i ? 'num' : '' }, t)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: i ? 'num' : '' }, c))))));
  const tally = (o) => Object.entries(o).map(([k, v]) => k + ' ' + v).join(', ') || '–';
  $('f').addEventListener('submit', async (e) => {
    e.preventDefault(); $('err').textContent = '';
    const r = await fetch('/api/results', { headers: { 'x-admin-code': $('code').value } }).catch(() => null);
    if (!r || !r.ok) { $('err').textContent = r && r.status === 401 ? 'Wrong code.' : 'Not available right now.'; return; }
    const d = await r.json();
    $('sub').textContent = d.accounts + ' accounts · ' + d.contactable + ' agreed to be contacted · groups ' + (d.balanced ? 'balanced' : 'NOT balanced');
    $('out').replaceChildren(
      h('h3', {}, 'Who clicked "Remove ads", by price (share of people who saw the offer)'),
      table(['Price (CHF / month)', 'Accounts', 'Saw offer', 'Clicked the offer', 'Reached checkout', 'Paid (test)'], d.arms.map((a) => [a.priceChf.toFixed(2), a.accounts, a.sawOffer, pc(a.clickedOffer), pc(a.reachedCheckout), pc(a.paidTest)])),
      h('p', { class: 'note' }, 'A click is interest, not a payment. With about 40 people per price, ranges are wide: only big differences mean something.'),
      h('h3', {}, 'Usage'),
      table(['Price group', 'Read a statement', 'Avg subscriptions found', 'Added by hand', 'Opened a checklist', 'Marked cancelled', 'Ads started / finished'], d.arms.map((a) => [a.priceChf.toFixed(2), a.usage.readStatement, a.usage.avgSubsFound.toFixed(1), a.usage.addedManually, a.usage.openedChecklist, a.usage.markedCancelled, a.usage.adsStarted + ' / ' + a.usage.adsFinished])),
      h('h3', {}, 'After paying (optional questions, so only people who paid)'),
      table(['Price group', 'How the price felt', 'What made them pay'], d.arms.map((a) => [a.priceChf.toFixed(2), tally(a.survey.priceFeel), tally(a.survey.reason)])),
      h('h3', {}, 'Comments'),
      h('ul', {}, d.arms.flatMap((a) => a.survey.comments.map((c) => h('li', {}, a.priceChf.toFixed(2) + ' CHF group: ' + c)))));
  });
})();
