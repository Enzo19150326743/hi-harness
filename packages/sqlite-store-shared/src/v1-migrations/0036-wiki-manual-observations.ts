import { WIKI_INDEX_STATEMENTS } from '../schema.js';

export const wikiManualObservationsMigration = {
  version: 36,
  name: 'wiki-manual-observations',
  sql: [
    ...WIKI_INDEX_STATEMENTS,
    'DROP INDEX IF EXISTS records_wiki_date;',
    'DROP INDEX IF EXISTS records_wiki_type_date;',
  ].join('\n'),
} as const;
