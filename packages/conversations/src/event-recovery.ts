import {
  ApplicationError,
  type ContextPack,
  type ConversationView,
  type MessageView,
  type RunTrigger,
} from '@hi-harness/contracts';
import type { ConversationRunRequest } from './ports.js';

/** Recompile the original event from its durable source, using the original runtime selection. */
export function selectEventRuntime(
  conversation: ConversationView,
  message: MessageView,
  trigger: RunTrigger | undefined,
  request: ConversationRunRequest,
) {
  if (
    request.owner.conversationId !== conversation.conversationId ||
    request.triggerMessageId !== message.messageId ||
    request.trigger?.kind !== 'event' ||
    trigger?.kind !== 'event' ||
    request.trigger.sourceId !== trigger.sourceId ||
    request.trigger.summary !== trigger.summary ||
    (request.triggerText !== undefined && request.triggerText !== message.text) ||
    (request.context.goalContextSnapshot &&
      request.context.goalContextSnapshot.goalId !== conversation.goalId)
  )
    throw new ApplicationError('conflict', 'Event target or message changed before recovery');
  conversation.runtimeProfileId = request.runtimeProfileId;
  delete conversation.runtimeModel;
  delete conversation.runtimePermission;
  const settings = request.context.runtime;
  if (settings?.model) conversation.runtimeModel = settings.model;
  if (settings?.permission) conversation.runtimePermission = settings.permission;
}

export function restoreEventSettings(current: ContextPack, previous: ContextPack): ContextPack {
  if (
    current.agentDefinition?.workspace !== previous.agentDefinition?.workspace ||
    current.artifactRoot !== previous.artifactRoot ||
    current.systemContext !== previous.systemContext ||
    current.runtime?.cwd !== previous.runtime?.cwd
  )
    throw new ApplicationError('conflict', 'Event workspace changed before recovery');
  // Recompilation must not grant additional tools or relax approval requirements.
  const { runtime, agentDefinition: _agent, ...materials } = current;
  const settings = { ...previous.runtime };
  if (runtime?.permission === 'ask') settings.permission = 'ask';
  if (runtime?.toolNames) {
    const allowed = new Set(runtime.toolNames);
    settings.toolNames = (previous.runtime?.toolNames ?? runtime.toolNames).filter((name) =>
      allowed.has(name),
    );
  }
  return {
    ...materials,
    ...(Object.keys(settings).length ? { runtime: settings } : {}),
    ...(previous.agentDefinition ? { agentDefinition: previous.agentDefinition } : {}),
  };
}
