import type { Locator, Page } from 'playwright';

/** A button OR a link with this accessible name (services mix both). */
export const clickable = (page: Page, name: RegExp): Locator =>
  page.getByRole('button', { name }).or(page.getByRole('link', { name })).first();

/** Click it if it is on the page, do nothing otherwise (for optional offer/survey screens). */
export async function clickIfVisible(page: Page, name: RegExp): Promise<boolean> {
  const l = clickable(page, name);
  if (await l.isVisible().catch(() => false)) {
    await l.click();
    return true;
  }
  return false;
}
