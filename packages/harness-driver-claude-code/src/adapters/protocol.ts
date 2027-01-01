import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { RunFailureReason } from '@hi-harness/harness-adapter/driver';

export class ClaudeControlError extends Error {
  constructor(
    message: string,
    readonly errorCode?: string,
  ) {
    super(message);
    this.name = 'ClaudeControlError';
  }
}

export class ClaudeTransportError extends Error {
  constructor(
    readonly reason: RunFailureReason,
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'ClaudeTransportError';
  }
}

export interface ClaudeInitializeModel {
  value?: string;
  resolvedModel?: string;
  displayName?: string;
  description?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: readonly string[];
}

export interface ClaudeInitializeAccount {
  email?: string;
  organizationId?: string;
  subscriptionType?: string;
  tokenSource?: string;
  apiKeySource?: string;
  apiProvider?: string;
}

export interface ClaudeInitializeResponse {
  claude_code_version?: string;
  current_permission_mode?: string;
  models?: readonly ClaudeInitializeModel[];
  account?: ClaudeInitializeAccount;
  capabilities?: readonly string[];
}

export interface ClaudeStreamMessage {
  type: string;
  subtype?: string;
  session_id?: string;
  request_id?: string;
  request?: Record<string, unknown>;
  response?: Record<string, unknown>;
  event?: Record<string, unknown>;
  message?: Record<string, unknown>;
  parent_tool_use_id?: string | null;
  result?: unknown;
  is_error?: boolean;
  errors?: readonly unknown[];
  api_error_status?: number;
  stop_reason?: string | null;
  usage?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ClaudeClientStartOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  handshakeTimeoutMs: number;
  sdkMcpServers?: readonly string[];
  onControlRequest?: (
    requestId: string,
    request: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
}

interface PendingControlRequest {
  resolve(value: Record<string, unknown>): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
}

const maxStderrChars = 4096;

function extractStartupError(message: ClaudeStreamMessage): string | undefined {
  if (message.type !== 'result' || !message.is_error) return undefined;
  if (Array.isArray(message.errors)) {
    const first = message.errors.find((entry) => typeof entry === 'string' && entry.trim());
    if (typeof first === 'string') return first.trim();
  }
  if (typeof message.result === 'string' && message.result.trim()) return message.result.trim();
  return undefined;
}

/** Bidirectional NDJSON stdio client for Claude Code's stream-json control protocol. */
export class ClaudeCodeClient {
  onMessage?: (message: ClaudeStreamMessage) => void;
  onControlRequest?: (
    requestId: string,
    request: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  onProcessExit?: () => void;
  onDisconnect?: (error: ClaudeTransportError) => void;

  private readonly pending = new Map<string, PendingControlRequest>();
  private buffer = '';
  private stderrText = '';
  private startupError?: string;
  private shutdown?: Promise<void>;
  private readonly exitPromise: Promise<void>;

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    onControlRequest?: ClaudeClientStartOptions['onControlRequest'],
  ) {
    if (onControlRequest) this.onControlRequest = onControlRequest;

    // Process exit stops writes, but stdout may still contain a complete result.
    this.exitPromise = new Promise<void>((resolve) => {
      child.once('exit', () => {
        resolve();
        if (this.shutdown) return;
        // Only an active turn needs to drain a result from inherited pipes.
        if (!this.onProcessExit) return this.finish('runtime_connection_lost');
        if (this.pending.size) this.rejectAll(this.transportError('runtime_connection_lost'));
        this.onProcessExit();
      });
      child.once('close', () => {
        resolve();
        this.finish('runtime_connection_lost');
      });
      child.once('error', (error) => {
        resolve();
        this.finish(
          'runtime_connection_lost',
          `Failed to launch Claude Code CLI: ${error.message}`,
        );
      });
    });

    child.stdin.on('error', (error) => {
      if (this.processRunning) {
        this.finish('runtime_connection_lost', `Claude Code stdin error: ${error.message}`);
      }
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (!this.shutdown) this.consume(chunk);
    });
    child.stdout.once('end', () => this.finish('runtime_connection_lost'));
    child.stdout.on('error', (error) => {
      this.finish('runtime_connection_lost', `Claude Code stdout error: ${error.message}`);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (this.stderrText.length >= maxStderrChars) return;
      this.stderrText = (this.stderrText + chunk).slice(0, maxStderrChars);
    });
  }

  private get processRunning(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  get alive(): boolean {
    return !this.shutdown && this.processRunning && !this.child.killed && this.child.stdin.writable;
  }

  private transportError(reason: RunFailureReason, detail?: string): ClaudeTransportError {
    const status = this.child.exitCode ?? this.child.signalCode;
    const stderr = this.stderrText.trim();
    const message =
      this.startupError ||
      detail ||
      (status === null ? 'Claude Code stdout ended' : `Claude Code CLI exited (${status})`);
    return new ClaudeTransportError(reason, stderr ? `${message}: ${stderr}` : message);
  }

  private finish(reason: RunFailureReason, detail?: string): void {
    if (this.shutdown) return;
    this.shutdown = Promise.resolve().then(() => this.terminate());
    const error = this.transportError(reason, detail);
    this.rejectAll(error);
    this.onDisconnect?.(error);
  }

  static async start(
    options: ClaudeClientStartOptions,
  ): Promise<{ client: ClaudeCodeClient; info: ClaudeInitializeResponse }> {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const client = new ClaudeCodeClient(child, options.onControlRequest);
    try {
      const payload: Record<string, unknown> = options.sdkMcpServers?.length
        ? { sdkMcpServers: [...options.sdkMcpServers] }
        : {};
      const info = (await client.request(
        'initialize',
        payload,
        options.handshakeTimeoutMs,
      )) as ClaudeInitializeResponse;
      return { client, info };
    } catch (error) {
      await client.stop().catch(() => {});
      throw error;
    }
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    for (let nl = this.buffer.indexOf('\n'); nl >= 0; nl = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      this.handleMessage(parsed as ClaudeStreamMessage);
    }
  }

  private handleMessage(message: ClaudeStreamMessage): void {
    if (message.type === 'control_request' && !this.alive) return;
    if (message.type === 'control_response' && message.response) {
      const response = message.response;
      const requestId = typeof response.request_id === 'string' ? response.request_id : '';
      const entry = this.pending.get(requestId);
      if (!entry) return;
      this.pending.delete(requestId);
      if (entry.timer) clearTimeout(entry.timer);
      if (response.subtype === 'error') {
        const errorMessage =
          typeof response.error === 'string' && response.error
            ? response.error
            : 'Claude Code control request failed';
        const errorCode = typeof response.error_code === 'string' ? response.error_code : undefined;
        entry.reject(new ClaudeControlError(errorMessage, errorCode));
        return;
      }
      const body =
        response.response &&
        typeof response.response === 'object' &&
        !Array.isArray(response.response)
          ? (response.response as Record<string, unknown>)
          : {};
      entry.resolve(body);
      return;
    }

    if (
      message.type === 'control_request' &&
      typeof message.request_id === 'string' &&
      message.request &&
      typeof message.request === 'object' &&
      !Array.isArray(message.request)
    ) {
      const requestId = message.request_id;
      const request = message.request;
      const handler = this.onControlRequest;
      if (!handler) {
        this.respondControlError(requestId, 'No control handler bound');
        return;
      }
      void handler(requestId, request).then(
        (response) => {
          this.respondControl(requestId, response);
        },
        (error) => {
          this.respondControlError(
            requestId,
            error instanceof Error ? error.message : String(error),
          );
        },
      );
      return;
    }

    const startupErr = extractStartupError(message);
    if (startupErr && !this.startupError) {
      this.startupError = startupErr;
    }

    this.onMessage?.(message);
  }

  private writeLine(payload: Record<string, unknown>): void {
    if (!this.alive) {
      throw new ClaudeTransportError('runtime_connection_lost', 'Claude Code process is closed');
    }
    this.child.stdin.write(JSON.stringify(payload) + '\n');
  }

  request(
    subtype: string,
    payload: Record<string, unknown> = {},
    timeoutMs = 30_000,
  ): Promise<Record<string, unknown>> {
    if (!this.alive) {
      return Promise.reject(
        new ClaudeTransportError('runtime_connection_lost', 'Claude Code process is closed'),
      );
    }
    const requestId = randomUUID();
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const entry: PendingControlRequest = { resolve, reject };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(requestId)) return;
          reject(
            new ClaudeTransportError(
              'runtime_timeout',
              `Claude Code control request timed out: ${subtype}`,
            ),
          );
        }, timeoutMs);
      }
      this.pending.set(requestId, entry);
      try {
        this.writeLine({
          type: 'control_request',
          request_id: requestId,
          request: { subtype, ...payload },
        });
      } catch (error) {
        this.pending.delete(requestId);
        if (entry.timer) clearTimeout(entry.timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  respondControl(requestId: string, response: Record<string, unknown>): void {
    if (!this.alive) return;
    try {
      this.writeLine({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response,
        },
      });
    } catch {
      // Transport closure is reported through the exit listener.
    }
  }

  respondControlError(requestId: string, error: string): void {
    if (!this.alive) return;
    try {
      this.writeLine({
        type: 'control_response',
        response: {
          subtype: 'error',
          request_id: requestId,
          error,
        },
      });
    } catch {
      // Transport closure is reported through the exit listener.
    }
  }

  sendUserMessage(content: string | readonly Record<string, unknown>[], sessionId?: string): void {
    this.writeLine({
      type: 'user',
      message: {
        role: 'user',
        content,
      },
      ...(sessionId ? { session_id: sessionId } : {}),
    });
  }

  private rejectAll(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  async stop(reason: RunFailureReason = 'runtime_connection_lost'): Promise<void> {
    this.finish(reason, `Claude Code stopped (${reason})`);
    await this.shutdown;
  }

  private async waitForExit(): Promise<boolean> {
    if (!this.processRunning) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.exitPromise.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 1_500).unref();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async terminate(): Promise<void> {
    const { stdin, stdout, stderr } = this.child;
    try {
      if (stdin.writable) stdin.end();
    } catch {
      // Ignore stdin close races during shutdown.
    }
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      if (await this.waitForExit()) break;
      try {
        this.child.kill(signal);
      } catch {
        // Process already exited.
      }
    }
    await this.waitForExit();
    // Descendants can keep the pipes open even after the CLI has exited.
    stdin.destroy();
    stdout.destroy();
    stderr.destroy();
  }
}
