// Moment "sample": when the user picks the sample statement instead of their own (hook in app.js, the "Use a sample statement" link, after the
// guess). One question from the pilot (task 1): why the sample? That reason is the study's main clue about trust (privacy) versus effort.
// Generic form (public/moments.js), wording in public/study-questions.json (product.questions). Event m_sample: { sample_reason?: option id }
// or { skipped: true }. Remembered by any m_sample event, so it is asked once per account. The sheet copy puts it in t1_sample_reason.
(() => {
  SZMoments.register('sample', {
    event: 'm_sample',
    title: 'Before we read the sample',
    intro: 'It helps us to know why. One quick question.',
    questions: ['sample_reason'],
    send: 'Continue',
    note: 'Optional.',
  });
})();
