/* SZSheet: the one dialog of the product. Below 560px a bottom sheet, wider a centred card. Loaded after sheet-motion.css; no framework, no inline script.
 *
 *   const h = SZSheet.open(contentEl, { dismissable = true, onClose, label });   // contentEl: a Node, a fragment, or an array of nodes
 *   h.close(); h.el;                  // h.el is the dialog (#modal)
 *   SZSheet.close(); SZSheet.setDismissable(bool); SZSheet.isOpen
 *
 * DOM contract (kept from app.js): #veil (the .veil, `hidden` when closed) > #modal (.modal, role=dialog). Both are adopted from the page when they exist, created otherwise.
 * open() while a sheet is open swaps the content in place (no new animation; the opener stays; the previous onClose is dropped, the new options win).
 * onClose(reason) runs once, when closing starts: reason is 'esc' | 'scrim' | 'drag' | 'api'. Focus is back on the opener and the page is live again at that moment.
 * Motion: Web Animations API, transform and opacity only, always from the value that is on screen now (a grab or a close during opening reverses cleanly, the velocity
 * is carried over). Easing and durations come from tokens.css (--spring, --d-sheet, --d-sheet-out); a drag release uses a spring generated from the finger's velocity.
 * Reduced motion: opacity cross-fade only. window.SZ_SHEET_INSTANT = true (set by an init script) or <html data-sheet-instant> skips all motion (tests). */
(() => {
  'use strict';
  const doc = document, root = doc.documentElement;
  const mq = (q) => matchMedia(q).matches;
  const reduced = () => mq('(prefers-reduced-motion: reduce)');
  const phone = () => mq('(max-width: 560px)');
  const instant = () => window.SZ_SHEET_INSTANT === true || root.hasAttribute('data-sheet-instant');
  const tok = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  const ms = (name, fallback) => { const v = tok(name), n = parseFloat(v); return Number.isNaN(n) ? fallback : /ms$/.test(v) ? n : /s$/.test(v) ? n * 1000 : n; };
  const LINEAR = !!(window.CSS && CSS.supports && CSS.supports('animation-timing-function', 'linear(0, 1)'));
  const ease = () => { const t = tok('--spring'); return t && CSS.supports('animation-timing-function', t) ? t : 'cubic-bezier(.2,.8,.2,1)'; };
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const make = (cls) => { const n = doc.createElement('div'); n.className = cls; return n; };

  let veil, modal, scrim, grab;
  let state = 'closed';          // 'closed' | 'open' | 'closing'
  let cur = null;                // { dismissable, onClose, handle }
  let opener = null, inerted = [], locked = false, active = false;
  let anims = [], runId = 0, raf = 0, samples = [], drag = null, swallow = null;

  // ---- elements (adopted from index.html / preview.html, or created) ----
  function ensure() {
    if (veil) return;
    veil = doc.getElementById('veil'); modal = doc.getElementById('modal') || (veil && veil.querySelector('.modal'));
    if (!veil || !modal) {
      veil = make('veil'); veil.id = 'veil'; veil.hidden = true;
      modal = make('modal'); modal.id = 'modal'; veil.append(modal); doc.body.append(veil);
    }
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.tabIndex = -1;
    scrim = make('sz-scrim'); scrim.setAttribute('aria-hidden', 'true'); veil.prepend(scrim);
    grab = make('sz-grab'); grab.setAttribute('aria-hidden', 'true');
    veil.classList.add('sz-ready');   // sheet-motion.css only changes the dialog once this class is there
    veil.addEventListener('click', (e) => { if ((e.target === veil || e.target === scrim) && state === 'open' && cur.dismissable) closeSheet('scrim'); });
    modal.addEventListener('pointerdown', onDown);
    modal.addEventListener('pointermove', onMove);
    modal.addEventListener('pointerup', onUp);
    modal.addEventListener('pointercancel', onUp);
    modal.addEventListener('touchmove', (e) => { if (drag && drag.engaged && e.cancelable) e.preventDefault(); }, { passive: false });   // a touch drag must not also scroll or pull-to-refresh
  }

  // ---- on-screen values: read what is painted now, never what was asked for ----
  const matrixOf = (el) => { const t = getComputedStyle(el).transform; if (!t || t === 'none') return { y: 0, s: 1 }; const m = new DOMMatrixReadOnly(t); return { y: m.m42, s: m.a }; };
  const live = () => { const m = matrixOf(modal); return { y: m.y, s: m.s, o: +getComputedStyle(modal).opacity, so: +getComputedStyle(scrim).opacity }; };
  const stopAnims = () => { runId++; for (const a of anims) a.cancel(); anims = []; };

  // velocity of the running animation (px/s, down is positive), from the last frames; used when an animation is interrupted
  const sample = () => { samples.push({ t: performance.now(), y: matrixOf(modal).y }); if (samples.length > 4) samples.shift(); };
  const loop = () => { sample(); raf = anims.length ? requestAnimationFrame(loop) : 0; };
  const sampledVelocity = () => {
    if (!anims.length) return 0;
    sample();
    const last = samples[samples.length - 1];
    for (let i = samples.length - 2; i >= 0; i--) { const dt = last.t - samples[i].t; if (dt >= 8 && dt <= 120) return (last.y - samples[i].y) / dt * 1000; }
    return 0;
  };

  /** A spring as a CSS linear() curve: progress 0 -> 1 over the distance `dist`, starting with `v0` px/s towards (+) or away from (-) the target.
   *  Critically damped (zeta 1) by default: omega is chosen so it has settled after about `duration` ms. Under-damped when the gesture carried momentum. */
  function spring(dist, v0, zeta, duration) {
    const w = 6.64 / (duration / 1000), dt = 1 / 600, pts = [];
    let x = 0, v = v0 / dist, t = 0, end = 1.2;
    for (let i = 0; i < 720; i++) {
      v += (-w * w * (x - 1) - 2 * zeta * w * v) * dt; x += v * dt; t += dt;
      if (i % 10 === 9) pts.push([t, x]);
      if (Math.abs(x - 1) < 0.002 && Math.abs(v) < 0.03) { end = t; break; }
    }
    const body = pts.filter(([tt]) => tt < end).map(([tt, xx]) => xx.toFixed(4) + ' ' + (tt / end * 100).toFixed(2) + '%');
    return { easing: 'linear(0, ' + body.join(', ') + (body.length ? ', ' : '') + '1)', duration: clamp(end * 1000, 120, 1200) };
  }

  /** Animates the dialog and its scrim from what is on screen to 'open' or 'closed'. o.v0: velocity px/s (default: the running animation's), o.ratio: damping, o.fresh: first frame. */
  function go(target, o = {}) {
    const open = target === 'open';
    const mode = instant() ? 'instant' : reduced() ? 'fade' : phone() ? 'phone' : 'card';
    const H = modal.offsetHeight;
    const from = o.fresh ? (mode === 'phone' ? { y: H, s: 1, o: 1, so: 0 } : mode === 'card' ? { y: 0, s: .96, o: 0, so: 0 } : { y: 0, s: 1, o: 0, so: 0 }) : live();
    const v0 = o.v0 !== undefined ? o.v0 : sampledVelocity();
    const rest = open ? { y: 0, s: 1, o: 1, so: 1 }
      : mode === 'phone' ? { y: H, s: 1, o: 1, so: 0 }
      : mode === 'card' ? { y: 0, s: .96, o: 0, so: 0 }
      : { y: from.y, s: 1, o: 0, so: 0 };
    stopAnims(); samples = [];
    if (mode === 'instant') { modal.style.cssText = ''; scrim.style.cssText = ''; if (open) settle(); else finalizeClose(); return; }

    const dist = rest.y - from.y, dur = ms(open ? '--d-sheet' : '--d-sheet-out', open ? 350 : 250);
    let easing = ease(), duration = dur;
    if (LINEAR && mode === 'phone' && Math.abs(v0) > 30 && Math.abs(dist) > 1) ({ easing, duration } = spring(dist, v0, o.ratio || 1, dur));
    const tf = (x) => 'translate3d(0,' + x.y + 'px,0) scale(' + x.s + ')';
    const frame = (x) => (mode === 'fade' ? { opacity: x.o } : { transform: tf(x), opacity: x.o });
    const a = modal.animate([frame(from), frame(rest)], { duration, easing, fill: 'forwards' });
    const b = scrim.animate([{ opacity: from.so }, { opacity: rest.so }], { duration: dur, easing: ease(), fill: 'forwards' });
    anims = [a, b];
    // the animations hold the values now: drop the inline ones set by a drag (a faded drag-dismiss keeps its offset)
    modal.style.opacity = ''; scrim.style.opacity = ''; if (mode !== 'fade' || open) modal.style.transform = '';
    const id = ++runId, done = () => { if (id === runId) { if (open) settle(); else finalizeClose(); } };
    a.onfinish = done;
    setTimeout(() => { if (id === runId) a.finish(); }, duration + 150);   // a hidden tab pauses animations: still end up in the right state
    if (!raf) raf = requestAnimationFrame(loop);
  }

  const settle = () => { stopAnims(); samples = []; modal.style.cssText = ''; scrim.style.cssText = ''; };

  // ---- the page behind: inert, no scroll, no layout shift ----
  const pageRoots = () => { const m = doc.querySelector('main'); return m ? [m] : [...doc.body.children].filter((n) => n !== veil && !/^(SCRIPT|STYLE|LINK)$/.test(n.tagName)); };
  function lockPage() {
    if (!locked) { locked = true; root.style.setProperty('--sz-sbw', Math.max(0, window.innerWidth - root.clientWidth) + 'px'); root.classList.add('sz-lock'); }
    for (const r of pageRoots()) if (!r.inert) { r.inert = true; inerted.push(r); }
  }
  function unlockScroll() { if (locked) { locked = false; root.classList.remove('sz-lock'); root.style.removeProperty('--sz-sbw'); } }
  function releaseInert() { for (const r of inerted) r.inert = false; inerted = []; }

  // ---- keyboard: Escape, Tab trap ----
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';
  const focusables = () => [...modal.querySelectorAll(SEL)].filter((el) => !el.disabled && !el.closest('[hidden],[inert]') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  function onKey(e) {
    if (state !== 'open') return;
    if (e.key === 'Escape') { if (cur.dismissable && !e.isComposing) closeSheet('esc'); return; }
    if (e.key !== 'Tab') return;
    const f = focusables();
    if (!f.length) { e.preventDefault(); modal.focus({ preventScroll: true }); return; }
    const i = f.indexOf(doc.activeElement);
    if (e.shiftKey ? i <= 0 : i === -1 || i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
  }
  const onFocusIn = (e) => { if (state === 'open' && !veil.contains(e.target)) (focusables()[0] || modal).focus({ preventScroll: true }); };
  function activate() { if (active) return; active = true; doc.addEventListener('keydown', onKey); doc.addEventListener('focusin', onFocusIn); }
  function deactivate() { if (!active) return; active = false; doc.removeEventListener('keydown', onKey); doc.removeEventListener('focusin', onFocusIn); }
  const focusIn = () => (modal.querySelector('[autofocus]') || modal).focus({ preventScroll: true });

  // ---- drag down to dismiss (bottom sheet only, dismissable only) ----
  const rubber = (over, dim = 200, c = .55) => (over * dim * c) / (dim + c * over);
  const project = (v, rate = .998) => (v / 1000) * rate / (1 - rate);   // where a flick would come to rest, as scroll deceleration does
  const releaseVelocity = (hist, now) => {
    const last = hist[hist.length - 1];
    if (!last || now - last.t > 80) return 0;   // the finger paused before letting go
    const first = hist.find((p) => last.t - p.t <= 100), dt = last.t - first.t;
    return dt > 4 ? (last.y - first.y) / dt * 1000 : 0;
  };
  function onDown(e) {
    if (swallow) swallow();
    if (state !== 'open' || !cur.dismissable || !phone() || !e.isPrimary || e.button > 0 || drag) return;
    const fromGrab = !!e.target.closest('.sz-grab');
    // a mouse drags by the handle only (text selection); touch and pen also drag the content when it is scrolled to the top
    if (!fromGrab && (e.pointerType === 'mouse' || modal.scrollTop > 0 || e.target.closest('input,textarea,select,[contenteditable="true"]'))) return;
    const y = matrixOf(modal).y;
    drag = { id: e.pointerId, px: e.clientX, py: e.clientY, base: 0, y0: y, y, engaged: false, grab: fromGrab, hist: [{ t: e.timeStamp, y }] };
  }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.py, dx = e.clientX - drag.px;
    if (!drag.engaged) {
      const lim = drag.grab ? 4 : 6;   // hysteresis: a tap is not a drag
      if (Math.abs(dy) < lim && Math.abs(dx) < lim) return;
      if (Math.abs(dx) > Math.abs(dy) || (!drag.grab && dy < 0)) { drag = null; return; }   // sideways, or scrolling the content up: not ours
      // grab: stop whatever is moving where it is, and follow the finger from there (no jump)
      const L = live(); stopAnims(); samples = [];
      modal.style.transform = 'translate3d(0,' + L.y + 'px,0)'; modal.style.opacity = ''; modal.classList.add('sz-dragging');
      try { modal.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      Object.assign(drag, { engaged: true, base: e.clientY, y0: L.y, y: L.y });
    }
    const raw = drag.y0 + (e.clientY - drag.base), H = modal.offsetHeight;
    const y = raw >= 0 ? raw : -rubber(-raw);   // resistance past the top edge
    drag.y = y;
    modal.style.transform = 'translate3d(0,' + y + 'px,0)';
    scrim.style.opacity = String(clamp(1 - Math.max(y, 0) / H, 0, 1));
    drag.hist.push({ t: e.timeStamp, y }); while (drag.hist.length > 2 && e.timeStamp - drag.hist[0].t > 100) drag.hist.shift();
  }
  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag; drag = null;
    if (!d.engaged) return;
    try { modal.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    modal.classList.remove('sz-dragging');
    // the click that follows a drag belongs to the drag
    const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    modal.addEventListener('click', eat, true);
    const rm = () => { modal.removeEventListener('click', eat, true); if (swallow === rm) swallow = null; }; swallow = rm; setTimeout(rm, 60);
    const v = releaseVelocity(d.hist, e.timeStamp);
    // decide from where the momentum would carry it, not from where it was let go
    if (e.type === 'pointerup' && d.y + project(v) > modal.offsetHeight * .5) closeSheet('drag', { v0: Math.max(v, 0) });
    else go('open', { v0: v, ratio: Math.abs(v) > 500 ? .8 : 1 });
  }

  // ---- open / close ----
  const toNodes = (c) => [].concat(c).flat(Infinity).filter((n) => n !== false && n != null).map((n) => (typeof n === 'string' ? doc.createTextNode(n) : n));
  function name(label) {
    modal.removeAttribute('aria-label'); modal.removeAttribute('aria-labelledby');
    if (label) { modal.setAttribute('aria-label', label); return; }
    const h = modal.querySelector('h1,h2,h3');
    if (h) { if (!h.id) h.id = 'modal-title'; modal.setAttribute('aria-labelledby', h.id); }
  }

  function open(content, opts = {}) {
    ensure();
    const was = state;
    if (was !== 'open') opener = doc.activeElement;   // (while closing, focus is already back on the real opener)
    const handle = { el: modal, close: () => { if (cur && cur.handle === handle) closeSheet('api'); }, setDismissable: (b) => { if (cur && cur.handle === handle) setDismissable(b); } };
    cur = { dismissable: opts.dismissable !== false, onClose: opts.onClose, handle };
    modal.dataset.dismissable = String(cur.dismissable);
    modal.replaceChildren(grab, ...toNodes(content)); modal.scrollTop = 0; name(opts.label);
    veil.hidden = false; veil.style.pointerEvents = '';
    state = 'open'; lockPage(); activate();
    if (was !== 'open') go('open', { fresh: was === 'closed' });
    if (was !== 'open' || !modal.contains(doc.activeElement)) focusIn();
    return handle;
  }

  function closeSheet(reason, o) {
    if (state !== 'open') return false;
    const c = cur; state = 'closing'; drag = null; modal.classList.remove('sz-dragging');
    try { if (c.onClose) c.onClose(reason); } catch (err) { console.error(err); }
    if (state !== 'closing' || cur !== c) return true;   // onClose opened something in its place
    deactivate(); releaseInert(); veil.style.pointerEvents = 'none';
    const back = opener; opener = null;
    if (back && back !== doc.body && back.isConnected && !back.closest('[hidden]')) back.focus({ preventScroll: true });
    go('closed', o);
    return true;
  }

  function finalizeClose() {
    stopAnims(); samples = []; modal.style.cssText = ''; scrim.style.cssText = '';
    veil.hidden = true; veil.style.pointerEvents = '';
    unlockScroll(); state = 'closed'; cur = null;
  }

  function setDismissable(b) { if (cur) { cur.dismissable = !!b; modal.dataset.dismissable = String(!!b); if (!b && drag && drag.engaged) { drag = null; modal.classList.remove('sz-dragging'); go('open', { v0: 0 }); } } }

  window.SZSheet = {
    open,
    close: (reason) => closeSheet(reason || 'api'),
    setDismissable,
    get isOpen() { return state === 'open'; },
  };
})();

// The on-screen keyboard. iPadOS and iOS Safari, and Chrome on Android since version 108, shrink only the visual viewport when a keyboard opens: the layout (100dvh,
// a position:fixed veil) keeps its size and the keyboard covers its lower part, so a dialog's field or its Send button could sit under the keyboard. While a dialog is open
// and a keyboard is up, put the visible part of the window into --sz-vv-top / --sz-vv-h; sheet-motion.css fits the veil and the dialog into it. A pinch zoom is not a keyboard.
(() => {
  'use strict';
  const vv = window.visualViewport, root = document.documentElement;
  if (!vv) return;
  let on = false;
  const sync = () => {
    const veil = document.getElementById('veil');
    const modal = document.getElementById('modal');
    // not the agent's live view: a page typed into there must keep its place and size (sheet.css)
    const kb = !!veil && !veil.hidden && !(modal && modal.classList.contains('agent-wide')) && Math.abs(vv.scale - 1) < 0.01 && innerHeight - vv.height > 120;
    if (kb) {
      root.style.setProperty('--sz-vv-h', Math.round(vv.height) + 'px');
      root.style.setProperty('--sz-vv-top', Math.round(vv.offsetTop) + 'px');
      const f = document.activeElement;
      if (!on && f && veil.contains(f) && f.scrollIntoView) requestAnimationFrame(() => f.scrollIntoView({ block: 'nearest' }));   // the field stays in sight in the shorter dialog
    } else if (on) { root.style.removeProperty('--sz-vv-h'); root.style.removeProperty('--sz-vv-top'); }
    on = kb;
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
})();
