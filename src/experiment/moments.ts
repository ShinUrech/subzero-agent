/**
 * The feedback moments (see docs/MOMENTS.md): which event types they write, and how "already answered or skipped" is derived from a user's events.
 * public/moments.js carries the same MOMENT_EVENTS table (tests/moments-contract.test.ts keeps the two equal).
 */
import type { EventDoc, UserDoc } from './store.js';

/** Moment id -> the event types that mean "this moment was answered or skipped" (any one of them). "habits" is the card inside the results moment. */
export const MOMENT_EVENTS = {
  signup: ['m_signup'],
  guess: ['guess'],
  privacy: ['m_privacy'],
  results: ['m_results'],
  habits: ['habits'],
  cancel: ['m_cancel'],
  sample: ['m_sample'],   // why the sample statement: asked once, when the sample is first picked
  price: ['m_price', 'survey'],   // "survey" = the post-checkout price survey from before the merge
  final: ['m_final'],
  contact: ['m_contact'],   // the e-mail address at the end (Dec 2026, the test has no accounts): answered or skipped; the address itself is on the account
} as const satisfies Record<string, readonly string[]>;
export type MomentId = keyof typeof MOMENT_EVENTS;
export const MOMENT_IDS = Object.keys(MOMENT_EVENTS) as MomentId[];

/** Event types the moments add to the /api/event allow-list (guess, guess_result, habits, survey are old ones and stay). */
export const MOMENT_EVENT_TYPES = ['m_signup', 'm_privacy', 'm_results', 'sub_verdict', 'm_cancel', 'm_sample', 'm_price', 'm_final', 'm_contact'] as const;

/**
 * Moments this account has answered or skipped, from its own events. "final" is only done when answered (an {skipped:true} m_final does not count)
 * or when the account has finalAt: the final feedback can be closed without answering, and when it is mandatory, closing it is not an answer.
 */
export function doneMoments(events: readonly Pick<EventDoc, 'type' | 'props'>[], user: Pick<UserDoc, 'finalAt'>): MomentId[] {
  return MOMENT_IDS.filter((id) => {
    if (id === 'final') return typeof user.finalAt === 'number' || events.some((e) => e.type === 'm_final' && e.props.skipped !== true);
    return events.some((e) => (MOMENT_EVENTS[id] as readonly string[]).includes(e.type));
  });
}
