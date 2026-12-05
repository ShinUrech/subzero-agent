import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { momentsSession } from './helpers/moments.js';
import { gotoStep, lastStep } from './helpers/steps.js';
import { hasFinalEntry, openAccount, openFinalEntry } from './helpers/account.js';

// Moment "final" (public/moments/final.js): the 11 final questions, opened early from the account area or forced (blocking) once the server says so.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!, path = raw === '/' ? '/index.html' : raw;
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

const ok = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
interface Ev { type: string; props: Record<string, unknown> }
interface Opts { required?: boolean; answered?: boolean; failSends?: number; viewport?: { width: number; height: number }; priceChf?: number }
/** The app with every call answered by us; only "final" is live. Like the server, the session says final is done (finalAt) once a non-skipped m_final was sent. */
async function openApp(o: Opts = {}): Promise<{ p: Page; events: Ev[]; state: { answered: boolean; failSends: number } }> {
  const events: Ev[] = [];
  const state = { answered: !!o.answered, failSends: o.failSends ?? 0 };
  const p = await (await browser.newContext(o.viewport ? { viewport: o.viewport, hasTouch: true } : {})).newPage();
  await p.clock.install();
  await p.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<p>video</p>' }));
  await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill(ok({ idToken: 'tok-u1', refreshToken: 'rt-1', expiresIn: '3600' })));
  await p.route('https://securetoken.googleapis.com/**', (r) => r.fulfill(ok({ id_token: 'tok-u1', refresh_token: 'rt-1', expires_in: '3600' })));
  await p.route('**/api/config', (r) => r.fulfill(ok({ firebaseApiKey: 'test-key' })));
  const priceChf = o.priceChf ?? 3.9, arm = 'p' + Math.round(priceChf * 100);
  await p.route('**/api/session', (r) => r.fulfill(ok({ email: 'ada@example.org', adFree: false, arm, priceChf,
    ...momentsSession(state.answered ? [] : ['final'], state.answered ? { finalAt: 1, finalRequired: false } : { finalRequired: !!o.required }) })));
  await p.route('**/api/event', (r) => {
    const ev = JSON.parse(r.request().postData() ?? '{}') as Ev;
    if (ev.type === 'm_final' && state.failSends > 0) { state.failSends--; return r.fulfill(ok({ error: 'down' }, 500)); }
    events.push(ev);
    if (ev.type === 'm_final' && ev.props.skipped !== true) state.answered = true;
    return r.fulfill(ok({ ok: true }));
  });
  await p.route('**/api/subs', (r) => r.fulfill(r.request().method() === 'PUT' ? ok({ ok: true }) : ok({ subs: [] })));
  await p.goto(base);
  await p.evaluate(() => localStorage.setItem('sz-rt', 'rt-1')); await p.reload();
  return { p, events, state };
}
const final = (events: Ev[]) => events.filter((e) => e.type === 'm_final');
const dlg = (p: Page) => p.locator('#modal h2', { hasText: 'Final feedback' });
const debrief = (p: Page) => p.locator('#modal h2', { hasText: 'About this test' });
/** After a sent final feedback the same dialog shows the debrief; Close ends it. */
async function closeDebrief(p: Page) { await debrief(p).waitFor(); await p.locator('#modal').getByRole('button', { name: 'Close' }).click(); }
/** The account sheet's "About this test" entry: whether it is there (opens the sheet, looks, closes it). */
async function hasAboutEntry(p: Page) { await openAccount(p); const n = await p.locator('#modal').getByRole('button', { name: 'About this test' }).count(); await p.keyboard.press('Escape'); await p.locator('#veil').waitFor({ state: 'hidden' }); return n > 0; }
const ALL = ['l_easy', 'l_understand', 'l_needs', 'l_again', 'pmf', 'nps', 'data_pref', 'open_one_thing', 'open_worry', 'followup_ok', 'launch_ok'];

describe('moment final', () => {
  it('has a visible entry; opened early it shows exactly the 11 questions in the agreed wording and none of the dropped ones', async () => {
    const { p } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await openFinalEntry(p);
    await dlg(p).waitFor();
    expect(await p.locator('#modal [data-q]').evaluateAll((els) => els.map((e) => e.getAttribute('data-q')))).toEqual(ALL);
    for (const t of ['Subzero was easy to use.', 'How likely are you to recommend Subzero to a friend?', 'How would you feel if you could no longer use Subzero?', 'You may contact me for a 15-minute follow-up chat.', 'Tell me when Subzero launches.']) expect(await p.locator('#modal').getByText(t).count()).toBe(1);
    for (const dropped of ['subs_count', 'subs_spend', 'unwanted_charge', 'cancel_time', 'l_accurate', 'email']) expect(await p.locator(`#modal [data-q="${dropped}"]`).count()).toBe(0);
    expect(await p.getByRole('button', { name: 'Skip' }).count()).toBe(0);
    expect(await p.getByRole('button', { name: 'Not now' }).count()).toBe(1);
    await p.context().close();
  });

  it('answering everything sends one m_final with the right props (11 answers and forced:false), thanks nothing else, and removes the entry', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await openFinalEntry(p); await dlg(p).waitFor();
    const m = p.locator('#modal');
    await m.locator('[data-q=l_easy]').getByRole('radio', { name: /^5, / }).check();
    await m.locator('[data-q=l_understand]').getByRole('radio', { name: /^4, / }).check();
    await m.locator('[data-q=l_needs]').getByRole('radio', { name: /^3, / }).check();
    await m.locator('[data-q=l_again]').getByRole('radio', { name: /^2, / }).check();
    expect(await m.locator('.mm-stepno').textContent()).toBe('1 of 3');               // three steps of 4, 3 and 4 questions
    await gotoStep(p, 2);
    await m.locator('[data-q=pmf]').getByLabel('Very disappointed').check();
    await m.locator('[data-q=nps]').getByRole('radio', { name: '9', exact: true }).check();
    await m.locator('[data-q=data_pref]').getByLabel('Upload a statement, with my personal details removed on my device first').check();
    await gotoStep(p, 1); expect(await m.locator('[data-q=l_easy] input:checked').getAttribute('value')).toBe('5');   // answers are kept going back
    await gotoStep(p, 3);
    await m.locator('[data-q=open_one_thing]').locator('textarea').fill('  Auto-cancel  ');
    await m.locator('[data-q=open_worry]').locator('textarea').fill('Nothing');
    await m.locator('[data-q=followup_ok]').getByRole('checkbox').check();
    await m.locator('[data-q=launch_ok]').getByRole('checkbox').check();
    await m.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => final(events).length).toBe(1);
    expect(final(events)[0]!.props).toEqual({ l_easy: 5, l_understand: 4, l_needs: 3, l_again: 2, pmf: 'very', nps: 9, data_pref: 'statement', open_one_thing: 'Auto-cancel', open_worry: 'Nothing', followup_ok: true, launch_ok: true, forced: false });
    await closeDebrief(p);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(await hasFinalEntry(p)).toBe(false);
    await p.context().close();
  });

  it('an unticked or cleared answer is absent, not false or empty; a partial answer is enough', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await openFinalEntry(p); await dlg(p).waitFor();
    const m = p.locator('#modal');
    await gotoStep(p, 3);
    await m.locator('[data-q=launch_ok]').getByRole('checkbox').check(); await m.locator('[data-q=launch_ok]').getByRole('checkbox').uncheck();
    await m.locator('[data-q=open_worry]').locator('textarea').fill('   ');
    await gotoStep(p, 2);
    await m.locator('[data-q=pmf]').getByLabel('Not disappointed').check();
    await m.locator('[data-q=nps]').getByRole('radio', { name: '0', exact: true }).check();
    await lastStep(p);
    await m.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => final(events).length).toBe(1);
    expect(final(events)[0]!.props).toEqual({ pmf: 'not', nps: 0, forced: false });
    await p.context().close();
  });

  it('closing early (Not now, Escape, a click outside, Send with nothing) records nothing, keeps the entry, and is not remembered', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    for (const how of ['not now', 'escape', 'blank send']) {
      await openFinalEntry(p); await dlg(p).waitFor();
      if (how === 'not now') await p.getByRole('button', { name: 'Not now' }).click();
      else if (how === 'escape') await p.keyboard.press('Escape');
      else { await lastStep(p); await p.locator('#modal').getByRole('button', { name: 'Send' }).click(); }
      await p.locator('#veil').waitFor({ state: 'hidden' });
    }
    await openFinalEntry(p); await dlg(p).waitFor();
    await p.mouse.click(4, 4);                                       // outside: the dialog stays
    expect(await dlg(p).isVisible()).toBe(true);
    await p.keyboard.press('Escape'); await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(final(events)).toEqual([]);
    expect(await hasFinalEntry(p)).toBe(true);
    expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sz-final')))).toEqual([]);
    await p.context().close();
  });

  it('after answering it is remembered across a reload (no entry, nothing forced); before answering it is still offered after a reload', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.reload(); await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await hasFinalEntry(p)).toBe(true);
    await openFinalEntry(p); await dlg(p).waitFor();
    await gotoStep(p, 2); await p.locator('#modal [data-q=nps]').getByRole('radio', { name: '7', exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await closeDebrief(p);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.reload(); await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await debrief(p).count()).toBe(0);                                // the debrief came once, after the answers; not again on a reload
    expect(await hasFinalEntry(p)).toBe(false);
    expect(final(events)).toHaveLength(1);
    await p.context().close();
  });

  it('a failed send keeps the screen open with a message, and the retry goes through', async () => {
    const { p, events } = await openApp({ failSends: 1 });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await openFinalEntry(p); await dlg(p).waitFor();
    await gotoStep(p, 2); await p.locator('#modal [data-q=nps]').getByRole('radio', { name: '6', exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#modal .mm-err', { hasText: 'Could not send' }).waitFor();
    expect(await dlg(p).isVisible()).toBe(true);
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => final(events).length).toBe(1);
    expect(final(events)[0]!.props).toEqual({ nps: 6, forced: false });
    await closeDebrief(p);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.context().close();
  });

  it('mandatory on a phone: the blank-Send message is on screen, above the buttons, not under the sticky bar', async () => {
    const { p } = await openApp({ required: true, viewport: { width: 390, height: 700 } });
    await dlg(p).waitFor();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    const err = p.locator('#modal .mm-err', { hasText: 'at least one question' }); await err.waitFor();
    const e = (await err.boundingBox())!, b = (await p.getByRole('button', { name: 'Send' }).boundingBox())!;
    expect(e.y).toBeGreaterThanOrEqual(0); expect(e.y + e.height).toBeLessThanOrEqual(b.y); expect(b.y + b.height).toBeLessThanOrEqual(700);
    await p.context().close();
  });

  it('mandatory: a blocking screen on login with no Skip, Escape and outside clicks ignored, blank Send refused, Log out always works; it never comes back once answered', async () => {
    const { p, events } = await openApp({ required: true });
    await dlg(p).waitFor();
    expect(await p.getByRole('button', { name: 'Skip' }).count() + await p.getByRole('button', { name: 'Not now' }).count()).toBe(0);
    await p.keyboard.press('Escape'); await p.mouse.click(4, 4);
    expect(await dlg(p).isVisible()).toBe(true);
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#modal .mm-err', { hasText: 'at least one question' }).waitFor();
    expect(final(events)).toEqual([]);
    expect(await dlg(p).isVisible()).toBe(true);
    await p.reload();                                                   // a reload does not get around it
    await dlg(p).waitFor();
    await p.locator('#modal [data-q=l_again]').getByRole('radio', { name: /^4, / }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => final(events).length).toBe(1);
    expect(final(events)[0]!.props).toEqual({ l_again: 4, forced: true });
    await debrief(p).waitFor();
    await p.keyboard.press('Escape'); await p.mouse.click(4, 4);              // the mandatory screen's debrief closes with its button only
    expect(await debrief(p).isVisible()).toBe(true);
    await closeDebrief(p);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();   // the app works behind it
    expect(await dlg(p).isVisible()).toBe(false);
    await p.reload(); await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await dlg(p).isVisible()).toBe(false);                              // does not loop
    expect(await hasFinalEntry(p)).toBe(false);
    await p.context().close();
  });

  it('mandatory: Log out closes the screen and leaves the sign-in form, and the next login is blocked again until it is answered', async () => {
    const { p, events } = await openApp({ required: true });
    await dlg(p).waitFor();
    await p.getByRole('button', { name: 'Log out' }).click();
    await p.locator('#a-email').waitFor();
    expect(await p.locator('#veil').isHidden()).toBe(true);
    expect(final(events)).toEqual([]);
    await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse battery');
    await p.getByRole('button', { name: 'Log in' }).click();
    await dlg(p).waitFor();
    await p.context().close();
  });

  it('mandatory: Tab and Shift+Tab stay inside the screen, so the app behind it cannot be reached from the keyboard', async () => {
    const { p } = await openApp({ required: true });
    await dlg(p).waitFor();
    for (let i = 0; i < 45; i++) {
      await p.keyboard.press(i % 3 === 2 ? 'Shift+Tab' : 'Tab');
      expect(await p.evaluate(() => !!document.activeElement?.closest('#modal'))).toBe(true);
    }
    await p.context().close();
  });

  it('an account that already answered is never blocked and has no entry', async () => {
    const { p } = await openApp({ answered: true });
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await dlg(p).isVisible()).toBe(false);
    expect(await hasFinalEntry(p)).toBe(false);
    await p.context().close();
  });

  it('mandatory: a failed send keeps the blocking screen and Log out is still there', async () => {
    const { p, events } = await openApp({ required: true, failSends: 1 });
    await dlg(p).waitFor();
    await gotoStep(p, 2); await p.locator('#modal [data-q=nps]').getByRole('radio', { name: '3', exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await p.locator('#modal .mm-err', { hasText: 'Could not send' }).waitFor();
    expect(await p.getByRole('button', { name: 'Log out' }).count()).toBe(1);
    await p.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => final(events).length).toBe(1);
    await closeDebrief(p);
    await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.context().close();
  });

  it('works from the keyboard: arrow keys pick an answer, Space ticks a box, Enter sends from the button, Escape closes early', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    await p.locator('#acct .acct-chip').focus(); await p.keyboard.press('Enter');
    await p.getByRole('button', { name: 'Final feedback' }).focus(); await p.keyboard.press('Enter');
    await dlg(p).waitFor();
    expect(await p.evaluate(() => document.activeElement?.closest('[data-q]')?.getAttribute('data-q'))).toBe('l_easy');   // focus starts in the form
    await p.keyboard.press('Space');                                    // first scale point of the first question = 1
    await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight');   // 3
    expect(await p.locator('#modal [data-q=l_easy] input:checked').getAttribute('value')).toBe('3');
    await gotoStep(p, 3);
    await p.locator('#modal [data-q=followup_ok] input').focus(); await p.keyboard.press('Space');
    await p.getByRole('button', { name: 'Send' }).focus(); await p.keyboard.press('Enter');
    await expect.poll(() => final(events).length).toBe(1);
    expect(final(events)[0]!.props).toEqual({ l_easy: 3, followup_ok: true, forced: false });
    await p.context().close();
  });

  it('at 390px the dialog fits the screen, does not scroll sideways, scrolls inside, and Send stays reachable', async () => {
    for (const required of [false, true]) {
      const { p, events } = await openApp({ required, viewport: { width: 390, height: 700 } });
      if (!required) { await p.getByRole('button', { name: 'Read my statement' }).waitFor(); await openFinalEntry(p); }
      await dlg(p).waitFor();
      const box = await p.locator('#modal').boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(390); expect(box!.height).toBeLessThanOrEqual(700);
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await p.locator('#modal').evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      await gotoStep(p, 2);
      await p.locator('#modal [data-q=nps]').scrollIntoViewIfNeeded();
      const scale = await p.locator('#modal [data-q=nps] .mm-pt').first().boundingBox();
      expect(scale!.width).toBeGreaterThanOrEqual(30);                    // a tap target
      await p.locator('#modal [data-q=nps]').getByRole('radio', { name: '10', exact: true }).check();
      await lastStep(p);
      const send = p.getByRole('button', { name: 'Send' });
      const sb = await send.boundingBox();
      expect(sb!.y + sb!.height).toBeLessThanOrEqual(700);               // the button is on screen without scrolling
      await send.click();
      await expect.poll(() => final(events).length).toBe(1);
      await p.context().close();
    }
  });

  it('debrief: after the answers are sent, the same dialog says what was tested (the three prices and the account\'s own, simulated ads, test payments, the two privacy screens, features that do not exist); it sends nothing and can be read again from the account area', async () => {
    const { p, events } = await openApp();
    await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await hasAboutEntry(p)).toBe(false);                              // nothing before the final feedback is answered
    await openFinalEntry(p); await dlg(p).waitFor();
    await gotoStep(p, 2); await p.locator('#modal [data-q=nps]').getByRole('radio', { name: '8', exact: true }).check();
    await lastStep(p); await p.getByRole('button', { name: 'Send' }).click();
    await debrief(p).waitFor();
    const t = await p.locator('#modal').innerText();
    for (const s of ['CHF 2.90, CHF 3.90 or CHF 5.90', 'The price for your account was CHF 3.90.', 'Everything else was the same for every group.', 'The ads were not real advertising', 'Payments ran in test mode, so no money was taken from anyone.',
      'Remove my personal details on my device first', 'features that do not exist yet', 'Please do not tell other testers about the price groups']) expect(t).toContain(s);
    expect(await p.locator('#modal [data-q]').count()).toBe(0);              // the questions are gone
    expect(await p.locator('#modal').getByRole('button', { name: 'Close' }).evaluate((b) => b === document.activeElement)).toBe(true);
    await p.keyboard.press('Escape');                                         // early: Escape closes it like the button
    await p.locator('#veil').waitFor({ state: 'hidden' });
    expect(events.map((e) => e.type)).toEqual(['visit', 'm_final']);   // the page's own 'visit' (once per account, when the session starts), then the answers, nothing from the debrief
    expect(await hasAboutEntry(p)).toBe(true);
    await openAccount(p); await p.locator('#modal').getByRole('button', { name: 'About this test' }).click();
    await debrief(p).waitFor();
    expect(await p.locator('#modal').innerText()).toBe(t);
    await closeDebrief(p); await p.locator('#veil').waitFor({ state: 'hidden' });
    await p.reload(); await p.getByRole('button', { name: 'Read my statement' }).waitFor();
    expect(await debrief(p).count()).toBe(0);
    expect(await hasAboutEntry(p)).toBe(true);                               // remembered with the final feedback
    expect(events.map((e) => e.type)).toEqual(['visit', 'm_final']);   // still one 'visit': it is sent once per account in this browser, not at every load
    await p.context().close();
  });

  it('debrief: the same text in every price group except the account\'s own price; an account that answered before gets the entry, not the screen', async () => {
    const texts: string[] = [];
    for (const price of [2.9, 3.9, 5.9]) {
      const { p } = await openApp({ answered: true, priceChf: price });
      await p.getByRole('button', { name: 'Read my statement' }).waitFor();
      expect(await debrief(p).count()).toBe(0);
      await openAccount(p); await p.locator('#modal').getByRole('button', { name: 'About this test' }).click();
      await debrief(p).waitFor();
      const t = await p.locator('#modal').innerText();
      expect(t).toContain(`The price for your account was CHF ${price.toFixed(2)}.`);
      texts.push(t.replace(`The price for your account was CHF ${price.toFixed(2)}.`, 'The price for your account was X.'));
      await p.context().close();
    }
    expect(texts[0]).toBe(texts[1]); expect(texts[1]).toBe(texts[2]);
  });
});
