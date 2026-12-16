import { createReadStream, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// SZSheet (public/sheet.js + sheet-motion.css) on tests/fixtures/sheet-harness.html. The server sends the production CSP, so an inline script or a blocked style is a console error.
let server: Server, base: string, browser: Browser;
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'";
beforeAll(async () => {
  server = createServer((rq, rs) => {
    const raw = (rq.url ?? '/').split('?')[0]!;
    const file = raw === '/__harness' ? join(process.cwd(), 'tests', 'fixtures', 'sheet-harness.html') : join(process.cwd(), 'public', raw);
    if (raw === '/favicon.ico') { rs.writeHead(204); rs.end(); return; }
    if (!raw.includes('..') && existsSync(file)) { rs.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'text/plain', 'content-security-policy': CSP }); createReadStream(file).pipe(rs); } else { rs.writeHead(404); rs.end(); }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
});
afterAll(async () => { await browser.close(); server.close(); });

let errs: string[] = [], ctxs: BrowserContext[] = [];
beforeEach(() => { errs = []; });
afterEach(async () => { await Promise.all(ctxs.map((c) => c.close())); ctxs = []; expect(errs).toEqual([]); });   // no console error, no page error, no CSP violation in any test

/** Page-side helper (an init script is not subject to the page's CSP): __open({ dismissable, label, long }) opens a sheet with a heading and three controls; __closed lists the onClose reasons. */
const INIT = `window.__closed = [];
window.__mid = async () => { const el = document.getElementById('modal'); for (let i = 0; i < 40; i++) { await new Promise(requestAnimationFrame); if (new DOMMatrixReadOnly(getComputedStyle(el).transform).m42 < el.offsetHeight - 5) return; } };
window.__open = (o) => { o = o || {};
  const c = document.createElement('div');
  c.innerHTML = '<h2>' + (o.title || 'Sheet title') + '</h2><p>Some words.</p>' + (o.long ? '<p style="height:1600px">A long page.</p>' : '') + '<div class="btns"><button id="b1" type="button">Next</button><button id="b2" type="button" class="ghost">Skip</button><a id="b3" href="#x">Log out</a></div>';
  window.__h = SZSheet.open(c, { dismissable: o.dismissable, label: o.label, onClose: function (r) { window.__closed.push(r); } });
};`;
async function harness(w: number, h: number, o: { reduced?: boolean } = {}): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: o.reduced ? 'reduce' : 'no-preference' });
  ctxs.push(ctx);
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.addInitScript(INIT);
  await p.goto(`${base}/__harness`);
  return p;
}
type Opts = { dismissable?: boolean; label?: string; long?: boolean; title?: string };
const openSheet = (p: Page, o: Opts = {}) => p.evaluate((o) => (window as any).__open(o), o);
const settled = (p: Page) => p.waitForFunction(() => !document.getElementById('modal')!.getAnimations().length);
const closedHidden = (p: Page) => p.locator('#veil').waitFor({ state: 'hidden' });
const ty = (p: Page) => p.evaluate(() => new DOMMatrixReadOnly(getComputedStyle(document.getElementById('modal')!).transform).m42);
const reasons = (p: Page) => p.evaluate(() => (window as any).__closed as string[]);
const active = (p: Page) => p.evaluate(() => document.activeElement?.id ?? document.activeElement?.tagName);
const grabBox = async (p: Page) => (await p.locator('.sz-grab').boundingBox())!;

describe('bottom sheet at 390x844', () => {
  it('is a bottom sheet with a dialog role, a name, focus inside and the page behind inert', async () => {
    const p = await harness(390, 844);
    await p.locator('#opener').focus();
    await openSheet(p); await settled(p);
    const g = await p.evaluate(() => {
      const m = document.getElementById('modal')!, r = m.getBoundingClientRect(), cs = getComputedStyle(m), by = m.getAttribute('aria-labelledby')!;
      return { role: m.getAttribute('role'), modal: m.getAttribute('aria-modal'), name: document.getElementById(by)?.textContent, left: r.left, right: r.right, bottom: r.bottom, height: r.height,
        tl: cs.borderTopLeftRadius, tr: cs.borderTopRightRadius, bl: cs.borderBottomLeftRadius, grab: getComputedStyle(m.querySelector('.sz-grab')!).display, focus: document.activeElement === m,
        inert: (document.querySelector('main') as HTMLElement).inert, lock: document.documentElement.classList.contains('sz-lock'), veil: !document.getElementById('veil')!.hidden, transform: cs.transform };
    });
    expect(g).toMatchObject({ role: 'dialog', modal: 'true', name: 'Sheet title', left: 0, right: 390, bottom: 844, tl: '6px', tr: '6px', bl: '0px', grab: 'block', focus: true, inert: true, lock: true, veil: true, transform: 'none' });
    expect(g.height).toBeLessThanOrEqual(844 * 0.92 + 1);
    await p.getByRole('dialog', { name: 'Sheet title' }).waitFor();   // the accessibility tree agrees: a named dialog
  });

  it('caps a long sheet at 92dvh and scrolls inside it', async () => {
    const p = await harness(390, 844);
    await openSheet(p, { long: true }); await settled(p);
    const g = await p.evaluate(() => { const m = document.getElementById('modal')!; return { h: m.getBoundingClientRect().height, scrolls: m.scrollHeight > m.clientHeight }; });
    expect(g.h).toBeLessThanOrEqual(844 * 0.92 + 1); expect(g.h).toBeGreaterThan(844 * 0.9); expect(g.scrolls).toBe(true);
  });

  it('springs in from below with the token curve, and the scrim fades up with its blur', async () => {
    const p = await harness(390, 844);
    const m = await p.evaluate(async () => {
      (window as any).__open({}); await (window as any).__mid();
      const el = document.getElementById('modal')!, a = el.getAnimations()[0]!, t = a.effect!.getTiming(), k = (a.effect as KeyframeEffect).getKeyframes();
      return { ty: new DOMMatrixReadOnly(getComputedStyle(el).transform).m42, h: el.offsetHeight, scrim: +getComputedStyle(el.parentElement!.querySelector('.sz-scrim')!).opacity, duration: t.duration, easing: t.easing, props: Object.keys(k[0]!).filter((x) => !['offset', 'computedOffset', 'easing', 'composite'].includes(x)).sort() };
    });
    expect(m.ty).toBeGreaterThan(0); expect(m.ty).toBeLessThan(m.h);   // mid-flight after two frames
    expect(m.scrim).toBeGreaterThan(0); expect(m.scrim).toBeLessThan(1);
    expect(m.duration).toBe(350); expect(m.easing).toMatch(/^linear\(/);   // --d-sheet and --spring
    expect(m.props).toEqual(['opacity', 'transform']);                     // nothing else is animated
    await settled(p);
    await p.evaluate(() => (window as any).__h.close());
    expect(await p.evaluate(() => document.getElementById('modal')!.getAnimations()[0]!.effect!.getTiming().duration)).toBe(250);   // --d-sheet-out
  });

  it('reads scrim and blur from the tokens', async () => {
    const p = await harness(390, 844);
    await openSheet(p); await settled(p);
    const read = () => p.evaluate(() => { const s = getComputedStyle(document.querySelector('.sz-scrim')!); return { bg: s.backgroundColor, blur: s.backdropFilter }; });
    expect(await read()).toEqual({ bg: 'rgba(7, 26, 51, 0.5)', blur: 'blur(6px)' });
    await p.evaluate(() => { document.documentElement.style.setProperty('--blur', 'none'); document.documentElement.style.setProperty('--scrim', 'rgba(1, 2, 3, 0.9)'); });   // what prefers-reduced-transparency does in tokens.css
    expect(await read()).toEqual({ bg: 'rgba(1, 2, 3, 0.9)', blur: 'none' });
  });

  it('closes by handle.close, hides the veil, gives focus back to the opener and calls onClose once', async () => {
    const p = await harness(390, 844);
    await p.locator('#opener').focus();
    await openSheet(p); await settled(p);
    await p.evaluate(() => (window as any).__h.close());
    expect(await active(p)).toBe('opener');   // focus is back as soon as closing starts, the page is live again
    expect(await p.evaluate(() => (document.querySelector('main') as HTMLElement).inert)).toBe(false);
    await closedHidden(p);
    const g = await p.evaluate(() => ({ lock: document.documentElement.classList.contains('sz-lock'), style: document.getElementById('modal')!.getAttribute('style') }));
    expect(g.lock).toBe(false); expect(g.style ?? '').toBe('');
    await p.evaluate(() => (window as any).__h.close());   // a second close does nothing
    expect(await reasons(p)).toEqual(['api']);
  });

  it('closes on Escape and on a click on the scrim, each returning focus', async () => {
    const p = await harness(390, 844);
    await p.locator('#opener').focus();
    await openSheet(p); await settled(p);
    await p.keyboard.press('Escape'); await closedHidden(p);
    expect(await active(p)).toBe('opener');
    await openSheet(p); await settled(p);
    await p.mouse.click(195, 20);   // above the sheet: the scrim
    await closedHidden(p);
    expect(await reasons(p)).toEqual(['esc', 'scrim']);
    expect(await active(p)).toBe('opener');
  });

  it('traps Tab inside the dialog in both directions', async () => {
    const p = await harness(390, 844);
    await openSheet(p); await settled(p);
    const seen: unknown[] = [];
    for (const k of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab']) { await p.keyboard.press(k); seen.push(await active(p)); }
    expect(seen).toEqual(['b1', 'b2', 'b3', 'b1', 'b3']);
  });

  it('names the dialog from the label option over the heading, and swaps content in place when opened again', async () => {
    const p = await harness(390, 844);
    await p.locator('#opener').focus();
    await openSheet(p, { label: 'Your account' }); await settled(p);
    expect(await p.locator('#modal').getAttribute('aria-label')).toBe('Your account');
    expect(await p.locator('#modal').getAttribute('aria-labelledby')).toBeNull();
    await openSheet(p, { title: 'Second step' });   // same sheet, new content: no second sheet, no new animation, the opener is kept
    const g = await p.evaluate(() => ({ grabs: document.querySelectorAll('.sz-grab').length, anims: document.getElementById('modal')!.getAnimations().length, h2: document.querySelector('#modal h2')!.textContent, by: document.getElementById('modal')!.getAttribute('aria-labelledby'), inside: !!document.activeElement?.closest('#modal') }));
    expect(g).toMatchObject({ grabs: 1, anims: 0, h2: 'Second step', by: 'modal-title', inside: true });
    expect(await reasons(p)).toEqual([]);   // swapping is not closing
    await p.keyboard.press('Escape'); await closedHidden(p);
    expect(await active(p)).toBe('opener');
  });

  it('creates #veil and #modal when the page has none', async () => {
    const p = await harness(390, 844);
    await p.evaluate(() => document.getElementById('veil')!.remove());
    await openSheet(p); await settled(p);
    expect(await p.evaluate(() => { const m = document.getElementById('modal')!; return [m.getAttribute('role'), m.parentElement!.id, m.parentElement!.className]; })).toEqual(['dialog', 'veil', 'veil sz-ready']);
  });

  it('shows no scroll lock shift: the page keeps its scroll position and width', async () => {
    const p = await harness(1440, 900);
    await p.evaluate(() => window.scrollTo(0, 500));
    const before = await p.evaluate(() => { const r = document.getElementById('marker')!.getBoundingClientRect(); return { l: r.left, w: r.width, y: scrollY }; });
    await openSheet(p); await settled(p);
    const during = await p.evaluate(() => { const r = document.getElementById('marker')!.getBoundingClientRect(); return { l: r.left, w: r.width, y: scrollY, overflow: getComputedStyle(document.documentElement).overflow }; });
    expect(during).toEqual({ l: before.l, w: before.w, y: 500, overflow: 'hidden' });
    await p.evaluate(() => (window as any).__h.close()); await closedHidden(p);
    expect(await p.evaluate(() => [scrollY, getComputedStyle(document.documentElement).overflow])).toEqual([500, 'visible']);
  });
});

describe('non-dismissable sheet (a locked dialog, e.g. while the agent runs)', () => {
  it('ignores Escape, the scrim and the handle, shows no grab pill, and still closes from its own content', async () => {
    const p = await harness(390, 844);
    await openSheet(p, { dismissable: false }); await settled(p);
    expect(await p.evaluate(() => [document.getElementById('modal')!.dataset.dismissable, getComputedStyle(document.querySelector('.sz-grab')!, '::after').display])).toEqual(['false', 'none']);
    await p.keyboard.press('Escape');
    await p.mouse.click(195, 20);
    const b = await grabBox(p);
    await p.mouse.move(195, b.y + 12); await p.mouse.down();
    for (let i = 1; i <= 8; i++) { await p.mouse.move(195, b.y + 12 + 60 * i); await p.waitForTimeout(16); }
    expect(await ty(p)).toBe(0);   // the handle does not move it
    await p.mouse.up();
    await p.waitForTimeout(500);
    expect(await p.locator('#veil').isVisible()).toBe(true);
    expect(await p.evaluate(() => (window as any).SZSheet.isOpen)).toBe(true);
    expect(await reasons(p)).toEqual([]);
    await p.evaluate(() => (window as any).__h.close());   // Log out and the like are the content's job: it can always close
    await closedHidden(p);
    expect(await reasons(p)).toEqual(['api']);
  });

  it('becomes dismissable again with setDismissable', async () => {
    const p = await harness(390, 844);
    await openSheet(p, { dismissable: false }); await settled(p);
    await p.evaluate(() => (window as any).SZSheet.setDismissable(true));
    await p.keyboard.press('Escape'); await closedHidden(p);
    expect(await reasons(p)).toEqual(['esc']);
  });
});

describe('drag to dismiss at 390x844 (pointer events)', () => {
  it('follows the pointer 1:1, snaps back when let go slowly, rubber-bands at the top edge', async () => {
    const p = await harness(390, 844);
    await openSheet(p); await settled(p);
    const b = await grabBox(p), x = 195, y = b.y + 12;
    await p.mouse.move(x, y); await p.mouse.down();
    await p.mouse.move(x, y + 10);                      // past the hysteresis: the grab engages here
    await p.mouse.move(x, y + 60);
    expect(Math.abs((await ty(p)) - 50)).toBeLessThan(0.5);   // 1:1 from where it was grabbed
    expect(await p.evaluate(() => document.getElementById('modal')!.classList.contains('sz-dragging'))).toBe(true);
    await p.waitForTimeout(150);                        // the finger paused: no momentum
    await p.mouse.up();
    await settled(p);
    expect(await ty(p)).toBe(0);
    expect(await p.locator('#veil').isVisible()).toBe(true);
    expect(await reasons(p)).toEqual([]);
    // up past the edge: resistance, never 1:1
    await p.mouse.move(x, y); await p.mouse.down();
    await p.mouse.move(x, y + 10); await p.mouse.move(x, y - 290);
    const up = await ty(p);
    expect(up).toBeLessThan(-50); expect(up).toBeGreaterThan(-120);   // 300px of pull gives about 90px
    await p.mouse.up(); await settled(p);
    expect(Math.abs(await ty(p))).toBeLessThan(0.5);
  });

  it('dismisses on a flick (momentum projected past halfway), exits the way it came and returns focus', async () => {
    const p = await harness(390, 844);
    await p.locator('#opener').focus();
    await openSheet(p); await settled(p);
    const b = await grabBox(p), x = 195, y = b.y + 12;
    await p.mouse.move(x, y); await p.mouse.down();
    for (let i = 1; i <= 6; i++) { await p.mouse.move(x, y + 40 * i); await p.waitForTimeout(16); }
    await p.mouse.up();
    expect(await active(p)).toBe('opener');
    await closedHidden(p);
    expect(await reasons(p)).toEqual(['drag']);
    expect(await p.evaluate(() => [document.getElementById('modal')!.getAttribute('style') ?? '', document.documentElement.classList.contains('sz-lock')])).toEqual(['', false]);
  });

  it('dismisses when dragged past half and let go', async () => {
    const p = await harness(390, 844);
    await openSheet(p, { long: true }); await settled(p);
    const b = await grabBox(p), x = 195, y = b.y + 12;
    await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x, y + 10);
    await p.mouse.move(x, y + 500); await p.waitForTimeout(150);   // 500 of ~776: past half, no flick
    await p.mouse.up(); await closedHidden(p);
    expect(await reasons(p)).toEqual(['drag']);
  });

  it('a grab during opening takes the sheet where it is on screen (no jump) and the opening animation stops', async () => {
    const p = await harness(390, 844);
    const g = await p.evaluate(async () => {
      const el = document.getElementById('modal')!, y = () => new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
      (window as any).__open({}); await (window as any).__mid();
      const y0 = y(), strip = el.querySelector('.sz-grab')!.getBoundingClientRect(), cy = strip.top + 12;
      const ev = (type: string, dy: number) => (el.querySelector('.sz-grab') as HTMLElement).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0, clientX: 195, clientY: cy + dy }));
      ev('pointerdown', 0); ev('pointermove', 10); ev('pointermove', 30);
      return { y0, y1: y(), anims: el.getAnimations().length, dragging: el.classList.contains('sz-dragging'), h: el.offsetHeight };
    });
    expect(g.y0).toBeGreaterThan(0); expect(g.y0).toBeLessThan(g.h);
    expect(g.anims).toBe(0); expect(g.dragging).toBe(true);
    expect(Math.abs(g.y1 - (g.y0 + 20))).toBeLessThan(0.01);   // grab at 10px of travel, then 20 more: exactly y0 + 20
    await p.evaluate(() => (document.querySelector('.sz-grab') as HTMLElement).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0 })));
    await settled(p);
    expect(await ty(p)).toBe(0);   // let go slowly: back to open
  });
});

describe('interruptible open and close', () => {
  it('a close during opening starts from the live value and ends hidden', async () => {
    const p = await harness(390, 844);
    await p.locator('#opener').focus();
    const g = await p.evaluate(async () => {
      const el = document.getElementById('modal')!, y = () => new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
      (window as any).__open({}); await (window as any).__mid();
      const a = y(); (window as any).__h.close(); const b = y();
      return { a, b, h: el.offsetHeight };
    });
    expect(g.a).toBeGreaterThan(0); expect(g.a).toBeLessThan(g.h);
    expect(Math.abs(g.a - g.b)).toBeLessThan(1);   // no jump at the reversal
    await closedHidden(p);
    expect(await reasons(p)).toEqual(['api']);
    expect(await active(p)).toBe('opener');
  });

  it('opening again during the exit brings the same sheet back, live and focused', async () => {
    const p = await harness(390, 844);
    await p.locator('#opener').focus();
    const g = await p.evaluate(async () => {
      const el = document.getElementById('modal')!, y = () => new DOMMatrixReadOnly(getComputedStyle(el).transform).m42, raf = () => new Promise((r) => requestAnimationFrame(r));
      (window as any).__open({}); await (window as any).__mid();
      (window as any).__h.close(); await raf();
      const a = y(); (window as any).__open({}); const b = y();
      return { a, b, inert: (document.querySelector('main') as HTMLElement).inert };
    });
    expect(Math.abs(g.a - g.b)).toBeLessThan(1);
    expect(g.inert).toBe(true);
    await settled(p);
    expect(await p.evaluate(() => [!document.getElementById('veil')!.hidden, (window as any).SZSheet.isOpen, new DOMMatrixReadOnly(getComputedStyle(document.getElementById('modal')!).transform).m42, !!document.activeElement?.closest('#modal')])).toEqual([true, true, 0, true]);
    expect(await reasons(p)).toEqual(['api']);   // the first close was real; the sheet then opened again
    await p.keyboard.press('Escape'); await closedHidden(p);
    expect(await active(p)).toBe('opener');      // and the opener was not lost on the way (app.js does close(); show(next) in one go)
  });
});

describe('centred card at 1440x900', () => {
  it('is a centred card of the existing width with all corners round, no handle, no drag', async () => {
    const p = await harness(1440, 900);
    await p.locator('#opener').focus();
    await openSheet(p); await settled(p);
    const g = await p.evaluate(() => {
      const m = document.getElementById('modal')!, r = m.getBoundingClientRect(), cs = getComputedStyle(m);
      return { w: r.width, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2, radii: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius], grab: getComputedStyle(m.querySelector('.sz-grab')!).display, transform: cs.transform, dragAllowedHeight: r.height };
    });
    expect(g.w).toBeLessThanOrEqual(460); expect(g.w).toBeGreaterThan(300);
    expect(Math.abs(g.cx - 720)).toBeLessThan(1); expect(Math.abs(g.cy - 450)).toBeLessThan(1);
    expect(g.radii).toEqual(['6px', '6px', '6px', '6px']);
    expect(g).toMatchObject({ grab: 'none', transform: 'none' });
    // a drag from the top of the card does nothing at this width
    await p.mouse.move(720, 450 - g.dragAllowedHeight / 2 + 12); await p.mouse.down(); await p.mouse.move(720, 800, { steps: 5 });
    expect(await ty(p)).toBe(0); await p.mouse.up();
    await p.keyboard.press('Escape'); await closedHidden(p);
    expect(await active(p)).toBe('opener');
  });

  it('scales and fades in (transform and opacity only) and out', async () => {
    const p = await harness(1440, 900);
    const m = await p.evaluate(async () => {
      (window as any).__open({});
      const el = document.getElementById('modal')!, cs = getComputedStyle(el);
      for (let i = 0; i < 40 && !(+cs.opacity > 0.01); i++) await new Promise((r) => requestAnimationFrame(r));
      return { s: new DOMMatrixReadOnly(cs.transform).a, o: +cs.opacity, y: new DOMMatrixReadOnly(cs.transform).m42 };
    });
    expect(m.s).toBeGreaterThan(0.95); expect(m.s).toBeLessThan(1); expect(m.o).toBeGreaterThan(0); expect(m.o).toBeLessThan(1); expect(m.y).toBe(0);
    await settled(p);
    await p.keyboard.press('Escape'); await closedHidden(p);
  });
});

describe('reduced motion: cross-fade only', () => {
  for (const [w, h] of [[390, 844], [1440, 900]] as const) {
    it(`never slides or scales at ${w}px, fades in the token duration`, async () => {
      const p = await harness(w, h, { reduced: true });
      const m = await p.evaluate(async () => {
        (window as any).__open({});
        const el = document.getElementById('modal')!;
        for (let i = 0; i < 40 && !(+getComputedStyle(el).opacity > 0.01); i++) await new Promise((r) => requestAnimationFrame(r));
        const a = el.getAnimations()[0]!, k = (a.effect as KeyframeEffect).getKeyframes();
        return { props: Object.keys(k[0]!).filter((x) => !['offset', 'computedOffset', 'easing', 'composite'].includes(x)), transform: getComputedStyle(el).transform, o: +getComputedStyle(el).opacity, duration: a.effect!.getTiming().duration };
      });
      expect(m.props).toEqual(['opacity']); expect(m.transform).toBe('none'); expect(m.duration).toBe(150);   // --d-sheet under reduced motion
      expect(m.o).toBeLessThan(1);
      await settled(p);
      expect(await p.evaluate(() => getComputedStyle(document.getElementById('modal')!).opacity)).toBe('1');
      await p.evaluate(() => (window as any).__h.close());
      const out = await p.evaluate(() => { const a = document.getElementById('modal')!.getAnimations()[0]!; return [Object.keys((a.effect as KeyframeEffect).getKeyframes()[0]!).includes('transform'), a.effect!.getTiming().duration]; });
      expect(out).toEqual([false, 120]);   // --d-sheet-out
      await closedHidden(p);
    });
  }
});

describe("escape hatch for tests", () => {
  it('<html data-sheet-instant> skips all motion: shown and hidden in the same task', async () => {
    const p = await harness(390, 844);
    const g = await p.evaluate(() => {
      document.documentElement.setAttribute('data-sheet-instant', '');
      (window as any).__open({});
      const shown = !document.getElementById('veil')!.hidden, anims = document.getElementById('modal')!.getAnimations().length;
      (window as any).__h.close();
      return { shown, anims, hidden: document.getElementById('veil')!.hidden };
    });
    expect(g).toEqual({ shown: true, anims: 0, hidden: true });
  });

  it('window.SZ_SHEET_INSTANT (an init script, what the suite helper sets) does the same', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); ctxs.push(ctx);
    await ctx.addInitScript('window.SZ_SHEET_INSTANT = true');
    const p = await ctx.newPage(); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await p.addInitScript(INIT); await p.goto(`${base}/__harness`);
    const g = await p.evaluate(() => { (window as any).__open({}); const shown = !document.getElementById('veil')!.hidden; (window as any).__h.close(); return [shown, document.getElementById('veil')!.hidden, (document.querySelector('main') as HTMLElement).inert]; });
    expect(g).toEqual([true, true, false]);
  });
});
