import { h, clear, toast, setTimeFormat, nameControls, aiuLogo } from './lib.js';
import { api, post } from './api.js';
import * as home from './views/home.js';
import * as agents from './views/agents.js';
import * as chat from './views/chat.js';
import * as approvals from './views/approvals.js';
import * as setup from './views/setup.js';
import * as activity from './views/activity.js';
import * as settings from './views/settings.js';
import * as travel from './views/travel.js';
import * as photography from './views/photography.js';
import * as knowledge from './views/knowledge.js';
import * as meals from './views/meals.js';
import * as house from './views/house.js';
import * as paperwork from './views/paperwork.js';
import * as purchases from './views/purchases.js';
import * as money from './views/money.js';
import * as trip from './views/trip.js';
import * as health from './views/health.js';
import * as calendar from './views/calendar.js';
import { askBar } from './ask.js';

const app = document.getElementById('app');
let pending = 0;
let firstRoute = true;
let timer;

const NAV = [
  ['#/', 'Home'], ['#/calendar', 'Calendar'], ['#/approvals', 'Waiting for you'], ['#/agents', 'Agents'], ['#/trips', 'Trips'], ['#/health', 'Health'], ['#/meals', 'Meals'], ['#/house', 'House'], ['#/paperwork', 'Paperwork'], ['#/purchases', 'Purchases'], ['#/money', 'Money'], ['#/knowledge', 'Knowledge'], ['#/photography', 'Photography'], ['#/chat', 'Chat'], ['#/activity', 'What happened'], ['#/setup', 'Setup'], ['#/settings', 'Settings'],
];
// Navigation groups (labels only; the routes are unchanged). A group label is shown before the first item of each group.
const GROUP_OF = { '#/': 'Today', '#/agents': 'Agents', '#/chat': 'Hub' };

function routeOf() {
  const hash = location.hash || '#/';
  const [, path = ''] = hash.split('#/');
  const parts = path.split('/');
  if (parts[0] === 'agents') return { view: agents, params: { id: parts[1], tab: parts[2] } };
  if (parts[0] === 'calendar') return { view: calendar, params: { month: parts[1] } };
  if (parts[0] === 'health') return { view: health, params: { tab: parts[1] } };
  if (parts[0] === 'meals') return { view: meals, params: { tab: parts[1] } };
  if (parts[0] === 'house') return { view: house, params: { tab: parts[1] } };
  if (parts[0] === 'paperwork') return { view: paperwork, params: { tab: parts[1] } };
  if (parts[0] === 'purchases') return { view: purchases, params: { tab: parts[1] } };
  if (parts[0] === 'money') return { view: money, params: { tab: parts[1] } };
  if (parts[0] === 'knowledge') return { view: knowledge, params: { tab: parts[1] } };
  if (parts[0] === 'photography') return { view: photography, params: { tab: parts[1] } };
  if (parts[0] === 'trips') return { view: parts[1] ? trip : travel, params: { id: parts[1] } };
  return { view: { '': home, chat, approvals, setup, activity, settings }[parts[0]] || home, params: {} };
}

const isPaper = () => document.documentElement.getAttribute('data-theme') === 'paper';
function setTheme(t) {
  if (t === 'paper') document.documentElement.setAttribute('data-theme', 'paper'); else document.documentElement.removeAttribute('data-theme');
  try { localStorage.setItem('hub-theme', t); } catch { /* storage blocked: applies for this visit only */ }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'paper' ? '#F3F7F7' : '#060709');
}
function themeBtn() {
  const label = () => (isPaper() ? 'Light' : 'Dark');
  const b = h('button', { type: 'button', class: 'btn small themebtn', 'aria-pressed': String(isPaper()), title: 'Switch between the dark (default) and light colour modes', onclick: () => { setTheme(isPaper() ? 'oracle' : 'paper'); b.setAttribute('aria-pressed', String(isPaper())); b.textContent = label(); } }, label());
  return b;
}
if (isPaper()) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#F3F7F7');
async function renderShell() {
  clear(app);
  const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, NAV.map(([href, label]) => [
    GROUP_OF[href] ? h('div', { class: 'grp', 'aria-hidden': 'true' }, GROUP_OF[href]) : null,
    h('a', { href, 'data-href': href }, label, href === '#/approvals' ? h('span', { class: 'badge', id: 'approval-badge', 'aria-label': 'waiting', style: pending ? '' : 'display:none' }, String(pending)) : null)]));
  const side = h('aside', { class: 'side', id: 'side' }, h('div', { class: 'brand uni-brand' }, aiuLogo(), 'Personal AI Hub'), nav,
    h('p', { class: 'muted small', style: 'padding:1rem .6rem 0' }, 'Everything stays on your Mac. Nothing changes without you.'),
    h('p', { style: 'padding:.4rem .6rem;display:flex;gap:.5rem;align-items:center;flex-wrap:wrap' }, h('button', { class: 'btn small', onclick: async () => { await post('/api/logout').catch(() => {}); location.reload(); } }, 'Sign out'), themeBtn()));
  const main = h('main', { class: 'main', id: 'main', tabindex: '-1' });
  // the menu can be tucked away so the page in use has the whole window; the choice is remembered on this device
  const stored = () => { try { return localStorage.getItem('hub-side') === 'collapsed'; } catch { return false; } };
  const shell = h('div', { class: 'shell' });
  const hideBtn = h('button', { type: 'button', class: 'side-toggle', 'aria-controls': 'side', 'aria-expanded': 'true', title: 'Hide the menu (press [ to toggle)', 'aria-label': 'Hide the menu' }, '\u00ab');
  const showBtn = h('button', { type: 'button', class: 'btn side-expand', 'aria-controls': 'side', 'aria-expanded': 'false', title: 'Show the menu (press [ to toggle)' }, '\u2630 Menu');
  const setCollapsed = (c) => {
    shell.classList.toggle('collapsed', c);
    hideBtn.setAttribute('aria-expanded', String(!c)); showBtn.setAttribute('aria-expanded', String(!c));
    try { localStorage.setItem('hub-side', c ? 'collapsed' : 'open'); } catch { /* storage blocked: applies for this visit only */ }
  };
  hideBtn.addEventListener('click', () => { setCollapsed(true); showBtn.focus(); });
  showBtn.addEventListener('click', () => { setCollapsed(false); hideBtn.focus(); });
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.key !== '[' || e.metaKey || e.ctrlKey || e.altKey || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))) return;
    setCollapsed(!shell.classList.contains('collapsed'));
  });
  side.prepend(hideBtn);
  app.append(shell);
  setCollapsed(stored());
  shell.append(side, showBtn, h('div', {}, h('button', { class: 'btn menu-btn', 'aria-controls': 'side', 'aria-expanded': 'false', onclick: (e) => { const o = side.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', String(o)); } }, 'Menu'), h('div', { class: 'main askwrap' }, askBar()), main));
  nav.addEventListener('click', () => side.classList.remove('open'));
  await route();
}

async function route() {
  const main = document.getElementById('main');
  if (!main) return;
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('on', (location.hash || '#/') === a.dataset.href || (a.dataset.href === '#/agents' && (location.hash || '').startsWith('#/agents')) || (a.dataset.href === '#/trips' && (location.hash || '').startsWith('#/trips')) || (a.dataset.href === '#/health' && (location.hash || '').startsWith('#/health')) || (a.dataset.href === '#/meals' && (location.hash || '').startsWith('#/meals')) || (a.dataset.href === '#/house' && (location.hash || '').startsWith('#/house')) || (a.dataset.href === '#/paperwork' && (location.hash || '').startsWith('#/paperwork')) || (a.dataset.href === '#/purchases' && (location.hash || '').startsWith('#/purchases')) || (a.dataset.href === '#/money' && (location.hash || '').startsWith('#/money')) || (a.dataset.href === '#/knowledge' && (location.hash || '').startsWith('#/knowledge')) || (a.dataset.href === '#/photography' && (location.hash || '').startsWith('#/photography')) || (a.dataset.href === '#/calendar' && (location.hash || '').startsWith('#/calendar'))));
  document.querySelectorAll('.nav a').forEach((a) => (a.classList.contains('on') ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const { view, params } = routeOf();
  clear(main);
  main.append(h('p', { class: 'muted' }, 'Loading…'));
  try {
    const out = h('div', {});
    await view.render(out, params);
    clear(main); main.append(out);
    out.querySelectorAll('[role="tablist"] [role="tab"]').forEach((t) => t.setAttribute('aria-selected', String(t.classList.contains('on'))));   // selected state for the tab strips in every view
    nameControls(main);
    window.scrollTo(0, 0);
    if (!firstRoute) main.focus({ preventScroll: true });
    firstRoute = false;
  } catch (e) {
    if (e.message === 'Please sign in.') return;
    clear(main); main.append(h('div', { class: 'banner red' }, `Something went wrong showing this page: ${e.message}`));
  }
}

async function refreshBadge() {
  try {
    const list = await api('/api/confirmations', { quiet: true });
    pending = list.length;
    const b = document.getElementById('approval-badge');
    if (b) { b.textContent = String(pending); b.style.display = pending ? '' : 'none'; }
  } catch { /* signed out or offline */ }
}

function renderLogin() {
  clearInterval(timer);
  clear(app);
  const msg = h('p', { class: 'muted' }, 'To sign in, ask for a one-time code. It appears on your Mac\'s screen (a notification and a small pop-up), so only someone at your Mac can sign in.');
  const codeBox = h('div', { style: 'display:none' });
  const input = h('input', { inputmode: 'numeric', maxlength: '7', placeholder: '000000', autocomplete: 'one-time-code', 'aria-label': 'Sign-in code' });
  const name = h('input', { placeholder: 'Name this device (e.g. My MacBook)', style: 'text-align:center;font-size:1rem;letter-spacing:0;margin-top:.7rem', 'aria-label': 'Device name' });
  const go = h('button', { class: 'btn primary', onclick: async () => {
    try { await post('/api/pair/finish', { code: input.value, deviceName: name.value || 'Browser' }); location.hash = '#/'; location.reload(); } catch (e) { toast(e.message, 'error'); }
  } }, 'Sign in');
  codeBox.append(input, name, h('p', {}, go));
  const ask = h('button', { class: 'btn primary', onclick: async () => {
    try { const r = await post('/api/pair/start'); if (!r.ok) throw new Error(r.error); ask.style.display = 'none'; codeBox.style.display = 'block'; msg.textContent = 'Look at your Mac: a code just appeared in a notification and a pop-up (also saved as SIGN-IN-CODE.txt in the Hub folder). Type it here. It works once and lasts 5 minutes.'; input.focus(); }
    catch (e) { toast(e.message, 'error'); }
  } }, 'Show me a code on my Mac');
  app.append(h('div', { class: 'login' }, h('div', { class: 'uni-brand', style: 'color:var(--aiu-text)' }, aiuLogo(56)), h('h1', {}, 'Personal AI Hub'), msg, h('p', {}, ask), codeBox));
}

async function boot() {
  try { setTimeFormat((await api('/api/me', { quiet: true })).timeFormat); } catch { return renderLogin(); }
  await renderShell();
  refreshBadge();
  timer = setInterval(refreshBadge, 20000);
}

document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a.skip'); if (a) { e.preventDefault(); document.getElementById('main')?.focus(); } });
window.addEventListener('hashchange', route);
window.addEventListener('hub-signed-out', renderLogin);
window.addEventListener('hub-refresh', () => { refreshBadge(); route(); });
boot();
