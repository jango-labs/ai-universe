import fs from 'node:fs';
import path from 'node:path';
import { AuditService } from './core/audit/index.ts';
import { systemClock, type Clock } from './core/clock.ts';
import type { HubConfig } from './core/config.ts';
import { getOrCreateBackupKey } from './core/crypto.ts';
import { migrate, openDb, snapshotDb, type Db } from './core/db/index.ts';
import { Gateway } from './core/gateway/index.ts';
import { registerCoreTools } from './core/gateway/core-tools.ts';
import { createLogger, type Logger } from './core/log.ts';
import { ToolRegistry } from './core/permissions/registry.ts';
import type { SecretStore } from './core/secrets.ts';
import type { CalendarBackend } from './services/calendar/backend.ts';
import { EventKitBackend } from './services/calendar/eventkit-backend.ts';
import { CalendarService } from './services/calendar/service.ts';
import { registerCalendarTools } from './services/calendar/tools.ts';
import { ContextService } from './core/context/service.ts';
import { registerContextTools } from './core/context/tools.ts';
import { MemoryService } from './core/memory/service.ts';
import { TimeBlockService } from './services/schedule/blocks.ts';
import { ConflictService } from './services/schedule/conflicts.ts';
import { registerScheduleTools } from './services/schedule/tools.ts';
import { registerPlanTools } from './services/schedule/plan-tools.ts';
import { NotificationService } from './core/notify/service.ts';
import { MacNotifier, PushoverAdapter } from './core/notify/adapters.ts';
import type { DeliveryAdapter } from './core/notify/types.ts';
import { EventBus, Scheduler } from './core/scheduler/index.ts';
import { PlanService } from './services/schedule/plans.ts';
import { BriefingService } from './services/schedule/briefing.ts';
import { SweepService } from './services/schedule/sweeps.ts';
import { registerJobs } from './services/schedule/jobs.ts';
import { RoutineService } from './services/schedule/routines.ts';
import { registerRoutineTools } from './services/schedule/routine-tools.ts';
import { registerAwayTool } from './services/schedule/away.ts';
import { registerOpsTools } from './services/schedule/ops-tools.ts';
import { AuditReport } from './core/audit/report.ts';
import { PatternService } from './services/schedule/patterns.ts';
import { EmailService } from './services/email/service.ts';
import { registerEmailTools } from './services/email/tools.ts';
import { GmailAdapter } from './services/email/gmail.ts';
import { YahooImapAdapter } from './services/email/imap.ts';
import type { MailAdapter } from './services/email/types.ts';
import { TaskService } from './services/tasks/service.ts';
import { registerTaskTools } from './services/tasks/tools.ts';
import { DocumentService } from './services/documents/service.ts';
import { TravelService } from './services/travel/service.ts';
import { registerTravelTools } from './services/travel/tools.ts';
import { registerTravelJobs } from './services/travel/jobs.ts';
import { HealthStore } from './services/health/store.ts';
import { HealthService } from './services/health/service.ts';
import { ProcedurePlans } from './services/health/procedures.ts';
import { registerHealthTools } from './services/health/tools.ts';
import { PhotographyService } from './services/photography/service.ts';
import { registerPhotographyTools } from './services/photography/tools.ts';
import { OpenMeteoWeather, type WeatherProvider } from './services/photography/weather.ts';
import type { PageFetcher } from './services/meals/web.ts';
import { MealsService } from './services/meals/service.ts';
import { registerMealsTools } from './services/meals/tools.ts';
import { KnowledgeService } from './services/knowledge/service.ts';
import { registerKnowledgeTools } from './services/knowledge/tools.ts';
import { BrainClient } from './services/knowledge/client.ts';
import { registerHealthJobs } from './services/health/jobs.ts';
import { HomeService } from './services/home/service.ts';
import { registerHomeTools } from './services/home/tools.ts';
import { registerHomeJobs } from './services/home/jobs.ts';
import { PurchasesService } from './services/purchases/service.ts';
import { registerPurchasesTools } from './services/purchases/tools.ts';
import { registerPurchasesJobs } from './services/purchases/jobs.ts';
import { FinanceStore } from './services/finance/store.ts';
import { FinanceService } from './services/finance/service.ts';
import { registerFinanceTools } from './services/finance/tools.ts';
import { registerFinanceJobs } from './services/finance/jobs.ts';
import { AdminService } from './services/admin/service.ts';
import { registerAdminTools } from './services/admin/tools.ts';
import { registerAdminJobs } from './services/admin/jobs.ts';

export const MARKER = '.hub-data';

export interface App {
  config: HubConfig;
  db: Db;
  clock: Clock;
  log: Logger;
  secrets: SecretStore;
  registry: ToolRegistry;
  audit: AuditService;
  gateway: Gateway;
  calendar: CalendarService;
  tasks: TaskService;
  context: ContextService;
  memory: MemoryService;
  blocks: TimeBlockService;
  conflicts: ConflictService;
  notify: NotificationService;
  email: EmailService;
  routines: RoutineService;
  patterns: PatternService;
  documents: DocumentService;
  travel: TravelService;
  health: HealthService;
  photography: PhotographyService;
  knowledge: KnowledgeService;
  meals: MealsService;
  home: HomeService;
  admin: AdminService;
  purchases: PurchasesService;
  finance: FinanceService;
  auditReport: AuditReport;
  scheduler: Scheduler;
  bus: EventBus;
  plans: PlanService;
  sweeps: SweepService;
  briefings: BriefingService;
  /** Chooses the thinking engine for a question (local on this Mac, or Claude). Tests replace it. */
  chooseEngine?: (want: 'auto' | 'local' | 'cloud') => Promise<import('./core/model/engine.ts').Engine | { error: string }>;
  /** The thinking engine used to polish briefs. Null = plain briefs only. Set by the running service. */
  briefModel: ChatModel | null;
  dbPath: string;
  close(): void;
}

export interface BootOptions {
  secrets: SecretStore;
  clock?: Clock;
  /** Create the data folder if it does not exist yet (only `hub init` and tests do this). */
  init?: boolean;
  stdoutLog?: boolean;
  /** Defaults to the real Apple Calendar helper. Tests pass a fake. */
  backend?: CalendarBackend;
  /** Delivery channels. Defaults to Pushover + Mac notifications from your settings. Tests pass fakes. */
  adapters?: DeliveryAdapter[];
  /** Mail connections. Defaults to Gmail (OAuth) and Yahoo (IMAP) from the Keychain. Tests pass fakes. */
  mailAdapters?: MailAdapter[];
  /** Forecast source for Photography. Defaults to Open-Meteo, used only when the owner switches weather on. Tests pass a fake (or null for none). */
  weather?: WeatherProvider | null;
  /** The Second Brain connection. Defaults to the real one on this Mac (read-only key from the Keychain). Tests pass a fake. */
  brain?: BrainClient;
  /** How recipe pages are fetched. Defaults to the strict public-web reader. Tests pass a fake. */
  pageFetcher?: PageFetcher;
}

/**
 * Open everything. If the data folder is missing we refuse rather than silently starting
 * a brand-new empty database (for example when a drive is not mounted yet).
 */
export function boot(config: HubConfig, opts: BootOptions): App {
  const clock = opts.clock ?? systemClock;
  const dir = config.dataDir;
  const marker = path.join(dir, MARKER);
  if (!fs.existsSync(marker)) {
    if (!opts.init) {
      throw new Error(`The Hub data folder was not found at ${dir}. If it lives on a drive, check the drive is connected. To create a new one, run: hub init`);
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(marker, 'Personal AI Hub data folder. Do not delete.\n', { mode: 0o600 });
  }
  const log = createLogger({ dir: path.join(dir, 'logs'), clock, stdout: opts.stdoutLog });
  const dbPath = path.join(dir, 'hub.db');
  const db = openDb(dbPath);
  for (const sfx of ['', '-wal', '-shm']) { try { fs.chmodSync(dbPath + sfx, 0o600); } catch { /* the file may not exist yet */ } } // only the owner of this Mac account may read the Hub's data
  const key = getOrCreateBackupKey(opts.secrets);
  const res = migrate(db, {
    clock,
    snapshot: () => snapshotDb(db, path.join(dir, 'snapshots'), key, 'pre-migration', clock),
  });
  if (res.applied.length) log.info('migrations applied', { versions: res.applied, snapshot: res.snapshotPath ? 'taken' : 'none (fresh database)' });
  const registry = new ToolRegistry();
  registerCoreTools(registry);
  const audit = new AuditService(db, clock, config.timezone);
  registerContextTools(registry);
  registerCalendarTools(registry);
  registerTaskTools(registry);
  registerScheduleTools(registry);
  registerPlanTools(registry);
  registerEmailTools(registry);
  registerRoutineTools(registry);
  registerAwayTool(registry);
  registerOpsTools(registry);
  registerTravelTools(registry);
  registerHealthTools(registry);
  registerPhotographyTools(registry);
  registerKnowledgeTools(registry);
  registerMealsTools(registry);
  registerHomeTools(registry);
  registerAdminTools(registry);
  registerPurchasesTools(registry);
  registerFinanceTools(registry);
  const backend = opts.backend ?? new EventKitBackend();
  const context = new ContextService(db, clock);
  const memory = new MemoryService(db, clock);
  const calendar = new CalendarService(db, backend, clock, config, log, () => ({
    healthTitle: context.value<string>('privacy', 'health_display_title') ?? 'Appointment',
    keywords: context.value<string[]>('privacy', 'health_title_keywords') ?? [],
  }));
  // When the privacy rules change, hide matching events straight away.
  context.onChange((ns) => { if (ns === 'privacy') calendar.applyKeywordTightening(); });
  const tasks = new TaskService(db, calendar, clock, log);
  const statusProviders: Array<() => unknown> = [() => ({ name: 'apple_calendar_reminders', ...calendar.status() }), () => ({ name: 'context', ...context.stats() })];
  const blocks = new TimeBlockService(db, calendar, tasks, clock);
  const conflicts = new ConflictService(db, calendar, tasks, blocks, context, clock, config.timezone);
  const adapters = opts.adapters ?? [new PushoverAdapter(opts.secrets, config.notify.pushover.enabled), new MacNotifier(config.notify.mac.enabled)];
  const notify = new NotificationService(db, clock, context, adapters, log, { genericText: config.notify.pushover.genericText, defaultTimezone: config.timezone });
  const bus = new EventBus(db, clock, log);
  const routines = new RoutineService(db, clock, calendar, context, config.timezone);
  blocks.attachRoutines(routines);
  const plans = new PlanService({ db, cal: calendar, tasks, blocks, conflicts, ctx: context, clock, defaultTz: config.timezone, routines });
  const sweeps = new SweepService(db, clock, conflicts, notify, calendar, plans);
  const scheduler = new Scheduler(db, clock, log, () => context.value<string>('profile', 'home_timezone') ?? config.timezone);
  const holder: { model: ChatModel | null } = { model: null };
  const briefings = new BriefingService({ db, clock, log, plans, sweeps, notify, ctx: context, model: () => holder.model, useModel: () => config.brief.useModel });
  const yahooAddress = (): string | null => {
    const fromPrefs = context.value<{ label: string; address?: string }[]>('email', 'accounts')?.find((a) => a.label === 'yahoo')?.address;
    if (fromPrefs) return fromPrefs;
    return (db.prepare("SELECT address FROM accounts WHERE type = 'yahoo' AND label = 'yahoo'").get() as { address: string | null } | undefined)?.address ?? null;
  };
  const mailAdapters = opts.mailAdapters ?? [new GmailAdapter(opts.secrets), new YahooImapAdapter(opts.secrets, yahooAddress)];
  const email = new EmailService({ db, clock, log, audit, ctx: context, notify, calendar, tasks, adapters: mailAdapters, model: () => holder.model, defaultTz: config.timezone });
  statusProviders.push(() => email.status());
  const tzNow = (): string => context.value<string>('profile', 'home_timezone') ?? config.timezone;
  const auditReport = new AuditReport(db, clock, tzNow);
  const patterns = new PatternService(db, clock, context, tzNow);
  const documents = new DocumentService(db, clock, dir, opts.secrets);
  const travel = new TravelService({ db, clock, context, calendar, tasks, documents, defaultTz: config.timezone });
  const health = new HealthService({ store: new HealthStore(dir, opts.secrets), clock, context, defaultTz: config.timezone });
  health.procedures = new ProcedurePlans({ store: health.store, db, clock, context, tasks, defaultTz: config.timezone });
  const photography = new PhotographyService({ db, clock, context, calendar, defaultTz: config.timezone, weather: opts.weather === undefined ? new OpenMeteoWeather() : opts.weather });
  const knowledge = new KnowledgeService(opts.brain ?? new BrainClient(), clock);
  const meals = new MealsService({ db, clock, context, calendar, defaultTz: config.timezone, web: opts.pageFetcher });
  const home = new HomeService({ db, clock, context, tasks, defaultTz: config.timezone });
  const admin = new AdminService({ db, clock, context, tasks, documents, defaultTz: config.timezone });
  // The handshakes between agents that need a live connection (see src/core/handshake.ts): Home shows the paperwork kept for an appliance,
  // Travel checks trips against the passport in Personal Admin and shows what falls due at home while you are away.
  home.d.admin = () => admin;
  travel.passportSource = () => { const p = admin.passport(); return p ? { country: p.country, expiry: p.expiry } : null; };
  travel.homeImpact = (from, to) => home.awayImpact(from, to);
  const purchases = new PurchasesService({ db, clock, context, tasks, defaultTz: config.timezone, home: () => home, admin: () => admin });
  const finance = new FinanceService({ db, store: new FinanceStore(dir, opts.secrets), clock, context, tasks, defaultTz: config.timezone, admin: () => admin, purchases: () => purchases, travel: () => travel });
  const gateway = new Gateway({ db, registry, audit, clock, config, log, extraEnv: { calendar, tasks, context, memory, blocks, conflicts, notify, plans, briefings, email, routines, sweeps, auditReport, statusProviders, documents, travel, health, photography, knowledge, meals, home, admin, purchases, finance } });
  const app: App = {
    config, db, clock, log, secrets: opts.secrets, registry, audit, gateway, calendar, tasks, context, memory, blocks, conflicts, notify, email, routines, patterns, documents, travel, health, photography, knowledge, meals, home, admin, purchases, finance, auditReport, scheduler, bus, plans, sweeps, briefings,
    get briefModel() { return holder.model; }, set briefModel(m: ChatModel | null) { holder.model = m; }, dbPath, close: () => { health.store.close(); finance.store.close(); db.close(); },
  };
  (gateway as unknown as { env: Record<string, unknown> }).env.app = app;
  registerJobs(app);
  registerTravelJobs(app);
  registerHealthJobs(app);
  registerHomeJobs(app);
  registerAdminJobs(app);
  registerPurchasesJobs(app);
  registerFinanceJobs(app);
  return app;
}

import { AgentRunner } from './core/orchestrator/runner.ts';
import { Orchestrator } from './core/orchestrator/index.ts';
import type { ChatModel } from './core/model/index.ts';

/** Wire the thinking engine to the Gateway-backed runner. The model is replaceable; the Hub's data and rules are not. */
export function makeOrchestrator(app: App, model: ChatModel): { runner: AgentRunner; orchestrator: Orchestrator } {
  const runner = new AgentRunner({
    gateway: app.gateway, registry: app.registry, context: app.context, memory: app.memory, calendar: app.calendar, clock: app.clock,
    defaultTimezone: app.config.timezone, model, log: app.log, travel: app.travel, health: app.health, photography: app.photography, knowledge: app.knowledge, meals: app.meals, home: app.home, admin: app.admin, purchases: app.purchases, finance: app.finance,
  });
  return { runner, orchestrator: new Orchestrator(runner) };
}
