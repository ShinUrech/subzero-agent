/**
 * public/study-questions.json: the wording must be true about the product, and the ids must not change (they are the Sheet's columns
 * and the option values already stored).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Q = { id: string; text: string; options?: [string, string][] };
const json = JSON.parse(readFileSync('public/study-questions.json', 'utf8')) as { sections: { id: string; intro?: string; questions: Q[] }[] };
const all = json.sections.flatMap((s) => s.questions);
const q = (id: string) => all.find((x) => x.id === id)!;
const label = (id: string, opt: string) => q(id).options!.find(([v]) => v === opt)![1];

describe('study questions', () => {
  it('keeps every question id, in order, so the Sheet columns do not shift', () => {
    expect(all.map((x) => x.id)).toEqual(['occupation', 'age', 'country', 'banks', 'subs_count', 'subs_spend', 'tracking', 'unwanted_charge', 'cancel_time',
      'l_easy', 'l_understand', 'l_accurate', 'l_needs', 'l_again', 'l_cancel_important', 'l_agent_trust', 'cancel_pref', 'cancel_worry',
      'l_priv_understand', 'l_priv_trust', 'l_priv_see', 'l_keep_list', 'data_pref',
      'plan_choice', 'price_bargain', 'price_too_much', 'ads_ok', 'ad_format', 'premium_features', 'pmf', 'nps', 'open_one_thing', 'open_worry', 'email', 'followup_ok', 'launch_ok']);
    expect(q('plan_choice').options!.map(([v]) => v)).toEqual(['free_ads', 'premium_290', 'one_time', 'none']);
    expect(q('premium_features').options!.map(([v]) => v)).toEqual(['agent', 'no_ads', 'reminders', 'price_alerts', 'multi_bank', 'family', 'none']);
    // data_pref keeps its ids; "statement_raw" is new (the product's default upload is the statement as it is)
    expect(q('data_pref').options!.map(([v]) => v)).toEqual(['statement', 'statement_raw', 'bank_link', 'email', 'manual', 'none']);
  });

  it('Premium only removes ads: no "Subzero cancels for you" as a paid feature, the agent is the same for everyone', () => {
    const price = json.sections.find((s) => s.id === 'price')!;
    expect(price.intro).toBe('Subzero is free with ads. Premium removes the ads. Everything else, cancelling included, is the same for everyone.');
    expect(label('plan_choice', 'premium_290')).toBe('Premium, a monthly subscription (no ads)');
    expect(JSON.stringify(json)).not.toMatch(/cancels for you/i);
    expect(label('premium_features', 'agent')).toBe('Subzero cancels for me (same for every plan)');
  });

  it('features that do not exist are asked as hypotheticals and say so', () => {
    expect(q('premium_features').text).toMatch(/Some of these do not exist yet: we ask whether you would pay if they did/);
    for (const [id, opt] of [['premium_features', 'reminders'], ['premium_features', 'price_alerts'], ['premium_features', 'family'], ['data_pref', 'bank_link'], ['data_pref', 'email'], ['plan_choice', 'one_time']])
      expect(label(id!, opt!), `${id}.${opt}`).toMatch(/\(does not exist yet\)$/);
    // these exist: no label (several files at once, entering subscriptions by hand, no ads with Premium)
    for (const [id, opt] of [['premium_features', 'multi_bank'], ['premium_features', 'no_ads'], ['data_pref', 'manual']]) expect(label(id!, opt!)).not.toMatch(/does not exist/);
  });

  it('does not say a statement is cleaned on the device "as now" (on / that is opt-in)', () => {
    expect(JSON.stringify(json)).not.toMatch(/as now/);
    expect(label('data_pref', 'statement')).toBe('Upload a statement, with my personal details removed on my device first');
    expect(label('data_pref', 'statement_raw')).toBe('Upload a statement as it is');
  });

  it('the privacy intro is true for both ways, and the keep-list question is a hypothetical about a feature that does not exist', () => {
    const privacy = json.sections.find((x) => x.id === 'privacy')!;
    expect(privacy.intro).toMatch(/^If you ticked 'Remove my personal details on my device first', Subzero reads the statement on your device and removes your personal data before anything is sent\. Otherwise the file goes to our server as it is/);
    expect(privacy.questions.find((x) => x.id === 'l_keep_list')!.text).toMatch(/does not exist yet/);
  });
});
