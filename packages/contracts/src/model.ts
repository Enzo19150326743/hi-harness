import type { JsonValue } from './common.js';

/** ask: ask for every risky action; auto: a reviewer agent decides; full: no approval, unrestricted access. */
export type RuntimePermission = 'ask' | 'auto' | 'full';
/** Safe native model identity; endpoints and credentials remain backend configuration. */
export interface RuntimeModelSelection {
  id: string;
  provider?: string;
  configurationId?: string;
  accountProviderId?: string;
  /** A native reasoning level explicitly selected for this conversation. */
  reasoningEffort?: string;
}
export interface RuntimeModel extends RuntimeModelSelection {
  name: string;
  description?: string;
  sourceName?: string;
  isDefault?: boolean;
  source: 'native' | 'custom';
  reasoningEfforts?: readonly string[];
  defaultReasoningEffort?: string;
  available?: boolean;
  unavailableReason?: string;
  unavailableJumpText?: string;
  unavailableJumpUrl?: string;
  budgetLabel?: string;
  /** Display metadata only. RuntimeModelSelection remains the execution identity. */
  iconUrl?: string;
  catalogSource?: { id: string; label?: string; order?: number };
  groupKey?: string;
  groupLabel?: string;
  levelKey?: string;
  levelLabel?: string;
  vendor?: string;
  consumptionLabel?: string;
}

/** Keep display metadata out of the conversation's persisted execution selection. */
export function selectRuntimeModel(
  model: { id: string } & {
    [K in Exclude<keyof RuntimeModelSelection, 'id'>]?: string | undefined;
  },
): RuntimeModelSelection {
  const { id, provider, configurationId, accountProviderId, reasoningEffort } = model;
  return {
    id,
    ...(provider && { provider }),
    ...(configurationId && { configurationId }),
    ...(accountProviderId && { accountProviderId }),
    ...(reasoningEffort && { reasoningEffort }),
  };
}

/** Service-side configuration only; not a client DTO or a model invocation implementation. */
export interface ModelProviderConfig {
  id: string;
  protocol: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  parameters: Readonly<Record<string, JsonValue>>;
  /** Resolved credential. Never persist in ContextPack, plugin state or client responses. */
  apiKey?: string;
}
export interface ModelProviderResolver {
  /** Returns an isolated copy of an enabled provider; omission selects the configured default. */
  get(providerId?: string): ModelProviderConfig;
}

export type RuntimeModelProtocol = 'responses' | 'chat-completions';
export interface RuntimeModelProvider {
  id: string;
  name: string;
  runtimes: Partial<Record<import('./runtime.js').RuntimeKind, readonly RuntimeModelProtocol[]>>;
}
export interface RuntimeModelConfiguration {
  id: string;
  revision: number;
  name: string;
  model: string;
  protocol: RuntimeModelProtocol;
  baseUrl?: string;
  accountProviderId?: string;
  hasApiKey: boolean;
  /** Optional output token limit sent as max_output_tokens to Responses API providers. */
  maxOutputTokens?: number;
}
export interface SaveRuntimeModelConfiguration {
  id: string;
  expectedRevision: number | null;
  name: string;
  model: string;
  protocol: RuntimeModelProtocol;
  baseUrl: string;
  /** Omitted preserves the saved key; null removes it. Never returned. */
  apiKey?: string | null;
  /** Omitted preserves the saved limit; null removes it. Responses API providers only. */
  maxOutputTokens?: number | null;
}
export type GptImportCredential = { apiKey: string } | { configurationId: string };
export type ModelCatalogCredential = GptImportCredential | { apiKey: string; baseUrl: string };
export type ModelCatalogEntry = Pick<RuntimeModel, 'id' | 'name'>;
export interface RuntimeModelSettings {
  discoverModelCatalog(
    context: import('./common.js').RequestContext,
    credential: ModelCatalogCredential,
  ): Promise<ModelCatalogEntry[]>;
  testResponses(
    input: unknown,
  ): Promise<{ ok: boolean; httpStatus?: number; reason?: 'network' | 'protocol' }>;
  discoverGptModels(
    context: import('./common.js').RequestContext,
    credential: ModelCatalogCredential,
  ): Promise<string[]>;
  importGptModels(
    context: import('./common.js').RequestContext,
    input: { credential: GptImportCredential; models: string[] },
  ): Promise<{ added: number }>;
  list(
    context: import('./common.js').RequestContext,
  ): Promise<readonly RuntimeModelConfiguration[]>;
  save(
    context: import('./common.js').RequestContext,
    input: SaveRuntimeModelConfiguration,
  ): Promise<RuntimeModelConfiguration>;
  remove(
    context: import('./common.js').RequestContext,
    id: string,
    expectedRevision: number,
  ): Promise<void>;
  providers(
    context: import('./common.js').RequestContext,
  ): Promise<readonly RuntimeModelProvider[]>;
  providerModels(
    context: import('./common.js').RequestContext,
    id: string,
  ): Promise<readonly RuntimeModel[]>;
}
