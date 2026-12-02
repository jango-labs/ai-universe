import { arr, bool, int, num, obj, str, type Schema } from '../../core/permissions/schemas.ts';
import { CATEGORIES } from '../../services/purchases/service.ts';

const DATE = 'a date like 2026-11-01';
const SPECS: Schema = { type: 'object', description: 'Short facts as name and value, e.g. {"sensor": "45 MP", "weight": "658 g"}. Only what is known.', additionalProperties: { type: ['string', 'number'] } };

const PROJECT: Record<string, Schema> = {
  title: str('What you are looking for, e.g. "Telephoto lens"'), category: { type: 'string', enum: [...CATEGORIES] },
  status: { type: 'string', enum: ['researching', 'someday', 'dropped'], description: 'Use purchases_decide and purchases_bought to move a search to decided or bought.' },
  budget: num('The most you want to spend, in dollars', 0, 10_000_000), targetDate: str(`When you want to have decided or bought by, ${DATE}`), notes: str('What it is for, what matters'),
};
const CANDIDATE: Record<string, Schema> = {
  name: str('The product, e.g. "Sony FE 70-200mm f/2.8 GM II"'), brand: str('Brand'), model: str('Model'), price: num('The price you saw, in dollars', 0, 10_000_000), priceSeenOn: str(`The day you saw it (default today), ${DATE}`),
  dealer: str('Where you saw that price'), url: str('A link, kept for you. It is never opened.'), specs: SPECS, pros: arr(str('A pro'), 'Up to 10 short points'), cons: arr(str('A con'), 'Up to 10 short points'),
  reviews: str('What reviews said, in short'), status: { type: 'string', enum: ['considering', 'preferred', 'rejected'], description: 'Use purchases_decide to choose one. Rejecting needs rejectReason.' },
  rejectReason: str('Why it was ruled out (required when rejecting)'), notes: str('Short note'),
};

/** Argument descriptions for the Purchases tools. */
export const PURCHASES_SCHEMAS: Record<string, Schema> = {
  purchases_overview: obj({}),
  purchases_projects_list: obj({ status: { type: 'string', enum: ['researching', 'decided', 'bought', 'dropped', 'someday'] }, includeClosed: bool('Also show bought and dropped searches') }),
  purchases_project_get: obj({ projectId: str('Search id') }, ['projectId']),
  purchases_compare: obj({ projectId: str('Search id') }, ['projectId']),
  purchases_price_history: obj({ candidateId: str('Product id') }, ['candidateId']),
  purchases_history: obj({ query: str('Words in the name, brand, model or shop'), limit: int('How many (default 50)', 1, 200) }),
  purchases_import_from_review: obj({ reviewItemId: str('Review Queue item id') }, ['reviewItemId']),
  purchases_project_save: obj({ projectId: str('Pass to change an existing search'), ...PROJECT }),
  purchases_project_delete: obj({ projectId: str('Search id') }, ['projectId']),
  purchases_candidate_save: obj({ projectId: str('The search this product belongs to (needed for a new product)'), candidateId: str('Pass to change an existing product'), ...CANDIDATE }),
  purchases_candidate_delete: obj({ candidateId: str('Product id') }, ['candidateId']),
  purchases_price_note: obj({ candidateId: str('Product id'), price: num('The price seen, in dollars', 0, 10_000_000), dealer: str('Where'), seenOn: str(`The day (default today), ${DATE}`) }, ['candidateId', 'price']),
  purchases_decide: obj({ projectId: str('Search id'), candidateId: str('The product chosen'), reason: str('Why this one (kept so you remember)') }, ['projectId', 'candidateId', 'reason']),
  purchases_bought: obj({
    projectId: str('The search this came from, if any'), candidateId: str('The product bought, if it was in a search: fills in the name, brand, model, price and shop'), name: str('What was bought (needed if there is no candidateId)'), brand: str('Brand'), model: str('Model'),
    price: num('What was paid, in dollars', 0, 10_000_000), dealer: str('Where it was bought'), boughtOn: str(`The day (default today), ${DATE}`), warrantyMonths: int('Warranty length in months', 1, 600),
    returnDays: int('Days allowed to return it, counted from the purchase', 1, 365), returnBy: str(`Or the last day to return it, ${DATE}`), notes: str('Short note (no order or card numbers)'),
    addToHome: bool('Also add it to the things you look after at home'), homeKind: { type: 'string', enum: ['appliance', 'system', 'structure', 'outdoor', 'electronics', 'other'] }, homeRoom: str('Which room, if it goes in the house'),
    warranty: bool('Also add a warranty record in Personal Admin (needs warrantyMonths)'), returnReminder: bool('Also set a reminder for the last day to return it (needs returnDays or returnBy)'), sourceRef: str('From purchases_import_from_review, so the email is marked handled'),
  }),
  purchases_delete: obj({ purchaseId: str('Purchase id') }, ['purchaseId']),
};
