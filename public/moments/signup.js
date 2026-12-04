// Moment "signup": right after the account exists (hook in app.js startSession(): SZMoments.run('signup')): occupation, age, country, banks, tracking.
// One skippable dialog, generic form (public/moments.js) with the wording of public/study-questions.json. Event m_signup:
//   { occupation?, age?, country?: option id, banks?, tracking?: "id, id" } or { skipped: true }. Remembered by any m_signup event. Nothing else is sent.
(() => {
  SZMoments.register('signup', {
    event: 'm_signup',
    title: 'About you',
    intro: 'So we can see which kinds of people Subzero works for.',
    questions: ['occupation', 'age', 'country', 'banks', 'tracking'],
    steps: [['occupation', 'age', 'country'], ['banks', 'tracking']],   // presentation only: two steps in the sheet (public/moments.js steps())
    send: 'Continue',   // the label of the last step; the steps before it say Next
    note: 'Every question is optional.',
  });
})();
