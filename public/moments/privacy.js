// Moment "privacy": ONLY on the opt-in path ("Remove my personal details on my device first"): the review screen does not exist when the statement is sent as it is, so this moment is not asked there.
// HOT feedback on the privacy review screen, as a strip at the end of that screen (hook: SZPrivacy.panel opts.feedback(host) in privacy.js ->
// SZMoments.mount('privacy', host, { variant, sample }) in app.js). Three likert questions from public/study-questions.json, answerable while looking at what
// would be shared; the strip never blocks "Find my subscriptions". Event m_privacy { l_priv_understand?, l_priv_trust?, l_priv_see?, variant } or { skipped: true, variant }.
// anon_mode is always 'clean' here. variant = the account's privacy screen (review | summary), anything else counts as 'review' (that is what the screen shows too). Leaving the screen without
// answering records nothing (mount() answers 'dismissed'), so the strip comes back on the next review. Skip and an empty Send are remembered.
(() => {
  SZMoments.register('privacy', {
    event: 'm_privacy',
    title: 'How does this screen feel?',
    intro: 'Optional. Look at what is shared above, then tell us what you think. You can continue without answering.',
    questions: ['l_priv_understand', 'l_priv_trust', 'l_priv_see'],
    send: 'Send feedback',
    skip: 'Skip',
    note: 'Every question is optional.',
    thanks: 'Thank you, that helps.',
    extra: (ctx) => ({ variant: ctx.variant === 'summary' ? 'summary' : 'review', anon_mode: 'clean' }),
  });
})();
