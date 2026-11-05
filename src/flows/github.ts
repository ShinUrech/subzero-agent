import type { Flow } from '../types.js';
import { clickable } from './helpers.js';

/**
 * GitHub (English UI, new billing platform), path observed LIVE on 2026-11-05 for GitHub Pro:
 *   /settings/billing/licensing -> "Current GitHub base plan: GitHub Pro" with an "Edit" button
 *   click "Edit"                 -> menu: "Switch to yearly billing" | "Downgrade to Free"
 *   click "Downgrade to Free"    -> dialog "Are you sure you want to downgrade?" listing what is lost,
 *                                   buttons "Close" | "I understand. Continue with downgrade."  <- FINAL
 *   After the final click: plan shows "Downgrade pending", effective at the end of the billing period.
 * Copilot (Manage subscription > Cancel subscription > "Cancel Copilot ...") is from the docs only: UNVERIFIED.
 * `verified` stays false until this code is dry-run end to end: the walkthrough account now has a pending
 * downgrade, so a dry run needs an account that is still on a paid plan.
 * GitHub may ask to re-confirm the password or 2FA before billing changes ("sudo mode"): logged as reauth_prompt.
 */
export const github: Flow = {
  service: 'github',
  verified: false,
  finalButton: /continue with downgrade|cancel copilot|i understand/i,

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

    await step('open licensing', async () => {
      await page.goto('https://github.com/settings/billing/licensing', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Edit', exact: true }).waitFor({ state: 'visible' });
    }, { goal: 'Open GitHub Settings > Billing and licensing > Licensing, which shows the current base plan.' });
    await step('open plan menu', async () => {
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
    }, { goal: 'Click "Edit" next to the current GitHub base plan.' });
    await step('choose downgrade', async () => {
      await page.getByRole('menuitem', { name: 'Downgrade to Free', exact: true }).click();
    }, { goal: 'Choose "Downgrade to Free" in the menu. Not the final "Continue with downgrade" button.' });
    await reachConfirm(page.getByRole('button', { name: /continue with downgrade/i }));
  },
};
