import type { Flow } from '../types.js';

/**
 * Disney+ (UK/EU account, English), path observed LIVE on 2026-11-05:
 *   /account/subscription -> redirects to /commerce/subscription: buttons "Change", "Pause Subscription", "Cancel Subscription"
 *   click "Cancel Subscription"  -> /commerce/cancel/recommendations: "Keep Subscription" | "Continue to Cancel"
 *   click "Continue to Cancel"   -> /commerce/cancel/pause (pause offer): "Pause Subscription" | "Keep Subscription" | "Cancel Subscription"
 *   click "Cancel Subscription" HERE is the FINAL button: it cancels at once and lands on /commerce/cancel/success
 *   (optional "why did you cancel" survey + "Restart Subscription"). Nothing else needs to be clicked.
 *
 * The final button has the SAME name as the first-step button, so we only treat it as final on the /pause page.
 * `verified` stays false until this code has been dry-run end to end: the account used for the walkthrough is now
 * cancelled, so a dry run needs another owner's active Disney+ subscription.
 * Other locales (de-ch, fr-ch) will use different button names.
 */
export const disney: Flow = {
  service: 'disney',
  verified: false,
  // Also forbids the AI from clicking "Cancel Subscription" anywhere, which is the safe side.
  finalButton: /cancel subscription/i,

  async run({ page, step, reachConfirm }) {
    await step('open subscription page', async () => {
      await page.goto('https://www.disneyplus.com/account/subscription', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Cancel Subscription', exact: true }).waitFor({ state: 'visible' });
    }, { goal: 'Open the Disney+ account subscription page while logged in.' });

    await step('start cancellation', async () => {
      await page.getByRole('button', { name: 'Cancel Subscription', exact: true }).click();
      await page.waitForURL(/\/commerce\/cancel\/recommendations/);
    }, { goal: 'Click "Cancel Subscription" on the subscription page. This only opens the retention offer.' });

    await step('continue past the retention offer', async () => {
      await page.getByRole('button', { name: 'Continue to Cancel', exact: true }).click();
      await page.waitForURL(/\/commerce\/cancel\/pause/);
    }, { goal: 'Click "Continue to Cancel" (not "Keep Subscription") on the retention offer page.' });

    // The pause-offer page: its "Cancel Subscription" button really cancels, so we stop here.
    await reachConfirm(page.getByRole('button', { name: 'Cancel Subscription', exact: true }));
  },
};
