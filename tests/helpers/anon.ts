/**
 * Test helpers for the statement upload paths (public/app.js): by default a statement is sent as it is ("raw"); only with the box "Remove my personal details
 * on my device first" ticked does it go through the on-device anonymizer (window.SZAnon) and the review screen ("clean").
 */
import type { Page } from 'playwright';

/** Records every call to window.SZAnon (the anonymizer) in window.__anonCalls. Install BEFORE the page loads. */
export async function spyAnon(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __anonCalls: string[]; SZAnon?: Record<string, unknown> };
    w.__anonCalls = [];
    let real: Record<string, unknown> | undefined;
    Object.defineProperty(window, 'SZAnon', {
      configurable: true,
      get: () => real,
      set: (api: Record<string, unknown>) => {
        real = Object.fromEntries(Object.entries(api).map(([k, f]) => [k, typeof f === 'function' ? (...a: unknown[]) => { w.__anonCalls.push(k); return (f as (...x: unknown[]) => unknown)(...a); } : f]));
      },
    });
  });
}
const HEX = 'if(!Uint8Array.prototype.toHex)Uint8Array.prototype.toHex=function(){return Array.from(this,(b)=>b.toString(16).padStart(2,"0")).join("")};\n'
  // pdf.js draws pages (scans, for text recognition) with Map/WeakMap.prototype.getOrInsertComputed, also missing in older Chrome builds
  + 'for(const C of [Map,WeakMap])if(!C.prototype.getOrInsertComputed){C.prototype.getOrInsertComputed=function(k,f){if(!this.has(k))this.set(k,f(k));return this.get(k)};C.prototype.getOrInsert=function(k,v){if(!this.has(k))this.set(k,v);return this.get(k)}}\n';
/** The bundled pdf.js calls Uint8Array.prototype.toHex (and Map.prototype.getOrInsertComputed), which older Chrome builds lack (test browser only; it also runs in a worker, where an init script does not reach): prepend a stand-in to both files. */
export async function polyfillPdfjs(page: Page) {
  await page.route('**/vendor/pdfjs-*/*.mjs', async (route) => { const r = await route.fetch(); await route.fulfill({ response: r, body: HEX + (await r.text()), headers: { ...r.headers(), 'content-type': 'text/javascript' } }); });
}
/** The names of the SZAnon functions called so far. */
export const anonCalls = (page: Page) => page.evaluate(() => (window as unknown as { __anonCalls: string[] }).__anonCalls);

/** A one-page text PDF with one line per entry ([x, y, text] pieces), enough for pdf.js to read the text back. */
export function textPdf(lines: [number, string][][]): Buffer {
  const content = lines.map((pieces, i) => pieces.map(([x, t]) => `BT /F1 10 Tf ${x} ${760 - i * 16} Td (${t.replace(/[()\\]/g, '\\$&')}) Tj ET`).join('\n')).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n'; const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}
