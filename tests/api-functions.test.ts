import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The Vercel Hobby plan allows 12 serverless functions, and every file in api/ (any depth) is one, except files and folders starting with "_" (not routes).
// A 13th file would make the whole deploy fail, so new endpoints go into an existing function (a query parameter or a field, like the reminders rewrites into api/subs).
const MAX_FUNCTIONS = 12;
const functions = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('_') && !e.name.startsWith('.'))
  .flatMap((e) => (e.isDirectory() ? functions(join(dir, e.name)) : /\.(ts|js|mjs|cjs)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [join(dir, e.name)] : []));

describe('api/ stays within the Hobby plan', () => {
  it(`has at most ${MAX_FUNCTIONS} function files`, () => {
    const files = functions(join(process.cwd(), 'api'));
    expect(files.length, files.join('\n')).toBeLessThanOrEqual(MAX_FUNCTIONS);
  });

  it('has no events or results endpoint any more, and every function named in vercel.json exists', () => {
    const files = functions(join(process.cwd(), 'api')).map((f) => f.split('/').pop());
    expect(files.sort()).toEqual(['agent.ts', 'audit.ts', 'config.ts', 'contact.ts', 'session.ts', 'subs.ts']);
    const v = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { functions?: Record<string, unknown> };
    for (const f of Object.keys(v.functions ?? {})) expect(existsSync(join(process.cwd(), f)), f).toBe(true);
  });
});
