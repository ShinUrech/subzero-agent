/**
 * Pilot study numbers, computed the same way in two places:
 *  - the Google Sheet's "Summary" tab (paste this file into the Apps Script project as Metrics.gs; see docs/STUDY.md),
 *  - the local results page (scripts/dev.mts -> /study-results).
 * Input: one object per participant (the sheet's rows). Output: sections of [label, value, detail] rows.
 * The thresholds are the ones written down in docs/STUDY.md BEFORE the first participant. Do not change them after looking.
 */
var STUDY_THRESHOLDS = {
  minN: 15,                 // below this, every verdict is "too few answers"
  ownSuccess: 0.5, ownFail: 0.25,   // H1: share who run Subzero on their own statement
  readOk: 0.8,              // H2: own files the anonymizer can read
  precision: 0.8, recall: 0.7,      // H3: detection quality on real statements
  agentShare: 0.5,          // H4: share who pick "cancel it for me"
  seq: 5.5,                 // usability benchmark (Single Ease Question, 1-7)
  pmf: 0.4,                 // Sean Ellis: share "very disappointed"
};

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

  var pilot = rows.filter(function (r) { return r.source === 'pilot'; });
  var survey = rows.filter(function (r) { return r.source === 'survey'; });
  var all = rows.filter(function (r) { return r.source === 'pilot' || r.source === 'survey'; });
  var t1 = pilot.filter(function (r) { return reached(r, 't1'); });
  var own = t1.filter(function (r) { return r.t1_choice === 'own' && yes(r.t1_read_ok) && r.t1_privacy === 'continued'; });
  var tried = pilot.filter(function (r) { return num(r.t1_attempts) > 0; });
  var readOk = tried.filter(function (r) { return yes(r.t1_read_ok); });
  var real = pilot.filter(function (r) { return r.t1_choice === 'own' && r.t1_privacy === 'continued' && num(r.t2_found) != null; });
  var sum = function (list, k) { return list.reduce(function (a, r) { return a + (num(r[k]) || 0); }, 0); };
  var found = sum(real, 't2_found'), correct = sum(real, 't2_correct'), missed = sum(real, 't2_missed');
  var precision = found ? correct / found : null, recall = correct + missed ? correct / (correct + missed) : null;
  var t3 = pilot.filter(function (r) { return r.t3_method === 'agent' || r.t3_method === 'checklist'; });
  var agent = t3.filter(function (r) { return r.t3_method === 'agent'; });
  var seq2 = mean(pilot.map(function (r) { return num(r.t2_seq); })), seq3 = mean(pilot.map(function (r) { return num(r.t3_seq); }));
  var ownRate = t1.length ? own.length / t1.length : 0;
  var answeredPmf = all.filter(function (r) { return r.pmf; }), veryPmf = answeredPmf.filter(function (r) { return r.pmf === 'very'; });
  var npsList = all.map(function (r) { return num(r.nps); }).filter(function (x) { return x != null; });
  var nps = npsList.length ? Math.round(100 * (npsList.filter(function (x) { return x >= 9; }).length - npsList.filter(function (x) { return x <= 6; }).length) / npsList.length) : null;

  var sections = [];
  sections.push({ title: 'Who took part', rows: [
    ['Pilot test started', pilot.length, 'reached task 1: ' + t1.length + ', finished: ' + pilot.filter(function (r) { return yes(r.finished); }).length],
    ['Questionnaire only', survey.length, 'tried Subzero before: ' + tally(survey, 'tried_before')],
    ['Where the link came from', tally(all, 'ref'), ''],
    ['Funnel (pilot)', ['warmup', 't1', 't1q', 't2', 't3'].map(function (s) { return s + ' ' + pilot.filter(function (r) { return reached(r, s); }).length; }).join(' \u2192 ') + ' \u2192 done ' + pilot.filter(function (r) { return yes(r.finished); }).length, 'how many got at least that far'],
    ['Minutes for the whole test (median)', f1(median(pilot.map(function (r) { return num(r.minutes_total); }))), ''],
    ['Went back a page at least once', share(all.filter(function (r) { return num(r.back_count) > 0; }).length, all.length), 'many going back on the same task points to a confusing step (compare last_step)'],
  ] });
  sections.push({ title: 'Decisions (thresholds fixed before testing)', rows: [
    ['H1 Trust: used their OWN statement', share(own.length, t1.length), verdict(t1.length, ownRate >= T.ownSuccess, ownRate < T.ownFail) + ' \u00b7 success \u2265 ' + pct(T.ownSuccess) + ', failure < ' + pct(T.ownFail)],
    ['H2 Own files the anonymizer could read', share(readOk.length, tried.length), verdict(tried.length, tried.length && readOk.length / tried.length >= T.readOk, tried.length && readOk.length / tried.length < T.readOk) + ' \u00b7 target \u2265 ' + pct(T.readOk)],
    ['H3 Detection precision (real statements)', found ? pct(precision) + ' (' + correct + '/' + found + ')' : '\u2013', verdict(real.length, precision >= T.precision && recall >= T.recall, precision != null && (precision < T.precision || recall < T.recall)) + ' \u00b7 targets: precision \u2265 ' + pct(T.precision) + ', recall \u2265 ' + pct(T.recall) + ' \u00b7 ' + real.length + ' statements'],
    ['H3 Detection recall (real statements)', correct + missed ? pct(recall) + ' (' + correct + '/' + (correct + missed) + ')' : '\u2013', 'missed: ' + missed + ' \u00b7 wrong price/rhythm: ' + sum(real, 't2_wrong_price') + ' \u00b7 engine: ' + tally(real, 't2_engine')],
    ['H4 Chose "cancel it for me"', share(agent.length, t3.length), verdict(t3.length, t3.length && agent.length / t3.length >= T.agentShare, t3.length && agent.length / t3.length < T.agentShare) + ' \u00b7 threshold ' + pct(T.agentShare) + ' \u00b7 said yes at the final click: ' + agent.filter(function (r) { return r.t3_approved === 'yes'; }).length + '/' + agent.length],
    ['H4 check: agent chosen by card position', 'left ' + share(agent.filter(function (r) { return yes(r.t3_agent_first); }).length, t3.filter(function (r) { return yes(r.t3_agent_first); }).length) + ' \u00b7 right ' + share(agent.filter(function (r) { return !yes(r.t3_agent_first); }).length, t3.filter(function (r) { return !yes(r.t3_agent_first); }).length), 'a big gap means the position, not the option, drove the choice'],
    ['Ease, task 2 (SEQ 1-7, mean)', f1(seq2), seq2 == null ? '' : seq2 >= T.seq ? 'at or above the ' + T.seq + ' benchmark' : 'below the ' + T.seq + ' benchmark'],
    ['Ease, task 3 (SEQ 1-7, mean)', f1(seq3), seq3 == null ? '' : seq3 >= T.seq ? 'at or above the ' + T.seq + ' benchmark' : 'below the ' + T.seq + ' benchmark'],
    ['Product-market fit: "very disappointed"', share(veryPmf.length, answeredPmf.length), 'benchmark \u2265 ' + pct(T.pmf) + ' (Sean Ellis)'],
    ['Net Promoter Score', nps == null ? '\u2013' : String(nps), npsList.length + ' answers'],
  ] });
  var byVariant = ['review', 'summary'].map(function (v) {
    var g = pilot.filter(function (r) { return r.variant === v && r.t1_choice === 'own' && yes(r.t1_read_ok); });
    var cont = g.filter(function (r) { return r.t1_privacy === 'continued'; });
    return [v === 'review' ? 'A: list + exact rows' : 'B: summary only', share(cont.length, g.length) + ' continued', 'trust (1-5, own statements) ' + f1(mean(g.map(function (r) { return num(r.trust_device); }))) + ' \u00b7 opened exact rows ' + g.filter(function (r) { return yes(r.t1_opened_rows); }).length + ' \u00b7 had details removed ' + g.filter(function (r) { return String(r.t1_redacted || '') !== ''; }).length];
  });
  var paired = pilot.filter(function (r) { return num(r.comfort_pre) != null && num(r.comfort_post) != null; });
  sections.push({ title: 'Privacy screen (A/B, directional only with small groups)', rows: byVariant.concat([
    ['Comfort before \u2192 after the privacy screen (1-5)', f1(mean(paired.map(function (r) { return num(r.comfort_pre); }))) + ' \u2192 ' + f1(mean(paired.map(function (r) { return num(r.comfort_post); }))), paired.length + ' people answered both'],
    ['Why the sample statement', tally(pilot.filter(function (r) { return r.t1_sample_reason; }), 't1_sample_reason'), ''],
    ['Banks of the statements tried', tally(tried, 't1_bank'), 'file types: ' + tally(tried, 't1_kind')],
    ['Rows read (median), own statements', f1(median(own.map(function (r) { return num(r.t1_rows_read); }))), own.length + ' statements \u00b7 the whole redacted statement leaves, so rows sent = rows read'],
    ['What the redactor removed (own statements)', removedKinds(own), 'statements with each kind removed \u00b7 nothing removed: ' + own.filter(function (r) { return String(r.t1_redacted || '') === ''; }).length + ' \u00b7 typed name found in the text: ' + own.filter(function (r) { return yes(r.t1_name_in_text); }).length + ' \u00b7 holder found by the rules alone: ' + own.filter(function (r) { return yes(r.t1_holder_auto); }).length],
    ['Reading errors', tally(tried.filter(function (r) { return !yes(r.t1_read_ok); }), 't1_error'), ''],
  ]) });
  var Q = [['l_easy', 'Easy to use'], ['l_understand', 'Understood each step'], ['l_accurate', 'Found the right subscriptions'], ['l_needs', 'Does what I need'], ['l_again', 'Would use it again'],
    ['l_cancel_important', 'One-click cancelling is important to me'], ['l_agent_trust', 'Would let Subzero cancel for real (asks first)'],
    ['l_priv_understand', 'Understand what leaves my device'], ['l_priv_trust', 'Trust private details stay on my device'], ['l_priv_see', 'Seeing what is shared makes me comfortable'], ['l_keep_list', 'OK to keep the cleaned list for reminders'], ['trust_own', '(test, own statement) Private details stayed on my device'], ['trust_sample', '(test, sample) Would trust it with my own statement']];
  all.forEach(function (r) { if (num(r.trust_device) != null) { if (r.t1_choice === 'own' && r.t1_privacy === 'continued') r.trust_own = r.trust_device; else r.trust_sample = r.trust_device; } });
  sections.push({ title: 'Agreement (1 = strongly disagree \u2026 5 = strongly agree)', rows: Q.map(function (q) {
    var xs = all.map(function (r) { return num(r[q[0]]); }).filter(function (x) { return x != null; });
    return [q[1], xs.length ? f1(mean(xs)) : '\u2013', xs.length ? pct(xs.filter(function (x) { return x >= 4; }).length / xs.length) + ' agree \u00b7 ' + xs.length + ' answers' : ''];
  }) });
  sections.push({ title: 'Price, free version and ads', rows: [
    ['Plan they would pick', tally(all, 'plan_choice'), ''],
    ['A bargain at (median CHF / month)', f1(median(all.map(function (r) { return num(r.price_bargain); }))), all.filter(function (r) { return num(r.price_bargain) != null; }).length + ' answers'],
    ['Too expensive at (median CHF / month)', f1(median(all.map(function (r) { return num(r.price_too_much); }))), all.filter(function (r) { return num(r.price_too_much) != null; }).length + ' answers'],
    ['Ads per visit they accept', tally(all, 'ads_ok'), ''], ['Acceptable ad kinds', tally(all, 'ad_format'), ''],
    ['Would pay for', tally(all, 'premium_features'), ''], ['How Subzero should cancel', tally(all, 'cancel_pref'), ''], ['Worries', tally(all, 'cancel_worry'), ''],
    ['How to give Subzero the payments', tally(all, 'data_pref'), ''],
  ] });
  var group = function (r) { return /student|phd/.test(r.occupation || '') ? 'Students' : /employed|self/.test(r.occupation || '') ? 'Working' : r.occupation ? 'Other' : 'Not said'; };
  var heavy = function (r) { return /6_10|11p/.test(r.subs_count || '') ? '6+ subscriptions' : /3_5/.test(r.subs_count || '') ? '3-5 subscriptions' : r.subs_count ? '0-2 subscriptions' : 'count not said'; };
  var seg = function (label, fn) {
    var keys = {}; all.forEach(function (r) { keys[fn(r)] = 1; });
    return Object.keys(keys).sort().map(function (k) {
      var g = all.filter(function (r) { return fn(r) === k; }), gp = g.filter(function (r) { return r.source === 'pilot' && reached(r, 't1'); });
      var o = gp.filter(function (r) { return r.t1_choice === 'own' && yes(r.t1_read_ok) && r.t1_privacy === 'continued'; });
      var prem = g.filter(function (r) { return r.plan_choice; });
      return [label + ': ' + k, g.length + ' people', 'own statement ' + share(o.length, gp.length) + ' \u00b7 premium ' + share(prem.filter(function (r) { return r.plan_choice === 'premium_290'; }).length, prem.length) + ' \u00b7 very disappointed ' + share(g.filter(function (r) { return r.pmf === 'very'; }).length, g.filter(function (r) { return r.pmf; }).length)];
    });
  };
  sections.push({ title: 'Segments', rows: seg('Group', group).concat(seg('Size', heavy)).concat(seg('Last unwanted charge', function (r) { return r.unwanted_charge || 'not said'; })) });
  var comments = all.filter(function (r) { return r.open_one_thing || r.open_worry; }).map(function (r) { return ['Comment (' + group(r) + ')', String(r.open_one_thing || ''), String(r.open_worry || '')]; });
  if (comments.length) sections.push({ title: 'Comments (would make me use it \u00b7 confused or worried me)', rows: comments.slice(-40) });
  sections.push({ title: 'Contacts', rows: [['Left an e-mail', all.filter(function (r) { return r.email; }).length, 'follow-up chat OK: ' + all.filter(function (r) { return yes(r.followup_ok); }).length + ' \u00b7 tell me at launch: ' + all.filter(function (r) { return yes(r.launch_ok); }).length]] });
  return { generated: new Date().toISOString(), n: all.length, sections: sections };
}

if (typeof module !== 'undefined') module.exports = { studyMetrics: studyMetrics, STUDY_THRESHOLDS: STUDY_THRESHOLDS };
