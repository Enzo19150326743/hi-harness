import { createHash } from 'node:crypto';
import {
  AcpRpcError,
  AcpTransportError,
  asAcpRecord,
  type AcpConnection,
  type AcpStartOptions,
  type AcpInitializeResult,
  type AcpSessionResult,
} from '@hi-harness/harness-adapter/driver-acp';
import type { WorkBuddyOptions } from './contract.js';
import { setTimeout as wait } from 'node:timers/promises';
import { startServer } from './server.js';

type Server = Awaited<ReturnType<typeof startServer>>;
type Frame = Record<string, unknown>;
const lost = () => new AcpTransportError('runtime_connection_lost', 'WorkBuddy connection closed');
const timeout = () => new AcpTransportError('runtime_timeout', 'WorkBuddy request timed out');
const maxBytes = 16 * 1024 * 1024;

export class WorkBuddyModelError extends AcpRpcError {
  readonly reason = 'model_request_rejected';
}

// Do not include native diagnostics, account details or URLs in errors sent to the host.
function rpcError(raw: Frame) {
  const code = typeof raw.code === 'number' ? raw.code : -32000;
  const text = [raw.message, asAcpRecord(raw.data)?.details]
    .filter((v) => typeof v === 'string')
    .join(' ');
  if (/authenticat|login|unauthoriz|登录/i.test(text))
    return new AcpRpcError(code, 'WorkBuddy login required');
  if (/\bInvalid mode: (?:auto|fullAccess)\b/i.test(text))
    return new AcpRpcError(code, 'WorkBuddy mode unavailable');
  if (/quota|credit|exhausted|额度|积分|余额/i.test(text))
    return new AcpRpcError(code, 'WorkBuddy quota exhausted');
  if (/rate.limit|too many requests|限流/i.test(text))
    return new AcpRpcError(code, 'WorkBuddy rate limited');
  if (/thought[_ ]level|reasoning[_ ]effort|推理强度/i.test(text))
    return new WorkBuddyModelError(code, 'WorkBuddy reasoning effort unavailable');
  if (
    /model.*(unavailable|not found|unsupported|disabled)|(?:not entitled to|unsupported|invalid) (?:this )?model\b|模型不可用|无权使用该模型/i.test(
      text,
    )
  )
    return new WorkBuddyModelError(code, 'WorkBuddy model unavailable');
  return new AcpRpcError(code, 'WorkBuddy ACP request failed');
}

export const isAuto = (id: string) => id.trim().toLowerCase() === 'auto';

export class WorkBuddyClient implements AcpConnection {
  onNotification?: (method: string, params: unknown) => void;
  onServerRequest?: (method: string, params: unknown) => Promise<unknown>;
  private readonly lifetime = new AbortController();
  private readonly headers: Record<string, string>;
  private readonly pending = new Map<
    number,
    { finish: (error?: Error, value?: unknown) => void }
  >();
  private sequence = 0;
  private stopping?: Promise<void>;
  private closeError?: Error;
  private authLink?: (url: string) => void;
  config: AcpSessionResult['configOptions'];
  private sessionId: string | undefined;
  private scope = '';
  private source = '';
  private sessionScope(id: string) {
    return createHash('sha256')
      .update(JSON.stringify([id, this.scope]))
      .digest('hex');
  }
  sessionVersion(id: string) {
    return 'wb1:' + this.sessionScope(id) + ':' + this.source;
  }
  private expectedMode: string | undefined;
  private modeChanged?: () => void;
  currentModeId: string | undefined;
  get modeConfirmed() {
    return !!this.expectedMode && this.currentModeId === this.expectedMode;
  }

  // WorkBuddy replies to set_mode with {}. Only the session state or an
  // independent mode update confirms the effective permission on this connection.
  requireMode(mode: string) {
    if (this.currentModeId !== mode) throw new Error('WorkBuddy permission mode unconfirmed');
    this.expectedMode = mode;
  }
  private observeMode(value: unknown) {
    this.currentModeId = typeof value === 'string' ? value : undefined;
    this.modeChanged?.();
  }
  private observeConfig(options: readonly unknown[]) {
    const items = options.filter((item) => asAcpRecord(item) !== undefined) as NonNullable<
      AcpSessionResult['configOptions']
    >;
    this.config = items;
    const mode = items.find((item) => item.id === 'mode');
    if (mode) this.observeMode(mode.currentValue);
  }
  private async confirmMode(mode: unknown) {
    if (typeof mode !== 'string') throw new Error('Invalid WorkBuddy permission mode');
    if (this.currentModeId !== mode && this.alive) {
      // The subscription and the POST response can arrive in either order.
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.lifetime.signal.removeEventListener('abort', finish);
          delete this.modeChanged;
          resolve();
        };
        const timer = setTimeout(finish, 1500);
        this.modeChanged = finish;
        this.lifetime.signal.addEventListener('abort', finish, { once: true });
      });
    }
    if (!this.alive) throw lost();
    this.requireMode(mode);
  }
  private constructor(private server: Server) {
    this.headers = {
      'X-CodeBuddy-Request': '1',
      Authorization: 'Bearer ' + server.password,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    void server.closed.then(() => this.disconnect(lost()));
  }
  get alive() {
    return !this.lifetime.signal.aborted;
  }

  static async start(options: AcpStartOptions, settings: WorkBuddyOptions) {
    const deadline = AbortSignal.timeout(options.handshakeTimeoutMs ?? 30000);
    const login = settings.login;
    const owner = login?.signal ?? settings.probeSignal;
    const signal = owner ? AbortSignal.any([owner, deadline]) : deadline;
    const server = await startServer(options, signal);
    const client = new WorkBuddyClient(server);
    const cancel = () => client.disconnect(timeout());
    signal.addEventListener('abort', cancel, { once: true });
    if (owner) {
      owner.addEventListener('abort', cancel, { once: true });
      client.lifetime.signal.addEventListener(
        'abort',
        () => owner.removeEventListener('abort', cancel),
        { once: true },
      );
    }
    try {
      signal.throwIfAborted();
      const connect = await client.send('/acp/connect', 'POST', {}, signal);
      const body = asAcpRecord(await connect.json());
      const data = asAcpRecord(body?.data) ?? body;
      if (typeof data?.connectionId !== 'string' || typeof data.sessionToken !== 'string')
        throw lost();
      client.headers['acp-connection-id'] = data.connectionId;
      client.headers['acp-session-token'] = data.sessionToken;
      const stream = await client.send('/acp', 'GET');
      // Notifications and permission requests may arrive on either the subscription or a POST stream.
      void client.read(stream).then(
        () => client.disconnect(lost()),
        () => client.disconnect(lost()),
      );
      const info = await client.request<AcpInitializeResult & { authMethods?: { id: string }[] }>(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'hi-harness', version: '1' },
        },
        options.handshakeTimeoutMs,
      );
      if (info.protocolVersion !== 1 || !info.agentCapabilities)
        throw new Error('Incompatible WorkBuddy ACP');
      const readAccount = async (signal: AbortSignal) => {
        const status = await client.send('/auth/account/status', 'GET', undefined, signal);
        const account = asAcpRecord(await status.json());
        return asAcpRecord(account?.data) ?? account;
      };
      let state = await readAccount(signal);
      const domestic = info.authMethods?.some((method) => method.id === 'internal');
      if (!state || typeof state.authenticated !== 'boolean' || state.unavailable || !domestic)
        throw new AcpRpcError(401, 'WorkBuddy login required');
      if (
        (info.agentCapabilities.loadSession ||
          info.agentCapabilities.sessionCapabilities?.resume) &&
        info.agentCapabilities.mcpCapabilities?.http
      )
        settings.onCliReady?.();
      // Older domestic clients omit methodId for a signed-in account.
      if (!state.authenticated || state.methodId === 'external') {
        if (!login) throw new AcpRpcError(401, 'WorkBuddy login required');
        client.authLink = login.onUrl;
        signal.removeEventListener('abort', cancel);
        login.signal.throwIfAborted();
        await client.request('authenticate', { methodId: 'internal' }, 300000);
        delete client.authLink;
        state = await readAccount(AbortSignal.timeout(10000));
        if (state?.authenticated !== true || state.unavailable || state.methodId === 'external')
          throw new AcpRpcError(401, 'WorkBuddy login required');
      }
      const identity = asAcpRecord(state.account);
      client.scope = JSON.stringify([options.cwd, identity?.userId, identity?.enterpriseId]);
      client.source = settings.cliSource ?? '';
      if (!info.agentInfo && settings.cliVersion)
        info.agentInfo = { name: 'workbuddy', version: settings.cliVersion };
      return { client, info };
    } catch (error) {
      await client.stop();
      if (error instanceof AcpRpcError || error instanceof AcpTransportError) throw error;
      throw signal.aborted ? timeout() : lost();
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  private disabledModels = new Set<string>();
  catalogHasAuto = false;
  canSelectModel(id: string) {
    return !isAuto(id) && !this.disabledModels.has(id);
  }

  // Lite's offline catalog includes named models alongside Auto. A mixed
  // catalog is ready only when Lite resolves an enabled, concrete model.
  async waitForCatalog() {
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(12000)]);
    try {
      for (let delay = 150; ; delay = Math.min(delay * 2, 1500)) {
        const resp = await this.send('/model-variants/lite', 'GET', undefined, signal);
        const body = asAcpRecord(await resp.json());
        const data = asAcpRecord(body?.data);
        const models = data?.models;
        if (!Array.isArray(models)) throw lost();
        const effective =
          typeof data?.effectiveModelId === 'string' ? data.effectiveModelId.trim() : '';
        const enabled = new Set<string>();
        let hasAuto = false;
        const disabled = new Set<string>();
        for (const item of models) {
          const model = asAcpRecord(item);
          if (typeof model?.id !== 'string' || !model.id.trim()) continue;
          const id = model.id.trim();
          if (isAuto(id)) hasAuto = true;
          else if (model.disabled === true) disabled.add(id);
          else enabled.add(id);
        }
        if (enabled.size && !isAuto(effective) && (!hasAuto || enabled.has(effective))) {
          this.disabledModels = disabled;
          this.catalogHasAuto = hasAuto;
          return enabled;
        }
        await wait(delay, undefined, { signal });
      }
    } catch {
      throw signal.aborted && this.alive ? timeout() : lost();
    }
  }
  private async send(path: string, method: string, body?: Frame, signal?: AbortSignal) {
    const headers = { ...this.headers };
    if (method === 'GET' && path === '/acp') headers.Accept = 'text/event-stream';
    const response = await fetch(this.server.url + path, {
      method,
      headers,
      redirect: 'error',
      signal: signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 && path.startsWith('/sessions/')) return response;
      throw lost();
    }
    return response;
  }
  private async read(response: Response) {
    if (!response.body) return;
    const sse = response.headers.get('content-type')?.includes('text/event-stream');
    const decoder = new TextDecoder();
    let buffer = '',
      event = '';
    const accept = (text: string) => {
      const msg = asAcpRecord(JSON.parse(text));
      if (!msg || msg.jsonrpc !== '2.0') throw lost();
      this.dispatch(msg);
    };
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      if (sse) {
        let n;
        while ((n = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, n).replace(/\r$/, '');
          buffer = buffer.slice(n + 1);
          if (line.startsWith('data:')) event += line.slice(5).trimStart() + '\n';
          if (event.length > maxBytes) throw lost();
          if (!line && event) {
            accept(event);
            event = '';
          }
        }
      }
      if (buffer.length > maxBytes) throw lost();
    }
    buffer += decoder.decode();
    if (!sse && buffer.trim()) accept(buffer);
    if (sse && event) accept(event);
  }
  private dispatch(msg: Frame) {
    const { method, id, params } = msg;
    if (typeof method === 'string') {
      if (typeof id === 'number' || typeof id === 'string') {
        void this.answer(id, method, params).catch(() => this.disconnect(lost()));
      } else if (method === '_codebuddy.ai/authUrl' && this.authLink) {
        const raw = asAcpRecord(params)?.authUrl;
        if (typeof raw !== 'string' || raw.length > 8192) throw lost();
        const url = new URL(raw);
        const domesticCli =
          url.origin === 'https://copilot.tencent.com' &&
          url.pathname === '/login' &&
          url.searchParams.get('platform') === 'CLI';
        if (
          (!domesticCli && url.origin !== 'https://www.workbuddy.cn') ||
          url.username ||
          url.password
        )
          throw lost();
        this.authLink(url.href);
        delete this.authLink;
      } else {
        const payload = asAcpRecord(params);
        if (
          method === 'session/update' &&
          this.sessionId &&
          payload?.sessionId === this.sessionId
        ) {
          const update = asAcpRecord(payload.update);
          if (
            update?.sessionUpdate === 'current_mode_update' ||
            update?.sessionUpdate === 'mode_update'
          )
            this.observeMode(update.currentModeId);
          if (
            update?.sessionUpdate === 'config_option_update' &&
            Array.isArray(update.configOptions)
          )
            this.observeConfig(update.configOptions);
        }
        this.onNotification?.(method, params);
      }
    } else if (typeof id === 'number') {
      const error = asAcpRecord(msg.error);
      this.pending.get(id)?.finish(error ? rpcError(error) : undefined, msg.result);
    }
  }
  private async answer(id: number | string, method: string, params: unknown) {
    const reply = { jsonrpc: '2.0', id };
    if (method !== 'session/request_permission')
      return this.post({ ...reply, error: { code: -32601, message: 'Unsupported ACP method' } });
    const result = (await this.onServerRequest?.(method, params)) ?? {
      outcome: { outcome: 'cancelled' },
    };
    await this.post({ ...reply, result });
  }
  private async post(frame: Frame) {
    await this.read(await this.send('/acp', 'POST', frame));
  }
  notify(method: string, params?: unknown) {
    void this.post({ jsonrpc: '2.0', method, params }).catch(() => this.disconnect(lost()));
  }
  private verifiedHistory?: string;
  // Some releases accept an unknown ID and initialize an empty session.
  // Validate scope and history before attaching, without reading the transcript.
  async verifyHistory(id: string, expected?: string) {
    if (!id || id === '.' || id === '..') throw new Error('Invalid WorkBuddy session ID');
    if (expected && expected.split(':')[1] !== this.sessionScope(id))
      throw new Error('runtime_session_validation_unavailable');
    const history = await this.send(
      '/sessions/' + encodeURIComponent(id) + '/history',
      'GET',
      undefined,
      AbortSignal.timeout(10000),
    );
    if (history.status === 404) return false;
    await history.body?.cancel();
    this.verifiedHistory = id;
    return true;
  }
  async request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.alive) throw lost();
    // This CLI has no session/close. Each session owns its process; stop() releases it.
    if (method === 'session/close') return {} as T;
    const restoring = method === 'session/load' || method === 'session/resume';
    if (
      restoring &&
      (!this.verifiedHistory || asAcpRecord(params)?.sessionId !== this.verifiedHistory)
    )
      throw new Error('WorkBuddy session not found in this workspace');
    if (method === 'session/new' || restoring) await this.waitForCatalog();
    if (!this.alive) throw lost();
    if (method === 'session/prompt' && !this.modeConfirmed)
      throw new Error('WorkBuddy permission mode unconfirmed');
    const id = ++this.sequence;
    const timer = timeoutMs ? setTimeout(() => this.disconnect(timeout()), timeoutMs) : undefined;
    const post = this.post({ jsonrpc: '2.0', id, method, params }).catch(() => {
      this.disconnect(lost());
    });
    let value: T;
    try {
      value = await new Promise<T>((resolve, reject) => {
        this.pending.set(id, {
          finish: (error, result) => {
            this.pending.delete(id);
            if (error) return reject(error);
            // Record the response synchronously so later notifications on the same
            // SSE stream supersede it in wire order.
            const state = asAcpRecord(result);
            if (method === 'session/new' || restoring) {
              const sid = state?.sessionId ?? asAcpRecord(params)?.sessionId;
              if (typeof sid === 'string') this.sessionId = sid;
              this.observeMode(asAcpRecord(state?.modes)?.currentModeId);
            }
            if (method === 'session/set_mode' && state?.currentModeId !== undefined)
              this.observeMode(state.currentModeId);
            if (Array.isArray(state?.configOptions)) this.observeConfig(state.configOptions);
            else if (
              method === 'session/new' ||
              restoring ||
              method === 'session/set_config_option'
            )
              return reject(new Error('WorkBuddy session configuration unavailable'));
            resolve(result as T);
          },
        });
      });
      if (method === 'session/new' || restoring || method === 'session/set_config_option') {
        await post;
        if (!this.alive) throw this.closeError ?? lost();
      }
    } finally {
      clearTimeout(timer);
    }
    if (method === 'session/set_mode') await this.confirmMode(asAcpRecord(params)?.modeId);
    return value;
  }
  private disconnect(error: Error) {
    if (!this.alive) return;
    this.closeError ??= error;
    this.lifetime.abort();
    for (const item of this.pending.values()) item.finish(error);
    void this.stop();
  }
  stop(reason?: 'runtime_timeout' | 'runtime_connection_lost') {
    return (this.stopping ??= Promise.resolve().then(() => this.shutdown(reason)));
  }
  private async shutdown(reason?: string) {
    if (this.alive && this.headers['acp-connection-id']) {
      try {
        await (
          await this.send('/acp', 'DELETE', undefined, AbortSignal.timeout(1200))
        ).body?.cancel();
      } catch {
        /* The owned process below is also stopped when the connection is already gone. */
      }
    }
    this.disconnect(reason === 'runtime_timeout' ? timeout() : lost());
    await this.server.stop();
  }
}
