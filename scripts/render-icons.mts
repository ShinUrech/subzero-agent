/**
 * Renders the app icons (public/icons/*.png) from their SVG sources with Playwright's Chrome, so the PNGs are always the SVGs. Run after changing an SVG:
 *   node --import tsx scripts/render-icons.mts
 * Output: icon-192.png and icon-512.png (manifest, purpose "any"; transparent corners), icon-maskable-512.png (manifest, purpose "maskable"),
 * apple-touch-icon.png (180x180, iPhone/iPad Home Screen), favicon-32.png (browser tab).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const dir = join(process.cwd(), 'public', 'icons');
const jobs: [svg: string, png: string, size: number][] = [
  ['icon.svg', 'icon-192.png', 192],
  ['icon.svg', 'icon-512.png', 512],
  ['icon.svg', 'favicon-32.png', 32],
  ['icon-maskable.svg', 'icon-maskable-512.png', 512],
  ['apple-touch-icon.svg', 'apple-touch-icon.png', 180],
];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
for (const [svg, png, size] of jobs) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  const src = readFileSync(join(dir, svg), 'utf8').replace('<svg ', `<svg width="${size}" height="${size}" `);
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${src}</body></html>`);
  await page.locator('svg').screenshot({ path: join(dir, png), omitBackground: true });
  await page.close();
  console.log(`${png} ${size}x${size}`);
}
await browser.close();
