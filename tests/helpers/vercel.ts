import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Cond { type: string; key: string; value?: string }
interface Rule { source: string; has?: Cond[]; missing?: Cond[]; headers: { key: string; value: string }[] }
export const RULES = (JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { headers: Rule[] }).headers;

/** The headers vercel.json sends for a request: every rule whose `source` matches the path and whose `has` / `missing` query conditions hold (the same header
    from two rules is sent twice, so a later rule can never loosen an earlier one unnoticed). `url` is a path with an optional query string. */
export function vercelHeaders(url: string): Record<string, string[]> {
  const [path = '/', query = ''] = url.split('?');
  const q = new URLSearchParams(query);
  const holds = (c: Cond) => { const v = q.get(c.key); return c.type === 'query' && v !== null && (c.value === undefined || new RegExp('^(?:' + c.value + ')$').test(v)); };
  const out: Record<string, string[]> = {};
  for (const r of RULES) {
    if (!new RegExp('^' + r.source + '$').test(path)) continue;
    if (r.has && !r.has.every(holds)) continue;
    if (r.missing && r.missing.some(holds)) continue;
    for (const x of r.headers) (out[x.key] ??= []).push(x.value);
  }
  return out;
}
