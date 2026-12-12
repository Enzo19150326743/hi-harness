import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  ClientApp,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type ContentBlock,
  type InitializeResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type SessionConfigOption,
  type SessionInfo,
} from '@agentclientprotocol/sdk';
import type {
  CapabilityContext,
  DriverCapabilities,
  DriverExecution,
  DriverPort,
  HarnessInfo,
  HarnessModel,
  ModelSelection,
  PromptInputBlock,
  RunResult,
  Snapshot,
} from './api.js';
import { serveAcpTools } from './driver-acp-tools.js';
import { AcpTurn } from './driver-acp-turn.js';
import { modelSelectionSchema } from './models.js';

export type {
  InitializeResponse as AcpInitializeResponse,
  SessionInfo as AcpSessionInfo,
} from '@agentclientprotocol/sdk';

export interface AcpDriverOptions {
  cwd: string;
  command?: string;
  commandArgs?: readonly string[];
  /** Complete environment for the native ACP process. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Maximum wait for setup, teardown or confirmation of cancellation. */
  timeoutMs?: number;
}

type HistoryQuery = Parameters<NonNullable<DriverPort['listHistorySessions']>>[0];

interface AcpProcess {
  connection: ClientConnection;
  ready: Promise<InitializeResponse>;
  initialized?: InitializeResponse;
  stop(): Promise<void>;
}

interface NativeSession {
  process: AcpProcess;
  instructions: string;
  tools?: Awaited<ReturnType<typeof serveAcpTools>>;
  configOptions?: readonly SessionConfigOption[];
  defaultSelection?: ModelSelection;
  modelSelectionUnconfirmed?: boolean;
  turn?: AcpTurn;
}

const instructionConstraint =
  'Instructions are delivered as a separate text block in each user prompt.';

type SelectConfig = Extract<SessionConfigOption, { type: 'select' }>;

function selectConfig(
  options: readonly SessionConfigOption[] | null | undefined,
  category: string,
) {
  return options?.find(
    (option): option is SelectConfig => option.type === 'select' && option.category === category,
  );
}

function modelConfig(options: readonly SessionConfigOption[] | null | undefined) {
  return selectConfig(options, 'model');
}

function thoughtLevelConfig(options: readonly SessionConfigOption[] | null | undefined) {
  return selectConfig(options, 'thought_level');
}

function flattenSelectOptions(config: SelectConfig) {
  return config.options.flatMap((option) => ('options' in option ? option.options : [option]));
}

function advertisedReasoningEfforts(options: readonly SessionConfigOption[] | null | undefined) {
  const thought = thoughtLevelConfig(options);
  if (!thought) return undefined;
  const efforts = flattenSelectOptions(thought)
    .map(({ value }) => value)
    .filter((value) => modelSelectionSchema.shape.reasoningEffort.safeParse(value).success);
  if (!efforts.length) return undefined;
  return {
    reasoningEfforts: efforts,
    ...(efforts.includes(thought.currentValue)
      ? { defaultReasoningEffort: thought.currentValue }
      : {}),
  };
}

function defaultSelectionFromOptions(
  options: readonly SessionConfigOption[] | null | undefined,
): ModelSelection | undefined {
  const model = modelConfig(options);
  if (!model || !modelSelectionSchema.shape.id.safeParse(model.currentValue).success)
    return undefined;
  const thought = thoughtLevelConfig(options);
  const reasoningEffort =
    thought && modelSelectionSchema.shape.reasoningEffort.safeParse(thought.currentValue).success
      ? thought.currentValue
      : undefined;
  return {
    id: model.currentValue,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export class AcpDriver implements DriverPort {
  readonly capabilities = {
    tools: true,
    systemPrompt: true,
    sessionCwd: true,
    resume: true,
    events: true,
    models: true,
    modelSelection: true,
  };
  // A null entry reserves the ID until native setup or its cleanup has finished.
  private readonly sessions = new Map<string, NativeSession | null>();
  private readonly pendingPrompts = new Set<string>();
  private readonly timeoutMs: number;
  private native?: AcpProcess;
  private modelDiscovery: Promise<readonly HarnessModel[]> | undefined;
  private readonly processes = new Set<AcpProcess>();
  private disposed = false;

  constructor(
    readonly name: string,
    protected readonly options: AcpDriverOptions,
    private readonly agentName: string,
    private readonly launchArgs: readonly string[] = ['acp'],
  ) {
    this.timeoutMs = options.timeoutMs ?? 15_000;
    if (!isAbsolute(options.cwd)) throw new Error('ACP requires an absolute working directory');
    if (
      !Number.isSafeInteger(this.timeoutMs) ||
      this.timeoutMs < 1 ||
      this.timeoutMs > 2_147_483_647
    )
      throw new Error('Invalid ACP timeout');
  }

  private deadline() {
    return { cancellationSignal: AbortSignal.timeout(this.timeoutMs), stopWaitingOnCancel: true };
  }

  private connect() {
    if (this.native && !this.native.connection.signal.aborted) return this.native;
    return (this.native = this.startProcess());
  }

  private startProcess() {
    if (this.disposed) throw new Error('Driver disposed');
    const child = spawn(
      this.options.command ?? this.name,
      [...(this.options.commandArgs ?? []), ...this.launchArgs],
      {
        cwd: this.options.cwd,
        env: this.options.env ?? process.env,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      },
    );
    const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
    const activeTurn = (id: string): AcpTurn | undefined => {
      const session = this.sessions.get(id);
      return session?.process.connection === connection ? session.turn : undefined;
    };
    const app = new ClientApp()
      .onNotification('session/update', ({ params }) => {
        activeTurn(params.sessionId)?.update(params.update);
      })
      .onRequest('session/request_permission', ({ requestId, params, signal }) => {
        const turn = activeTurn(params.sessionId);
        return turn
          ? turn.permission(requestId, params, signal)
          : { outcome: { outcome: 'cancelled' as const } };
      });
    const connection = app.connect(
      ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
    );
    child.once('error', () => connection.close());
    child.stdin.on('error', () => connection.close());
    let stopping: Promise<void> | undefined;
    const stop = () => {
      if (!stopping) {
        connection.close();
        child.kill();
        const force = setTimeout(() => child.kill('SIGKILL'), 1000);
        stopping = exited.finally(() => clearTimeout(force));
      }
      return stopping;
    };
    void connection.closed.then(stop);
    const ready = connection.agent
      .request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: 'hi-harness', version: '1' },
        },
        this.deadline(),
      )
      .then((response) => {
        if (
          response.protocolVersion !== PROTOCOL_VERSION ||
          response.agentInfo?.name !== this.agentName ||
          typeof response.agentInfo.version !== 'string' ||
          !response.agentInfo.version
        )
          throw new Error('Unexpected ACP agent or protocol version');
        native.initialized = response;
        return response;
      })
      .catch(async () => {
        await stop();
        throw new Error(this.name + ' ACP initialization failed');
      });
    const native: AcpProcess = { connection, ready, stop };
    this.processes.add(native);
    void exited.then(() => this.processes.delete(native));
    return native;
  }

  private async describeProcess(native: AcpProcess): Promise<{
    info: HarnessInfo;
    canListHistory: boolean;
  }> {
    const initialized = await native.ready.catch(() => undefined);
    const caps = initialized?.agentCapabilities;
    const available = !!initialized && !native.connection.signal.aborted;
    return {
      canListHistory: available && Boolean(caps?.sessionCapabilities?.list),
      info: {
        name: this.name,
        version: available ? initialized.agentInfo!.version : null,
        availability: available ? 'ready' : 'unavailable',
        ...(!available ? { unavailableReason: this.name + ' ACP connection unavailable' } : {}),
        capabilities: this.extendCapabilities(
          {
            ...this.capabilities,
            tools: caps?.mcpCapabilities?.http === true,
            resume: !!(caps?.sessionCapabilities?.resume || caps?.loadSession),
            interrupt: true,
            steer: false,
            nativeApprovals: 'run',
            resourceLinks: true,
            imageInput: available && Boolean(caps?.promptCapabilities?.image),
          },
          initialized,
          available,
        ),
      },
    };
  }

  protected extendCapabilities(
    capabilities: HarnessInfo['capabilities'],
    _initialized: InitializeResponse | undefined,
    _available: boolean,
  ): HarnessInfo['capabilities'] {
    return capabilities;
  }

  describe(): Promise<HarnessInfo> {
    return this.describeProcess(this.connect()).then(({ info }) => info);
  }

  async describeCapabilities(context: CapabilityContext = {}): Promise<DriverCapabilities> {
    const owner = context.nativeSessionId
      ? this.sessions.get(context.nativeSessionId)?.process
      : undefined;
    const { info, canListHistory } = await this.describeProcess(owner ?? this.connect());
    const ready =
      info.availability === 'ready'
        ? { status: 'supported' as const }
        : { status: 'unavailable' as const, reason: info.unavailableReason! };
    const unsupported = {
      status: 'unsupported' as const,
      reason: 'Not implemented by this ACP driver',
    };
    return {
      protocolVersion: 1,
      capabilities: {
        'workspace.manage': unsupported,
        'history.search': info.availability === 'ready' && !canListHistory ? unsupported : ready,
        'history.read': {
          status: 'unsupported',
          reason: 'ACP session/list exposes session summaries only, not transcript reads',
        },
        'session.create': ready,
        'session.resume':
          info.availability === 'ready' && !info.capabilities.resume ? unsupported : ready,
        'session.fork': unsupported,
        'session.instructions': { ...ready, constraints: [instructionConstraint] },
        'session.updateInstructions': { ...ready, constraints: [instructionConstraint] },
        'session.updateModel': ready,
        'turn.start': ready,
        'turn.reconcile': unsupported,
        'turn.reconcilePersisted': unsupported,
      },
      configuration: [
        { name: 'cwd', scope: 'session', schema: { type: 'string' } },
        { name: 'command', scope: 'connection', schema: { type: 'string' } },
      ],
    };
  }

  protected historySummaries(sessions: SessionInfo[]): SessionInfo[] | Promise<SessionInfo[]> {
    return sessions;
  }

  listHistorySessions(input?: HistoryQuery) {
    return this.historyPage(input);
  }

  protected async historyPage(input?: HistoryQuery, nativeId?: string) {
    const native = this.connect();
    const { agentCapabilities } = await native.ready;
    if (!agentCapabilities?.sessionCapabilities?.list)
      throw new Error('ACP session listing unavailable');
    const result = await native.connection.agent.request(
      'session/list',
      {
        ...(input?.allProjects ? {} : { cwd: this.options.cwd }),
        ...(input?.cursor ? { cursor: input.cursor } : {}),
      },
      this.deadline(),
    );
    const query = input?.query?.trim().toLowerCase();
    const selected =
      nativeId === undefined
        ? result.sessions
        : result.sessions.filter((session) => session.sessionId === nativeId);
    const sessions = await this.historySummaries(selected);
    let items = sessions.map((item) => {
      const updatedAt = item.updatedAt ? Date.parse(item.updatedAt) : Number.NaN;
      return {
        nativeSessionId: item.sessionId,
        nativeSessionVersion: item.updatedAt ?? item.sessionId,
        title: item.title?.trim() || item.sessionId,
        ...(item.cwd ? { cwd: item.cwd } : {}),
        ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
      };
    });
    if (query) {
      items = items.filter(
        (item) =>
          item.title.toLowerCase().includes(query) ||
          item.nativeSessionId.toLowerCase().includes(query) ||
          (item.cwd?.toLowerCase().includes(query) ?? false),
      );
    }
    const nextCursor = result.nextCursor || undefined;
    if (input?.limit !== undefined && !nextCursor && items.length > input.limit) {
      items = items.slice(0, input.limit);
    }
    return { items, ...(nextCursor ? { nextCursor } : {}) };
  }

  listModels(): Promise<readonly HarnessModel[]> {
    this.modelDiscovery ??= this.discoverModels().finally(() => {
      this.modelDiscovery = undefined;
    });
    return this.modelDiscovery;
  }

  private async discoverModels(): Promise<HarnessModel[]> {
    const shared = this.connect();
    const { agentCapabilities } = await shared.ready;
    // A peer without session/close needs a process whose lifetime ends with the probe.
    const native = agentCapabilities?.sessionCapabilities?.close ? shared : this.startProcess();
    try {
      const session = await this.newSession(native, this.options.cwd);
      if (native === shared) await this.closeNativeSession(native, session.sessionId);
      const config = modelConfig(session.configOptions);
      if (!config) return [];
      const reasoning = advertisedReasoningEfforts(session.configOptions);
      const options = flattenSelectOptions(config);
      return options
        .filter(({ value }) => modelSelectionSchema.shape.id.safeParse(value).success)
        .map(({ value, name, description }) => ({
          id: value,
          name,
          ...(description ? { description } : {}),
          ...(reasoning ?? {}),
          isDefault: value === config.currentValue,
          source: 'native',
        }));
    } finally {
      if (native !== shared) await native.stop();
    }
  }

  private async mountTools(native: AcpProcess, snapshot: Snapshot) {
    if (!snapshot.tools?.length) return;
    if (!(await native.ready).agentCapabilities?.mcpCapabilities?.http)
      throw new Error('ACP peer does not support HTTP MCP tools');
    const tools = await serveAcpTools(snapshot.tools);
    if (native.connection.signal.aborted) {
      tools.close();
      throw new Error('ACP session disconnected');
    }
    return tools;
  }

  private async newSession(native: AcpProcess, cwd: string, tools?: NativeSession['tools']) {
    await native.ready;
    const result = await native.connection.agent.request<NewSessionResponse, NewSessionRequest>(
      'session/new',
      { cwd, mcpServers: tools ? [tools.descriptor] : [] },
      this.deadline(),
    );
    if (
      typeof result.sessionId !== 'string' ||
      !result.sessionId ||
      this.sessions.has(result.sessionId) ||
      this.pendingPrompts.has(result.sessionId)
    )
      throw new Error('Invalid ACP session identity');
    return result;
  }

  private reserveSession(id: string) {
    if (this.sessions.has(id)) throw new Error('ACP session already open');
    this.sessions.set(id, null);
  }

  private async setConfigOption(
    native: AcpProcess,
    id: string,
    config: SelectConfig,
    value: string,
  ) {
    const result = await native.connection.agent.request(
      'session/set_config_option',
      { sessionId: id, configId: config.id, value },
      this.deadline(),
    );
    return result.configOptions;
  }

  private async applyModelSelection(
    native: AcpProcess,
    id: string,
    currentOptions: readonly SessionConfigOption[] | null | undefined,
    model: ModelSelection,
    onChange?: () => void,
  ) {
    if (model.provider) throw new Error('ACP session model selection unavailable');
    let options = currentOptions ?? undefined;
    const config = modelConfig(options);
    if (!config) throw new Error('ACP session model selection unavailable');
    if (config.currentValue !== model.id) {
      onChange?.();
      options = await this.setConfigOption(native, id, config, model.id);
      if (modelConfig(options)?.currentValue !== model.id)
        throw new Error('ACP session model selection unconfirmed');
    }
    if (model.reasoningEffort) {
      const thought = thoughtLevelConfig(options);
      if (!thought) throw new Error('ACP session reasoning effort unavailable');
      if (thought.currentValue !== model.reasoningEffort) {
        onChange?.();
        options = await this.setConfigOption(native, id, thought, model.reasoningEffort);
        if (thoughtLevelConfig(options)?.currentValue !== model.reasoningEffort)
          throw new Error('ACP session reasoning effort unconfirmed');
        if (modelConfig(options)?.currentValue !== model.id)
          throw new Error('ACP session model selection unconfirmed');
      }
    }
    return options;
  }

  private async restoreModelSelection(id: string, session: NativeSession) {
    const previousModel = modelConfig(session.configOptions);
    const previousEffort = thoughtLevelConfig(session.configOptions);
    if (!previousModel) throw new Error('Previous ACP session model selection unavailable');
    // Always ask the peer to confirm the old model because an earlier request may have applied.
    let options = await this.setConfigOption(
      session.process,
      id,
      previousModel,
      previousModel.currentValue,
    );
    if (modelConfig(options)?.currentValue !== previousModel.currentValue)
      throw new Error('ACP session model rollback unconfirmed');
    const thought = thoughtLevelConfig(options);
    if (previousEffort && thought && thought.currentValue !== previousEffort.currentValue)
      options = await this.setConfigOption(
        session.process,
        id,
        thought,
        previousEffort.currentValue,
      );
    if (
      modelConfig(options)?.currentValue !== previousModel.currentValue ||
      (previousEffort && thoughtLevelConfig(options)?.currentValue !== previousEffort.currentValue)
    )
      throw new Error('ACP session configuration rollback unconfirmed');
    session.configOptions = options;
    delete session.modelSelectionUnconfirmed;
  }

  private async bindSession(
    native: AcpProcess,
    id: string,
    snapshot: Snapshot,
    options: readonly SessionConfigOption[] | null | undefined,
    tools?: NativeSession['tools'],
  ) {
    const defaultSelection = defaultSelectionFromOptions(options);
    const session: NativeSession = {
      process: native,
      instructions: snapshot.systemPrompt,
      ...(tools ? { tools } : {}),
      ...(options ? { configOptions: options } : {}),
      ...(defaultSelection ? { defaultSelection } : {}),
    };
    try {
      if (snapshot.model) await this.updateModelSelection(id, session, snapshot.model);
    } catch (error) {
      try {
        await this.closeNativeSession(native, id);
      } catch (closeError) {
        throw new AggregateError(
          [error, closeError],
          'ACP model selection and session close failed',
        );
      } finally {
        this.sessions.delete(id);
      }
      throw error;
    }
    if (tools) {
      const signal = native.connection.signal;
      if (signal.aborted) {
        this.sessions.delete(id);
        throw new Error('ACP session disconnected');
      }
      signal.addEventListener('abort', tools.close, { once: true });
    }
    this.sessions.set(id, session);
  }

  async create(snapshot: Snapshot): Promise<string> {
    const native = this.connect();
    const tools = await this.mountTools(native, snapshot);
    try {
      const result = await this.newSession(native, snapshot.cwd ?? this.options.cwd, tools);
      this.reserveSession(result.sessionId);
      await this.bindSession(native, result.sessionId, snapshot, result.configOptions, tools);
      return result.sessionId;
    } catch (error) {
      tools?.close();
      throw error;
    }
  }

  async resume(id: string, snapshot: Snapshot) {
    const native = this.connect();
    const { agentCapabilities } = await native.ready;
    this.requireSettledPrompt(id);
    const method = agentCapabilities?.sessionCapabilities?.resume
      ? 'session/resume'
      : agentCapabilities?.loadSession
        ? 'session/load'
        : undefined;
    if (!method) throw new Error('ACP session resumption unavailable');
    this.reserveSession(id);
    let tools: NativeSession['tools'];
    try {
      tools = await this.mountTools(native, snapshot);
      const result = await native.connection.agent.request<LoadSessionResponse, LoadSessionRequest>(
        method,
        {
          sessionId: id,
          cwd: snapshot.cwd ?? this.options.cwd,
          mcpServers: tools ? [tools.descriptor] : [],
        },
        this.deadline(),
      );
      await this.bindSession(native, id, snapshot, result?.configOptions, tools);
    } catch (error) {
      tools?.close();
      this.sessions.delete(id);
      throw error;
    }
  }

  private session(id: string) {
    const session = this.sessions.get(id);
    if (!session) throw new Error('ACP session not open');
    return session;
  }

  private requireSettledPrompt(id: string) {
    if (this.pendingPrompts.has(id)) throw new Error('ACP session has a pending prompt');
  }

  async prepareRun(id: string) {
    this.requireSettledPrompt(id);
    const session = this.session(id);
    if (session.process.connection.signal.aborted) throw new Error('ACP session disconnected');
    if (session.modelSelectionUnconfirmed) await this.restoreModelSelection(id, session);
  }

  async setSystemPrompt(id: string, instructions: string) {
    this.session(id).instructions = instructions;
  }

  async setModel(id: string, model?: ModelSelection) {
    this.requireSettledPrompt(id);
    const session = this.session(id);
    if (session.turn || session.process.connection.signal.aborted)
      throw new Error('ACP session unavailable');
    if (session.modelSelectionUnconfirmed) await this.restoreModelSelection(id, session);
    const target = model ?? session.defaultSelection;
    if (target) await this.updateModelSelection(id, session, target);
  }

  private async updateModelSelection(id: string, session: NativeSession, target: ModelSelection) {
    let attempted = false;
    try {
      const confirmed = await this.applyModelSelection(
        session.process,
        id,
        session.configOptions,
        target,
        () => {
          attempted = true;
        },
      );
      if (confirmed) session.configOptions = confirmed;
    } catch (error) {
      if (attempted) {
        session.modelSelectionUnconfirmed = true;
        try {
          await this.restoreModelSelection(id, session);
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            'ACP session configuration rollback failed',
          );
        }
      }
      throw error;
    }
  }

  async interrupt(id: string, runId: string) {
    const session = this.session(id);
    const turn = session.turn;
    if (!turn || turn.id !== runId) throw new Error('ACP turn not active');
    session.tools?.setTurn();
    await turn.cancel();
  }

  async run(
    id: string,
    input: string,
    callTool: Parameters<DriverPort['run']>[2],
    signal?: AbortSignal,
    execution?: DriverExecution,
    inputBlocks?: readonly PromptInputBlock[],
  ): Promise<RunResult> {
    const session = this.session(id);
    const { connection } = session.process;
    this.requireSettledPrompt(id);
    if (session.turn || connection.signal.aborted) throw new Error('ACP session unavailable');
    if (session.modelSelectionUnconfirmed) throw new Error('ACP session configuration unconfirmed');
    signal?.throwIfAborted();
    const turn = new AcpTurn(connection, id, this.timeoutMs, execution);
    if (
      inputBlocks?.some((block) => block.type === 'image') &&
      !session.process.initialized?.agentCapabilities?.promptCapabilities?.image
    ) {
      return {
        nativeId: turn.id,
        text: '',
        status: 'failed',
        failureReason: 'image_input_unsupported',
      };
    }
    const contentBlocks: ContentBlock[] = inputBlocks?.length
      ? inputBlocks.map((block): ContentBlock => {
          if (block.type === 'text') return { type: 'text', text: block.text };
          if (block.type === 'resource_link')
            return {
              type: 'resource_link',
              uri: block.uri,
              name: block.name,
              ...(block.mimeType ? { mimeType: block.mimeType } : {}),
              ...(block.title ? { title: block.title } : {}),
            };
          return {
            type: 'image',
            data: block.data,
            mimeType: block.mimeType,
            ...(block.uri ? { uri: block.uri } : {}),
          };
        })
      : [{ type: 'text', text: input }];
    session.turn = turn;
    session.tools?.setTurn(callTool);
    const abort = () => {
      session.tools?.setTurn();
      void turn.cancel().catch(() => turn.observation.abort());
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const observationEnded = new Promise<void>((resolve) => {
        turn.observation.signal.onabort = () => resolve();
      });
      // ACP updates identify only the session. Reserve it until the peer actually replies.
      const result = connection.agent
        .request(
          'session/prompt',
          {
            sessionId: id,
            prompt: [
              ...(session.instructions
                ? [
                    {
                      type: 'text' as const,
                      text: 'Runtime instructions:\n' + session.instructions + '\n\n',
                    },
                  ]
                : []),
              ...contentBlocks,
            ],
          },
          { cancellationSignal: turn.observation.signal },
        )
        .finally(() => this.pendingPrompts.delete(id));
      this.pendingPrompts.add(id);
      execution?.admitted(turn.id);
      const response = await Promise.race([result, observationEnded]);
      if (!response)
        return {
          nativeId: turn.id,
          text: turn.output.join(''),
          status: 'unknown',
          failureReason: 'runtime_timeout',
        };
      const { stopReason } = response;
      const text = turn.output.join('');
      if (stopReason === 'cancelled') return { nativeId: turn.id, text, status: 'cancelled' };
      execution?.started(turn.id);
      if (stopReason === 'end_turn') return { nativeId: turn.id, text, status: 'completed' };
      return { nativeId: turn.id, text, status: 'failed', failureReason: 'runtime_rejected' };
    } catch (error) {
      const text = turn.output.join('');
      if (error instanceof RequestError && error.code === -32800)
        return { nativeId: turn.id, text, status: 'cancelled' };
      if (error instanceof RequestError && error.code === -32000)
        return {
          nativeId: turn.id,
          text,
          status: 'failed',
          failureReason: 'model_authorization_failed',
        };
      // No durable ACP turn receipt. A disconnected/rejected prompt may already have run.
      return {
        nativeId: turn.id,
        text,
        status: 'unknown',
        failureReason: connection.signal.aborted ? 'runtime_connection_lost' : 'runtime_failed',
      };
    } finally {
      signal?.removeEventListener('abort', abort);
      turn.observation.signal.onabort = null;
      session.tools?.setTurn();
      turn.finish();
      delete session.turn;
    }
  }

  private async closeNativeSession(native: AcpProcess, id: string) {
    const caps = (await native.ready).agentCapabilities;
    if (caps?.sessionCapabilities?.close && !native.connection.signal.aborted) {
      await native.connection.agent.request('session/close', { sessionId: id }, this.deadline());
    }
  }

  async close(id: string) {
    const session = this.session(id);
    session.tools?.setTurn();
    await this.closeNativeSession(session.process, id);
    if (session.tools) {
      session.process.connection.signal.removeEventListener('abort', session.tools.close);
      session.tools.close();
    }
    this.sessions.delete(id);
  }

  async dispose() {
    this.disposed = true;
    await Promise.all([...this.processes].map((native) => native.stop()));
    this.sessions.clear();
  }
}
