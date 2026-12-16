import type { Page } from 'playwright';

// The account area is one avatar chip (accessible name "Account", the initial of the e-mail). It opens a sheet with the e-mail, "Delete my data" and "Log out". These helpers keep the tests short.
const sheet = (p: Page) => p.locator('#modal');

/** Clicks the chip and waits for the account sheet. */
export async function openAccount(p: Page) {
  await p.locator('#acct .acct-chip').click();
  await sheet(p).getByRole('heading', { name: 'Account' }).waitFor();
}
/** The text of the account sheet (e-mail), closing it again with Escape. */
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
