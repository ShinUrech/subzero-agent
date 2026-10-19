import type { Flow } from '../types.js';
import { clickable, clickIfVisible } from './helpers.js';

/**
 * Disney+: profile > Account > Subscription > "Cancel Subscription" > reason survey > final button.
 * Source: 2021 articles only (heise, PCtipp); Disney's own help pages could not be read. LOW CONFIDENCE and
 * UNVERIFIED: do a live walkthrough with a real account before trusting any of these names.
 */
export const disney: Flow = {
  service: 'disney',
  verified: false,
  finalButton: /complete cancell?ation|k[uü]ndigung abschliessen|nein,? danke.*k[uü]ndigen|no,? thanks.*cancel/i,

  async run({ page, step, reachConfirm }) {
    await step('open subscription page', async () => {
      await page.goto('https://www.disneyplus.com/account/subscription', { waitUntil: 'domcontentloaded' });
    }, { goal: 'Open the Disney+ account page that shows the subscription.' });

    await step('start cancellation', async () => {
      await clickable(page, /cancel subscription|abo k[uü]ndigen/i).click();
    }, { goal: 'Click the button that starts cancelling the Disney+ subscription. Not the final confirm.' });

    // Disney+ is reported to ask for a reason first.
    await step('answer reason survey', async () => {
      const radio = page.getByRole('radio').first();
      if (await radio.isVisible().catch(() => false)) await radio.check();
      await clickIfVisible(page, /^(continue|weiter|next)$/i);
    });

    await reachConfirm(page.getByRole('button', {
      name: /complete cancell?ation|k[uü]ndigung abschliessen|nein,? danke.*k[uü]ndigen|no,? thanks.*cancel/i,
    }));
  },
};
