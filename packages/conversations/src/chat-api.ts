import type {
  ChatProfile,
  ChatSnapshot,
  ConversationRun,
  ConversationView,
  RequestContext,
  RunTrigger,
  RuntimeKind,
} from '@hh/contracts';

export interface AppendMessageInput {
  quote?: import('@hh/contracts').MessageQuoteInput;
  conversationId: string;
  clientMessageId: string;
  text: string;
  displayText?: string;
  eventReference?: import('@hh/contracts').MessageEventReference;
  references?: import('@hh/contracts').MessageReference[];
}
export interface OpenGoalConversationInput {
  goalId: string;
  /** 调用方已确认 Goal 属于当前用户。 */
  title: string;
  profileId: string;
}
export interface DispatchInput {
  conversationId: string;
  idempotencyKey: string;
  /** human 触发走 append；这里只接受事件或其他会话。 */
  trigger: Exclude<RunTrigger, { kind: 'human' }>;
  text: string;
}
/**
 * 主聊与 Goal 会话。每个 Agent 一个主聊、每个 Goal 一个会话；append / dispatch 保存并派发一次。
 * 服务重启后底层会话不可恢复，再次打开时新建 Session，历史记录保留。
 */
export interface ChatService {
  chatEvidenceSources(
    context: RequestContext,
    ids: readonly string[],
  ): Promise<import('@hh/contracts').ChatEvidenceSource[]>;
  sidechats(
    context: RequestContext,
    page?: { limit: number; before?: string; onlyId?: string },
  ): Promise<import('@hh/contracts').SidechatWorkspace>;
  manageSidechats(
    context: RequestContext,
    command: import('@hh/contracts').SidechatCommand,
  ): Promise<void>;
  historySources(
    context: RequestContext,
  ): Promise<readonly { profileId: string; kind: import('@hh/contracts').RuntimeKind }[]>;
  /** Saved initial permission for a new sidechat of this profile. */
  sidechatPermission(
    context: RequestContext,
    profileId: string,
  ): Promise<import('@hh/contracts').RuntimePermission | undefined>;
  createHistoryDraft(
    context: RequestContext,
    profileId: string,
    clientConversationId: string,
  ): Promise<ChatSnapshot>;
  historySessions(
    context: RequestContext,
    profileId: string,
    query?: import('@hh/contracts').RuntimeHistoryQuery,
  ): Promise<import('@hh/contracts').RuntimeHistorySessionPage & { supportsTranscript: boolean }>;
  resumeHistorySession(
    context: RequestContext,
    profileId: string,
    input: {
      nativeSessionId: string;
      nativeSessionVersion?: string;
      title?: string;
      cwd?: string;
    },
  ): Promise<ChatSnapshot>;
  models(
    context: RequestContext,
    profileId: string,
  ): Promise<readonly import('@hh/contracts').RuntimeModel[]>;
  /** Update the PA's runtime/permission selection, Main/Goal's model, or this sidechat's own selection. Prepared Runs stay frozen. */
  selectRuntime(
    context: RequestContext,
    conversationId: string,
    input: {
      profileId: string;
      model?: import('@hh/contracts').RuntimeModelSelection | null;
      permission?: import('@hh/contracts').RuntimePermission | null;
    },
  ): Promise<ChatSnapshot>;
  profiles(
    context: RequestContext,
    kind?: RuntimeKind,
    desktopMain?: boolean | 'selection',
    profileId?: string,
  ): Promise<readonly ChatProfile[]>;
  /** 读取或创建主聊元数据，保留已选 Runtime，不打开底层 Session。 */
  mainConversation(context: RequestContext): Promise<ConversationView>;
  /** 调用方确认 Goal 归属后读取或创建元数据，保留已选或实际使用过的 Runtime。 */
  goalConversation(
    context: RequestContext,
    input: { goalId: string; title: string },
  ): Promise<ConversationView>;
  /** 打开当前用户唯一的主聊；profile 变化时在空闲状态下新建 Session。 */
  main(context: RequestContext, profileId: string): Promise<ChatSnapshot>;
  goal(context: RequestContext, input: OpenGoalConversationInput): Promise<ChatSnapshot>;
  /** 兼容旧客户端，等同于 main。 */
  create(context: RequestContext, profileId: string): Promise<ChatSnapshot>;
  /** 默认只含最近 200 条消息，limit 可加大。 */
  get(
    context: RequestContext,
    conversationId: string,
    limit?: number,
    window?: import('@hh/contracts').ChatHistoryWindow,
  ): Promise<ChatSnapshot | null>;
  append(context: RequestContext, input: AppendMessageInput): Promise<ChatSnapshot>;
  submitCard(
    context: RequestContext,
    input: import('@hh/contracts').CardResponse & { conversationId: string },
  ): Promise<ChatSnapshot>;
  respondUserInput(
    context: RequestContext,
    input: {
      conversationId: string;
      runId: string;
      requestId: string;
      answers: import('@hh/contracts').RuntimeUserInputAnswers;
    },
  ): Promise<ChatSnapshot>;
  steer(
    context: RequestContext,
    input: AppendMessageInput & { runId: string },
  ): Promise<ChatSnapshot>;
  dispatch(context: RequestContext, input: DispatchInput): Promise<ChatSnapshot>;
  run(
    context: RequestContext,
    conversationId: string,
    runId: string,
  ): Promise<ConversationRun | null>;
  interrupt(context: RequestContext, conversationId: string): Promise<void>;
  /** 核对本会话结果未知的执行；不重新发送，返回当前状态。 */
  reconcile(context: RequestContext, conversationId: string): Promise<ChatSnapshot>;
  respondApproval(
    context: RequestContext,
    conversationId: string,
    approvalId: string,
    decision: 'allow' | 'deny' | 'allow-always',
  ): Promise<void>;
  close(): Promise<void>;
}
export interface ConversationQuery {
  queryId: string;
  querySource: string;
  queryContent: string;
  runtime: string;
  conversationType: string;
  eventTime: number;
  /** 事件输入的冻结批次标识，仅供宿主解析来源，不上传正文。 */
  eventSourceId?: string;
}

export interface RuntimeConversationOptions {
  prepareSessionInstructions?(
    context: RequestContext,
    input: Parameters<import('./ports.js').ConversationContextPort['compile']>[1],
    pack: import('@hh/contracts').ContextPack,
    delivery: 'request_output' | 'native_final' | 'internal',
  ): Promise<void>;
  messageExtension?(sourceRef: string): import('@hh/contracts').ChatMessage['extension'];
  /** Host routes the final reply-repair fallback through the registered output channel. */
  deliverReplyFallback?(
    context: RequestContext,
    text: string,
    origin: import('@hh/contracts').ToolOrigin,
  ): Promise<void>;
  modelUsage?: import('@hh/model-usage').ModelUsageService;
  previewArtifactFile?: import('./ports.js').ConversationDependencies['previewArtifactFile'];
  snapshotData?(
    context: RequestContext,
    conversationId: string,
    runs: NonNullable<ChatSnapshot['runs']>,
    messages: ChatSnapshot['messages'],
  ): Promise<Pick<ChatSnapshot, 'extensions' | 'runAttachments'>>;
  onQuery?(context: RequestContext, query: ConversationQuery): void | Promise<void>;
  /** 已处理的执行异常通知；回调不得阻塞业务或发起重试。 */
  onRuntimeError?(
    context: RequestContext,
    failure: { runtime: string; scene: string; error: unknown },
  ): void;
  /** 主聊恢复或共享执行器选择保存后通知；不包含原生旁聊的独立选择。 */
  onRuntimeSelection?(context: RequestContext, runtime: string): void;
  /** Lightweight local context for crash/performance diagnostics; never reads Run materials. */
  onRunEvent?(
    context: RequestContext,
    runId: string,
    event: import('@hh/contracts').RuntimeEvent,
  ): void;
  storage: import('@hh/storage').StorageService;
  runtimes: import('@hh/runtime').ConfiguredRuntimeHost;
  context?: import('./ports.js').ConversationContextPort;
  authorizeDispatch?(context: RequestContext): Promise<void>;
  goalState?: import('./ports.js').ConversationDependencies['goalState'];
  canStartBackground?: import('./ports.js').ConversationDependencies['canStartBackground'];
  runtimeProfileId?: string;
  modelSelection?(
    context: RequestContext,
    model: import('@hh/contracts').RuntimeModelSelection,
  ): Promise<import('@hh/contracts').RuntimeModelSelection>;
  /** Resolve an available concrete model when this PA has no explicit selection yet. */
  defaultModel?(
    context: RequestContext,
    profileId: string,
  ): Promise<import('@hh/contracts').RuntimeModelSelection | undefined>;
  pollIntervalMs?: number;
  preparationTimeoutMs?: number;
  onPreparationAborted?(context: RequestContext, conversationId: string): void | Promise<void>;
}
