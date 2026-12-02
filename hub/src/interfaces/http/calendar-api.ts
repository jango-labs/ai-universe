import type { App } from '../../app.ts';
import { buildMonth, LAYERS, type Layer } from '../../services/agenda/month.ts';
import { json, type ApiContext } from './api.ts';

/** The consolidated calendar. Read only. */
export async function handleCalendarApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  if ((req.method ?? 'GET') !== 'GET' || url.pathname !== '/api/calendar/month') return false;
  const month = url.searchParams.get('month') ?? app.clock.now().toISOString().slice(0, 7);
  const asked = (url.searchParams.get('layers') ?? 'events,tasks,routines,commitments,trips,away').split(',').map((x) => x.trim()).filter((x): x is Layer => (LAYERS as readonly string[]).includes(x));
  try { return json(res, 200, await buildMonth(app, month, asked)); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
}
