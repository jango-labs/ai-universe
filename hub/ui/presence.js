// Presence mark: a static constellation mark whose state mirrors REAL activity (in-flight requests to the Hub), nothing else.
// The previous particle orb (continuous canvas animation in the working header) was removed by the design-system pilot.
let inflight = 0, state = 'idle', timer;
const orbs = new Set();
function set(next) { state = next; orbs.forEach((o) => o.apply(next)); }
export function begin() { inflight++; clearTimeout(timer); if (state !== 'processing') set('processing'); }
export function end(failed) {
  inflight = Math.max(0, inflight - 1);
  if (failed) { set('error'); clearTimeout(timer); timer = setTimeout(() => inflight === 0 && set('idle'), 8000); return; }
  if (inflight === 0 && state !== 'error') { set('complete'); clearTimeout(timer); timer = setTimeout(() => inflight === 0 && set('idle'), 1600); }
}

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

export function orb(size = 44) {
  const wrap = document.createElement('span');
  wrap.className = 'presence'; wrap.dataset.state = state; wrap.setAttribute('aria-hidden', 'true');
  wrap.style.cssText = `width:${size}px;height:${size}px`;
  const svg = el('svg', { viewBox: '0 0 40 40', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round' });
  svg.append(el('circle', { cx: 20, cy: 20, r: 3, fill: 'currentColor', stroke: 'none' }), el('circle', { cx: 20, cy: 20, r: 9, opacity: '.55' }), el('circle', { class: 'ring', cx: 20, cy: 20, r: 16, opacity: '.35', 'stroke-dasharray': '6 5' }),
    el('circle', { cx: 29, cy: 12, r: 1.6, fill: 'currentColor', stroke: 'none', opacity: '.8' }), el('circle', { cx: 9, cy: 23, r: 1.4, fill: 'currentColor', stroke: 'none', opacity: '.6' }));
  wrap.append(svg);
  const label = document.createElement('span'); label.className = 'visually-hidden'; label.setAttribute('role', 'status'); label.setAttribute('aria-live', 'polite'); wrap.append(label);
  orbs.add({ apply(s) { wrap.dataset.state = s; label.textContent = s === 'processing' ? 'Working' : s === 'complete' ? 'Done' : s === 'error' ? 'Something went wrong' : ''; } });
  return wrap;
}
