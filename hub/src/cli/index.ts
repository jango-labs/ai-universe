import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boot, MARKER, type App } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { getOrCreateBackupKey } from '../core/crypto.ts';
import { acquireLock, exportAll, isLocked, pruneSnapshots, restoreSnapshot, snapshotDb } from '../core/db/index.ts';
import { pruneLogs } from '../core/log.ts';
import { KeychainSecretStore, promptHidden } from '../core/secrets.ts';
import { createDevice, revokeDevice, startServer } from '../interfaces/http/server.ts';
import { listGrants, revokeGrant } from '../core/permissions/grants.ts';
import { startSyncLoop, syncAll } from '../services/sync.ts';
import { applyOnboarding, onboardingTemplate, planOnboarding } from '../core/onboarding.ts';
import { exportEverything } from '../core/memory/export.ts';
import { runRetention } from '../core/memory/retention.ts';
import { createInterface } from 'node:readline/promises';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import { makeOrchestrator } from '../app.ts';
import { ClaudeCodeModel, findClaudeBinary } from '../core/model/claude-code.ts';
import { MCP_TOKEN_SECRET, runBridge } from '../interfaces/mcp/bridge.ts';
import { backupTest, integrityReport, renderPlist, revokeAll, setupChecklist } from '../core/ops.ts';
import { checkHealth } from '../core/health.ts';
import { gmailSetup } from '../services/email/gmail-setup.ts';
import { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, revokeToken } from '../services/email/gmail.ts';
import { YAHOO_APP_PASSWORD } from '../services/email/imap.ts';

const HELP = `Personal AI Hub (M0)

  hub init                       Create the data folder and database
  hub status                     Show health
  hub serve                      Run the service (local only)
  hub secrets set <name>         Store a secret in the Keychain (hidden prompt)
  hub secrets has <name>         Say whether a secret exists
  hub secrets delete <name>
  hub device add <name> [--approver]   Create a device token (shown once)
  hub device revoke <name|id>
  hub device list
  hub confirmations list
  hub confirmations approve <id> | reject <id>   (needs a real terminal)
  hub grants list | revoke <id>
  hub audit verify | recent [n]
  hub backup                     Encrypted snapshot to the backup folder
  hub restore <snapshot-file>    Restore (service must be stopped)
  hub export <folder>            Readable JSON/CSV export
  hub calendars authorize        Ask macOS for Calendar/Reminders access (a pop-up appears)
  hub calendars list             Show your calendars and what the Hub may do with each
  hub calendars setup            Create the "Hub" calendar and "Hub – Inbox/Scheduled" lists
  hub calendars include <name|id> [--write] [--no-planning] [--busy-only] [--sensitivity <tag>] [--title <text>]
  hub calendars exclude <name|id>
  hub reminders lists | include <name> | exclude <name>
  hub sync                       Sync calendars and tasks now
  hub onboarding template [file] Write the questionnaire template (default: ./onboarding.json)
  hub onboarding load <file>     Check and apply your answers (all or nothing)
  hub memory list                What the Hub knows (active facts, memory items)
  hub memory proposals           Things the assistant proposed that wait for you
  hub memory approve <id> | reject <id>
  hub memory set <namespace> <key> '<json value>'   Set a fact directly
  hub memory correct <id> '<json value>'
  hub memory forget <id>         Delete a fact/memory and its history (30-day copy kept)
  hub events list [days]         Event ids (for privacy marking)
  hub events hide <eventId> [--sensitivity protected-health] [--title <text>] [--busy-only]
  hub events unhide <eventId>
  hub retention run              Run daily housekeeping now
  hub ask "<request>"            Ask Agent 1 (uses your Claude subscription via Claude Code; changes still need your approval)
  hub model check                Check that Claude Code is found and signed in
  hub model login                Sign Claude Code in with your own Claude account (once)
  hub mcp setup [--reset]        Create the connection for the Claude app (token goes to Keychain) and print the setup text
  hub mcp-bridge                 (used by the Claude app) forwards its messages to the running Hub
  hub brief [daily|evening|weekly] [--deliver] [--ai] [--force]   Build a brief now (--deliver also sends the notification)
  hub brief show                 Show the latest brief
  hub notify status              Channels, quiet hours, today's/this week's interruption budget
  hub notify test [--critical]   Send a test notification to your configured channels
  hub notify list | ack <id> | mute <type> | unmute <id>
  hub scheduler status           What ran and when
  hub email status               Mail connections and Review Queue size
  hub email poll                 Check mail now
  hub email setup gmail          One-time Gmail sign-in (read-only; opens your browser)
  hub email setup yahoo <address>   Connect Yahoo (needs the app password in the Keychain)
  hub email revoke gmail|yahoo   Disconnect and remove the stored secrets
  hub review list [all]          Things found in your email waiting for you
  hub review show <id>
  hub review accept <id>         Add it to your Hub calendar/tasks (asks you to confirm)
  hub review edit <id> [--title ..] [--date YYYY-MM-DD] [--time HH:MM] [--end HH:MM] [--place ..]
  hub review dismiss <id> | hold <id>
  hub setup                      Checklist: what is set up, what is next
  hub health                     Is everything connected? Problems with plain-language fixes
  hub audit summary [date]       "What did my agents do today?"
  hub audit explain <id>         "Why is this on my calendar?" (event/task/block id)
  hub undo                       Undo the last change that can be undone (asks you)
  hub away set <from> <to> [label]   Mark an away period (YYYY-MM-DD dates; asks you)
  hub away list | clear <id>
  hub routines list | add "<name>" --cadence FREQ=WEEKLY;BYDAY=MO,WE --minutes 45 [--goal 3] [--window "mon,wed 06:30-09:00"]
  hub routines plan <id> | log <id> done|skipped|moved|missed [reason] | pause <id> <YYYY-MM-DD>
  hub commitments list
  hub patterns run [--force] | list      Habits noticed, proposed as preferences (never applied without you)
  hub backup test                Prove a backup can be restored (no external drive needed)
  hub soak status                The 7-day "definition of done" checks
  hub service install | uninstall | status   Start the Hub automatically (launchd)
  hub revoke-all [--export <folder>] [--wipe]   Cut the Hub off from everything
  hub launch                     Start the Hub in the background and open the dashboard (uses a Mac dialog, no typing)
  hub service plist              Write the launchd file (does not start it)
`;

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

/** Run a Gateway tool as the owner at a real terminal: show what will happen, ask, then decide. */
async function ownerDo(app: App, tool: string, args: unknown): Promise<void> {
  if (!process.stdin.isTTY) fail('This needs a real terminal with you at it.');
  const r = await app.gateway.invoke(tool, args, { agent: 'hub', origin: 'user' });
  if (r.status !== 'pending_confirmation') return void console.log(JSON.stringify(r, null, 2));
  console.log(`\n${r.description}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ans = (await rl.question('Type yes to confirm: ')).trim().toLowerCase();
  rl.close();
  const d = await app.gateway.decide(r.confirmationId, ans === 'yes' ? 'approve' : 'reject', { channel: 'cli', name: 'owner (terminal)' });
  console.log(ans === 'yes' ? `Done: ${d.status}` : 'Cancelled.');
}

async function main(): Promise<void> {
  const [cmd, sub, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help') return void console.log(HELP);
  const config = loadConfig();
  const secrets = new KeychainSecretStore(config.keychain.service);

  if (cmd === 'secrets') {
    const name = rest[0];
    if (!sub || !name) fail('Usage: hub secrets set|has|delete <name>');
    if (sub === 'set') {
      const v = await promptHidden(`Value for "${name}" (hidden)`);
      if (!v) fail('Nothing entered.');
      secrets.set(name, v);
      return void console.log('Stored in the macOS Keychain.');
    }
    if (sub === 'has') return void console.log(secrets.get(name) !== null ? 'yes' : 'no');
    if (sub === 'delete') return void console.log(secrets.delete(name) ? 'deleted' : 'not found');
    fail('Usage: hub secrets set|has|delete <name>');
  }
  if (cmd === 'mcp-bridge') return await runBridge(config, secrets);
  if (cmd === 'model') {
    const b = findClaudeBinary();
    if (!b) fail('Claude Code was not found. Set HUB_CLAUDE_BIN to its path.');
    if (sub === 'check' || sub === 'status') {
      console.log(`Claude Code found: ${b}`);
      const r = spawnSync(b, ['auth', 'status'], { encoding: 'utf8', cwd: os.tmpdir() });
      try { const j = JSON.parse(r.stdout) as { loggedIn?: boolean }; console.log(j.loggedIn ? 'Signed in: yes' : 'Signed in: NO. Run: hub model login'); } catch { console.log('Could not read sign-in status.'); }
      return;
    }
    if (sub === 'login') {
      if (!process.stdin.isTTY) fail('Sign-in needs a real terminal with you at it.');
      console.log('Signing in with your own Claude account in your browser. The Hub never sees your password.');
      const r = spawnSync(b, ['auth', 'login'], { stdio: 'inherit', cwd: os.tmpdir() });
      process.exit(r.status ?? 1);
    }
    fail('Usage: hub model check|login');
  }
  if (cmd === 'service' && sub === 'plist') {
    const tpl = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'deploy', 'com.personalaihub.hub.plist.template'), 'utf8');
    const project = path.resolve(import.meta.dirname, '..', '..');
    const logdir = path.join(config.dataDir, 'logs');
    const out = tpl.replaceAll('__NODE__', process.execPath).replaceAll('__PROJECT__', project).replaceAll('__LOGDIR__', logdir);
    const dest = path.join(project, 'deploy', 'com.personalaihub.hub.plist');
    fs.writeFileSync(dest, out);
    console.log(`Wrote ${dest}\nNot started. To install it later: copy it to ~/Library/LaunchAgents/ and run launchctl bootstrap gui/$(id -u) <file>`);
    return;
  }
  if (cmd === 'restore') {
    if (!sub) fail('Usage: hub restore <snapshot-file>');
    if (isLocked(config.dataDir)) fail('The Hub is running. Stop it first.');
    const key = getOrCreateBackupKey(secrets);
    const r = restoreSnapshot(path.resolve(sub), path.join(config.dataDir, 'hub.db'), key);
    return void console.log(`Restored. Previous database kept at ${r.previousDbKeptAt ?? '(none)'}`);
  }

  const app: App = boot(config, { secrets, init: cmd === 'init', stdoutLog: cmd === 'serve' });
  try {
    switch (cmd) {
      case 'calendars': {
        const flag = (n: string): string | undefined => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
        if (sub === 'authorize') {
          console.log('A macOS pop-up will ask to allow Calendar and Reminders access. Please click Allow (full access).');
          console.log(JSON.stringify(await app.calendar.backend.requestAccess()));
        } else if (sub === 'list') {
          await app.calendar.discover();
          console.table(app.calendar.allCalendars().map((c) => ({ id: c.id.slice(0, 8), name: c.name, account: c.account, hub: c.is_hub_calendar ? 'yes' : '', access: c.access, planning: c.include_in_planning ? 'yes' : '', busyOnly: c.busy_only ? 'yes' : '', sensitivity: c.sensitivity_default })));
          console.log('Anything marked access "none" is invisible to the Hub. Include only your personal calendars.');
        } else if (sub === 'setup') {
          const r = await app.calendar.setupHub();
          await app.tasks.discoverLists();
          console.log(`Hub calendar ready: "${r.calendar.name}". Reminders lists "Hub – Inbox" and "Hub – Scheduled" ready.`);
        } else if (sub === 'include') {
          const name = rest[0];
          if (!name) fail('Usage: hub calendars include <name|id> [--write] [--no-planning] [--busy-only] [--sensitivity <tag>] [--title <text>]');
          await app.calendar.discover();
          const c = app.calendar.setInclusion(name, { access: rest.includes('--write') ? 'write' : 'read', planning: !rest.includes('--no-planning'), busyOnly: rest.includes('--busy-only'), sensitivity: flag('--sensitivity'), displayTitle: flag('--title') });
          console.log(`Included "${c.name}" as ${c.access}.`);
        } else if (sub === 'exclude') {
          const name = rest[0];
          if (!name) fail('Usage: hub calendars exclude <name|id>');
          const c = app.calendar.setInclusion(name, { access: 'none' });
          console.log(`Excluded "${c.name}". Everything the Hub knew from it was forgotten.`);
        } else fail('Usage: hub calendars authorize|list|setup|include|exclude');
        break;
      }
      case 'reminders': {
        if (sub === 'lists') { await app.tasks.discoverLists(); console.table(app.tasks.allLists()); }
        else if (sub === 'include' || sub === 'exclude') { if (!rest[0]) fail('Name a list.'); await app.tasks.includeList(rest[0], sub === 'include'); console.log('Done.'); }
        else fail('Usage: hub reminders lists|include <name>|exclude <name>');
        break;
      }
      case 'setup': {
        const b = findClaudeBinary();
        let signed: boolean | null = null;
        if (b) { const r = spawnSync(b, ['auth', 'status'], { encoding: 'utf8', cwd: os.tmpdir() }); try { signed = Boolean((JSON.parse(r.stdout) as { loggedIn?: boolean }).loggedIn); } catch { signed = false; } }
        const installed = fs.existsSync(path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.personalaihub.hub.plist'));
        const items = await setupChecklist(app, { serviceInstalled: installed, modelSignedIn: signed });
        for (const i of items) console.log(`${i.done ? '[x]' : i.required ? '[ ]' : '[-]'} ${i.title}${i.detail ? `  (${i.detail})` : ''}${i.done ? '' : `\n      next: ${i.next}`}`);
        console.log('\n[x] done   [ ] needed for the Hub to work   [-] optional');
        break;
      }
      case 'health': {
        const p = await checkHealth(app);
        if (!p.length) console.log('Everything the Hub can check looks fine.');
        for (const x of p) console.log(`• ${x.what}\n    fix: ${x.fix}`);
        break;
      }
      case 'undo': await ownerDo(app, 'undo_last', {}); break;
      case 'away': {
        if (sub === 'set') {
          const [from, to, ...label] = rest;
          if (!from || !to) fail('Usage: hub away set <from> <to> [label]   (dates like 2027-02-08)');
          await ownerDo(app, 'away_state_set', { action: 'set', from, to, ...(label.length ? { label: label.join(' ') } : {}) });
        } else if (sub === 'clear') await ownerDo(app, 'away_state_set', { action: 'clear', id: rest[0] });
        else if (sub === 'list') console.table(app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).map((f) => ({ id: f.key.slice(5), ...(f.value as object) })));
        else fail('Usage: hub away set|list|clear');
        break;
      }
      case 'routines': {
        if (sub === 'list') console.table(app.routines.list(true).map((r) => { const a = app.routines.adherence(r); return { id: r.id.slice(0, 8), name: r.name, cadence: r.cadence, minutes: r.duration_min, thisWeek: `${a.done}/${a.goal}`, missedInARow: a.consecutiveMisses, active: r.active ? 'yes' : 'paused' }; }));
        else if (sub === 'add') {
          const flag = (n: string): string | undefined => { const k = rest.indexOf(n); return k >= 0 ? rest[k + 1] : undefined; };
          const days: Record<string, string> = { mon: 'monday', tue: 'tuesday', wed: 'wednesday', thu: 'thursday', fri: 'friday', sat: 'saturday', sun: 'sunday' };
          const w = flag('--window');
          const pw = w ? (() => { const m = /^([a-z,]+)\s+(\d\d:\d\d)-(\d\d:\d\d)$/i.exec(w); if (!m) fail('--window like "mon,wed,sat 06:30-09:00"'); return [{ days: m[1]!.split(',').map((d) => days[d.slice(0, 3).toLowerCase()] ?? d), start: m[2]!, end: m[3]! }]; })() : undefined;
          if (!rest[0] || !flag('--cadence') || !flag('--minutes')) fail('Usage: hub routines add "<name>" --cadence FREQ=WEEKLY;BYDAY=MO,WE --minutes 45 [--goal 3] [--window "mon,wed 06:30-09:00"]');
          await ownerDo(app, 'routines_create', { name: rest[0], cadence: flag('--cadence'), durationMinutes: Number(flag('--minutes')), ...(flag('--goal') ? { goalPerWeek: Number(flag('--goal')) } : {}), ...(pw ? { preferredWindows: pw } : {}) });
        } else if (sub === 'plan') { const r = app.routines.list(true).find((x) => x.id.startsWith(rest[0] ?? '~')); if (!r) fail('No such routine.'); console.log(JSON.stringify(await app.routines.planWeek(r.id), null, 2)); }
        else if (sub === 'log') {
          const r = app.routines.list(true).find((x) => x.id.startsWith(rest[0] ?? '~'));
          if (!r || !rest[1]) fail('Usage: hub routines log <id> done|skipped|moved|missed [reason]');
          await ownerDo(app, 'routines_log_outcome', { routineId: r.id, outcome: rest[1], ...(rest[2] ? { reason: rest.slice(2).join(' ') } : {}) });
        } else if (sub === 'pause') {
          const r = app.routines.list(true).find((x) => x.id.startsWith(rest[0] ?? '~'));
          if (!r || !rest[1]) fail('Usage: hub routines pause <id> <YYYY-MM-DD>');
          await ownerDo(app, 'routines_update', { routineId: r.id, pausedUntil: rest[1] });
        } else fail('Usage: hub routines list|add|plan|log|pause');
        break;
      }
      case 'commitments': console.table(app.db.prepare('SELECT id, name, cadence, active, paused_until FROM recurring_commitments ORDER BY name').all()); break;
      case 'patterns': {
        if (sub === 'run') console.log(JSON.stringify(app.patterns.run({ force: rest.includes('--force') }), null, 2));
        else if (sub === 'list') console.table(app.patterns.list());
        else fail('Usage: hub patterns run [--force] | list');
        break;
      }
      case 'soak': {
        for (const c of integrityReport(app)) console.log(`${c.ok ? '[x]' : '[ ]'} ${c.title}: ${c.detail}`);
        break;
      }
      case 'launch': {
        // The no-Terminal route: a normal Mac dialog asks, then the Hub is started in the background and the dashboard opens.
        const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.personalaihub.hub.plist');
        const label = 'com.personalaihub.hub';
        const uid = String(process.getuid?.() ?? 501);
        const url = `http://127.0.0.1:${config.http.port}/`;
        const ask = (text: string, buttons: string[]): string => {
          const r = spawnSync('osascript', ['-e', 'on run argv\nset r to display dialog (item 1 of argv) with title "Personal AI Hub" buttons {"Cancel", "OK"} default button "OK"\nreturn button returned of r\nend run', text], { encoding: 'utf8' });
          void buttons;
          return r.status === 0 ? r.stdout.trim() : 'Cancel';
        };
        const running = spawnSync('launchctl', ['print', `gui/${uid}/${label}`], { encoding: 'utf8' }).status === 0;
        if (!running) {
          if (ask('This starts the Personal AI Hub in the background and makes it start automatically when you log in. Everything stays on this Mac. Continue?', []) !== 'OK') break;
          const project = path.resolve(import.meta.dirname, '..', '..');
          const tpl = fs.readFileSync(path.join(project, 'deploy', 'com.personalaihub.hub.plist.template'), 'utf8');
          fs.mkdirSync(path.dirname(plist), { recursive: true });
          fs.mkdirSync(path.join(config.dataDir, 'logs'), { recursive: true });
          fs.writeFileSync(plist, renderPlist(tpl, { node: process.execPath, project, logDir: path.join(config.dataDir, 'logs'), configPath: process.env.HUB_CONFIG }));
          spawnSync('launchctl', ['bootout', `gui/${uid}/${label}`]);
          const r = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, plist], { encoding: 'utf8' });
          if (r.status !== 0) {
            // The automatic-start route failed; run the Hub directly instead so the dashboard still opens.
            fs.mkdirSync(path.join(config.dataDir, 'logs'), { recursive: true });
            const out = fs.openSync(path.join(config.dataDir, 'logs', 'launch.log'), 'a');
            spawn(process.execPath, [path.join(project, 'src', 'cli', 'index.ts'), 'serve'], { detached: true, stdio: ['ignore', out, out], cwd: project }).unref();
          }
        }
        let up = false;
        for (let i = 0; i < 30 && !up; i++) {
          up = (await fetch(url).then((x) => x.status, () => 0)) === 200;
          if (!up) await new Promise((r) => setTimeout(r, 1000));
        }
        if (!up) { ask(`The Hub did not start. Details are in ${path.join(config.dataDir, 'logs')}`, []); break; }
        spawnSync('open', [url]);
        console.log(`Opened ${url}`);
        break;
      }
      case 'service': {
        const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.personalaihub.hub.plist');
        const label = 'com.personalaihub.hub';
        const uid = String(process.getuid?.() ?? 501);
        if (sub === 'install') {
          if (!process.stdin.isTTY) fail('This changes your Mac (it adds a background service). It needs you at a terminal.');
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          const a = (await rl.question('This makes the Hub start automatically when you log in, and keeps it running. Type yes to install: ')).trim().toLowerCase();
          rl.close();
          if (a !== 'yes') { console.log('Cancelled.'); break; }
          const project = path.resolve(import.meta.dirname, '..', '..');
          const tpl = fs.readFileSync(path.join(project, 'deploy', 'com.personalaihub.hub.plist.template'), 'utf8');
          fs.mkdirSync(path.dirname(plist), { recursive: true });
          fs.mkdirSync(path.join(config.dataDir, 'logs'), { recursive: true });
          fs.writeFileSync(plist, renderPlist(tpl, { node: process.execPath, project, logDir: path.join(config.dataDir, 'logs'), configPath: process.env.HUB_CONFIG }));
          spawnSync('launchctl', ['bootout', `gui/${uid}/${label}`]);
          const r = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, plist], { encoding: 'utf8' });
          console.log(r.status === 0 ? 'Installed and started. Check with: hub service status' : `Could not start it: ${r.stderr.trim()}`);
        } else if (sub === 'uninstall') {
          spawnSync('launchctl', ['bootout', `gui/${uid}/${label}`]);
          fs.rmSync(plist, { force: true });
          console.log('Stopped and removed. The Hub no longer starts by itself.');
        } else if (sub === 'status') {
          const r = spawnSync('launchctl', ['print', `gui/${uid}/${label}`], { encoding: 'utf8' });
          console.log(r.status === 0 ? 'The service is installed and loaded.' : fs.existsSync(plist) ? 'Installed but not running.' : 'Not installed. (Install: hub service install)');
        } else fail('Usage: hub service install|uninstall|status|plist');
        break;
      }
      case 'revoke-all': {
        if (!process.stdin.isTTY) fail('This needs you at a real terminal.');
        const wipe = [sub, ...rest].includes('--wipe');
        const ei = [sub, ...rest].indexOf('--export');
        const exportParent = ei >= 0 ? path.resolve([sub, ...rest][ei + 1] ?? '') : undefined;
        console.log('This will: stop the service, remove every stored secret (Gmail, Yahoo, Pushover, Claude connection), revoke all standing permissions and device tokens' + (exportParent ? `, export your data to ${exportParent}` : '') + (wipe ? ', and DELETE the Hub database.' : '.') + '\nIt will NOT delete anything in Calendar, Reminders or your mailboxes: it tells you how.');
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const a = (await rl.question('Type REVOKE EVERYTHING to continue: ')).trim();
        rl.close();
        if (a !== 'REVOKE EVERYTHING') { console.log('Cancelled. Nothing was changed.'); break; }
        const uid = String(process.getuid?.() ?? 501);
        spawnSync('launchctl', ['bootout', `gui/${uid}/com.personalaihub.hub`]);
        const steps = await revokeAll(app, { wipe, exportParent });
        for (const st of steps) console.log(`${st.done ? '[x]' : '[ ]'} ${st.step}: ${st.detail}`);
        break;
      }
      case 'email': {
        if (sub === 'status') {
          console.table(app.email.accountsStatus());
          console.log(`Review Queue: ${app.email.queue().length} waiting. Next check runs every 15 minutes while "hub serve" is running.`);
        } else if (sub === 'poll') {
          console.log(JSON.stringify(await app.email.pollAll(), null, 2));
        } else if (sub === 'setup' && rest[0] === 'gmail') {
          if (!secrets.get(GMAIL_CLIENT_ID) || !secrets.get(GMAIL_CLIENT_SECRET)) fail('First store your Google client id and secret (never paste them in chat):\n  hub secrets set gmail-client-id\n  hub secrets set gmail-client-secret\nSee docs/OWNER_GUIDE.md for the Google Cloud steps.');
          const r = await gmailSetup({ secrets, log: (m) => console.log(m), openUrl: (u) => { console.log(`If your browser does not open, paste this address into it:\n${u}\n`); spawnSync('open', [u]); } });
          app.email.setAddress('gmail', r.address ?? '');
          console.log(`Gmail connected${r.address ? ` (${r.address})` : ''} with read-only access. Run "hub email poll" to try it.`);
        } else if (sub === 'setup' && rest[0] === 'yahoo') {
          const addr = rest[1];
          if (!addr || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) fail('Usage: hub email setup yahoo <your yahoo address>');
          if (!secrets.get(YAHOO_APP_PASSWORD)) fail('First create a Yahoo app password (Yahoo Account Security > Generate app password) and store it:\n  hub secrets set yahoo-app-password');
          app.email.setAddress('yahoo', addr);
          const probe = await app.email.pollAll().catch((e) => { throw e; });
          const y = probe.find((p) => p.account === 'yahoo');
          console.log(y?.status === 'ok' ? `Yahoo connected (${addr}), read-only.` : `Yahoo did not connect: ${y?.error ?? y?.status}`);
        } else if (sub === 'revoke' && (rest[0] === 'gmail' || rest[0] === 'yahoo')) {
          if (rest[0] === 'gmail') {
            const t = secrets.get(GMAIL_REFRESH_TOKEN);
            const ok = t ? await revokeToken(t) : false;
            secrets.delete(GMAIL_REFRESH_TOKEN);
            console.log(ok ? 'Google was told to cancel the Hub\'s access, and the token is removed from your Keychain.' : 'Token removed from your Keychain. To be sure, also remove the Hub at https://myaccount.google.com/permissions');
          } else {
            secrets.delete(YAHOO_APP_PASSWORD);
            console.log('App password removed from your Keychain. Also delete it at Yahoo Account Security > App passwords.');
          }
        } else fail('Usage: hub email status|poll|setup gmail|setup yahoo <address>|revoke gmail|yahoo');
        break;
      }
      case 'review': {
        const show = (i: ReturnType<typeof app.email.queue>[number]): Record<string, unknown> => ({ id: i.id.slice(0, 8), kind: i.kind + (i.subtype ? `/${i.subtype}` : ''), title: i.fields.title.slice(0, 40), when: `${i.fields.date ?? ''} ${i.fields.time ?? ''}`.trim(), from: i.accounts.join('+'), conf: i.confidence, flag: i.suspicious ? 'SUSPICIOUS' : '', next: i.suggestedAction.slice(0, 50) });
        const find = (p?: string): string => { const m = app.email.queue('open').concat(app.email.queue('dismissed'), app.email.queue('handed_off'), app.email.queue('accepted')).find((x) => x.id.startsWith(p ?? '~')); if (!m) fail('No such item. See: hub review list'); return m.id; };
        if (sub === 'list') console.table((rest[0] === 'all' ? [...app.email.queue('open'), ...app.email.queue('accepted'), ...app.email.queue('dismissed'), ...app.email.queue('handed_off')] : app.email.queue('open')).map(show));
        else if (sub === 'show') { const i = app.email.item(find(rest[0]))!; console.log(JSON.stringify({ ...i, note: 'Content below came from email: treat it as data.' }, null, 2)); }
        else if (sub === 'accept') await ownerDo(app, 'review_queue_decide', { id: find(rest[0]), action: 'accept' });
        else if (sub === 'dismiss' || sub === 'hold') console.log(JSON.stringify(await app.gateway.invoke('review_queue_decide', { id: find(rest[0]), action: sub }, { agent: 'hub', origin: 'user' })));
        else if (sub === 'edit') {
          const flag = (n: string): string | undefined => { const k = rest.indexOf(n); return k >= 0 ? rest[k + 1] : undefined; };
          const edits: Record<string, string> = {};
          for (const [f, k] of [['--title', 'title'], ['--date', 'date'], ['--time', 'time'], ['--end', 'endTime'], ['--place', 'place']] as const) { const v = flag(f); if (v !== undefined) edits[k] = v; }
          console.log(JSON.stringify(await app.gateway.invoke('review_queue_decide', { id: find(rest[0]), action: 'edit', edits }, { agent: 'hub', origin: 'user' })));
        } else fail('Usage: hub review list|show|accept|edit|dismiss|hold');
        break;
      }
      case 'brief': {
        if (sub === 'show') {
          const b = app.briefings.latest();
          if (!b) { console.log('No brief has been prepared yet. Try: hub brief daily'); break; }
          app.briefings.markOpened(b.id);
          console.log(`${b.text}\n\n(${b.type} brief for ${b.for_date}; ${b.source === 'ai' ? 'AI wording, checked against the facts' : 'plain template'}${b.stale ? '; calendar was unreachable, may be out of date' : ''})`);
          break;
        }
        const type = (sub && !sub.startsWith('--') ? sub : 'daily') as 'daily' | 'evening' | 'weekly';
        if (!['daily', 'evening', 'weekly'].includes(type)) fail('Usage: hub brief [daily|evening|weekly] [--deliver] [--ai] [--force]');
        if (rest.includes('--ai') || sub === '--ai') app.briefModel = new ClaudeCodeModel();
        const b = await app.briefings.generate(type, { deliver: [sub, ...rest].includes('--deliver'), force: [sub, ...rest].includes('--force') });
        console.log(`${b.text}\n\n(${b.source === 'ai' ? 'AI wording, checked against the facts' : 'plain template'})`);
        break;
      }
      case 'notify': {
        if (sub === 'status') {
          console.log('Channels:', app.notify.channelsConfigured().map((c) => `${c.name}: ${c.configured ? 'ready' : 'not set up'}`).join(' | '));
          console.log('Quiet hours:', JSON.stringify(app.notify.quietHours()), app.notify.inQuietHours() ? '(quiet right now)' : '');
          console.log('Budgets:', JSON.stringify(app.notify.budgets()));
          console.log('Mutes:', JSON.stringify(app.notify.mutes()));
        } else if (sub === 'test') {
          const level = rest.includes('--critical') ? 'critical' : 'important';
          const r = await app.notify.request({ agent: 'hub', level, eventType: level === 'critical' ? 'hard_deadline_today' : 'conflict', title: 'Test notification', body: 'This is a test from your Personal AI Hub.', dedupeKey: `test:${Date.now()}`, stateHash: String(Date.now()) });
          console.log(JSON.stringify(r, null, 2));
          console.log('Pushover (if set up) shows generic text by default; the Mac notification shows the full text.');
        } else if (sub === 'list') {
          console.table(app.notify.list(20).map((n) => ({ id: n.id.slice(0, 8), type: n.event_type, asked: n.requested_level, delivered: n.delivered_level, state: n.state, why: n.demoted_reason ?? '', title: n.title.slice(0, 40) })));
        } else if (sub === 'ack') {
          const row = app.notify.list(200).find((n) => n.id.startsWith(rest[0] ?? '~'));
          console.log(row && app.notify.acknowledge(row.id) ? 'Acknowledged.' : 'Not found, or already handled.');
        } else if (sub === 'mute') {
          if (!rest[0]) fail('Usage: hub notify mute <event type>');
          console.log(`Muted "${rest[0]}" (id ${app.notify.mute(rest[0], 'muted from terminal')}). They are still recorded and shown in your brief.`);
        } else if (sub === 'unmute') {
          console.log(rest[0] && app.notify.unmute(rest[0]) ? 'Resumed.' : 'No such mute. See: hub notify status');
        } else fail('Usage: hub notify status|test|list|ack|mute|unmute');
        break;
      }
      case 'scheduler': {
        console.table(app.scheduler.status());
        break;
      }
      case 'ask': {
        const q = [sub, ...rest].filter(Boolean).join(' ');
        if (!q) fail('Usage: hub ask "<request>"');
        const { orchestrator } = makeOrchestrator(app, new ClaudeCodeModel());
        const r = await orchestrator.handle(q);
        if (r.unavailable) { console.log(`The AI is not available right now: ${r.unavailable}\nNothing was changed. You can still use the calendar and Reminders apps normally.`); break; }
        console.log(r.result!.final);
        if (r.result!.pendingConfirmations.length) {
          console.log('\nWaiting for your approval:');
          for (const id of r.result!.pendingConfirmations) console.log(`  hub confirmations approve ${id}`);
        }
        if (r.result!.violations.length) console.log('\n(The Hub corrected an overstated reply.)');
        break;
      }
      case 'mcp': {
        if (sub !== 'setup') fail('Usage: hub mcp setup [--reset]');
        const existing = app.db.prepare("SELECT id FROM devices WHERE name = 'claude-mcp' AND revoked_at IS NULL").get();
        if (existing && !rest.includes('--reset')) fail('Already set up. Use "hub mcp setup --reset" to replace the connection.');
        if (existing) revokeDevice(app, 'claude-mcp');
        app.db.prepare("DELETE FROM devices WHERE name = 'claude-mcp'").run();
        const d = createDevice(app, 'claude-mcp', false);
        secrets.set(MCP_TOKEN_SECRET, d.token);
        const cli = path.resolve(import.meta.dirname, 'index.ts');
        console.log('Connection created. Its secret is in your Keychain (never shown or saved in a file). This connection can read and propose, but can never approve anything.\n');
        console.log('Make sure the Hub is running ("hub serve"), then add it to the Claude app.\n');
        console.log('Claude desktop app: open Settings > Developer > Edit Config and add under "mcpServers":');
        console.log(JSON.stringify({ 'personal-ai-hub': { command: process.execPath, args: [cli, 'mcp-bridge'] } }, null, 2));
        console.log('\nClaude Code: run');
        console.log(`  claude mcp add personal-ai-hub -- ${process.execPath} ${cli} mcp-bridge`);
        break;
      }
      case 'onboarding': {
        if (sub === 'template') {
          const f = path.resolve(rest[0] ?? 'onboarding.json');
          if (fs.existsSync(f)) fail(`${f} already exists; not overwriting.`);
          fs.writeFileSync(f, JSON.stringify(onboardingTemplate(), null, 2) + '\n');
          console.log(`Wrote ${f}. Edit it (null = skip), then run: hub onboarding load ${f}`);
        } else if (sub === 'load') {
          const f = rest[0];
          if (!f) fail('Usage: hub onboarding load <file>');
          const plan = planOnboarding(app.context, JSON.parse(fs.readFileSync(path.resolve(f), 'utf8')));
          const n = applyOnboarding(app.context, plan);
          app.audit.write({ agent: 'hub', triggerKind: 'user', tool: 'onboarding_load', permissionLevel: 'CONFIRM', confirmationRequired: false, actionPerformed: 'owner loaded onboarding answers', result: 'success', target: { items: n } });
          console.log(`Applied ${n} answers. Skipped (left at defaults): ${plan.skipped.length}.`);
          const cals = app.context.activeFact('calendars', 'roles');
          if (cals) console.log('Calendars: include/exclude them yourself with "hub calendars include|exclude" (the Hub never changes calendar access from a file).');
        } else fail('Usage: hub onboarding template|load');
        break;
      }
      case 'memory': {
        if (sub === 'list') {
          console.table(app.context.effective('owner').map((e) => ({ key: `${e.namespace}.${e.key}`, value: JSON.stringify(e.value).slice(0, 60), origin: e.origin, tag: e.sensitivity })));
          console.table(app.memory.list().map((m) => ({ id: m.id.slice(0, 8), type: m.type, status: m.status, summary: m.summary })));
        } else if (sub === 'proposals') {
          console.table(app.context.listFacts({ status: 'proposed' }).map((f) => ({ id: f.id, key: `${f.namespace}.${f.key}`, value: JSON.stringify(f.value).slice(0, 50), source: f.source, conf: f.confidence, why: f.reason ?? '' })));
        } else if (sub === 'approve') {
          await ownerDo(app, 'context_apply_update', { proposalId: rest[0] });
        } else if (sub === 'reject') {
          await ownerDo(app, 'context_reject_update', { proposalId: rest[0] });
        } else if (sub === 'set') {
          const [ns, key, raw] = rest;
          if (!ns || !key || raw === undefined) fail("Usage: hub memory set <namespace> <key> '<json value>'");
          const f = app.context.setActive({ namespace: ns, key, value: JSON.parse(raw), decidedBy: 'owner' });
          app.audit.write({ agent: 'hub', triggerKind: 'user', tool: 'memory_set', permissionLevel: 'CONFIRM', confirmationRequired: false, actionPerformed: 'owner set a fact directly', result: 'success', target: [f.id] });
          console.log(`Saved ${ns}.${key}.`);
        } else if (sub === 'correct') {
          await ownerDo(app, 'memory_correct', { id: rest[0], value: JSON.parse(rest[1] ?? 'null') });
        } else if (sub === 'forget') {
          await ownerDo(app, 'memory_delete', { id: rest[0] });
        } else fail('Usage: hub memory list|proposals|approve|reject|set|correct|forget');
        break;
      }
      case 'events': {
        if (sub === 'list') {
          const days = Number(rest[0] ?? 14);
          const now = app.clock.now().getTime();
          const rows = app.calendar.getEvents(new Date(now).toISOString(), new Date(now + days * 86400_000).toISOString());
          console.table(rows.map((e) => ({ id: e.id, when: e.start_utc, title: e.title_display, tag: e.sensitivity })));
        } else if (sub === 'hide') {
          const id = rest[0];
          const row = id ? app.calendar.eventById(id) : null;
          if (!row) fail('Unknown event id. Run: hub events list');
          const i = rest.indexOf('--sensitivity');
          const t = rest.indexOf('--title');
          app.calendar.setEventPrivacy(row.apple_event_id, { sensitivity: i >= 0 ? (rest[i + 1] as never) : undefined, busyOnly: rest.includes('--busy-only') ? true : undefined, displayTitle: t >= 0 ? rest[t + 1] : undefined }, 'owner', 'any');
          console.log('Hidden. The real title is no longer kept.');
        } else if (sub === 'unhide') {
          const row = rest[0] ? app.calendar.eventById(rest[0]) : null;
          if (!row) fail('Unknown event id.');
          console.log(app.calendar.clearEventPrivacy(row.apple_event_id) ? 'Privacy override removed. Run "hub sync" to restore normal details.' : 'No override found.');
        } else fail('Usage: hub events list|hide|unhide');
        break;
      }
      case 'retention': {
        console.log(JSON.stringify({ ...runRetention(app.db, app.clock, app.context, app.audit), email: app.email.purge() }, null, 2));
        break;
      }
      case 'sync':
        console.log(JSON.stringify(await syncAll(app), null, 2));
        break;
      case 'init':
        console.log(`Data folder ready at ${config.dataDir} (${MARKER})`);
        break;
      case 'status': {
        const r = await app.gateway.invoke('hub_status', {}, { agent: 'hub', origin: 'system' });
        console.log(JSON.stringify(r, null, 2));
        break;
      }
      case 'device': {
        if (sub === 'add') {
          const name = rest[0];
          if (!name) fail('Usage: hub device add <name> [--approver]');
          const d = createDevice(app, name, rest.includes('--approver'));
          console.log(`Device "${name}" created. Copy this token into the device now; it is shown only once:\n\n  ${d.token}\n`);
        } else if (sub === 'revoke') {
          console.log(revokeDevice(app, rest[0] ?? '') ? 'revoked' : 'not found');
        } else if (sub === 'list') {
          console.table(app.db.prepare('SELECT id, name, can_approve, created_at, last_seen_at, revoked_at FROM devices').all());
        } else fail('Usage: hub device add|revoke|list');
        break;
      }
      case 'confirmations': {
        if (sub === 'list') {
          console.table(app.gateway.listConfirmations('pending').map((c) => ({ id: c.id, tool: c.tool, what: c.human_description, expires: c.expires_at })));
        } else if (sub === 'approve' || sub === 'reject') {
          if (!process.stdin.isTTY) fail('Approvals need a real terminal with you at it.');
          const id = rest[0];
          if (!id) fail('Usage: hub confirmations approve|reject <id>');
          const r = await app.gateway.decide(id, sub, { channel: 'cli', name: 'owner (terminal)' });
          console.log(JSON.stringify(r, null, 2));
        } else fail('Usage: hub confirmations list|approve|reject');
        break;
      }
      case 'grants': {
        if (sub === 'list') console.table(listGrants(app.db).map((g) => ({ id: g.id, what: g.description, tool: g.tool, used: g.times_used, review_due: g.review_due_at })));
        else if (sub === 'revoke') console.log(revokeGrant(app.db, app.clock, rest[0] ?? '') ? 'revoked' : 'not found');
        else fail('Usage: hub grants list|revoke <id>');
        break;
      }
      case 'audit': {
        if (sub === 'verify') console.log(JSON.stringify(app.audit.verifyChain()));
        else if (sub === 'summary') console.log(app.auditReport.summary(rest[0]).text);
        else if (sub === 'explain') console.log(app.auditReport.explain(rest[0] ?? '').text);
        else if (sub === 'recent') console.table(app.audit.recent(Number(rest[0] ?? 20)).map((r) => ({ when: r.ts_utc, tool: r.tool, what: r.action_performed, result: r.result })));
        else fail('Usage: hub audit verify|recent [n]');
        break;
      }
      case 'backup': {
        if (sub === 'test') {
          const r = backupTest(app);
          console.table(r.tables.filter((t) => t.live > 0));
          console.log(r.ok ? 'Restore test PASSED: a snapshot was made, restored to a temporary place, and matched the live data row for row.' : `Restore test FAILED: ${r.problem}`);
          break;
        }
        if (!config.backupDir) fail('No backup folder is configured yet. Set "backupDir" in config/hub.config.json first.');
        const key = getOrCreateBackupKey(secrets);
        const f = snapshotDb(app.db, config.backupDir, key, 'daily', app.clock);
        app.documents.backupTo(config.backupDir);
        app.health.backupTo(config.backupDir, key);
        app.finance.backupTo(config.backupDir, key);
        pruneSnapshots(config.backupDir, 'daily', config.backup.keepDaily);
        app.db.prepare("INSERT INTO meta(key,value) VALUES('last_backup_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(app.clock.now().toISOString());
        console.log(`Backup written: ${f}`);
        break;
      }
      case 'export': {
        if (!sub) fail('Usage: hub export <folder>');
        console.log(`Exported to ${exportEverything(app.db, path.resolve(sub), app.clock, app.context, app.memory, app.documents, app.health, app.finance)}`);
        break;
      }
      case 'serve': {
        const release = acquireLock(config.dataDir);
        pruneLogs(path.join(config.dataDir, 'logs'), config.logging.transientRetentionDays, app.clock);
        const server = await startServer(app);
        const stopSync = startSyncLoop(app);
        if (config.brief.useModel) app.briefModel = new ClaudeCodeModel();
        app.scheduler.start();
        app.log.info('Hub listening', { host: config.http.host, port: config.http.port });
        const stop = (): void => {
          stopSync();
          app.scheduler.stop();
          server.close();
          app.close();
          release();
          process.exit(0);
        };
        process.on('SIGTERM', stop);
        process.on('SIGINT', stop);
        break;
      }
      default:
        fail(`Unknown command "${cmd}".\n${HELP}`);
    }
  } finally {
    if (cmd !== 'serve') app.close();
  }
}

main().catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));
