import { WIKI_INDEX_STATEMENTS } from '../schema.js';

export const wikiEvidenceMigration = {
  version: 37,
  name: 'wiki-evidence',
  sql: [
    ...WIKI_INDEX_STATEMENTS,
    'DROP INDEX IF EXISTS records_wiki_visible_date;',
    'DROP INDEX IF EXISTS records_wiki_visible_type_date;',
  ].join('\n'),
} as const;
