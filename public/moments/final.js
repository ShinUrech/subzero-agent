// Moment "final": the final feedback, 11 optional questions about Subzero as a whole (ids and wording from study-questions.json).
// Hooks in app.js: the "Final feedback" entry in the account area, SZMoments.run('final', { early: true, logout }), opened at any time; and the mandatory gate,
// SZMoments.run('final', { forced: true, logout }) while SZMoments.finalRequired() (the server's FINAL_SURVEY_FORCE_FROM has passed and it is not answered).
// Event m_final: { l_easy?, l_understand?, l_needs?, l_again?: 1..5, pmf?, nps?: 0..10, data_pref?, open_one_thing?, open_worry?, followup_ok?, launch_ok?, forced: boolean }
// (11 answers + forced = the 12 properties the server allows). An answered m_final sets finalAt on the account (server side); that lifts the gate and removes the entry.
// Early: Send with nothing, Not now and Escape close it and record nothing (recordSkip false: the entry stays). Forced: no Skip, no Escape, Send needs at least one answer,
// and Log out is always there. A failed send keeps the screen open with a message. If the questions cannot load the moment answers 'unavailable' (the app is never locked out).
// Custom run (not the generic form) because the generic form lets a blank Send close the mandatory screen and closes on a failed send.
(() => {
  const { h } = SZMoments;
  const SECTIONS = [
    ['How was Subzero?', ['l_easy', 'l_understand', 'l_needs', 'l_again']],
    ['What it means to you', ['pmf', 'nps', 'data_pref']],
    ['In your own words', ['open_one_thing', 'open_worry']],
    ['Stay in touch', ['followup_ok', 'launch_ok']],
  ];
  const IDS = SECTIONS.flatMap((s) => s[1]);

  SZMoments.register('final', {
    event: 'm_final',
    recordSkip: false,
    questions: IDS,   // the ids, for tools that read the registry; run() below draws the screen
    run: async (ctx) => {
      const qs = await SZMoments.questions();
      const list = qs && IDS.map((id) => qs.byId[id]).filter(Boolean);
      if (!list || !list.length) return { status: 'unavailable' };
      const forced = !!ctx.forced;
      return new Promise((resolve) => {
        const answers = {};
        const err = h('div', { class: 'mm-err', role: 'alert' });
        const sendBtn = h('button', { type: 'submit' }, 'Send');
        let closeDialog = () => {}, busy = false, ended = false;
        // The shared dialog only covers the page: keep keyboard focus inside it (the mandatory screen must not be bypassed with Tab and Enter).
        const focusable = () => { const m = document.getElementById('modal'); return m ? SZMoments.focusable(m) : []; };   // not the controls of a step that is not showing
        const trap = (e) => { const m = document.getElementById('modal'); if (m && !m.contains(e.target)) (focusable()[0] || m).focus(); };
        const wrap = (e) => {                      // Tab off the last control comes back to the first, Shift+Tab off the first goes to the last
          if (e.key !== 'Tab') return;
          const f = focusable(), at = document.activeElement;
          if (!f.length) return;
          if (e.shiftKey && (at === f[0] || !f.includes(at))) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && (at === f[f.length - 1] || !f.includes(at))) { e.preventDefault(); f[0].focus(); }
        };
        document.addEventListener('focusin', trap); document.addEventListener('keydown', wrap);
        const stop = () => { document.removeEventListener('focusin', trap); document.removeEventListener('keydown', wrap); };
        const finish = (out) => { if (ended) return; ended = true; stop(); closeDialog(); resolve(out); };
        const leave = () => {                      // early: closing is not an answer. forced: Log out.
          if (busy) return;
          if (forced) { ended = true; stop(); closeDialog(); if (ctx.logout) ctx.logout(); resolve({ status: 'dismissed' }); } else finish({ status: 'skipped' });
        };
        let st = null;
        const submit = async (e) => {
          e.preventDefault();
          if (busy) return;
          if (st && !st.last()) { err.textContent = ''; st.next(); return; }          // Next: the questions only move to the next step, nothing is sent
          const props = SZMoments.propsOf(answers);
          if (!Object.keys(props).length) {
            if (!forced) return leave();            // nothing filled in: same as closing
            err.textContent = 'Please answer at least one question, or log out.'; return;
          }
          busy = true; sendBtn.disabled = true; err.textContent = '';
          const ok = await SZMoments.send('m_final', { ...props, forced });
          busy = false; sendBtn.disabled = false;
          if (!ok) { err.textContent = 'Could not send your answers. Check your connection and try again.'; return; }
          finish({ status: 'answered', props: { ...props, forced } });
        };
        const sections = SECTIONS.map(([title, ids]) => h('section', { class: 'fin-sec' }, h('h3', {}, title),
          ids.map((id) => qs.byId[id]).filter(Boolean).map((q) => SZMoments.field(q, answers, qs.likert, () => {}))));
        // Steps (presentation only): the sections in three steps of 3-4 questions, in the same order.
        st = SZMoments.steps([[sections[0]], [sections[1]], [sections[2], sections[3]]], sendBtn, 'Send');
        const node = h('form', { class: 'mm fin' + (st.many ? ' mm-stepped' : ''), role: 'group', 'aria-labelledby': 'fin-title', novalidate: '', onsubmit: submit },
          h('h2', { id: 'fin-title', tabindex: '-1' }, 'Final feedback'),
          h('p', { class: 'mm-intro' }, forced ? 'Before you go on, please answer a few. Only your answers are sent here, not your statement.' : 'Done testing? These questions are about Subzero as a whole.'),
          st.head, st.body, h('p', { class: 'note' }, forced ? 'Each question is optional, but we need at least one answer.' : 'Every question is optional.'),
          SZMoments.foot(err, h('div', { class: 'btns' }, sendBtn, h('button', { type: 'button', class: 'ghost', onclick: leave }, forced ? 'Log out' : 'Not now'))));
        closeDialog = SZMoments.dialog(node, { wide: true, onEsc: forced ? null : leave });
      });
    },
  });
})();
