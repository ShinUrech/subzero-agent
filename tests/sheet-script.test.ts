/**
 * The Google Apps Script (scripts/google-sheets/Code.gs + scripts/study/metrics.cjs) run against a small fake spreadsheet,
 * so the sheet logic is tested without Google. Covers the case seen on 3 Dec 2026: the header row was deleted, a participant's
 * row moved up into row 1, and every save then added a new row.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type Cell = string | number | boolean;
class FakeSheet {
  rows: Cell[][] = [];
  constructor(public name: string) {}
  setName(n: string) { this.name = n; return this; }
  getName() { return this.name; }
  getLastRow() { let n = 0; this.rows.forEach((r, i) => { if (r.some((c) => c !== '' && c != null)) n = i + 1; }); return n; }
  getLastColumn() { return Math.max(0, ...this.rows.map((r) => { let n = 0; r.forEach((c, i) => { if (c !== '' && c != null) n = i + 1; }); return n; })); }
  getRange(r: number, c: number, nr = 1, nc = 1) {
    const sheet = this, ret: Record<string, unknown> = {};
    const cell = (i: number, j: number) => sheet.rows[r - 1 + i]?.[c - 1 + j] ?? '';
    const range: Record<string, unknown> = new Proxy(ret, { get: (o, k: string) => (k in o ? o[k] : () => range) });   // formatting calls do nothing
    Object.assign(ret, {
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => cell(i, j))),
      getValue: () => cell(0, 0),
      clear: () => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) { const row = sheet.rows[r - 1 + i]; if (row && c - 1 + j < row.length) row[c - 1 + j] = ''; } return range; },
      setValues: (v: Cell[][]) => { v.forEach((row, i) => row.forEach((x, j) => { const R = r - 1 + i, C = c - 1 + j; while (sheet.rows.length <= R) sheet.rows.push([]); while (sheet.rows[R]!.length <= C) sheet.rows[R]!.push(''); sheet.rows[R]![C] = x; })); return range; },
      createTextFinder: (t: string) => ({ matchEntireCell: () => ({ findNext: () => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (String(cell(i, j)) === t) return { getRow: () => r + i }; return null; } }) }),
    });
    return range;
  }
  getDataRange() { return this.getRange(1, 1, this.getLastRow(), this.getLastColumn()); }
  clear() { this.rows = []; return this; }
  setFrozenRows() { return this; } setFrozenColumns() { return this; } setColumnWidth() { return this; }
}
class FakeBook {
  sheets: FakeSheet[] = [];
  getSheetByName(n: string) { return this.sheets.find((s) => s.name === n) ?? null; }
  insertSheet(n: string, at?: number) { const s = new FakeSheet(n); if (at != null) this.sheets.splice(at, 0, s); else this.sheets.push(s); return s; }
}

function loadScript(book: FakeBook, cols = COLS) {
  const props = new Map<string, string>([['SECRET', 'sec']]);
  const ctx: Record<string, unknown> = {
    SpreadsheetApp: { getActiveSpreadsheet: () => book },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props.get(k) ?? null, setProperty: (k: string, v: string) => { props.set(k, v); } }) },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    ContentService: { createTextOutput: (t: string) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
    Utilities: { formatDate: () => '2026-12-03-150000', getUuid: () => 'u' },
    Session: { getScriptTimeZone: () => 'Europe/Zurich' },
    Logger: { log: () => {} },
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync('scripts/study/metrics.cjs', 'utf8') + '\n' + readFileSync('scripts/google-sheets/Code.gs', 'utf8'), ctx);
  const doPost = ctx.doPost as (e: { postData: { contents: string } }) => string;
  return (id: string, record: Record<string, Cell>, secret = 'sec') => JSON.parse(doPost({ postData: { contents: JSON.stringify({ secret, id, columns: cols, notes: cols.map((c) => 'about ' + c), record }) } })) as { ok: boolean; error?: string };
}
const COLS = ['id', 'updated_at', 'source', 'ref', 'last_step', 'nps'];
const resp = (b: FakeBook) => b.getSheetByName('responses')!;

describe('sheet script', () => {
  it('writes the header once and keeps one row per participant', () => {
    const book = new FakeBook(), post = loadScript(book);
    post('aaaaaaaa-1', { source: 'pilot', last_step: 'warmup' });
    post('aaaaaaaa-1', { last_step: 't1' });
    post('bbbbbbbb-2', { source: 'survey', nps: 9 });
    expect(resp(book).rows).toEqual([COLS, ['aaaaaaaa-1', '', 'pilot', '', 't1', ''], ['bbbbbbbb-2', '', 'survey', '', '', 9]]);
  });
  it('header row deleted and a participant row moved into row 1: sets that tab aside and starts a clean one (the 3 Dec case)', () => {
    const book = new FakeBook();
    book.insertSheet('responses').rows = [['3486282e-1', '2026-12-03T14:22:17Z', 'pilot', 'direct', 'q:contact', 7]];   // no header any more
    const post = loadScript(book);
    post('ab8791cc-1', { source: 'pilot', last_step: 'warmup' });
    post('ab8791cc-1', { last_step: 'done' });
    expect(resp(book).rows).toEqual([COLS, ['ab8791cc-1', '', 'pilot', '', 'done', '']]);
    const broken = book.getSheetByName('responses-broken-2026-12-03-150000')!;
    expect(broken.rows[0]![0]).toBe('3486282e-1');   // kept untouched for recovery
  });
  it('finds participants by the id column even when the team moved columns around', () => {
    const book = new FakeBook();
    book.insertSheet('responses').rows = [['source', 'id', 'updated_at', 'ref', 'last_step', 'nps'], ['pilot', 'cccccccc-3', '', 'dp', 'warmup', '']];
    const post = loadScript(book);
    post('cccccccc-3', { last_step: 't2' });
    expect(resp(book).rows).toEqual([['source', 'id', 'updated_at', 'ref', 'last_step', 'nps'], ['pilot', 'cccccccc-3', '', 'dp', 't2', '']]);
  });
  it('an emptied header cell does not shift the other columns', () => {
    const book = new FakeBook();
    book.insertSheet('responses').rows = [['id', 'updated_at', 'source', '', 'last_step', 'nps'], ['dddddddd-4', '', 'pilot', 'x', 'warmup', '']];
    const post = loadScript(book);
    post('dddddddd-4', { last_step: 't1', ref: 'dp' });
    const rows = resp(book).rows;
    expect(rows[0]).toEqual(['id', 'updated_at', 'source', '', 'last_step', 'nps', 'ref']);   // 'ref' re-added at the end
    expect(rows[1]).toEqual(['dddddddd-4', '', 'pilot', 'x', 't1', '', 'dp']);
  });
  it('refuses requests without the right secret and writes nothing', () => {
    const book = new FakeBook(), post = loadScript(book);
    expect(post('eeeeeeee-5', { source: 'pilot' }, 'wrong')).toEqual({ ok: false, error: 'forbidden' });
    expect(book.getSheetByName('responses')).toBeNull();
  });
  it('a new column rewrites the Codebook without wiping notes the team typed there (the 4 Dec case)', () => {
    const book = new FakeBook(), post = loadScript(book);
    post('ffffffff-6', { source: 'pilot' });
    const cb = book.getSheetByName('Codebook')!;
    cb.getRange(2, 4).setValues([['test run 1: OK']]);              // typed next to the list
    cb.getRange(40, 1, 1, 2).setValues([['run 2', 'failed on PDF']]); // typed far below it
    loadScript(book, [...COLS, 'mvp_paid'])('ffffffff-6', { mvp_paid: true });
    expect(cb.rows[0]).toEqual(['Column', 'Meaning']);
    expect(cb.rows[7]!.slice(0, 2)).toEqual(['mvp_paid', 'about mvp_paid']);
    expect(cb.rows[1]![3]).toBe('test run 1: OK');
    expect(cb.rows[39]!.slice(0, 2)).toEqual(['run 2', 'failed on PDF']);
  });
  it('rebuilding the Summary keeps notes typed below its block or from column D on', () => {
    const book = new FakeBook(), post = loadScript(book);
    post('gggggggg-7', { source: 'pilot', last_step: 'warmup' });
    const sum = book.getSheetByName('Summary')!, rows = sum.getLastRow();
    expect(rows).toBeGreaterThan(5);
    sum.getRange(1, 5).setValues([['my note']]);
    sum.getRange(rows + 5, 1).setValues([['notes from the test runs']]);
    post('hhhhhhhh-8', { source: 'survey', nps: 9 });
    expect(sum.rows[0]![0]).toMatch(/2 participants/);
    expect(sum.rows[0]![4]).toBe('my note');
    expect(sum.rows[rows + 4]![0]).toBe('notes from the test runs');
  });
});
