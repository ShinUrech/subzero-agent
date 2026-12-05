/**
 * Where to cancel, by service. The data is ours (public/cancel-pages.json: addresses and a short hint per service, no text copied
 * from the skill's guide). The model only names the service; the link always comes from here, so it can never invent one.
 */
import pages from '../../public/cancel-pages.json' with { type: 'json' };

/**
 * match: a case-insensitive pattern over whole words (\b...\b) and known aliases, so "Pineapple" is not Apple and "Rhaetian Railway" is not Railway.
 * url: the service's own cancel or account page (online services only; the agent starts there). helpUrl: an official help page about cancelling.
 * steps: the service's own steps (from its help page), shown in the checklist instead of the general ones.
 */
export interface CancelPage { name: string; match: string; url?: string; helpUrl?: string; how: 'online' | 'phone' | 'in-person' | 'varies'; hint?: string; steps?: string[] }
const PAGES = pages as CancelPage[];
const COMPILED = PAGES.map((p) => ({ p, re: new RegExp(p.match, 'i') }));

export function lookupCancelPage(serviceName: string): CancelPage | null {
  return COMPILED.find(({ re }) => re.test(serviceName))?.p ?? null;
}
