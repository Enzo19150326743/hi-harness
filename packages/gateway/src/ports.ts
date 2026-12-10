import type {
  RequestContext,
  AuthorizationFlow,
  AuthorizationStatus,
  JsonValue,
} from '@hh/contracts';
import type { EventService } from '@hh/events';
import type { ChannelHost } from '@hh/channel-host';

type GoalReply = Promise<{ isError: boolean; output: JsonValue }>;
export interface DesktopGoals {
  taskCounts?(goalId?: string): Promise<import('@hh/contracts').TaskGroupCount[]>;
  versions?(): { goalsVersion: string; tasksVersion: string };
  createGoal(input: Record<string, JsonValue>): GoalReply;
  getGoal(input: { goalId: string }): GoalReply;
  updateGoal(input: Record<string, JsonValue>): GoalReply;
  listGoals(input: Record<string, JsonValue>): GoalReply;
  listProgress(input: Record<string, JsonValue>): GoalReply;
  listTasks(
    input: Record<string, JsonValue>,
    owner: import('@hh/contracts').TaskOwner | null,
    view?: { needsMe: boolean; unfinished: boolean; groupTotals: boolean },
  ): GoalReply;
  getTask(input: { taskId: string }): GoalReply;
  editTask(
    action: 'create' | 'update' | 'delete',
    owner: import('@hh/contracts').TaskOwner,
    input: Record<string, JsonValue>,
  ): GoalReply;
}

interface BrowserPairingState {
  waiting: boolean;
  connected: boolean;
  authorized?: boolean;
  ready: boolean;
  corrupt?: boolean;
}

export interface GatewayServices {
  browserPairing?: {
    state(context: RequestContext): Promise<BrowserPairingState> | BrowserPairingState;
    issue(
      context: RequestContext,
      bearer: string,
      language: 'en' | 'zh-CN',
    ): Promise<{ state: 'ready' | 'connected' }>;
    revoke(context: RequestContext, repair?: boolean): Promise<void>;
  };
  harnessInstallations?: {
    canManage(context: RequestContext, bearer: string): Promise<boolean>;
    codexStatus(
      context: RequestContext,
      selectedOnly?: boolean,
    ): Promise<import('@hh/contracts').CodexInstallationStatus>;
    configureCodex(action: 'select' | 'update', value: string): Promise<void>;
    status(
      kind?: import('@hh/contracts').InstallableHarnessKind,
    ): Promise<import('@hh/contracts').HarnessInstallationStatus>;
    install(kind: import('@hh/contracts').InstallableHarnessKind): Promise<{
      version: string;
    }>;
    connect(context: RequestContext, kind: 'openclaw' | 'opencode'): Promise<{ profileId: string }>;
    setupStatus?(
      kind: 'dsh',
      canManage: boolean,
    ): Promise<import('@hh/contracts').NativeCliSetupStatus>;
    startConfigure?(kind: 'dsh'): Promise<import('@hh/contracts').NativeCliActionResult>;
    cancelConfigure?(kind: 'dsh'): Promise<import('@hh/contracts').NativeCliActionResult>;
  };
  goalDraft?(context: RequestContext, goalId: string): Promise<{ text: string }>;
  goalAttentionDraft?(
    context: RequestContext,
    goalId: string,
    input: {
      note: string;
      eventReference: import('@hh/contracts').MessageEventReference;
    },
  ): Promise<{ text: string; displayText: string }>;
  desktopGoals?(context: RequestContext): DesktopGoals;
  modelUsage?: import('@hh/contracts').ModelUsageReader;
  backgroundBudget?: import('@hh/contracts').BackgroundBudgetService;
  modelObservation?: import('@hh/contracts').ModelObservationReader;
  debugTraces?: { list(context: RequestContext): Promise<unknown> };
  onHttpError?: import('./api.js').GatewayDependencies['onHttpError'];
  taskConfirmations?: import('@hh/contracts').TaskConfirmationService;
  sessionReferences?: import('@hh/contracts').SessionReferenceService;
  diagnosticReports?: {
    accept(context: RequestContext, input: JsonValue): Promise<{ reportId: string }>;
  };
  diagnostics?: import('@hh/diagnostics').DiagnosticService;
  decisions?: import('@hh/contracts').DecisionModelSettings;
  models?: import('@hh/contracts').RuntimeModelSettings;
  token?: string;
  context?: RequestContext;
  authenticate?(token: string, agentId?: string): Promise<RequestContext>;
  /** Scoped native credentials are accepted only by Runtime extension/tool/hook endpoints. */
  authenticateNative?(token: string, agentId?: string): Promise<RequestContext>;
  events?: EventService;
  channels?: ChannelHost;
  authorization?: GatewayAuthorization;
  conversations?: import('@hh/conversations').ChatService;
  tools?: import('@hh/tools').ToolService;
  updates?: import('@hh/notifications').GoalUpdateService;
  /** Authenticated desktop edits, including source-labelled conversation updates. */
  goalEdits?: Pick<import('@hh/tools').ToolService, 'invoke'>;
  scheduler?: Pick<import('@hh/scheduler').SchedulerService, 'list'>;
  runtimes?: import('@hh/runtime').ConfiguredRuntimeHost;
  memory?: GatewayMemory;
  /** Searchable local resource memory, separate from AGENT.md / USER.md. */
  embeddingSettings?: {
    status(context: RequestContext): Promise<import('@hh/contracts').DesktopEmbeddingStatus>;
    update(
      context: RequestContext,
      input: JsonValue,
    ): Promise<import('@hh/contracts').DesktopEmbeddingStatus>;
  };
  memoryStore?: import('@hh/memory').MemoryService;
  recentMemory?: Pick<
    import('@hh/memory').RecentMemoryService,
    | 'ingest'
    | 'recall'
    | 'claimWindow'
    | 'finishWindow'
    | 'importJsonl'
    | 'deleteJsonl'
    | 'recallJsonl'
    | 'list'
  >;
  memoryWiki?: GatewayMemoryWiki;
  skills?: GatewaySkills;
  hostStorage?: import('./host-storage.js').HostStorageControl;
}

/** Skill management for the current Agent's workspace. */
export interface GatewaySkills {
  list(context: RequestContext): Promise<JsonValue>;
  read(context: RequestContext, name: string, source?: string): Promise<string>;
  setEnabled(context: RequestContext, name: string, enabled: boolean): Promise<void>;
  install(context: RequestContext, files: { path: string; text: string }[]): Promise<JsonValue>;
  delete(context: RequestContext, name: string, source?: string): Promise<void>;
  syncedSource?: { id: string; sync(context: RequestContext): Promise<JsonValue> };
}

/** Main-chat memory files (AGENT.md / USER.md) of the current Agent. */
export interface GatewayMemory {
  read(
    context: RequestContext,
    file: 'agent' | 'user',
  ): Promise<{ text: string; updatedAt?: string; configuredSoul?: string }>;
  write(
    context: RequestContext,
    file: 'agent' | 'user',
    text: string,
    expectedText?: string,
  ): Promise<void>;
}

/** Structured memory wiki documents of the current Agent, editable from the client. */
export interface GatewayMemoryWiki {
  get(
    context: RequestContext,
    memoryId: string,
  ): Promise<import('@hh/memory/generation').MemoryRecord>;
  list(
    context: RequestContext,
    query: {
      cursor?: string;
      limit?: number;
      text?: string;
      type?: import('@hh/memory/generation').MemoryType;
    },
  ): Promise<import('@hh/memory/generation').MemorySearchResult>;
  create(
    context: RequestContext,
    input: import('@hh/memory/generation').MemoryManualInput,
  ): Promise<import('@hh/memory/generation').MemoryRecord>;
  update(
    context: RequestContext,
    memoryId: string,
    expectedRevision: number | null,
    patch: import('@hh/memory/generation').MemoryPatch,
  ): Promise<import('@hh/memory/generation').MemoryRecord>;
  remove(context: RequestContext, memoryId: string, expectedRevision: number | null): Promise<void>;
  similar(
    context: RequestContext,
    text: string,
    limit: number,
    type?: import('@hh/memory/generation').MemoryType,
  ): Promise<import('@hh/memory/generation').MemoryRecord[]>;
  generationConfig(
    context: RequestContext,
  ): Promise<import('@hh/contracts').MemoryGenerationSettings>;
  setGenerationConfig(
    context: RequestContext,
    input: unknown,
  ): Promise<import('@hh/contracts').MemoryGenerationSettings>;
}

export interface GatewayAuthorization {
  begin(context: RequestContext, connectionId: string): Promise<AuthorizationFlow>;
  status(context: RequestContext, flowId: string): Promise<AuthorizationStatus>;
  revoke(context: RequestContext, connectionId: string): Promise<void>;
}
