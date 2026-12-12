import { ORIGINAL_CONVERSATION_INDEX_SQL } from '../schema.js';

export const originalConversationMigration = {
  version: 38,
  name: 'original-conversation',
  sql: ORIGINAL_CONVERSATION_INDEX_SQL,
} as const;
