import { createHash } from 'node:crypto';
import type { RequestContext, ToolOrigin } from '@hi-harness/contracts';
import { z } from 'zod';

export const retryKey = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .optional()
  .describe(
    'Optional stable key for one intended write. Supply it on the first call and reuse it with identical input only to recover a lost reply in this conversation, including after a restart. Use a new key for a new action. Omit to keep per-call identity.',
  );

export function retryOperation(
  context: RequestContext,
  origin: ToolOrigin,
  tool: string,
  key: string,
) {
  // The existing stores also partition operations by tenant, account and agent.
  return (
    'tool-retry-v1-' +
    createHash('sha256')
      .update(JSON.stringify([context.principalId, origin.conversationId, tool, key]))
      .digest('hex')
  );
}
