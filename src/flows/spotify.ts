import type { Flow } from '../types.js';

/**
 * Spotify Premium (English UI), path observed LIVE on 2026-11-05, walked to the confirmation page and STOPPED
 * (the owner kept the subscription):
 *   /<locale>/account/overview  -> link "Cancel subscription"
 *   /<locale>/account/cancel/   -> "How you listen will change ... you'll switch to our free service on <date>"
 *                                  buttons: "Back to account" | the confirm button (accessible name "Yes, cancel",
 *                                  visible text "Continue to cancel"). Whether anything follows it is UNVERIFIED.
 *
 * IMPORTANT FINDING: Spotify's login CANNOT be automated. A browser launched by Playwright gets "Something went
 * wrong" at the reCAPTCHA, and a saved session is rejected when replayed (back to the login page).
 * What works: the owner logs in by hand in a normal Chrome started with --remote-debugging-port, then the tool
 * attaches to that window (scratch/explore.mts ATTACH=...). A fully unattended Spotify run is not possible.
 *
 * `verified` stays false: this code has not been run end to end.
 */
export const spotify: Flow = {
  service: 'spotify',
  verified: false,
  // The confirm button's accessible name is "Yes, cancel"; its visible text is "Continue to cancel".
  finalButton: /yes,? cancel|continue to cancel/i,

  async run({ page, step, reachConfirm }) {
    await step('open account overview', async () => {
      await page.goto('https://www.spotify.com/account/overview/', { waitUntil: 'domcontentloaded' });
      await page.getByRole('link', { name: 'Cancel subscription', exact: true }).waitFor({ state: 'visible' });
    }, { goal: 'Open the Spotify account overview while logged in.' });

    await step('open cancellation page', async () => {
      await page.getByRole('link', { name: 'Cancel subscription', exact: true }).click();
      await page.waitForURL(/\/account\/cancel\//);
    }, { goal: 'Follow the "Cancel subscription" link. This only opens the confirmation page.' });

    await reachConfirm(page.getByRole('button', { name: /yes,? cancel/i }));
  },
};
