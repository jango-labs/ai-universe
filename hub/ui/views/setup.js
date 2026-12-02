import { h, card, pill, field, toast, modal } from '../lib.js';
import { api, post, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));

function step(n, title, done, required, ...kids) {
  return h('div', { class: 'card step' },
    h('div', { class: `dot ${done ? 'done' : required ? 'todo' : ''}` }, done ? '✓' : String(n)),
    h('div', {}, h('div', { class: 'row between' }, h('h3', { style: 'margin:0' }, title), done ? pill('Done', 'green') : required ? pill('Needed', 'amber') : pill('Optional')), h('div', { class: 'stack', style: 'margin-top:.6rem' }, ...kids)));
}

export async function render(el) {
  const [setup, cals, email, notif, model, claudeApp, system] = await Promise.all([
    api('/api/setup'), api('/api/calendars'), api('/api/email'), api('/api/notifications'), api('/api/model'), api('/api/system/claude-app'), api('/api/system'),
  ]);
  const done = (id) => setup.items.find((i) => i.id === id)?.done;
  const prefs = (await api('/api/preferences')).effective;
  const pv = (ns, k) => prefs.find((p) => p.key === `${ns}.${k}`);
  el.append(h('h1', {}, 'Setup'), h('p', { class: 'muted' }, 'Everything is done here, with buttons and forms. Work through the steps in order. Steps marked Needed must be done for the Hub to work.'));

  // 1. Apple access
  const access = cals.access;
  const ok = access.events === 'fullAccess' && access.reminders === 'fullAccess';
  const auth = h('button', { class: 'btn primary', onclick: () => button(auth, async () => { toast('A Mac pop-up will ask for permission. Click Allow for Calendar and for Reminders.'); const r = await post('/api/calendars/authorize'); toast(r.access.events === 'fullAccess' ? 'Calendar access allowed.' : 'Not allowed yet. Open System Settings > Privacy & Security > Calendars.', r.access.events === 'fullAccess' ? 'ok' : 'error'); reload(); }) }, ok ? 'Check again' : 'Allow access to Calendar and Reminders');
  el.append(step(1, 'Let the Hub see your calendar and Reminders', ok, true,
    h('p', {}, ok ? 'macOS has allowed full access.' : 'macOS needs your permission once. When you press the button, a pop-up appears on your Mac. Click Allow (full access) for both.'), cals.problem ? h('p', { class: 'banner amber' }, cals.problem) : null, auth));

  // 2. choose calendars
  const rows = cals.calendars.map((c) => calRow(c));
  const mk = h('button', { class: 'btn primary', onclick: () => button(mk, async () => { await post('/api/calendars/setup'); toast('The Hub calendar and its Reminders lists are ready.'); reload(); }) }, done('hubcal') ? 'Re-check the Hub calendar' : 'Create the Hub calendar and lists');
  el.append(step(2, 'Choose which calendars the assistant can see', done('included'), true,
    h('p', {}, 'Every calendar starts hidden. Choose only your personal ones. ', h('strong', {}, 'Leave any work calendar hidden.'), ' The Hub only ever writes to its own "Hub" calendar.'),
    (() => { const hub = cals.calendars.find((c) => c.isHub); return hub && hub.account !== 'iCloud' ? h('p', { class: 'banner amber' }, `The Hub calendar was made on this Mac only (account: ${hub.account}), because iCloud Calendars is not turned on here. It works, but events it adds will not appear on your iPhone until you turn on Calendars in System Settings > [your name] > iCloud on this Mac and create the Hub calendar again.`) : null; })(),
    cals.calendars.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Calendar', 'Who can see it', 'Used for planning', 'Show only "Busy"', 'Health appointments', ''].map((t) => h('th', {}, t)))), h('tbody', {}, rows)) : h('p', { class: 'muted' }, 'No calendars yet. Do step 1 first.'), mk));

  // 3. preferences
  el.append(prefsForm(pv, done('onboarding')));

  // 4. protect work mail
  const skip = h('textarea', { placeholder: '@yourcompany.com\nsomeone@else.com' }); skip.value = (email.skipSenders || []).join('\n');
  const trusted = h('textarea', { placeholder: '@mydentist.com' }); trusted.value = (email.trustedSenders || []).join('\n');
  const lines = (t) => t.value.split('\n').map((x) => x.trim()).filter(Boolean);
  const saveLists = h('button', { class: 'btn primary', onclick: () => button(saveLists, async () => {
    await post('/api/preferences', { namespace: 'email', key: 'skip_senders', value: lines(skip) }); await post('/api/preferences', { namespace: 'email', key: 'trusted_senders', value: lines(trusted) }); toast('Saved.'); }) }, 'Save');
  el.append(step(4, 'Protect your work email (do this before connecting email)', done('skiplist'), false,
    h('p', {}, 'Mail from these senders or companies is never opened by the Hub. List your work domains here, one per line (for example @yourcompany.com).'), field('Never read mail from', skip), field('Senders I trust (optional)', trusted, 'Only raises confidence on appointment emails. Nothing is ever added automatically.'), saveLists));

  // 5. email accounts
  el.append(step(5, 'Connect your email (read-only)', done('gmail') || done('yahoo'), false, gmailBlock(email), yahooBlock(email)));

  // 6. phone alerts
  const tok = h('input', { type: 'password', placeholder: 'Application token', autocomplete: 'off' }); const usr = h('input', { type: 'password', placeholder: 'Your user key', autocomplete: 'off' });
  const savePo = h('button', { class: 'btn primary', onclick: () => button(savePo, async () => { await post('/api/notify/pushover', { token: tok.value, user: usr.value }); tok.value = ''; usr.value = ''; toast('Saved to your Keychain. Sending a test…'); await post('/api/notify/test'); reload(); }) }, 'Save and send a test');
  el.append(step(6, 'Phone alerts (Pushover)', notif.channels.some((c) => c.name === 'pushover' && c.configured), false,
    h('p', {}, 'Optional but recommended. Create a Pushover account at pushover.net, install its iPhone app, then copy two keys here. Your phone shows only generic text such as "You have something that needs your attention"; details stay on your Mac.'),
    notif.pushoverSet ? h('p', {}, pill('Keys saved', 'green'), ' To replace them, enter new ones below.') : null, field('Application token', tok), field('User key', usr), h('div', { class: 'row' }, savePo,
      h('button', { class: 'btn', onclick: (e) => button(e.target, async () => { const r = await post('/api/notify/test', { critical: true }); toast(`Test sent (${r.state}).`); }) }, 'Send a test that breaks through Do Not Disturb'))));

  // 7. AI
  const login = h('button', { class: 'btn primary', onclick: () => button(login, async () => { await post('/api/model/login'); toast('Your browser should open to sign in with your Claude account.'); pollModel(); }) }, 'Sign in with my Claude account');
  const mstat = h('span', {}, ''); function pollModel() { const t = setInterval(async () => { const m = await api('/api/model').catch(() => null); if (m?.signedIn) { clearInterval(t); toast('Signed in.'); reload(); } }, 3000); setTimeout(() => clearInterval(t), 300000); }
  el.append(step(7, 'AI connection (for chat and smarter briefs)', model.signedIn === true, false,
    h('p', {}, model.found ? (model.signedIn ? 'Signed in with your Claude account.' : 'Not signed in. Chat and AI-written briefs need this. It uses your own Claude plan, and the Hub never sees your password.') : 'Claude Code was not found on this Mac.'), model.signedIn ? null : login, mstat));

  // 8. Claude app
  const conn = h('button', { class: 'btn primary', onclick: () => button(conn, async () => {
    modal({ title: 'Connect the Claude app?', body: h('p', {}, `This adds the Hub to the Claude app's settings file (${claudeApp.configFile}). A copy of the original is saved next to it. The connection can read and propose, but can never approve anything.`), actions: [{ label: 'Cancel' }, { label: 'Connect', kind: 'primary', run: async () => { try { const r = await post('/api/system/claude-app'); toast(r.note); reload(); } catch (e) { toast(e.message, 'error'); } } }] });
  }) }, claudeApp.connected ? 'Reconnect' : 'Connect the Claude app');
  el.append(step(8, 'Use the Hub from the Claude app too', claudeApp.connected, false, h('p', {}, claudeApp.connected ? 'Connected. Quit and reopen the Claude app if you just did this.' : 'Optional. Lets you talk to Agent 1 inside the Claude app as well as here.'), conn));

  // 9. always on
  el.append(step(9, 'Keep it running', system.service.installed, false, h('p', {}, 'The Hub should start by itself when your Mac starts, and be reachable from your phone. Both are one-click in Settings.'), h('a', { href: '#/settings' }, 'Open Settings: start automatically, remote access, backups')));
}

function calRow(c) {
  const vis = h('select', {}, [['none', 'Hidden from the assistant'], ['read', 'Can see it (read only)'], ['write', 'Can see it; changes ask me first']].map(([v, t]) => h('option', { value: v, selected: c.access === v }, t)));
  const plan = h('input', { type: 'checkbox', checked: c.planning }); const busy = h('input', { type: 'checkbox', checked: c.busyOnly }); const health = h('input', { type: 'checkbox', checked: c.sensitivity === 'protected-health' });
  const save = h('button', { class: 'btn small', onclick: () => button(save, async () => { await post('/api/calendars/include', { id: c.id, access: c.isHub ? 'write' : vis.value, planning: plan.checked, busyOnly: busy.checked, sensitivity: health.checked ? 'protected-health' : 'general', displayTitle: health.checked ? 'Appointment' : undefined }); toast(`Saved "${c.name}".`); reload(); }) }, 'Save');
  return h('tr', {}, h('td', {}, h('strong', {}, c.name), h('div', { class: 'muted small' }, c.account || ''), c.isHub ? pill('The Hub\'s own', 'blue') : null), h('td', {}, c.isHub ? 'Read and write' : vis), h('td', {}, plan), h('td', {}, busy), h('td', {}, health), h('td', {}, save));
}

function prefsForm(pv, isDone) {
  const val = (ns, k, d) => pv(ns, k)?.value ?? d;
  const tz = h('input', { value: val('profile', 'home_timezone', Intl.DateTimeFormat().resolvedOptions().timeZone) });
  const city = h('input', { value: val('profile', 'home_city', '') });
  const wake = val('scheduling', 'wake_time', {}); const sleep = val('scheduling', 'sleep_time', {});
  const wkD = h('input', { type: 'time', value: wake.weekday || '07:00' }), wkE = h('input', { type: 'time', value: wake.weekend || '' });
  const slD = h('input', { type: 'time', value: sleep.weekday || '22:30' }), slE = h('input', { type: 'time', value: sleep.weekend || '' });
  const ph = val('scheduling', 'planning_hours', { weekday: [{ start: '09:00', end: '18:00' }], weekend: [] });
  const phS = h('input', { type: 'time', value: ph.weekday?.[0]?.start || '09:00' }), phE = h('input', { type: 'time', value: ph.weekday?.[0]?.end || '18:00' });
  const weekendPlan = h('input', { type: 'checkbox', checked: Boolean(ph.weekend?.length) });
  const buf = h('input', { type: 'number', min: '0', max: '120', value: val('scheduling', 'buffer_minutes', 10) }); const focus = h('input', { type: 'number', min: '10', max: '240', value: val('scheduling', 'focus_block_length', 50) });
  const bt = val('notifications', 'briefing_times', { morning: '06:45', evening: null, weekly: { day: 'sunday', time: '17:00' } });
  const morning = h('input', { type: 'time', value: bt.morning || '' }); const evening = h('input', { type: 'time', value: bt.evening || '' });
  const wDay = h('select', {}, ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map((d) => h('option', { value: d, selected: (bt.weekly?.day || 'sunday') === d }, d))); const wTime = h('input', { type: 'time', value: bt.weekly?.time || '17:00' });
  const quiet = val('notifications', 'quiet_hours', { start: '22:00', end: '06:30' }); const qS = h('input', { type: 'time', value: quiet.start }), qE = h('input', { type: 'time', value: quiet.end });
  const crit = h('input', { type: 'checkbox', checked: val('notifications', 'critical_overrides_quiet', true) });
  const maxImp = h('input', { type: 'number', min: '0', max: '20', value: val('notifications', 'max_important_per_day', 3) });
  const health = h('input', { value: val('privacy', 'health_display_title', 'Appointment') });
  const noPlan = h('input', { placeholder: 'e.g. sunday 12:00-17:00 (optional)' });
  const save = h('button', { class: 'btn primary', onclick: () => button(save, async () => {
    const answers = {
      profile: { home_timezone: tz.value || null, home_city: city.value || null },
      sleep: { wake_time: { weekday: wkD.value || null, weekend: wkE.value || null }, sleep_time: { weekday: slD.value || null, weekend: slE.value || null } },
      planning: { planning_hours: { weekday: [{ start: phS.value, end: phE.value }], weekend: weekendPlan.checked ? [{ start: phS.value, end: phE.value }] : [] }, buffer_minutes: Number(buf.value), focus_block_length: Number(focus.value),
        ...(noPlan.value ? { no_plan_days: [parseNoPlan(noPlan.value)] } : {}) },
      notifications: { briefing_times: { morning: morning.value || null, evening: evening.value || null, weekly: { day: wDay.value, time: wTime.value } }, quiet_hours: { start: qS.value, end: qE.value }, critical_overrides_quiet: crit.checked, max_important_per_day: Number(maxImp.value) },
      calendars: { health_display_title: health.value || null },
    };
    const r = await post('/api/onboarding', { answers });
    toast(`Saved ${r.applied} settings.`); reload();
  }) }, 'Save my preferences');
  return step(3, 'Your scheduling preferences', isDone, false,
    h('p', {}, 'These tell the assistant when it may plan things. Anything you skip uses a sensible default, and you can change all of it later.'),
    h('div', { class: 'grid' },
      h('div', {}, field('Your time zone', tz), field('Home city', city), h('div', { class: 'row' }, field('Wake up (weekdays)', wkD), field('Weekends', wkE)), h('div', { class: 'row' }, field('Bedtime (weekdays)', slD), field('Weekends', slE))),
      h('div', {}, h('div', { class: 'row' }, field('It may plan tasks from', phS), field('until', phE)), h('label', { class: 'row' }, weekendPlan, 'Also on weekends'), h('div', { class: 'row' }, field('Gap between events (minutes)', buf), field('Focus block (minutes)', focus)), field('A no-plan time', noPlan)),
      h('div', {}, h('div', { class: 'row' }, field('Morning brief at', morning), field('Evening preview at', evening, 'Leave empty for none')), h('div', { class: 'row' }, field('Weekly plan on', wDay), field('at', wTime)), h('div', { class: 'row' }, field('Quiet from', qS), field('until', qE)), h('label', { class: 'row' }, crit, 'Let truly urgent things break through quiet hours'), field('Most "important" alerts per day', maxImp)),
      h('div', {}, field('Show health appointments as', health, 'The assistant sees only this title for them.'))), save);
}

function parseNoPlan(s) {
  const m = /^(\w+)\s+(\d\d:\d\d)-(\d\d:\d\d)$/.exec(s.trim().toLowerCase());
  if (!m) throw new Error('Write the no-plan time like: sunday 12:00-17:00');
  return { day: m[1], from: m[2], to: m[3] };
}

function gmailBlock(email) {
  const g = email.accounts.find((a) => a.account === 'gmail');
  const cid = h('input', { placeholder: '123456-abc.apps.googleusercontent.com', autocomplete: 'off' }); const cs = h('input', { type: 'password', placeholder: 'Client secret', autocomplete: 'off' });
  const saveCreds = h('button', { class: 'btn', onclick: () => button(saveCreds, async () => { await post('/api/email/gmail/credentials', { clientId: cid.value, clientSecret: cs.value }); cid.value = ''; cs.value = ''; toast('Saved to your Keychain.'); reload(); }) }, 'Save Google keys');
  const status = h('p', { class: 'small' }, email.connect.message || '');
  const connect = h('button', { class: 'btn primary', onclick: () => button(connect, async () => { await post('/api/email/gmail/connect'); const t = setInterval(async () => { const s = await api('/api/email/gmail/connect'); status.textContent = s.message; if (s.state !== 'waiting') { clearInterval(t); toast(s.message, s.state === 'done' ? 'ok' : 'error'); reload(); } }, 2000); }) }, 'Connect Gmail');
  return h('div', { class: 'approval' }, h('div', { class: 'row between' }, h('strong', {}, 'Gmail'), g?.status === 'ok' ? pill('Connected', 'green') : g?.status === 'needs_attention' ? pill('Needs attention', 'red') : pill('Not connected')),
    h('details', {}, h('summary', {}, 'How to get the Google keys (one time)'), h('ol', { class: 'small' },
      h('li', {}, 'Go to console.cloud.google.com and create a project called "Personal AI Hub".'), h('li', {}, 'APIs & Services > Library: turn on the Gmail API.'),
      h('li', {}, 'OAuth consent screen: choose External; add only the scope "gmail.readonly"; add yourself as a test user.'), h('li', {}, 'Publish the app ("In production"). If you leave it in Testing, Google cuts the connection every 7 days. You will see an "unverified app" warning for your own app: continue.'),
      h('li', {}, 'Credentials > Create credentials > OAuth client ID > Desktop app. Copy the client ID and secret here.'))),
    email.gmailClientSet ? h('p', { class: 'small' }, pill('Google keys saved', 'green')) : null, field('Client ID', cid), field('Client secret', cs), saveCreds, h('p', {}, connect), status,
    g?.status === 'ok' ? h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { await post('/api/email/revoke', { account: 'gmail' }); reload(); }) }, 'Disconnect Gmail') : null);
}

function yahooBlock(email) {
  const y = email.accounts.find((a) => a.account === 'yahoo');
  const addr = h('input', { type: 'email', placeholder: 'you@yahoo.com' }); const pw = h('input', { type: 'password', placeholder: '16-letter app password', autocomplete: 'off' });
  const go = h('button', { class: 'btn primary', onclick: () => button(go, async () => { const r = await post('/api/email/yahoo', { address: addr.value, appPassword: pw.value }); pw.value = ''; toast(r.ok ? 'Yahoo connected (read-only).' : `Yahoo did not connect: ${r.error || r.status}`, r.ok ? 'ok' : 'error'); reload(); }) }, 'Connect Yahoo');
  return h('div', { class: 'approval' }, h('div', { class: 'row between' }, h('strong', {}, 'Yahoo Mail'), y?.status === 'ok' ? pill('Connected', 'green') : y?.status === 'needs_attention' ? pill('Needs attention', 'red') : pill('Not connected')),
    h('p', { class: 'small' }, 'In Yahoo Account Security, choose "Generate app password" (name it Personal AI Hub). Your normal Yahoo password will not work here.'), field('Yahoo address', addr), field('App password', pw), go,
    y?.status === 'ok' ? h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { await post('/api/email/revoke', { account: 'yahoo' }); reload(); }) }, 'Disconnect Yahoo') : null);
}
