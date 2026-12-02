// Small charts drawn with SVG elements (never HTML strings). Colours come from the page's CSS, so light and dark both work.
const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v));
  for (const k of kids.flat()) if (k) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}

const nice = (lo, hi) => {
  if (lo === hi) { lo -= 1; hi += 1; }
  const span = hi - lo, step = 10 ** Math.floor(Math.log10(span / 3)), err = span / 3 / step;
  const s = (err >= 5 ? 5 : err >= 2 ? 2 : 1) * step;
  return { lo: Math.floor(lo / s) * s, hi: Math.ceil(hi / s) * s, step: s };
};
export const fmt = (n, d = 1) => (n === null || n === undefined ? '–' : Math.abs(n) >= 1000 ? Math.round(n).toLocaleString() : String(Math.round(n * 10 ** d) / 10 ** d));
const shortDate = (d, year = false) => { const [y, m, day] = d.split('-'); return `${Number(m)}/${Number(day)}${year ? `/${y.slice(2)}` : ''}`; };

function frame(w, h, label) {
  return svg('svg', { viewBox: `0 0 ${w} ${h}`, class: 'chart', role: 'img', 'aria-label': label, preserveAspectRatio: 'xMidYMid meet' });
}

/** A line over time. `points` = [{date, value, min?, max?}]. Optional `baseline` draws a dashed usual line, `goal` a goal line. */
export function lineChart({ points, unit = '', label = 'Chart', baseline = null, goal = null, height = 220 }) {
  const W = 640, H = height, L = 46, R = 12, T = 12, B = 28;
  const s = frame(W, H, label);
  if (!points.length) { s.append(svg('text', { x: W / 2, y: H / 2, class: 'ch-text', 'text-anchor': 'middle' }, 'No data in this period')); return s; }
  const vals = points.flatMap((p) => [p.value, p.min ?? p.value, p.max ?? p.value]).concat(baseline !== null ? [baseline] : [], goal !== null ? [goal] : []);
  const { lo, hi, step } = nice(Math.min(...vals), Math.max(...vals));
  const x0 = Date.parse(points[0].date), x1 = Date.parse(points[points.length - 1].date);
  const X = (d) => L + (x1 === x0 ? (W - L - R) / 2 : ((Date.parse(d) - x0) / (x1 - x0)) * (W - L - R));
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  for (let v = lo; v <= hi + 1e-9; v += step) {
    s.append(svg('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: 'ch-grid' }), svg('text', { x: L - 6, y: Y(v) + 4, class: 'ch-text', 'text-anchor': 'end' }, fmt(v)));
  }
  const idx = [0, Math.floor((points.length - 1) / 2), points.length - 1].filter((v, i, a) => a.indexOf(v) === i);
  const years = points[0].date.slice(0, 4) !== points[points.length - 1].date.slice(0, 4);
  for (const i of idx) s.append(svg('text', { x: X(points[i].date), y: H - 8, class: 'ch-text', 'text-anchor': i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle' }, shortDate(points[i].date, years)));
  if (points.some((p) => p.min !== undefined)) {
    const top = points.map((p) => `${X(p.date)},${Y(p.max ?? p.value)}`), bot = points.map((p) => `${X(p.date)},${Y(p.min ?? p.value)}`).reverse();
    s.append(svg('polygon', { points: [...top, ...bot].join(' '), class: 'ch-band' }));
  }
  if (baseline !== null) s.append(svg('line', { x1: L, x2: W - R, y1: Y(baseline), y2: Y(baseline), class: 'ch-base' }), svg('text', { x: W - R, y: Y(baseline) - 4, class: 'ch-text', 'text-anchor': 'end' }, 'your usual'));
  if (goal !== null) s.append(svg('line', { x1: L, x2: W - R, y1: Y(goal), y2: Y(goal), class: 'ch-goal' }), svg('text', { x: W - R, y: Y(goal) - 4, class: 'ch-text', 'text-anchor': 'end' }, 'goal'));
  const line = points.map((p) => `${X(p.date)},${Y(p.value)}`).join(' ');
  if (points.length > 1) s.append(svg('polygon', { points: `${X(points[0].date)},${Y(lo)} ${line} ${X(points[points.length - 1].date)},${Y(lo)}`, class: 'ch-area' }));
  s.append(svg('polyline', { points: line, class: 'ch-line' }));
  const dots = points.length <= 60;
  for (const p of points) s.append(svg('circle', { cx: X(p.date), cy: Y(p.value), r: dots ? 3.2 : 6, class: dots ? 'ch-dot' : 'ch-hit' }, svg('title', {}, `${p.date}: ${fmt(p.value, 2)} ${unit}`)));
  const last = points[points.length - 1];
  s.append(svg('circle', { cx: X(last.date), cy: Y(last.value), r: 4.5, class: 'ch-last' }));
  return s;
}

/** Bars over time. `bars` = [{label, value, parts?: [{value, cls}]}]. */
export function barChart({ bars, unit = '', label = 'Chart', goal = null, height = 220 }) {
  const W = 640, H = height, L = 46, R = 12, T = 12, B = 28;
  const s = frame(W, H, label);
  if (!bars.length) { s.append(svg('text', { x: W / 2, y: H / 2, class: 'ch-text', 'text-anchor': 'middle' }, 'No data in this period')); return s; }
  const top = Math.max(...bars.map((b) => b.value), goal ?? 0);
  const { hi, step } = nice(0, top * 1.05 || 1);
  const Y = (v) => T + (1 - v / hi) * (H - T - B);
  for (let v = 0; v <= hi + 1e-9; v += step) s.append(svg('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: 'ch-grid' }), svg('text', { x: L - 6, y: Y(v) + 4, class: 'ch-text', 'text-anchor': 'end' }, fmt(v)));
  const slot = (W - L - R) / bars.length, bw = Math.max(Math.min(slot * 0.72, 28), 2);
  bars.forEach((b, i) => {
    const x = L + slot * i + (slot - bw) / 2;
    let y = Y(0);
    for (const part of b.parts || [{ value: b.value, cls: 'ch-bar' }]) {
      const h = Math.max(Y(0) - Y(part.value), 0);
      y -= h;
      s.append(svg('rect', { x, y, width: bw, height: h, rx: 2, class: part.cls }, svg('title', {}, `${b.label}: ${part.name ? `${part.name} ` : ''}${fmt(part.value, 1)} ${unit}`)));
    }
    const every = Math.ceil(bars.length / 8);
    const showLabel = bars.length <= 16 || i % every === 0 || (i === bars.length - 1 && (bars.length - 1) % every >= every / 2);
    if (showLabel) s.append(svg('text', { x: x + bw / 2, y: H - 8, class: 'ch-text', 'text-anchor': 'middle' }, shortDate(b.label, bars[0].label.slice(0, 4) !== bars[bars.length - 1].label.slice(0, 4))));
  });
  if (goal !== null) s.append(svg('line', { x1: L, x2: W - R, y1: Y(goal), y2: Y(goal), class: 'ch-goal' }), svg('text', { x: W - R, y: Y(goal) - 4, class: 'ch-text', 'text-anchor': 'end' }, 'goal'));
  return s;
}

/** A tiny trend line with no axes. */
export function sparkline(values, label = 'Trend') {
  const W = 120, H = 32;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark', role: 'img', 'aria-label': label });
  if (values.length < 2) return s;
  const lo = Math.min(...values), hi = Math.max(...values), span = hi - lo || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * (W - 4) + 2},${H - 3 - ((v - lo) / span) * (H - 6)}`).join(' ');
  s.append(svg('polyline', { points: pts, class: 'ch-line' }), svg('circle', { cx: pts.split(' ').pop().split(',')[0], cy: pts.split(' ').pop().split(',')[1], r: 2.6, class: 'ch-last' }));
  return s;
}

export function legend(items) {
  const wrap = document.createElement('div');
  wrap.className = 'legend';
  for (const [cls, text] of items) {
    const sw = document.createElement('span'); sw.className = `swatch ${cls}`;
    const t = document.createElement('span'); t.textContent = text;
    const item = document.createElement('span'); item.className = 'legend-item'; item.append(sw, t);
    wrap.append(item);
  }
  return wrap;
}
