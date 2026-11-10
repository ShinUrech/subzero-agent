/**
 * Demo overlay (only used when a demo pace is set): a visible cursor dot that glides to every click with a pulse,
 * and a banner at the top of the page that says what the agent is doing. It changes nothing on the service's side.
 *
 * The in-page code is a plain STRING on purpose: tsx/esbuild rewrite functions with a helper (`__name`) that does not
 * exist inside the browser, which silently broke an earlier function-based version when run through tsx.
 */
import type { BrowserContext, Page } from 'playwright';

const OVERLAY_JS = `
(function () {
  function init() {
    if (document.getElementById('__sz_cursor') || !document.documentElement) return;
    var dot = document.createElement('div');
    dot.id = '__sz_cursor';
    var ds = dot.style;
    ds.position = 'fixed'; ds.left = '0'; ds.top = '0'; ds.width = '28px'; ds.height = '28px'; ds.borderRadius = '50%';
    ds.background = 'rgba(255,50,50,.9)'; ds.border = '3px solid #fff'; ds.boxShadow = '0 4px 16px rgba(0,0,0,.55)';
    ds.zIndex = '2147483647'; ds.pointerEvents = 'none'; ds.transform = 'translate(-120px,-120px)';
    ds.transition = 'transform .7s cubic-bezier(.2,.7,.2,1)';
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
    document.documentElement.appendChild(dot);
    addEventListener('mousemove', function (e) {
      dot.style.transform = 'translate(' + (e.clientX - 14) + 'px,' + (e.clientY - 14) + 'px)';
    }, true);
    addEventListener('mousedown', function (e) {
      var r = document.createElement('div');
      var rs = r.style;
      rs.position = 'fixed'; rs.left = (e.clientX - 30) + 'px'; rs.top = (e.clientY - 30) + 'px'; rs.width = '60px'; rs.height = '60px';
      rs.borderRadius = '50%'; rs.border = '4px solid rgba(255,50,50,.9)'; rs.zIndex = '2147483645'; rs.pointerEvents = 'none';
      rs.transform = 'scale(.3)'; rs.opacity = '1'; rs.transition = 'transform .6s ease-out, opacity .6s ease-out';
      document.documentElement.appendChild(r);
      requestAnimationFrame(function () { rs.transform = 'scale(1.6)'; rs.opacity = '0'; });
      setTimeout(function () { r.remove(); }, 700);
    }, true);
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
