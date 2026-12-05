// The wipe script (scripts/wipe-experiment.mts) is never run here: this only checks that it lists every Firestore collection the product writes.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));

describe('wipe script', () => {
  it('names every Firestore collection used in src/', () => {
    const used = new Set<string>();
    for (const f of files('src')) for (const m of readFileSync(f, 'utf8').matchAll(/collection\('([A-Za-z]+)'\)/g)) used.add(m[1]!);
    const script = readFileSync('scripts/wipe-experiment.mts', 'utf8');
    const listed = new Set([...(/const COLLECTIONS = \[([^\]]*)\]/.exec(script)?.[1] ?? '').matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]));
    expect(used.size).toBeGreaterThanOrEqual(9);
    expect([...used].filter((c) => !listed.has(c))).toEqual([]);
  });
});
