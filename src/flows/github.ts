import type { Flow } from '../types.js';
import { clickable } from './helpers.js';

/**
 * GitHub: Pro -> Settings > Billing and licensing > plan "Edit" > "Downgrade to Free" > "I understand. Continue with downgrade".
 *         Copilot -> Billing > Licensing > Copilot > "Manage subscription" > "Cancel subscription" > "Cancel Copilot Pro".
 * We stop BEFORE the last button. Source: docs.github.com billing pages. UNVERIFIED against a live account.
 * GitHub may ask to re-confirm the password or 2FA before billing changes ("sudo mode"): logged as reauth_prompt.
 */
export const github: Flow = {
  service: 'github',
  verified: false,
  finalButton: /continue with downgrade|cancel copilot/i,

  async run({ page, step, reachConfirm, options }) {
    const plan = options.plan ?? 'pro';

    if (plan === 'copilot') {
      await step('open licensing', async () => {
        await page.goto('https://github.com/settings/billing/licensing', { waitUntil: 'domcontentloaded' });
      }, { goal: 'Open GitHub Settings > Billing and licensing > Licensing.' });
      await step('open Copilot menu', async () => {
        await clickable(page, /manage subscription/i).click();
      }, { goal: 'Open the "Manage subscription" menu of GitHub Copilot.' });
      await step('choose cancel subscription', async () => {
        await clickable(page, /cancel subscription/i).click();
      }, { goal: 'Choose "Cancel subscription" in the Copilot menu. Not the final confirm.' });
      await reachConfirm(page.getByRole('button', { name: /cancel copilot/i }));
      return;
    }

    await step('open billing', async () => {
      await page.goto('https://github.com/settings/billing', { waitUntil: 'domcontentloaded' });
    }, { goal: 'Open GitHub Settings > Billing and licensing.' });
    await step('open plan editor', async () => {
      await clickable(page, /^edit$/i).click();
    }, { goal: 'Open the editor for the current plan ("Edit" next to Current plan).' });
    await step('choose downgrade', async () => {
      await clickable(page, /downgrade to free/i).click();
    }, { goal: 'Choose "Downgrade to Free". Not the final "Continue with downgrade" button.' });
    await reachConfirm(page.getByRole('button', { name: /continue with downgrade/i }));
  },
};
