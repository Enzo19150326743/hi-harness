import type { RecentMessageHit, RecentRecallOptions } from './recent-memory.js';
import type { SourceConversation } from './event.js';

export type MemoryFormat = 'text' | 'markdown';
export type RecallMode = 'keyword' | 'vector' | 'graph' | 'hybrid';

export interface MemoryGenerationModelSelection {
  model?: string;
  configurationId?: string;
  accountProviderId?: string;
}

export interface MemoryDirectGenerationConfig {
  endpoint: string;
  model: string;
  protocol?: 'openai' | 'anthropic' | 'google' | undefined;
  apiKey?: string | undefined;
  headers?: Record<string, string> | undefined;
}

export type MemoryGraphModelSelection =
  | { profileModel: { profileId: string; model?: string; provider?: string } }
  | { model: MemoryGenerationModelSelection };

export interface MemoryGenerationSettings {
  profileModel: { profileId: string; model?: string; provider?: string } | null;
  model: MemoryGenerationModelSelection | null;
  effectiveModel?: string;
  defaultModel?: string;
  graphModel?: MemoryGraphModelSelection | null;
  recallModel?: {
    provider: string | null;
    eventModel: string;
    options: readonly { value: string; label: string }[];
  };
  direct?: Omit<MemoryDirectGenerationConfig, 'apiKey' | 'headers'> & {
    hasApiKey: boolean;
    hasExtraHeaders: boolean;
  };
}

export interface ChunkingOptions {
  strategy?: 'auto' | 'markdown' | 'recursive' | 'window';
  maxChars?: number;
  overlapChars?: number;
}

export interface MemorySource {
  kind: string;
  id: string;
  version?: string;
  uri?: string;
  /** Time of the source message, used to resolve relative expressions. */
  occurredAt?: string;
  /** Explicitly known time of the fact itself, used for temporal recall when supplied. */
  factOccurredAt?: string;
  conversationId?: string;
  /** Original chats for all cited sources, including message/topic locators. */
  sourceConversations?: SourceConversation[];
  runId?: string;
}

export interface UpsertMemoryInput {
  memoryId: string;
  operationId: string;
  expectedRevision: number | null;
  /** Optional caller-defined classification; trimmed, case-preserving, never inferred. */
  type?: string;
  title?: string;
  content: string;
  format: MemoryFormat;
  source: MemorySource;
  tags?: readonly string[];
  /** 省略表示 Agent 全局记忆；填写时宿主校验 Goal 属于当前 Agent。 */
  goalId?: string;
  chunking?: ChunkingOptions;
  /**
   * False keeps this memory out of the fact graph: no graph extraction, no facts, no maintenance.
   * Keyword and vector indexing are unchanged. Omitted means true; a later upsert decides anew.
   */
  buildGraph?: boolean;
}

export interface RecallMemoryInput {
  query: string;
  /**
   * What the conversation was just about, such as the end of the previous message. The relevance
   * judge always sees it; a short follow-up also searches with it. Dates are still read from
   * `query` alone.
   */
  context?: string;
  mode?: RecallMode;
  /** Final chunk limit. Values below 15 leave the upstream candidate window at its default. */
  topK?: number;
  /** Overrides the service's cosine floor for chunk vectors and graph fact vectors. */
  minVectorScore?: number;
  /** Minimum fraction of distinct query terms needed for a lexical candidate. */
  minKeywordCoverage?: number;
  maxContentChars?: number;
  /** 省略只查全局；填写查该 Goal 与全局，不查其他 Goal。 */
  goalId?: string;
  filter?: {
    types?: readonly string[];
    sourceKinds?: readonly string[];
    excludeSourceKinds?: readonly string[];
    sourceIds?: readonly string[];
    conversationIds?: readonly string[];
    tags?: readonly string[];
  };
  /**
   * Hybrid only: false skips the graph channel and graph evidence; omitted uses the graph when
   * available. `stored` ranks already extracted facts without checking the extraction model.
   */
  includeGraph?: boolean | 'stored';
  /** Host candidate collection may skip Store JEV before a shared assessment; HTTP recall requires JEV. */
  rerank?: boolean;
  /** 显式时间窗口（本地日期，左闭右开），优先于从 query 解析出的时间。 */
  timeWindow?: { from: string; to: string };
  /** 解析 query 中「昨天」「上周」等相对时间的锚点；省略时取服务端当前时间。 */
  now?: string;
  /** Explicitly include a separate recent message result for these source partitions. */
  recent?: RecentRecallOptions;
}

export interface DeleteMemoryInput {
  memoryId: string;
  operationId: string;
  expectedRevision: number;
}

/** Potential factual conflict; callers decide whether and how to edit the source memories. */
export interface MemoryConflict {
  reason: 'opposite_polarity';
  left: MemoryFact;
  right: MemoryFact;
}
export interface MemoryConflictResult {
  memoryId: string;
  revision: number;
  state: 'ready' | 'pending' | 'failed' | 'disabled';
  /** False while other memories still await graph processing, or any graph job failed. */
  complete: boolean;
  conflicts: readonly MemoryConflict[];
}

export type IndexState = 'pending' | 'processing' | 'ready' | 'failed' | 'disabled';
export interface IndexChannelStatus {
  state: IndexState;
  indexedRevision?: number;
  indexVersion?: string;
  reason?: string;
}
export interface MemoryIndexStatus {
  keyword: IndexChannelStatus;
  vector: IndexChannelStatus;
  graph: IndexChannelStatus;
}
export interface MemoryWriteReceipt {
  memoryId: string;
  operationId: string;
  revision: number;
  status: 'accepted';
  index: MemoryIndexStatus;
}
export interface MemoryDocument
  extends Omit<
    UpsertMemoryInput,
    'operationId' | 'expectedRevision' | 'chunking' | 'tags' | 'type'
  > {
  status: 'active';
  type: string | null;
  revision: number;
  contentHash: string;
  tags: readonly string[];
  chunking: Required<ChunkingOptions>;
  createdAt: string;
  updatedAt: string;
  index: MemoryIndexStatus;
}
export interface MemoryTombstone {
  memoryId: string;
  revision: number;
  status: 'deleted';
}
export interface MemoryDeleteReceipt extends MemoryTombstone {
  operationId: string;
}
export interface RecallChannelStatus {
  state: 'used' | 'not_requested' | 'disabled' | 'unavailable' | 'failed';
  candidateCount?: number;
  reason?: string;
}
export interface MemoryRecallItem {
  memoryId: string;
  type: string | null;
  revision: number;
  chunkId: string;
  title?: string;
  headingPath: readonly string[];
  content: string;
  source: MemorySource;
  sourceSpan: { start: number; end: number };
  matchedBy: readonly ('keyword' | 'vector' | 'graph' | 'temporal')[];
  rankScore: number;
  /** Relevance judge signal in [0,1]; absent means unscored, never inferred from RRF rank. */
  confidence?: number;
  truncated: boolean;
}
/** 召回前对 query 的确定性分析，随结果返回便于排查。 */
export interface MemoryQueryAnalysis {
  timeWindow?: MemoryDateRange & { source: 'request' | 'query'; literal?: string };
  /** 「现在 / 当前 / 最新」：排除已取代或已取消的事实。 */
  current: boolean;
  /** 「之前 / 原来 / 历史 / 变更」：已取代的事实不降权。 */
  history: boolean;
  /** 「为什么 / 原因 / 导致」：图扩展优先沿因果边。 */
  causal: boolean;
}
export interface MemoryRecallResult {
  requestId: string;
  mode: RecallMode;
  partial: boolean;
  analysis: MemoryQueryAnalysis;
  channels: {
    keyword: RecallChannelStatus;
    vector: RecallChannelStatus;
    graph: RecallChannelStatus;
    temporal: RecallChannelStatus;
  };
  items: readonly MemoryRecallItem[];
  evidenceGroups: readonly MemoryEvidenceGroup[];
  recent?:
    | { state: 'used'; items: readonly RecentMessageHit[] }
    | { state: 'unavailable'; reason: string; items: readonly [] };
  rerank?: {
    state: 'not_requested' | 'disabled' | 'unavailable' | 'used' | 'failed';
    reason?: string;
    candidateCount?: number;
    selectedCount?: number;
  };
}
export type CapabilityState =
  | 'disabled'
  | 'loading'
  | 'ready'
  | 'rebuilding'
  | 'unavailable'
  | 'failed';
export interface MemoryServiceStatus {
  enabled: boolean;
  keyword: { state: CapabilityState; indexVersion?: string; reason?: string };
  embedding: {
    state: CapabilityState;
    provider?: 'local-onnx' | 'openai-compatible';
    model?: string;
    dimensions?: number;
    indexVersion?: string;
    reason?: string;
  };
  graph: {
    configuredEnabled: boolean;
    effectiveEnabled: boolean;
    state: CapabilityState;
    indexVersion?: string;
    reason?: string;
    modelSource?: 'deployment' | 'model-settings' | 'runtime';
    model?: string;
    readyDocuments?: number;
    pendingJobs?: number;
    failedJobs?: number;
    skippedJobs?: number;
    /** Most common current failures in this Agent, with no document or model output. */
    failures?: readonly MemoryGraphFailure[];
  };
  rerank?: {
    configuredEnabled: boolean;
    effectiveEnabled: boolean;
    state: CapabilityState;
    model?: string;
    reason?: string;
  };
  jobs: { pending: number; processing: number; failed: number };
}

export interface MemoryGraphFailure {
  reason: string;
  count: number;
  lastFailedAt: string;
  outcome?: 'failed' | 'skipped';
}

export type MemoryGraphRetryResult =
  | { queued: number; reason?: never }
  | { queued: 0; reason: string };

/** 图谱实体三大类：谁、什么事或概念、用什么载体。 */
export const memoryEntitySubtypes = {
  ACTOR: ['person', 'team', 'organization', 'agent'],
  CONCEPT: ['project', 'product', 'meeting', 'metric', 'term', 'task', 'topic'],
  RESOURCE: [
    'document',
    'dataset',
    'table',
    'field',
    'dashboard',
    'repository',
    'service',
    'code',
    'link',
  ],
} as const;
export type MemoryEntityType = keyof typeof memoryEntitySubtypes;

/** 规范谓词；细粒度业务关系由抽取提示映射到这些类别，原话语义保留在 statement 与 quotes。 */
export const memoryPredicates = [
  'responsible_for',
  'member_of',
  'participates_in',
  'commits_to',
  'decides',
  'depends_on',
  'defines',
  'uses',
  'part_of',
  'prefers',
  'has_property',
  'occurred',
  'related_to',
] as const;
export type MemoryPredicate = (typeof memoryPredicates)[number];
export type MemoryFactStatus = 'current' | 'proposed' | 'superseded' | 'cancelled' | 'unknown';
/** 事实间关系：共享实体、明确因果、时间相邻、语义相似。 */
export type MemoryLinkType = 'entity' | 'causal' | 'temporal' | 'semantic';

/** 本地日期区间，左闭右开（YYYY-MM-DD）。 */
export interface MemoryDateRange {
  from: string;
  to: string;
  precision: 'day' | 'week' | 'month' | 'year' | 'range';
}
export interface MemoryEntityRef {
  name: string;
  type: MemoryEntityType;
  subtype: string;
}
export interface MemoryFact {
  memoryId: string;
  revision: number;
  chunkId: string;
  factId: string;
  /** 可独立理解的一句话；人物与指代已补全。 */
  statement: string;
  predicate: MemoryPredicate;
  subject: MemoryEntityRef;
  object?: MemoryEntityRef;
  value?: string;
  polarity: 'affirmed' | 'negated' | 'uncertain';
  status: MemoryFactStatus;
  condition?: string;
  /** 原文时间字面量，按来源消息时间锚定解析；无法确定时只保留 literal。 */
  time?: { literal: string; range?: MemoryDateRange };
  /** 事实被说起的时间，取来源的 occurredAt。 */
  mentionedAt?: string;
  /** 文档级 UTF-16 坐标，不是改写后的模型输入坐标。 */
  quotes: readonly { start: number; end: number; text: string }[];
}
export interface MemoryEvidenceGroup {
  groupId: string;
  hops: 1 | 2;
  /** hops=2 时说明两条事实如何相连。 */
  links: readonly { from: string; to: string; type: MemoryLinkType }[];
  requiredChunkIds: readonly string[];
  evidence: readonly MemoryFact[];
}

/** Read-only browsing within the authenticated Agent, with the same Goal/type prefilters as recall. */
export interface BrowseMemoriesInput {
  query?: string;
  goalId?: string;
  filter?: RecallMemoryInput['filter'];
  limit?: number;
  cursor?: string;
}
export interface MemorySummary {
  memoryId: string;
  revision: number;
  title?: string;
  type: string | null;
  source: MemorySource;
  preview: string;
  updatedAt: string;
  index: MemoryIndexStatus;
}
export interface MemoryListResult {
  items: readonly MemorySummary[];
  nextCursor: string | null;
}
export interface MemoryGraphNode {
  id: string;
  name: string;
  type: MemoryEntityType | 'FACT';
  subtype: string;
  factIds: readonly string[];
}
export interface MemoryGraphEdge {
  id: string;
  from: string;
  to: string;
  /** `mentions` is a browse-only link to a person named in the underlying evidence. */
  predicate: MemoryPredicate | 'mentions';
  factId: string;
}
export interface MemoryGraphResult {
  enabled: boolean;
  nodes: readonly MemoryGraphNode[];
  edges: readonly MemoryGraphEdge[];
  facts: readonly (MemoryFact & {
    title?: string;
    type: string | null;
    source: MemorySource;
    /** factIds of this fact's causes: stated in its source, or confirmed by maintenance. */
    causes?: readonly string[];
  })[];
  hasMore: boolean;
}

/** Graph maintenance: merges entities written differently and links causes across sources. */
export interface MemoryMaintenanceSummary {
  /** Entity pairs sent for review / judged the same / judged different. */
  entityCandidates: number;
  entitiesMerged: number;
  entitiesKeptApart: number;
  /** Cross-source fact pairs sent for review / confirmed as cause and effect. */
  causalCandidates: number;
  causalLinked: number;
}
export interface MemoryMaintenanceStatus {
  state: 'idle' | 'running' | 'succeeded' | 'failed';
  /** Manual requests and the daily run after new facts are stored. */
  trigger?: 'manual' | 'automatic';
  startedAt?: string;
  finishedAt?: string;
  /** Stable failure code, for example graph_disabled or graph_output_truncated. */
  reason?: string;
  summary?: MemoryMaintenanceSummary;
}

export type DesktopEmbeddingMode =
  | 'disabled'
  | 'keyword'
  | 'configured'
  | 'account'
  | 'local'
  | 'custom';
export type DesktopEmbeddingChange =
  | { mode: 'keyword' | 'configured' | 'local' | 'select-custom' | 'cancel' }
  | { mode: 'account'; consent: true }
  | {
      mode: 'custom' | 'validate-custom';
      endpoint: string;
      model: string;
      dimensions: number;
      apiKey?: string;
      consent: true;
    };

export interface DesktopEmbeddingStatus {
  active: DesktopEmbeddingMode;
  selected: DesktopEmbeddingMode;
  accountAvailable: boolean;
  activeModel?: string;
  activeEndpoint?: string;
  localAvailable: boolean;
  localDownloadBytes: number;
  localReady: boolean;
  configuredAvailable: boolean;
  restartRequired: boolean;
  backgroundActivation?: boolean;
  accountCheck?: 'quota' | 'unavailable';
  download?: { state: 'downloading' | 'failed' | 'cancelled'; bytes: number };
  custom?: { endpoint: string; model: string; dimensions: number };
}
