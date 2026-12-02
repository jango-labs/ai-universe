import { bool, int, num, obj, str, type Schema } from '../../core/permissions/schemas.ts';
import { CYCLES, RECORD_KINDS } from '../../services/admin/service.ts';

const DATE = 'a date like 2031-05-31';
const KIND: Schema = { type: 'string', enum: [...RECORD_KINDS], description: 'What kind of paperwork it is' };

/** Argument descriptions for the Personal Admin tools. There is deliberately no field for a policy, licence or passport number. */
export const ADMIN_SCHEMAS: Record<string, Schema> = {
  admin_overview: obj({ days: int('How many days ahead for "coming up" (default 90)', 1, 730) }),
  admin_records_list: obj({ kind: KIND, query: str('Words to look for in the title, issuer, holder or subject'), includeInactive: bool('Also show cancelled and archived records') }),
  admin_record_get: obj({ recordId: str('Record id') }, ['recordId']),
  admin_expiring: obj({ days: int('How many days ahead (default 90)', 1, 1500) }),
  admin_renewals: obj({ days: int('How many days ahead (default 90)', 1, 730) }),
  admin_import_from_review: obj({ reviewItemId: str('Review Queue item id') }, ['reviewItemId']),
  admin_record_save: obj({
    recordId: str('Pass to change an existing record'), kind: KIND, title: str('Short name, e.g. "Home insurance"'), holder: str('Whose it is: a first name from the household'), issuer: str('The company or agency'),
    country: str('For a passport: the issuing country'), issuedOn: str(`When it was issued, ${DATE}`), expiresOn: str(`When it runs out or renews, ${DATE}`), autoRenews: bool('True if it renews by itself'),
    leadDays: int('Start reminding this many days before (default depends on the kind)', 0, 730), amount: num('About how much each time, in dollars (subscriptions and policies)', 0, 1_000_000), cycle: { type: 'string', enum: [...CYCLES], description: 'How often that amount is paid' },
    subject: str('What it is about, in words, e.g. "2019 Subaru" or "dishwasher"'), subjectRef: str('To tie it to an appliance at home: home_item:<id>'), status: { type: 'string', enum: ['active', 'cancelled', 'archived'] },
    notes: str('Short note (no numbers)'), sourceRef: str('From admin_import_from_review, so the email is marked handled'),
  }),
  admin_record_renewed: obj({ recordId: str('Record id'), newExpiry: str(`The new date it runs out or renews, ${DATE}`), renewedOn: str('The day it was renewed (default today)') }, ['recordId', 'newExpiry']),
  admin_record_delete: obj({ recordId: str('Record id') }, ['recordId']),
  admin_record_link_document: obj({ documentId: str('File id from documents_list'), recordId: { type: ['string', 'null'], description: 'The record to attach it to, or null to detach' } as Schema }, ['documentId', 'recordId']),
  admin_tasks_sync: obj({}),
};
