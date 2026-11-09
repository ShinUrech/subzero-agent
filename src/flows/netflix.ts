import type { Flow } from '../types.js';

/**
 * Netflix (German-language account), path observed LIVE on 2026-11-09, walked to the final page and STOPPED
 * (the owner kept the subscription):
 *   netflix.com/cancelplan  -> goes straight to the last confirmation page ("Ihre Mitgliedschaft - Ihre Entscheidung",
 *                              "Die Kuendigung tritt am <date> in Kraft") with the buttons
 *                              "Weiterschauen" (keep watching) and the FINAL one: "Kuendigung abschliessen".
 *   The final control is <button data-uia="action-finish-cancellation">. data-uia is language independent, so the
 *   same selector should work for the English "Finish Cancellation" and French accounts (UNVERIFIED for those).
 *   No intermediate click was needed. A pause or offer screen may appear for other accounts (UNVERIFIED).
 *
 * Login is by emailed/texted code, so a human must log in. A saved session was not tried for Netflix.
 * `verified` stays false: the selector was observed but this code has not been run end to end.
 */
export const netflix: Flow = {
  service: 'netflix',
  verified: false,
  finalButton: /finish cancell?ation|k[uü]ndigung abschlie(ss|ß)en/i,

  async run({ page, step, reachConfirm }) {
    const FINAL = '[data-uia="action-finish-cancellation"]';
    await step('open cancel page', async () => {
      await page.goto('https://www.netflix.com/cancelplan', { waitUntil: 'domcontentloaded' });
      await page.locator(FINAL).waitFor({ state: 'visible' });
    }, { goal: 'Open the Netflix cancel-plan page while logged in. It shows the final confirm-cancellation button.' });

    await reachConfirm(page.locator(FINAL));
  },
};
