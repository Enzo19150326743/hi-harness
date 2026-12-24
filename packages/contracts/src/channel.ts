import { z } from 'zod';
import type { JsonValue, Page } from './common.js';
import type { PluginHttpRequest, PluginHttpResponse } from './plugin.js';

export interface EventReceipt {
  eventId: string;
  status: 'persisted' | 'duplicate';
}

export interface EventSubscription {
  subscriptionId: string;
  goalId: string;
  connectionId: string;
  eventTypes: readonly string[];
  resourceIds: readonly string[];
  version: number;
  provenance: 'user' | 'model';
}

export interface ChannelApplication {
  /** Opaque plugin-scoped key to load a missing or unreadable logo. */
  logoKey?: string;
  popular?: boolean;
  applicationId: string;
  pluginId: string;
  presentation: ChannelPresentation;
}

export interface ChannelCatalogQuery {
  /** Return the page without waiting on remote images when supported. */
  logos?: 'deferred';
  applicationId?: string;
  search?: string;
  category?: string;
  cursor?: string;
}
export interface ChannelApplicationPage {
  applications: readonly ChannelApplication[];
  categories: readonly string[];
  nextCursor?: string;
}
export const channelDiscoverySchema = z.strictObject({
  kind: z.enum(['tools', 'events']),
  query: z.string().max(500).optional(),
  id: z.string().min(1).max(256).optional(),
  cursor: z.string().min(1).max(8192).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
export type ChannelDiscovery = z.infer<typeof channelDiscoverySchema>;
export interface ChannelCapability {
  id: string;
  name: string;
  description: string;
  parameters?: Record<string, JsonValue>;
}
export interface ChannelSettings {
  subscriptions: readonly { id: string; label: string; scope: string }[];
  listener: 'idle' | 'waiting' | 'receiving' | 'unavailable';
  lastReceivedAt?: string;
}
export const channelChangeSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('subscribe'),
    trigger: z.string().min(1),
    config: z.record(z.string(), z.json()),
  }),
  z.strictObject({ action: z.literal('unsubscribe'), id: z.string().min(1) }),
]);
export type ChannelChange = z.infer<typeof channelChangeSchema>;

export const channelIdentitySchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}]+$/u),
  logo: z
    .string()
    .max(87_407)
    .regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/)
    .optional(),
});
export type ChannelIdentity = z.infer<typeof channelIdentitySchema>;
export const channelSettingsChangeSchema = channelChangeSchema.or(
  z.strictObject({ action: z.literal('identity'), identity: channelIdentitySchema }),
);
export type ChannelSettingsChange = z.infer<typeof channelSettingsChangeSchema>;

export interface ChannelConnection {
  identity?: ChannelIdentity;
  /** Older, preconfigured connections derive this identity from the installed plugin. */
  applicationId?: string;
  connectionId: string;
  pluginId: string;
  state: 'connecting' | 'connected' | 'reauthorization_required' | 'disconnected';
  lastError?: ChannelErrorCode;
  /** Presentation source IDs that still need permission when connecting. */
  missingPermissionSources?: readonly string[];
}

export type ChannelIcon =
  | 'mail'
  | 'message'
  | 'calendar'
  | 'document'
  | 'notification'
  | 'computer';

/** Plugin-owned content, rendered by the client's common connection UI. No executable UI. */
export interface ChannelPresentation {
  /** Show connection settings before starting authorization when adding this channel. */
  setupBeforeConnect?: boolean;
  /** Users create named channels directly, without an external account grant. */
  userCreated?: boolean;
  categories?: readonly string[];
  website?: string;
  nativeOnly?: boolean;
  name: string;
  description: string;
  summary: string;
  /** An image data URL supplied by the installed plugin. */
  logo: string;
  sources: readonly {
    id: string;
    name: string;
    icon: ChannelIcon;
    /** Event.client.app for this source; omitted when no event mapping is declared. */
    eventApp?: string;
  }[];
  abilities: readonly string[];
  permissions: readonly string[];
  deviceCapability?: 'system-notifications';
  localization?: {
    /** Language of the existing presentation fields. */
    defaultLocale: string;
    translations?: Readonly<Record<string, ChannelPresentationTranslation>>;
  };
}

export interface ChannelPresentationTranslation {
  name?: string;
  description?: string;
  summary?: string;
  sourceNames?: Readonly<Record<string, string>>;
  /** Entries match the default list by index. */
  abilities?: readonly string[];
  /** Entries match the default list by index. */
  permissions?: readonly string[];
}

export interface ChannelSourcePolling {
  /** Most recent successful poll, including polls that found no new events. */
  lastSuccessAt?: string;
}

export type ChannelPreparationProgress =
  | { phase: 'downloading'; percent?: number }
  | { phase: 'installing' };

export interface ChannelConnectionView extends ChannelConnection {
  supportsAdditionalAccounts?: boolean;
  canCopyIngressUrl?: boolean;
  subscriptionsSupported?: boolean;
  toolsSupported?: boolean;
  canSubscribe?: boolean;
  preparation?: ChannelPreparationProgress;
  presentation: ChannelPresentation;
  account?: string;
  /** Present for account-wide grants. Lists Agents currently using this grant on this host. */
  sharedAuthorizationAgentIds?: readonly string[];
  sourcePolling?: Readonly<Record<string, ChannelSourcePolling>>;
  /** Latest persisted event occurrence time, keyed by presentation source ID. */
  sourceLatestEventAt?: Readonly<Record<string, string>>;
}

export type ChannelConnectResult =
  | { status: 'connected' }
  | {
      status: 'choose';
      label: string;
      labels?: Readonly<Record<string, string>>;
      choices: readonly { id: string; label: string; labels?: Readonly<Record<string, string>> }[];
    }
  | { status: 'authorizing'; flow: AuthorizationFlow };

export interface ChannelDelivery {
  connectionId: string;
  deliveryId: string;
  idempotencyKey: string;
  recipientRef: string;
  body: JsonValue;
  grantRef: string;
}

export interface ChannelDeliveryReceipt {
  deliveryId: string;
  state: 'sent' | 'failed' | 'unknown_outcome';
  sourceReceiptId?: string;
}

export interface ChannelCapabilities {
  ingress: readonly ('webhook' | 'stream' | 'poll' | 'device')[];
  outbound: boolean;
  resumable: boolean;
}

/** One bounded collection attempt. Connection lifetime remains owned by the host. */
export interface ChannelSyncContext {
  groupId: string;
  signal: AbortSignal;
  progress(phase: string, counts?: Readonly<Record<string, number>>): void;
}

export interface ChannelSyncStatus {
  groupId: string;
  runId: string;
  state: 'running' | 'succeeded' | 'failed' | 'stalled' | 'cancel_stuck' | 'cancelled';
  phase: string;
  startedAt: string;
  lastProgressAt: string;
  lastSuccessAt?: string;
  endedAt?: string;
  error?: string;
  lastFailure?: { runId: string; phase: string; at: string; error: string };
  counts?: Readonly<Record<string, number>>;
}

export interface ChannelDiagnostic extends ChannelConnection {
  groups: readonly ChannelSyncStatus[];
}

/** 入口协议由 Gateway 注册；来源协议解析/轮询逻辑由具体插件实现。 */
export interface ChannelAdapter {
  readOutputReplies?(
    event: import('./event.js').Event,
    messageId: string | undefined,
    signal: AbortSignal,
  ): Promise<import('./output.js').OutputReplyEvidence | null>;
  capabilities(): ChannelCapabilities;
  start(connection: ChannelConnection): Promise<void>;
  /** 已连接渠道再次连接时，同步本机授权的账号集合。 */
  refreshAccounts?(): Promise<void>;
  stop(connectionId: string): Promise<void>;
  /** Display identity already learned by this adapter; must not perform network requests. */
  account?(): string | undefined;
  deliver(input: ChannelDelivery): Promise<ChannelDeliveryReceipt>;
  /** Returns the options available under the external account's current grant. */
  discover?(query: ChannelDiscovery): Promise<Page<ChannelCapability>>;
  settings?(): Promise<ChannelSettings>;
  configure?(change: ChannelChange): Promise<void>;
  /** Executes a tool declared by this channel plugin; host owns connection/identity. */
  invokeTool?(name: string, input: JsonValue): Promise<JsonValue>;
  /** Read-only GET queries may run alongside sync; must not mutate checkpoints or channel settings. */
  queryHttp?(path: string, request: PluginHttpRequest): Promise<PluginHttpResponse>;
  /** POST updates that may run alongside sync. Adapter must serialize its state persistence. */
  updateHttp?(path: string, request: PluginHttpRequest): Promise<PluginHttpResponse>;
  /** Connection management for plugin UI; host supplies identity and serializes with sync. */
  handleHttp?(
    method: 'GET' | 'POST',
    path: string,
    request: PluginHttpRequest,
  ): Promise<PluginHttpResponse>;
  sync?(run?: ChannelSyncContext): Promise<void>;
  /** Stop this group's execution and drain accepted writes before resolving its sync call. */
  terminateSync?(groupId: string): Promise<void>;
  receive?(input: JsonValue): Promise<readonly EventReceipt[]>;
}

export type ChannelErrorCode =
  | 'cli_install_failed'
  | 'unauthorized'
  | 'unavailable'
  | 'invalid_input'
  | 'unsupported'
  | 'not_connected'
  | 'not_found'
  | 'insufficient_scope'
  | 'unknown_outcome';
export interface AuthorizationFlow {
  flowId: string;
  authorizationUrl: string;
  /** The installed plugin handles this authorization through its hosted browser flow. */
  hosted?: true;
  expiresAt: string;
}
/** 'continue' finishes a setup step. A new user gesture begins the next authorization step. */
export type AuthorizationStatus = 'pending' | 'continue' | 'ready' | 'failed' | 'expired';
// A published plugin bundles its own SDK, so the two constructors have different identities.
const channelError = Symbol.for('@hi-harness/ChannelError');
export class ChannelError extends Error {
  readonly [channelError] = true;
  static override [Symbol.hasInstance](value: unknown): boolean {
    return this === ChannelError
      ? value instanceof Error && channelError in value
      : super[Symbol.hasInstance](value);
  }

  constructor(
    readonly code: ChannelErrorCode,
    readonly missingPermissionSources?: readonly string[],
    /** Sanitized by the channel for inclusion in the tool response. */
    readonly toolMessage?: string,
  ) {
    super(code);
    this.name = 'ChannelError';
  }
}
