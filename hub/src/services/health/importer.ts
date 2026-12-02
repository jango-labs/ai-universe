import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import type { Clock } from '../../core/clock.ts';
import type { Logger } from '../../core/log.ts';
import { stampOf } from './dates.ts';
import type { MetricDef } from './metrics.ts';
import { parseExportStream, type ExportHandlers, type QuantityIn, type SleepIn, type WorkoutIn } from './parse-export.ts';
import { parseFhirJson, type RecordIn } from './parse-fhir.ts';
import { parseJsonPayload, type AggregateNight, type JsonHandlers } from './parse-json.ts';
import { assembleNights, type Night, type Segment } from './sleep.ts';
import type { HealthStore } from './store.ts';

interface Agg { n: number; sum: number; min: number; max: number }
const POINT_BATCH = 4000;
const MAX_JSON_BYTES = 250 * 1024 * 1024;

export interface ImportReport {
  id: string;
  status: 'done' | 'partial' | 'failed' | 'duplicate';
  kind: string;
  fileName: string;
  counts: Record<string, number>;
  note: string;
  pendingFiles: number;
  dateFrom: string | null;
  dateTo: string | null;
}

const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex').slice(0, 32);

/** Collects what a file contains, then writes it in one go. Re-importing the same data is always safe. */
export class ImportSession implements JsonHandlers {
  private store: HealthStore;
  private sums = new Map<string, Agg & { def: MetricDef }>();
  private avgs = new Map<string, Agg & { def: MetricDef }>();
  private points: unknown[][] = [];
  private segments: Segment[] = [];
  private aggNights = new Map<string, AggregateNight>();
  private workouts: WorkoutIn[] = [];
  private records: RecordIn[] = [];
  counts: Record<string, number> = {};
  from: string | null = null;
  to: string | null = null;
  constructor(store: HealthStore) {
    this.store = store;
  }

  private bump(k: string, n = 1): void { this.counts[k] = (this.counts[k] ?? 0) + n; }
  private seen(date: string): void {
    if (!this.from || date < this.from) this.from = date;
    if (!this.to || date > this.to) this.to = date;
  }

  quantity(q: QuantityIn): void {
    const date = q.at.localDate;
    this.seen(date);
    if (q.def.agg === 'point') {
      this.points.push([q.def.key, new Date(q.at.ms).toISOString(), date, q.value, q.def.unit, q.source]);
      this.bump('points');
      if (this.points.length >= POINT_BATCH) this.flushPoints();
      return;
    }
    const map = q.def.agg === 'sum' ? this.sums : this.avgs;
    const key = q.def.agg === 'sum' ? `${date}|${q.def.key}|${q.source}` : `${date}|${q.def.key}`;
    const a = map.get(key);
    if (a) { a.n++; a.sum += q.value; if (q.value < a.min) a.min = q.value; if (q.value > a.max) a.max = q.value; }
    else map.set(key, { def: q.def, n: 1, sum: q.value, min: q.value, max: q.value });
    this.bump('readings');
  }
  sleep(s: SleepIn): void { this.segments.push({ stage: s.stage, startMs: s.start.ms, endMs: s.endMs, offsetMin: s.start.offsetMin, source: s.source }); this.bump('sleep_segments'); }
  workout(w: WorkoutIn): void { this.workouts.push(w); this.seen(w.start.localDate); this.bump('workouts'); }
  night(n: AggregateNight): void { this.aggNights.set(n.date, n); this.seen(n.date); this.bump('sleep_summaries'); }
  record(r: RecordIn): void { this.records.push(r); this.bump(`records_${r.kind}`); this.bump('records'); }

  private flushPoints(): void {
    if (!this.points.length) return;
    const db = this.store.db;
    const ins = db.prepare('INSERT OR IGNORE INTO metric_points (metric, ts_utc, local_date, value, unit, source) VALUES (?,?,?,?,?,?)');
    db.exec('BEGIN');
    try { for (const p of this.points) ins.run(...(p as [string, string, string, number, string, string])); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    this.points = [];
  }

  /** Write everything. Daily summaries and nights are replaced only when the new data is at least as complete as what is stored. */
  finish(): void {
    this.flushPoints();
    const db = this.store.db;
    db.exec('BEGIN');
    try {
      // cumulative measures: one source per day (the one with the larger total), so phone and watch are not added together
      const best = new Map<string, { date: string; def: MetricDef; src: string; a: Agg }>();
      for (const [k, a] of this.sums) {
        const [date, metric, src] = k.split('|') as [string, string, string];
        const id = `${date}|${metric}`;
        const cur = best.get(id);
        if (!cur || a.sum > cur.a.sum || (a.sum === cur.a.sum && a.n > cur.a.n)) best.set(id, { date, def: a.def, src, a });
      }
      // Totals only ever grow as more data arrives, so a total replaces a stored one only when it is at least as large.
      // Averaged measures are compared by how many readings they rest on.
      const upSum = db.prepare(`INSERT INTO metric_daily (date, metric, unit, n, sum, min, max, source) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(date, metric) DO UPDATE SET unit = excluded.unit, n = excluded.n, sum = excluded.sum, min = excluded.min, max = excluded.max, source = excluded.source WHERE excluded.sum >= metric_daily.sum`);
      const up = db.prepare(`INSERT INTO metric_daily (date, metric, unit, n, sum, min, max, source) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(date, metric) DO UPDATE SET unit = excluded.unit, n = excluded.n, sum = excluded.sum, min = excluded.min, max = excluded.max, source = excluded.source WHERE excluded.n >= metric_daily.n`);
      let days = 0;
      for (const b of best.values()) days += Number(upSum.run(b.date, b.def.key, b.def.unit, b.a.n, b.a.sum, b.a.min, b.a.max, b.src).changes);
      for (const [k, a] of this.avgs) {
        const [date, metric] = k.split('|') as [string, string];
        days += Number(up.run(date, metric, a.def.unit, a.n, a.sum, a.min, a.max, null).changes);
      }
      this.counts.daily_summaries = days;

      const nights: Night[] = assembleNights(this.segments);
      for (const [d, n] of this.aggNights) {
        if (!nights.some((x) => x.date === d)) nights.push({ date: d, bedStart: n.bedStart, wakeEnd: n.wakeEnd, inBedMin: n.inBedMin, asleepMin: n.asleepMin, coreMin: n.coreMin, deepMin: n.deepMin, remMin: n.remMin, awakeMin: n.awakeMin, napMin: 0, segments: 1, staged: n.coreMin + n.deepMin + n.remMin > 0 });
      }
      const nu = db.prepare(`INSERT INTO sleep_nights (date, bed_start, wake_end, in_bed_min, asleep_min, core_min, deep_min, rem_min, awake_min, nap_min, segments, staged) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(date) DO UPDATE SET bed_start = excluded.bed_start, wake_end = excluded.wake_end, in_bed_min = excluded.in_bed_min, asleep_min = excluded.asleep_min, core_min = excluded.core_min, deep_min = excluded.deep_min, rem_min = excluded.rem_min,
          awake_min = excluded.awake_min, nap_min = excluded.nap_min, segments = excluded.segments, staged = excluded.staged WHERE excluded.segments >= sleep_nights.segments`);
      let nightsWritten = 0;
      for (const n of nights) { nightsWritten += Number(nu.run(n.date, n.bedStart, n.wakeEnd, n.inBedMin, n.asleepMin, n.coreMin, n.deepMin, n.remMin, n.awakeMin, n.napMin, n.segments, n.staged ? 1 : 0).changes); this.seen(n.date); }
      this.counts.sleep_nights = nightsWritten;

      const wu = db.prepare('INSERT OR REPLACE INTO workouts (id, activity, start_utc, end_utc, local_date, duration_min, distance_m, energy_kcal, avg_hr, max_hr, source) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
      for (const w of this.workouts) {
        const id = sha(`${w.activity}|${w.start.ms}|${w.endMs}|${w.source}`);
        wu.run(id, w.activity, new Date(w.start.ms).toISOString(), new Date(w.endMs).toISOString(), w.start.localDate, w.durationMin, w.distanceM, w.energyKcal, w.avgHr, w.maxHr, w.source);
      }
      const ru = db.prepare('INSERT OR REPLACE INTO records (id, kind, date, status, name_key, value_num, flag, display, payload, imported_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
      const now = new Date().toISOString();
      for (const r of this.records) ru.run(r.id, r.kind, r.date, r.status, this.store.nameKey(r.name), r.valueNum, r.flag, this.store.encrypt(r.name), this.store.encrypt(JSON.stringify(r.details)), now);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

// ---------- files: zips, folders, iCloud placeholders ----------

/** Names of files in a folder that iCloud has not downloaded to this Mac yet. */
export function datalessIn(dir: string): Set<string> {
  const out = new Set<string>();
  if (process.platform !== 'darwin') return out;
  const r = spawnSync('/bin/ls', ['-lO', dir], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return out;
  for (const line of r.stdout.split('\n')) {
    if (!line.includes('dataless')) continue;
    const m = /\w{3}\s+\d+\s+(?:\d{4}|\d{2}:\d{2})\s+(.*)$/.exec(line);
    if (m) out.add(m[1]!);
  }
  return out;
}

/** Ask iCloud to download, and wait a limited time. Returns how many are still not here. */
export function materialize(dir: string, names: string[], waitMs: number): number {
  if (process.platform !== 'darwin' || !names.length) return 0;
  let pending = datalessIn(dir);
  const todo = names.filter((n) => pending.has(n));
  if (!todo.length) return 0;
  for (const n of todo.slice(0, 2000)) spawn('/usr/bin/brctl', ['download', path.join(dir, n)], { stdio: 'ignore' }).on('error', () => undefined).unref();
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    spawnSync('/bin/sleep', ['1']);
    pending = datalessIn(dir);
    if (!todo.some((n) => pending.has(n))) return 0;
  }
  return todo.filter((n) => pending.has(n)).length;
}

const escapeZipName = (n: string): string => n.replace(/([\\[\]*?])/g, '\\$1');
const safeEntry = (n: string): boolean => /^[^\0]+$/.test(n) && !n.startsWith('/') && !n.split('/').includes('..');

function zipEntries(zip: string): string[] {
  const r = spawnSync('/usr/bin/unzip', ['-Z1', zip], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('That file could not be opened as a zip. Is it the Apple Health export (export.zip)?');
  return r.stdout.split('\n').filter((n) => n && safeEntry(n));
}

export class HealthImporter {
  private store: HealthStore;
  private clock: Clock;
  private tz: () => string;
  private log: Logger | null;
  private fps = new Map<string, string | null>();
  constructor(store: HealthStore, clock: Clock, tz: () => string, log: Logger | null = null) {
    this.store = store;
    this.clock = clock;
    this.tz = tz;
    this.log = log;
  }

  private begin(kind: string, fileName: string, fingerprint: string | null, force = false): { id: string } | { duplicate: true } {
    if (fingerprint && !force) {
      const done = this.store.db.prepare("SELECT id FROM imports WHERE fingerprint = ? AND status = 'done'").get(fingerprint);
      if (done) return { duplicate: true };
    }
    const id = crypto.randomUUID();
    // a forced repeat must not collide with the unique 'done' fingerprint of the earlier run
    // the fingerprint is stored only when the import succeeds, so a failed or partial run can be retried
    this.store.db.prepare("INSERT INTO imports (id, kind, file_name, fingerprint, started_at, status) VALUES (?,?,?,?,?,'running')").run(id, kind, path.basename(fileName).slice(0, 120), null, this.clock.now().toISOString());
    this.fps.set(id, fingerprint);
    return { id };
  }

  private end(id: string, s: ImportSession, status: 'done' | 'partial' | 'failed', note: string, kind: string, fileName: string, pending = 0): ImportReport {
    const fp = this.fps.get(id) ?? null;
    this.fps.delete(id);
    this.store.db.prepare('UPDATE imports SET finished_at = ?, status = ?, counts = ?, note = ?, fingerprint = ? WHERE id = ?')
      .run(this.clock.now().toISOString(), status, JSON.stringify({ ...s.counts, from: s.from, to: s.to }), note.slice(0, 400), status === 'done' ? fp : null, id);
    this.store.setMeta('last_import_at', this.clock.now().toISOString());
    return { id, status, kind, fileName: path.basename(fileName), counts: s.counts, note, pendingFiles: pending, dateFrom: s.from, dateTo: s.to };
  }

  private summarize(s: ImportSession): string {
    const c = s.counts;
    const bits: string[] = [];
    if (c.daily_summaries) bits.push(`${c.daily_summaries} daily summaries`);
    if (c.sleep_nights) bits.push(`${c.sleep_nights} nights of sleep`);
    if (c.workouts) bits.push(`${c.workouts} workouts`);
    if (c.points) bits.push(`${c.points} individual readings`);
    if (c.records) bits.push(`${c.records} medical records`);
    return bits.length ? `Added or refreshed ${bits.join(', ')}${s.from ? ` (${s.from} to ${s.to})` : ''}.` : 'Nothing new was found in this file.';
  }

  /** Import a JSON document someone sent (a push, or a file). */
  importJson(text: string, label: string, opts: { push?: boolean; force?: boolean } = {}): ImportReport {
    const fp = `json|${sha(text)}`;
    const b = this.begin(opts.push ? 'push' : 'json', label, fp, opts.force);
    if ('duplicate' in b) return { id: '', status: 'duplicate', kind: 'json', fileName: label, counts: {}, note: 'This exact data was already imported.', pendingFiles: 0, dateFrom: null, dateTo: null };
    const s = new ImportSession(this.store);
    try {
      const parsed = JSON.parse(text) as unknown;
      const r = parseJsonPayload(parsed, this.tz(), s);
      if (r.format === 'unknown') return this.end(b.id, s, 'failed', 'That file is not a format the Hub understands (Apple Health export, Health Auto Export JSON, the Hub\'s own JSON, or FHIR records).', 'json', label);
      s.finish();
      const skipped = r.skipped ? ` ${r.skipped} item${r.skipped === 1 ? ' was' : 's were'} skipped (unknown measure or unit).` : '';
      return this.end(b.id, s, 'done', `${this.summarize(s)}${skipped}`, r.format, label);
    } catch (e) {
      return this.end(b.id, s, 'failed', (e as Error).message.startsWith('Unexpected') || (e as Error).name === 'SyntaxError' ? 'That file is not valid JSON.' : (e as Error).message, 'json', label);
    }
  }

  private async importXmlStream(stream: NodeJS.ReadableStream, s: ImportSession): Promise<void> {
    const counts = await parseExportStream(stream as never, this.tz(), s);
    s.counts.records_seen = counts.records;
    if (counts.skippedUnits) s.counts.skipped_units = counts.skippedUnits;
    if (counts.clinicalReferences) s.counts.clinical_references = counts.clinicalReferences;
  }

  /** A full Apple Health export: a .zip, an unzipped folder, or the export.xml itself. */
  async importPath(p: string, opts: { force?: boolean; waitMs?: number } = {}): Promise<ImportReport> {
    const name = path.basename(p);
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { return { id: '', status: 'failed', kind: 'file', fileName: name, counts: {}, note: 'That file or folder was not found.', pendingFiles: 0, dateFrom: null, dateTo: null }; }
    const lower = name.toLowerCase();
    if (st.isDirectory()) return this.importFolder(p, opts);
    if (lower.endsWith('.zip')) return this.importZip(p, st, opts);
    if (lower.endsWith('.xml')) return this.importXmlFile(p, st, opts);
    if (lower.endsWith('.json')) {
      if (st.size > MAX_JSON_BYTES) return { id: '', status: 'failed', kind: 'json', fileName: name, counts: {}, note: 'That JSON file is larger than 250 MB.', pendingFiles: 0, dateFrom: null, dateTo: null };
      const pending = materialize(path.dirname(p), [name], opts.waitMs ?? 20_000);
      if (pending) return { id: '', status: 'partial', kind: 'json', fileName: name, counts: {}, note: 'iCloud is still downloading this file. It will be picked up automatically.', pendingFiles: 1, dateFrom: null, dateTo: null };
      return this.importJson(fs.readFileSync(p, 'utf8'), name, { force: opts.force });
    }
    return { id: '', status: 'failed', kind: 'file', fileName: name, counts: {}, note: 'Only an Apple Health export (.zip, folder or export.xml) or a .json file can be imported.', pendingFiles: 0, dateFrom: null, dateTo: null };
  }

  private async importXmlFile(p: string, st: fs.Stats, opts: { force?: boolean; waitMs?: number }): Promise<ImportReport> {
    const name = path.basename(p);
    const b = this.begin('apple_export', name, `xml|${name}|${st.size}|${Math.round(st.mtimeMs)}`, opts.force);
    if ('duplicate' in b) return { id: '', status: 'duplicate', kind: 'apple_export', fileName: name, counts: {}, note: 'This file was already imported.', pendingFiles: 0, dateFrom: null, dateTo: null };
    const s = new ImportSession(this.store);
    const pending = materialize(path.dirname(p), [name], opts.waitMs ?? 30_000);
    if (pending) return this.end(b.id, s, 'partial', 'iCloud is still downloading export.xml to this Mac. The Hub will import it automatically when it arrives.', 'apple_export', name, 1);
    try {
      await this.importXmlStream(fs.createReadStream(p), s);
      s.finish();
      return this.end(b.id, s, 'done', this.summarize(s), 'apple_export', name);
    } catch (e) { return this.end(b.id, s, 'failed', (e as Error).message, 'apple_export', name); }
  }

  private async importFolder(dir: string, opts: { force?: boolean; waitMs?: number }): Promise<ImportReport> {
    // the export may be the folder itself, or one level inside it (apple_health_export/)
    let root = dir;
    if (!fs.existsSync(path.join(root, 'export.xml')) && !fs.existsSync(path.join(root, 'clinical-records'))) {
      const inner = fs.readdirSync(dir, { withFileTypes: true }).find((d) => d.isDirectory() && (fs.existsSync(path.join(dir, d.name, 'export.xml')) || fs.existsSync(path.join(dir, d.name, 'clinical-records'))));
      if (!inner) return { id: '', status: 'failed', kind: 'apple_export', fileName: path.basename(dir), counts: {}, note: 'That folder does not look like an Apple Health export (no export.xml or clinical-records folder).', pendingFiles: 0, dateFrom: null, dateTo: null };
      root = path.join(dir, inner.name);
    }
    const xml = path.join(root, 'export.xml');
    const clin = path.join(root, 'clinical-records');
    const xmlSt = fs.existsSync(xml) ? fs.statSync(xml) : null;
    const clinNames = fs.existsSync(clin) ? fs.readdirSync(clin).filter((n) => n.endsWith('.json') && !n.startsWith('.')) : [];
    const stillThere = datalessIn(clin);
    const readyNow = clinNames.filter((n) => !stillThere.has(n)).length;
    const name = path.basename(root);
    const fp = `dir|${name}|${xmlSt ? `${xmlSt.size}|${Math.round(xmlSt.mtimeMs)}` : 'noxml'}|${readyNow}`;
    const b = this.begin('apple_export', name, fp, opts.force);
    if ('duplicate' in b) return { id: '', status: 'duplicate', kind: 'apple_export', fileName: name, counts: {}, note: 'This folder was already imported.', pendingFiles: 0, dateFrom: null, dateTo: null };
    const s = new ImportSession(this.store);
    let pending = 0;
    try {
      if (xmlSt) {
        const left = materialize(root, ['export.xml'], opts.waitMs ?? 30_000);
        if (left) pending += 1;
        else await this.importXmlStream(fs.createReadStream(xml), s);
      }
      if (clinNames.length) {
        const left = materialize(clin, clinNames, opts.waitMs ?? 30_000);
        pending += left;
        const still = datalessIn(clin);
        let bad = 0;
        for (const n of clinNames) {
          if (still.has(n)) continue;
          try { for (const r of parseFhirJson(JSON.parse(fs.readFileSync(path.join(clin, n), 'utf8')))) s.record(r); } catch { bad++; }
        }
        if (bad) s.counts.unreadable_records = bad;
      }
      const ecg = path.join(root, 'electrocardiograms');
      if (fs.existsSync(ecg)) s.counts.ecg_files_not_imported = fs.readdirSync(ecg).length;
      s.finish();
      const note = `${this.summarize(s)}${pending ? ` ${pending} file${pending === 1 ? ' is' : 's are'} still downloading from iCloud; the rest will be added automatically.` : ''}`;
      return this.end(b.id, s, pending ? 'partial' : 'done', note, 'apple_export', name, pending);
    } catch (e) { return this.end(b.id, s, 'failed', (e as Error).message, 'apple_export', name); }
  }

  private async importZip(p: string, st: fs.Stats, opts: { force?: boolean; waitMs?: number }): Promise<ImportReport> {
    const name = path.basename(p);
    const pending = materialize(path.dirname(p), [name], opts.waitMs ?? 30_000);
    if (pending) return { id: '', status: 'partial', kind: 'apple_export_zip', fileName: name, counts: {}, note: 'iCloud is still downloading this zip to the Mac. It will be imported automatically when it arrives.', pendingFiles: 1, dateFrom: null, dateTo: null };
    const b = this.begin('apple_export_zip', name, `zip|${name}|${st.size}|${Math.round(st.mtimeMs)}`, opts.force);
    if ('duplicate' in b) return { id: '', status: 'duplicate', kind: 'apple_export_zip', fileName: name, counts: {}, note: 'This file was already imported.', pendingFiles: 0, dateFrom: null, dateTo: null };
    const s = new ImportSession(this.store);
    try {
      const entries = zipEntries(p);
      const xml = entries.find((n) => /(^|\/)export\.xml$/.test(n));
      const clinical = entries.filter((n) => /(^|\/)clinical-records\/[^/]+\.json$/.test(n));
      if (!xml && !clinical.length) return this.end(b.id, s, 'failed', 'That zip does not contain Apple Health data (no export.xml or clinical-records).', 'apple_export_zip', name);
      if (xml) {
        const child = spawn('/usr/bin/unzip', ['-p', p, escapeZipName(xml)], { stdio: ['ignore', 'pipe', 'ignore'] });
        const done = new Promise<number>((res) => child.on('close', (code) => res(code ?? 1)));
        await this.importXmlStream(child.stdout, s);
        if ((await done) !== 0) throw new Error('The export.xml inside that zip could not be read completely.');
      }
      let bad = 0;
      for (const n of clinical) {
        const r = spawnSync('/usr/bin/unzip', ['-p', p, escapeZipName(n)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        try { if (r.status !== 0) throw new Error('x'); for (const rec of parseFhirJson(JSON.parse(r.stdout))) s.record(rec); } catch { bad++; }
      }
      if (bad) s.counts.unreadable_records = bad;
      const ecg = entries.filter((n) => /electrocardiograms\/[^/]+\.csv$/.test(n)).length;
      if (ecg) s.counts.ecg_files_not_imported = ecg;
      s.finish();
      return this.end(b.id, s, 'done', this.summarize(s), 'apple_export_zip', name);
    } catch (e) { return this.end(b.id, s, 'failed', (e as Error).message, 'apple_export_zip', name); }
  }

  /** Look in the inbox folders for anything new. Files are never deleted or moved. */
  async scan(folders: string[], max = 4): Promise<ImportReport[]> {
    const out: ImportReport[] = [];
    for (const f of folders) {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(f, { withFileTypes: true }); } catch { continue; }
      const cands = entries.filter((e) => !e.name.startsWith('.')).map((e) => ({ e, p: path.join(f, e.name) }))
        .filter(({ e }) => e.isDirectory() || /\.(zip|xml|json)$/i.test(e.name))
        .map((c) => ({ ...c, m: (() => { try { return fs.statSync(c.p).mtimeMs; } catch { return 0; } })() }))
        .sort((a, b) => a.m - b.m);
      for (const c of cands) {
        if (out.length >= max) return out;
        try {
          const r = await this.importPath(c.p, { waitMs: 5_000 });
          if (r.status !== 'duplicate' && (r.id || r.status === 'partial')) { out.push(r); this.log?.info('health import', { file: r.fileName, status: r.status }); }
        } catch (e) { this.log?.warn('health import failed', { file: c.e.name, message: (e as Error).message.slice(0, 120) }); }
      }
    }
    return out;
  }
}

export { stampOf };
