/**
 * The final feedback becomes mandatory from the date in the env var FINAL_SURVEY_FORCE_FROM.
 * Accepted: a date "2026-12-10" (= the start of that day in Europe/Zurich), or a date and time "2026-12-10T08:30" / "2026-12-10T08:30:00" (Zurich time),
 * or with an explicit offset: "2026-12-10T08:30:00Z", "2026-12-10T08:30:00+01:00". Unset, empty or invalid = never forced.
 * Pure functions, no clock of their own: the caller passes `now`.
 */
import type { Env } from './handlers.js';

const ZONE = 'Europe/Zurich';
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** Offset of Europe/Zurich from UTC at an instant, in ms (+1h or +2h). */
const zurichOffset = (at: number): number => {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, timeZoneName: 'longOffset' }).formatToParts(new Date(at)).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/.exec(name);
  return m && m[1] ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) * 60_000 : 0;
};

/** The instant (ms since 1970) the final feedback becomes mandatory, or null when unset or invalid. */
export function parseForceFrom(value: string | undefined | null): number | null {
  const m = DATE.exec((value ?? '').trim());
  if (!m) return null;
  const [y, mo, d, hh = 0, mi = 0, ss = 0] = [m[1], m[2], m[3], m[4], m[5], m[6]].map((x) => (x == null ? undefined : Number(x))) as number[];
  if (y! < 2000) return null;                        // a typo like 0026-12-10 must not mean 1926
  const wall = Date.UTC(y!, mo! - 1, d!, hh, mi, ss);
  const back = new Date(wall);
  if (mo! < 1 || mo! > 12 || back.getUTCMonth() !== mo! - 1 || back.getUTCDate() !== d || hh > 23 || mi > 59 || ss > 59) return null;   // 31 Feb, hour 25 ...
  const zone = m[7];
  if (zone) {
    if (zone === 'Z') return wall;
    const sign = zone[0] === '-' ? -1 : 1, digits = zone.slice(1).replace(':', ''), oh = Number(digits.slice(0, 2)), om = Number(digits.slice(2));
    if (oh > 14 || om > 59) return null;                  // no such UTC offset
    return wall - sign * (oh * 60 + om) * 60_000;
  }
  const first = wall - zurichOffset(wall);               // wall-clock time in Zurich: the offset is looked up at the instant itself
  return wall - zurichOffset(first);
}

/** Mandatory now? Only when a valid date is set, it has passed, and the account has not answered yet. */
export const isFinalRequired = (forceFromMs: number | null, now: number, answered: boolean): boolean => forceFromMs != null && now >= forceFromMs && !answered;

export interface FinalSurveyConfig { forceFromMs: number | null }
/** The config read from the environment (FINAL_SURVEY_FORCE_FROM). */
export default function finalSurveyConfig(env: Env): FinalSurveyConfig { return { forceFromMs: parseForceFrom(env.FINAL_SURVEY_FORCE_FROM) }; }
