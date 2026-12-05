// Moment "signup": right after the account exists (hook in app.js startSession(): SZMoments.run('signup')): occupation, age, country, banks, tracking
// and comfort_pre (the pilot's warm-up question, asked before anything of Subzero is seen; comfort_post in the results moment is its pair).
// One skippable dialog, generic form (public/moments.js) with the wording of public/study-questions.json. Event m_signup:
//   { occupation?, age?, country?: option id, banks?, tracking?: "id, id", comfort_pre?: 1..5 } or { skipped: true }. (unwanted_charge was asked here for a few days in
//   Dec 2026; the habits card's surprise-charge question, asked after the cancellation, is the same question with the same options and fills that column.)
// Remembered by any m_signup event. Nothing else is sent.
(() => {
  SZMoments.register('signup', {
    event: 'm_signup',
    title: 'About you',
    intro: 'So we can see which kinds of people Subzero works for.',
    questions: ['occupation', 'age', 'country', 'banks', 'tracking', 'comfort_pre'],
    steps: [['occupation', 'age', 'country'], ['banks', 'tracking', 'comfort_pre']],   // presentation only: two steps in the sheet (public/moments.js steps())
    send: 'Continue',   // the label of the last step; the steps before it say Next
    note: 'Every question is optional.',
  });
})();
