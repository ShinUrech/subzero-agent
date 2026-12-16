import type { Firestore } from 'firebase-admin/firestore';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COLLECTIONS, exportData, EXPORT_USAGE, formatExport, parseExportArgs } from '../src/export-data.js';

/** In-memory stand-in: only collection().get() works; any other call throws and is recorded. */
function fakeDb(seed: Record<string, Record<string, any>>) {
  const reads: string[] = [], writes: string[] = [];
  const bad = (n: string) => () => { writes.push(n); throw new Error('write attempted: ' + n); };
  const db = {
    collection: (c: string) => ({
      get: async () => { reads.push(c); return { docs: Object.entries(seed).filter(([k]) => k.startsWith(c + '/')).map(([k, v]) => ({ id: k.slice(c.length + 1), data: () => v })) }; },
      doc: bad('doc'), add: bad('add'), where: bad('where'),
    }),
    recursiveDelete: bad('recursiveDelete'), runTransaction: bad('runTransaction'), batch: bad('batch'),
  };
  return { db: db as unknown as Firestore, reads, writes };
}
const SECRET = 'distinctive.person@example.org';
const seed = () => ({
  'users/u1': { uid: 'u1', email: SECRET, arm: 'p390' },
  'users/u2': { uid: 'u2', email: 'b@example.org' },
  'subs/u1': { rows: [{ name: 'Netflix' }] },
  'contactMessages/m1': { at: 1, message: 'hello', replyTo: SECRET },
});
const NOW = Date.UTC(2026, 11, 16);

let tmp: string, repo: string;
beforeEach(async () => { tmp = await mkdtemp(join(tmpdir(), 'export-test-')); repo = join(tmp, 'repo'); await mkdir(repo); });
afterEach(async () => { await rm(tmp, { recursive: true, force: true }); });
const opts = (outDir: string, repoRoot = repo) => ({ outDir, repoRoot, projectId: 'proj-1', now: NOW });
const mode = async (p: string) => (await stat(p)).mode & 0o777;

describe('export-data', () => {
  it('writes one jsonl per collection with correct content and counts, and creates the directory (0700, files 0600)', async () => {
    const f = fakeDb(seed()), out = join(tmp, 'out', 'nested');
    const counts = await exportData(f.db, opts(out));
    expect(counts.map((c) => c.collection)).toEqual([...COLLECTIONS]);
    expect(counts.find((c) => c.collection === 'users')!.count).toBe(2);
    expect(counts.find((c) => c.collection === 'events')!.count).toBe(0);
    const lines = (await readFile(join(out, 'users.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toEqual([{ id: 'u1', data: { uid: 'u1', email: SECRET, arm: 'p390' } }, { id: 'u2', data: { uid: 'u2', email: 'b@example.org' } }]);
    expect(await readFile(join(out, 'events.jsonl'), 'utf8')).toBe('');
    expect((await readdir(out)).sort()).toEqual([...COLLECTIONS.map((c) => `${c}.jsonl`), 'README.txt'].sort());
    for (const n of await readdir(out)) expect(await mode(join(out, n))).toBe(0o600);
    expect(await mode(out)).toBe(0o700);
    expect(f.writes).toEqual([]); expect(new Set(f.reads)).toEqual(new Set(COLLECTIONS));
  });

  it('accepts an existing empty directory', async () => {
    const out = join(tmp, 'empty'); await mkdir(out);
    await exportData(fakeDb(seed()).db, opts(out));
    expect((await readdir(out)).length).toBe(COLLECTIONS.length + 1);
  });

  it('refuses a non-empty directory, reads and writes nothing', async () => {
    const out = join(tmp, 'full'); await mkdir(out); await writeFile(join(out, 'keep.txt'), 'x');
    const f = fakeDb(seed());
    await expect(exportData(f.db, opts(out))).rejects.toThrow(/not empty/);
    expect(f.reads).toEqual([]); expect(await readdir(out)).toEqual(['keep.txt']);
  });

  it('refuses a directory inside the repo root (also via .. and via a symlink-free equal path), or one that contains it', async () => {
    const f = fakeDb(seed());
    for (const out of [join(repo, 'export'), repo, join(repo, 'a', '..', 'b'), tmp]) {
      await expect(exportData(f.db, opts(out))).rejects.toThrow(/Refusing/);
    }
    expect(f.reads).toEqual([]); expect(await readdir(repo)).toEqual([]);
  });

  it('console report has counts but none of the data values', async () => {
    const out = join(tmp, 'o'), f = fakeDb(seed());
    const report = formatExport(out, await exportData(f.db, opts(out))).join('\n');
    expect(report).toContain(`Output: ${out}`); expect(report).toContain('users: 2 documents -> users.jsonl');
    expect(report).toContain('subs: 1 document -> subs.jsonl'); expect(report).toContain('Total: 4 documents');
    expect(report).not.toContain(SECRET); expect(report).not.toContain('Netflix'); expect(report).not.toContain('hello');
  });

  it('README.txt names every collection and carries the personal-data warning', async () => {
    const out = join(tmp, 'o'); await exportData(fakeDb(seed()).db, opts(out));
    const r = await readFile(join(out, 'README.txt'), 'utf8');
    for (const c of COLLECTIONS) expect(r).toContain(`${c}.jsonl`);
    expect(r).toContain('2026-12-16'); expect(r).toContain('proj-1');
    expect(r).toContain('PERSONAL DATA'); expect(r).toMatch(/encrypted disk/); expect(r).toMatch(/shared drives or chats/);
    expect(r).toMatch(/Delete my data/); expect(r).toMatch(/removed from this export and from any backup/);
    expect(r).not.toContain(SECRET);
  });

  it('parses arguments: exactly one directory, no options', () => {
    expect(parseExportArgs(['/x'])).toEqual({ mode: 'ok', dir: '/x' });
    for (const a of [[], ['a', 'b'], ['--all'], ['/x', '--yes']]) expect(parseExportArgs(a).mode).toBe('error');
    expect(EXPORT_USAGE).toContain('export:data');
  });
});
