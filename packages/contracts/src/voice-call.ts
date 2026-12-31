import { z } from 'zod';
import type { Page, PageQuery, RequestContext } from './common.js';
import { defaultOutputQuietHours } from './output.js';

export const VOICE_CALL_PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const voiceCallEventCategories = [
  'approval_pending',
  'urgent_alert',
  'task_attention',
] as const;
export type VoiceCallEventCategory = (typeof voiceCallEventCategories)[number];

export const voiceCallLocales = ['en', 'zh-CN'] as const;
export type VoiceCallLocale = (typeof voiceCallLocales)[number];

export const voiceCallRecordStates = [
  'scheduled',
  'dialing',
  'placed',
  'answered',
  'unanswered',
  'failed',
  'unknown_outcome',
  'skipped',
  'cancelled',
] as const;
export type VoiceCallRecordState = (typeof voiceCallRecordStates)[number];

export const voiceCallQuietModes = ['inherit', 'custom', 'off'] as const;
export type VoiceCallQuietMode = (typeof voiceCallQuietModes)[number];

export const voiceCallWatchScopes = ['run', 'conversation'] as const;
export type VoiceCallWatchScope = (typeof voiceCallWatchScopes)[number];

export const E164_PHONE_PATTERN = /^\+[1-9]\d{6,14}$/;

export const VoiceCallPhoneNumberSchema = z
  .string()
  .trim()
  .regex(E164_PHONE_PATTERN, 'Phone number must be in E.164 format (for example +14155550100)');

export interface VoiceCallProviderFieldDescriptor {
  key: string;
  kind: 'text' | 'tel' | 'url' | 'secret';
  required: boolean;
  label: string;
  placeholder?: string;
  localization?: {
    'zh-CN'?: { label?: string; placeholder?: string };
  };
}

export interface VoiceCallProviderDescriptor {
  id: string;
  name: string;
  description: string;
  supportsStatusPolling: boolean;
  fields: readonly VoiceCallProviderFieldDescriptor[];
  localization?: {
    'zh-CN'?: { name?: string; description?: string };
  };
}

export const VoiceCallProviderSelectionInputSchema = z.strictObject({
  id: z.string().trim().regex(VOICE_CALL_PROVIDER_ID_PATTERN, 'Invalid voice provider id'),
  config: z
    .record(z.string().trim().min(1).max(64), z.string().trim().max(2048))
    .optional()
    .default({}),
  secrets: z.record(z.string().trim().min(1).max(64), z.string().trim().max(2048)).optional(),
});
export type VoiceCallProviderSelectionInput = z.infer<typeof VoiceCallProviderSelectionInputSchema>;

export interface VoiceCallProviderSelectionView {
  id: string;
  config: Record<string, string>;
  configuredSecrets: Record<string, boolean>;
  supportsStatusPolling: boolean;
}

export const VoiceCallEventsConfigSchema = z.strictObject({
  approvalPending: z.boolean().optional(),
  approvalDelayMinutes: z.number().int().min(1).max(1440).optional(),
  urgentAlert: z.boolean().optional(),
  taskAttention: z.boolean().optional(),
});

export interface VoiceCallEventsConfig {
  approvalPending: boolean;
  approvalDelayMinutes: number;
  urgentAlert: boolean;
  taskAttention: boolean;
}

export const VoiceCallQuietHoursUpdateSchema = z.strictObject({
  mode: z.enum(voiceCallQuietModes).optional(),
  quietStart: z.number().int().min(0).max(23).optional(),
  quietStartMinute: z.number().int().min(0).max(59).optional(),
  quietEnd: z.number().int().min(0).max(23).optional(),
  quietEndMinute: z.number().int().min(0).max(59).optional(),
});

export interface VoiceCallQuietHours {
  mode: VoiceCallQuietMode;
  quietStart: number;
  quietStartMinute: number;
  quietEnd: number;
  quietEndMinute: number;
}

export const defaultVoiceCallQuietHours: VoiceCallQuietHours = {
  mode: 'inherit',
  ...defaultOutputQuietHours,
};

export interface VoiceCallSettings {
  enabled: boolean;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  verifiedAt: string | null;
  locale: VoiceCallLocale;
  provider: VoiceCallProviderSelectionView | null;
  events: VoiceCallEventsConfig;
  quietHours: VoiceCallQuietHours;
}

export const VoiceCallSettingsUpdateSchema = z.strictObject({
  enabled: z.boolean().optional(),
  phoneNumber: VoiceCallPhoneNumberSchema.nullable().optional(),
  locale: z.enum(voiceCallLocales).optional(),
  provider: VoiceCallProviderSelectionInputSchema.nullable().optional(),
  events: VoiceCallEventsConfigSchema.optional(),
  quietHours: VoiceCallQuietHoursUpdateSchema.optional(),
});
export type VoiceCallSettingsUpdate = z.infer<typeof VoiceCallSettingsUpdateSchema>;

export interface VoiceCallVerificationStartResult {
  verificationId: string;
  expiresAt: string;
  maskedPhoneNumber: string;
  providerCallId?: string;
}

export const VoiceCallVerificationConfirmSchema = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Verification code must be 6 digits'),
});
export type VoiceCallVerificationConfirmInput = z.infer<typeof VoiceCallVerificationConfirmSchema>;

export const VoiceCallItemRefSchema = z.strictObject({
  type: z.enum(['task', 'goal', 'event']),
  id: z.string().trim().min(1).max(256),
});

export const VoiceCallScheduleInputSchema = z.strictObject({
  category: z.enum(voiceCallEventCategories),
  delayMinutes: z.number().int().min(0).max(1440).optional(),
  conversationId: z.string().trim().min(1).max(160).optional(),
  runId: z.string().trim().min(1).max(160).optional(),
  approvalId: z.string().trim().min(1).max(256).optional(),
  itemRef: VoiceCallItemRefSchema.optional(),
  dedupeKey: z.string().trim().min(1).max(256).optional(),
});
export type VoiceCallScheduleInput = z.infer<typeof VoiceCallScheduleInputSchema>;

export type VoiceCallTriggerSource = 'policy' | 'agent_request' | 'test';

export interface VoiceCallRecord {
  callId: string;
  idempotencyKey: string;
  category: VoiceCallEventCategory;
  triggerSource: VoiceCallTriggerSource;
  state: VoiceCallRecordState;
  reason?: string;
  conversationId?: string;
  runId?: string;
  approvalId?: string;
  itemRef?: { type: 'task' | 'goal' | 'event'; id: string };
  scheduledFor: string;
  createdAt: string;
  updatedAt: string;
  attemptedAt?: string;
  completedAt?: string;
  providerId?: string;
  providerCallId?: string;
  maskedPhoneNumber?: string;
  errorCode?: string;
  errorMessage?: string;
}

export const VoiceCallWatchInputSchema = z.strictObject({
  conversationId: z.string().trim().min(1).max(160),
  scope: z.enum(voiceCallWatchScopes).default('run'),
  runId: z.string().trim().min(1).max(160).optional(),
  category: z.literal('approval_pending').default('approval_pending'),
  delayMinutes: z.number().int().min(1).max(1440),
});
export type VoiceCallWatchInput = z.infer<typeof VoiceCallWatchInputSchema>;

export interface VoiceCallWatch {
  watchId: string;
  conversationId: string;
  scope: VoiceCallWatchScope;
  runId?: string;
  category: 'approval_pending';
  delayMinutes: number;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceCallListQuery extends Partial<PageQuery> {
  state?: VoiceCallRecordState | 'active';
  conversationId?: string;
}

export interface VoiceCallService {
  listProviders(): readonly VoiceCallProviderDescriptor[];
  settings(context: RequestContext, update?: VoiceCallSettingsUpdate): Promise<VoiceCallSettings>;
  startVerification(context: RequestContext): Promise<VoiceCallVerificationStartResult>;
  confirmVerification(
    context: RequestContext,
    input: VoiceCallVerificationConfirmInput,
  ): Promise<VoiceCallSettings>;
  sendTestCall(context: RequestContext): Promise<VoiceCallRecord>;
  scheduleCall(
    context: RequestContext,
    input: VoiceCallScheduleInput & { triggerSource?: VoiceCallTriggerSource },
  ): Promise<VoiceCallRecord>;
  setWatch(context: RequestContext, input: VoiceCallWatchInput): Promise<VoiceCallWatch>;
  cancelWatch(
    context: RequestContext,
    conversationId: string,
    options?: { scope?: VoiceCallWatchScope; runId?: string },
  ): Promise<void>;
  cancelCall(context: RequestContext, callId: string, reason?: string): Promise<VoiceCallRecord>;
  listCalls(context: RequestContext, query?: VoiceCallListQuery): Promise<Page<VoiceCallRecord>>;
  getCall(context: RequestContext, callId: string): Promise<VoiceCallRecord>;
  resume(context: RequestContext): Promise<void>;
  isIdle(): boolean;
  close(): Promise<void>;
}
