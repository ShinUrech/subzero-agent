// Moment "results": right after the AI results appear (hook in app.js: SZMoments.run('results', { subs, found, currency, money, monthly, ... })).
// A dialog (not an inline card: an ignored card would hold the dialog queue): for each subscription this read found, Right / Wrong / Wrong price, the ones it
// missed (names only), l_keep_list, then seq_list (1..7), comfort_post (1..5) and statement_bank (the pilot's task 1-2 questions). Everything optional. Events: m_results (counts, so precision and recall can be computed) and one sub_verdict per marked
// subscription. Skip / Escape / Send with nothing = { skipped: true }. Remembered per account by the kit (m_results).
// Also here: the habits card (moved from app.js, behaviour unchanged): 3 questions under the list (rarely used + cost, surprise charge, last cancellation),
// drawn through SZMoments.onRender, remembered as the pseudo-moment "habits" (event "habits").
(() => {
  const { h } = SZMoments;
  const VERDICTS = [['right', 'Right'], ['wrong', 'Wrong'], ['wrong_price', 'Wrong price']];
  const MAX_MISSED_CHARS = 280, MAX_MISSED_NAMES = 20, MAX_NAME = 40;
  /** "Disney+, HBO Max; disney+" -> ['Disney+', 'HBO Max']: split on , ; newline, trimmed, no empties or duplicates, whole names only, at most 280 characters joined. */
  function parseMissed(text) {
    const out = [], seen = new Set();
    let len = 0;
    for (const raw of String(text || '').split(/[,;\n]+/)) {
      const name = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim(), key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      const add = name.length + (out.length ? 2 : 0);
      if (out.length >= MAX_MISSED_NAMES || len + add > MAX_MISSED_CHARS) break;
      seen.add(key); out.push(name); len += add;
    }
    return out;
  }
  const whole = (n) => Math.max(0, Math.min(200, n));

  async function askResults(ctx) {
    const qs = await SZMoments.questions();
    const likert = qs && qs.byId.l_keep_list;
    const found = (Array.isArray(ctx.found) ? ctx.found : []).slice(0, 200);
    const money = ctx.money || ((n) => Number(n).toFixed(2));
    return new Promise((resolve) => {
      const marks = {}, answers = {}, uid = Math.random().toString(36).slice(2, 8);
      let ended = false, close = () => {};
      const rows = found.map((s, i) => {
        const name = 'rv-' + uid + '-' + i, nid = 'rv-n-' + uid + '-' + i;
        const opts = VERDICTS.map(([v, l]) => {
          const inp = h('input', { type: 'radio', name, value: v });
          inp.addEventListener('click', () => { if (marks[i] === v) { inp.checked = false; delete marks[i]; } else marks[i] = v; });   // a second click clears it
          return h('label', { class: 'mm-opt rv-opt' }, inp, h('span', {}, l));
        });
        // one compact row: name and price, then the three 44px choices (a labelled group; was a fieldset with a legend)
        return h('div', { class: 'rv-row', role: 'group', 'aria-labelledby': nid, 'data-sub': String(i) }, h('div', { class: 'rv-name', id: nid }, h('b', {}, s.name), h('small', {}, ' ' + money(s.amount) + ' per ' + s.cycle)), h('div', { class: 'mm-opts' }, opts));
      });
      const missed = h('textarea', { id: 'rv-missed', class: 'mm-text', rows: '2', maxlength: '300', autocomplete: 'off', placeholder: 'For example: Disney+, a gym', 'aria-describedby': 'rv-missed-hint' });
      const keep = likert ? SZMoments.field(likert, answers, qs.likert, () => {}) : null;
      // The pilot's task 1-2 questions, asked here because this is where they fit in the product: how easy getting the list was (seq_list, 1..7), how
      // comfortable they now are with their real statement (comfort_post, the pair of comfort_pre at sign-up) and which bank the statement is from
      // (own statements only, since Dec 2026: the sample is made up, so its bank means nothing).
      const LATER = ['seq_list', 'comfort_post', 'statement_bank'].filter((id) => !(ctx.sample && id === 'statement_bank'));
      const later = LATER.map((id) => qs && qs.byId[id]).filter(Boolean).map((q) => SZMoments.field(q, answers, qs.likert, () => {}));
      const sendBtn = h('button', { type: 'submit' }, 'Send'), skipBtn = h('button', { type: 'button', class: 'ghost', onclick: () => end(true) }, 'Skip');
      const end = async (skip) => {
        if (ended) return;
        ended = true; sendBtn.disabled = skipBtn.disabled = true;
        const names = parseMissed(missed.value), keepAns = answers.l_keep_list, ids = Object.keys(marks).map(Number).sort((a, b) => a - b);
        let status = 'answered', props;
        const laterAns = LATER.filter((id) => answers[id] != null);
        if (skip || (!ids.length && !names.length && keepAns == null && !laterAns.length)) { status = 'skipped'; props = { skipped: true }; }
        else {
          const count = (v) => ids.filter((i) => marks[i] === v).length;
          props = { found_count: whole(found.length), right_count: count('right'), wrong_count: count('wrong'), price_wrong_count: count('wrong_price'), missed_count: whole(names.length) };
          if (names.length) props.missed = names.join(', ');
          if (keepAns != null) props.l_keep_list = keepAns;
          for (const id of laterAns) props[id] = answers[id];   // seq_list 1..7, comfort_post 1..5, statement_bank: option id
          if (ctx.anonMode === 'raw' || ctx.anonMode === 'clean') props.anon_mode = ctx.anonMode;   // how the statement was prepared: lets the dashboard split precision by it
          if (ctx.sample) props.sample = true;   // the verdicts are about the built-in sample statement, not their own
        }
        // the marks first, then the answer: the server copies the row to the study sheet on m_results, with every mark already stored
        if (status === 'answered') {
          await Promise.all(ids.map((i) => {
            const s = found[i], v = { service: String(s.name).slice(0, 80), verdict: marks[i] };
            if ((ctx.currency || 'CHF') === 'CHF' && Number.isFinite(s.amount) && s.amount >= 0 && s.amount <= 1000) v.amount_chf = Math.round(s.amount * 100) / 100;
            return SZMoments.send('sub_verdict', v);
          }));
        }
        await SZMoments.send('m_results', props);
        close();
        resolve({ status, props });
      };
      // Steps (presentation only): the found subscriptions in groups of at most 4 rows, then the missed names and l_keep_list.
      const per = Math.ceil(found.length / Math.max(1, Math.ceil(found.length / 4))), groups = [];
      for (let k = 0; k < rows.length; k += per) groups.push(rows.slice(k, k + per));
      if (groups.length) groups[0].unshift(h('p', { class: 'rv-lead' }, 'Is each subscription we found right?'));
      groups.push([h('div', { class: 'mm-q' }, h('label', { for: 'rv-missed', class: 'mm-label' }, 'Did we miss any subscriptions you pay for? Name them, separated by commas (names only).'), missed, h('p', { class: 'mm-hint', id: 'rv-missed-hint' }, 'Service names only, please no personal names, e-mail addresses or account numbers. Your answer is stored with your account.')), keep || false]);
      if (later.length) groups.push(later);
      const st = SZMoments.steps(groups, sendBtn, 'Send');
      const node = h('form', { class: 'mm rv' + (st.many ? ' mm-stepped' : ''), role: 'group', 'aria-labelledby': 'rv-title', novalidate: '', onsubmit: (e) => { e.preventDefault(); if (!st.last()) { st.next(); return; } end(false); } },
        h('h2', { id: 'rv-title', tabindex: '-1' }, 'Did we get your list right?'),
        h('p', { class: 'mm-intro' }, 'We send only your answers and the subscription names and prices shown here, nothing else from your statement.'),
        st.head, st.body,
        h('p', { class: 'note' }, 'Every question is optional.'),
        h('div', { class: 'btns' }, sendBtn, skipBtn));
      close = SZMoments.dialog(node, { wide: true, onEsc: () => end(true) });
    });
  }
  SZMoments.register('results', { event: 'm_results', run: askResults });

  const input = (id, label, ph) => h('input', { type: 'text', id, inputmode: 'decimal', placeholder: ph, autocomplete: 'off', maxlength: '7', 'aria-label': label });
  const chf = (v) => { const t = v.trim().replace(',', '.'); if (!t) return { empty: true }; const n = Number(t); return Number.isFinite(n) && n >= 0 && n <= 1000 ? { n: Math.round(n * 100) / 100 } : { bad: true }; };
  let last = null, hiddenFor = null;                         // the latest render context; "Not now" hides the card for this account until it logs in again

  function card(ctx) {
    last = ctx;
    const host = document.getElementById('habits');
    if (!host) return;
    const on = ctx.stage === 'list' && ctx.me && hiddenFor !== (ctx.me.id || ctx.me.email) && !SZMoments.isDone('habits');
    host.hidden = !on;
    host.replaceChildren(...(on ? [h('div', {}, h('b', {}, '3 quick questions about your subscriptions'), h('p', {}, 'Optional, about one minute. It helps our course project. Only your answers are sent here, not your statement.')),
      h('div', { class: 'btns' }, h('button', { onclick: () => open(ctx) }, 'Answer'), h('button', { class: 'ghost', onclick: () => { hiddenFor = ctx.me.id || ctx.me.email; card(ctx); } }, 'Not now'))] : []));
  }
  /** The questions in a dialog. done(status) is called when it closes: 'answered', 'skipped' or 'dismissed' (Escape). */
  function open(ctx, done = () => {}) {
    const active = ctx.subs.filter((s) => !s.cancelled || s.stillCharged), { money, monthly } = ctx;
    const amount = input('h-amount', 'How much was that surprise charge, in CHF', 'CHF');
    const radios = (name, opts) => h('div', { class: 'opts grid' }, ...opts.map(([v, l]) => h('label', { class: 'radio' }, h('input', { type: 'radio', name, value: v }), h('span', {}, l))));
    const err = h('div', { class: 'err', role: 'alert', id: 'h-err' });
    let node, close = () => {};
    const val = (n) => { const r = node.querySelector('input[name=' + n + ']:checked'); return r ? r.value : null; };
    const ticks = () => active.filter((_, i) => node.querySelector('#h-sub-' + i + ':checked'));
    const isChf = (s) => (s.currency || 'CHF') === 'CHF';
    const cost = () => Math.round(ticks().reduce((t, s) => t + monthly(s), 0) * 100) / 100;   // sent as unused_chf only when every ticked row is in CHF
    const sum = h('p', { class: 'note', id: 'h-sum', role: 'status' }, 'Nothing ticked yet.');
    const upd = () => { const t = ticks(); sum.textContent = t.length ? t.length + ' ticked, ' + (ctx.sumOf ? ctx.sumOf(t) : money(cost())) + ' per month.' : 'Nothing ticked yet.'; };
    const finish = async (props) => { await SZMoments.send('habits', props); SZMoments.markDone('habits'); close(); card(last); done(props.skipped ? 'skipped' : 'answered', props); };
    const send = () => {
      const a = chf(amount.value);
      if (a.bad) { err.textContent = 'Enter an amount in CHF, for example 19.90.'; amount.setAttribute('aria-invalid', 'true'); amount.setAttribute('aria-describedby', 'h-err'); amount.focus(); return; }
      amount.removeAttribute('aria-invalid');
      const props = { unused_count: ticks().length, ...(ticks().every(isChf) ? { unused_chf: cost() } : {}) }, when = val('surprise'), took = val('cancel');
      if (when) props.surprise = when;
      if (a.n != null && when !== 'never') props.surprise_chf = a.n;
      if (took) props.cancel_time = took;
      finish(props);
    };
    node = h('div', {}, h('h2', {}, 'About your subscriptions'), h('p', {}, 'Three short questions, all optional. Your best guess is fine.'),
      h('fieldset', { class: 'fs' }, h('legend', {}, '1. Which of these do you rarely use, or are unsure you still need?'),
        h('div', { class: 'chk', onchange: upd }, ...active.map((s, i) => h('label', { class: 'radio' }, h('input', { type: 'checkbox', id: 'h-sub-' + i }), h('span', {}, s.name), h('small', {}, money(monthly(s), s.currency) + ' / month')))),
        sum),
      h('fieldset', { class: 'fs' }, h('legend', {}, '2. When was your last surprise charge?'), h('p', { class: 'note' }, 'A subscription charge you did not expect, or one you no longer wanted.'),
        radios('surprise', [['never', 'I never had one'], ['month', 'In the last month'], ['quarter', '1 to 3 months ago'], ['year', '3 to 12 months ago'], ['older', 'More than a year ago']]),
        h('div', { class: 'qrow' }, h('label', { for: 'h-amount' }, 'How much was that charge? (CHF)'), amount)),
      h('fieldset', { class: 'fs' }, h('legend', {}, '3. Before Subzero, how long did your last cancellation take?'),
        radios('cancel', [['never', 'I never cancelled one'], ['lt5m', 'Under 5 minutes'], ['lt30m', '5 to 30 minutes'], ['lt2h', '30 minutes to 2 hours'], ['gt2h', 'More than 2 hours'], ['days', 'Several days (a reply, a letter)']])),
      err,
      h('div', { class: 'btns' }, h('button', { onclick: send }, 'Send'), h('button', { class: 'ghost', onclick: () => finish({ skipped: true }) }, 'Skip')));
    close = SZMoments.dialog(node, { wide: true, onEsc: () => { close(); done('dismissed'); } });
  }
  SZMoments.onRender(card);
  // Also a moment of its own (Dec 2026): app.js opens it as a dialog right after the cancel questions, so it is not missed under the list. Asked once
  // (an answer or a Skip is remembered as before); Escape asks again later. Without a list to show (no subscriptions yet) it says 'unavailable'.
  SZMoments.register('habits', { event: 'habits', run: (ctx) => new Promise((resolve) => {
    const c = last && last.me ? last : null;
    if (!c || !c.subs || !c.subs.some((s) => !s.cancelled || s.stillCharged)) { resolve({ status: 'unavailable' }); return; }
    open(c, (status, props) => resolve({ status, props }));
  }) });
})();
