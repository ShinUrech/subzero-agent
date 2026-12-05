/**
 * Study numbers, computed the same way in two places:
 *  - the Google Sheet's "Summary" tab (paste this file into the Apps Script project as Metrics.gs; see docs/STUDY.md),
 *  - the local results page (scripts/dev.mts -> /study-results).
 * Input: one object per participant (the sheet's rows). Output: sections of [label, value, detail] rows.
 * Rows: source = mvp (the product, one row per account: the study since Dec 2026), pilot (the 10-minute test, no longer developed) and survey
 * (questions only). Where both measure the same thing (own statement, detection, cancelling, ease, the questionnaire) they are counted together.
 * The thresholds are the ones written down in docs/STUDY.md BEFORE the first participant. Do not change them after looking.
 * Plain ASCII on purpose (Apps Script and copy-paste through the clipboard mangle other characters): special characters are \u escapes.
 */
var STUDY_THRESHOLDS = {
  minN: 15,                 // below this, every verdict is "too few answers"
  ownSuccess: 0.5, ownFail: 0.25,   // H1: share who run Subzero on their own statement
  readOk: 0.8,              // H2: own files Subzero can read
  precision: 0.8, recall: 0.7,      // H3: detection quality on real statements
  agentShare: 0.5,          // H4: share who pick "cancel it for me"
  seq: 5.5,                 // usability benchmark (Single Ease Question, 1-7)
  pmf: 0.4,                 // Sean Ellis: share "very disappointed"
};
var PRICE_GROUPS = [2.9, 3.9, 5.9];   // the product's three price groups (src/experiment/plans.ts), one per account

function studyMetrics(rows) {
  var T = STUDY_THRESHOLDS;
  var num = function (v) { var n = typeof v === 'number' ? v : Number(v); return v === '' || v == null || !isFinite(n) ? null : n; };
  var yes = function (v) { return v === true || v === 'TRUE' || v === 'true'; };
  var pct = function (x) { return x == null ? '\u2013' : Math.round(x * 100) + '%'; };
  var wilson = function (k, n) {
    if (!n) return { p: null, lo: null, hi: null };
    var z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return { p: p, lo: Math.max(0, (c - m) / d), hi: Math.min(1, (c + m) / d) };
  };
  var share = function (k, n) { var w = wilson(k, n); return n ? pct(w.p) + ' (' + k + '/' + n + ', range ' + pct(w.lo) + '\u2013' + pct(w.hi) + ')' : '\u2013'; };
  var mean = function (xs) { xs = xs.filter(function (x) { return x != null; }); return xs.length ? xs.reduce(function (a, b) { return a + b; }, 0) / xs.length : null; };
  var median = function (xs) { xs = xs.filter(function (x) { return x != null; }).sort(function (a, b) { return a - b; }); return xs.length ? (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : null; };
  var f1 = function (x) { return x == null ? '\u2013' : (Math.round(x * 10) / 10).toFixed(1); };
  var f2 = function (x) { return x == null ? '\u2013' : (Math.round(x * 100) / 100).toFixed(2); };
  var usd = function (x) { return x == null ? '\u2013' : 'US$ ' + (Math.round(x * 1000) / 1000).toFixed(3); };
  var tally = function (list, key) {
    var c = {};
    list.forEach(function (r) { String(r[key] == null ? '' : r[key]).split(', ').filter(Boolean).forEach(function (v) { c[v] = (c[v] || 0) + 1; }); });
    return Object.keys(c).sort(function (a, b) { return c[b] - c[a]; }).map(function (k) { return k + ' ' + c[k]; }).join(', ') || '\u2013';
  };
  var verdict = function (n, ok, bad) { return n < T.minN ? 'INCONCLUSIVE (only ' + n + ', need ' + T.minN + ')' : ok ? 'SUCCESS' : bad ? 'FAILURE' : 'INCONCLUSIVE'; };
  // t1_redacted is "name 2, iban 1" (counts per kind): how many statements had each kind removed, e.g. "name 3, iban 2"
  var removedKinds = function (list) {
    var c = {};
    list.forEach(function (r) { String(r.t1_redacted || '').split(', ').forEach(function (part) { var k = part.replace(/\s+\d+$/, '').trim(); if (k) c[k] = (c[k] || 0) + 1; }); });
    return Object.keys(c).sort(function (a, b) { return c[b] - c[a] || (a < b ? -1 : 1); }).map(function (k) { return k + ' ' + c[k]; }).join(', ') || '\u2013';
  };
  var STEPS = ['intro', 'warmup', 't1', 't1q', 't2', 't3'];
  var reached = function (r, step) { var s = String(r.last_step || ''); return s.indexOf('q:') === 0 || s === 'done' || STEPS.indexOf(s) >= STEPS.indexOf(step); };
  var sum = function (list, k) { return list.reduce(function (a, r) { return a + (num(r[k]) || 0); }, 0); };

  // Test runs (the team's /testing page marks the account ref = testing) are left out of every number below; only their count is shown.
  var testRuns = rows.filter(function (r) { return r.ref === 'testing'; }).length;
  rows = rows.filter(function (r) { return r.ref !== 'testing'; });
  var pilot = rows.filter(function (r) { return r.source === 'pilot'; });
  var survey = rows.filter(function (r) { return r.source === 'survey'; });
  var prod = rows.filter(function (r) { return r.source === 'mvp'; });
  var all = rows.filter(function (r) { return r.source === 'pilot' || r.source === 'survey' || r.source === 'mvp'; });
  // Who could use their own statement: pilot testers who reached task 1, and every product account (each one lands on the upload page).
  var t1 = pilot.filter(function (r) { return reached(r, 't1'); }).concat(prod);
  // Used their own statement: the pilot only through its privacy screen; the product shows that screen only on the opt-in way, so there it means
  // "their own statement was read".
  // (product: an own statement was read; for reads from before Dec 2026, which do not say whose statement it was, the opt-in privacy screen's choice)
  var ownOk = function (r) { return r.source === 'mvp' ? num(r.mvp_own_reads) > 0 || (r.t1_choice === 'own' && yes(r.t1_read_ok) && r.t1_privacy === 'continued') : r.t1_choice === 'own' && yes(r.t1_read_ok) && r.t1_privacy === 'continued'; };
  var own = t1.filter(ownOk);
  // own statements that went through the redactor (pilot rows, and product rows of the opt-in way): a statement sent as it is (mvp_anon_mode raw) removed nothing because nothing was run
  var redacted = own.filter(function (r) { return r.mvp_anon_mode !== 'raw' && (r.source !== 'mvp' || r.mvp_anon_mode === 'clean' || r.t1_privacy === 'continued' || r.t1_privacy === 'stopped'); });
  var tried = pilot.concat(prod).filter(function (r) { return num(r.t1_attempts) > 0; });
  var readOk = tried.filter(function (r) { return yes(r.t1_read_ok); });
  var real = t1.filter(function (r) { return ownOk(r) && num(r.t2_found) != null; });
  var found = sum(real, 't2_found'), correct = sum(real, 't2_correct'), missed = sum(real, 't2_missed');
  var precision = found ? correct / found : null, recall = correct + missed ? correct / (correct + missed) : null;
  var t3 = pilot.concat(prod).filter(function (r) { return r.t3_method === 'agent' || r.t3_method === 'checklist'; });
  var agent = t3.filter(function (r) { return r.t3_method === 'agent'; });
  var seq2 = mean(all.map(function (r) { return num(r.t2_seq); })), seq3 = mean(all.map(function (r) { return num(r.t3_seq); }));
  var ownRate = t1.length ? own.length / t1.length : 0;
  var answeredPmf = all.filter(function (r) { return r.pmf; }), veryPmf = answeredPmf.filter(function (r) { return r.pmf === 'very'; });
  var npsList = all.map(function (r) { return num(r.nps); }).filter(function (x) { return x != null; });
  var nps = npsList.length ? Math.round(100 * (npsList.filter(function (x) { return x >= 9; }).length - npsList.filter(function (x) { return x <= 6; }).length) / npsList.length) : null;
  var bySource = function (list) { return 'product ' + list.filter(function (r) { return r.source === 'mvp'; }).length + ', pilot ' + list.filter(function (r) { return r.source === 'pilot'; }).length; };

  var sections = [];
  sections.push({ title: 'Who took part', rows: [
    ['Product accounts', prod.length, 'read a statement: ' + prod.filter(function (r) { return num(r.mvp_reads) > 0; }).length + ', own statement: ' + prod.filter(ownOk).length + ', finished the final feedback: ' + prod.filter(function (r) { return yes(r.finished); }).length],
    ['Funnel (product)', 'accounts ' + prod.length + ' \u2192 read a statement ' + prod.filter(function (r) { return num(r.mvp_reads) > 0; }).length + ' \u2192 marked the list ' + prod.filter(function (r) { return num(r.t2_found) != null; }).length + ' \u2192 cancel step ' + prod.filter(function (r) { return r.t3_method; }).length + ' \u2192 offer decided ' + prod.filter(function (r) { return r.mvp_decision; }).length + ' \u2192 final feedback ' + prod.filter(function (r) { return yes(r.finished); }).length, 'how many got at least that far'],
    ['Pilot test started (no longer developed)', pilot.length, 'reached task 1: ' + pilot.filter(function (r) { return reached(r, 't1'); }).length + ', finished: ' + pilot.filter(function (r) { return yes(r.finished); }).length],
    ['Questionnaire only', survey.length, 'tried Subzero before: ' + tally(survey, 'tried_before')],
    ['Test runs (ref = testing), not counted', testRuns, 'accounts made on /testing; their rows stay in the responses tab'],
    ['Where the link came from', tally(all, 'ref'), '?ref=... in the link (product: the first visit of the account); direct = no ref'],
    ['Screen', tally(all, 'device'), 'mobile = up to 700px wide'],
    ['Funnel (pilot)', ['warmup', 't1', 't1q', 't2', 't3'].map(function (s) { return s + ' ' + pilot.filter(function (r) { return reached(r, s); }).length; }).join(' \u2192 ') + ' \u2192 done ' + pilot.filter(function (r) { return yes(r.finished); }).length, 'how many got at least that far'],
    ['Question moments skipped (product)', tally(prod, 'mvp_skipped'), 'skipped and never answered later'],
    ['Time per step (median seconds)', 'upload ' + f1(median(all.map(function (r) { return num(r.t1_seconds); }))) + ' \u00b7 marking the list ' + f1(median(all.map(function (r) { return num(r.t2_seconds); }))) + ' \u00b7 cancelling ' + f1(median(all.map(function (r) { return num(r.t3_seconds); }))), 'product: upload started \u2192 first read (ad and AI included), read \u2192 results answered, Cancel pressed \u2192 cancel questions answered'],
    ['Minutes to the end (median)', f1(median(all.map(function (r) { return num(r.minutes_total); }))), 'pilot: the whole test; product: account created \u2192 final feedback (can span days)'],
  ] });
  sections.push({ title: 'Decisions (thresholds fixed before testing)', rows: [
    ['H1 Trust: used their OWN statement', share(own.length, t1.length), verdict(t1.length, ownRate >= T.ownSuccess, ownRate < T.ownFail) + ' \u00b7 success \u2265 ' + pct(T.ownSuccess) + ', failure < ' + pct(T.ownFail) + ' \u00b7 ' + bySource(t1)],
    ['H2 Files Subzero could read', share(readOk.length, tried.length), verdict(tried.length, tried.length && readOk.length / tried.length >= T.readOk, tried.length && readOk.length / tried.length < T.readOk) + ' \u00b7 target \u2265 ' + pct(T.readOk) + ' \u00b7 product failures counted from Dec 2026'],
    ['H3 Detection precision (real statements)', found ? pct(precision) + ' (' + correct + '/' + found + ')' : '\u2013', verdict(real.length, precision >= T.precision && recall >= T.recall, precision != null && (precision < T.precision || recall < T.recall)) + ' \u00b7 targets: precision \u2265 ' + pct(T.precision) + ', recall \u2265 ' + pct(T.recall) + ' \u00b7 ' + real.length + ' statements'],
    ['H3 Detection recall (real statements)', correct + missed ? pct(recall) + ' (' + correct + '/' + (correct + missed) + ')' : '\u2013', 'missed: ' + missed + ' \u00b7 wrong price/rhythm: ' + sum(real, 't2_wrong_price') + ' \u00b7 pilot engine: ' + tally(real, 't2_engine') + ' \u00b7 product way: ' + tally(real, 'mvp_anon_mode')],
    ['H4 Chose "cancel it for me"', share(agent.length, t3.length), verdict(t3.length, t3.length && agent.length / t3.length >= T.agentShare, t3.length && agent.length / t3.length < T.agentShare) + ' \u00b7 threshold ' + pct(T.agentShare) + ' \u00b7 cancelled with the agent (product): ' + prod.filter(function (r) { return r.t3_method === 'agent' && yes(r.t3_completed); }).length + ' \u00b7 said yes at the final click (pilot): ' + agent.filter(function (r) { return r.t3_approved === 'yes'; }).length],
    ['H4 check: agent chosen by card position (pilot)', 'left ' + share(agent.filter(function (r) { return yes(r.t3_agent_first); }).length, t3.filter(function (r) { return yes(r.t3_agent_first); }).length) + ' \u00b7 right ' + share(agent.filter(function (r) { return r.t3_agent_first !== '' && r.t3_agent_first != null && !yes(r.t3_agent_first); }).length, t3.filter(function (r) { return r.t3_agent_first !== '' && r.t3_agent_first != null && !yes(r.t3_agent_first); }).length), 'a big gap means the position, not the option, drove the choice'],
    ['Ease, getting the list (SEQ 1-7, mean)', f1(seq2), seq2 == null ? '' : (seq2 >= T.seq ? 'at or above the ' + T.seq + ' benchmark' : 'below the ' + T.seq + ' benchmark') + ' \u00b7 ' + all.filter(function (r) { return num(r.t2_seq) != null; }).length + ' answers'],
    ['Ease, cancelling (SEQ 1-7, mean)', f1(seq3), seq3 == null ? '' : (seq3 >= T.seq ? 'at or above the ' + T.seq + ' benchmark' : 'below the ' + T.seq + ' benchmark') + ' \u00b7 ' + all.filter(function (r) { return num(r.t3_seq) != null; }).length + ' answers'],
    ['Product-market fit: "very disappointed"', share(veryPmf.length, answeredPmf.length), 'benchmark \u2265 ' + pct(T.pmf) + ' (Sean Ellis)'],
    ['Net Promoter Score', nps == null ? '\u2013' : String(nps), npsList.length + ' answers'],
  ] });
  // The privacy screen: always in the pilot; in the product only on the opt-in way ("remove my personal details on my device first").
  var screened = pilot.concat(prod.filter(function (r) { return r.t1_privacy === 'continued' || r.t1_privacy === 'stopped'; }));
  var byVariant = ['review', 'summary'].map(function (v) {
    var g = screened.filter(function (r) { return r.variant === v && r.t1_choice === 'own' && (r.source === 'mvp' || yes(r.t1_read_ok)); });
    var cont = g.filter(function (r) { return r.t1_privacy === 'continued'; });
    return [v === 'review' ? 'A: list + exact rows' : 'B: summary only', share(cont.length, g.length) + ' continued', 'trust (1-5, own statements) ' + f1(mean(g.map(function (r) { return num(r.trust_device); }))) + ' \u00b7 opened exact rows ' + g.filter(function (r) { return yes(r.t1_opened_rows); }).length + ' \u00b7 had details removed ' + g.filter(function (r) { return String(r.t1_redacted || '') !== ''; }).length];
  });
  var paired = all.filter(function (r) { return num(r.comfort_pre) != null && num(r.comfort_post) != null; });
  sections.push({ title: 'Privacy screen (A/B, directional only with small groups)', rows: byVariant.concat([
    ['Product: removed details on the device first', share(prod.filter(function (r) { return r.mvp_anon_mode === 'clean'; }).length, prod.filter(function (r) { return r.mvp_anon_mode; }).length), 'way of the last read: clean (opt-in) vs raw (file sent as it is)'],
    ['Comfort before \u2192 after seeing Subzero (1-5)', f1(mean(paired.map(function (r) { return num(r.comfort_pre); }))) + ' \u2192 ' + f1(mean(paired.map(function (r) { return num(r.comfort_post); }))), paired.length + ' people answered both'],
    ['Why the sample statement', tally(all.filter(function (r) { return r.t1_sample_reason; }), 't1_sample_reason'), ''],
    ['Banks of the statements', tally(tried, 't1_bank'), 'file types (pilot and opt-in way): ' + tally(tried, 't1_kind')],
    ['Rows read (median), own statements', f1(median(own.map(function (r) { return num(r.t1_rows_read); }))), own.length + ' statements \u00b7 the whole redacted statement leaves, so rows sent = rows read'],
    ['What the redactor removed (own statements that went through it)', removedKinds(redacted), 'statements with each kind removed \u00b7 nothing removed: ' + redacted.filter(function (r) { return String(r.t1_redacted || '') === ''; }).length + ' \u00b7 typed name found in the text: ' + redacted.filter(function (r) { return yes(r.t1_name_in_text); }).length + ' \u00b7 holder found by the rules alone: ' + redacted.filter(function (r) { return yes(r.t1_holder_auto); }).length],
    ['Reading errors', tally(tried.filter(function (r) { return !yes(r.t1_read_ok); }), 't1_error'), ''],
  ]) });
  var Q = [['l_easy', 'Easy to use'], ['l_understand', 'Understood each step'], ['l_accurate', 'Found the right subscriptions (pilot)'], ['l_needs', 'Does what I need'], ['l_again', 'Would use it again'],
    ['l_cancel_important', 'One-click cancelling is important to me'], ['l_agent_trust', 'Would let Subzero cancel for real (asks first)'],
    ['l_priv_understand', 'Understand what leaves my device'], ['l_priv_trust', 'Trust private details stay on my device'], ['l_priv_see', 'Seeing what is shared makes me comfortable'], ['l_keep_list', 'OK to keep the cleaned list for reminders'], ['trust_own', '(own statement) Private details stayed on my device'], ['trust_sample', '(sample) Would trust it with my own statement']];
  all.forEach(function (r) { if (num(r.trust_device) != null) { if (ownOk(r)) r.trust_own = r.trust_device; else r.trust_sample = r.trust_device; } });
  sections.push({ title: 'Agreement (1 = strongly disagree \u2026 5 = strongly agree)', rows: Q.map(function (q) {
    var xs = all.map(function (r) { return num(r[q[0]]); }).filter(function (x) { return x != null; });
    return [q[1], xs.length ? f1(mean(xs)) : '\u2013', xs.length ? pct(xs.filter(function (x) { return x >= 4; }).length / xs.length) + ' agree \u00b7 ' + xs.length + ' answers' : ''];
  }) });
  sections.push({ title: 'Price, free version and ads (what people say)', rows: [
    ['Plan they would pick', tally(all, 'plan_choice'), ''],
    ['A bargain at (median CHF / month)', f1(median(all.map(function (r) { return num(r.price_bargain); }))), all.filter(function (r) { return num(r.price_bargain) != null; }).length + ' answers'],
    ['Too expensive at (median CHF / month)', f1(median(all.map(function (r) { return num(r.price_too_much); }))), all.filter(function (r) { return num(r.price_too_much) != null; }).length + ' answers'],
    ['Ads per visit they accept', tally(all, 'ads_ok'), ''], ['Acceptable ad kinds', tally(all, 'ad_format'), ''],
    ['Would pay for', tally(all, 'premium_features'), ''], ['How Subzero should cancel', tally(all, 'cancel_pref'), ''], ['Worries', tally(all, 'cancel_worry'), ''],
    ['How to give Subzero the payments', tally(all, 'data_pref'), ''],
  ] });
  // What people DO at the remove-ads offer, by the price their account was shown (one price group per account, assigned at sign-up).
  var groupRows = PRICE_GROUPS.map(function (p) {
    var g = prod.filter(function (r) { return Math.abs((num(r.mvp_price_chf) || 0) - p) < 0.001; });
    var saw = g.filter(function (r) { return num(r.mvp_offers_shown) > 0 || num(r.mvp_offer_clicks) > 0; });
    var clicked = g.filter(function (r) { return num(r.mvp_offer_clicks) > 0; }), checkout = g.filter(function (r) { return num(r.mvp_checkouts_started) > 0; }), paid = g.filter(function (r) { return yes(r.mvp_paid); });
    return ['CHF ' + p.toFixed(2) + ' / month', g.length + ' accounts', 'saw the offer ' + saw.length + ' \u2192 clicked ' + share(clicked.length, saw.length) + ' \u2192 opened checkout ' + checkout.length + ' \u2192 paid (test) ' + share(paid.length, saw.length) + ' \u00b7 bargain at ' + f1(median(g.map(function (r) { return num(r.price_bargain); }))) + ', too expensive at ' + f1(median(g.map(function (r) { return num(r.price_too_much); })))];
  });
  sections.push({ title: 'Pricing behaviour (product, by price group; simulated purchase, nothing is charged)', rows: groupRows.concat([
    ['What happened at the offer', tally(prod, 'mvp_decision'), 'paid (confirmed by Stripe), paid_pending (back from checkout, not yet confirmed), checkout_cancelled (left the checkout), checkout_unavailable (the checkout did not open) or ad_continue (went on with ads)'],
    ['Ads per account (median started / watched to the end)', f1(median(prod.map(function (r) { return num(r.mvp_ads_started); }))) + ' / ' + f1(median(prod.map(function (r) { return num(r.mvp_ads_finished); }))), prod.length + ' accounts'],
  ]) });
  // Value: what Subzero is worth to someone (money in unused subscriptions, surprise charges, time), and what it costs us to run.
  var reads = sum(prod, 'mvp_reads'), aiCost = sum(prod, 'mvp_ai_cost_usd'), costReads = prod.filter(function (r) { return num(r.mvp_ai_cost_usd) != null; });
  var runs = sum(prod, 'mvp_agent_runs'), runsDone = sum(prod, 'mvp_agent_finished');
  sections.push({ title: 'Value and cost (product)', rows: [
    ['Thought they pay \u2192 Subzero found (median CHF / month)', f1(median(prod.map(function (r) { return num(r.mvp_guess_chf); }))) + ' \u2192 ' + f1(median(prod.map(function (r) { return num(r.mvp_found_chf); }))), prod.filter(function (r) { return num(r.mvp_guess_chf) != null && num(r.mvp_found_chf) != null; }).length + ' accounts with both'],
    ['Rarely used subscriptions (median count / CHF a month)', f1(median(prod.map(function (r) { return num(r.mvp_unused_count); }))) + ' / ' + f2(median(prod.map(function (r) { return num(r.mvp_unused_chf); }))), 'habits card'],
    ['Last surprise charge (median CHF)', f2(median(prod.map(function (r) { return num(r.mvp_surprise_chf); }))), 'when: ' + tally(prod, 'mvp_surprise')],
    ['How long the last cancellation took', tally(all, 'cancel_time'), ''],
    ['Last unwanted charge', tally(all, 'unwanted_charge'), ''],
    ['AI cost per statement read', costReads.length ? usd(aiCost / Math.max(1, sum(costReads, 'mvp_reads'))) : '\u2013', reads + ' reads \u00b7 median ' + f1(median(prod.map(function (r) { return num(r.mvp_read_seconds); }))) + ' s for the last read \u00b7 cost recorded from Dec 2026'],
    ['Agent runs', String(runs), runs ? 'went through to the end ' + share(runsDone, runs) + ' \u00b7 cost per run ' + usd(sum(prod, 'mvp_agent_cost_usd') / runs) + ' \u00b7 minutes per run ' + f1(sum(prod, 'mvp_agent_minutes') / runs) + ' \u00b7 how the last run ended: ' + tally(prod, 'mvp_agent_last') : ''],
  ] });
  var group = function (r) { return /student|phd/.test(r.occupation || '') ? 'Students' : /employed|self/.test(r.occupation || '') ? 'Working' : r.occupation ? 'Other' : 'Not said'; };
  var heavy = function (r) { return /6_10|11p/.test(r.subs_count || '') ? '6+ subscriptions' : /3_5/.test(r.subs_count || '') ? '3-5 subscriptions' : r.subs_count ? '0-2 subscriptions' : 'count not said'; };
  var seg = function (label, fn) {
    var keys = {}; all.forEach(function (r) { keys[fn(r)] = 1; });
    return Object.keys(keys).sort().map(function (k) {
      var g = all.filter(function (r) { return fn(r) === k; }), gp = g.filter(function (r) { return r.source === 'mvp' || (r.source === 'pilot' && reached(r, 't1')); });
      var o = gp.filter(ownOk);
      var prem = g.filter(function (r) { return r.plan_choice; });
      return [label + ': ' + k, g.length + ' people', 'own statement ' + share(o.length, gp.length) + ' \u00b7 premium ' + share(prem.filter(function (r) { return r.plan_choice === 'premium_290'; }).length, prem.length) + ' \u00b7 paid (test) ' + share(g.filter(function (r) { return yes(r.mvp_paid); }).length, g.filter(function (r) { return r.source === 'mvp'; }).length) + ' \u00b7 very disappointed ' + share(g.filter(function (r) { return r.pmf === 'very'; }).length, g.filter(function (r) { return r.pmf; }).length)];
    });
  };
  sections.push({ title: 'Segments', rows: seg('Group', group).concat(seg('Size', heavy)).concat(seg('Last unwanted charge', function (r) { return r.unwanted_charge || 'not said'; })) });
  var comments = all.filter(function (r) { return r.open_one_thing || r.open_worry; }).map(function (r) { return ['Comment (' + group(r) + ')', String(r.open_one_thing || ''), String(r.open_worry || '')]; });
  if (comments.length) sections.push({ title: 'Comments (would make me use it \u00b7 confused or worried me)', rows: comments.slice(-40) });
  sections.push({ title: 'Contacts', rows: [['May be e-mailed', all.filter(function (r) { return r.source === 'mvp' ? yes(r.mvp_contact_ok) : !!r.email; }).length, 'product: agreed to be contacted (mvp_contact_ok; the email column is filled for every account) \u00b7 pilot and questionnaire: left an e-mail \u00b7 follow-up chat OK: ' + all.filter(function (r) { return yes(r.followup_ok); }).length + ' \u00b7 tell me at launch: ' + all.filter(function (r) { return yes(r.launch_ok); }).length]] });
  return { generated: new Date().toISOString(), n: all.length, sections: sections };
}

if (typeof module !== 'undefined') module.exports = { studyMetrics: studyMetrics, STUDY_THRESHOLDS: STUDY_THRESHOLDS };
