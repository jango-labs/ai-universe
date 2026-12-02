// Small animated weather pictures, drawn as SVG with the DOM (no raw HTML). The movement is plain CSS (see app.css, ".wx-") and
// stops for anyone whose device asks for reduced motion.
const NS = 'http://www.w3.org/2000/svg';

function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const k of kids) if (k) el.append(k);
  return el;
}

const sun = (cx = 32, cy = 32, r = 11) => s('g', { class: 'wx-sun' },
  s('g', { class: 'wx-rays' }, ...Array.from({ length: 8 }, (_, i) => s('line', { x1: cx, y1: cy - r - 5, x2: cx, y2: cy - r - 11, transform: `rotate(${i * 45} ${cx} ${cy})`, 'stroke-linecap': 'round' }))),
  s('circle', { cx, cy, r, class: 'wx-sun-disc' }));

const moon = () => s('g', { class: 'wx-moon-g' },
  s('path', { class: 'wx-moon', d: 'M40 14a18 18 0 1 0 12 30A15 15 0 0 1 40 14z' }),
  s('circle', { class: 'wx-star', cx: 18, cy: 16, r: 1.6 }), s('circle', { class: 'wx-star wx-star2', cx: 50, cy: 18, r: 1.3 }), s('circle', { class: 'wx-star wx-star3', cx: 12, cy: 38, r: 1.2 }));

const cloud = (dy = 0, cls = 'wx-cloud') => s('path', { class: cls, transform: `translate(0 ${dy})`, d: 'M20 46a9 9 0 0 1-1-18 12 12 0 0 1 23-3 10 10 0 0 1 4 21z' });
const drops = (n = 3, heavy = false) => s('g', { class: 'wx-drops' }, ...Array.from({ length: n }, (_, i) => s('line', { class: `wx-drop${heavy ? ' wx-heavy' : ''}`, x1: 22 + i * 10, y1: 50, x2: 19 + i * 10, y2: 58, style: `animation-delay:${i * 0.25}s`, 'stroke-linecap': 'round' })));
const flakes = () => s('g', {}, ...Array.from({ length: 4 }, (_, i) => s('circle', { class: 'wx-flake', cx: 21 + i * 8, cy: 53, r: 2, style: `animation-delay:${i * 0.4}s` })));
const bolt = () => s('polygon', { class: 'wx-bolt', points: '34,44 26,56 32,56 29,64 40,50 34,50 38,44' });
const fog = () => s('g', {}, ...[26, 36, 46].map((y, i) => s('line', { class: 'wx-fog', x1: 14, y1: y, x2: 50, y2: y, style: `animation-delay:${i * 0.8}s`, 'stroke-linecap': 'round' })));

/** What kind of picture a WMO weather code gets. */
export function kindOf(code, night = false) {
  if (code === null || code === undefined) return 'unknown';
  if (code === 0) return night ? 'moon' : 'sun';
  if (code === 1) return night ? 'moon-cloud' : 'sun-cloud';
  if (code === 2) return night ? 'moon-cloud' : 'sun-cloud';
  if (code === 3) return 'cloud';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 51 && code <= 57) return 'drizzle';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  return 'cloud';
}

const LABEL = { sun: 'Clear', moon: 'Clear night', 'sun-cloud': 'Partly cloudy', 'moon-cloud': 'Partly cloudy night', cloud: 'Overcast', fog: 'Fog', drizzle: 'Drizzle', rain: 'Rain', snow: 'Snow', storm: 'Thunderstorm', unknown: 'No forecast' };

/** An animated weather picture. `size` is in pixels. */
export function weatherIcon(code, { night = false, size = 48 } = {}) {
  const kind = kindOf(code, night);
  const body = {
    sun: () => [sun()],
    moon: () => [moon()],
    'sun-cloud': () => [sun(24, 24, 9), cloud(4)],
    'moon-cloud': () => [s('g', { transform: 'translate(-6 -6) scale(.8)' }, moon()), cloud(4)],
    cloud: () => [cloud(0, 'wx-cloud wx-cloud-dark'), s('path', { class: 'wx-cloud wx-cloud-back', d: 'M12 36a7 7 0 0 1 1-13 9 9 0 0 1 17-2', transform: 'translate(0 2)' })],
    fog: () => [cloud(-6), fog()],
    drizzle: () => [cloud(-4), drops(3)],
    rain: () => [cloud(-4, 'wx-cloud wx-cloud-dark'), drops(4, true)],
    snow: () => [cloud(-4), flakes()],
    storm: () => [cloud(-6, 'wx-cloud wx-cloud-dark'), bolt(), drops(2, true)],
    unknown: () => [cloud(0, 'wx-cloud wx-cloud-faint')],
  }[kind]();
  const svg = s('svg', { viewBox: '0 0 64 64', width: size, height: size, class: `wx-icon wx-${kind}`, role: 'img', 'aria-label': LABEL[kind] }, ...body);
  return svg;
}

export const iconLabel = (code, night = false) => LABEL[kindOf(code, night)];
