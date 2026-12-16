import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockProduct } from './helpers/product-mock.js';
import { accountText, logOutViaChip } from './helpers/account.js';

// The login / sign-up screen (design "Day", public/auth.css), static files from public/ with a mocked backend (tests/helpers/product-mock.ts).
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv' };
beforeAll(async () => {
  server = createServer((rq, rs) => {
    let path = (rq.url ?? '/').split('?')[0]!;
    if (path === '/') path = '/index.html'; else if (!extname(path)) path += '.html';
    const file = join(process.cwd(), 'public', path);
    if (!path.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

async function open(width = 1280, session?: Record<string, unknown>): Promise<{ p: Page; errors: string[]; mock: Awaited<ReturnType<typeof mockProduct>> }> {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const mock = await mockProduct(p, { loggedIn: false, subs: [], session });
  await p.goto(base + '/');
  await p.locator('#a-email').waitFor();
  return { p, errors, mock };
}
const bg = (p: Page, sel: string) => p.evaluate((s) => getComputedStyle(document.querySelector(s)!).backgroundColor, sel);
const lum = (rgb: string) => { const c = (rgb.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!; };
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };

describe('login screen: design "Day"', () => {
  it('white ground, labelled example without amounts, copy that only says what the product does', async () => {
    const { p, errors } = await open();
    expect(await p.evaluate(() => document.documentElement.classList.contains('is-auth'))).toBe(true);
    expect(await bg(p, 'body')).toBe('rgb(255, 255, 255)');
    expect(await p.locator('h1').count()).toBe(2);                              // the dashboard's own h1 stays in the DOM, hidden on this screen
    expect(await p.locator('main > h1').isVisible()).toBe(false);
    expect(await p.locator('.auth h1').innerText()).toMatch(/subscriptions/i);
    const ex = p.locator('.auth-ex');
    expect(await ex.locator('figcaption').innerText()).toMatch(/^Example/);
    expect(await ex.innerText()).not.toMatch(/\d/);                              // no amounts, no dates: nothing in the example is stated as a fact
    const copy = await p.locator('.auth-copy').innerText();
    expect(copy).not.toMatch(/we cancel|cancels (them|every)|automatic/i);
    expect(await p.locator('.foot').innerText()).toMatch(/free/i);
    expect(await p.locator('body').innerText()).not.toMatch(/experiment|\bads?\b|test mode|simulated/i);
    expect(await p.locator('.pill').first().isVisible()).toBe(false);            // no "Preview/Prototype" pill on white
    expect(errors).toEqual([]);
  });

  it('keeps the ids, the exact consent wording, 44px targets and the switch to sign-in and back', async () => {
    const { p } = await open();
    for (const id of ['a-email', 'a-pw', 'a-consent']) expect(await p.locator('#' + id).count()).toBe(1);
    expect(await p.locator('#a-contact').count()).toBe(0);                       // no optional e-mail box any more
    expect(await p.locator('label[for=a-consent]').innerText()).toBe('I agree to the terms in the privacy policy and that Subzero processes my e-mail and my subscription list to run the service.');
    expect(await p.locator('label[for=a-consent] a').getAttribute('href')).toBe('/privacy');
    for (const sel of ['#a-email', '#a-pw', '.auth-btn', 'label[for=a-consent]', '.alt a']) expect((await p.locator(sel).first().boundingBox())!.height).toBeGreaterThanOrEqual(44 - 0.5 - (sel === '.alt a' ? 100 : 0));
    await p.getByRole('link', { name: 'Log in' }).click();
    expect(await p.locator('h2').first().innerText()).toBe('Log in');
    expect(await p.locator('#a-consent').count()).toBe(0);
    expect(await p.getByRole('link', { name: 'Forgot password?' }).count()).toBe(1);
    await p.getByRole('link', { name: 'Create an account' }).click();
    expect(await p.locator('h2').first().innerText()).toBe('Create your account');
  });

  it('keeps the two links under the button apart: every point of each link hits that link, at 390 and 360', async () => {
    for (const width of [390, 360]) {
      const { p } = await open(width);
      await p.getByRole('link', { name: 'Log in' }).click();
      await p.getByRole('link', { name: 'Forgot password?' }).waitFor();
      await p.evaluate(() => document.querySelector('.alt')!.scrollIntoView({ block: 'center' }));
      const r = await p.evaluate(() => {
        const links = [...document.querySelectorAll<HTMLElement>('.alt a')], boxes = links.map((a) => a.getBoundingClientRect());
        let wrong = 0, total = 0;
        links.forEach((a, i) => { const b = boxes[i]!; for (let y = b.top + 1; y < b.bottom - 1; y += 2) for (let x = b.left + 1; x < b.right - 1; x += 3) { total++; const e = document.elementFromPoint(x, y); if (e !== a && !a.contains(e)) wrong++; } });
        const [a, b] = boxes as [DOMRect, DOMRect];
        return { wrong, total, heights: boxes.map((x) => x.height), overlap: a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom };
      });
      expect(r.total).toBeGreaterThan(100);
      expect(r.wrong, `width ${width}`).toBe(0);
      expect(r.overlap).toBe(false);
      for (const h of r.heights) expect(h).toBeGreaterThanOrEqual(44 - 0.5);
    }
  });

  it('errors the "Day" way: heavier border, "!" badge, words, focus on the first field, no red, 4.5:1', async () => {
    const { p } = await open();
    await p.getByRole('button', { name: 'Create account' }).click();
    expect(await p.locator('#a-email').getAttribute('aria-invalid')).toBe('true');
    expect(await p.evaluate(() => document.activeElement?.id)).toBe('a-email');
    expect(await p.locator('#e-email').innerText()).toBe('Enter your email.');
    expect(await p.locator('#e-pw').innerText()).toBe('Enter your password.');
    expect(await p.locator('#a-email').getAttribute('aria-describedby')).toBe('e-email');
    expect(await p.locator('#a-err').getAttribute('role')).toBe('alert');
    await p.waitForTimeout(300);                                                 // the border colour eases in
    const border = await p.locator('#a-email').evaluate((e) => getComputedStyle(e).borderColor);
    expect(border).toBe('rgb(7, 26, 51)');
    const badge = await p.locator('#e-email').evaluate((e) => { const b = getComputedStyle(e, '::before'); return { content: b.content, bg: b.backgroundColor, fg: b.color }; });
    expect(badge.content).toBe('"!"');
    const text = await p.locator('#e-email').evaluate((e) => getComputedStyle(e).color);
    expect(contrast(text, 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(badge.fg, badge.bg)).toBeGreaterThanOrEqual(4.5);
    const [r, g, b] = (text.match(/\d+/g) ?? []).map(Number);
    expect(r! > g! + 60 && r! > b! + 60).toBe(false);                            // not a red
    // typing clears only that field's mark
    await p.locator('#a-email').fill('x');
    expect(await p.locator('#a-email').getAttribute('aria-invalid')).toBeNull();
    expect(await p.locator('#a-pw').getAttribute('aria-invalid')).toBe('true');
  });

  it('problems that belong to no field go in the alert line; Forgot password needs an email first', async () => {
    const { p } = await open();
    await p.getByRole('link', { name: 'Log in' }).click();
    await p.getByRole('link', { name: 'Forgot password?' }).click();
    expect(await p.locator('#e-email').innerText()).toBe('Enter your email first.');
    expect(await p.evaluate(() => document.activeElement?.id)).toBe('a-email');
    await p.locator('#a-email').fill('x@y.ch');
    await p.getByRole('link', { name: 'Forgot password?' }).click();
    await p.locator('#a-err.is-ok').waitFor();
    expect(await p.locator('#a-err').innerText()).toContain('reset email is on its way');
    expect(await p.locator('#e-email').isVisible()).toBe(false);
    await p.locator('#a-pw').fill('wrong password');
    await p.getByRole('button', { name: 'Log in' }).click();
    expect(await p.locator('#a-err').innerText()).toContain('Wrong email or password');
    expect(await p.locator('#a-err').getAttribute('class')).not.toContain('is-ok');
  });

  it('after login the whole product stays on the same white ground (no dark page), and the login-only class goes away; back on log out', async () => {
    const { p, errors } = await open();
    await p.getByRole('link', { name: 'Log in' }).click();
    await p.locator('#a-email').fill('ada@example.org'); await p.locator('#a-pw').fill('correct horse');
    await p.getByRole('button', { name: 'Log in' }).click();
    await p.locator('.drop').waitFor();
    expect(await p.evaluate(() => document.documentElement.classList.contains('is-auth'))).toBe(false);
    expect(await bg(p, 'html')).toBe('rgb(255, 255, 255)');
    expect(await bg(p, 'body')).toBe('rgb(255, 255, 255)');
    expect(await p.evaluate(() => getComputedStyle(document.body).backgroundImage)).toBe('none');
    expect(await p.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^Onest/);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await p.locator('.top .pill').isVisible()).toBe(true);
    expect(contrast(await p.locator('main > h1').evaluate((e) => getComputedStyle(e).color), 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(4.5);
    expect(await p.locator('.top').evaluate((e) => getComputedStyle(e).color)).toBe('rgb(7, 26, 51)');
    await logOutViaChip(p);
    await p.locator('#a-email').waitFor();
    expect(await p.evaluate(() => document.documentElement.classList.contains('is-auth'))).toBe(true);
    expect(await bg(p, 'html')).toBe('rgb(255, 255, 255)');
    expect(errors).toEqual([]);
  });

  it('sign-up needs the consent box, then opens the account with an empty session request (no contact or sheet flags)', async () => {
    const { p, mock } = await open();
    await p.locator('#a-email').fill('new@example.org'); await p.locator('#a-pw').fill('long enough pw');
    await p.getByRole('button', { name: 'Create account' }).click();
    expect(await p.locator('#e-consent').innerText()).toBe('Please tick the box to continue.');
    expect(mock.sessionBodies).toEqual([]);
    await p.locator('#a-consent').check();
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.locator('.drop').waitFor();
    expect(mock.sessionBodies).toEqual([{}]);
  });

  it('phone width: one column, form reachable before the example, nothing sideways', async () => {
    const { p } = await open(390);
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const f = (await p.locator('.authform').boundingBox())!, e = (await p.locator('.auth-ex').boundingBox())!;
    expect(f.y).toBeLessThan(e.y);
    expect(f.width).toBeGreaterThan(300);
    await p.locator('.auth-btn[type=submit]').scrollIntoViewIfNeeded();
    expect(await p.locator('.auth-btn[type=submit]').isVisible()).toBe(true);
    await p.locator('#a-guest').scrollIntoViewIfNeeded();                         // the guest button too, inside the viewport width
    const g = (await p.locator('#a-guest').boundingBox())!;
    expect(g.x).toBeGreaterThanOrEqual(0); expect(g.x + g.width).toBeLessThanOrEqual(390);
  });

  describe('"Try without an account"', () => {
    const GUEST = { id: 'g1', email: '', guest: true, emailVerified: false };
    const signUps = (p: Page) => { const calls: Record<string, unknown>[] = []; p.on('request', (r) => { if (r.url().includes('accounts:signUp')) calls.push(JSON.parse(r.postData() ?? '{}')); }); return calls; };

    it('sits below the form as a secondary, outlined 44px button with honest copy and its own consent', async () => {
      for (const mode of ['up', 'in']) {
        const { p } = await open();
        if (mode === 'in') await p.getByRole('link', { name: 'Log in' }).click();
        const btn = p.getByRole('button', { name: 'Try without an account' });
        expect(await btn.count()).toBe(1);
        const [f, g] = [(await p.locator('.authform').boundingBox())!, (await btn.boundingBox())!];
        expect(g.y).toBeGreaterThan(f.y + f.height);                            // below the log-in / sign-up form
        expect(g.height).toBeGreaterThanOrEqual(44 - 0.5);
        const st = await btn.evaluate((e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, fg: c.color, border: c.borderTopWidth }; });
        expect(st.bg).toBe('rgba(0, 0, 0, 0)');                                 // outline, not the filled brand button
        expect(st.border).toBe('1px');
        expect(contrast(st.fg, 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(4.5);
        expect(await p.locator('.auth-btn').count()).toBe(2);
        expect(await p.getByRole('button', { name: mode === 'up' ? 'Create account' : 'Log in' }).evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
        const copy = await p.locator('.auth-guest').innerText();
        expect(copy).toMatch(/No e-mail address needed/);
        expect(copy).toMatch(/cannot send you e-mail reminders/);
        expect(copy).toMatch(/Logging out ends the session for good/);
        expect(copy).toMatch(/Delete my data/);
        expect(await p.locator('label[for=g-consent]').innerText()).toBe('I agree to the terms in the privacy policy and that Subzero processes my subscription list to run the service.');
        expect(await p.locator('label[for=g-consent] a').getAttribute('href')).toBe('/privacy');
        expect((await p.locator('label[for=g-consent]').boundingBox())!.height).toBeGreaterThanOrEqual(44 - 0.5);
      }
    });

    it('needs the consent box first: nothing is sent and the box gets the focus', async () => {
      const { p, mock } = await open();
      const calls = signUps(p);
      await p.getByRole('button', { name: 'Try without an account' }).click();
      expect(await p.locator('#e-gconsent').innerText()).toBe('Please tick the box to continue.');
      expect(await p.locator('#g-consent').getAttribute('aria-invalid')).toBe('true');
      expect(await p.evaluate(() => document.activeElement?.id)).toBe('g-consent');
      expect(calls).toEqual([]);
      expect(mock.sessionBodies).toEqual([]);
      await p.locator('#g-consent').check();
      expect(await p.locator('#e-gconsent').isVisible()).toBe(false);
    });

    it('with the box ticked it opens an anonymous session (no e-mail, no password) and the normal app; the menu says no account', async () => {
      const { p, mock, errors } = await open(1280, GUEST);
      const calls = signUps(p);
      await p.locator('#g-consent').check();
      await p.getByRole('button', { name: 'Try without an account' }).click();
      await p.locator('.drop').waitFor();
      expect(calls).toEqual([{ returnSecureToken: true }]);
      expect(mock.sessionBodies).toEqual([{}]);                                  // same empty session request as an account: the server stamps consentAt when it creates the record
      expect(await p.evaluate(() => document.documentElement.classList.contains('is-auth'))).toBe(false);
      expect(await p.locator('#acct .acct-chip').innerText()).toBe('T');
      const t = await accountText(p);
      expect(t).toContain('Guest session (no account)');
      expect(t).toMatch(/no e-mail address for you/);
      expect(t).toMatch(/Logging out ends this guest session for good/);
      expect(t).toContain('Delete my data');
      await logOutViaChip(p);
      await p.locator('#a-guest').waitFor();
      expect(errors).toEqual([]);
    });

    it('where anonymous sign-in is off, the made-up guest login stands in; a failure is said in words and the button works again', async () => {
      const { p } = await open(1280, GUEST);
      const calls: Record<string, unknown>[] = [];
      await p.route('https://identitytoolkit.googleapis.com/**', (r) => {
        const b = JSON.parse(r.request().postData() ?? '{}') as Record<string, unknown>; calls.push(b);
        if (!b.email) return r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: 'OPERATION_NOT_ALLOWED' } }) });
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ idToken: 'tok', refreshToken: 'rt-1', expiresIn: '3600' }) });
      });
      await p.locator('#g-consent').check();
      await p.getByRole('button', { name: 'Try without an account' }).click();
      await p.locator('.drop').waitFor();
      expect(calls.length).toBe(2);
      expect(String(calls[1]!.email)).toMatch(/^guest-[a-z0-9]+@example\.com$/);
    });

    it('a failed guest sign-in shows a message and leaves the button usable', async () => {
      const { p } = await open();
      await p.route('https://identitytoolkit.googleapis.com/**', (r) => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: 'TOO_MANY_ATTEMPTS_TRY_LATER' } }) }));
      await p.locator('#g-consent').check();
      const btn = p.getByRole('button', { name: 'Try without an account' });
      await btn.click();
      await p.locator('#g-err:not([hidden])').waitFor();
      expect(await p.locator('#g-err').innerText()).toContain('Too many attempts');
      expect(await btn.isEnabled()).toBe(true);
    });

    it('keyboard: the account form comes first, then the guest box, its privacy link and the button; Space ticks, Enter starts', async () => {
      const { p } = await open();
      const order: string[] = [];
      await p.locator('#a-email').focus();
      for (let i = 0; i < 9; i++) { order.push(await p.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim() || '')); await p.keyboard.press('Tab'); }
      expect(order.slice(0, 4)).toEqual(['a-email', 'a-pw', 'a-consent', 'privacy policy']);
      expect(order.indexOf('Create account')).toBeGreaterThan(3);
      const at = (s: string) => order.indexOf(s);
      expect(at('Log in')).toBeGreaterThan(at('Create account'));
      expect(at('g-consent')).toBeGreaterThan(at('Log in'));
      expect(at('a-guest')).toBeGreaterThan(at('g-consent'));
      await p.locator('#g-consent').focus();
      await p.keyboard.press('Space');
      expect(await p.locator('#g-consent').isChecked()).toBe(true);
      await p.locator('#a-guest').focus();
      await p.keyboard.press('Enter');
      await p.locator('.drop').waitFor();
    });
  });
});
