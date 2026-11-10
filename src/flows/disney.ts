import type { Flow } from '../types.js';

/**
 * Disney+ (UK/EU account, English), path observed LIVE on 2026-11-05:
 *   /account/subscription -> redirects to /commerce/subscription: buttons "Change", "Pause Subscription", "Cancel Subscription"
 *   click "Cancel Subscription"  -> /commerce/cancel/recommendations: "Keep Subscription" | "Continue to Cancel"
 *   click "Continue to Cancel"   -> /commerce/cancel/pause (pause offer): "Pause Subscription" | "Keep Subscription" | "Cancel Subscription"
 *   click "Cancel Subscription" HERE is the FINAL button: it cancels at once and lands on /commerce/cancel/success
 *   (optional "why did you cancel" survey + "Restart Subscription"). Nothing else needs to be clicked.
 *
 * DRIFT OBSERVED: on 2026-11-11 the pause-offer page's last button was named "Continue to Cancel" (it was "Cancel Subscription"
 * six days earlier). Both names are accepted. Whether "Continue to Cancel" cancels at once or leads to one more page is
 * UNVERIFIED: the dry run stops before it.
 * The final button can have the SAME name as an earlier button, so we only treat it as final on the /pause page.
 * Other locales (de-ch, fr-ch) will use different button names.
 */
export const disney: Flow = {
  service: 'disney',
  startUrl: 'https://www.disneyplus.com/account/subscription',
  stopPath: /\/commerce\/cancel\/(pause|success)/,
  finalLocator: (page) => page.getByRole('button', { name: /^(cancel subscription|continue to cancel)$/i }),
  verified: true, // one clean end-to-end dry run on 2026-11-11 (run #3); two earlier runs failed on the renamed button
  // Also forbids the AI from clicking "Cancel Subscription" anywhere, which is the safe side.
  finalButton: /cancel subscription|continue to cancel/i,

  /** Observed 2026-11-05: the final click lands on /commerce/cancel/success. */
  async confirmed(page) {
    return page.waitForURL(/\/commerce\/cancel\/success/, { timeout: 15_000 }).then(() => true).catch(() => false);
  },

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
    await reachConfirm(disney.finalLocator!(page));
  },
};
