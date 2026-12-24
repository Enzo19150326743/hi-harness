import { isLocalRegularFile, readOptionalTextFile, writePrivateTextFile } from '@hi-harness/fs';
import { join } from 'node:path';
import {
  ApplicationError,
  type EncryptedRoute,
  type HubAccessSettingsUpdate,
  type AccountRequestContext,
} from '@hi-harness/contracts';
import {
  connectHostToHub,
  formatHubPairingUri,
  relayOrigin,
  type HubState,
} from '@hi-harness/secure-transport';
import { createRemoteHost, type RemoteHost, type RemoteHostOptions } from './remote-host.js';
import type { HubAccessFileConfig } from '../api.js';
import type { DirectAccessManager } from './direct-access.js';
import type { GatewayDependencies } from '@hi-harness/gateway';

export type RemoteAccessManager = Awaited<ReturnType<typeof createRemoteAccessManager>>;
export async function createRemoteAccessManager(
  options: RemoteHostOptions & {
    dataRoot: string;
    config?: HubAccessFileConfig;
    isAccountToken(token: string): boolean;
    direct: DirectAccessManager;
    publicUrl?: string;
  },
) {
  const defaults = options.config ?? {};
  const directory = join(options.dataRoot, 'auth', 'remote-hosts', 'builtin');
  const settingsFile = join(directory, 'hub.json');
  const defaultUrl = defaults.relayUrl ? relayOrigin(defaults.relayUrl, defaults) : '';
  // Keep credentials supplied by deployment configuration out of desktop overrides.
  const saved = await readOptionalTextFile(settingsFile);
  const overrides: HubAccessSettingsUpdate = saved ? JSON.parse(saved) : {};
  let relayUrl = overrides.relayUrl ? relayOrigin(overrides.relayUrl, defaults) : defaultUrl;
  // A deployment-level disable takes precedence over a saved desktop preference.
  const disabledByHost = defaults.enabled === false;
  let enabled = !disabledByHost && (overrides.enabled ?? Boolean(relayUrl));
  let hostToken = overrides.hostToken;
  function tokenFor(url: string, token: string | undefined) {
    const value = token ?? (url === defaultUrl ? defaults.relayToken : undefined);
    if (value && options.isAccountToken(value))
      throw new ApplicationError('invalid_request', 'Use a separate Hub credential');
    return value;
  }
  let generation = 0;
  let pending = Promise.resolve();
  let builtin: RemoteHost | undefined;
  let starting: Promise<RemoteHost> | undefined;
  let agent: ReturnType<typeof connectHostToHub> | undefined;
  let state: HubState = 'disconnected';
  let stopped = false;

  function isRelay(url: string) {
    return url === relayUrl.replace(/^wss:/, 'https:');
  }

  async function encryptedRoutes() {
    const routes: EncryptedRoute[] = [];
    if (agent && relayUrl) routes.push({ transport: 'hub', relayUrl });
    const direct = await options.direct.activeStatus();
    if (direct?.listening)
      for (const directUrl of direct.endpoints) {
        if (isRelay(directUrl)) continue;
        routes.push({
          transport: 'direct-e2ee',
          directUrl,
          ...(direct.trustMode === 'pin' && direct.tlsFingerprintSha256
            ? { tlsFingerprintSha256: direct.tlsFingerprintSha256 }
            : {}),
        });
      }
    if (options.publicUrl && !isRelay(options.publicUrl))
      routes.push({ transport: 'direct-e2ee', directUrl: options.publicUrl });
    return routes;
  }

  // One Runtime-owned endpoint for both paths. A disabled Direct listener never starts a Hub.
  async function ensureHost() {
    if (stopped) throw new ApplicationError('unavailable', 'Runtime is stopping');
    if (builtin) return builtin;
    starting ??= createRemoteHost(directory, {
      ...options,
      createDirectGatewayDependencies: (lookup) => ({
        ...options.createDirectGatewayDependencies(lookup),
        encryptedRoutes,
      }),
    })
      .then((remote) => {
        builtin = remote;
        return remote;
      })
      .finally(() => {
        starting = undefined;
      });
    return starting;
  }

  // A relay's claimed network address cannot block a peer on the local listener.
  const directAddress = (ip: string) => (ip ? 'direct:' + ip : '');
  const encryptedDirect: NonNullable<GatewayDependencies['encryptedDirect']> = {
    async rpc(frame, ip) {
      const { host } = await ensureHost();
      return host.handleRpcEnvelope(
        frame as Parameters<typeof host.handleRpcEnvelope>[0],
        directAddress(ip),
      );
    },
    stream(callbacks) {
      return active().host.attachSyncStream({
        ...callbacks,
        clientIp: directAddress(callbacks.clientIp),
      });
    },
  };
  function stopHub() {
    generation++;
    agent?.close();
    agent = undefined;
    state = 'disconnected';
  }

  function connect(remote: RemoteHost) {
    const current = generation;
    const token = tokenFor(relayUrl, hostToken);
    agent = connectHostToHub({
      relayUrl,
      secureHost: remote.host,
      ...(token ? { relayAuthToken: token } : {}),
      allowInsecureLoopbackHttp: defaults.allowInsecureLoopbackHttp === true,
      onState(value) {
        if (current === generation) state = value;
      },
    });
  }

  function serialize(operation: () => Promise<void>) {
    const result = pending.then(operation);
    pending = result.catch(() => undefined);
    return result;
  }

  function startIfEnabled() {
    return serialize(async () => {
      if (enabled && !agent && relayUrl) connect(await ensureHost());
      else if (options.pushRegistry && (await isLocalRegularFile(join(directory, 'bindings.json'))))
        await ensureHost();
    });
  }

  async function saveHub(update: HubAccessSettingsUpdate) {
    if (stopped) throw new ApplicationError('unavailable', 'Runtime is stopping');
    if (disabledByHost && update.enabled)
      throw new ApplicationError('forbidden', 'Hub access is disabled by the host');
    let url: string;
    try {
      url = relayOrigin(update.relayUrl ?? relayUrl, defaults);
    } catch {
      throw new ApplicationError('invalid_request', 'Invalid Hub origin');
    }
    // A URL edit must never redirect an existing bearer to a different host.
    if (url !== relayUrl && !update.hostToken)
      throw new ApplicationError('invalid_request', 'Enter a new Host Token for this Hub');
    const token = update.hostToken ?? hostToken;
    tokenFor(url, token);
    const nextEnabled = update.enabled ?? enabled;
    const remote = nextEnabled ? await ensureHost() : undefined;
    await writePrivateTextFile(
      settingsFile,
      JSON.stringify({
        enabled: nextEnabled,
        ...(token !== undefined || url !== defaultUrl ? { relayUrl: url } : {}),
        ...(token !== undefined ? { hostToken: token } : {}),
      }) + '\n',
    );
    if (agent && nextEnabled && url === relayUrl && token === hostToken) return;
    stopHub();
    enabled = nextEnabled;
    relayUrl = url;
    hostToken = token;
    if (remote && !stopped) connect(remote);
  }
  function active() {
    if (!builtin || stopped)
      throw new ApplicationError('unavailable', 'Encrypted transport is inactive');
    return builtin;
  }
  async function existingHost() {
    if (!builtin && !starting && !(await isLocalRegularFile(join(directory, 'host.json'))))
      return undefined;
    return ensureHost();
  }
  const management: NonNullable<GatewayDependencies['encryptedDevices']> = {
    get hubEnabled() {
      return enabled;
    },
    hubStatus: () => ({
      enabled,
      relayUrl,
      tokenConfigured: Boolean(hostToken || (relayUrl === defaultUrl && defaults.relayToken)),
      state,
      ...(builtin ? { hostId: builtin.host.hostId } : {}),
    }),
    updateHub: (update) => serialize(() => saveHub(update)),
    async invite(owner, transport, endpoint) {
      if (transport === 'hub') {
        if (!agent || state !== 'connected')
          throw new ApplicationError('unavailable', 'Hub is inactive');
        const invite = await active().invite(owner, {
          relayUrl,
          hostName: options.direct.hostName(),
        });
        return { pairingUri: formatHubPairingUri(invite, defaults), expiresAt: invite.expiresAt };
      }
      if (endpoint && isRelay(endpoint.trim()))
        throw new ApplicationError(
          'invalid_request',
          'Choose a Direct address different from the Hub',
        );
      // Selecting a detected LAN address must not add it to the permanent CLI overrides.
      const detected =
        endpoint && (await options.direct.activeStatus())?.discoveredEndpoints.includes(endpoint);
      const target = await options.direct.pairingTarget(detected ? undefined : endpoint);
      const endpoints = target.endpoints.filter((url) => !isRelay(url));
      const directUrl = detected ? endpoints.find((url) => url === endpoint) : endpoints[0];
      if (!directUrl) throw new ApplicationError('unavailable', 'No HTTPS endpoint available');
      const remote = await ensureHost();
      const invite = await remote.invite(owner, {
        hostName: target.hostName,
        directUrl,
        ...(target.tlsFingerprintSha256
          ? { tlsFingerprintSha256: target.tlsFingerprintSha256 }
          : {}),
      });
      return {
        ...target,
        endpoints,
        pairingUri: formatHubPairingUri(invite),
        expiresAt: invite.expiresAt,
      };
    },
    async profiles(owner) {
      return (await existingHost())?.profiles(owner) ?? new Map();
    },
    async rename(owner, id, alias) {
      return (await ensureHost()).rename(owner, id, alias);
    },
  };
  return {
    startIfEnabled,
    management,
    encryptedDirect,
    async isPairedOwner(owner: AccountRequestContext) {
      return (await existingHost())?.isPairedOwner(owner) ?? false;
    },
    getStatus: () => ({
      enabled: !!agent,
      state,
      connected: state === 'connected',
      hostId: builtin?.host.hostId,
    }),
    forget: (owner: AccountRequestContext, id: string) => builtin?.forget(owner, id),
    async close() {
      stopped = true;
      await pending;
      stopHub();
      await starting?.catch(() => undefined);
      await builtin?.close();
      builtin = undefined;
    },
  };
}
