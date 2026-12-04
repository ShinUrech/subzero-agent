import { chromium } from 'playwright';
import { expect } from 'vitest';

/**
 * The page tests (*-ui.test.ts) wait for elements with Playwright's default 30 s. On a busy laptop or CI runner a page can need longer to become
 * interactive, and the suite failed at random on an element that appeared a few seconds later. These tests get 50 s (vitest's own limit is 90 s).
 * The agent tests keep the defaults: some of them expect a wait to fail.
 */
const launch = chromium.launch.bind(chromium);
chromium.launch = (async (...args: Parameters<typeof launch>) => {
  const browser = await launch(...args);
  if (!/-ui\.test\.ts$/.test(expect.getState().testPath ?? '')) return browser;
  const newContext = browser.newContext.bind(browser);
  // The bottom sheet (public/sheet.js) animates. The other page tests check #veil right after a click, so they get it instant (window.SZ_SHEET_INSTANT, which skips all
  // motion and hides synchronously) and reduced motion by default. The two sheet test files want the real motion and set their own contexts.
  const realMotion = /sheet(-integration)?-ui\.test\.ts$/.test(expect.getState().testPath ?? '');
  browser.newContext = (async (...a: Parameters<typeof newContext>) => {
    const c = await newContext(...(realMotion ? a : [{ reducedMotion: 'reduce', ...(a[0] ?? {}) }, ...a.slice(1)] as unknown as typeof a));
    c.setDefaultTimeout(50_000);
    if (!realMotion) await c.addInitScript('window.SZ_SHEET_INSTANT = true');
    return c;
  }) as typeof browser.newContext;
  return browser;
}) as typeof chromium.launch;
