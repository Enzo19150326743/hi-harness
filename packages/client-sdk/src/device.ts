import type {
  AccountSessionView,
  MobileReminderView,
  MobileNotice,
  MobileReminderSettings,
  DeviceGrantView,
  DeviceLoginResult,
  DevicePlatform,
  DirectAccessSettingsUpdate,
  DirectAccessStatusView,
  DirectAccessTrustMode,
  HubAccessSettingsUpdate,
  PairingTicketView,
} from '@hi-harness/contracts';
import type { ChatTransport } from './chat.js';
import { GatewayClientError } from './client.js';
import { createTimeoutSignal, decodeBase64UrlToUtf8 } from './runtime-compat.js';

export interface ParsedPairingTicket {
  version: 1;
  runtimeId: string;
  hostName: string;
  pairingCode: string;
  trustMode: DirectAccessTrustMode;
  tlsFingerprintSha256?: string;
  endpoints: readonly string[];
  expiresAt: string;
}

export interface PairDeviceInput {
  pairingCode: string;
  deviceName: string;
  platform: DevicePlatform;
}

export interface DevicePasswordLoginInput {
  username: string;
  password: string;
  deviceName: string;
  platform: DevicePlatform;
  deviceId?: string;
}

export type DirectTrustTransport =
  | {
      trustMode: 'pin';
      /** Base64url SHA-256 SPKI fingerprint verified by the supplied fetch adapter. */
      tlsFingerprintSha256: string;
      /** Required custom fetch adapter enforcing SPKI public-key pinning for tlsFingerprintSha256. */
      fetch: typeof fetch;
    }
  | {
      trustMode: 'ca';
      /** Standard CA-verified fetch implementation (defaults to globalThis.fetch). */
      fetch?: typeof fetch;
      tlsFingerprintSha256?: never;
    };

export type PairDeviceOptions = DirectTrustTransport & {
  /** Runtime ID expected from the scanned ticket; verified against server response. */
  expectedRuntimeId: string;
  timeoutMs?: number;
  /** Development-only opt-in allowing HTTP exclusively on loopback addresses. */
  allowInsecureLoopbackHttp?: boolean;
};

export type PairWithTicketOptions =
  | {
      /** Required when ticket.trustMode === 'pin': custom fetch bound to SPKI pinning for ticket.tlsFingerprintSha256. */
      fetch: typeof fetch;
      /** Must match ticket.tlsFingerprintSha256 when ticket.trustMode === 'pin'. */
      pinnedFingerprint?: string;
      timeoutMs?: number;
    }
  | {
      fetch?: typeof fetch;
      pinnedFingerprint?: never;
      timeoutMs?: number;
    };

export type LoginDeviceOptions = (
  | DirectTrustTransport
  | {
      trustMode?: undefined;
      fetch?: typeof fetch;
      tlsFingerprintSha256?: undefined;
    }
) & {
  expectedRuntimeId?: string;
  timeoutMs?: number;
  /** Development-only opt-in allowing HTTP exclusively on loopback addresses. */
  allowInsecureLoopbackHttp?: boolean;
};

const SPKI_FP_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

function assertHttpsOrigin(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid pairing endpoint');
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid pairing endpoint URL');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== trimmed ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error('Pairing endpoint must be an exact HTTPS origin');
  }
  return parsed.origin;
}

function assertSecureOnboardingOrigin(baseUrl: string, allowInsecureLoopbackHttp = false): string {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error('Expected HTTPS service URL');
  }
  if (base.username || base.password) {
    throw new Error('Service URL must not embed credentials');
  }
  if (base.protocol === 'https:') {
    return base.origin;
  }
  if (
    allowInsecureLoopbackHttp &&
    base.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(base.hostname.toLowerCase())
  ) {
    return base.origin;
  }
  throw new Error('Direct device authentication requires HTTPS');
}

function resolveTrustFetch(options: {
  trustMode: DirectAccessTrustMode;
  tlsFingerprintSha256?: string | undefined;
  fetch?: typeof fetch | undefined;
}): typeof fetch {
  if (options.trustMode === 'pin') {
    if (
      typeof options.tlsFingerprintSha256 !== 'string' ||
      !SPKI_FP_PATTERN.test(options.tlsFingerprintSha256)
    ) {
      throw new Error('Pin mode requires a valid SHA-256 SPKI fingerprint');
    }
    if (typeof options.fetch !== 'function') {
      throw new Error('Pin mode requires a custom fetch adapter enforcing SPKI public-key pinning');
    }
    return options.fetch;
  }
  if (options.trustMode === 'ca') {
    if (options.tlsFingerprintSha256 !== undefined) {
      throw new Error('CA trust mode must not specify a pinned fingerprint');
    }
    return options.fetch ?? globalThis.fetch;
  }
  throw new Error('Invalid direct-access trust mode');
}

/**
 * Parse and strictly validate an `hhpair://v1?d=...` pairing URI.
 * Enforces strict separation between `pin` (SPKI fingerprint required) and `ca` (no fingerprint).
 */
export function parsePairingUri(uri: string): ParsedPairingTicket {
  const trimmed = uri.trim();
  if (!trimmed.startsWith('hhpair://v1?'))
    throw new Error('Unsupported pairing URI scheme or version');
  const encoded = /^hhpair:\/\/v1\?d=([A-Za-z0-9_-]+)$/.exec(trimmed)?.[1];
  if (!encoded) throw new Error('Invalid pairing URI');
  let raw: unknown;
  try {
    raw = JSON.parse(decodeBase64UrlToUtf8(encoded));
  } catch {
    throw new Error('Invalid pairing payload encoding');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid pairing payload');
  }
  const payload = raw as Record<string, unknown>;
  if (payload['v'] !== 1) throw new Error('Unsupported pairing payload version');
  if (
    Object.keys(payload).some(
      (key) => !['v', 'rid', 'name', 'code', 'trustMode', 'fp', 'eps', 'exp'].includes(key),
    )
  )
    throw new Error('Unexpected pairing field');
  const runtimeId = payload['rid'];
  const hostName = payload['name'];
  const pairingCode = payload['code'];
  const trustMode = payload['trustMode'];
  const fp = payload['fp'];
  const eps = payload['eps'];
  const exp = payload['exp'];

  if (typeof runtimeId !== 'string' || !runtimeId.trim())
    throw new Error('Invalid pairing runtimeId');
  if (typeof hostName !== 'string' || !hostName.trim()) throw new Error('Invalid pairing hostName');
  if (typeof pairingCode !== 'string' || !pairingCode.trim())
    throw new Error('Invalid pairing code');
  if (trustMode !== 'pin' && trustMode !== 'ca') throw new Error('Invalid pairing trustMode');

  let tlsFingerprintSha256: string | undefined;
  if (trustMode === 'pin') {
    if (typeof fp !== 'string' || !SPKI_FP_PATTERN.test(fp)) {
      throw new Error('Pinned pairing ticket requires a valid SHA-256 SPKI fingerprint');
    }
    tlsFingerprintSha256 = fp;
  } else if (fp !== undefined) {
    throw new Error('CA-trusted pairing ticket must not carry a pinned fingerprint');
  }

  if (!Array.isArray(eps) || eps.length === 0) {
    throw new Error('Pairing ticket must include at least one HTTPS endpoint');
  }
  const endpoints = eps.map(assertHttpsOrigin);
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= 0) {
    throw new Error('Invalid pairing expiry timestamp');
  }

  return {
    version: 1,
    runtimeId: runtimeId.trim(),
    hostName: hostName.trim(),
    pairingCode: pairingCode.trim(),
    trustMode,
    ...(tlsFingerprintSha256 ? { tlsFingerprintSha256 } : {}),
    endpoints,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

async function postPublicJson<T>(
  origin: string,
  path: string,
  body: unknown,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<T> {
  const timeout = createTimeoutSignal(timeoutMs);
  try {
    const response = await fetchImpl(origin + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: timeout.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `Redirects are not allowed for direct authentication (HTTP ${response.status})`,
      );
    }
    const result = (await response.json()) as {
      error?: { code?: string; message?: string; requestId?: string };
    };
    if (!response.ok) {
      throw new GatewayClientError(
        response.status,
        result.error?.code ?? 'http_error',
        result.error?.message ?? 'Request failed',
        result.error?.requestId ?? '',
      );
    }
    return result as T;
  } finally {
    timeout.cleanup();
  }
}

/**
 * Exchange a single-use pairing code over HTTPS, enforcing trust-mode transport requirements
 * and verifying that the server's `runtimeId` matches the expected ticket identity.
 */
export async function pairDevice(
  baseUrl: string,
  input: PairDeviceInput,
  options: PairDeviceOptions,
): Promise<DeviceLoginResult> {
  if (!options?.expectedRuntimeId?.trim()) {
    throw new Error('expectedRuntimeId is required when pairing a device');
  }
  const origin = assertSecureOnboardingOrigin(baseUrl, options.allowInsecureLoopbackHttp);
  const fetchImpl = resolveTrustFetch(options);
  const result = await postPublicJson<DeviceLoginResult>(
    origin,
    '/v1/devices/pair',
    input,
    fetchImpl,
    options.timeoutMs ?? 15_000,
  );
  if (result.runtimeId !== options.expectedRuntimeId.trim()) {
    throw new Error(
      `Pairing runtimeId mismatch: expected ${options.expectedRuntimeId.trim()}, received ${result.runtimeId}`,
    );
  }
  return result;
}

/**
 * High-level pairing entry point accepting a parsed `hhpair://v1` ticket.
 * Enforces endpoint membership, expiry check, strict `pin` vs `ca` trust mode, and `runtimeId` match.
 */
export async function pairWithTicket(
  ticket: ParsedPairingTicket,
  endpoint: string,
  device: { deviceName: string; platform: DevicePlatform },
  options: PairWithTicketOptions = {},
): Promise<DeviceLoginResult> {
  if (!ticket.endpoints.includes(endpoint)) {
    throw new Error('Selected endpoint is not listed in the pairing ticket');
  }
  const expiresMs = Date.parse(ticket.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    throw new Error('Pairing ticket has expired');
  }
  const input: PairDeviceInput = {
    pairingCode: ticket.pairingCode,
    deviceName: device.deviceName,
    platform: device.platform,
  };
  if (ticket.trustMode === 'pin') {
    if (!ticket.tlsFingerprintSha256) {
      throw new Error('Pinned pairing ticket is missing tlsFingerprintSha256');
    }
    if (
      options.pinnedFingerprint !== undefined &&
      options.pinnedFingerprint !== ticket.tlsFingerprintSha256
    ) {
      throw new Error('Transport pinnedFingerprint does not match pairing ticket fingerprint');
    }
    if (typeof options.fetch !== 'function') {
      throw new Error('Pin mode requires a custom fetch adapter enforcing SPKI public-key pinning');
    }
    return pairDevice(endpoint, input, {
      trustMode: 'pin',
      tlsFingerprintSha256: ticket.tlsFingerprintSha256,
      fetch: options.fetch,
      expectedRuntimeId: ticket.runtimeId,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
  }
  if (options.pinnedFingerprint !== undefined) {
    throw new Error('CA trust mode must not specify a pinnedFingerprint');
  }
  return pairDevice(endpoint, input, {
    trustMode: 'ca',
    expectedRuntimeId: ticket.runtimeId,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
}

/**
 * Authenticate a remote device with username and password over HTTPS.
 * Defaults to standard CA trust mode; rejects plaintext HTTP unless explicitly allowed on loopback.
 */
export async function loginDevice(
  baseUrl: string,
  input: DevicePasswordLoginInput,
  options: LoginDeviceOptions = {},
): Promise<DeviceLoginResult> {
  const origin = assertSecureOnboardingOrigin(baseUrl, options.allowInsecureLoopbackHttp);
  const trustMode: DirectAccessTrustMode = options.trustMode ?? 'ca';
  const fetchImpl = resolveTrustFetch({
    trustMode,
    tlsFingerprintSha256: options.tlsFingerprintSha256,
    fetch: options.fetch,
  });
  const result = await postPublicJson<DeviceLoginResult>(
    origin,
    '/v1/devices/login',
    input,
    fetchImpl,
    options.timeoutMs ?? 15_000,
  );
  if (options.expectedRuntimeId && result.runtimeId !== options.expectedRuntimeId.trim()) {
    throw new Error(
      `Login runtimeId mismatch: expected ${options.expectedRuntimeId.trim()}, received ${result.runtimeId}`,
    );
  }
  return result;
}

export function createDeviceClient(transport: Pick<ChatTransport, 'request'>) {
  const request = <T>(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown) =>
    transport.request(path, method, body) as Promise<T>;
  return {
    pair: (input: PairDeviceInput) => request<DeviceLoginResult>('/v1/devices/pair', 'POST', input),
    login: (input: DevicePasswordLoginInput) =>
      request<DeviceLoginResult>('/v1/devices/login', 'POST', input),
    session: () => request<AccountSessionView>('/v1/auth/session'),
    updateProfile: (profile: { deviceName: string; deviceModel?: string }) =>
      request<{ ok: true }>('/v1/client/device-profile', 'POST', profile),
    logout: () => request<{ ok: true }>('/v1/auth/logout', 'POST', {}),
    directAccessStatus: () => request<DirectAccessStatusView>('/v1/direct-access/status'),
    updateDirectAccess: (update: DirectAccessSettingsUpdate) =>
      request<DirectAccessStatusView>('/v1/direct-access/settings', 'POST', update),
    updateHubAccess: (hub: HubAccessSettingsUpdate) =>
      request<DirectAccessStatusView>('/v1/direct-access/settings', 'POST', { hub }),
    createPairing: <
      T extends { endpoint?: string; transport?: 'direct-e2ee' } | { transport: 'hub' } = {},
    >(
      input?: T,
    ) =>
      request<
        T extends { transport: 'hub' }
          ? Pick<PairingTicketView, 'pairingUri' | 'expiresAt'>
          : PairingTicketView
      >('/v1/devices/pairing', 'POST', input ?? {}),
    renameDevice: (deviceId: string, alias: string) =>
      request<{
        device:
          | false
          | Pick<DeviceGrantView, 'deviceId' | 'deviceName' | 'alias' | 'deviceModel' | 'online'>;
      }>('/v1/devices/' + encodeURIComponent(deviceId) + '/rename', 'POST', { alias }),
    clearPairing: () => request<{ ok: true }>('/v1/devices/pairing/clear', 'POST', {}),
    testDevicePush: (deviceId: string) =>
      request<
        { accepted: true; traceId: string } | { accepted: false; muted: true; traceId: string }
      >('/v1/devices/push/settings/test', 'POST', {
        deviceId,
      }),
    resolvePushNotices: (ids: string[]) =>
      request<{ items: { reference: string; notice: MobileNotice; read: boolean }[] }>(
        '/v1/devices/push/resolve',
        'POST',
        { ids },
      ),
    pushSettings: () => request<MobileReminderView>('/v1/devices/push/settings'),
    setPushSettings: (settings: MobileReminderSettings) =>
      request<MobileReminderView>('/v1/devices/push/settings', 'POST', settings),
    markItemsRead: (kind: 'progress' | 'todo', ids: string[]) =>
      request<{ ok: true }>('/v1/notifications/items/read', 'POST', { kind, ids }),
    listDevices: () => request<{ items: readonly DeviceGrantView[] }>('/v1/devices'),
    revokeDevice: (deviceId: string) =>
      request<{ revoked: boolean }>(
        `/v1/devices/${encodeURIComponent(deviceId)}/revoke`,
        'POST',
        {},
      ),
  };
}

export type DeviceClient = ReturnType<typeof createDeviceClient>;
