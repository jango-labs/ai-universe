export type AccountName = 'gmail' | 'yahoo';

/** Metadata about a message. Never the body. */
export interface MessageRef {
  account: AccountName;
  messageId: string;
  folder: string;
  from: string;
  fromName: string;
  to: string[];
  subject: string;
  /** ISO time the message was sent/received. */
  date: string;
  /** Provider's short preview. Treated as untrusted and redacted before use. */
  snippet: string;
  attachments: { name: string; type: string; size: number }[];
  link?: string;
}

export interface ParsedMessage {
  from: string;
  fromName: string;
  to: string[];
  cc: string[];
  subject: string;
  date: string | null;
  messageId: string | null;
  /** Visible text only. */
  text: string;
  /** Text that was in the message but hidden from view (a classic prompt-injection trick). */
  hiddenText: string[];
  attachments: { name: string; type: string; size: number }[];
}

export interface SearchQuery {
  text?: string;
  from?: string;
  sinceDays?: number;
}

export interface ListOptions {
  sinceCursor: string | null;
  folders: string[];
  max: number;
  lookbackDays: number;
}

export interface MailAdapter {
  readonly account: AccountName;
  configured(): boolean;
  /** Messages newer than the cursor: metadata and a short preview only. */
  list(opts: ListOptions): Promise<{ messages: MessageRef[]; nextCursor: string | null }>;
  /** Fetch one whole message into memory. The caller must never persist it. */
  fetchFull(ref: MessageRef): Promise<ParsedMessage>;
  search(q: SearchQuery, max: number): Promise<MessageRef[]>;
}

/** The account needs the owner to do something (re-authorize, new app password). */
export class MailAuthError extends Error {}
/** Temporary trouble (network, server busy). Try again later. */
export class MailTransientError extends Error {}
