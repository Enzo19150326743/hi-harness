import { RECORDS_CHAT_MESSAGE_DECISION_MIGRATION_SQL } from '../schema.js';

export const humanTaskDecisionIndexMigration = {
  version: 40,
  name: 'human-task-decision-index',
  sql: RECORDS_CHAT_MESSAGE_DECISION_MIGRATION_SQL,
} as const;
