import type { Flow } from '../types.js';
import { clickable, clickIfVisible } from './helpers.js';

/**
 * Spotify Premium: account page > subscription/manage > "Cancel subscription" > (stay offer) > final confirm.
 * Source: support.spotify.com "cancel premium" page. UNVERIFIED against a live account: the exact name of the
 * final button is a guess (English and German variants), to be fixed in the live walkthrough.
 * The login has a reCAPTCHA that cannot be switched off, so a saved session is the realistic way in.
 */
export const spotify: Flow = {
  service: 'spotify',
  verified: false,
  finalButton: /yes,? cancel|ja,? (abo )?k[uü]ndigen|confirm cancel|oui,? annuler|cancel premium/i,

  async run({ page, step, reachConfirm }) {
    await step('open subscription page', async () => {
      await page.goto('https://www.spotify.com/account/subscription/manage/', { waitUntil: 'domcontentloaded' });
    }, { goal: 'Open the Spotify account page that manages the Premium subscription.' });

    await step('start cancellation', async () => {
      await clickable(page, /cancel (subscription|premium)|abo k[uü]ndigen|annuler l.abonnement/i).click();
    }, { goal: 'Click the button that starts cancelling Spotify Premium. Not the final confirm.' });

    // Spotify may show a "stay" offer or a list of features you lose before the final confirm.
    await step('dismiss offers', async () => {
      await clickIfVisible(page, /continue (to cancel)?|no,? thanks|weiter|cancel anyway/i);
    });

    await reachConfirm(page.getByRole('button', { name: /yes,? cancel|ja,? (abo )?k[uü]ndigen|confirm cancel|oui,? annuler|cancel premium/i }));
  },
};
