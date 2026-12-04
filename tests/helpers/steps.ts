import type { Page } from 'playwright';

// The long sheets (About you, results marking, price, final feedback) show their questions in steps (public/moments.js steps()): "1 of N", Back / Next.
// Every step stays in the DOM but only the current one can be seen or clicked, so a test that answers a later question first goes there.
const label = (p: Page) => p.locator('#modal .mm-stepno');
const primary = (p: Page) => p.locator('#modal .mm-stepped .btns button[type=submit]');

/** [current, total] when the open sheet has steps, else null. */
export async function stepOf(p: Page): Promise<[number, number] | null> {
  if (!(await label(p).count())) return null;
  const [a, b] = ((await label(p).textContent()) ?? '').split(' of ').map(Number);
  return [a!, b!];
}
/** Presses Next until the last step ("N of N"), where the primary button says Send. A sheet without steps is left as it is. */
export async function lastStep(p: Page) {
  for (let i = 0; i < 12; i++) { const s = await stepOf(p); if (!s || s[0] >= s[1]) return; await primary(p).click(); }
}
/** Goes to step k (1-based): Back or Next from where the sheet is now. */
export async function gotoStep(p: Page, k: number) {
  for (let i = 0; i < 12; i++) {
    const s = await stepOf(p); if (!s || s[0] === k) return;
    if (s[0] < k) await primary(p).click(); else await p.locator('#modal .mm-back').click();
  }
}
