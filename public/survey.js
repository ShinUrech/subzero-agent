// The questionnaire on its own (/survey), for people who used Subzero already or do not have time for the test.
// People who have not tried Subzero are asked to try it first (the 10-minute test, or the app preview).
(() => {
  const { h, save, questions, question, sectionPage, progress } = SZStudy;
  const root = document.getElementById('stage');
  const s = SZStudy.session('survey');
  let Q = null, STEPS = [];
  const go = (step) => { s.step = step; s.data.last_step = step; SZStudy.persist(s); render(); scrollTo({ top: 0, behavior: 'smooth' }); };

  function render() {
    const step = s.step || 'gate';
    root.replaceChildren(step === 'gate' ? gate() : step === 'done' ? done() : page(step.slice(2)));
    const first = root.querySelector('h2'); if (first) { first.setAttribute('tabindex', '-1'); first.focus({ preventScroll: true }); }
  }
  function gate() {
    const q = { id: 'tried_before', type: 'single', text: 'Have you tried Subzero?', options: [['pilot', 'Yes, I did the 10-minute test'], ['app', 'Yes, I used the Subzero app'], ['no', 'Not yet']] };
    const ok = h('input', { type: 'checkbox', id: 'consent' });
    const err = h('div', { class: 'err' });
    const nudge = h('div', { class: 'hintbox', hidden: true },
      h('b', {}, 'Please try it first, it makes your answers much more useful. '), 'The guided test takes about 10 minutes and ends with these questions, so you only answer once.',
      h('div', { class: 'btns' }, h('a', { class: 'btnlink', href: '/pilot' + location.search }, 'Start the 10-minute test'), h('a', { class: 'btnlink ghostlink', href: '/preview', target: '_blank', rel: 'noopener' }, 'Open the app')),
      h('p', { class: 'note' }, 'You can also answer without trying it: press Start below.'));
    return h('div', { class: 'stage' },
      h('h2', {}, 'Questions about Subzero'),
      h('p', { class: 'lead' }, 'Subzero finds the subscriptions in your bank statement and helps you cancel the ones you no longer want. We are a student team (EPFL CS-500). About 5 minutes, mostly clicks; every question is optional.'),
      question(q, s.data, () => { nudge.hidden = s.data.tried_before !== 'no'; SZStudy.persist(s); }, Q.likert),
      nudge,
      h('div', { class: 'hintbox' }, h('b', {}, 'What we store: '), 'your answers, and your e-mail only if you give it at the end.'),
      h('label', { class: 'check consent', for: 'consent' }, ok, h('span', {}, 'I agree to take part. I can ask for my answers to be deleted.')), err,
      h('div', { class: 'btns' }, h('button', { onclick: () => { if (!s.data.tried_before) { err.textContent = 'Please answer the first question.'; return; } if (!ok.checked) { err.textContent = 'Please tick the box to start.'; return; } save(s, { source: 'survey' }); go(STEPS[1]); } }, 'Start')));
  }
  function page(id) {
    const sec = Q.sections.find((x) => x.id === id), i = STEPS.indexOf('q:' + id);
    return sectionPage(sec, s.data, Q.likert, { step: i, steps: STEPS.length - 1,
      onBack: () => go(STEPS[i - 1]),
      onNext: () => { const next = STEPS[i + 1]; save(s, next === 'done' ? { finished: true, minutes_total: Math.round((Date.now() - s.t0) / 6000) / 10 } : {}); go(next); } });
  }
  function done() {
    return h('div', { class: 'stage center' }, h('h2', {}, 'Thank you!'), h('p', { class: 'lead' }, 'Your answers are saved.'), h('p', {}, h('span', { id: 'savestate', class: 'savestate' })),
      s.data.tried_before === 'no' ? h('div', { class: 'btns' }, h('a', { class: 'btnlink', href: '/pilot' + location.search }, 'Now try the 10-minute test')) : h('div', { class: 'btns' }, h('a', { class: 'btnlink', href: '/preview', target: '_blank', rel: 'noopener' }, 'Open the Subzero app')),
      h('p', { class: 'note' }, 'Want your answers deleted? Quote this code to the person who sent you the link: ' + s.id.slice(0, 8)));
  }
  (async () => {
    root.replaceChildren(h('div', { class: 'stage' }, h('p', {}, 'Loading…')));
    Q = await questions();
    STEPS = ['gate', ...Q.sections.map((x) => 'q:' + x.id), 'done'];
    if (s.data.finished) s.step = 'done';
    render();
  })();
})();
