import { h, modal, toast } from './lib.js';
import { begin, end } from './presence.js';

export async function api(path, opts = {}) {
  // Background polling (opts.quiet) never makes the presence orb look busy.
  if (!opts.quiet) begin();
  let failed = false;
  try { return await apiInner(path, opts); } catch (e) { failed = true; throw e; } finally { if (!opts.quiet) end(failed); }
}

async function apiInner(path, opts) {
  const res = await fetch(path, {
    method: opts.method || 'GET', credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-hub-csrf': '1' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  // A wrong sign-in code is a normal answer, not "you were signed out".
  if (res.status === 401 && !path.startsWith('/api/pair/')) { window.dispatchEvent(new Event('hub-signed-out')); throw new Error('Please sign in.'); }
  if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
  return data;
}

export const post = (path, body = {}) => api(path, { method: 'POST', body });

/** Approve or reject something the Hub proposed. The button press in this browser IS the approval. */
export function confirmProposal({ id, description, level }, done) {
  const lines = String(description).split('\n');
  modal({
    title: level === 'CONFIRM_ALWAYS' ? 'Please confirm (this always asks)' : 'Please confirm',
    body: [h('div', { class: 'proposal' }, lines.map((l) => h('p', {}, l))), h('p', { class: 'muted' }, 'Nothing happens until you press Approve.')],
    actions: [
      { label: 'Not now', run: async () => { await post(`/api/confirmations/${id}/decide`, { decision: 'reject' }).catch(() => {}); done?.({ status: 'rejected' }); } },
      { label: 'Approve', kind: 'primary', run: async () => {
        try {
          const r = await post(`/api/confirmations/${id}/decide`, { decision: 'approve' });
          if (r.status === 'approved' && (r.result.status === 'ok' || r.result.status === 'prepared')) toast('Done.');
          else if (r.status === 'approved') toast(r.result.error || r.result.reason || 'It did not work.', 'error');
          else toast(r.reason || `It was ${r.status}. Nothing changed.`, 'error');
          done?.(r);
        } catch (e) { toast(e.message, 'error'); }
      } },
    ],
  });
}

/**
 * Ask the Hub to do something. Reads happen at once. Anything that changes things is shown to you first.
 * Resolves with the final gateway result (or null if you said not now).
 */
export async function act(tool, args = {}, { quiet = false } = {}) {
  const r = await post('/api/act', { tool, args });
  if (r.status === 'pending_confirmation') {
    return new Promise((resolve) => confirmProposal({ id: r.confirmationId, description: r.description, level: undefined }, (d) => resolve(d.result ?? null)));
  }
  if (r.status === 'denied') { if (!quiet) toast(r.reason, 'error'); throw new Error(r.reason); }
  if (r.status === 'error') { if (!quiet) toast(r.error, 'error'); throw new Error(r.error); }
  if (!quiet && r.status === 'ok' && r.viaGrant) toast('Done (you allowed this to happen automatically).');
  return r;
}

export async function actResult(tool, args) {
  const r = await act(tool, args, { quiet: true });
  return r?.result;
}

export async function button(el, fn) {
  el.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, 'error'); } finally { el.disabled = false; }
}
export { h };
