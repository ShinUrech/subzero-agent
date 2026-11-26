/**
 * Where to cancel, by service. The data is ours (public/cancel-pages.json: addresses and a short hint per service, no text copied
 * from the skill's guide). The model only names the service; the link always comes from here, so it can never invent one.
 */
import pages from '../../public/cancel-pages.json' with { type: 'json' };

export interface CancelPage { name: string; match: string; url?: string; how: 'online' | 'phone' | 'in-person' | 'varies'; hint?: string }
const PAGES = pages as CancelPage[];
const COMPILED = PAGES.map((p) => ({ p, re: new RegExp(p.match, 'i') }));

export function lookupCancelPage(serviceName: string): CancelPage | null {
  return COMPILED.find(({ re }) => re.test(serviceName))?.p ?? null;
}
