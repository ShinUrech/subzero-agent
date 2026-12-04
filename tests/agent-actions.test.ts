// The agent's actions on a login form (seen on Netflix on 4 Dec 2026: a sign-in page headed "Cancel membership" with a
// "Finish Cancellation" button). The agent must wait for the owner to log in, never ask to click that button.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { asksLogin, click, look, type ActionCtx } from '../src/agent/actions.js';

let browser: Browser, page: Page;
beforeAll(async () => { browser = await chromium.launch(); page = await browser.newPage(); });
afterAll(async () => { await browser?.close(); });

const LOGIN_FORM = `<h1>Cancel membership</h1><form><input type="email" aria-label="Email"><input type="password" aria-label="Password">
  <button type="button" onclick="document.title='submitted'">Finish Cancellation</button></form><a href="#help">Help</a>`;

function ctx() {
  const logs: Record<string, unknown>[] = [], asked: string[] = [];
  const c: ActionCtx = { log: (e) => logs.push(e), askOwner: async (q) => { asked.push(q.name); return true; } };
  return { c, logs, asked };
}

describe('agent actions on a login form', () => {
  it('look adds the LOGIN PAGE note, and only when a password field is visible', async () => {
    await page.setContent(LOGIN_FORM);
    expect(await asksLogin(page)).toBe(true);
    expect(await look(page, ctx().c)).toContain('LOGIN PAGE');
    await page.setContent('<h1>Account</h1><button>Cancel membership</button><input type="password" style="display:none">');
    expect(await asksLogin(page)).toBe(false);
    expect(await look(page, ctx().c)).not.toContain('LOGIN PAGE');
  }, 30_000);

  it('a click that needs approval is neither asked for nor made on a login form; the agent is told to wait', async () => {
    await page.setContent(LOGIN_FORM);
    const { c, logs, asked } = ctx();
    const out = await click(page, 'Finish Cancellation', 'Proceed to cancel the subscription.', c);
    expect(out).toContain('call `wait`');
    expect(asked).toEqual([]);
    expect(await page.title()).not.toBe('submitted');
    expect(logs.at(-1)).toMatchObject({ kind: 'refused', why: 'login page' });
  }, 30_000);

  it('on a page without a password field the same button still goes to the owner', async () => {
    await page.setContent('<h1>Cancel membership</h1><button type="button" onclick="document.title=\'submitted\'">Finish Cancellation</button>');
    const { c, asked } = ctx();
    await click(page, 'Finish Cancellation', 'Proceed to cancel the subscription.', c);
    expect(asked).toEqual(['Finish Cancellation']);
    expect(await page.title()).toBe('submitted');
  }, 30_000);
});
