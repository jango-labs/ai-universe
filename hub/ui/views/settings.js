import { h, card, pill, field, modal, toast, ago, empty, setTimeFormat, getTimeFormat } from '../lib.js';
import { api, post, act, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));

export async function render(el) {
  const s = await api('/api/system');
  el.append(h('h1', {}, 'Settings'));
  const fmt = getTimeFormat();
  const tf = (v, t) => h('label', { class: 'row', style: 'margin:.3rem 0' }, h('input', { type: 'radio', name: 'tf', checked: fmt === v, onchange: async () => { try { await post('/api/preferences', { namespace: 'profile', key: 'time_format', value: v }); setTimeFormat(v); toast('Saved.'); reload(); } catch (e) { toast(e.message, 'error'); } } }), t);
  el.append(card('How times are shown', tf('12h', '12-hour (6:30 PM)'), tf('24h', '24-hour (18:30)'), h('p', { class: 'muted small' }, 'This changes the times written on the Hub\'s pages. The little time pickers (the boxes where you choose a time) follow your Mac\'s own setting instead: System Settings > General > Language & Region > 24-hour time.')));
  await aiCard(el);

  // start automatically
  const svc = h('button', { class: s.service.installed ? 'btn' : 'btn primary', onclick: () => button(svc, async () => { const r = await post('/api/system/service', { action: s.service.installed ? 'uninstall' : 'install' }); toast(r.note); reload(); }) }, s.service.installed ? 'Turn off automatic start' : 'Start the Hub automatically');
  el.append(card('Start automatically', h('p', {}, s.service.installed ? 'The Hub starts by itself whenever you log in to this Mac and restarts if it stops.' : 'Make the Hub start by itself when you log in, so briefs, email checks and alerts happen without you opening anything.'), s.platform === 'darwin' ? svc : h('p', { class: 'muted' }, 'Only available on a Mac.')));

  // remote access
  const ts = s.tailscale;
  const remote = h('button', { class: 'btn primary', onclick: () => button(remote, async () => { const r = await post('/api/system/tailscale', { action: ts.serve?.enabled ? 'disable' : 'enable' }); toast(r.serve?.url ? `Remote access is on: ${r.serve.url}` : 'Remote access is off.'); reload(); }) }, ts.serve?.enabled ? 'Turn off remote access' : 'Turn on remote access');
  el.append(card('Use it from your phone or other devices', ts.found ? [h('p', {}, 'Over Tailscale, only your own signed-in devices can reach the Hub. It is never exposed to the public internet. Each device signs in once with a code shown on this Mac. The Hub uses its own port (8443) on your Tailscale name, so anything else you already serve there, like your Prompt Library, is left alone.'), ts.serve?.url ? h('p', {}, 'Address: ', h('strong', {}, ts.serve.url)) : null, remote] : h('p', { class: 'muted' }, 'Tailscale was not found on this Mac. Install and sign in to the Tailscale app, then come back here.')));

  // devices
  el.append(card('Signed-in devices', h('ul', { class: 'list' }, s.devices.map((d) => h('li', { class: 'row between' }, h('span', {}, d.name, d.id === s.thisDevice ? ' ' : '', d.id === s.thisDevice ? pill('this device', 'blue') : null, d.canApprove ? '' : pill('connection only, cannot approve'), h('div', { class: 'muted small' }, `last seen ${ago(d.lastSeenAt)}`)),
    h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { await post('/api/devices/revoke', { id: d.id }); if (d.id === s.thisDevice) location.reload(); else reload(); }) }, 'Sign out this device')))),
    h('p', { class: 'muted small' }, 'To sign in another device (like your phone), open the Hub address on it and press "Show me a code on my Mac".')));

  // backups
  const folder = h('input', { placeholder: '/Volumes/MyBackupDrive/HubBackups', value: s.backupDir || '' });
  el.append(card('Backups', h('p', {}, s.backupDir ? `Backups go to ${s.backupDir}. Last backup: ${s.lastBackup ? ago(s.lastBackup) : 'never'}.` : 'No backup drive is chosen yet, so there are no backups. Connect a drive, then type its folder here.'),
    field('Backup folder', folder, 'Backups are encrypted. Keep a recovery copy of the "backup-key" Keychain item somewhere safe, or backups cannot be opened if this Mac is lost.'),
    h('div', { class: 'row' }, h('button', { class: 'btn', onclick: (e) => button(e.target, async () => { await post('/api/system/backup-folder', { path: folder.value }); toast('Folder saved.'); reload(); }) }, 'Save folder'),
      h('button', { class: 'btn primary', onclick: (e) => button(e.target, async () => { const r = await post('/api/system/backup'); toast(`Backup made (${r.file}).`); reload(); }) }, 'Back up now'),
      h('button', { class: 'btn', onclick: (e) => button(e.target, async () => { const r = await post('/api/system/backup-test'); toast(r.ok ? 'Restore test passed: a backup was restored to a temporary place and matched exactly.' : `Restore test FAILED: ${r.problem}`, r.ok ? 'ok' : 'error'); reload(); }) }, 'Test that a backup can be restored')),
    h('p', { class: 'muted small' }, `Last restore test: ${s.lastRestoreTest ? ago(s.lastRestoreTest) : 'never'}.`)));

  // export
  const ef = h('input', { placeholder: '/Users/you/Desktop/hub-export' });
  el.append(card('Take a copy of your data', h('p', {}, 'Writes readable files (including a plain-English summary of what the Hub remembers). No passwords or tokens are included.'), field('Folder', ef), h('button', { class: 'btn', onclick: (e) => button(e.target, async () => { const r = await act('data_export', { folder: ef.value }); if (r?.result?.exportedTo) toast(`Written to ${r.result.exportedTo}`); }) }, 'Export my data')));

  // danger zone
  const confirm = h('input', { placeholder: 'REVOKE EVERYTHING' }); const exp = h('input', { placeholder: 'Folder for a final export (needed to delete the database)' }); const wipe = h('input', { type: 'checkbox' });
  el.append(card('Danger zone: disconnect everything',
    h('p', {}, 'Removes every stored password and token (and tells Google to cancel its access), switches off all automatic permissions and signed-in devices. It never deletes anything in Calendar, Reminders or your mailboxes: it tells you how to remove the "Hub" calendar and lists yourself.'),
    field('Type REVOKE EVERYTHING to confirm', confirm), field('Export first', exp), h('label', { class: 'row' }, wipe, 'Also delete the Hub database (only after the export)'),
    h('button', { class: 'btn danger', onclick: (e) => button(e.target, async () => { const r = await post('/api/system/revoke-all', { confirm: confirm.value, exportFolder: exp.value, wipe: wipe.checked }); modal({ title: 'Done. What happened:', body: h('ul', {}, r.steps.map((x) => h('li', {}, `${x.done ? '✓' : '○'} ${x.step}: ${x.detail}`))), actions: [{ label: 'Close' }] }); }) }, 'Disconnect everything')));

  el.append(card('About', h('dl', { class: 'kv' }, h('dt', {}, 'Your data'), h('dd', {}, s.dataDir), h('dt', {}, 'Privacy'), h('dd', {}, 'Everything is stored on this Mac. Passwords and tokens live in the macOS Keychain, never in files.'))));
}


// ---------- which AI answers your questions ----------
async function aiCard(el) {
  const run = async (fn) => { try { await fn(); } catch (e) { toast(e.message, 'error'); } };
  const a = await api('/api/ai');
  const L = a.local;
  const radio = (value, title, help) => h('label', { class: 'row', style: 'align-items:flex-start;margin:.4rem 0' }, h('input', { type: 'radio', name: 'engine', value, checked: a.pref === value, onchange: () => run(async () => { await post('/api/ai/settings', { engine: value }); toast('Saved.'); reload(); }) }), h('span', {}, h('strong', {}, title), h('div', { class: 'muted small' }, help)));
  const models = h('select', {}, [['', 'Choose automatically'], ...L.models.map((m) => [m.name, `${m.name}  (${m.params || '?'}, ${m.sizeGB} GB)`])].map(([v, t]) => h('option', { value: v }, t)));
  models.value = L.configured && L.models.some((m) => m.name === L.configured) ? L.configured : '';
  models.addEventListener('change', () => run(async () => { await post('/api/ai/settings', { localModel: models.value }); toast('Saved.'); reload(); }));
  const out = h('p', { class: 'muted small' });
  const test = h('button', { class: 'btn', onclick: () => button(test, async () => { out.textContent = 'Testing… the first answer can take half a minute while the model loads.'; const r = await post('/api/ai/test', { engine: 'auto' }); out.textContent = r.ok ? `Working: ${r.label} answered in ${r.seconds}s.` : `Not working: ${r.error}`; }) }, 'Test it');
  el.append(card('Which AI answers your questions',
    h('p', {}, L.reachable ? [pill('Local AI found', 'green'), ` Ollama ${L.version || ''} is running on this Mac with ${L.models.length} model${L.models.length === 1 ? '' : 's'} that can use tools.`] : [pill('Local AI not running', 'amber'), ' Open the Ollama app on this Mac to use it.']),
    radio('auto', 'Automatic (recommended)', 'Use the AI on this Mac when it is running, otherwise Claude.'),
    radio('local', 'Only the AI on this Mac', 'Nothing leaves this Mac. Slower and less capable than Claude on hard questions.'),
    radio('cloud', 'Only Claude (cloud)', 'More capable. What it reads to answer is sent to Claude.'),
    L.models.length ? h('label', { class: 'field' }, h('span', { class: 'label' }, 'Model on this Mac'), models) : null,
    h('p', { class: 'banner blue' }, a.healthNote), h('div', { class: 'row' }, test), out,
    h('p', { class: 'muted small' }, `Claude is ${a.cloud.found ? (a.cloud.signedIn ? 'signed in' : 'installed but not signed in (see Setup)') : 'not found on this Mac'}. In use right now: ${a.effective === 'local' ? `the local model${L.chosen ? ` (${L.chosen})` : ''}` : a.effective === 'cloud' ? 'Claude' : 'nothing (the local AI is chosen but not running)'}.`)));
}
