import { z } from 'zod';
import { ApplicationError } from './errors.js';
import type { JsonValue, RequestContext } from './common.js';
import type { ToolOrigin } from './tool.js';
import type { AttentionSnapshot } from './attention.js';

/** Output is a delivery intent; business records and Task writes are not output actions. */
export const outputReasons = [
  'direct_reply',
  'mention_needs_reply',
  'task_followup',
  'update',
  'authorized_external',
] as const;
export const OutputRecheckSchema = z.strictObject({
  method: z.literal('source_message_replies'),
  sourceApp: z.string().min(1).max(256),
  messageId: z.string().min(1).max(512),
  eventId: z.string().min(1).max(256).optional(),
});
export const OutputActionSchema = z.strictObject({
  id: z.string().min(1).max(80),
  text: z.string().trim().min(1).max(4000),
  action: z.enum(['acknowledge', 'answer', 'deliver', 'complete']),
  recheck: OutputRecheckSchema.optional(),
  latestUsefulAt: z.iso.datetime({ offset: true }).optional(),
});
export interface OutputReplyEvidence {
  eligibleReplyIds?: string[];
  question: { id: string; text: string; sender: string };
  subsequent: {
    id: string;
    text: string;
    sender: string;
    self: boolean;
    replyTo?: string;
    threadId?: string;
  }[];
}
export interface OutputInput {
  actions?: z.infer<typeof OutputActionSchema>[];
  /** Older persisted requests and already running clients may omit the reason. */
  reason?: (typeof outputReasons)[number];
  recheck?: z.infer<typeof OutputRecheckSchema>;
  content:
    | { type: 'text'; text: string; purpose?: 'human_task_created' | 'human_task_proposal' }
    | { type: 'questionnaire' | 'form' | 'artifacts'; data: JsonValue }
    | { type: 'external'; channelId: string; data: JsonValue };
  itemRef?: { type: 'task' | 'goal' | 'event'; id: string };
  changeSummary?: string;
  evidenceRefs?: string[];
  latestUsefulAt?: string;
}
export type OutputDecision = 'direct' | 'inapp' | 'digest' | 'now' | 'suppress';
export const OutputPresenceSchema = z.strictObject({
  deviceId: z.string().min(1).max(160),
  observedAt: z.number().int().positive(),
  foreground: z.boolean(),
  active: z.boolean(),
  conversationId: z.string().min(1).max(160).optional(),
  taskId: z.string().min(1).max(256).optional(),
});
export type OutputPresence = z.infer<typeof OutputPresenceSchema>;
export interface OutputMessageQuery {
  conversationId: string;
  goalId?: string;
  excludeMessageId?: string;
  refs: readonly string[];
}
export interface OutputMessage {
  conversationId: string;
  messageId: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  createdAt: string;
}
export interface OutputContextStamp {
  expandedRefs?: string[];
  messageVersion: string;
  messageRefs: string[];
  observedAt: string;
  device?: OutputPresence;
}
export interface OutputDelivery {
  reason?: string;
  expressionVersion?: number;
  messageVersion?: string;
  deliveryId: string;
  channelId: string;
  state: 'written' | 'pending' | 'suppressed' | 'accepted' | 'failed' | 'unknown_outcome';
  messageId?: string;
}
export interface OutputResult {
  sourceReplyId?: string;
  actionOutcomes?: { id: string; state: 'answered' | 'expired'; replyId?: string }[];
  reviewEvidence?: { reference: string; quote: string; factVersion: string };
  firstNowAt?: string;
  lastWakeAt?: string;
  wakeSource?: 'timer' | 'resume' | 'presence';
  lastPresenceAt?: string;
  plannedWakeAt?: string;
  outcomeReport?: { version: number; state: 'accepted' | 'failed'; at: string };
  writtenAt?: string;
  desktopAcceptedAt?: string;
  deferReason?: 'quiet_hours' | 'daily_limit' | 'cooldown';
  requestId: string;
  version: number;
  decision?: OutputDecision;
  status:
    | 'accepted'
    | 'reviewing'
    | 'deferred'
    | 'written'
    | 'suppressed'
    | 'cancelled'
    | 'expired'
    | 'failed'
    | 'unknown_outcome';
  reason: string;
  deliveries: OutputDelivery[];
  reviewReason?: string;
  candidate?: OutputInput;
  context?: OutputContextStamp;
  expression?: { version: number; conversation: string; preview: string; previewVersion?: number };
  mergedInto?: string;
  nextReviewAt?: string;
  /** Actual adapter result, never a claimed delivery from the reviewing model. */
  output?: JsonValue;
}
/** Content-free analytics for one output request. Versions refer to the scoped output ledger. */
export const outputReviewCategories = [
  'duplicate',
  'already_resolved',
  'no_new_information',
  'irrelevant',
  'insufficient_evidence',
  'routine_update',
  'needs_attention',
  'other',
] as const;
export type OutputReviewCategory = (typeof outputReviewCategories)[number];
export interface OutputGateEvent {
  /** `engagement` closes the day after a background output was written; it reports conversation-level activity only. */
  phase: 'request' | 'review' | 'claim_review' | 'outcome' | 'engagement';
  event_time: number;
  requested_at: number;
  request_id: string;
  agent_id: string;
  conversation_id: string;
  run_id: string;
  trigger_kind: string;
  content_type: OutputInput['content']['type'];
  item_type: string;
  version: number;
  direct: boolean;
  status: OutputResult['status'] | 'denied' | 'merged';
  decision?: OutputDecision;
  reason_code: string;
  merged_into?: string;
  reviewer_model?: string;
  prompt_version?: string;
  review_category?: OutputReviewCategory;
  desktop_state?: OutputDelivery['state'];
  desktop_reason?: string;
  first_now_at?: string;
  next_review_at?: string;
  planned_wake_at?: string;
  actual_wake_at?: string;
  wake_source?: 'timer' | 'resume' | 'presence';
  last_presence_at?: string;
  written_at?: string;
  desktop_accepted_at?: string;
  latest_useful_at?: string;
  action_deadlines?: string[];
  defer_reason?: 'quiet_hours' | 'daily_limit' | 'cooldown';
  /** Conversation-level proxies: neither shows that this particular message was seen or answered. */
  conversation_viewed_at?: string;
  conversation_message_at?: string;
}
export type OutputGateObserver = (
  context: RequestContext,
  event: OutputGateEvent,
) => void | Promise<void>;
export interface OutputChannelDeclaration {
  channelId: string;
  purposes: ('reply' | 'self_notice' | 'authorized_external')[];
  modes: string[];
  priority: number;
  interruption: number;
  receipts: ('written' | 'accepted')[];
  idempotent: boolean;
  inputSchema?: JsonValue;
}
/** Installed code owns registration and authorization; the model cannot register channels. */
export interface OutputChannel {
  declaration: OutputChannelDeclaration;
  authorize(context: RequestContext, origin: ToolOrigin, input: OutputInput): Promise<boolean>;
  deliver(
    context: RequestContext,
    input: OutputInput,
    call: { origin: ToolOrigin; deliveryId: string; callId: string },
  ): Promise<{
    state: 'written' | 'accepted' | 'failed' | 'unknown_outcome';
    messageId?: string;
    output?: JsonValue;
  }>;
}
const modelId = z.string().trim().min(1).max(512);
export const OutputReviewModelSchema = z.union([
  z.strictObject({ model: modelId, configurationId: z.uuid() }),
  z.strictObject({ model: modelId, accountProviderId: modelId }),
  z.strictObject({ model: modelId, profileId: modelId, provider: modelId.optional() }),
]);
export type OutputReviewModel = z.infer<typeof OutputReviewModelSchema>;
export function outputReviewModelKey(model: OutputSettings['reviewModel']) {
  if (!model) return 'auto';
  if ('configurationId' in model)
    return JSON.stringify(['saved', model.configurationId, model.model]);
  if ('accountProviderId' in model)
    return JSON.stringify(['account', model.accountProviderId, model.model]);
  return JSON.stringify(['profile', model.profileId, model.provider, model.model]);
}
export interface OutputReviewModelOption {
  selection: OutputReviewModel;
  label: string;
}
export interface OutputReviewModelCatalog {
  options: OutputReviewModelOption[];
  incomplete: boolean;
}
export function requireInferenceModel(
  catalog: OutputReviewModelCatalog,
  model: OutputReviewModel,
  message: string,
) {
  const key = outputReviewModelKey(model);
  if (!catalog.options.some(({ selection }) => outputReviewModelKey(selection) === key))
    throw new ApplicationError(catalog.incomplete ? 'unavailable' : 'invalid_request', message);
}
export interface OutputSettings {
  reviewModel: OutputReviewModel | null;
  dailyLimit: number;
  cooldownMinutes: number;
  quietEnabled: boolean;
  quietStartMinute: number;
  quietEndMinute: number;
  quietStart: number;
  quietEnd: number;
  mutedItems: string[];
}
export const defaultOutputQuietHours = {
  quietStartMinute: 0,
  quietEndMinute: 0,
  quietStart: 22,
  quietEnd: 8,
} as const satisfies Pick<
  OutputSettings,
  'quietStart' | 'quietStartMinute' | 'quietEnd' | 'quietEndMinute'
>;

export interface OutputService {
  request(
    context: RequestContext,
    input: OutputInput,
    call: { origin: ToolOrigin; callId: string },
  ): Promise<OutputResult>;
  get(context: RequestContext, requestId: string): Promise<OutputResult>;
  reviewModels(context: RequestContext): Promise<OutputReviewModelCatalog>;
  channels(context: RequestContext): Promise<OutputChannelDeclaration[]>;
  observePresence(context: RequestContext, presence: OutputPresence): void;
  /** A human sent a message in this conversation. This is conversation activity, not a reply to any output. */
  observeUserMessage(context: RequestContext, conversationId: string): void;
  register(channel: OutputChannel): () => void;
  settings(context: RequestContext, update?: Partial<OutputSettings>): Promise<OutputSettings>;
  attention(context: RequestContext, snapshot: AttentionSnapshot): Promise<AttentionSnapshot>;
  claim(
    context: RequestContext,
    requestId: string,
    channelId: string,
  ): Promise<{ deliveryId?: string; preview?: string }>;
  receipt(
    context: RequestContext,
    requestId: string,
    deliveryId: string,
    state: 'accepted' | 'failed' | 'unknown_outcome',
  ): Promise<OutputResult>;
  resume(context: RequestContext): Promise<void>;
  isIdle(): boolean;
  close(): Promise<void>;
}

export const OutputSettingsUpdateSchema = z.strictObject({
  reviewModel: OutputReviewModelSchema.nullable().optional(),
  dailyLimit: z.number().int().min(0).max(100).optional(),
  cooldownMinutes: z.number().int().min(0).max(1440).optional(),
  quietEnabled: z.boolean().optional(),
  quietStartMinute: z.number().int().min(0).max(59).optional(),
  quietEndMinute: z.number().int().min(0).max(59).optional(),
  quietStart: z.number().int().min(0).max(23).optional(),
  quietEnd: z.number().int().min(0).max(23).optional(),
  mutedItems: z.array(z.string().min(1).max(256)).max(1000).optional(),
});
export const OutputReceiptSchema = z.strictObject({
  deliveryId: z.string().min(1),
  state: z.enum(['accepted', 'failed', 'unknown_outcome']),
});
