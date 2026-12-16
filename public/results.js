(() => {
  const $ = (id) => document.getElementById(id);
  const h = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (v !== false && v != null) e.setAttribute(k, v); } for (const c of kids.flat()) { if (c == null || c === false) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); } return e; };
  const pc = (x) => (x.n ? Math.round(x.p * 100) + '% (' + x.k + '/' + x.n + ', range ' + Math.round(x.lo * 100) + '–' + Math.round(x.hi * 100) + '%)' : 'no data');
  const table = (head, rows) => h('div', { class: 'rs-scroll', tabindex: '0', role: 'group', 'aria-label': 'Table, scrolls sideways when it is wider than the screen' }, h('table', { class: head.length === 2 ? 'rs-kv' : head.length >= 5 ? 'rs-wide' : '' }, h('thead', {}, h('tr', {}, head.map((t, i) => h('th', { class: i ? 'num' : '' }, t)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: i ? 'num' : '' }, c)))))));
  const chf = (x) => (x.n ? x.median.toFixed(2) + ' (' + x.n + ')' : '–');
  const tally = (o) => Object.entries(o || {}).map(([k, v]) => (own(OWN, k) || k) + ' ' + v).join(', ') || '–';   // OWN and own are defined below (used only after the page loaded)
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
  // ---- the feedback moments (docs/MOMENTS.md): labels come from study-questions.json when it loads, else the raw ids are shown ----
  const OPTS = Object.create(null);
  const loadLabels = () => fetch('/study-questions.json').then((r) => r.json()).then((d) => { for (const sec of d.sections || []) for (const q of sec.questions || []) for (const o of q.options || []) (OPTS[q.id] = OPTS[q.id] || {})[o[0]] = o[1]; }).catch(() => {});
  const OWN = { review: 'Review screen (summary, tick list, exact rows)', summary: 'Summary only', checklist: 'checklist', agent: 'agent', cancelled: 'cancelled', not_cancelled: 'not cancelled', paid: 'paid (test)', paid_pending: 'paid (test), not yet confirmed', checkout_cancelled: 'left the checkout', checkout_unavailable: 'checkout did not open', ad_continue: 'kept the ads' };
  const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);   // answers are typed by users: "constructor" must stay a plain word
  const lab = (q, id) => (q === 'plan_choice' && id === 'premium_290' ? 'Premium at the group price, no ads' : own(OPTS[q], id) || own(OWN, id) || id);
  const mean = (x, d = 1) => (x && x.n ? x.mean.toFixed(d) + ' (n ' + x.n + ')' : '–');
  const med = (x, d = 2) => (x && x.n ? x.median.toFixed(d) + ' (n ' + x.n + ')' : '–');
  const share = (c, n) => (n ? ' (' + Math.round((c / n) * 100) + '%)' : '');
  const counts = (q, x) => (x && x.n ? Object.entries(x.counts).map(([k, v]) => lab(q, k) + ' ' + v + share(v, x.n)).join(', ') + ' (n ' + x.n + ')' : '–');
  const answered = (m) => m.answered + ' answered, ' + m.skipped + ' skipped';
  const sec = (title, ...kids) => h('div', {}, h('h3', {}, title), ...kids);
  const momentsView = (m) => {
    if (!m || !m.signup) return h('span');
    const su = m.signup, pv = m.privacy, r = m.results, c = m.cancel, p = m.price, f = m.final;
    return h('div', { id: 'moments' },
      h('h2', { class: 'rs-sub' }, 'Feedback from the test users'),
      h('p', { class: 'note' }, 'Every question is optional, so every number shows how many people answered it (n). Skipped people are not counted in any average. No emails or account names are shown. The short free-text answers below are shown as typed after the server removed anything that looks like an e-mail address, IBAN or long number; the boxes ask people not to write personal data.'),
      sec('About you (when people signed up): ' + answered(su), table(['Question', 'Answers'], [
        ['What people do', counts('occupation', su.occupation)], ['Age', counts('age', su.age)], ['Where they live', counts('country', su.country)],
        ['Banks (several allowed)', counts('banks', su.banks)], ['How they track subscriptions today', counts('tracking', su.tracking)]])),
      pv.anon ? sec('Who ticked "Remove my personal details on my device first" (people who read a statement: ' + pv.anon.readers + ')', table(['Way', 'People', 'Statements read'], [
        ['Sent as it is (the default)', pv.anon.raw.people, pv.anon.raw.reads], ['Personal details removed on the device first (opt-in)', pv.anon.clean.people, pv.anon.clean.reads]]),
        h('p', { class: 'note' }, 'Opted in: ' + pc(pv.anon.optIn) + '. Someone who used both ways is counted in both rows. A statement read before this choice existed went through the removal and counts as opted in.')) : h('span'),
      sec('Privacy screens (only people who opted in see them): understand, trust, see what is sent (1 = strongly disagree, 5 = strongly agree)', table(['Screen', 'Answered / skipped', 'I understood what leaves my device', 'I trust it', 'I could see what is sent'],
        Object.entries(pv.byVariant).map(([v, x]) => [lab('variant', v), x.answered + ' / ' + x.skipped, mean(x.understand), mean(x.trust), mean(x.see)])),
        h('p', { class: 'note' }, 'Each account got one of the two screens, balanced across accounts. Means over a few dozen people: a gap under about 0.5 is noise.')),
      sec('Was the list right? What people marked after the AI results: ' + answered(r), table(['', 'Value', 'Based on'], [
        ['Precision: marked right (name and price)', pc(r.precision), r.marked + ' marked subscriptions'],
        ['Precision, name only (a wrong price still counts)', pc(r.namePrecision), r.marked + ' marked subscriptions'],
        ['Recall: found vs found plus missed', pc(r.recall), r.missed + ' missed ones named'],
        ['Right / wrong / wrong price / missed', [r.right, r.wrong, r.priceWrong, r.missed].join(' / '), r.found + ' subscriptions found in total'],
        ['"I would keep using this list" (1 to 5)', mean(r.keepList), '']]),
        r.byMode ? table(['By how the statement was prepared', 'Answered', 'Marked', 'Precision', 'Recall'], [['Sent as it is', r.byMode.raw], ['Personal details removed first (opt-in)', r.byMode.clean]].map(([t, x]) => [t, x.answered, x.marked, pc(x.precision), pc(x.recall)])) : h('span'),
        r.small ? h('p', { class: 'note', id: 'small-n' }, 'Few answers so far (fewer than 10 people or 30 marks): the ranges are wide, do not read the percentages as results yet.') : h('span'),
        r.problems.length ? h('p', { class: 'note' }, 'Most often marked wrong: ' + r.problems.map((x) => x.service + ' (' + x.wrong + ' wrong, ' + x.wrong_price + ' wrong price)').join(', ') + '.') : h('span'),
        r.missedNames.length ? h('p', { class: 'note' }, 'Missed, as named by people: ' + r.missedNames.join('; ') + '.') : h('span')),
      sec('Cancelling: ' + answered(c), table(['Question', 'Answer'], [
        ['How people want it done', counts('cancel_pref', c.pref)], ['Worries (up to 2)', counts('cancel_worry', c.worry)],
        ['Cancelling matters to me (1 to 5)', mean(c.important)], ['I would trust an agent to do it (1 to 5)', mean(c.trust)],
        ['Where they were', counts('via', c.via)], ['How it ended', counts('outcome', c.outcome)]])),
      sec('Price: asked after the offer was decided, in this order: ' + answered(p), table(['Price group (CHF / month)', 'Answered', 'Choice', 'A bargain at (median CHF)', 'Too expensive at (median CHF)'],
        [...p.byArm.map((a) => [a.priceChf.toFixed(2), a.answered, counts('plan_choice', a.planChoice), med(a.bargain), med(a.tooMuch)]), ['All groups', p.answered, counts('plan_choice', p.planChoice), med(p.bargain), med(p.tooMuch)]]),
        table(['Question', 'Answer'], [
          ['Ads are OK up to (per session)', counts('ads_ok', p.adsOk)], ['Ad formats they accept', counts('ad_format', p.adFormat)], ['Premium features they want (up to 3)', counts('premium_features', p.features)], ['Where they decided', counts('decision', p.decision)]]),
        h('p', { class: 'note' }, 'The premium choice is the plan at each group\'s own price. About 20 people per group: only big differences mean something.')),
      sec('Final feedback: ' + f.answered + ' answered (' + f.early + ' early, ' + f.forced + ' when it became mandatory)', table(['Question', 'Answer'], [
        ['NPS (0 to 10)', f.nps.n ? 'score ' + f.nps.score + ' (' + f.nps.promoters + ' promoters, ' + f.nps.passives + ' passives, ' + f.nps.detractors + ' detractors, n ' + f.nps.n + ')' : '–'],
        ['How disappointed without it', counts('pmf', f.pmf) + (f.pmf.n ? '; very disappointed: ' + pc(f.pmf.veryDisappointed) : '')],
        ['Easy to use / understood it (1 to 5)', mean(f.easy) + ' / ' + mean(f.understand)], ['Meets my needs / would use again (1 to 5)', mean(f.needs) + ' / ' + mean(f.again)],
        ['How they want to share data', counts('data_pref', f.dataPref)], ['Fine to be contacted / would use at launch', f.followUp + ' / ' + f.launch + ' (of ' + f.answered + ')']])),
      f.oneThing.length || f.worry.length ? h('div', {}, h('h3', {}, 'In their own words'), h('ul', {}, [...f.oneThing.map((t) => h('li', {}, 'Change one thing: ' + t)), ...f.worry.map((t) => h('li', {}, 'Worry: ' + t))])) : h('span'));
  };
  // ---- the team's lists (item: accounts and privacy): who may be e-mailed, deletion requests (done by hand), /contact messages. Team only, like the rest of this page. ----
  const when = (ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  // The summaries above hold no e-mail address. The lists do, so they come from their own request, only when the team presses the button; shown as text.
  let adminCode = '';
  const teamLists = (d) => {
    const c = d.contact;
    if (!c) return h('span');
    const holder = h('div', { id: 'team-lists-body' }), msg = h('p', { class: 'note', role: 'status' });
    const btn = h('button', { class: 'btn', type: 'button' }, 'Show contact list');
    btn.addEventListener('click', async () => {
      btn.disabled = true; msg.textContent = 'Loading…';
      const r = await fetch('/api/results?lists=1', { headers: { 'x-admin-code': adminCode } }).catch(() => null);
      if (!r || !r.ok) { msg.textContent = r && r.status === 401 ? 'Wrong code.' : r && r.status === 429 ? 'Too many tries from this network today. Try again tomorrow.' : 'Not available right now.'; btn.disabled = false; return; }
      holder.replaceChildren(listsView(c, await r.json()));
      msg.textContent = ''; btn.remove();
    });
    return h('div', { id: 'team-lists' },
      h('h2', { class: 'rs-sub' }, 'Contact list, deletion requests and messages'),
      h('p', { class: 'note' }, c.optedIn + ' people ticked "You may e-mail me about Subzero later": ' + c.unverified + ' have not confirmed their address yet, ' + c.deletionRequested + ' asked for deletion. The lists hold e-mail addresses and messages, so they are loaded only when you ask.'),
      btn, msg, holder);
  };
  const listsView = (c, l) => {
    const list = (l.contact && l.contact.list) || [], unconf = (l.contact && l.contact.unconfirmed) || [], dels = l.deletionRequests || [], msgs = l.contactMessages || [];
    return h('div', {},
      h('h3', {}, 'May be e-mailed about Subzero (' + list.length + ')'),
      h('p', { class: 'note' }, 'Listed here once they confirmed their address with Firebase\'s link and did not ask for deletion: ' + c.unverified + ' have not confirmed yet, ' + c.deletionRequested + ' asked for deletion.'),
      list.length ? table(['E-mail', 'Opted in'], list.map((x) => [x.email, when(x.at)])) : h('p', { class: 'note' }, 'Nobody yet.'),
      h('h3', {}, 'Opted in, address not confirmed (' + unconf.length + ')'),
      h('p', { class: 'note' }, 'Ticked the box but never clicked Firebase\'s confirmation link (accounts made before that e-mail existed never got one), and did not ask for deletion. The address may be mistyped or not theirs: decide for yourselves, or ask them to confirm it first.'),
      unconf.length ? table(['E-mail', 'Opted in'], unconf.map((x) => [x.email, when(x.at)])) : h('p', { class: 'note' }, 'Nobody.'),
      h('h3', {}, 'Deletion requests (' + dels.length + ')'),
      h('p', { class: 'note' }, 'From "Delete my data" in the account menu. Nothing is deleted automatically: delete the account and its data by hand (the Firebase Authentication user; in Firestore users/{uid}, subs/{uid}, the events and agentRuns with that uid, agentDays/{uid}_*, the contactMessages with that uid or account e-mail, limits/contact-uid-{uid}_*; the Sheet row; in Stripe\'s test dashboard, the customer named in users/{uid} stripeCustomer if there is one), tell the person. Do not delete deletionRequests/{uid}: it is the record that the request was handled in time. `npm run delete:account -- --request <account id>` does all the Firebase steps and scrubs that record (e-mail removed, status done); the Sheet row, the Stripe customer and mail threads stay by hand.'),
      dels.length ? table(['E-mail', 'Account id', 'Asked on', 'Contact messages'], dels.map((x) => [x.email, x.uid, when(x.at), msgs.filter((m) => m.uid === x.uid || (x.email && m.accountEmail === x.email)).length])) : h('p', { class: 'note' }, 'None.'),
      h('h3', {}, 'Messages from the contact form (' + msgs.length + ')'),
      msgs.length ? h('ul', { class: 'rs-msgs' }, msgs.map((m) => h('li', {}, h('b', {}, when(m.at)), ' · ', m.accountEmail ? 'account ' + m.accountEmail : 'not logged in', m.replyTo ? ' · reply to ' + m.replyTo : ' · no reply address', h('br'), m.message))) : h('p', { class: 'note' }, 'None.'));
  };
  $('f').addEventListener('submit', async (e) => {
    e.preventDefault(); $('err').textContent = ''; $('code').removeAttribute('aria-invalid');
    const r = await fetch('/api/results', { headers: { 'x-admin-code': $('code').value } }).catch(() => null);
    if (!r || !r.ok) { $('err').textContent = r && r.status === 401 ? 'Wrong code.' : r && r.status === 429 ? 'Too many tries from this network today. Try again tomorrow.' : 'Not available right now.'; $('code').setAttribute('aria-invalid', 'true'); return; }
    const d = await r.json();
    adminCode = $('code').value;
    await loadLabels();
    $('sub').textContent = d.accounts + ' accounts · ' + d.contactable + ' may be e-mailed (opted in, address confirmed), ' + (d.contact ? d.contact.unconfirmed : 0) + ' opted in without confirming · groups ' + (d.balanced ? 'balanced' : 'NOT balanced');
    $('out').replaceChildren(
      h('h3', {}, 'Who clicked "Remove ads", by price (share of people who saw the offer)'),
      table(['Price (CHF / month)', 'Accounts', 'Saw offer', 'Clicked the offer', 'Reached checkout', 'Paid (test)', 'Plan ended later'], d.arms.map((a) => [a.priceChf.toFixed(2), a.accounts, a.sawOffer, pc(a.clickedOffer), pc(a.reachedCheckout), pc(a.paidTest), a.planEnded ?? 0])),
      h('p', { class: 'note' }, 'A click is interest, not a payment. "Reached checkout": Stripe opened a checkout page. "Paid (test)": Stripe reported a paid test checkout; it stays counted if the plan ends later (cancelled or unpaid in Stripe), which is the last column. With about 40 people per price, ranges are wide: only big differences mean something.'),
      h('h3', {}, 'Usage'),
      table(['Price group', 'Read a statement', 'Avg subscriptions found', 'Added by hand', 'Opened a checklist', 'Agent started / confirmed', 'Marked cancelled', 'Ads started / finished'], d.arms.map((a) => [a.priceChf.toFixed(2), a.usage.readStatement, a.usage.avgSubsFound.toFixed(1), a.usage.addedManually, a.usage.openedChecklist, a.usage.agentStarted + ' / ' + a.usage.agentConfirmed, a.usage.markedCancelled, a.usage.adsStarted + ' / ' + a.usage.adsFinished])),
      h('h3', {}, 'What people say the price should be (optional questions, once the offer was decided: paid, left or could not open the checkout, or kept the ads)'),
      table(['Price group', 'Answers (of which did not pay)', 'A bargain at (median, CHF)', 'Too expensive at (median, CHF)', 'Asked after'], d.arms.map((a) => [a.priceChf.toFixed(2), a.survey.answers + ' (' + a.survey.declined + ')', chf(a.survey.bargain), chf(a.survey.tooExpensive), tally(a.survey.decision)])),
      h('p', { class: 'note' }, 'Each answer gives two prices: below the first it is a bargain, above the second it is too expensive. The price people can accept lies between the medians.'),
      teamLists(d),
      momentsView(d.moments),
      guessTable(d.guess),
      habitsTable(d.habits));
  });
})();
