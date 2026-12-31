import {
  createHubRelayChannel,
  createExecutorReceiver,
  type ExecutorOptions,
  type Frame,
  type WireChannel,
} from '@hi-harness/secure-transport/client';
import type { DirectAccessTrustMode, SyncServerMessage } from '@hi-harness/contracts';
import {
  createGatewayClient,
  createSyncConnection,
  type ChatTransport,
  type GatewayClient,
  type SyncConnection,
  type SyncOptions,
  type SyncSocket,
  type SyncTransport,
} from '@hi-harness/client-sdk';

const SPKI_FP_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', '::1', 'localhost', '10.0.2.2']);
const URL_PATTERN = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;

export interface ParsedDirectUrl {
  readonly protocol: string;
  readonly host: string;
  readonly hostname: string;
  readonly origin: string;
  readonly href: string;
}

export type DirectTlsTrust =
  | {
      trustMode: 'pin';
      tlsFingerprintSha256: string;
    }
  | {
      trustMode: 'ca';
      tlsFingerprintSha256?: undefined;
    };

export interface NativeTlsRequestOptions {
  requestId: string;
  url: string;
  method: string;
  headers?: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
  bodyFileUri?: string;
  trustMode: DirectAccessTrustMode;
  pinnedFingerprint?: string;
  timeoutMs?: number;
  responseType?: 'text' | 'base64';
  saveToFileUri?: string;
  allowInsecureLoopbackHttp?: boolean;
}

export interface NativeTlsResponse {
  status: number;
  headers: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
  savedFileUri?: string;
}

export interface NativeTlsSocketOpenOptions {
  socketId: string;
  url: string;
  headers?: Record<string, string>;
  trustMode: DirectAccessTrustMode;
  pinnedFingerprint?: string;
  allowInsecureLoopbackHttp?: boolean;
}

export interface NativeTlsEventSubscription {
  remove(): void;
}

export interface NativeDirectTlsModule {
  request(options: NativeTlsRequestOptions): Promise<NativeTlsResponse>;
  cancelRequest(requestId: string): void;
  openSocket(options: NativeTlsSocketOpenOptions): Promise<boolean>;
  sendSocket(socketId: string, text: string): Promise<boolean>;
  closeSocket(socketId: string, code?: number | null, reason?: string | null): void;
  clearTrustSessions(): void;
  addListener(
    eventName: 'onSocketOpen' | 'onSocketMessage' | 'onSocketError' | 'onSocketClose',
    listener: (payload: Record<string, unknown>) => void,
  ): NativeTlsEventSubscription;
}

export class DirectTlsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DirectTlsError';
  }
}

let idCounter = 0;
function nextNativeId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000_000;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export function assertValidDirectTlsTrust(trust: DirectTlsTrust): void {
  if (trust.trustMode === 'pin') {
    if (
      typeof trust.tlsFingerprintSha256 !== 'string' ||
      !SPKI_FP_PATTERN.test(trust.tlsFingerprintSha256)
    ) {
      throw new DirectTlsError(
        'tls_config_error',
        'Pin mode requires a valid 43-character base64url SHA-256 SPKI fingerprint',
      );
    }
    return;
  }
  if (trust.trustMode === 'ca') {
    if (trust.tlsFingerprintSha256 !== undefined) {
      throw new DirectTlsError(
        'tls_config_error',
        'CA trust mode must not specify a pinned fingerprint',
      );
    }
    return;
  }
  throw new DirectTlsError('tls_config_error', 'Unsupported direct-access trust mode');
}

export function parseDirectUrl(rawUrl: string): ParsedDirectUrl {
  const trimmed = rawUrl.trim();
  const match = URL_PATTERN.exec(trimmed);
  if (!match) {
    throw new DirectTlsError('invalid_url', 'Invalid Runtime URL');
  }
  const protocol = `${(match[1] ?? '').toLowerCase()}:`;
  const authority = match[2] ?? '';
  if (!authority) {
    throw new DirectTlsError('invalid_url', 'Invalid Runtime URL');
  }
  if (authority.includes('@')) {
    throw new DirectTlsError('invalid_url', 'Runtime URL must not embed credentials');
  }
  let hostname: string;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 0) throw new DirectTlsError('invalid_url', 'Invalid IPv6 host in URL');
    hostname = authority.slice(0, close + 1).toLowerCase();
  } else {
    const colon = authority.lastIndexOf(':');
    hostname = (colon >= 0 ? authority.slice(0, colon) : authority).toLowerCase();
  }
  if (!hostname || /\s/.test(authority)) {
    throw new DirectTlsError('invalid_url', 'Invalid host in Runtime URL');
  }
  const host = authority.toLowerCase();
  return {
    protocol,
    host,
    hostname,
    origin: `${protocol}//${host}`,
    href: trimmed,
  };
}

export function assertSecureDirectUrl(
  rawUrl: string,
  expectedProtocol: 'https:' | 'wss:',
  allowInsecureLoopbackHttp = false,
): ParsedDirectUrl {
  const parsed = parseDirectUrl(rawUrl);
  if (parsed.protocol === expectedProtocol) return parsed;
  const fallback = expectedProtocol === 'https:' ? 'http:' : 'ws:';
  if (
    allowInsecureLoopbackHttp &&
    parsed.protocol === fallback &&
    LOOPBACK_HOSTS.has(parsed.hostname)
  ) {
    return parsed;
  }
  throw new DirectTlsError(
    'insecure_scheme',
    expectedProtocol === 'https:' ? 'Direct connection requires HTTPS' : 'Direct sync requires WSS',
  );
}

function normalizeHeaders(headersInit?: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headersInit) return result;
  if (typeof (headersInit as { forEach?: unknown }).forEach === 'function') {
    (headersInit as { forEach(cb: (value: string, key: string) => void): void }).forEach(
      (value, key) => {
        result[key] = value;
      },
    );
    return result;
  }
  if (Array.isArray(headersInit)) {
    for (const entry of headersInit) {
      if (Array.isArray(entry) && entry.length >= 2) {
        result[String(entry[0])] = String(entry[1]);
      }
    }
    return result;
  }
  if (typeof headersInit === 'object') {
    for (const [key, value] of Object.entries(headersInit as Record<string, unknown>)) {
      if (value !== undefined) result[key] = String(value);
    }
  }
  return result;
}

function encodeUtf8Bytes(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const low = input.charCodeAt(++i);
      code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

function buildResponseObject(nativeRes: NativeTlsResponse, url: string): Response {
  const headerMap = new Map<string, string>();
  for (const [key, value] of Object.entries(nativeRes.headers ?? {})) {
    headerMap.set(key.toLowerCase(), value);
  }
  const textBody = nativeRes.bodyText ?? '';
  const status = nativeRes.status;
  const ok = status >= 200 && status < 300;

  const headersLike = {
    get(name: string): string | null {
      return headerMap.get(name.toLowerCase()) ?? null;
    },
    has(name: string): boolean {
      return headerMap.has(name.toLowerCase());
    },
    forEach(cb: (value: string, key: string) => void): void {
      headerMap.forEach((value, key) => cb(value, key));
    },
    entries: () => headerMap.entries(),
    keys: () => headerMap.keys(),
    values: () => headerMap.values(),
    [Symbol.iterator]: () => headerMap.entries(),
  } as unknown as Headers;

  return {
    ok,
    status,
    statusText: '',
    url,
    redirected: false,
    type: 'basic',
    headers: headersLike,
    bodyUsed: false,
    body: null,
    async text() {
      return textBody;
    },
    async json() {
      return textBody ? JSON.parse(textBody) : {};
    },
    async arrayBuffer() {
      return encodeUtf8Bytes(textBody).buffer;
    },
    async blob() {
      return new Blob([textBody]);
    },
    async bytes() {
      return encodeUtf8Bytes(textBody);
    },
    clone() {
      return buildResponseObject(nativeRes, url);
    },
  } as unknown as Response;
}

function extractNativeError(error: unknown): DirectTlsError {
  if (error instanceof DirectTlsError) return error;
  const raw = error as { code?: unknown; message?: unknown } | undefined;
  const code = typeof raw?.code === 'string' && raw.code ? raw.code : 'network_error';
  const message =
    typeof raw?.message === 'string' && raw.message
      ? raw.message
      : error instanceof Error
        ? error.message
        : 'Direct TLS request failed';
  return new DirectTlsError(code, message);
}

/**
 * Create a standards-compatible `fetch` adapter backed by native `HhDirectTls`.
 * Enforces strict `pin` vs `ca` trust separation, rejects redirects, and wires `AbortSignal`.
 */
export function createDirectTlsFetchWithNative(
  nativeModule: NativeDirectTlsModule,
  trust: DirectTlsTrust,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    allowInsecureLoopbackHttp?: boolean;
  },
): typeof fetch {
  assertValidDirectTlsTrust(trust);
  const defaultTimeoutMs = options?.timeoutMs ?? 20_000;
  const allowLoopback = options?.allowInsecureLoopbackHttp ?? false;

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string'
        ? input
        : typeof (input as { url?: unknown }).url === 'string'
          ? (input as { url: string }).url
          : String(input);
    assertSecureDirectUrl(url, 'https:', allowLoopback);

    const signal = init?.signal;
    if (signal?.aborted || options?.signal?.aborted) {
      throw new DirectTlsError('aborted', 'Request aborted');
    }

    const requestId = nextNativeId('req');
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = normalizeHeaders(init?.headers);
    let bodyText: string | undefined;
    if (typeof init?.body === 'string') {
      bodyText = init.body;
    } else if (init?.body !== undefined && init?.body !== null) {
      bodyText = String(init.body);
    }

    const onAbort = () => {
      try {
        nativeModule.cancelRequest(requestId);
      } catch {
        // Best-effort cancellation
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const nativeRes = await nativeModule.request({
        requestId,
        url,
        method,
        headers,
        ...(bodyText !== undefined ? { bodyText } : {}),
        trustMode: trust.trustMode,
        ...(trust.trustMode === 'pin' ? { pinnedFingerprint: trust.tlsFingerprintSha256 } : {}),
        timeoutMs: defaultTimeoutMs,
        responseType: 'text',
        allowInsecureLoopbackHttp: allowLoopback,
      });
      if (nativeRes.status >= 300 && nativeRes.status < 400) {
        throw new DirectTlsError(
          'redirect_blocked',
          `HTTP redirects are not allowed for authenticated requests (HTTP ${nativeRes.status})`,
        );
      }
      return buildResponseObject(nativeRes, url);
    } catch (error) {
      const failure = extractNativeError(error);
      // iOS may cancel a server-trust challenge at the URLSession level, without a task ID.
      if (
        trust.trustMode === 'pin' &&
        !signal?.aborted &&
        !options?.signal?.aborted &&
        failure.code === 'aborted'
      ) {
        throw new DirectTlsError('tls_interrupted', 'Pinned TLS connection interrupted');
      }
      throw failure;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      options?.signal?.removeEventListener('abort', onAbort);
    }
  }) as typeof fetch;
}

/**
 * Create a `@hi-harness/client-sdk` `SyncTransport` backed by native `HhDirectTls` WebSocket.
 */
export function createDirectTlsSyncTransportWithNative(
  nativeModule: NativeDirectTlsModule,
  baseUrl: string,
  trust: DirectTlsTrust,
  authOptions: {
    token: string;
    agentId?: string;
    mode?: 'invalidate';
    allowInsecureLoopbackHttp?: boolean;
  },
): SyncTransport {
  assertValidDirectTlsTrust(trust);
  const parsedHttp = assertSecureDirectUrl(
    baseUrl,
    'https:',
    authOptions.allowInsecureLoopbackHttp ?? false,
  );
  const wsOrigin = parsedHttp.origin.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
  const wsUrl = `${wsOrigin}/v1/sync`;
  return (cursor, receiver): SyncSocket => {
    const socket = openNativeSocket<SyncServerMessage>(
      nativeModule,
      wsUrl,
      trust,
      {
        onOpen() {
          socket.send({
            type: 'auth',
            token: authOptions.token,
            ...(authOptions.agentId ? { agentId: authOptions.agentId } : {}),
            ...(authOptions.mode ? { mode: authOptions.mode } : {}),
            ...(cursor ? { cursor } : {}),
          });
        },
        onFrame: receiver.message,
        onError: receiver.error,
        onClose: receiver.close,
      },
      authOptions.allowInsecureLoopbackHttp,
    );
    return { close: socket.close, ping: () => socket.send({ type: 'ping' }) };
  };
}

export function createDirectE2eeChannel(
  nativeModule: NativeDirectTlsModule,
  directUrl: string,
  hostId: string,
  deviceId: string,
  tlsFingerprintSha256?: string,
  signal?: AbortSignal,
): WireChannel {
  const trust: DirectTlsTrust = tlsFingerprintSha256
    ? { trustMode: 'pin', tlsFingerprintSha256 }
    : { trustMode: 'ca' };
  const channel = createHubRelayChannel({
    directUrl,
    hostId,
    deviceId,
    fetchImpl: createDirectTlsFetchWithNative(nativeModule, trust, signal ? { signal } : {}),
  });
  const url = directUrl.replace(/^https:/, 'wss:') + '/v1/e2ee/stream';
  return {
    ...channel,
    openStream: (handlers) => openNativeSocket<Frame>(nativeModule, url, trust, handlers),
  };
}

function openNativeSocket<T>(
  nativeModule: NativeDirectTlsModule,
  wsUrl: string,
  trust: DirectTlsTrust,
  receiver: {
    onOpen(): void;
    onFrame(frame: T): void;
    onError(error: Error): void;
    onClose(code?: number): void;
  },
  allowInsecureLoopbackHttp = false,
) {
  assertSecureDirectUrl(wsUrl, 'wss:', allowInsecureLoopbackHttp);
  const socketId = nextNativeId('ws');
  let closed = false;
  let opened = false;

  const cleanupListeners = () => {
    subOpen.remove();
    subMessage.remove();
    subError.remove();
    subClose.remove();
  };

  const subOpen = nativeModule.addListener('onSocketOpen', (event) => {
    if (event.socketId !== socketId || closed) return;
    opened = true;
    receiver.onOpen();
  });

  const subMessage = nativeModule.addListener('onSocketMessage', (event) => {
    if (event.socketId !== socketId || closed) return;
    try {
      const parsed = JSON.parse(String(event.data ?? '')) as T;
      receiver.onFrame(parsed);
    } catch {
      receiver.onError(new DirectTlsError('invalid_sync_frame', 'Invalid sync message'));
    }
  });

  const subError = nativeModule.addListener('onSocketError', (event) => {
    if (event.socketId !== socketId || closed) return;
    const msg = typeof event.message === 'string' ? event.message : 'WebSocket connection failed';
    receiver.onError(new DirectTlsError('socket_error', msg));
  });

  const subClose = nativeModule.addListener('onSocketClose', (event) => {
    if (event.socketId !== socketId || closed) return;
    closed = true;
    opened = false;
    cleanupListeners();
    receiver.onClose(typeof event.code === 'number' ? event.code : undefined);
  });

  void nativeModule
    .openSocket({
      socketId,
      url: wsUrl,
      trustMode: trust.trustMode,
      ...(trust.trustMode === 'pin' ? { pinnedFingerprint: trust.tlsFingerprintSha256 } : {}),
      allowInsecureLoopbackHttp,
    })
    .catch((err) => {
      if (closed) return;
      closed = true;
      cleanupListeners();
      receiver.onError(extractNativeError(err));
    });

  return {
    close() {
      if (closed) return;
      closed = true;
      opened = false;
      cleanupListeners();
      try {
        nativeModule.closeSocket(socketId, 1000, '');
      } catch {
        // Best-effort close
      }
    },
    send(frame: unknown) {
      if (closed || !opened) return;
      void nativeModule.sendSocket(socketId, JSON.stringify(frame)).catch((err) => {
        if (!closed) receiver.onError(extractNativeError(err));
      });
    },
  };
}

interface MobileExecutorOptions extends ExecutorOptions {
  onClose(retryable?: boolean): void;
}

export interface MobileAuthenticatedTransport extends ChatTransport {
  readonly baseUrl: string;
  readonly transportKind: 'direct' | 'hub' | 'direct-e2ee';
  readonly trust?: DirectTlsTrust;
  openExecutor?(options: MobileExecutorOptions): { close(): void };
  close?(): void;
  readonly gateway: GatewayClient;
  readonly fetch: typeof fetch;
  uploadFile(
    path: string,
    fileUri: string,
    options?: {
      headers?: Record<string, string>;
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<NativeTlsResponse>;
  downloadFile(
    path: string,
    saveToFileUri: string,
    options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<NativeTlsResponse>;
  fetchBinaryBase64(
    path: string,
    options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<NativeTlsResponse>;
}

/**
 * Create a complete authenticated transport for a single `(endpoint, trust, token, agentId)` scope.
 */
export function createAuthenticatedTransportWithNative(
  nativeModule: NativeDirectTlsModule,
  config: {
    baseUrl: string;
    signal?: AbortSignal;
    trust: DirectTlsTrust;
    token: string;
    agentId?: string;
    allowInsecureLoopbackHttp?: boolean;
  },
): MobileAuthenticatedTransport {
  assertValidDirectTlsTrust(config.trust);
  const origin = assertSecureDirectUrl(
    config.baseUrl,
    'https:',
    config.allowInsecureLoopbackHttp ?? false,
  ).origin;

  const pinnedFetch = createDirectTlsFetchWithNative(nativeModule, config.trust, {
    ...(config.signal ? { signal: config.signal } : {}),
    ...(config.allowInsecureLoopbackHttp !== undefined
      ? { allowInsecureLoopbackHttp: config.allowInsecureLoopbackHttp }
      : {}),
  });

  const gateway = createGatewayClient({
    baseUrl: origin,
    token: config.token,
    ...(config.agentId ? { agentId: config.agentId } : {}),
    fetch: pinnedFetch,
  });

  const syncTransport = createDirectTlsSyncTransportWithNative(nativeModule, origin, config.trust, {
    token: config.token,
    ...(config.agentId ? { agentId: config.agentId } : {}),
    mode: 'invalidate',
    ...(config.allowInsecureLoopbackHttp !== undefined
      ? { allowInsecureLoopbackHttp: config.allowInsecureLoopbackHttp }
      : {}),
  });

  const authHeaders = (extra?: Record<string, string>): Record<string, string> => ({
    Authorization: `Bearer ${config.token}`,
    ...(config.agentId ? { 'X-Agent-Id': config.agentId } : {}),
    ...extra,
  });

  const runBinaryRequest = async (
    requestOptions: Omit<NativeTlsRequestOptions, 'requestId' | 'trustMode' | 'pinnedFingerprint'>,
    signal?: AbortSignal,
  ): Promise<NativeTlsResponse> => {
    if (signal?.aborted) {
      throw new DirectTlsError('aborted', 'Request aborted');
    }
    const requestId = nextNativeId('bin');
    const onAbort = () => {
      try {
        nativeModule.cancelRequest(requestId);
      } catch {
        // Ignore
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await nativeModule.request({
        ...requestOptions,
        requestId,
        trustMode: config.trust.trustMode,
        ...(config.trust.trustMode === 'pin'
          ? { pinnedFingerprint: config.trust.tlsFingerprintSha256 }
          : {}),
        allowInsecureLoopbackHttp: config.allowInsecureLoopbackHttp ?? false,
      });
      if (response.status >= 300 && response.status < 400) {
        throw new DirectTlsError(
          'redirect_blocked',
          `HTTP redirects are not allowed (HTTP ${response.status})`,
        );
      }
      return response;
    } catch (error) {
      throw extractNativeError(error);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  };

  return {
    baseUrl: origin,
    transportKind: 'direct',
    trust: config.trust,
    ...(config.agentId && origin.startsWith('https://')
      ? {
          openExecutor(options: MobileExecutorOptions) {
            let retryable = true;
            const receiver = createExecutorReceiver(
              {
                ...options,
                onClose() {
                  socket.close();
                  options.onClose(retryable);
                },
              },
              (frame) => socket.send(frame),
            );
            const socket = openNativeSocket(
              nativeModule,
              origin.replace(/^https:/, 'wss:') + '/v1/devices/executor',
              config.trust,
              {
                onOpen: () =>
                  socket.send({
                    type: 'auth',
                    version: 1,
                    token: config.token,
                    agentId: config.agentId,
                    adapter: options.adapter,
                    platform: options.platform,
                    name: options.name,
                  }),
                onFrame: receiver.message,
                onError: receiver.close,
                onClose(code) {
                  retryable = code !== 1008;
                  receiver.close();
                },
              },
            );
            return receiver;
          },
        }
      : {}),
    gateway,
    fetch: pinnedFetch,
    request: (path, method = 'GET', body) => gateway.request(method, path, body),
    connect(options: SyncOptions): SyncConnection {
      return createSyncConnection(syncTransport, options);
    },
    uploadFile(path, fileUri, options) {
      if (!path.startsWith('/v1/')) {
        throw new DirectTlsError('invalid_request', 'Only /v1/ paths are supported');
      }
      return runBinaryRequest(
        {
          url: origin + path,
          method: 'POST',
          headers: authHeaders({
            'Content-Type': 'application/octet-stream',
            ...options?.headers,
          }),
          bodyFileUri: fileUri,
          timeoutMs: options?.timeoutMs ?? 60_000,
          responseType: 'text',
        },
        options?.signal,
      );
    },
    downloadFile(path, saveToFileUri, options) {
      if (!path.startsWith('/v1/')) {
        throw new DirectTlsError('invalid_request', 'Only /v1/ paths are supported');
      }
      return runBinaryRequest(
        {
          url: origin + path,
          method: 'GET',
          headers: authHeaders(),
          saveToFileUri,
          timeoutMs: options?.timeoutMs ?? 60_000,
        },
        options?.signal,
      );
    },
    fetchBinaryBase64(path, options) {
      if (!path.startsWith('/v1/')) {
        throw new DirectTlsError('invalid_request', 'Only /v1/ paths are supported');
      }
      return runBinaryRequest(
        {
          url: origin + path,
          method: 'GET',
          headers: authHeaders(),
          responseType: 'base64',
          timeoutMs: options?.timeoutMs ?? 30_000,
        },
        options?.signal,
      );
    },
  };
}
