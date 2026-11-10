/**
 * Demo overlay (only used when a demo pace is set): a banner at the top of the page that says what the agent is doing.
 * It changes nothing on the service's side.
 *
 * The in-page code is a plain STRING on purpose: tsx/esbuild rewrite functions with a helper (`__name`) that does not
 * exist inside the browser, which silently broke an earlier function-based version when run through tsx.
 */
import type { BrowserContext, Page } from 'playwright';

const OVERLAY_JS = `
(function () {
  function init() {
    if (document.getElementById('__sz_banner') || !document.documentElement) return;
    var bar = document.createElement('div');
    bar.id = '__sz_banner';
    var bs = bar.style;
    bs.position = 'fixed'; bs.top = '0'; bs.left = '0'; bs.right = '0'; bs.padding = '12px 18px'; bs.textAlign = 'center';
    bs.font = '600 18px system-ui, sans-serif'; bs.color = '#fff'; bs.zIndex = '2147483646'; bs.pointerEvents = 'none';
    var text = '', tone = '';
    try { text = sessionStorage.getItem('__sz_text') || ''; tone = sessionStorage.getItem('__sz_tone') || ''; } catch (e) {}
    bar.textContent = text;
    bs.background = tone === 'warn' ? '#b45309' : '#0a64a8';
    bs.display = text ? 'block' : 'none';
    document.documentElement.appendChild(bar);
  }
  init();
  document.addEventListener('DOMContentLoaded', init);
})();
`;

export async function installDemoOverlay(context: BrowserContext): Promise<void> {
  await context.addInitScript({ content: OVERLAY_JS });
}

export async function setBanner(page: Page, text: string, tone: 'info' | 'warn' = 'info'): Promise<void> {
  const js = `(function () {
    var t = ${JSON.stringify(text)}, tn = ${JSON.stringify(tone)};
    try { sessionStorage.setItem('__sz_text', t); sessionStorage.setItem('__sz_tone', tn); } catch (e) {}
    var bar = document.getElementById('__sz_banner');
    if (bar) { bar.textContent = t; bar.style.display = 'block'; bar.style.background = tn === 'warn' ? '#b45309' : '#0a64a8'; }
  })()`;
  await page.evaluate(js).catch(() => {});
}
