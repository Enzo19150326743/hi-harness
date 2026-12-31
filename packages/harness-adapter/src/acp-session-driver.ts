import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { isAbsolute } from 'node:path';
import type {
  ApprovalDecision,
  CapabilityContext,
  CapabilityDescriptor,
  ControlReceipt,
  DriverCapabilities,
  DriverExecution,
  DriverPort,
  HarnessInfo,
  HarnessModel,
  Json,
  ModelSelection,
  RunFailureReason,
  RunResult,
  ShellEnvironment,
  Snapshot,
  SteerOptions,
  TokenUsage,
} from './api.js';
import { optional, toolFailureText, traceText } from './extension.js';

export class AcpTransportError extends Error {
  constructor(
    readonly reason: 'runtime_timeout' | 'runtime_connection_lost',
    message: string = reason,
  ) {
    super(message);
  }
}

export class AcpRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentInfo?: { name?: string; version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    mcpCapabilities?: { http?: boolean; sse?: boolean };
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
    sessionCapabilities?: Record<string, unknown>;
    _meta?: {
      antigravity?: { systemPrompt?: { append?: boolean }; steer?: boolean };
      [key: string]: unknown;
    };
  };
}

interface AcpPromptResult {
  stopReason?: string;
  usage?: unknown;
  usageMetadata?: unknown;
  _meta?: { quota?: unknown; usage?: unknown; usageMetadata?: unknown };
}

type SteerStatus = 'pending' | 'accepted' | 'rejected' | 'unknown';

interface ActivePrompt {
  readonly promise: Promise<AcpPromptResult>;
  settled: boolean;
  result?: AcpPromptResult;
  failure?: { error: unknown };
  inputId?: string;
  attemptId?: string;
  steerStatus?: SteerStatus;
  nextSteer?: ActivePrompt;
  onPeerActivity?: () => void;
  resolution?: Promise<void>;
  cleanup?: () => void;
}

type PromptInputBlocks = Parameters<DriverPort['run']>[5];

function buildAcpPromptBlocks(
  input: string,
  inputBlocks?: PromptInputBlocks,
  pendingSystemPrompt?: string,
): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  if (pendingSystemPrompt) {
    blocks.push({ type: 'text', text: `[System Instructions]\n${pendingSystemPrompt}` });
  }
  if (!inputBlocks?.length) {
    blocks.push({ type: 'text', text: input });
    return blocks;
  }
  for (const block of inputBlocks) {
    if (block.type === 'text') {
      blocks.push({ type: 'text', text: block.text });
    } else if (block.type === 'resource_link') {
      blocks.push({
        type: 'resource_link',
        uri: block.uri,
        name: block.name,
        ...(block.mimeType ? { mimeType: block.mimeType } : {}),
        ...(block.title ? { title: block.title } : {}),
      });
    } else {
      blocks.push({
        type: 'image',
        data: block.data,
        mimeType: block.mimeType,
        ...(block.uri ? { uri: block.uri } : {}),
      });
    }
  }
  return blocks;
}

function trackPrompt(
  client: AcpConnection,
  sessionId: string,
  prompt: string | Record<string, unknown>[],
): ActivePrompt {
  const blocks = typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : prompt;
  // Return the original promise chain so response handlers run in wire order before subsequent updates.
  const promise = client.request<AcpPromptResult>('session/prompt', {
    sessionId,
    prompt: blocks,
  });
  const tracked: ActivePrompt = { promise, settled: false };
  void promise.then(
    (result) => {
      tracked.settled = true;
      tracked.result = result;
    },
    (error: unknown) => {
      tracked.settled = true;
      tracked.failure = { error };
    },
  );
  return tracked;
}

function mapSteerRejectionReason(error: AcpRpcError): string {
  if (error.code === -32601) return 'steer_unsupported';
  if (/waiting for a permission or question answer/i.test(error.message)) {
    return 'approval_pending';
  }
  if (/being cancelled/i.test(error.message)) {
    return 'run_not_active';
  }
  return 'steer_rejected';
}

function isDefinitePreExecutionSteerRejection(error: AcpRpcError): boolean {
  return (
    error.code === -32601 ||
    (error.code === -32603 && /^can't add this prompt to session\b/i.test(error.message))
  );
}

export interface AcpModelInfo {
  modelId: string;
  name?: string;
  description?: string;
  _meta?: Record<string, unknown>;
}

export interface AcpModeInfo {
  id: string;
  name?: string;
  description?: string;
}

export interface AcpConfigOptionValue {
  value: string;
  name?: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: (AcpConfigOptionValue | { group?: string; options: AcpConfigOptionValue[] })[];
}

export interface AcpSessionResult {
  sessionId: string;
  models?: {
    availableModels?: AcpModelInfo[];
    currentModelId?: string;
  };
  modes?: {
    availableModes?: AcpModeInfo[];
    currentModeId?: string;
  };
  configOptions?: AcpConfigOption[];
}

export interface AcpStartOptions {
  /** Available when opening a transport for a specific saved session. */
  resumeId?: string;
  managedWorkspace?: true;
  signal?: AbortSignal;
  command: string;
  args: readonly string[];
  cwd: string;
  env?: Readonly<Record<string, string | undefined>>;
  handshakeTimeoutMs?: number;
}

const maxFrameBytes = 16 * 1024 * 1024;
const disconnectGraceMs = 500;
const maxMcpBodyBytes = 2 * 1024 * 1024;
const MCP_SERVER_NAME = 'hh';

function sanitizedEnv(
  source: Readonly<Record<string, string | undefined>> | undefined,
): NodeJS.ProcessEnv {
  const input = source ?? process.env;
  const output: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) output[key] = value;
  }
  return output;
}

export function asAcpRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Transport operations used by the session driver. */
export type AcpConnection = Pick<
  AcpClient,
  'alive' | 'request' | 'notify' | 'stop' | 'onPromptResult' | 'onNotification' | 'onServerRequest'
>;

/** Stdio JSON-RPC 2.0 client shared by native ACP CLI drivers. */
export class AcpClient {
  private nextId = 1;
  private readonly pending = new Map<
    string | number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private readonly process: ChildProcessWithoutNullStreams;
  private closedPromise: Promise<void>;
  private buffer = Buffer.alloc(0);
  private stopped = false;
  onPromptResult?: (result: AcpPromptResult) => void;
  onNotification?: (method: string, params: unknown) => void;
  onServerRequest?: (method: string, params: unknown) => Promise<unknown>;

  private constructor(child: ChildProcessWithoutNullStreams) {
    this.process = child;
    this.closedPromise = once(child, 'close').then(
      () => undefined,
      () => undefined,
    );
    // Settle pending requests immediately, but let the peer drain stdin and finish cleanup.
    const disconnected = () =>
      void this.shutdown('runtime_connection_lost', disconnectGraceMs).catch(() => {});
    child.stdin.on('error', disconnected);
    child.stdout.once('end', disconnected);
    child.stdout.on('error', disconnected);
    child.stdout.on('data', (chunk: Buffer) => this.handleStdout(chunk));
    child.stderr.resume();
    child.on('error', (error) => this.failAll(error));
    child.on('close', () => {
      if (!this.stopped) {
        this.failAll(new AcpTransportError('runtime_connection_lost', 'ACP process exited'));
      }
    });
  }

  get alive(): boolean {
    return (
      !this.stopped &&
      this.process.stdin.writable &&
      this.process.exitCode === null &&
      this.process.signalCode === null &&
      !this.process.killed
    );
  }

  /** Keep per-process resources alive until the peer exits, including unexpected exits. */
  disposeOnClose(cleanup: () => Promise<void>): void {
    this.closedPromise = this.closedPromise.finally(cleanup);
    // An unexpected exit may precede stop(), which awaits and reports cleanup failures.
    void this.closedPromise.catch(() => {});
  }

  static async start(options: AcpStartOptions): Promise<{
    client: AcpClient;
    info: AcpInitializeResult;
  }> {
    options.signal?.throwIfAborted();
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: sanitizedEnv(options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const client = new AcpClient(child);
    const { signal } = options;
    if (signal) {
      const abort = () => void client.stop().catch(() => {});
      signal.addEventListener('abort', abort, { once: true });
      client.disposeOnClose(async () => signal.removeEventListener('abort', abort));
    }
    try {
      const info = await client.request<AcpInitializeResult>(
        'initialize',
        { protocolVersion: 1, clientCapabilities: {} },
        options.handshakeTimeoutMs ?? 30_000,
      );
      return { client, info };
    } catch (error) {
      await client.stop().catch(() => {});
      throw error;
    }
  }

  private handleStdout(chunk: Buffer): void {
    if (this.stopped) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > maxFrameBytes) {
      this.failAll(new AcpTransportError('runtime_connection_lost', 'ACP frame exceeded limit'));
      void this.stop().catch(() => {});
      return;
    }
    while (true) {
      const newline = this.buffer.indexOf(0x0a);
      if (newline === -1) break;
      const line = this.buffer.subarray(0, newline).toString('utf8').trim();
      this.buffer = this.buffer.subarray(newline + 1);
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      void this.dispatchMessage(parsed as Record<string, unknown>);
    }
  }

  private async dispatchMessage(msg: Record<string, unknown>): Promise<void> {
    if (typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null) {
      const rpcId = msg.id as string | number;
      try {
        if (!this.onServerRequest) {
          throw new AcpRpcError(-32601, `Unhandled ACP server request: ${msg.method}`);
        }
        const result = await this.onServerRequest(msg.method, msg.params);
        this.write({ jsonrpc: '2.0', id: rpcId, result: result ?? null });
      } catch (error) {
        this.write({
          jsonrpc: '2.0',
          id: rpcId,
          error: {
            code: error instanceof AcpRpcError ? error.code : -32000,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
      return;
    }
    if (typeof msg.method === 'string') {
      this.onNotification?.(msg.method, msg.params);
      return;
    }
    if (msg.id !== undefined && msg.id !== null) {
      const entry = this.pending.get(msg.id as string | number);
      if (!entry) return;
      this.pending.delete(msg.id as string | number);
      if (msg.error && typeof msg.error === 'object') {
        const err = msg.error as Record<string, unknown>;
        const code = typeof err.code === 'number' ? err.code : -32000;
        const message = typeof err.message === 'string' ? err.message : 'ACP request failed';
        entry.reject(new AcpRpcError(code, message, err.data));
        return;
      }
      entry.resolve(msg.result);
    }
  }

  private failAll(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      entry.reject(error);
    }
  }

  private write(payload: Record<string, unknown>): void {
    if (!this.alive) return;
    this.process.stdin.write(JSON.stringify(payload) + '\n');
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.alive) {
      return Promise.reject(new AcpTransportError('runtime_connection_lost', 'ACP client closed'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(new AcpTransportError('runtime_timeout', `ACP request timed out: ${method}`));
        }, timeoutMs);
      }
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          // The next notification can arrive in this same stdout read, before promise handlers run.
          if (method === 'session/prompt') this.onPromptResult?.(value as AcpPromptResult);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  stop(
    reason: 'runtime_timeout' | 'runtime_connection_lost' = 'runtime_connection_lost',
  ): Promise<void> {
    return this.shutdown(reason, 0);
  }

  private async shutdown(reason: AcpTransportError['reason'], graceMs: number): Promise<void> {
    if (this.stopped) return this.closedPromise;
    this.stopped = true;
    this.buffer = Buffer.alloc(0);
    this.failAll(new AcpTransportError(reason));
    try {
      this.process.stdin.end();
    } catch {}
    const signal = (name: NodeJS.Signals) => {
      if (this.process.exitCode !== null || this.process.signalCode !== null) return;
      try {
        this.process.kill(name);
      } catch {}
    };
    let terminate: ReturnType<typeof setTimeout> | undefined;
    if (graceMs) terminate = setTimeout(() => signal('SIGTERM'), graceMs);
    else signal('SIGTERM');
    const force = setTimeout(() => signal('SIGKILL'), graceMs + 2_000);
    try {
      await this.closedPromise;
    } finally {
      clearTimeout(terminate);
      clearTimeout(force);
    }
    return this.closedPromise;
  }
}

type ToolDeclaration = Omit<Snapshot['tools'][number], 'execute'>;
type ToolInvoker = Parameters<DriverPort['run']>[2];

export interface AcpMcpBridgeOptions {
  serverName?: string;
  callIdPrefix?: string;
  transformInputSchema?: (schema: Record<string, unknown>) => Record<string, unknown>;
}

/** Authenticated loopback HTTP MCP server exposing mounted SDK tools to JSON-RPC ACP peers. */
export class AcpMcpHttpBridge {
  readonly token: string;
  url = '';
  private tools: readonly ToolDeclaration[];
  private activeInvoke: ToolInvoker | undefined;
  private callSequence = 0;
  private disposed = false;
  private readonly server: Server;
  private readonly options: AcpMcpBridgeOptions;

  private constructor(tools: readonly ToolDeclaration[], options: AcpMcpBridgeOptions = {}) {
    this.tools = tools;
    this.options = options;
    this.token = randomBytes(24).toString('hex');
    this.server = createServer(async (req, res) => {
      const provided = Buffer.from(req.headers.authorization ?? '');
      const expected = Buffer.from('Bearer ' + this.token);
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      if (req.method !== 'POST' || new URL(req.url ?? '', 'http://127.0.0.1').pathname !== '/mcp') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
        return;
      }

      try {
        if (this.disposed) throw new Error('MCP bridge disposed');
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxMcpBodyBytes) throw new Error('MCP request too large');
          chunks.push(Buffer.from(chunk));
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          id?: string | number | null;
          method?: string;
          params?: Record<string, unknown>;
        };
        const result = await this.handleRpc(payload);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: payload.id ?? null,
            result,
          }),
        );
      } catch (error) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32000,
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
      }
    });
  }

  static async start(
    tools: readonly ToolDeclaration[],
    options: AcpMcpBridgeOptions = {},
  ): Promise<AcpMcpHttpBridge> {
    const bridge = new AcpMcpHttpBridge(tools, options);
    await new Promise<void>((resolve, reject) => {
      bridge.server.once('error', reject);
      bridge.server.listen(0, '127.0.0.1', () => {
        bridge.server.off('error', reject);
        const address = bridge.server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Failed to bind MCP bridge'));
          return;
        }
        bridge.url = `http://127.0.0.1:${address.port}/mcp`;
        resolve();
      });
    });
    return bridge;
  }

  updateTools(tools: readonly ToolDeclaration[]): void {
    this.tools = tools;
  }

  activate(invoke: ToolInvoker): void {
    this.activeInvoke = invoke;
  }

  deactivate(): void {
    this.activeInvoke = undefined;
  }

  private async handleRpc(payload: {
    method?: string;
    params?: Record<string, unknown>;
  }): Promise<unknown> {
    switch (payload.method) {
      case 'initialize':
        return {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: this.options.serverName ?? 'hi-harness-acp', version: '1.0.0' },
        };
      case 'server/discover':
      case 'notifications/initialized':
        return {};
      case 'tools/list':
        return {
          tools: this.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: this.options.transformInputSchema
              ? this.options.transformInputSchema(tool.inputSchema)
              : { ...tool.inputSchema, type: 'object' },
          })),
        };
      case 'tools/call': {
        const name = payload.params?.name;
        const args = (payload.params?.arguments ?? {}) as Json;
        if (typeof name !== 'string' || !this.tools.some((tool) => tool.name === name)) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Tool not available for session: ${String(name)}` }],
          };
        }
        const invoke = this.activeInvoke;
        if (!invoke) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'No active turn for tool invocation' }],
          };
        }
        const meta = payload.params?._meta as Record<string, unknown> | undefined;
        const prefix = this.options.callIdPrefix ?? 'acp-mcp-';
        const rawCallId =
          typeof meta?.progressToken === 'string' && meta.progressToken
            ? meta.progressToken
            : `${prefix}${++this.callSequence}`;
        try {
          const value = await invoke(name, args, rawCallId);
          return { content: [{ type: 'text', text: JSON.stringify(value) }] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: toolFailureText(error) }] };
        }
      }
      default:
        return {};
    }
  }

  async close(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.activeInvoke = undefined;
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }
}

export interface AcpSessionDriverOptions {
  cwd: string;
  command?: string;
  commandArgs?: readonly string[];
  model?: string;
  env?: Readonly<Record<string, string | undefined>>;
  shellEnvironment?: ShellEnvironment;
  timeoutMs?: number;
}

export interface AcpManagedSession {
  client: AcpConnection;
  bridge?: AcpMcpHttpBridge;
  snapshot: Snapshot;
  version: string;
  capabilities?: AcpInitializeResult['agentCapabilities'];
  availableModes?: readonly AcpModeInfo[];
  activeModelId?: string;
  initialModelId?: string;
  resolvedModelId?: string;
  resolvedSelectionKey?: string;
  nativeModels?: readonly AcpModelInfo[];
  modelConfigId?: string;
  activePermission?: Snapshot['permission'];
  activeSystemPrompt: string;
  pendingSystemPrompt?: string;
  quarantined?: 'model' | 'cancelled' | 'timeout';
  allowedKinds: Set<'command' | 'file-change' | 'tool'>;
  run?: {
    id: string;
    cancelled: boolean;
    finished: boolean;
    approvals: Set<string>;
    callTool: Parameters<DriverPort['run']>[2];
    execution?: DriverExecution;
    currentPrompt?: ActivePrompt;
    pendingSteer?: ActivePrompt;
    steering?: Promise<ControlReceipt>;
    activity(): void;
    childActivity(): void;
    notifyPeerActivity(): void;
    requestAbort(): void;
  };
}

export function findAcpModelConfig(result: AcpSessionResult): AcpConfigOption | undefined {
  return Array.isArray(result.configOptions)
    ? result.configOptions.find((option) => option.category === 'model' || option.id === 'model')
    : undefined;
}

export function extractAcpModels(
  result: AcpSessionResult,
  providerFor?: (item: AcpModelInfo) => string | undefined,
): HarnessModel[] {
  const models = result.models?.availableModels;
  if (Array.isArray(models) && models.length) {
    const defaultId = result.models?.currentModelId;
    return models
      .filter((item) => typeof item.modelId === 'string' && item.modelId)
      .map((item) => {
        const provider = providerFor?.(item);
        return {
          id: item.modelId,
          name: item.name || item.modelId,
          source: 'native' as const,
          ...(provider ? { provider } : {}),
          ...(item.description ? { description: item.description } : {}),
          ...(item.modelId === defaultId ? { isDefault: true } : {}),
        };
      });
  }
  const config = findAcpModelConfig(result);
  if (!config || !Array.isArray(config.options)) return [];
  const entries = config.options.flatMap((entry) =>
    'options' in entry && Array.isArray(entry.options) ? entry.options : [entry],
  );
  return entries
    .filter(
      (item): item is { value: string; name?: string; description?: string } =>
        'value' in item && typeof item.value === 'string' && item.value.length > 0,
    )
    .map((item) => ({
      id: item.value,
      name: item.name || item.value,
      source: 'native' as const,
      ...(item.description ? { description: item.description } : {}),
      ...(item.value === config.currentValue ? { isDefault: true } : {}),
    }));
}

export function mapAcpUsage(raw: unknown): TokenUsage | undefined {
  const root = asAcpRecord(raw);
  if (!root) return undefined;
  const obj =
    asAcpRecord(root.tokenUsage) ??
    asAcpRecord(root.usageMetadata) ??
    asAcpRecord(root.usage) ??
    root;
  const num = (key: string) =>
    typeof obj[key] === 'number' && Number.isFinite(obj[key]) ? Math.max(0, obj[key] as number) : 0;
  const inputTokens = num('inputTokens') || num('promptTokenCount');
  const cachedInputTokens =
    num('cachedReadTokens') + num('cachedInputTokens') + num('cachedContentTokenCount');
  const outputTokens = num('outputTokens') || num('candidatesTokenCount');
  const reasoningOutputTokens =
    num('thoughtTokens') + num('reasoningOutputTokens') + num('thoughtsTokenCount');
  const totalTokens = num('totalTokens') || num('totalTokenCount') || inputTokens + outputTokens;
  if (!totalTokens && !inputTokens && !outputTokens) return undefined;
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    totalTokens,
  };
}

function modelSelectionKey(selection: ModelSelection | undefined): string {
  return selection ? `${selection.provider ?? ''}\u0000${selection.id}` : '';
}

function mapApprovalKind(kind: unknown): 'command' | 'file-change' | 'tool' {
  if (kind === 'execute') return 'command';
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'file-change';
  return 'tool';
}

function extractToolOutput(update: Record<string, unknown>): string | undefined {
  if (typeof update.rawOutput === 'string' && update.rawOutput) return traceText(update.rawOutput);
  if (update.rawOutput !== undefined) return traceText(update.rawOutput);
  if (Array.isArray(update.content)) {
    const texts = update.content
      .map((entry) => {
        const rec = asAcpRecord(entry);
        const inner = asAcpRecord(rec?.content);
        if (typeof inner?.text === 'string') return inner.text;
        if (typeof rec?.text === 'string') return rec.text;
        return '';
      })
      .filter(Boolean);
    if (texts.length) return traceText(texts.join('\n'));
  }
  return undefined;
}

/** Shared ACP JSON-RPC + loopback HTTP MCP driver base for ACP CLIs. */
export abstract class AcpSessionDriver implements DriverPort {
  readonly capabilities = {
    tools: true,
    systemPrompt: true,
    resume: true,
    sessionCwd: true,
    sessionEnvironment: true,
    events: true,
    models: true,
    modelSelection: true,
    permission: true,
  };

  protected readonly sessions = new Map<string, AcpManagedSession>();
  protected readonly starting = new Set<Promise<unknown>>();
  protected cachedModels?: HarnessModel[];
  protected lastCapabilities?: AcpInitializeResult['agentCapabilities'];
  protected probing?: Promise<string | undefined>;
  protected modelDiscovering?: Promise<readonly HarnessModel[]>;
  protected disposed = false;

  constructor(
    readonly name: string,
    protected readonly options: AcpSessionDriverOptions,
    private readonly defaultCommand: string,
    private readonly label: string,
  ) {
    if (
      options.timeoutMs !== undefined &&
      (!Number.isSafeInteger(options.timeoutMs) ||
        options.timeoutMs < 1 ||
        options.timeoutMs > 2_147_483_647)
    )
      throw new Error(`Invalid ${this.label} timeout`);
    if (!isAbsolute(options.cwd)) throw new Error(`${this.label} cwd must be absolute`);
  }

  protected track<T>(operation: Promise<T>): Promise<T> {
    this.starting.add(operation);
    return operation.finally(() => {
      this.starting.delete(operation);
    });
  }

  protected async buildEnv(
    signal: AbortSignal | undefined,
    sessionEnv: Snapshot['env'],
    cwd: string,
  ): Promise<NodeJS.ProcessEnv> {
    const shell = this.options.shellEnvironment
      ? await this.options.shellEnvironment.prepare(
          signal ?? new AbortController().signal,
          sessionEnv,
          cwd,
        )
      : undefined;
    return {
      ...process.env,
      ...this.options.env,
      ...shell,
      ...sessionEnv,
    };
  }

  protected abstract buildStartArgs(context: { hasTools: boolean; modelId?: string }): string[];

  /** Whether `buildStartArgs` selects `modelId`, so a session that reports no model still uses it. */
  protected selectsModelAtLaunch(): boolean {
    return false;
  }

  protected mcpBridgeOptions(): AcpMcpBridgeOptions {
    return {
      serverName: `hi-harness-${this.name}`,
      callIdPrefix: `${this.name}-mcp-`,
    };
  }

  /** Stable provider connection identity for a native model, when the ACP peer exposes one. */
  protected modelProvider(_model: AcpModelInfo): string | undefined {
    return undefined;
  }

  protected matchModelSelection(model: AcpModelInfo, selection: ModelSelection): boolean {
    const provider = this.modelProvider(model);
    return (
      model.modelId === selection.id &&
      (selection.provider === undefined ||
        provider === undefined ||
        provider === selection.provider)
    );
  }

  /** Resolve a requested model selection to the peer's native model ID. */
  protected resolveNativeModelId(
    selection: ModelSelection | undefined,
    nativeModels: readonly AcpModelInfo[] | undefined,
  ): string | undefined {
    if (!selection) return undefined;
    if (selection.provider === undefined) return selection.id;
    const models = nativeModels ?? [];
    if (!models.length) throw new Error('model_provider_unavailable');
    const matches = models.filter((item) => this.matchModelSelection(item, selection));
    if (matches.length !== 1) throw new Error('model_provider_unavailable');
    return matches[0]!.modelId;
  }

  protected mapUsage(raw: unknown): TokenUsage | undefined {
    return mapAcpUsage(raw);
  }

  private extractPromptUsage(result: AcpPromptResult | undefined): TokenUsage | undefined {
    return this.mapUsage(
      result?.usage ??
        result?.usageMetadata ??
        result?._meta?.usage ??
        result?._meta?.usageMetadata ??
        result?._meta?.quota,
    );
  }

  protected isHostMcpToolCall(update: Record<string, unknown>, _tools: Snapshot['tools']): boolean {
    if (update.name === 'call_mcp_tool') {
      const args = asAcpRecord(update.args) ?? asAcpRecord(update.rawInput);
      return args?.ServerName === MCP_SERVER_NAME;
    }
    return false;
  }

  protected abstract mapPermissionMode(
    permission: Snapshot['permission'],
    availableModes?: readonly AcpModeInfo[],
  ): string;

  protected mapFailureReason(error: unknown): RunFailureReason {
    if (error instanceof AcpTransportError) return error.reason;
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AcpRpcError ? error.code : undefined;
    if (code === 401 || code === 403 || /unauth|forbidden|login|api key/i.test(message))
      return 'model_authorization_failed';
    if (code === 429 || /rate.?limit|too many requests/i.test(message)) return 'model_rate_limited';
    if (/quota|exhausted|billing|credit/i.test(message)) return 'model_quota_exhausted';
    if (/context|token.?limit|too long/i.test(message)) return 'model_context_exceeded';
    if (/timeout|timed out/i.test(message)) return 'runtime_timeout';
    return 'runtime_failed';
  }

  protected supportsNativeSystemPromptAppend(
    _capabilities: AcpInitializeResult['agentCapabilities'],
  ): boolean {
    return true;
  }

  protected supportsCurrentRunSteer(
    _version: string | undefined,
    _capabilities: AcpInitializeResult['agentCapabilities'] | undefined,
  ): boolean {
    return false;
  }

  protected buildSessionMeta(systemPrompt: string): Record<string, unknown> {
    return { [this.name]: { systemPrompt: { append: systemPrompt } } };
  }

  protected selectResumeMethod(
    _capabilities: AcpInitializeResult['agentCapabilities'],
  ): 'session/resume' | 'session/load' {
    return 'session/resume';
  }

  protected allowPromptFallbackOnMissingResume(): boolean {
    return false;
  }

  protected async resolveDiscoveredModels(
    created: AcpSessionResult,
    _env: NodeJS.ProcessEnv,
    _client: AcpConnection,
  ): Promise<{ models: HarnessModel[]; cacheable: boolean }> {
    const models = extractAcpModels(created, (item) => this.modelProvider(item));
    return { models, cacheable: models.length > 0 };
  }

  protected isExpectedAuthDiscoveryError(_error: AcpRpcError): boolean {
    return false;
  }

  /** Opt in only for peers that report a failed executor as a successful text turn. */
  protected readonly modelStartupDiagnostic?: {
    message: string;
    matches(text: string): boolean;
    isPrefix(text: string): boolean;
  };

  /** Check each completed prompt for a terminal notice that must never trigger replay. */
  protected readonly terminalFailure?: (text: string) => string | undefined;

  protected isStaleModelError(_error: unknown, _requested: string): boolean {
    return false;
  }

  protected async applySessionModel(
    client: AcpConnection,
    nativeId: string,
    modelId: string,
    modelConfigId?: string,
    preferConfigOption = false,
    timeoutMs = 15_000,
  ): Promise<void> {
    const unsupported = (error: unknown) => error instanceof AcpRpcError && error.code === -32601;
    if (!preferConfigOption || !modelConfigId) {
      try {
        await client.request('session/set_model', { sessionId: nativeId, modelId }, timeoutMs);
        return;
      } catch (error) {
        if (!unsupported(error)) throw error;
      }
    }
    if (modelConfigId) {
      try {
        await client.request(
          'session/set_config_option',
          { sessionId: nativeId, configId: modelConfigId, value: modelId },
          timeoutMs,
        );
        return;
      } catch (error) {
        if (!unsupported(error)) throw error;
      }
    }
    throw new Error('In-session model change unsupported');
  }

  protected modelSelectionProperties(): Record<string, Json> {
    return { id: { type: 'string' } };
  }

  protected async applySelection(
    client: AcpConnection,
    id: string,
    selection: ModelSelection,
    activeModelId: string | undefined,
    configId: string | undefined,
    preferConfigOption = false,
  ) {
    if (selection.id !== activeModelId)
      await this.applySessionModel(client, id, selection.id, configId, preferConfigOption);
  }

  protected async applySessionMode(
    client: AcpConnection,
    nativeId: string,
    permission: Snapshot['permission'],
    availableModes?: readonly AcpModeInfo[],
    currentModeId?: string,
  ): Promise<void> {
    const modeId = this.mapPermissionMode(permission, availableModes);
    if (modeId === currentModeId) return;
    await client.request('session/set_mode', { sessionId: nativeId, modeId }, 15_000);
  }

  protected launchClient(
    options: AcpStartOptions,
  ): Promise<{ client: AcpConnection; info: AcpInitializeResult }> {
    return AcpClient.start(options);
  }

  protected async startClient(
    cwd: string,
    sessionEnv?: Snapshot['env'],
    signal?: AbortSignal,
    startContext: {
      hasTools?: boolean;
      modelId?: string;
      managedWorkspace?: true;
      resumeId?: string;
    } = {},
  ): Promise<{ client: AcpConnection; info: AcpInitializeResult; env: NodeJS.ProcessEnv }> {
    const command = this.options.command || this.defaultCommand;
    const args = this.buildStartArgs({
      hasTools: Boolean(startContext.hasTools),
      ...(startContext.modelId ? { modelId: startContext.modelId } : {}),
    });
    const env = await this.buildEnv(signal, sessionEnv, cwd);
    const started = await this.launchClient({
      ...(startContext.resumeId ? { resumeId: startContext.resumeId } : {}),
      ...(signal ? { signal } : {}),
      command,
      args,
      cwd,
      env,
      ...(startContext.managedWorkspace && { managedWorkspace: true }),
      handshakeTimeoutMs: Math.min(this.options.timeoutMs ?? 30_000, 30_000),
    });
    return { ...started, env };
  }

  private async probe(): Promise<string | undefined> {
    try {
      const { client, info } = await this.startClient(this.options.cwd);
      this.lastCapabilities = info.agentCapabilities;
      await client.stop();
      return info.agentInfo?.version ?? '1.0.0';
    } catch {
      return undefined;
    }
  }

  async describe(): Promise<HarnessInfo> {
    const active = [...this.sessions.values()].find((s) => s.client.alive && !s.quarantined);
    const version = this.disposed
      ? undefined
      : active
        ? active.version
        : await (this.probing ??= this.probe().finally(() => {
            delete this.probing;
          }));
    const caps = active?.capabilities ?? this.lastCapabilities;
    const available = Boolean(version);
    const supportsResume = caps
      ? Boolean(caps.sessionCapabilities?.resume || caps.loadSession)
      : true;
    const supportsSteer = available && this.supportsCurrentRunSteer(version, caps);
    return {
      name: this.name,
      version: version ?? null,
      availability: available ? 'ready' : 'unavailable',
      capabilities: {
        ...this.capabilities,
        resume: supportsResume,
        interrupt: true,
        steer: supportsSteer,
        currentRunSteer: supportsSteer,
        nativeApprovals: 'run',
        resourceLinks: true,
        imageInput: available && Boolean(caps?.promptCapabilities?.image),
      },
    };
  }

  async describeCapabilities(context: CapabilityContext = {}): Promise<DriverCapabilities> {
    const info = await this.describe();
    const session = context.nativeSessionId
      ? this.sessions.get(context.nativeSessionId)
      : undefined;
    const ready: CapabilityDescriptor =
      info.availability === 'ready'
        ? { status: 'supported' }
        : { status: 'unavailable', reason: `${this.name} CLI is unavailable` };
    const resume: CapabilityDescriptor =
      info.availability !== 'ready'
        ? ready
        : info.capabilities.resume
          ? { status: 'supported' }
          : {
              status: 'unsupported',
              reason: 'Connected ACP peer does not advertise session resume',
            };
    return {
      protocolVersion: 1,
      capabilities: {
        'workspace.manage': {
          status: 'unsupported',
          reason: `${this.label} Driver does not implement native workspace management`,
        },
        'history.search': {
          status: 'unsupported',
          reason: `Native history search is not enabled on ${this.label} Driver`,
        },
        'history.read': {
          status: 'unsupported',
          reason: `Native history read is not enabled on ${this.label} Driver`,
        },
        'session.create': ready,
        'session.resume': resume,
        'session.fork': {
          status: 'unsupported',
          reason: `${this.label} Driver does not implement native session fork`,
        },
        'session.instructions': ready,
        'session.updateInstructions': ready,
        'session.updateModel': ready,
        'turn.start':
          session && !session.client.alive
            ? { status: 'unavailable', reason: 'ACP session disconnected' }
            : ready,
        'turn.reconcile': {
          status: 'unsupported',
          reason: `${this.label} ACP has no durable run reconciliation`,
        },
        'turn.reconcilePersisted': {
          status: 'unsupported',
          reason: `${this.label} ACP has no durable run reconciliation`,
        },
      },
      configuration: [
        {
          name: 'cwd',
          scope: 'session',
          schema: { type: 'string', description: 'Absolute working directory' },
        },
        {
          name: 'model',
          scope: 'session',
          schema: {
            type: 'object',
            properties: this.modelSelectionProperties(),
            required: ['id'],
            additionalProperties: false,
          },
        },
        { name: 'systemPrompt', scope: 'session', schema: { type: 'string' } },
        { name: 'permission', scope: 'session', schema: { enum: ['ask', 'auto', 'full'] } },
      ],
    };
  }

  async listModels(): Promise<readonly HarnessModel[]> {
    if (this.disposed) throw new Error('Driver disposed');
    if (this.cachedModels?.length) return this.cachedModels;
    return this.track(
      (this.modelDiscovering ??= (async () => {
        const { client, info, env } = await this.startClient(this.options.cwd);
        this.lastCapabilities = info.agentCapabilities;
        try {
          const created = await client.request<AcpSessionResult>(
            'session/new',
            { cwd: this.options.cwd, mcpServers: [] },
            30_000,
          );
          const { models, cacheable } = await this.resolveDiscoveredModels(created, env, client);
          if (cacheable && models.length) this.cachedModels = models;
          await client
            .request('session/close', { sessionId: created.sessionId }, 5_000)
            .catch(() => {});
          return models;
        } catch (error) {
          if (error instanceof AcpRpcError && this.isExpectedAuthDiscoveryError(error)) {
            return [];
          }
          throw error;
        } finally {
          await client.stop();
        }
      })().finally(() => {
        delete this.modelDiscovering;
      })),
    );
  }

  async create(snapshot: Snapshot): Promise<string> {
    return this.track(this.open(snapshot));
  }

  async resume(nativeId: string, snapshot: Snapshot): Promise<void> {
    this.mapPermissionMode(snapshot.permission);
    const existing = this.sessions.get(nativeId);
    const needsReopen =
      existing &&
      (!existing.client.alive ||
        existing.quarantined ||
        (existing.snapshot.managedWorkspace && existing.snapshot.cwd !== snapshot.cwd) ||
        existing.snapshot.managedWorkspace !== snapshot.managedWorkspace ||
        existing.activeSystemPrompt !== (snapshot.systemPrompt ?? '') ||
        (snapshot.tools.length > 0 && !existing.bridge));
    if (existing && !needsReopen) {
      if (existing.snapshot.permission !== snapshot.permission) existing.allowedKinds.clear();
      existing.snapshot = snapshot;
      existing.bridge?.updateTools(snapshot.tools);
      return;
    }
    if (existing) {
      await existing.bridge?.close().catch(() => {});
      await existing.client.stop().catch(() => {});
      this.sessions.delete(nativeId);
    }
    await this.track(this.open(snapshot, nativeId));
  }

  private async open(
    snapshot: Snapshot,
    resumeId?: string,
    replacing?: AcpManagedSession,
    replacementModel?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (this.disposed) throw new Error('Driver disposed');
    this.mapPermissionMode(snapshot.permission);
    const cwd = snapshot.cwd ?? this.options.cwd;
    const requestedSelection =
      snapshot.model ?? (this.options.model ? { id: this.options.model } : undefined);
    let targetModelId = replacementModel ?? requestedSelection?.id;
    const bridge = snapshot.tools.length
      ? await AcpMcpHttpBridge.start(snapshot.tools, this.mcpBridgeOptions())
      : undefined;
    let client: AcpConnection | undefined;
    try {
      const started = await this.startClient(cwd, snapshot.env, signal, {
        hasTools: Boolean(bridge),
        ...(resumeId ? { resumeId } : {}),
        ...(snapshot.managedWorkspace && snapshot.cwd && snapshot.purpose !== 'sidechat'
          ? { managedWorkspace: true }
          : {}),
        ...(targetModelId ? { modelId: targetModelId } : {}),
      });
      client = started.client;
      this.lastCapabilities = started.info.agentCapabilities;
      if (bridge && !started.info.agentCapabilities?.mcpCapabilities?.http) {
        throw new Error(`${this.label} ACP peer does not advertise HTTP MCP support`);
      }
      const version = started.info.agentInfo?.version ?? '1.0.0';
      const mcpServers = bridge
        ? [
            {
              type: 'http',
              name: MCP_SERVER_NAME,
              url: bridge.url,
              headers: [{ name: 'Authorization', value: 'Bearer ' + bridge.token }],
            },
          ]
        : [];
      const supportsNativeAppend = this.supportsNativeSystemPromptAppend(
        started.info.agentCapabilities,
      );
      const params: Record<string, unknown> = {
        cwd,
        mcpServers,
        ...(resumeId ? { sessionId: resumeId } : {}),
        ...(supportsNativeAppend && snapshot.systemPrompt
          ? { _meta: this.buildSessionMeta(snapshot.systemPrompt) }
          : {}),
      };
      const resumeMethod = this.selectResumeMethod(started.info.agentCapabilities);
      const result = await client.request<AcpSessionResult>(
        resumeId ? resumeMethod : 'session/new',
        params,
        30_000,
      );
      if (resumeId && result.sessionId && resumeId !== result.sessionId)
        throw new Error('ACP resume returned a different session ID');
      const nativeId = result.sessionId || resumeId;
      if (!nativeId) throw new Error(`${this.label} ACP returned no sessionId`);

      const nativeModelInfos = Array.isArray(result.models?.availableModels)
        ? result.models.availableModels.filter(
            (item) => typeof item?.modelId === 'string' && item.modelId.length > 0,
          )
        : [];
      const hasNativeModels = nativeModelInfos.length > 0;
      const modelConfig = findAcpModelConfig(result);
      const modelConfigId = modelConfig?.id;
      let activeModelId = hasNativeModels
        ? result.models?.currentModelId
        : (modelConfig?.currentValue ??
          result.models?.currentModelId ??
          (this.selectsModelAtLaunch() ? targetModelId : undefined));
      if (snapshot.model?.provider) {
        if (!hasNativeModels) throw new Error('model_provider_unavailable');
        targetModelId = this.resolveNativeModelId(snapshot.model, nativeModelInfos);
        const active = nativeModelInfos.find((item) => item.modelId === activeModelId);
        if (
          targetModelId === activeModelId &&
          (!active || this.modelProvider(active) !== snapshot.model.provider)
        )
          throw new Error('model_provider_unavailable');
      }
      const initialModelId = replacing ? replacing.initialModelId : activeModelId;
      if (targetModelId) {
        await this.applySelection(
          client,
          nativeId,
          { ...requestedSelection, id: targetModelId },
          activeModelId,
          modelConfigId,
          !hasNativeModels && Boolean(modelConfigId),
        );
        activeModelId = targetModelId;
      }

      if (this.modelStartupDiagnostic && !activeModelId?.trim()) {
        throw new Error(this.modelStartupDiagnostic.message);
      }

      const availableModes = result.modes?.availableModes;
      const activePermission = snapshot.permission ?? 'ask';
      await this.applySessionMode(
        client,
        nativeId,
        activePermission,
        availableModes,
        result.modes?.currentModeId,
      );

      if (
        replacing &&
        (nativeId !== resumeId ||
          this.sessions.get(nativeId) !== replacing ||
          replacing.run?.cancelled)
      ) {
        throw new Error('ACP session changed during recovery');
      }
      if (this.disposed || (!replacing && this.sessions.has(nativeId))) {
        await client.request('session/close', { sessionId: nativeId }, 5_000).catch(() => {});
        throw new Error(this.disposed ? 'Driver disposed' : `${this.label} session already exists`);
      }

      const session: AcpManagedSession = {
        client,
        ...(bridge ? { bridge } : {}),
        snapshot,
        version,
        capabilities: started.info.agentCapabilities,
        ...(availableModes ? { availableModes } : {}),
        ...(activeModelId ? { activeModelId } : {}),
        ...(initialModelId ? { initialModelId } : {}),
        ...(targetModelId ? { resolvedModelId: targetModelId } : {}),
        ...(requestedSelection
          ? { resolvedSelectionKey: modelSelectionKey(requestedSelection) }
          : {}),
        ...(hasNativeModels ? { nativeModels: nativeModelInfos } : {}),
        ...(modelConfigId ? { modelConfigId } : {}),
        ...(activePermission ? { activePermission } : {}),
        activeSystemPrompt: snapshot.systemPrompt ?? '',
        ...(!supportsNativeAppend && snapshot.systemPrompt
          ? { pendingSystemPrompt: snapshot.systemPrompt }
          : {}),
        allowedKinds: new Set(replacing?.allowedKinds),
      };
      if (replacing?.run) session.run = replacing.run;
      this.sessions.set(nativeId, session);
      return nativeId;
    } catch (error) {
      await bridge?.close().catch(() => {});
      await client?.stop().catch(() => {});
      throw error;
    }
  }

  async setSystemPrompt(nativeId: string, systemPrompt: string): Promise<void> {
    const session = this.sessions.get(nativeId);
    if (!session) throw new Error('Native session not found');
    if (session.run) throw new Error(`${this.label} session busy`);
    const nextSnapshot: Snapshot = { ...session.snapshot, systemPrompt };
    if (session.quarantined === 'model') {
      await this.track(this.open(nextSnapshot, nativeId, session));
      return;
    }
    if (session.quarantined) throw new Error(`${this.label} session retired after cancellation`);
    if (session.activeSystemPrompt === systemPrompt && session.client.alive) {
      session.snapshot = nextSnapshot;
      return;
    }
    if (
      session.capabilities &&
      !(session.capabilities.sessionCapabilities?.resume || session.capabilities.loadSession)
    ) {
      if (!this.allowPromptFallbackOnMissingResume()) {
        throw new Error('Connected ACP peer does not support updating instructions');
      }
      session.snapshot = nextSnapshot;
      session.activeSystemPrompt = systemPrompt;
      if (systemPrompt) session.pendingSystemPrompt = systemPrompt;
      else delete session.pendingSystemPrompt;
      return;
    }
    const allowedKinds = new Set(session.allowedKinds);
    await this.close(nativeId);
    const reopenedId = await this.track(this.open(nextSnapshot, nativeId));
    const reopened = this.sessions.get(reopenedId);
    if (reopened) {
      for (const kind of allowedKinds) reopened.allowedKinds.add(kind);
    }
  }

  protected async prepareModelRecovery(nativeId: string): Promise<void> {
    const session = this.sessions.get(nativeId);
    if (!session) throw new Error('Native session not bound');
    // The prior run is finished. Resume its configuration, never its prompt.
    if (session.quarantined === 'model' && !session.run)
      await this.track(this.open(session.snapshot, nativeId, session));
  }

  // Only a previously bound worker can be stale. open() never recurses on selection failure.
  private async replaceWorker(
    nativeId: string,
    previous: AcpManagedSession,
    target: string | undefined,
    signal?: AbortSignal,
  ): Promise<AcpManagedSession> {
    if (this.sessions.get(nativeId) !== previous)
      throw new Error('ACP session changed during recovery');
    previous.quarantined = 'model';
    delete previous.client.onPromptResult;
    delete previous.client.onNotification;
    delete previous.client.onServerRequest;
    previous.bridge?.deactivate();
    try {
      await previous.bridge?.close();
      await previous.client.stop();
      if (previous.run?.cancelled || this.sessions.get(nativeId) !== previous)
        throw new Error('ACP session changed during recovery');
      await this.track(this.open(previous.snapshot, nativeId, previous, target, signal));
      const next = this.sessions.get(nativeId);
      if (!next || next.run !== previous.run)
        throw new Error('ACP session changed during recovery');
      return next;
    } catch (error) {
      await previous.client.stop().catch(() => {});
      throw error;
    }
  }

  private async selectBoundModel(
    nativeId: string,
    session: AcpManagedSession,
    selection: ModelSelection,
    signal?: AbortSignal,
  ): Promise<AcpManagedSession> {
    const owner = session.run;
    try {
      await this.applySelection(
        session.client,
        nativeId,
        selection,
        session.activeModelId,
        session.modelConfigId,
      );
      session.activeModelId = selection.id;
      return session;
    } catch (error) {
      if (!this.isStaleModelError(error, selection.id)) throw error;
      if (session.run !== owner || session.quarantined)
        throw new Error(`${this.label} session busy`);
      try {
        return await this.replaceWorker(nativeId, session, selection.id, signal);
      } catch (cause) {
        if (cause instanceof AcpTransportError)
          throw new Error('Could not resume ACP session to select the requested model', { cause });
        throw cause;
      }
    }
  }

  async setModel(nativeId: string, model?: ModelSelection): Promise<void> {
    let session = this.sessions.get(nativeId);
    if (!session) throw new Error('Native session not found');
    if (session.run) throw new Error(`${this.label} session busy`);
    if (session.quarantined === 'model') {
      const snapshot = { ...session.snapshot };
      if (model) snapshot.model = model;
      else delete snapshot.model;
      await this.track(this.open(snapshot, nativeId, session));
      return;
    }
    if (session.quarantined) throw new Error(`${this.label} session retired after cancellation`);
    const requested = model ?? (this.options.model ? { id: this.options.model } : undefined);
    const target = requested
      ? this.resolveNativeModelId(requested, session.nativeModels)
      : session.initialModelId;
    if (!target && session.activeModelId) throw new Error('In-session model change unsupported');
    if (target) {
      session = await this.selectBoundModel(nativeId, session, { ...requested, id: target });
    }
    if (target) session.resolvedModelId = target;
    else delete session.resolvedModelId;
    session.resolvedSelectionKey = modelSelectionKey(requested);
    if (model) session.snapshot.model = model;
    else delete session.snapshot.model;
  }

  private requireRunSession(nativeId: string) {
    const session = this.sessions.get(nativeId);
    if (!session) throw new Error('Native session not bound');
    if (session.quarantined) throw new Error(`${this.label} session retired after cancellation`);
    if (session.run) throw new Error(`${this.label} session busy`);
    if (!session.client.alive) throw new AcpTransportError('runtime_connection_lost');
    return session;
  }

  async prepareRun(nativeId: string): Promise<void> {
    this.requireRunSession(nativeId);
  }

  async run(
    nativeId: string,
    input: string,
    callTool: Parameters<DriverPort['run']>[2],
    signal?: AbortSignal,
    execution?: DriverExecution,
    inputBlocks?: PromptInputBlocks,
  ): Promise<RunResult> {
    const bound = this.requireRunSession(nativeId);
    let session = bound;
    signal?.throwIfAborted();
    if (
      inputBlocks?.some((block) => block.type === 'image') &&
      !session.capabilities?.promptCapabilities?.image
    ) {
      return {
        nativeId: randomUUID(),
        status: 'failed',
        text: '',
        failureReason: 'image_input_unsupported',
      };
    }

    const idleTimeoutMs = this.options.timeoutMs ?? 180_000;
    const cancelTimeoutMs = Math.min(this.options.timeoutMs ?? 15_000, 15_000);
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    let text = '';
    const diagnostic = this.modelStartupDiagnostic;
    let replaySafe = true;
    let recovering: AbortController | undefined;
    let held = '';
    let streaming = false;
    let startupText = false;
    let promptStart = 0;
    let failureDetails: string | undefined;
    const onPromptResult = (result: AcpPromptResult) => {
      // Split synchronously before a steer can append text in the same stdout read.
      const promptText = text.slice(promptStart);
      failureDetails ??= this.terminalFailure?.(promptText);
      if (failureDetails) replaySafe = false;
      if (
        diagnostic &&
        diagnostic.matches(promptText) &&
        (result?.stopReason === 'end_turn' || result?.stopReason === undefined)
      ) {
        startupText = true;
        text = text.slice(0, promptStart);
        held = '';
      }
      promptStart = text.length;
    };
    const invoke: ToolInvoker = async (name, input, callId) => {
      replaySafe = false;
      // Some peers omit ACP tool updates. Only actual execution counts as progress,
      // so rejected requests and cached replies cannot keep a stalled turn alive.
      let started = false;
      try {
        return await callTool(name, input, callId, () => {
          started = true;
          if (!run.cancelled) run.activity();
        });
      } finally {
        if (started && !run.cancelled) run.activity();
      }
    };
    const activeNativeTools = new Map<string, { name: string }>();

    const run: NonNullable<AcpManagedSession['run']> = {
      id: randomUUID(),
      cancelled: false,
      finished: false,
      approvals: new Set(),
      callTool,
      ...(execution ? { execution } : {}),
      childActivity() {
        replaySafe = false;
        run.activity();
      },
      activity() {
        clearTimeout(idleTimer);
        if (!run.finished && (run.cancelled || run.approvals.size === 0)) {
          idleTimer = setTimeout(() => {
            session.quarantined = 'timeout';
            void session.client.stop('runtime_timeout').catch(() => {});
          }, idleTimeoutMs);
        }
      },
      notifyPeerActivity() {
        // Responses and updates can share one stdout read. Observe prior responses
        // (including a rejection) before attributing activity to the pending prompt.
        const pending = run.pendingSteer;
        if (pending) queueMicrotask(() => pending.onPeerActivity?.());
      },
      requestAbort() {
        if (run.finished || run.cancelled) return;
        run.cancelled = true;
        recovering?.abort();
        for (const id of run.approvals) execution?.expireApproval(id);
        run.activity();
        // Quarantine and stop the underlying child if `session/prompt` refuses to settle in time,
        // preventing late ACP notifications from leaking into a subsequent turn on this session.
        cancelTimer = setTimeout(() => {
          if (run.finished) return;
          session.quarantined = 'cancelled';
          void session.client.stop('runtime_timeout').catch(() => {});
        }, cancelTimeoutMs);
        session.client.notify('session/cancel', { sessionId: nativeId });
      },
    };
    session.run = run;

    const onAbort = () => run.requestAbort();
    signal?.addEventListener('abort', onAbort, { once: true });

    const onNotification: AcpClient['onNotification'] = (method, params) => {
      if (run.finished || method !== 'session/update') return;
      const rec = asAcpRecord(params);
      if (rec?.sessionId !== nativeId) return;
      const update = asAcpRecord(rec.update);
      if (!update) return;

      const kind = update.sessionUpdate;
      if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
        const content = asAcpRecord(update.content);
        const chunk = typeof content?.text === 'string' ? content.text : '';
        if (!chunk) return;
        run.activity();
        run.notifyPeerActivity();
        if (kind === 'agent_message_chunk') {
          text += chunk;
          // Hold only a possible standalone diagnostic, including across chunk boundaries.
          if (!streaming && diagnostic && diagnostic.isPrefix(text)) {
            held = text;
          } else {
            streaming = true;
            replaySafe = false;
            execution?.emit({ type: 'text.delta', itemId: run.id + ':msg', text: held + chunk });
            held = '';
          }
        }
        return;
      }

      if (kind === 'tool_call' || kind === 'tool_call_update') {
        replaySafe = false;
        const callId = typeof update.toolCallId === 'string' ? update.toolCallId : '';
        if (!callId) return;
        run.activity();
        if (kind === 'tool_call') run.notifyPeerActivity();
        if (this.isHostMcpToolCall(update, session.snapshot.tools)) return;
        const name =
          typeof update.name === 'string'
            ? update.name
            : typeof update.title === 'string'
              ? update.title
              : 'tool';
        const status = update.status;
        if (kind === 'tool_call' && !activeNativeTools.has(callId)) {
          activeNativeTools.set(callId, { name });
          execution?.emit({
            type: 'tool.started',
            callId,
            name,
            source: 'native',
            ...optional('input', traceText(update.rawInput ?? update.args)),
          });
        }
        if (status === 'completed' || status === 'failed') {
          if (!activeNativeTools.has(callId)) {
            execution?.emit({
              type: 'tool.started',
              callId,
              name,
              source: 'native',
              ...optional('input', traceText(update.rawInput ?? update.args)),
            });
          }
          activeNativeTools.delete(callId);
          execution?.emit({
            type: 'tool.completed',
            callId,
            name,
            source: 'native',
            failed: status === 'failed',
            ...optional('output', extractToolOutput(update)),
          });
        }
        return;
      }

      if (kind === 'usage_update') {
        const usage = this.mapUsage(update);
        if (usage) {
          run.activity();
          execution?.emit({ type: 'usage.updated', usage });
        }
      }
    };

    const onServerRequest: AcpClient['onServerRequest'] = async (method, params) => {
      if (method !== 'session/request_permission') {
        throw new Error('Unsupported ACP server request: ' + method);
      }
      const rec = asAcpRecord(params);
      const options = Array.isArray(rec?.options)
        ? (rec.options as { optionId?: string; kind?: string }[])
        : [];
      const allowOnceOption = options.find((opt) => opt.kind === 'allow_once');
      const rejectOnceOption = options.find((opt) => opt.kind === 'reject_once');
      const selected = (optionId: string | undefined) =>
        optionId
          ? { outcome: { outcome: 'selected', optionId } }
          : { outcome: { outcome: 'cancelled' } };

      if (rec?.sessionId !== nativeId || run.finished || run.cancelled) {
        return { outcome: { outcome: 'cancelled' } };
      }
      run.activity();
      run.notifyPeerActivity();

      replaySafe = false;
      const toolCall = asAcpRecord(rec?.toolCall);
      if (session.bridge && toolCall && this.isHostMcpToolCall(toolCall, session.snapshot.tools)) {
        return selected(allowOnceOption?.optionId);
      }

      if (session.snapshot.permission === 'full') {
        return selected(allowOnceOption?.optionId);
      }

      const approvalKind = mapApprovalKind(toolCall?.kind);
      if (session.allowedKinds.has(approvalKind)) {
        return selected(allowOnceOption?.optionId);
      }

      if (!execution) {
        return selected(rejectOnceOption?.optionId);
      }

      const approvalId =
        typeof toolCall?.toolCallId === 'string' && toolCall.toolCallId
          ? toolCall.toolCallId
          : randomUUID();
      if (run.approvals.has(approvalId)) return { outcome: { outcome: 'cancelled' } };
      run.approvals.add(approvalId);
      run.activity();
      try {
        const decision: ApprovalDecision = await execution.approve({
          id: approvalId,
          callId: approvalId,
          source: 'native',
          scope: 'run',
          continuation: 'same-run',
          kind: approvalKind,
          details: (toolCall?.rawInput ??
            toolCall?.args ?? {
              tool: typeof toolCall?.title === 'string' ? toolCall.title : 'native',
            }) as Json,
        });
        if (run.finished || run.cancelled) return { outcome: { outcome: 'cancelled' } };
        if (decision === 'allow-session') {
          session.allowedKinds.add(approvalKind);
          return selected(allowOnceOption?.optionId);
        }
        if (decision === 'allow') {
          return selected(allowOnceOption?.optionId);
        }
        return selected(rejectOnceOption?.optionId);
      } finally {
        run.approvals.delete(approvalId);
        run.activity();
      }
    };

    const attach = () => {
      if (diagnostic || this.terminalFailure) session.client.onPromptResult = onPromptResult;
      session.client.onNotification = onNotification;
      session.client.onServerRequest = onServerRequest;
      session.bridge?.activate(invoke);
    };
    const attachReplacement = (message: string) => {
      if (run.cancelled || this.disposed) {
        session.quarantined = 'cancelled';
        throw new Error(message);
      }
      // A text-only replacement is still usable for subsequent turns.
      if (
        inputBlocks?.some((block) => block.type === 'image') &&
        !session.capabilities?.promptCapabilities?.image
      ) {
        throw new Error('Replacement ACP session does not support image input');
      }
      attach();
    };
    attach();
    try {
      const requested =
        session.snapshot.model ?? (this.options.model ? { id: this.options.model } : undefined);
      const selectionKey = modelSelectionKey(requested);
      const targetModelId =
        session.resolvedModelId !== undefined && session.resolvedSelectionKey === selectionKey
          ? session.resolvedModelId
          : this.resolveNativeModelId(requested, session.nativeModels);
      if (targetModelId) {
        if (targetModelId !== session.activeModelId) recovering = new AbortController();
        try {
          session = await this.selectBoundModel(
            nativeId,
            session,
            { ...requested, id: targetModelId },
            recovering?.signal,
          );
        } finally {
          recovering = undefined;
        }
      }
      if (targetModelId) {
        session.resolvedModelId = targetModelId;
        session.resolvedSelectionKey = selectionKey;
      } else {
        delete session.resolvedModelId;
        delete session.resolvedSelectionKey;
      }
      if (session !== bound) attachReplacement('ACP session unavailable after model change');

      if (session.snapshot.permission && session.snapshot.permission !== session.activePermission) {
        await this.applySessionMode(
          session.client,
          nativeId,
          session.snapshot.permission,
          session.availableModes,
        );
        session.activePermission = session.snapshot.permission;
      }

      execution?.admitted(run.id);
      execution?.started(run.id);
      if (signal?.aborted) {
        run.requestAbort();
        return { nativeId: run.id, status: 'cancelled', text };
      }

      const pendingSystemPrompt = session.pendingSystemPrompt;
      if (pendingSystemPrompt) delete session.pendingSystemPrompt;
      const promptBlocks = buildAcpPromptBlocks(input, inputBlocks, pendingSystemPrompt);

      run.activity();
      let current = trackPrompt(session.client, nativeId, promptBlocks);
      run.currentPrompt = current;

      let promptResult: AcpPromptResult | undefined;
      let priorCancelled = false;
      for (;;) {
        let result: AcpPromptResult | undefined;
        try {
          result = await current.promise;
        } catch (error) {
          if (error instanceof AcpTransportError) throw error;
        }

        const candidate = current.nextSteer;
        if (candidate) await candidate.resolution;

        const rpc = current.failure?.error;
        const startupFailed =
          diagnostic &&
          (startupText || (rpc instanceof AcpRpcError && diagnostic.matches(rpc.message)));
        if (candidate?.steerStatus === 'accepted' && !startupFailed) {
          const usage = this.extractPromptUsage(result);
          if (usage) execution?.emit({ type: 'usage.updated', usage });
          if (result?.stopReason === 'cancelled') priorCancelled = true;
          replaySafe = false;
          current = candidate;
          continue;
        }

        if (candidate?.failure?.error instanceof AcpTransportError) throw candidate.failure.error;
        if (startupFailed && !run.cancelled) {
          session.quarantined = 'model';
          startupText = false;
          if (diagnostic.matches(held)) text = held = '';
          if (!replaySafe || candidate || run.steering || run.pendingSteer)
            throw new Error(diagnostic.message);
          text = held = '';
          replaySafe = false;
          clearTimeout(idleTimer);
          recovering = new AbortController();
          try {
            session = await this.replaceWorker(
              nativeId,
              session,
              session.activeModelId,
              recovering.signal,
            );
          } catch (cause) {
            throw new Error(diagnostic.message, { cause });
          } finally {
            recovering = undefined;
          }
          attachReplacement(diagnostic.message);
          const retryBlocks = buildAcpPromptBlocks(input, inputBlocks, session.pendingSystemPrompt);
          delete session.pendingSystemPrompt;
          run.activity();
          current = trackPrompt(session.client, nativeId, retryBlocks);
          run.currentPrompt = current;
          continue;
        }
        if (current.failure) {
          const { error } = current.failure;
          if (
            priorCancelled &&
            error instanceof AcpRpcError &&
            /being cancelled/i.test(error.message)
          ) {
            return { nativeId: run.id, status: 'cancelled', text };
          }
          throw error;
        }

        promptResult = result;
        break;
      }

      const finalUsage = this.extractPromptUsage(promptResult);
      if (finalUsage) execution?.emit({ type: 'usage.updated', usage: finalUsage });

      const stopReason = promptResult?.stopReason;
      if (run.cancelled || stopReason === 'cancelled') {
        return { nativeId: run.id, status: 'cancelled', text };
      }
      if (failureDetails) {
        return {
          nativeId: run.id,
          status: 'failed',
          text,
          failureReason: 'model_service_unavailable',
          failureDetails,
        };
      }
      if (stopReason === undefined || stopReason === 'end_turn') {
        return { nativeId: run.id, status: 'completed', text };
      }
      if (stopReason === 'refusal') {
        return {
          nativeId: run.id,
          status: 'failed',
          text,
          failureReason: 'model_request_rejected',
          failureDetails: `${this.label} ACP prompt ended with refusal`,
        };
      }
      if (stopReason === 'max_tokens') {
        return {
          nativeId: run.id,
          status: 'failed',
          text,
          failureReason: 'model_context_exceeded',
          failureDetails: `${this.label} ACP prompt reached max_tokens limit`,
        };
      }
      return {
        nativeId: run.id,
        status: 'failed',
        text,
        failureReason: 'runtime_failed',
        failureDetails: `${this.label} ACP prompt stopped: ${stopReason}`,
      };
    } catch (error) {
      if (run.cancelled) {
        return { nativeId: run.id, status: 'cancelled', text };
      }
      if (error instanceof AcpTransportError) {
        return {
          nativeId: run.id,
          status: 'unknown',
          text,
          failureReason: error.reason,
        };
      }
      return {
        nativeId: run.id,
        status: 'failed',
        text,
        failureReason: this.mapFailureReason(error),
        ...optional(
          'failureDetails',
          traceText(error instanceof Error ? error.message : String(error)),
        ),
      };
    } finally {
      if (held) execution?.emit({ type: 'text.delta', itemId: run.id + ':msg', text: held });
      run.finished = true;
      run.pendingSteer?.cleanup?.();
      clearTimeout(idleTimer);
      clearTimeout(cancelTimer);
      for (const id of run.approvals) execution?.expireApproval(id);
      signal?.removeEventListener('abort', onAbort);
      delete session.client.onPromptResult;
      delete session.client.onNotification;
      delete session.client.onServerRequest;
      session.bridge?.deactivate();
      delete session.run;
      if (session.quarantined) {
        if (session.quarantined !== 'model' && this.sessions.get(nativeId) === session)
          this.sessions.delete(nativeId);
        await session.bridge?.close().catch(() => {});
        await session.client.stop().catch(() => {});
      }
    }
  }

  async steer(
    nativeId: string,
    runId: string,
    input: string,
    options?: SteerOptions,
  ): Promise<ControlReceipt> {
    const session = this.sessions.get(nativeId);
    if (!session || session.quarantined) {
      return { status: 'not_supported', disposition: 'next-turn', reason: 'run_not_active' };
    }
    if (!this.supportsCurrentRunSteer(session.version, session.capabilities)) {
      return { status: 'not_supported', disposition: 'next-turn', reason: 'steer_unsupported' };
    }
    const run = session.run;
    if (!run || run.id !== runId || run.finished || run.cancelled) {
      return { status: 'not_supported', disposition: 'next-turn', reason: 'run_not_active' };
    }
    if (run.approvals.size > 0) {
      return { status: 'not_supported', disposition: 'next-turn', reason: 'approval_pending' };
    }
    if (!session.client.alive) {
      return {
        status: 'not_supported',
        disposition: 'next-turn',
        reason: 'runtime_connection_lost',
      };
    }

    const ackTimeoutMs = Math.min(this.options.timeoutMs ?? 15_000, 15_000);
    const previous = run.steering;
    const execute = async (): Promise<ControlReceipt> => {
      await previous?.catch(() => {});
      if (
        session.quarantined ||
        session.run !== run ||
        run.finished ||
        run.cancelled ||
        !run.currentPrompt ||
        run.currentPrompt.settled
      ) {
        return { status: 'not_supported', disposition: 'next-turn', reason: 'run_not_active' };
      }
      if (run.pendingSteer) {
        return { status: 'not_supported', disposition: 'next-turn', reason: 'steer_pending' };
      }
      if (run.approvals.size > 0) {
        return { status: 'not_supported', disposition: 'next-turn', reason: 'approval_pending' };
      }
      if (!session.client.alive) {
        return {
          status: 'not_supported',
          disposition: 'next-turn',
          reason: 'runtime_connection_lost',
        };
      }

      const prev = run.currentPrompt;
      const next = trackPrompt(session.client, nativeId, input);
      if (options?.inputId !== undefined) next.inputId = options.inputId;
      if (options?.attemptId !== undefined) next.attemptId = options.attemptId;
      next.steerStatus = 'pending';
      prev.nextSteer = next;
      run.pendingSteer = next;
      run.activity();

      let resolveHandoff!: () => void;
      next.resolution = new Promise<void>((resolve) => {
        resolveHandoff = resolve;
      });

      return new Promise<ControlReceipt>((resolve) => {
        // The caller's deadline does not end observation of the native prompt.
        const ackTimer = setTimeout(() => {
          next.steerStatus = 'unknown';
          resolve({ status: 'unknown' });
        }, ackTimeoutMs);

        const settle = (receipt: ControlReceipt) => {
          if (run.pendingSteer !== next || !next.cleanup) return;
          const late = next.steerStatus === 'unknown';
          clearTimeout(ackTimer);
          delete next.onPeerActivity;
          delete next.cleanup;
          if (receipt.status === 'accepted') {
            next.steerStatus = 'accepted';
            run.currentPrompt = next;
            delete run.pendingSteer;
          } else if (receipt.status === 'not_supported') {
            next.steerStatus = 'rejected';
            delete prev.nextSteer;
            delete run.pendingSteer;
          } else {
            // A generic failure cannot establish which prompt owns the session.
            // Keep further steers blocked until the original run terminates.
            next.steerStatus = 'unknown';
          }
          resolveHandoff();
          if (!late) resolve(receipt);
          else if (receipt.status !== 'unknown' && next.inputId !== undefined && !run.finished) {
            run.execution?.emit({
              type: 'steer.updated',
              inputId: next.inputId,
              ...(next.attemptId !== undefined ? { attemptId: next.attemptId } : {}),
              receipt,
            });
          }
        };

        next.onPeerActivity = () => {
          if (!run.cancelled && prev.result?.stopReason === 'end_turn') {
            settle({ status: 'accepted' });
          }
        };
        next.cleanup = () => settle({ status: 'unknown' });

        void next.promise.then(
          (result) => {
            // A matching RPC id alone does not prove delivery on a malformed reply.
            if (typeof result?.stopReason === 'string' && result.stopReason) {
              settle({ status: 'accepted' });
            } else {
              settle({ status: 'unknown' });
            }
          },
          (error) => {
            if (error instanceof AcpRpcError && isDefinitePreExecutionSteerRejection(error)) {
              settle({
                status: 'not_supported',
                disposition: 'next-turn',
                reason: mapSteerRejectionReason(error),
              });
            } else {
              settle({ status: 'unknown' });
            }
          },
        );
      });
    };

    const current = execute();
    run.steering = current;
    try {
      return await current;
    } finally {
      if (run.steering === current) delete run.steering;
    }
  }

  async interrupt(nativeId: string, runId: string): Promise<void> {
    const session = this.sessions.get(nativeId);
    if (!session || session.run?.id !== runId || session.run.finished) {
      throw new Error(`${this.label} run is no longer active`);
    }
    session.run.requestAbort();
  }

  async close(nativeId: string): Promise<void> {
    const session = this.sessions.get(nativeId);
    if (!session) return;
    this.sessions.delete(nativeId);
    try {
      if (session.client.alive) {
        await session.client
          .request('session/close', { sessionId: nativeId }, 5_000)
          .catch(() => {});
      }
    } finally {
      await session.bridge?.close().catch(() => {});
      await session.client.stop().catch(() => {});
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      await Promise.allSettled([
        ...this.starting,
        ...(this.probing ? [this.probing] : []),
        ...(this.modelDiscovering ? [this.modelDiscovering] : []),
      ]);
      await Promise.all(Array.from(this.sessions.keys(), (id) => this.close(id)));
    } finally {
      await this.options.shellEnvironment?.dispose();
    }
  }
}
