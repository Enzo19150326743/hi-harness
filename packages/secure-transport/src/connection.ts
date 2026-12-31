import type { AccountSessionView, EncryptedRoute } from '@hi-harness/contracts';
import {
  createGatewayClient,
  GatewayClientError,
  type ChatTransport,
  type SyncOptions,
} from '@hi-harness/client-sdk';
import { createSecureTransport, type RawRequest, type RawResponse, pairDevice } from './client.js';
import { computeIdentityId, type DeviceIdentity } from './crypto.js';
import { relayOrigin, parseHubPairingUri, encryptedRoutes, type RelayPolicy } from './pairing.js';
import { createAutoChannel, createHubRelayChannel, type WireChannel } from './wire-channel.js';

export function profileIdFor(runtimeId: string, accountId: string) {
  return runtimeId + '::' + accountId;
}

// A QR authenticates the host. Only the authenticated Runtime determines the account and grant.
export interface EncryptedProfile {
  profileId: string;
  runtimeId: string;
  accountId: string;
  deviceId: string;
  keyId: string;
  hostId: string;
  hostSignPublic: string;
  hostDhPublic: string;
  encryptedRoutes: readonly EncryptedRoute[];
}

export function bindEncryptedProfile(
  profile: Pick<EncryptedProfile, 'hostId' | 'hostSignPublic' | 'hostDhPublic'> &
    Partial<Pick<EncryptedProfile, 'accountId' | 'runtimeId' | 'deviceId' | 'keyId'>>,
  session: AccountSessionView,
  existing?: Pick<EncryptedProfile, 'hostId' | 'hostSignPublic' | 'hostDhPublic'>,
  policy: RelayPolicy = {},
): EncryptedProfile {
  const { runtimeId, account, device } = session;
  const keyId = profile.keyId ?? profile.deviceId;
  if (
    !runtimeId ||
    !account?.accountId ||
    !device?.deviceId ||
    !keyId ||
    (profile.accountId && profile.accountId !== account.accountId) ||
    (profile.keyId && (profile.runtimeId !== runtimeId || profile.deviceId !== device.deviceId))
  )
    throw Error('Encrypted session identity changed');
  if (
    existing &&
    (existing.hostId !== profile.hostId ||
      existing.hostSignPublic !== profile.hostSignPublic ||
      existing.hostDhPublic !== profile.hostDhPublic)
  )
    throw Error('Runtime key changed');
  return {
    runtimeId,
    accountId: account.accountId,
    deviceId: device.deviceId,
    keyId,
    profileId: profileIdFor(runtimeId, account.accountId),
    hostId: profile.hostId,
    hostSignPublic: profile.hostSignPublic,
    hostDhPublic: profile.hostDhPublic,
    encryptedRoutes: encryptedRoutes(session.encryptedRoutes, policy),
  };
}

interface Endpoint {
  directUrl?: string;
  relayUrl?: string;
  tlsFingerprintSha256?: string;
}
type DirectChannelFactory = (
  url: string,
  hostId: string,
  deviceId: string,
  pin?: string,
) => WireChannel;
interface ChannelOptions extends RelayPolicy {
  directChannel?: DirectChannelFactory;
}
function openChannel(
  endpoint: Endpoint & { hostId: string },
  deviceId: string,
  options: ChannelOptions,
) {
  const { hostId, directUrl, relayUrl, tlsFingerprintSha256 } = endpoint;
  if (directUrl !== undefined && (relayUrl !== undefined || !directUrl.startsWith('https://')))
    throw new Error('invalid_direct_origin');
  const baseUrl = relayOrigin(directUrl ?? relayUrl ?? '', options).replace(/^ws/, 'http');
  if (directUrl && options.directChannel) {
    return {
      baseUrl,
      channel: options.directChannel(baseUrl, hostId, deviceId, tlsFingerprintSha256),
    };
  }
  if (tlsFingerprintSha256) throw new Error('Direct TLS pinning unavailable');
  const channel = createHubRelayChannel({
    hostId,
    deviceId,
    ...(directUrl ? { directUrl: baseUrl } : { relayUrl: baseUrl }),
    allowInsecureLoopbackHttp: options.allowInsecureLoopbackHttp === true,
  });
  return { channel, baseUrl };
}
export interface EncryptedConnection extends ChannelOptions, Endpoint {
  encryptedRoutes?: readonly EncryptedRoute[];
  hostId: string;
  hostSignPublic: string;
  deviceIdentity: DeviceIdentity;
  agentId?: string;
}
export async function pairEncryptedDevice<D extends DeviceIdentity>(
  uri: string,
  options: ChannelOptions & {
    deviceIdentity: D;
    deviceModel?: string;
    deviceName?: string;
    platform?: 'ios' | 'android' | 'web' | 'desktop';
    signal?: AbortSignal;
  },
) {
  const invite = parseHubPairingUri(uri.trim(), options);
  const deviceIdentity = options.deviceIdentity;
  const { channel, baseUrl } = openChannel(invite, deviceIdentity.id, options);
  const paired = await pairDevice({
    ...invite,
    deviceIdentity,
    channel,
    ...(options.deviceModel ? { deviceModel: options.deviceModel } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.deviceName ? { deviceName: options.deviceName } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return {
    ...paired,
    deviceIdentity,
    hostName: invite.hostName,
    baseUrl,
    ...(invite.directUrl ? { directUrl: baseUrl } : { relayUrl: baseUrl }),
    ...(invite.tlsFingerprintSha256 ? { tlsFingerprintSha256: invite.tlsFingerprintSha256 } : {}),
  };
}

function gatewayError(error: unknown): never {
  if (error instanceof GatewayClientError) throw error;
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  // A host restart invalidates the RPC session without revoking the device.
  if (code === 'session_unknown')
    throw new GatewayClientError(503, code, 'E2EE session expired. Retry the request.', '');
  if (code === 'untrusted_device' || (status === 401 && !code))
    throw new GatewayClientError(401, 'device_revoked', 'device_revoked', '');
  if (status)
    throw new GatewayClientError(
      status,
      code ?? 'http_error',
      error instanceof Error ? error.message : 'E2EE request failed',
      '',
    );
  throw error;
}

export async function createEncryptedTransport(config: EncryptedConnection) {
  const { hostId, hostSignPublic, deviceIdentity, agentId } = config;
  if ((await computeIdentityId(hostSignPublic)) !== hostId) throw new Error('host_id_mismatch');
  const { channel: primary, baseUrl } = openChannel(config, deviceIdentity.id, config);
  const channels = [primary];
  const addresses = [baseUrl];
  function addRoutes(routes: readonly EncryptedRoute[]) {
    for (const route of encryptedRoutes(routes, config)) {
      const endpoint =
        route.transport === 'hub'
          ? { relayUrl: route.relayUrl }
          : {
              directUrl: route.directUrl,
              ...(route.tlsFingerprintSha256
                ? { tlsFingerprintSha256: route.tlsFingerprintSha256 }
                : {}),
            };
      const url = relayOrigin(
        route.transport === 'hub' ? route.relayUrl : route.directUrl,
        config,
      ).replace(/^ws/, 'http');
      if (
        channels.some(
          (c, i) =>
            addresses[i] === url && (c.kind === 'hub_relay') === (route.transport === 'hub'),
        )
      )
        continue;
      if (route.transport === 'direct-e2ee' && route.tlsFingerprintSha256 && !config.directChannel)
        continue;
      const alternative = openChannel({ ...endpoint, hostId }, deviceIdentity.id, config);
      channels.push(alternative.channel);
      addresses.push(alternative.baseUrl);
    }
  }
  addRoutes(config.encryptedRoutes ?? []);
  const channel = createAutoChannel(channels);
  const secure = await createSecureTransport({
    channel,
    hostId,
    hostSignPublic,
    deviceIdentity,
    ...(agentId ? { agentId } : {}),
    syncMode: 'invalidate',
  }).catch(gatewayError);

  function forAgent(agentId?: string) {
    const { chat, openExecutor } = secure.forAgent(agentId);
    async function raw(
      input: RawRequest,
      options?: { signal?: AbortSignal | null; timeoutMs?: number },
    ): Promise<RawResponse> {
      if (!input.path.startsWith('/v1/')) throw new Error('Only /v1/ paths are supported');
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (options?.signal?.aborted) throw new Error('Request aborted');
      options?.signal?.addEventListener('abort', abort);
      const timeout = setTimeout(abort, options?.timeoutMs ?? 60000);
      try {
        const headers = new Headers(input.headers);
        headers.delete('Authorization');
        if (agentId) headers.set('X-Agent-Id', agentId);
        else headers.delete('X-Agent-Id');
        const entries: Record<string, string> = {};
        headers.forEach((value, key) => {
          entries[key] = value;
        });
        const result = await secure.requestRaw({ ...input, headers: entries }, controller.signal);
        if (result.status === 401)
          throw new GatewayClientError(401, 'device_revoked', 'device_revoked', '');
        return result;
      } catch (error) {
        return gatewayError(error);
      } finally {
        clearTimeout(timeout);
        options?.signal?.removeEventListener('abort', abort);
      }
    }

    // The SDK's HTTP adapter never contacts the relay directly. Its bearer placeholder is discarded.
    const encryptedFetch: typeof fetch = async (input, init) => {
      const request = typeof input === 'object' && 'url' in input ? input : undefined;
      const url = request?.url ?? String(input);
      if (!url.startsWith(baseUrl + '/v1/')) throw new Error('Invalid E2EE request origin');
      const method = init?.method ?? request?.method ?? 'GET';
      if (method !== 'GET' && method !== 'POST') throw new Error('Unsupported E2EE request method');
      const body = init?.body ?? (request && method === 'POST' ? await request.text() : undefined);
      if (body !== undefined && typeof body !== 'string')
        throw new Error('Use uploadFile for binary data');
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? request?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const result = await raw(
        {
          method,
          path: url.slice(baseUrl.length),
          headers,
          ...(body !== undefined ? { bodyText: body } : {}),
          responseType: 'text',
        },
        { signal: init?.signal ?? request?.signal ?? null },
      );
      return new Response(result.bodyText || null, {
        status: result.status,
        headers: result.headers,
      });
    };
    const connect = (options: SyncOptions) => chat.connect!(options);
    const gateway = {
      ...createGatewayClient({
        baseUrl,
        token: '',
        fetch: encryptedFetch,
        ...(agentId ? { agentId } : {}),
      }),
      connect,
    };
    const request: ChatTransport['request'] = (path, method, body) =>
      chat.request(path, method, body).catch(gatewayError);
    return { gateway, openExecutor, fetch: encryptedFetch, request, connect, raw };
  }
  return {
    ...forAgent(agentId),
    baseUrl,
    forAgent,
    addRoutes,
    close: secure.close,
    get transportKind(): 'hub' | 'direct-e2ee' {
      return channel.kind === 'hub_relay' ? 'hub' : 'direct-e2ee';
    },
    get activeUrl() {
      return addresses[channel.activeIndex] ?? baseUrl;
    },
  };
}
