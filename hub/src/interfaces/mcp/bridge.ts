import readline from 'node:readline';
import type { HubConfig } from '../../core/config.ts';
import type { SecretStore } from '../../core/secrets.ts';

export const MCP_TOKEN_SECRET = 'mcp-device-token';

/**
 * stdio <-> HTTP bridge so the Claude desktop app can use the Hub. It only forwards messages to the running Hub service
 * (which holds the Calendar permission and applies every rule). It has no powers of its own and never sees approvals.
 */
export async function runBridge(config: HubConfig, secrets: SecretStore, io: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream; port?: number } = {}): Promise<void> {
  const token = secrets.get(MCP_TOKEN_SECRET);
  const base = `http://${config.http.host === '::1' ? '[::1]' : config.http.host}:${io.port ?? config.http.port}/mcp`;
  let session = '';
  const rl = readline.createInterface({ input: io.input ?? process.stdin });
  const out = io.output ?? process.stdout;
  const write = (o: unknown): void => void out.write(JSON.stringify(o) + '\n');
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: { id?: unknown; method?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    if (!token) {
      if (msg.id !== undefined) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'The Hub connection is not set up. Run: hub mcp setup' } });
      continue;
    }
    try {
      const res = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(session ? { 'mcp-session-id': session } : {}) }, body: line });
      const sid = res.headers.get('mcp-session-id');
      if (sid) session = sid;
      if (res.status === 202) continue;
      if (res.status === 401) { if (msg.id !== undefined) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'The Hub rejected this connection. Run: hub mcp setup --reset' } }); continue; }
      write(await res.json());
    } catch {
      if (msg.id !== undefined) write({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'The Hub service is not running. Start it with: hub serve' } });
    }
  }
}
