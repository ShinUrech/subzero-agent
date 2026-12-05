/**
 * Statement files that are not CSV, turned into CSV on the device (public/statement-formats.js): Excel (.xlsx), ISO 20022 camt XML, and the rows of a
 * PDF (or OCR words) with descriptions that wrap onto the next line. The CSV they produce is then read by the server's own filter (src/audit.ts),
 * so each test also checks that the server finds the subscriptions in it. All data is invented.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { minimizeCsv } from '../src/audit.js';
import { camt053, ntry, sixEntries, workbook, zip } from './helpers/statement-files.js';

type Item = { str: string; x: number; y: number; w: number; h?: number; page: number };
interface Formats {
  xlsxRows(b: Uint8Array): Promise<string[][]>;
  xlsxToCsv(b: Uint8Array): Promise<string>;
  camtRows(xml: string): string[][];
  camtToCsv(xml: string): string;
  itemsCsv(items: Item[], opts?: { yDown?: boolean }): string | null;
  groupLines(items: Item[], opts?: { yDown?: boolean }): { text: string; row?: unknown }[];
  mergeWrapped(lines: unknown[]): { date: string; description: string; amount: string }[];
  serialDate(n: number, date1904?: boolean): string;
  isXlsx(f: { name?: string; type?: string }): boolean;
  isXml(f: { name?: string; type?: string }): boolean;
}
let F: Formats;
// @ts-expect-error plain browser script, no types: it sets globalThis.SZFormats
beforeAll(async () => { await import('../public/statement-formats.js'); F = (globalThis as unknown as { SZFormats: Formats }).SZFormats; });

describe('Excel (.xlsx)', () => {
  it('reads the first tab with shared, rich and inline strings, numbers and date serials (custom and built-in date formats)', async () => {
    const rows = await F.xlsxRows(workbook());
    expect(rows[0]).toEqual(['Kontoauszug Juni bis August']);
    expect(rows[1]).toEqual([]);                                       // an empty row stays empty
    expect(rows[2]).toEqual(['Buchungsdatum', 'Text', 'Belastung', 'Gutschrift']);   // "Te" + "xt" runs, without the phonetic guide
    expect(rows[3]).toEqual(['2026-06-05', 'NETFLIX.COM', '15.90']);   // a currency format is a number, not a date
    expect(rows[4]).toEqual(['2026-06-09', 'SPOTIFY & Co', '12.95']);
    expect(rows[5]).toEqual(['2026-06-25', 'LOHN ACME AG', '', '5400']);   // built-in format 14 is a date
  });
  it('honours the 1904 date system of old Mac workbooks', async () => {
    expect((await F.xlsxRows(workbook({ date1904: true })))[3]![0]).toBe('2026-06-05');
    expect(F.serialDate(1)).toBe('1900-01-01');
    expect(F.serialDate(61)).toBe('1900-03-01');                        // after Excel's 29 February 1900
  });
  it('the CSV it gives is read by the server: dates, descriptions and the debit column', async () => {
    const csv = await F.xlsxToCsv(workbook());
    expect(csv.split('\n')[2]).toBe('Buchungsdatum,Text,Belastung,Gutschrift');
    const out = minimizeCsv(csv);
    expect(out.split('\n')[0]).toBe('Buchungsdatum,Text,Belastung');
    expect(out).toContain('2026-08-05,NETFLIX.COM,15.90');
    expect(out).toContain('SPOTIFY & Co');
    expect(out).not.toMatch(/LOHN|5400/);
  });
  it('refuses old .xls files and other files with a message that says what to do', async () => {
    await expect(F.xlsxRows(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]))).rejects.toThrow(/\.xls\).*save it as \.xlsx or CSV/i);
    await expect(F.xlsxRows(new TextEncoder().encode('Date,Description\n'))).rejects.toThrow(/not an \.xlsx file/);
    expect(F.isXlsx({ name: 'Umsaetze.XLSX' })).toBe(true);
    expect(F.isXlsx({ name: 'x.bin', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })).toBe(true);
    expect(F.isXml({ name: 'camt053.xml' })).toBe(true);
  });
});

describe('ISO 20022 camt XML', () => {
  it('one row per booking: the other party, the remittance text and the bank text; debit and credit in their own columns', () => {
    const rows = F.camtRows(camt053(sixEntries));
    expect(rows[0]).toEqual(['Date', 'Description', 'Debit', 'Credit', 'Currency']);
    expect(rows[1]).toEqual(['2026-06-05', 'Netflix International B.V. Netflix Abo', '15.90', '', 'CHF']);
    expect(rows[2]).toEqual(['2026-06-09', 'Einkauf Debitkarte SPOTIFY P3A91C2 Stockholm', '12.95', '', 'CHF']);
    expect(rows[3]).toEqual(['2026-06-25', 'ACME AG Lohn', '', '5400.00', 'CHF']);
    expect(rows).toHaveLength(10);
  });
  it('the owner, the account and the balance are not in any row; namespace prefixes are read too', () => {
    for (const xml of [camt053(sixEntries), camt053(sixEntries, 'ns2:')]) {
      const csv = F.camtToCsv(xml);
      expect(csv).not.toMatch(/Laura|Meier|Bahnhof|CH93|9876/);
      expect(csv.split('\n')).toHaveLength(10);
    }
  });
  it('skips pending and information-only entries; a collective booking with own amounts gives one row per transaction', () => {
    const batch = ntry({ amt: '28.85', ind: 'DBIT', date: '2026-09-01', txs: `
      <TxDtls><Amt Ccy="CHF">15.90</Amt><RltdPties><Cdtr><Nm>NETFLIX</Nm></Cdtr></RltdPties></TxDtls>
      <TxDtls><AmtDtls><InstdAmt><Amt Ccy="EUR">13.00</Amt></InstdAmt><TxAmt><Amt Ccy="CHF">12.95</Amt></TxAmt></AmtDtls><RltdPties><Cdtr><Nm>SPOTIFY</Nm></Cdtr></RltdPties></TxDtls>` });
    const rows = F.camtRows(camt053(batch + ntry({ amt: '99.00', ind: 'DBIT', date: '2026-09-02', sts: 'PDNG', party: 'PENDING SHOP' }) + ntry({ amt: '9.00', ind: 'DBIT', date: '2026-09-03', sts: '<Cd>INFO</Cd>', party: 'INFO SHOP' })));
    expect(rows.slice(1)).toEqual([['2026-09-01', 'NETFLIX', '15.90', '', 'CHF'], ['2026-09-01', 'SPOTIFY', '12.95', '', 'CHF']]);
  });
  it('a camt.054 and a camt.052 are statements too; other XML is refused', () => {
    const doc = (root: string) => camt053(sixEntries).replace(/BkToCstmrStmt/g, root);
    expect(F.camtRows(doc('BkToCstmrDbtCdtNtfctn'))).toHaveLength(10);
    expect(F.camtRows(doc('BkToCstmrAcctRpt'))).toHaveLength(10);
    expect(() => F.camtRows('<?xml version="1.0"?><Document><CstmrCdtTrfInitn/></Document>')).toThrow(/not a bank statement in the ISO 20022 format/);
    expect(() => F.camtRows(camt053(''))).toThrow(/no booked transactions/);
  });
  it('the server reads the CSV by its Debit and Credit columns (no question about the sign)', () => {
    const out = minimizeCsv(F.camtToCsv(camt053(sixEntries)));
    expect(out.split('\n')[0]).toBe('Date,Description,Debit');
    expect(out.split('\n').filter((l) => /Netflix/.test(l))).toHaveLength(3);
    expect(out.split('\n').filter((l) => /SPOTIFY/.test(l))).toHaveLength(3);
    expect(out).not.toMatch(/ACME|5400/);
  });
});

// ---------------------------------------------------------------- PDF rows and wrapped lines
/** One PDF line: [x, text] pieces at height y (PDF coordinates: y grows upwards), 10 pt text. */
const line = (y: number, pieces: [number, string][], page = 1): Item[] => pieces.map(([x, str]) => ({ str, x, y, w: str.length * 5, h: 10, page }));
describe('PDF rows: descriptions that wrap onto the next line', () => {
  it('joins the wrapped lines to the transaction above, and stops at the next date, an amount, a footer or a gap', () => {
    const items = [
      ...line(800, [[40, 'Kontoauszug Laura Meier'], [400, 'Seite 1']]),
      ...line(760, [[40, 'Datum'], [110, 'Text'], [400, 'Belastung'], [470, 'Gutschrift'], [540, 'Saldo']]),
      ...line(740, [[40, '05.06.2026'], [110, 'Einkauf Debitkarte'], [400, '15.90'], [540, '1200.00']]),
      ...line(728, [[110, 'NETFLIX.COM Los Gatos']]),
      ...line(716, [[110, 'Kartennummer XXXX 1234']]),
      ...line(704, [[40, '09.06.2026'], [110, 'Lastschrift'], [400, '12.95'], [540, '1187.05']]),
      ...line(692, [[110, 'SPOTIFY AB']]),
      ...line(680, [[110, 'Zinsabschluss'], [400, '0.10'], [540, '1186.95']]),   // an amount, no date: not a description
      ...line(668, [[40, '25.06.2026'], [110, 'Gutschrift ACME AG'], [470, '5400.00'], [540, '6586.95']]),
      ...line(656, [[40, 'Total'], [110, 'Umsätze Juni']]),                        // starts left of the description column
      ...line(600, [[110, 'far below, not a continuation']]),                       // a gap of several lines
      ...line(780, [[40, '01.07.2026'], [110, 'Abo']], 2).map((i) => ({ ...i, str: i.str })),
      ...line(780, [[400, '15.90']], 2),
      ...line(768, [[110, 'NETFLIX.COM']], 2),
    ];
    const csv = F.itemsCsv(items)!;
    expect(csv.split('\n')).toEqual([
      'Date,Description,Amount',
      '05.06.2026,Einkauf Debitkarte NETFLIX.COM Los Gatos Kartennummer XXXX 1234,-15.90',
      '09.06.2026,Lastschrift SPOTIFY AB,-12.95',
      '25.06.2026,Gutschrift ACME AG,+5400.00',
      '01.07.2026,Abo NETFLIX.COM,-15.90',
    ]);
  });
  it('mergeWrapped on its own: a footer line and a line starting left of the description are not joined', () => {
    const tx = (y: number, description: string) => ({ page: 1, y, h: 10, x: 40, text: '01.06.2026 ' + description + ' 1.00', row: { date: '01.06.2026', description, amount: '1.00', descX: 110 } });
    const plain = (y: number, x: number, text: string, page = 1) => ({ page, y, h: 10, x, text });
    const rows = F.mergeWrapped([tx(700, 'A'), plain(688, 110, 'a2'), plain(676, 110, 'a3'), tx(664, 'B'), plain(652, 110, 'Seite 1 von 2'), tx(640, 'C'), plain(628, 60, 'left'), tx(616, 'D'), plain(604, 112, 'd2'), plain(800, 110, 'next page', 2)]);
    expect(rows.map((r) => r.description)).toEqual(['A a2 a3', 'B', 'C', 'D d2']);
  });
  it('a date and its description printed as one text item: the description column starts after the date', () => {
    const items = [...line(740, [[40, '05.06.2026 NETFLIX.COM'], [400, '-15.90']]), ...line(728, [[100, 'Los Gatos CA']]), ...line(716, [[40, 'Page 1']])];
    expect(F.itemsCsv(items)!.split('\n')[1]).toBe('05.06.2026,NETFLIX.COM Los Gatos CA,-15.90');
  });
  it('OCR words (y grows downwards, pixel sizes): the same rows', () => {
    const ocr = (y: number, words: [number, string][]): Item[] => words.map(([x, str]) => ({ str, x, y: y + (str.length % 3), w: str.length * 18, h: 30, page: 1 }));
    const items = [
      ...ocr(400, [[80, '05.06.2026'], [300, 'NETFLIX.COM'], [1100, '-15.90']]),
      ...ocr(440, [[300, 'Los'], [370, 'Gatos']]),
      ...ocr(480, [[80, '09.06.2026'], [300, 'SPOTIFY'], [1100, '-12.95']]),
    ];
    expect(F.itemsCsv(items, { yDown: true })!.split('\n')).toEqual(['Date,Description,Amount', '05.06.2026,NETFLIX.COM Los Gatos,-15.90', '09.06.2026,SPOTIFY,-12.95']);
    expect(F.itemsCsv(ocr(400, [[80, 'no'], [300, 'transactions']]), { yDown: true })).toBeNull();
  });
});

describe('camt on the opt-in path: the owner found by the redactor (isoOwner) is replaced in the rows too', () => {
  it('a payment that names the owner gets [NAME]; the merchant stays', async () => {
    // @ts-expect-error plain browser script, no types: it sets globalThis.SZRedact
    await import('../public/redactor.js');
    const R = (globalThis as unknown as { SZRedact: { isoOwner(x: string): { found: { type: string; value: string }[] }; redact(i: { text: string; kind: string; extra: unknown[] }): { text: string; counts: Record<string, number> } } }).SZRedact;
    const xml = camt053(sixEntries + ntry({ amt: '200.00', ind: 'DBIT', date: '2026-08-30', party: 'Sparkonto', ustrd: 'Uebertrag Laura Meier' }));
    const owner = R.isoOwner(xml).found;
    expect(owner).toEqual([{ type: 'name', value: 'Laura Meier' }]);
    const out = R.redact({ text: F.camtToCsv(xml), kind: 'csv', extra: owner });
    expect(out.text).toContain('Uebertrag [NAME]');
    expect(out.text).toContain('Netflix International B.V.');
    expect(out.counts.name).toBe(1);
  });
});

describe('hostile files stay small and fast', () => {
  const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const book = (sheetXml: string, extra: [string, string][] = []) => zip([
    ['xl/workbook.xml', `<workbook ${NS}><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', sheetXml], ...extra,
  ]);
  const TOO_BIG = /too large to read here/;
  it('a zip bomb (a few KB that inflate to far more than 30 MB) is refused while inflating', async () => {
    const t0 = Date.now();
    await expect(F.xlsxRows(book(' '.repeat(80 * 1024 * 1024)))).rejects.toThrow(TOO_BIG);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it('a row number in the billions, a column far to the right and too many cells are refused (no giant arrays)', async () => {
    await expect(F.xlsxRows(book(`<worksheet ${NS}><sheetData><row r="4000000000"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`))).rejects.toThrow(TOO_BIG);
    await expect(F.xlsxRows(book(`<worksheet ${NS}><sheetData><row r="1"><c r="ZZZ1"><v>1</v></c></row></sheetData></worksheet>`))).rejects.toThrow(TOO_BIG);
    const wide = '<row r="1">' + Array.from({ length: 150 }, (_, i) => `<c r="${colName(i)}1"><v>1</v></c>`).join('') + '</row>';
    expect((await F.xlsxRows(book(`<worksheet ${NS}><sheetData>${wide}</sheetData></worksheet>`)))[0]).toHaveLength(150);   // a normal wide sheet still works
  });
  it('thousands of unclosed tags do not make the XML readers quadratic', async () => {
    const t0 = Date.now();
    await expect(F.xlsxRows(book(`<worksheet ${NS}><sheetData>` + '<row r="1"><c r="A1">'.repeat(60000)))).resolves.toBeDefined();
    expect(() => F.camtRows('<Document><BkToCstmrStmt>' + '<Ntry><Amt Ccy="CHF">1'.repeat(60000))).toThrow(/no booked transactions/);
    expect(() => F.camtRows('<Document><BkToCstmrStmt>' + '<Ntry><Sts><!--'.repeat(60000))).toThrow(/no booked transactions/);
    expect(() => F.camtRows('<Document><BkToCstmrStmt>' + '<<<<<<<<'.repeat(60000) + '<Ntry>'.repeat(30000))).toThrow(/no booked transactions/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it('a camt file with more than 100000 entries is refused', () => {
    expect(() => F.camtRows('<Document><BkToCstmrStmt>' + '<Ntry></Ntry>'.repeat(100001) + '</BkToCstmrStmt></Document>')).toThrow(TOO_BIG);
  });
  function colName(i: number) { return (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26)); }
});
