import type { Page } from 'playwright';
import type { FailureReason } from './types.js';

/**
 * Look at the current page and say whether something only a human can pass is in the way.
 * Heuristic and deliberately simple; refine it with what the live runs show.
 */
export async function classifyPage(page: Page): Promise<FailureReason | null> {
  let path = '';
  try {
    path = new URL(page.url()).pathname.toLowerCase();
  } catch { /* about:blank etc. */ }

  const text = (await page.locator('body').innerText({ timeout: 2000 }).catch(() => '')).toLowerCase().slice(0, 8000);

  const captchaFrame = await page
    .locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="captcha"]')
    .count()
    .catch(() => 0);
  if (captchaFrame > 0 || /captcha|verify you are human|are you a robot|unusual traffic/.test(text)) return 'captcha';

  if (/\/(log-?in|sign-?in)(\/|$)/.test(path)) return 'session_expired';

  if (/(enter|type).{0,40}(verification|security|one-time|sign-in|login|authentication) code|two-factor|2fa/.test(text)) {
    return 'login_code';
  }
  if (/confirm (your )?password|re-?enter your password|enter your password to continue|sudo mode/.test(text)) {
    return 'reauth_prompt';
  }
  return null;
}
