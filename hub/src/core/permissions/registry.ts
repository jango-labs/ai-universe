import type { Clock } from '../clock.ts';
import type { Db } from '../db/index.ts';
import type { HubConfig } from '../config.ts';
import type { Logger } from '../log.ts';

/**
 * READ            retrieve only
 * PREPARE         build a draft/proposal, no outside effect
 * CONFIRM         execute after the owner approves; may be promoted to a standing permission if standingEligible
 * CONFIRM_ALWAYS  execute only after approval, every time; can never become a standing permission
 * DISABLED        not available in this version
 */
export type PermClass = 'READ' | 'PREPARE' | 'CONFIRM' | 'CONFIRM_ALWAYS' | 'DISABLED';

export type Origin = 'user' | 'schedule' | 'event' | 'agent' | 'email' | 'document' | 'web' | 'system' | 'confirmation';

/** Content from these origins is data, never instructions: standing permissions never apply. */
export const UNTRUSTED_ORIGINS: ReadonlySet<Origin> = new Set<Origin>(['email', 'document', 'web']);

export interface ToolContext {
  agent: string;
  origin: Origin;
  /** True once the caller has seen untrusted content (e.g. an email) in this session. */
  tainted?: boolean;
  triggerRef?: string;
  /** Where the asking AI runs: on this Mac or in the cloud. Unknown (for example the Claude app) counts as cloud. */
  engine?: 'local' | 'cloud';
  deviceId?: string;
  confirmationId?: string;
}

export interface ToolEnv {
  db: Db;
  clock: Clock;
  config: HubConfig;
  log: Logger;
  [k: string]: unknown;
}

export interface HandlerOutput {
  result: unknown;
  target?: unknown;
  undoInfo?: unknown;
  accessed?: unknown;
  /** 'partial' when only some of the work completed. */
  outcome?: 'success' | 'partial';
}

export interface ActionDescription {
  /** Exactly what will happen, to which item or account. */
  human: string;
  affectedParties?: string[];
  undoable?: boolean;
}

export interface ToolDef<A = any> {
  name: string;
  description: string;
  permClass: PermClass;
  /** Only meaningful for CONFIRM tools. Requires scopeFacts. */
  standingEligible?: boolean;
  describe?(args: A, env: ToolEnv): ActionDescription | Promise<ActionDescription>;
  /**
   * Decide the permission class for this particular call (e.g. editing a Hub-made event vs. someone else's).
   * Must be at least as strict as the situation demands; falls back to permClass.
   */
  classify?(args: A, env: ToolEnv): PermClass | Promise<PermClass>;
  /**
   * Refuse before anything else happens, not even looking at the arguments. Used for the most protected data (money): a caller that is not
   * allowed to see it must not learn anything from a proposal, a description or an error message. Return the reason to refuse.
   */
  guard?(ctx: ToolContext, env: ToolEnv): string | null;
  /** Reject a malformed or ambiguous call before anything is proposed. Return a message to refuse. */
  validate?(args: A, env: ToolEnv): string | null | Promise<string | null>;
  /** A short string that changes whenever the data this action depends on changes. May look at live data. */
  fingerprint?(args: A, env: ToolEnv): string | Promise<string>;
  /** True when the tool's output contains third-party content (e.g. email). Once one runs, the session is treated as tainted. */
  untrustedOutput?: boolean;
  /** What the audit log may record about the arguments (omit personal values). Defaults to the arguments, redacted. */
  auditView?(args: A): unknown;
  /** Normalised facts about this call that standing-permission conditions are checked against. */
  scopeFacts?(args: A): Record<string, unknown>;
  handler(args: A, ctx: ToolContext, env: ToolEnv): HandlerOutput | Promise<HandlerOutput>;
}

export class ToolRegistry {
  private tools = new Map<string, ToolDef>();

  register<A>(def: ToolDef<A>): void {
    if (!/^[a-z][a-z0-9_]*$/.test(def.name)) throw new Error(`Bad tool name "${def.name}".`);
    if (this.tools.has(def.name)) throw new Error(`Tool "${def.name}" is already registered.`);
    if (def.standingEligible) {
      if (def.permClass !== 'CONFIRM') throw new Error(`Tool "${def.name}": only CONFIRM tools can be standing-eligible (CONFIRM_ALWAYS never can).`);
      if (!def.scopeFacts) throw new Error(`Tool "${def.name}": standing-eligible tools must define scopeFacts.`);
    }
    this.tools.set(def.name, def as ToolDef);
  }

  get(name: string): ToolDef | undefined {
    return this.tools.get(name);
  }

  list(): ToolDef[] {
    return [...this.tools.values()];
  }
}
