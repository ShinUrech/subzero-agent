import type { Flow } from '../types.js';
import { clickable, clickIfVisible } from './helpers.js';

/**
 * Netflix: netflix.com/cancelplan -> "Cancel Membership" -> ... -> "Finish Cancellation" (we stop BEFORE it).
 * Source: help.netflix.com/en/node/407. UNVERIFIED against a live account.
 * Login is by emailed/texted code, so a saved session is needed; a code prompt is logged as a handoff.
 */
export const netflix: Flow = {
  service: 'netflix',
  verified: false,
  finalButton: /finish cancell?ation/i,

  async run({ page, step, reachConfirm }) {
    await step('open cancel page', async () => {
      await page.goto('https://www.netflix.com/cancelplan', { waitUntil: 'domcontentloaded' });
    }, { goal: 'Open the Netflix "cancel plan" page while logged in.' });

    await step('start cancellation', async () => {
      if (await page.getByRole('button', { name: /finish cancell?ation/i }).isVisible().catch(() => false)) return;
      await clickable(page, /^cancel( membership)?$/i).click();
    }, { goal: 'Click the button that starts cancelling the membership. Not the final confirm button.' });

    // Pause offers, cheaper-plan offers and surveys are reported by third parties but not by Netflix itself.
    await step('dismiss offers', async () => {
      await clickIfVisible(page, /continue to cancel|continue cancell?ation|no,? thanks/i);
    });

    await reachConfirm(page.getByRole('button', { name: /finish cancell?ation/i }));
  },
};
