// Shared by the pilot test (/pilot) and the questionnaire (/survey): the participant's session, saving after every step,
// and the question widgets. Answers go to /api/study (then the Google Sheet). The bank statement never does.
(() => {
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null || c === true) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12)).toLowerCase();

  // ---- session: kept in this browser so a reload continues where it stopped (for one day) ----
  function session(source) {
    const key = 'sz-study-' + source;
    let s = null;
    try { s = JSON.parse(localStorage.getItem(key) || 'null'); } catch { /* blocked storage */ }
    if (!s || s.data.finished || Date.now() - s.t0 > 86_400_000) {
      const ref = (new URLSearchParams(location.search).get('ref') || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20);
      s = { id: uuid(), t0: Date.now(), step: null, data: { source, ref: ref || 'direct', started_at: new Date().toISOString(), device: matchMedia('(max-width: 700px)').matches ? 'mobile' : 'desktop' } };
    }
    s.key = key;
    return s;
  }
  const persist = (s) => { try { localStorage.setItem(s.key, JSON.stringify({ id: s.id, t0: s.t0, step: s.step, data: s.data, sent: s.sent })); } catch { /* memory only */ } };
  function reset(s) { try { localStorage.removeItem(s.key); } catch { /* nothing */ } }

  // ---- saving: the whole record each time (the sheet keeps one row per participant), retried on the next save if it fails.
  // An answer that was saved before and is gone now (taken back, or changed after going back) is sent as null, so the sheet clears it.
  let status = null, saving = Promise.resolve();
  function save(s, patch) {
    Object.assign(s.data, patch || {});
    const record = { ...s.data };
    for (const k of s.sent || []) if (!(k in record)) record[k] = null;
    s.sent = Object.keys(s.data);
    persist(s);
    saving = saving.then(async () => {
      try {
        const r = await fetch('/api/study', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save', id: s.id, record }) });
        setStatus(r.ok ? 'saved' : 'error');
      } catch { setStatus('error'); }
    });
    return saving;
  }
  function setStatus(x) { status = x; const el = document.getElementById('savestate'); if (el) { el.textContent = x === 'saved' ? 'Answers saved' : 'Not saved yet, will retry'; el.className = 'savestate ' + x; } }

  // ---- questions ----
  let QS = null;
  async function questions() { if (!QS) QS = await fetch('/study-questions.json').then((r) => r.json()); return QS; }

  /** One question -> its widget. answers[q.id] is read and written; onChange() after each change. */
  function question(q, answers, onChange, likertLabels) {
    const set = (v) => { if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete answers[q.id]; else answers[q.id] = v; onChange(); };
    const box = h('div', { class: 'q', 'data-q': q.id });
    const title = h('div', { class: 'qt', id: 'qt-' + q.id }, q.text);
    if (q.type === 'single' || q.type === 'multi') {
      const multi = q.type === 'multi';
      const chosen = () => (multi ? (answers[q.id] || '').split(', ').filter(Boolean) : [answers[q.id]].filter(Boolean));
      const grid = h('div', { class: 'chips', role: multi ? 'group' : 'radiogroup', 'aria-labelledby': 'qt-' + q.id });
      const draw = () => grid.replaceChildren(...q.options.map(([v, l]) => {
        const on = chosen().includes(v);
        return h('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), role: multi ? 'checkbox' : 'radio', 'aria-checked': on ? 'true' : 'false', onclick: () => {
          let c = chosen();
          if (!multi) c = on ? [] : [v];
          else if (on) c = c.filter((x) => x !== v);
          else { if (/^(none|nothing)$/.test(v)) c = [v]; else c = c.filter((x) => !/^(none|nothing)$/.test(x)).concat(v); if (q.max && c.length > q.max) c = c.slice(c.length - q.max); }
          set(multi ? c.join(', ') : c[0]); draw();
        } }, l);
      }));
      draw();
      box.append(title, grid);
    } else if (q.type === 'likert' || q.type === 'scale' || q.type === 'nps' || q.type === 'seq') {
      const from = q.type === 'nps' ? 0 : 1, to = q.type === 'nps' ? 10 : q.type === 'seq' ? 7 : 5;
      const ends = q.type === 'nps' ? ['Not at all likely', 'Extremely likely'] : q.type === 'seq' ? ['Very difficult', 'Very easy'] : q.labels || likertLabels;
      const row = h('div', { class: 'scale' + (q.type === 'nps' ? ' nps' : ''), role: 'radiogroup', 'aria-labelledby': 'qt-' + q.id });
      const draw = () => row.replaceChildren(...Array.from({ length: to - from + 1 }, (_, i) => {
        const v = from + i, on = answers[q.id] === v;
        const lab = q.type === 'likert' || (q.labels && q.labels.length === 5) ? ends[i] : String(v);
        return h('button', { type: 'button', class: 'pt' + (on ? ' on' : ''), role: 'radio', 'aria-checked': on ? 'true' : 'false', 'aria-label': v + (lab !== String(v) ? ' – ' + lab : ''), title: lab, onclick: () => { set(on ? undefined : v); draw(); } },
          h('b', {}, String(v)), q.type === 'likert' || (q.labels && q.labels.length === 5) ? h('small', {}, lab) : false);
      }));
      draw();
      box.append(title, row);
      // End labels under the scale: always for 0-10 and 1-7; for the labelled 1-5 scales only on phones, where the per-button words are hidden.
      const labelled = q.type === 'likert' || (q.labels && q.labels.length === 5);
      box.append(h('div', { class: 'ends' + (labelled ? ' lk' : '') }, h('span', {}, labelled ? ends[0] : ends[0]), h('span', {}, labelled ? ends[ends.length - 1] : ends[1])));
    } else if (q.type === 'number') {
      const inp = h('input', { type: 'text', inputmode: 'decimal', maxlength: '7', placeholder: q.unit || '', 'aria-labelledby': 'qt-' + q.id, value: answers[q.id] != null ? String(answers[q.id]) : '' });
      const err = h('small', { class: 'qerr' });
      inp.addEventListener('input', () => { const t = inp.value.trim().replace(',', '.'); if (!t) { err.textContent = ''; return set(undefined); } const n = Number(t); if (!Number.isFinite(n) || n < (q.min ?? 0) || n > (q.max ?? 1e6)) { err.textContent = 'Enter a number from ' + (q.min ?? 0) + ' to ' + (q.max ?? 1e6) + '.'; return; } err.textContent = ''; set(Math.round(n * 100) / 100); });
      box.append(title, h('div', { class: 'numrow' }, inp, q.unit ? h('span', {}, q.unit) : false), err);
    } else if (q.type === 'text' || q.type === 'email') {
      const inp = h(q.type === 'text' ? 'textarea' : 'input', { type: q.type === 'email' ? 'email' : null, rows: q.type === 'text' ? '2' : null, maxlength: String(q.max || 120), autocomplete: q.type === 'email' ? 'email' : 'off', 'aria-labelledby': 'qt-' + q.id, class: 'qin' });
      inp.value = answers[q.id] || '';
      inp.addEventListener('input', () => set(inp.value.trim()));
      box.append(title, inp);
    } else if (q.type === 'check') {
      const c = h('input', { type: 'checkbox', id: 'qc-' + q.id }); c.checked = answers[q.id] === true;
      c.addEventListener('change', () => set(c.checked ? true : undefined));
      box.append(h('label', { class: 'check qcheck', for: 'qc-' + q.id }, c, h('span', {}, q.text)));
    }
    return box;
  }

  /** A whole section of the questionnaire, with Back/Next. */
  function sectionPage(sec, answers, likertLabels, { skip = [], onBack, onNext, step, steps }) {
    const qs = sec.questions.filter((q) => !skip.includes(q.id));
    return h('div', { class: 'stage' },
      progress(step, steps),
      h('h2', {}, sec.title), sec.intro ? h('p', { class: 'lead' }, sec.intro) : false,
      ...qs.map((q) => question(q, answers, () => {}, likertLabels)),
      h('p', { class: 'note' }, 'Every question is optional: skip what you do not want to answer.'),
      h('div', { class: 'btns' }, onBack ? h('button', { type: 'button', class: 'ghost', onclick: onBack }, 'Back') : false, h('button', { type: 'button', onclick: onNext }, 'Next')));
  }
  function progress(step, steps) {
    if (step == null) return false;
    return h('div', { class: 'progress', 'aria-label': 'Step ' + step + ' of ' + steps }, h('i', { style: 'width:' + Math.round((step / steps) * 100) + '%' }), h('span', {}, step + ' / ' + steps), h('span', { id: 'savestate', class: 'savestate ' + (status || '') }, status === 'saved' ? 'Answers saved' : status === 'error' ? 'Not saved yet, will retry' : ''));
  }

  window.SZStudy = { h, session, save, reset, questions, question, sectionPage, progress, persist };
})();
