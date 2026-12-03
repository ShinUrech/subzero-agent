(() => {
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (v !== false && v != null) e.setAttribute(k, v); } for (const c of kids.flat()) { if (c == null || c === false) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); } return e; };
  const pc = (x) => (x.n ? Math.round(x.p * 100) + '% (' + x.k + '/' + x.n + ', range ' + Math.round(x.lo * 100) + '–' + Math.round(x.hi * 100) + '%)' : 'no data');
  const table = (head, rows) => h('table', {}, h('thead', {}, h('tr', {}, head.map((t, i) => h('th', { class: i ? 'num' : '' }, t)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: i ? 'num' : '' }, c))))));
  const chf = (x) => (x.n ? x.median.toFixed(2) + ' (' + x.n + ')' : '–');
  const tally = (o) => Object.entries(o).map(([k, v]) => k + ' ' + v).join(', ') || '–';
  const num = (x, d = 1) => (x && x.n ? x.median.toFixed(d) + ' (mean ' + x.mean.toFixed(d) + ', ' + x.n + ' answers)' : '–');
  const LABELS = { never: 'never', month: 'in the last month', quarter: '1 to 3 months ago', year: '3 to 12 months ago', older: 'over a year ago', lt5m: 'under 5 min', lt30m: '5 to 30 min', lt2h: '30 min to 2 h', gt2h: 'over 2 h', days: 'several days' };
  const words = (o) => Object.entries(o).map(([k, v]) => (LABELS[k] || k) + ' ' + v).join(', ') || '–';
  const habitsTable = (x) => !x ? h('span') : h('div', {}, h('h3', {}, 'After the results: rarely used subscriptions, surprise charge, cancellation (optional)'),
    table(['Question', 'Answer (median)'], [
      ['People who answered', String(x.answers)],
      ['Subscriptions they rarely use or are unsure about', num(x.unused, 0) + (x.unused.n ? ', ' + x.unused.any + ' of ' + x.unused.n + ' have at least one' : '')],
      ['Monthly cost of those (CHF)', num(x.unusedChf, 2)],
      ['Last surprise charge', words(x.surpriseWhen)],
      ['Size of that charge (CHF)', num(x.surpriseAmount, 2)],
      ['Last cancellation took', words(x.cancelTime)]]));
  const guessTable = (g) => !g ? h('span') : h('div', {}, h('h3', {}, 'What people guessed before the results vs what Subzero found'),
    table(['', 'Guess', 'Subzero found', 'Gap (found minus guess)'], [
      ['Number of subscriptions (' + g.compared + ' people)', num(g.guessCount, 1), num(g.foundCount, 1), num(g.gapCount, 1)],
      ['Monthly total in CHF (' + g.guessChf.n + ' people)', num(g.guessChf, 2), num(g.foundChf, 2), num(g.gapChf, 2)]]),
    h('p', { class: 'note' }, 'Subzero found more than the person guessed: ' + pc(g.foundMore) + '. ' + g.guesses + ' people gave a guess. What Subzero found can include a wrong detection, so read this next to the right and wrong marks from the pilot.'));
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
      table(['Price group', 'Read a statement', 'Avg subscriptions found', 'Added by hand', 'Opened a checklist', 'Agent started / confirmed', 'Marked cancelled', 'Ads started / finished'], d.arms.map((a) => [a.priceChf.toFixed(2), a.usage.readStatement, a.usage.avgSubsFound.toFixed(1), a.usage.addedManually, a.usage.openedChecklist, a.usage.agentStarted + ' / ' + a.usage.agentConfirmed, a.usage.markedCancelled, a.usage.adsStarted + ' / ' + a.usage.adsFinished])),
      h('h3', {}, 'What people say the price should be (optional questions, after paying or after leaving the checkout)'),
      table(['Price group', 'Answers (of which did not pay)', 'A bargain at (median, CHF)', 'Too expensive at (median, CHF)', 'What made them pay'], d.arms.map((a) => [a.priceChf.toFixed(2), a.survey.answers + ' (' + a.survey.declined + ')', chf(a.survey.bargain), chf(a.survey.tooExpensive), tally(a.survey.reason)])),
      h('p', { class: 'note' }, 'Each answer gives two prices: below the first it is a bargain, above the second it is too expensive. The price people can accept lies between the medians.'),
      guessTable(d.guess),
      habitsTable(d.habits),
      h('h3', {}, 'Comments'),
      h('ul', {}, d.arms.flatMap((a) => a.survey.comments.map((c) => h('li', {}, a.priceChf.toFixed(2) + ' CHF group: ' + c)))));
  });
})();
