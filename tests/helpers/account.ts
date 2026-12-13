import type { Page } from 'playwright';

// The account area is one avatar chip (accessible name "Account", the initial of the e-mail). It opens a sheet with the e-mail, the Ad-free badge,
// "Final feedback" (only while it is open to the account) and "Log out". These helpers keep the tests short; the forced final screen has its own Log out and needs none of them.
const sheet = (p: Page) => p.locator('#modal');

/** Clicks the chip and waits for the account sheet. */
export async function openAccount(p: Page) {
  await p.locator('#acct .acct-chip').click();
  await sheet(p).getByRole('heading', { name: 'Account' }).waitFor();
}
/** True when the account sheet offers "Final feedback". Opens the sheet, looks, and closes it with Escape. */
export async function hasFinalEntry(p: Page): Promise<boolean> {
  await openAccount(p);
  const n = await sheet(p).getByRole('button', { name: 'Final feedback' }).count();
  await p.keyboard.press('Escape');
  await p.locator('#veil').waitFor({ state: 'hidden' });
  return n > 0;
}
/** Opens the account sheet and presses "Final feedback" (the early final feedback replaces the sheet's content). */
export async function openFinalEntry(p: Page) {
  await openAccount(p);
  await sheet(p).getByRole('button', { name: 'Final feedback' }).click();
}
/** The text of the account sheet (e-mail, badge), closing it again with Escape. */
export async function accountText(p: Page): Promise<string> {
  await openAccount(p);
  const t = await sheet(p).innerText();
  await p.keyboard.press('Escape');
  await p.locator('#veil').waitFor({ state: 'hidden' });
  return t;
}
/** Opens the account sheet and presses "Log out". */
export async function logOutViaChip(p: Page) {
  await openAccount(p);
  await sheet(p).getByRole('button', { name: 'Log out' }).click();
}
