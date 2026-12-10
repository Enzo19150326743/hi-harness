import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';

export class AcpTransportError extends Error {
  constructor(
    readonly reason: 'runtime_timeout' | 'runtime_connection_lost',
    message = reason,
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
    mcpCapabilities?: { http?: boolean };
    sessionCapabilities?: Record<string, unknown>;
    _meta?: { antigravity?: { systemPrompt?: { append?: boolean } } };
  };
}

export interface AcpModelInfo {
  modelId: string;
  name?: string;
  description?: string;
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
  command: string;
  args: readonly string[];
  cwd: string;
  env?: Readonly<Record<string, string | undefined>>;
  handshakeTimeoutMs?: number;
}

const maxFrameBytes = 16 * 1024 * 1024;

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

/** Stdio JSON-RPC 2.0 client for `agy acp`. */
export class AcpClient {
  private nextId = 1;
  private readonly pending = new Map<
    string | number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private failure?: AcpTransportError;
  private closing?: Promise<void>;

  onNotification?: (method: string, params: unknown) => void;
  onServerRequest?: (method: string, params: unknown) => Promise<unknown>;
  onFailure?: (error: AcpTransportError) => void;

  get alive(): boolean {
    return !this.failure;
  }

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly defaultTimeoutMs: number,
  ) {
    const fail = (reason: AcpTransportError['reason'] = 'runtime_connection_lost') =>
      this.disconnect(new AcpTransportError(reason));
    child.once('error', () => fail('runtime_connection_lost'));
    child.once('close', () => fail('runtime_connection_lost'));
    child.stdin.once('error', () => fail('runtime_connection_lost'));
    child.stderr.resume();

    const parts: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      while (chunk.length && this.alive) {
        const nl = chunk.indexOf(10);
        const part = nl < 0 ? chunk : chunk.subarray(0, nl);
        size += part.length;
        if (size > maxFrameBytes) {
          fail();
          return;
        }
        parts.push(part);
        if (nl < 0) return;
        const line = Buffer.concat(parts, size).toString('utf8').trim();
        parts.length = 0;
        size = 0;
        chunk = chunk.subarray(nl + 1);
        if (!line) continue;
        try {
          this.receive(JSON.parse(line) as Record<string, unknown>);
        } catch {
          fail();
          return;
        }
      }
    });
    child.stdout.once('error', () => fail());
    child.stdout.once('end', () => fail());
  }

  static async start(options: AcpStartOptions): Promise<{
    client: AcpClient;
    info: AcpInitializeResult;
  }> {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: sanitizedEnv(options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const client = new AcpClient(child, options.handshakeTimeoutMs ?? 30_000);
    try {
      const info = await client.request<AcpInitializeResult>(
        'initialize',
        {
          protocolVersion: 1,
          clientInfo: { name: 'hi-harness', version: '1.0.0' },
        },
        client.defaultTimeoutMs,
      );
      return { client, info };
    } catch (error) {
      await client.stop();
      throw error;
    }
  }

  private receive(message: Record<string, unknown>): void {
    if (!message || typeof message !== 'object') throw new Error('Invalid ACP frame');
    const id = message.id;
    const method = message.method;

    // Server-initiated request (expects a JSON-RPC response from client).
    if (typeof method === 'string' && (typeof id === 'string' || typeof id === 'number')) {
      const handler = this.onServerRequest;
      if (!handler) {
        this.sendRaw({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: 'Method not handled: ' + method },
        });
        return;
      }
      void handler(method, message.params).then(
        (result) => {
          if (this.alive) this.sendRaw({ jsonrpc: '2.0', id, result: result ?? {} });
        },
        (error: unknown) => {
          if (this.alive)
            this.sendRaw({
              jsonrpc: '2.0',
              id,
              error: {
                code: -32000,
                message: error instanceof Error ? error.message : String(error),
              },
            });
        },
      );
      return;
    }

    // Server notification.
    if (typeof method === 'string') {
      this.onNotification?.(method, message.params);
      return;
    }

    // Response to client request.
    if (typeof id === 'string' || typeof id === 'number') {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (message.error && typeof message.error === 'object') {
        const err = message.error as { code?: unknown; message?: unknown; data?: unknown };
        pending.reject(
          new AcpRpcError(
            typeof err.code === 'number' ? err.code : -32000,
            typeof err.message === 'string' ? err.message : 'ACP request failed',
            err.data,
          ),
        );
        return;
      }
      pending.resolve(message.result);
    }
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.alive) throw this.failure!;
    this.child.stdin.write(JSON.stringify(payload) + '\n');
  }

  notify(method: string, params?: unknown): void {
    if (!this.alive) return;
    this.sendRaw({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
  }

  async request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.alive) throw this.failure!;
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          const error = new AcpTransportError('runtime_timeout');
          this.disconnect(error);
          reject(error);
        }, timeoutMs);
      }
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.sendRaw(payload);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private disconnect(error: AcpTransportError): void {
    if (this.failure) return;
    this.failure = error;
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    this.onFailure?.(error);
    this.closing ??= this.terminateChild();
    void this.closing.catch(() => {});
  }

  private async terminateChild(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const closed = once(this.child, 'close').catch(() => {});
    try {
      this.child.stdin.end();
    } catch {
      /* Ignore already-closed stdin. */
    }
    const graceful = await Promise.race([
      closed.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
    ]);
    if (graceful) return;
    this.child.kill('SIGTERM');
    const terminated = await Promise.race([
      closed.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
    ]);
    if (!terminated) {
      this.child.kill('SIGKILL');
      await closed;
    }
  }

  async stop(reason: AcpTransportError['reason'] = 'runtime_connection_lost'): Promise<void> {
    this.disconnect(new AcpTransportError(reason));
    await this.closing;
  }
}
