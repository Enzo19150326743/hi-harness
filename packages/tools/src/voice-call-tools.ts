import { z } from 'zod';
import {
  ApplicationError,
  VoiceCallItemRefSchema,
  voiceCallWatchScopes,
  type JsonValue,
  type RequestContext,
  type ToolDefinition,
  type ToolOrigin,
  type VoiceCallService,
} from '@hi-harness/contracts';
import type { ToolService } from './api.js';

const watchApprovalInput = z.strictObject({
  delayMinutes: z.number().int().min(1).max(1440),
  scope: z.enum(voiceCallWatchScopes).default('run'),
});

const scheduleUrgentInput = z.strictObject({
  category: z.enum(['urgent_alert', 'task_attention']).default('urgent_alert'),
  delayMinutes: z.number().int().min(0).max(1440).optional(),
  itemRef: VoiceCallItemRefSchema.optional(),
});

const cancelInput = z.strictObject({
  callId: z.string().trim().min(1).max(160).optional(),
  cancelWatch: z.boolean().optional(),
  scope: z.enum(voiceCallWatchScopes).optional(),
});

const jsonSchema = (schema: z.ZodType) => {
  const { $schema: _schema, ...value } = z.toJSONSchema(schema);
  return value as JsonValue;
};

export const voiceCallToolDefinitions: readonly ToolDefinition[] = [
  {
    name: 'voice_call_watch_approval',
    description:
      "Set a phone-call escalation watch for unanswered approvals. Defaults to scope='run' (expires automatically when this task/run finishes); set scope='conversation' only when the user explicitly asks for a persistent policy across future tasks in the conversation. Spoken messages never include sensitive task details, and answering a call never approves a task.",
    inputSchema: jsonSchema(watchApprovalInput),
  },
  {
    name: 'voice_call_schedule_urgent',
    description:
      "Schedule a one-time urgent phone call alert to the user's verified phone number. Provide itemRef (task/goal/event) whenever escalating a tracked condition so the host can revalidate that it is still pending before dialing. Phone numbers and spoken text are controlled strictly by the host.",
    inputSchema: jsonSchema(scheduleUrgentInput),
  },
  {
    name: 'voice_call_cancel',
    description:
      'Cancel a pending scheduled phone call by callId, or remove the approval phone-call watch on the current run or conversation.',
    inputSchema: jsonSchema(cancelInput),
  },
];

export interface VoiceCallToolOptions {
  /**
   * Host-enforced origin authorization (e.g. blocking background Goal runs or
   * non-human triggers). Returns a denial message when forbidden, or null/undefined to allow.
   */
  authorizeOrigin?(
    context: RequestContext,
    origin: ToolOrigin,
    toolName: string,
  ): Promise<string | null | undefined>;
}

export function createVoiceCallToolService(
  service: Pick<
    VoiceCallService,
    'settings' | 'setWatch' | 'cancelWatch' | 'scheduleCall' | 'cancelCall'
  >,
  options: VoiceCallToolOptions = {},
): ToolService {
  return {
    async list(context, _runId, catalog) {
      // Always expose the full static tool catalog when Runtime mounts extensions so
      // enabling voice calls later never causes "Session tool not mounted" errors.
      if (catalog === 'registered') return voiceCallToolDefinitions;
      const settings = await service.settings(context);
      if (!settings.enabled || !settings.phoneNumberVerified) return [];
      return voiceCallToolDefinitions.filter((tool) => {
        if (tool.name === 'voice_call_watch_approval') return settings.events.approvalPending;
        if (tool.name === 'voice_call_schedule_urgent') {
          return settings.events.urgentAlert || settings.events.taskAttention;
        }
        return true;
      });
    },
    async invoke(context, invocation) {
      const fail = (error: string, message?: string) => ({
        callId: invocation.callId,
        isError: true,
        output: { error, ...(message ? { message } : {}) },
      });
      if (
        !['voice_call_watch_approval', 'voice_call_schedule_urgent', 'voice_call_cancel'].includes(
          invocation.name,
        )
      ) {
        return fail('unknown_tool');
      }
      if (!invocation.origin) return fail('managed_run_required');
      if (invocation.origin.freshBackground) {
        return fail('tool_not_available_in_fresh_session');
      }

      if (options.authorizeOrigin) {
        const denial = await options.authorizeOrigin(context, invocation.origin, invocation.name);
        if (denial) return fail('forbidden', denial);
      } else if (invocation.origin.trigger?.kind !== 'human') {
        return fail(
          'forbidden',
          'Direct outbound phone calls cannot be requested from background runs without host authorization.',
        );
      }

      try {
        if (invocation.name === 'voice_call_watch_approval') {
          const parsed = watchApprovalInput.parse(invocation.input);
          const watch = await service.setWatch(context, {
            conversationId: invocation.origin.conversationId,
            scope: parsed.scope,
            ...(parsed.scope === 'run' ? { runId: invocation.origin.runId } : {}),
            category: 'approval_pending',
            delayMinutes: parsed.delayMinutes,
          });
          return {
            callId: invocation.callId,
            isError: false,
            output: watch as unknown as JsonValue,
          };
        }
        if (invocation.name === 'voice_call_schedule_urgent') {
          const parsed = scheduleUrgentInput.parse(invocation.input);
          if (parsed.category === 'task_attention' && !parsed.itemRef) {
            return fail(
              'invalid_input',
              'itemRef (task, goal, or event) is required for task_attention calls so the condition can be revalidated before dialing',
            );
          }
          if (parsed.delayMinutes !== undefined && parsed.delayMinutes > 0 && !parsed.itemRef) {
            return fail(
              'invalid_input',
              'itemRef is required for delayed urgent_alert calls so the condition can be revalidated before dialing',
            );
          }
          const record = await service.scheduleCall(context, {
            category: parsed.category,
            ...(parsed.delayMinutes !== undefined ? { delayMinutes: parsed.delayMinutes } : {}),
            ...(parsed.itemRef ? { itemRef: parsed.itemRef } : {}),
            conversationId: invocation.origin.conversationId,
            runId: invocation.origin.runId,
            dedupeKey: parsed.itemRef
              ? `${parsed.category}:${parsed.itemRef.type}:${parsed.itemRef.id}`
              : `agent:${invocation.origin.runId}:${invocation.callId}`,
            triggerSource: 'agent_request',
          });
          return {
            callId: invocation.callId,
            isError: false,
            output: record as unknown as JsonValue,
          };
        }
        const parsed = cancelInput.parse(invocation.input);
        if (!parsed.callId && !parsed.cancelWatch) {
          return fail('invalid_input', 'Provide callId or set cancelWatch to true');
        }
        const result: Record<string, unknown> = {};
        if (parsed.callId) {
          result.call = await service.cancelCall(context, parsed.callId, 'user_cancelled');
        }
        if (parsed.cancelWatch) {
          await service.cancelWatch(context, invocation.origin.conversationId, {
            ...(parsed.scope ? { scope: parsed.scope } : {}),
            runId: invocation.origin.runId,
          });
          result.watchCancelled = true;
        }
        return {
          callId: invocation.callId,
          isError: false,
          output: result as unknown as JsonValue,
        };
      } catch (error) {
        if (error instanceof z.ZodError) return fail('invalid_input', error.message);
        if (error instanceof ApplicationError) return fail(error.code, error.message);
        throw error;
      }
    },
  };
}
