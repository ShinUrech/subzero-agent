// Insights above the list: what you pay per month and year, what is coming up, and a stacked column chart of the next months per subscription.
// Pure DOM/SVG, no library. Everything is computed in the browser from the subscriptions already on the page.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  // Colours come from CSS custom properties (dash.css: --ser-1..8, --ser-other on .ins; --ink, --ink2, --hair from tokens.css), read once per render with getComputedStyle,
  // because SVG attributes cannot reliably resolve var(). dash.css must be loaded (it always is with this script).
  // Series ramp, in fixed order: brand blue, sky, ink, slate, green and tints/shades of those; each >= 3:1 on white (marks) and neighbours differ in lightness.
  // Past 8 subscriptions the smallest fold into "Other". Names stay in the legend, the tooltip and the table, so colour is never the only cue.
  const SLOTS = ['--ser-1', '--ser-2', '--ser-3', '--ser-4', '--ser-5', '--ser-6', '--ser-7', '--ser-8'];
  const tokens = (host) => { const cs = getComputedStyle(host); return (name) => cs.getPropertyValue(name).trim(); };
  // colour of a swatch: set through CSSOM (a style="" attribute is blocked by the CSP: style-src 'self')
  const swatch = (color) => { const i = document.createElement('i'); i.style.background = color; return i; };
  const el = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v); }
    for (const c of kids.flat()) { if (c === false || c == null) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
    return e;
  };
  const sv = (tag, props = {}, ...kids) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(props)) if (v != null && v !== false) e.setAttribute(k, v);
    for (const c of kids) e.append(c);
    return e;
  };

  // ---- dates ----
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const parse = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const addMonths = (d, n) => { const r = new Date(d.getFullYear(), d.getMonth() + n, 1); r.setDate(Math.min(d.getDate(), new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate())); return r; };
  const stepOf = (s) => (s.cycle === 'year' ? 12 : 1);
  const monthly = (s) => (s.cycle === 'year' ? s.amount / 12 : s.amount);
  /** Every charge of a dated subscription from today up to (and including) `end`. */
  const charges = (s, today, end) => {
    const last = parse(s.lastCharge); if (!last) return [];
    const out = []; let k = 1, d = addMonths(last, stepOf(s) * k);
    for (let i = 0; i < 500 && d < today; i++) d = addMonths(last, stepOf(s) * ++k);   // skip the ones already past
    for (let i = 0; i < 60 && d <= end; i++) { out.push(d); d = addMonths(last, stepOf(s) * ++k); }
    return out;
  };

  // ---- axis ----
  const niceStep = (max, n) => { const raw = max / n, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };

  let months = 6;
  // Paid: not marked cancelled, or marked cancelled but a later statement still shows a charge after that day (stillCharged, set in app.js).
  const paying = (s) => !s.cancelled || !!s.stillCharged;

  function compute(subs, today, tok) {
    const active = subs.filter(paying);
    const ranked = [...active].sort((a, b) => monthly(b) - monthly(a));
    const top = new Set(ranked.slice(0, SLOTS.length));
    const series = active.filter((s) => top.has(s)).map((s, i) => ({ key: s.name, color: tok(SLOTS[i]), subs: [s] }));
    const rest = active.filter((s) => !top.has(s));
    if (rest.length) series.push({ key: 'Other', color: tok('--ser-other'), subs: rest });
    const first = new Date(today.getFullYear(), today.getMonth(), 1);
    const labels = Array.from({ length: 12 }, (_, i) => addMonths(first, i));
    const end = new Date(first.getFullYear(), first.getMonth() + months, 0);
    let approx = false;
    const grid = series.map((sr) => labels.slice(0, months).map((m) => {
      let sum = 0;
      for (const s of sr.subs) {
        if (parse(s.lastCharge)) { for (const d of charges(s, today, end)) if (d.getFullYear() === m.getFullYear() && d.getMonth() === m.getMonth()) sum += s.amount; }
        else { sum += monthly(s); if (s.cycle === 'year') approx = true; }   // no date known: counted evenly
      }
      return sum;
    }));
    return { active, series, grid, labels: labels.slice(0, months), approx };
  }

  function chart(model, ctx, host, tok) {
    const { series, grid, labels } = model, n = labels.length;
    const totals = labels.map((_, c) => grid.reduce((a, row) => a + row[c], 0));
    const W = Math.max(300, Math.round(ctx.width || 640)), H = 250, L = 44, R = 8, T = 24, B = 30, pw = W - L - R, ph = H - T - B;
    const step = niceStep(Math.max(...totals, 1) * 1.05, 4), top = Math.ceil((Math.max(...totals, 1) * 1.05) / step) * step;
    const y = (v) => T + ph - (v / top) * ph, band = pw / n, bw = Math.min(24, band * 0.6);
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ins-svg', role: 'group', 'aria-label': 'Spending per month for the next ' + n + ' months, by subscription' });
    for (let v = 0; v <= top + 1e-9; v += step) {
      svg.append(sv('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: tok('--hair'), 'stroke-width': 1 }));
      const t = sv('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', fill: tok('--ink2'), 'font-size': 12 }); t.textContent = String(Math.round(v)); svg.append(t);
    }
    const tip = el('div', { class: 'ins-tip', hidden: '' });
    const showTip = (c, cx) => {
      const rows = series.map((sr, i) => ({ sr, v: grid[i][c] })).filter((r) => r.v > 0.005).sort((a, b) => b.v - a.v);
      tip.replaceChildren(el('b', {}, labels[c].toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })), el('div', { class: 'ins-tv' }, ctx.money(totals[c])),
        ...rows.map((r) => el('div', { class: 'ins-tr' }, swatch(r.sr.color), el('span', {}, r.sr.key), el('b', {}, ctx.money(r.v)))));
      tip.hidden = false;
      const box = host.getBoundingClientRect(), sb = svg.getBoundingClientRect(), px = sb.left - box.left + (cx / W) * sb.width;
      tip.style.left = Math.max(4, Math.min(px - tip.offsetWidth / 2, box.width - tip.offsetWidth - 4)) + 'px';
    };
    // added while a finger's tip is open (the same function is added only once), removed by the first touch outside the chart
    const away = (e) => { if (svg.contains(e.target)) return; tip.hidden = true; document.removeEventListener('pointerdown', away, true); };
    labels.forEach((m, c) => {
      const cx = L + band * c + band / 2; let base = 0;
      const g = sv('g', { class: 'ins-col' });
      const segs = grid.map((row, i) => ({ v: row[c], color: series[i].color })).filter((s) => s.v > 0.005);
      segs.forEach((s, i) => {
        const y1 = y(base + s.v), y0 = y(base), h = Math.max(y0 - y1 - (i ? 2 : 0), 1), yy = y0 - h, x = cx - bw / 2, r = i === segs.length - 1 ? Math.min(4, h) : 0;
        // 2px surface gap between segments; 4px rounded data-end on the top segment only
        g.append(sv('path', { fill: s.color, d: r ? `M${x},${yy + h}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + bw - r}Q${x + bw},${yy} ${x + bw},${yy + r}V${yy + h}Z` : `M${x},${yy}H${x + bw}V${yy + h}H${x}Z` }));
        base += s.v;
      });
      if (totals[c] > 0.005 && (band >= 30 || totals[c] === Math.max(...totals))) { const t = sv('text', { x: cx, y: y(totals[c]) - 6, 'text-anchor': 'middle', fill: tok('--ink'), 'font-size': 13, 'font-weight': 600 }); t.textContent = String(Math.round(totals[c])); g.append(t); }
      const lab = sv('text', { x: cx, y: H - 10, 'text-anchor': 'middle', fill: tok('--ink2'), 'font-size': 12 }); lab.textContent = m.toLocaleDateString('en-GB', { month: band < 34 ? 'narrow' : 'short' }); g.append(lab);
      // the hit target is the whole column band, much bigger than the bar
      const hit = sv('rect', { x: L + band * c, y: T, width: band, height: ph + B, fill: 'transparent', tabindex: 0, 'aria-label': m.toLocaleDateString('en-GB', { month: 'long' }) + ': ' + ctx.money(totals[c]) });
      hit.addEventListener('pointermove', () => showTip(c, cx)); hit.addEventListener('focus', () => showTip(c, cx));
      // a mouse shows the tip while it is over the month; a finger has no hover: a tap shows it, a tap on another month moves it, a second tap on the same month
      // or a touch anywhere outside the chart hides it. A touch that turns into a scroll gets pointercancel from the browser, so a swipe over the chart leaves no tip.
      hit.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') return; if (!tip.hidden && tip.dataset.col === String(c)) { tip.hidden = true; return; } showTip(c, cx); tip.dataset.col = String(c); document.addEventListener('pointerdown', away, true); });
      hit.addEventListener('pointercancel', () => { tip.hidden = true; });
      hit.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') tip.hidden = true; }); hit.addEventListener('blur', () => { tip.hidden = true; });
      g.append(hit); svg.append(g);
    });
    return { svg, tip };
  }

  function render(host, subs, ctx) {
    if (!host) return;
    const active = (subs || []).filter(paying);
    if (!active.length) { host.hidden = true; host.replaceChildren(); return; }
    host.hidden = false;
    const today = startOfDay(new Date()), tok = tokens(host), model = compute(subs, today, tok), money = ctx.money;
    const perMonth = active.reduce((a, s) => a + monthly(s), 0), cancelled = subs.filter((s) => s.cancelled && !s.stillCharged);
    const dated = active.flatMap((s) => charges(s, today, addMonths(today, 1)).map((d) => ({ s, d }))).sort((a, b) => a.d - b.d);
    const nextAll = active.flatMap((s) => charges(s, today, addMonths(today, 24)).slice(0, 1).map((d) => ({ s, d }))).sort((a, b) => a.d - b.d)[0];
    const big = [...active].sort((a, b) => monthly(b) - monthly(a))[0];
    const day = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const inDays = (d) => { const n = Math.round((d - today) / 864e5); return n <= 0 ? 'today' : n === 1 ? 'tomorrow' : 'in ' + n + ' days'; };
    const tile = (label, value, sub) => el('div', { class: 'ins-tile' }, el('small', {}, label), el('b', {}, value), sub ? el('span', {}, sub) : false);

    const figure = el('figure', { class: 'ins-fig' });
    const cs = getComputedStyle(host), width = host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const { svg, tip } = chart(model, { money, width }, figure, tok);
    const toggle = el('div', { class: 'ins-range', role: 'group', 'aria-label': 'Time range' }, [3, 6, 12].map((m) => el('button', { type: 'button', class: 'opt' + (m === months ? ' on' : ''), 'aria-pressed': String(m === months), onclick: () => { months = m; wrapped(host, subs, ctx); } }, m + ' months')));
    const legend = el('ul', { class: 'ins-legend' }, model.series.map((sr) => el('li', {}, swatch(sr.color), sr.key, el('small', {}, ' ' + money(sr.subs.reduce((a, s) => a + monthly(s), 0)) + '/mo'))));
    const table = el('details', { class: 'ins-table' }, el('summary', {}, 'Show as a table'),
      el('div', { class: 'ins-scroll' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Subscription'), model.labels.map((m) => el('th', { class: 'num' }, m.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }))))),
        el('tbody', {}, model.series.map((sr, i) => el('tr', {}, el('td', {}, sr.key), model.grid[i].map((v) => el('td', { class: 'num' }, v ? v.toFixed(2) : '–')))),
          el('tr', { class: 'tot' }, el('td', {}, 'Total'), model.labels.map((_, c) => el('td', { class: 'num' }, model.grid.reduce((a, row) => a + row[c], 0).toFixed(2))))))));
    figure.append(el('figcaption', { class: 'ins-cap' }, el('b', {}, 'What you will pay, month by month'), toggle), el('div', { class: 'ins-plot' }, svg, tip), legend,
      el('p', { class: 'ins-note' }, 'Only active subscriptions. Dates are projected from the last charge' + (model.approx ? '; yearly ones without a known date are spread over the months.' : '.')), table);

    host.replaceChildren(
      ...(ctx.note ? [el('p', { class: 'ins-note ins-cur' }, ctx.note)] : []),   // (replaceChildren would print a bare false) e.g. rows in another currency left out (app.js): amounts are only added up within one currency
      el('div', { class: 'ins-tiles' },
        tile('Per month', money(perMonth), active.length + (active.length === 1 ? ' subscription' : ' subscriptions')),
        tile('Per year', money(perMonth * 12), 'if nothing changes'),
        nextAll ? tile('Next charge', money(nextAll.s.amount), nextAll.s.name + ' · ' + day(nextAll.d) + ' (' + inDays(nextAll.d) + ')') : tile('Next charge', '–', 'No dates known yet'),
        cancelled.length ? tile('Saved by cancelling (estimate)', money(cancelled.reduce((a, s) => a + monthly(s) * 12, 0)), 'per year, if the ' + cancelled.length + (cancelled.length === 1 ? ' subscription' : ' subscriptions') + ' you marked cancelled ' + (cancelled.length === 1 ? 'is' : 'are') + ' not charged again')
          : tile('Biggest cost', big.name, Math.round((monthly(big) / perMonth) * 100) + '% of your monthly total')),
      figure,
      el('div', { class: 'ins-up' }, el('b', {}, 'Coming up in the next 30 days'),
        dated.length ? el('ul', {}, dated.slice(0, 6).map((x) => el('li', {}, el('span', { class: 'ins-d' }, day(x.d)), el('span', { class: 'ins-n' }, x.s.name), el('span', { class: 'ins-a' }, money(x.s.amount)))))
          : el('p', { class: 'ins-note' }, 'Nothing is due in the next 30 days.')));
  }

  let last = null, timer = 0;
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => { if (last && !last[0].hidden) render(...last); }, 150); });
  const wrapped = (host, subs, ctx) => { last = [host, subs, ctx]; render(host, subs, ctx); };
  window.SZInsights = { render: wrapped };
})();
