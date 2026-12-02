// Small helpers. Everything is built with the DOM (textContent), never with raw HTML,
// so text that came from email, calendars or the web can never run as code.

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'open') el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
export const $ = (sel, root = document) => root.querySelector(sel);

export function pill(text, kind = 'gray') { return h('span', { class: `pill ${kind}` }, text); }

export function levelPill(level) {
  const map = {
    READ: ['Looks only', 'green'], PREPARE: ['Prepares a draft', 'blue'], CONFIRM: ['Asks you first', 'amber'],
    CONFIRM_ALWAYS: ['Always asks you', 'red'], DISABLED: ['Switched off', 'gray'],
  };
  const [t, k] = map[level] || [level, 'gray'];
  return pill(t, k);
}

let toastTimer;
export function toast(msg, kind = 'ok') {
  let t = document.getElementById('toast');
  if (!t) { t = h('div', { id: 'toast', role: 'status' }); document.body.append(t); }
  t.className = `toast ${kind} show`;
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), kind === 'error' ? 8000 : 4000);
}

/** Gives every form control an accessible name when a view left it without one (placeholder, wrapping label, or the text just before it). Applied after each render. */
export function nameControls(root = document) {
  for (const el of root.querySelectorAll('input:not([type=hidden]),select,textarea')) {
    if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || (el.labels && el.labels.length) || el.title) continue;
    let name = el.getAttribute('placeholder') || '';
    if (!name) { const prev = el.previousElementSibling; if (prev && prev.textContent && prev.textContent.trim().length < 70 && !prev.querySelector('input,select,textarea')) name = prev.textContent.trim(); }
    if (!name) { const wrap = el.parentElement; const t = [...(wrap?.childNodes ?? [])].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim())[0]; if (t && t.length < 70) name = t; }
    if (!name) name = el.type === 'time' ? 'Time' : el.type === 'date' ? 'Date' : el.type === 'number' ? 'Number' : el.type === 'checkbox' ? 'Option' : 'Field';
    el.setAttribute('aria-label', name.replace(/\s+/g, ' ').slice(0, 80));
  }
}

export function modal({ title, body, actions }) {
  // Native modal dialog: focus moves in, Tab is contained, Esc closes, focus returns to the opener. Keeps the .backdrop class so existing
  // code that removes `.backdrop` still works.
  const opener = document.activeElement;
  const id = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  const back = h('dialog', { class: 'backdrop', 'aria-labelledby': id });
  let closed = false;
  const close = () => { if (closed) return; closed = true; if (back.open) back.close(); back.remove(); if (opener && opener.isConnected) opener.focus(); };
  const box = h('div', { class: 'modal' },
    h('h3', { id }, title),
    h('div', { class: 'modal-body' }, body),
    h('div', { class: 'modal-actions' }, (actions || []).map((a, i) => h('button', { class: `btn ${a.kind || ''}`, autofocus: i === 0 || null,   // the first action is the safe one ("Not now" / "Close"), never the approving button
       onclick: async (e) => { e.target.disabled = true; try { await a.run?.(close); } finally { if (a.close !== false) close(); else e.target.disabled = false; } } }, a.label))),
  );
  back.append(box);
  back.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.body.append(back);
  nameControls(back);
  back.showModal();
  return close;
}

export function when(iso, tz) {
  if (!iso) return '';
  try { return new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)); } catch { return iso; }
}

export function ago(iso) {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export const field = (label, input, help) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), input, help ? h('span', { class: 'help' }, help) : null);
export const card = (title, ...kids) => h('section', { class: 'card' }, title ? h('h3', {}, title) : null, ...kids);
export const empty = (text) => h('p', { class: 'muted' }, text);

// Times from the Hub arrive as 24-hour "18:30". They are shown the way the owner chose (12-hour by default).
let timeFormat = '12h';
export const setTimeFormat = (f) => { timeFormat = f === '24h' ? '24h' : '12h'; };
export const getTimeFormat = () => timeFormat;
export function clock(t) {
  if (!t || !/^\d{1,2}:\d{2}/.test(t)) return t || '';
  const [h, m] = t.split(':').map(Number);
  if (timeFormat === '24h') return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The animated AI Universe mark (see universe.css), built with createElementNS (no innerHTML). */
export function aiuLogo(size = 28) {
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const svg = mk('svg', { class: 'uni-logo', viewBox: '0 0 64 64', width: size, height: size, 'aria-hidden': 'true', focusable: 'false' });
  const g = mk('g', { fill: 'none', 'stroke-width': '3' });
  g.append(mk('ellipse', { class: 'orbit orbit-a', cx: 32, cy: 32, rx: 25, ry: 10, stroke: 'currentColor', transform: 'rotate(-24 32 32)' }), mk('ellipse', { class: 'orbit orbit-b', cx: 32, cy: 32, rx: 25, ry: 10, stroke: '#a78bfa', transform: 'rotate(36 32 32)' }));
  svg.append(g, mk('circle', { class: 'core', cx: 32, cy: 32, r: 5, fill: '#8b5cf6' }));
  return svg;
}
