import type { Block, Msg } from '../model/index.ts';

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec'];
/** Words that start sentences and headings, or are names of this program's own parts. They are not claims about the owner's data. */
const IGNORE = new Set([
  ...WEEKDAYS, ...MONTHS, 'the', 'your', 'you', 'i', 'here', 'there', 'please', 'note', 'next', 'this', 'that', 'these', 'those', 'on', 'in', 'at', 'if', 'and', 'for', 'want', 'reply', 'would', 'today', 'tomorrow', 'yesterday', 'also', 'but', 'so', 'then', 'now',
  'what', 'when', 'where', 'who', 'how', 'why', 'do', 'does', 'did', 'can', 'could', 'should', 'will', 'am', 'pm', 'hub', 'calendar', 'reminders', 'mac', 'apple', 'claude', 'ollama', 'health', 'travel', 'schedule', 'agent', 'agents', 'routine', 'routines', 'task', 'tasks', 'event', 'events',
  'summary', 'overview', 'details', 'status', 'result', 'results', 'total', 'average', 'based', 'according', 'unfortunately', 'sorry', 'sure', 'yes', 'no', 'ok', 'okay', 'thanks', 'thank', 'let', 'make', 'just', 'nothing', 'none', 'no', 'all', 'any', 'some', 'each', 'every', 'both', 'one', 'two', 'three',
  'see', 'check', 'open', 'visit', 'go', 'try', 'use', 'contact', 'call', 'tell', 'show', 'ask', 'book', 'add', 'put', 'move', 'get', 'keep', 'take', 'find', 'review', 'confirm', 'verify', 'consider', 'remember', 'weekdays', 'weekend', 'weekends', 'morning', 'afternoon', 'evening', 'night', 'week', 'month', 'year', 'time', 'times', 'booked', 'planned', 'scheduled', 'recurring', 'repeats', 'fixed', 'flexible', 'open', 'done', 'overdue', 'hard', 'soft', 'deadline', 'important',
]);

const norm = (s: string): string => s.toLowerCase().replace(/[“”"'’‘*_`#>]/g, '').replace(/\s+/g, ' ');

/** Everything the answer is allowed to draw on: the instructions and context it was given, the question, and every tool result. */
export function corpusOf(system: string, messages: Msg[]): string {
  const parts = [system];
  for (const m of messages) for (const b of m.content as Block[]) {
    if (b.type === 'text') parts.push(b.text);
    else if (b.type === 'tool_result') parts.push(b.content);
    else if (b.type === 'tool_use') parts.push(JSON.stringify(b.input));
  }
  return norm(parts.join('\n'));
}

/**
 * Names of things (two or more capitalised words in a row, like "United Electric Company") that the answer uses but that appear
 * nowhere in what the assistant was given. A small model fills gaps from its own guesses; this catches the guess.
 */
export function ungroundedNames(answer: string, corpus: string): string[] {
  const text = answer.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>]/g, ' ');
  const found = new Map<string, string>();
  for (const m of text.matchAll(/\b[A-Z][a-zA-Z&'’-]+(?:\s+[A-Z][a-zA-Z&'’-]+)+/g)) {
    const words = m[0].split(/\s+/);
    while (words.length && IGNORE.has(words[0]!.toLowerCase())) words.shift();
    while (words.length && IGNORE.has(words[words.length - 1]!.toLowerCase())) words.pop();
    if (words.length < 2) continue;
    const phrase = words.join(' ');
    if (words.every((w) => /^\d+$/.test(w))) continue;
    if (!corpus.includes(norm(phrase))) found.set(norm(phrase), phrase);
  }
  return [...found.values()];
}
