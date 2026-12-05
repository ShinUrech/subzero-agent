import type { Page } from 'playwright';

// Since Dec 2026 the test has no accounts: the start screen has the consent box and "Test the Subzero MVP" (an anonymous session, SZAuth.guest),
// and there is no account area. "Final feedback" is the dashboard card (#final-card); the e-mail address comes last ("Stay in touch", #contact-card).
// The login with e-mail and password, the account sheet and "Delete my data" are on the branch backup/with-accounts, with their tests.

/** Ticks the consent box and presses "Test the Subzero MVP". */
export async function startTest(p: Page) {
  await p.locator('#a-consent').check();
  await p.getByRole('button', { name: 'Test the Subzero MVP' }).click();
}
/** True when the dashboard shows the final feedback card ("Give feedback"). */
export async function hasFinalEntry(p: Page): Promise<boolean> {
  const card = p.locator('#final-card');
  return (await card.isVisible()) && (await card.getByRole('button', { name: 'Give feedback' }).count()) > 0;
}
/** Presses "Give feedback" on the dashboard card (the price questions come first if they were not asked yet). */
export async function openFinalEntry(p: Page) {
  await p.locator('#final-card').getByRole('button', { name: 'Give feedback' }).click();
}
