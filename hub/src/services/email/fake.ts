import { MailAuthError, type AccountName, type ListOptions, type MailAdapter, type MessageRef, type ParsedMessage, type SearchQuery } from './types.ts';

export interface FakeMessage {
  id: string;
  from: string;
  fromName?: string;
  to?: string[];
  cc?: string[];
  subject: string;
  date: string;
  text: string;
  hidden?: string[];
  attachments?: { name: string; type: string; size: number }[];
}

/** An in-memory mailbox for tests. */
export class FakeMailAdapter implements MailAdapter {
  readonly account: AccountName;
  messages = new Map<string, FakeMessage>();
  on = true;
  failWith: Error | null = null;
  fullFetches = 0;
  constructor(account: AccountName) {
    this.account = account;
  }
  add(m: FakeMessage): void {
    this.messages.set(m.id, m);
  }
  configured(): boolean {
    return this.on;
  }
  private ref(m: FakeMessage): MessageRef {
    return { account: this.account, messageId: m.id, folder: 'INBOX', from: m.from, fromName: m.fromName ?? '', to: m.to ?? ['me@example.com'], subject: m.subject, date: m.date, snippet: m.text.slice(0, 80), attachments: [], link: `https://mail.example/${m.id}` };
  }
  async list(o: ListOptions): Promise<{ messages: MessageRef[]; nextCursor: string | null }> {
    if (this.failWith) throw this.failWith;
    const all = [...this.messages.values()].filter((m) => !o.sinceCursor || m.date >= o.sinceCursor).sort((a, b) => a.date.localeCompare(b.date));
    return { messages: all.map((m) => this.ref(m)), nextCursor: all.length ? all[all.length - 1]!.date : o.sinceCursor };
  }
  async fetchFull(ref: MessageRef): Promise<ParsedMessage> {
    if (this.failWith) throw this.failWith;
    this.fullFetches++;
    const m = this.messages.get(ref.messageId);
    if (!m) throw new Error('gone');
    return { from: m.from, fromName: m.fromName ?? '', to: m.to ?? ['me@example.com'], cc: m.cc ?? [], subject: m.subject, date: m.date, messageId: `<${m.id}@x>`, text: m.text, hiddenText: m.hidden ?? [], attachments: m.attachments ?? [] };
  }
  async search(q: SearchQuery, max: number): Promise<MessageRef[]> {
    if (this.failWith) throw this.failWith;
    return [...this.messages.values()]
      .filter((m) => (!q.from || m.from.includes(q.from)) && (!q.text || `${m.subject} ${m.text}`.toLowerCase().includes(q.text.toLowerCase())))
      .slice(0, max)
      .map((m) => this.ref(m));
  }
}
export { MailAuthError };
