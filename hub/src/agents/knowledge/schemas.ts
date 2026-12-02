import { bool, int, obj, str, type Schema } from '../../core/permissions/schemas.ts';

const REF = str('The note\'s ref, as given by knowledge_search (for example "trip-cabo-trip")');
const DATE = (what: string): Schema => str(`${what}, YYYY-MM-DD`);

/** Argument descriptions for the Knowledge tools. */
export const KNOWLEDGE_SCHEMAS: Record<string, Schema> = {
  knowledge_status: obj({}),
  knowledge_overview: obj({}),
  knowledge_search: obj({
    query: str('What to look for, in plain words (2 to 400 characters)'),
    types: { type: 'array', items: { type: 'string' }, description: 'Only these kinds of note, e.g. ["trip", "place", "restaurant", "purchase", "person", "project", "decision", "idea", "recipe", "product", "event"]' },
    limit: int('How many results (default 8, at most 15)', 1, 15),
    asOf: DATE('Ask what was true on this date'),
    includeHistory: bool('Also show facts that have since been replaced'),
  }, ['query']),
  knowledge_get: obj({ ref: REF, includeHistory: bool('Also show replaced facts (default yes)') }, ['ref']),
  knowledge_related: obj({ ref: REF, depth: int('1 = direct links, 2 = links of links', 1, 2) }, ['ref']),
  knowledge_sources: obj({ ref: REF }, ['ref']),
  knowledge_read_source: obj({ sourceId: str('Source id, like "src-014bf9313742"'), locator: str('Which part, as given in the result, e.g. "email body"'), maxChars: int('How much text (default 3000, at most 8000)', 200, 8000) }, ['sourceId']),
  knowledge_projects: obj({ status: str('Only this status, e.g. active') }),
  knowledge_project: obj({ ref: REF }, ['ref']),
  knowledge_timeline: obj({ start: DATE('First day'), end: DATE('Last day'), kind: str('One or more kinds, comma separated, e.g. trip,event'), limit: int('How many (default 30, at most 80)', 1, 80) }),
};
