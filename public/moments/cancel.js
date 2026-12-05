// Moment "cancel": after the cancel step ends (hook in app.js: SZMoments.run('cancel', { service, via: 'checklist'|'agent', outcome: 'cancelled'|'not_cancelled' })).
// Five optional questions (ids from public/study-questions.json): seq_cancel (1..7), l_cancel_important, l_agent_trust, cancel_pref, cancel_worry. Event m_cancel:
//   { seq_cancel?, l_cancel_important?, l_agent_trust?, cancel_pref?, cancel_worry?, service, via, outcome }  or  { skipped: true, service, via, outcome }.
// Asked once per account, whether or not the subscription got cancelled (an abandoned cancel is a fair moment to ask too). Subzero cancels nothing by itself:
// the wording never claims it did. Only the service name, the way (checklist/agent) and the outcome are sent as context, never anything from a statement.
(() => {
  const VIA = ['checklist', 'agent'], OUTCOME = ['cancelled', 'not_cancelled'];
  const name = (ctx) => String((ctx && ctx.service) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const extra = (ctx) => {
    const out = {}, s = name(ctx);
    if (s) out.service = s;
    if (VIA.includes(ctx && ctx.via)) out.via = ctx.via;
    if (OUTCOME.includes(ctx && ctx.outcome)) out.outcome = ctx.outcome;
    return out;
  };
  // What the user just went through decides the first sentence; the questions are the same for everyone.
  const intro = (ctx) => {
    const s = name(ctx), shown = s.length > 40 ? s.slice(0, 39) + '…' : s, what = shown || 'that subscription';
    if (ctx && ctx.outcome === 'cancelled') return 'Thanks for going through the cancel steps for ' + what + '. A few quick questions about how you would want Subzero to help with this.';
    return 'No problem if ' + what + ' is not cancelled yet. A few quick questions about how you would want Subzero to help with cancelling.';
  };
  // seq_cancel first: how easy the step they just went through was (the pilot's task 3 ease question, 1..7; sheet column t3_seq)
  const def = { event: 'm_cancel', title: 'About cancelling', questions: ['seq_cancel', 'l_cancel_important', 'l_agent_trust', 'cancel_pref', 'cancel_worry'], extra };
  // A custom run() only to give the intro the context; the generic form (ask) does the rest: Skip, Escape, sending, remembering.
  SZMoments.register('cancel', { ...def, run: (ctx, host) => SZMoments.ask('cancel', { ...def, intro: intro(ctx) }, ctx, host) });
})();
