import fs from 'node:fs';
import path from 'node:path';
import type { Clock } from '../clock.ts';
import type { ContextService } from '../context/service.ts';
import { exportAll, type Db } from '../db/index.ts';
import type { MemoryService } from './service.ts';

/** Everything the Hub holds, as readable files: JSON per table, audit CSV, and a plain-language memory.md. */
export function exportEverything(db: Db, outParent: string, clock: Clock, context: ContextService, memory: MemoryService, documents?: { exportTo(dir: string): { files: number } }, health?: { exportTo(dir: string): { files: number } }, finance?: { exportTo(dir: string): { files: number } }): string {
  const dir = exportAll(db, outParent, clock);
  const docs = documents?.exportTo(dir);
  const hl = health?.exportTo(dir);
  const fl = finance?.exportTo(dir);
  if (fl?.files) fs.appendFileSync(path.join(dir, 'README.md'), `\nThe money folder holds your bills, expenses, budgets and commitments, readable (names, shops and notes are decrypted). Keep this export somewhere private.\n`);
  if (hl?.files) fs.appendFileSync(path.join(dir, 'README.md'), `\nThe health folder holds your health data, readable (medical record names and details are decrypted). Keep this export somewhere private.\n`);
  if (docs?.files) fs.appendFileSync(path.join(dir, 'README.md'), `\nThe documents folder holds ${docs.files} stored document(s), decrypted for you. Keep this export somewhere private.\n`);
  const md: string[] = ['# What the Hub remembers about you', '', `Exported ${clock.now().toISOString()}`, ''];
  const section = (title: string, status: 'active' | 'proposed'): void => {
    const facts = context.listFacts({ status });
    md.push(`## ${title}`, '');
    if (!facts.length) md.push('_Nothing._', '');
    for (const f of facts) {
      md.push(`- **${f.namespace}.${f.key}** (${f.zone}, ${f.sensitivity}, ${f.source}, confidence ${f.confidence}): \`${JSON.stringify(f.value)}\`${f.reason ? ` — ${f.reason}` : ''}`);
    }
    md.push('');
  };
  section('Things you told me or approved', 'active');
  section('Proposed, waiting for your decision', 'proposed');
  md.push('## Memory items', '');
  const items = memory.list();
  if (!items.length) md.push('_Nothing._', '');
  for (const m of items) md.push(`- [${m.type}/${m.status}] ${m.summary} (owner: ${m.owner_agent}, ${m.sensitivity})`);
  md.push('');
  fs.writeFileSync(path.join(dir, 'memory.md'), md.join('\n'), { mode: 0o600 });
  return dir;
}
