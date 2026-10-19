/**
 * Password logins for PRODUCT mode (a tester types their credentials into the web form).
 * The password lives only in memory for the duration of the run. All of these are UNVERIFIED against live sites.
 */
import type { FlowContext, Service } from './types.js';
import { clickIfVisible } from './flows/helpers.js';

export interface Creds { username: string; password: string }
export type Login = (ctx: FlowContext, c: Creds) => Promise<void>;

const SETTLE = { waitUntil: 'domcontentloaded' } as const;

export const logins: Record<Service, Login> = {
  async github({ page, step }, c) {
    await step('log in', async () => {
      await page.goto('https://github.com/login', SETTLE);
      await page.getByLabel(/username or email/i).fill(c.username);
      await page.getByLabel(/^password/i).fill(c.password);
      await page.getByRole('button', { name: /^sign in$/i }).click();
      await page.waitForLoadState('domcontentloaded');
    }, { goal: 'Log in to GitHub with the username and password form.', rerunAfterHuman: false });
  },

  async netflix({ page, step }, c) {
    await step('log in', async () => {
      await page.goto('https://www.netflix.com/login', SETTLE);
      await page.getByLabel(/email or mobile number|email/i).first().fill(c.username);
      const pw = page.getByLabel(/^password/i).first();
      if (!(await pw.isVisible().catch(() => false))) await clickIfVisible(page, /use password|password instead|get help|continue/i);
      await pw.fill(c.password);
      await page.getByRole('button', { name: /^sign in$/i }).first().click();
      await page.waitForLoadState('domcontentloaded');
    }, { goal: 'Log in to Netflix with email and password.', rerunAfterHuman: false });
  },

  async spotify({ page, step }, c) {
    await step('log in', async () => {
      await page.goto('https://accounts.spotify.com/login', SETTLE);
      await page.getByLabel(/email address or username|username/i).first().fill(c.username);
      await page.getByLabel(/^password/i).first().fill(c.password);
      await page.getByRole('button', { name: /log in/i }).first().click();
      await page.waitForLoadState('domcontentloaded');
    }, { goal: 'Log in to Spotify with the email/username and password form.', rerunAfterHuman: false });
  },

  async disney({ page, step }, c) {
    await step('log in', async () => {
      await page.goto('https://www.disneyplus.com/login', SETTLE);
      await page.getByLabel(/email/i).first().fill(c.username);
      await clickIfVisible(page, /^(continue|weiter)$/i);
      await page.getByLabel(/^password|passwort/i).first().fill(c.password);
      await page.getByRole('button', { name: /log in|anmelden|continue|weiter/i }).first().click();
      await page.waitForLoadState('domcontentloaded');
    }, { goal: 'Log in to Disney+ (email first, then password).', rerunAfterHuman: false });
  },
};
