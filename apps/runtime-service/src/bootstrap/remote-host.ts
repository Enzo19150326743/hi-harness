import { createCipheriv, createDecipheriv, createPrivateKey, sign, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  ApplicationError,
  type AccountRequestContext,
  type RequestContext,
} from '@hi-harness/contracts';
import { readOptionalTextFile, writePrivateTextFile } from '@hi-harness/fs';
import { startHubLoopbackGateway, type GatewayDependencies } from '@hi-harness/gateway';
import type { AccountAuthentication, AuthenticatedSession } from '@hi-harness/identity';
import {
  createSecureHost,
  cleanLabel,
  generateIdentity,
  type Identity,
  type DeviceRegistration,
} from '@hi-harness/secure-transport';
import { pushScope, type createPushRegistry, type PushTarget } from './push-registry.js';
import { bridge } from './remote-bridge.js';

interface Binding {
  tenantId: string;
  accountId: string;
  grantId: string;
  push?: PushTarget;
  sessionId: string;
  device: DeviceRegistration & { alias?: string };
}

export interface RemoteHostOptions {
  accounts: AccountAuthentication;
  pushRegistry?: Pick<ReturnType<typeof createPushRegistry>, 'attach' | 'detach' | 'forgetDevice'>;
  checkDeviceSession(
    session: AuthenticatedSession,
  ): Promise<{ account: AccountRequestContext; device: { deviceId: string } | null }>;
  createDirectGatewayDependencies(
    verifiedKeySession: (handle: string) => Promise<AuthenticatedSession>,
  ): GatewayDependencies;
  syncIntervalMs?: number;
}

// Legacy mobile clients used fixed names. This hint is display-only and never grants access.
function displayPlatform(device: DeviceRegistration) {
  return (
    device.platform ??
    (device.deviceName === 'iPhone'
      ? 'ios'
      : device.deviceName === 'Android Device'
        ? 'android'
        : 'web')
  );
}
function sameOwner(binding: Binding, owner: AccountRequestContext) {
  return (
    binding.tenantId === owner.scope.tenantId &&
    binding.accountId === owner.scope.accountId &&
    owner.principalId === binding.accountId
  );
}
function denied(): never {
  throw Object.assign(
    new ApplicationError('unauthenticated', 'Active device authorization required'),
    { status: 401 },
  );
}

// The whole record is authenticated, including both public keys, the grant, owner and session.
// Never load transport-only trusted-devices.json as an authorization source.
async function bindingStore(directory: string) {
  const identityFile = join(directory, 'host.json');
  const bindingsFile = join(directory, 'bindings.json');
  const saved = await readOptionalTextFile(identityFile);
  const raw = await readOptionalTextFile(bindingsFile);
  if (!saved && raw) throw new Error('Remote host key missing');
  const material: { identity: Identity; key: string } = saved
    ? JSON.parse(saved)
    : {
        identity: await generateIdentity(),
        key: randomBytes(32).toString('base64url'),
      };
  if (!saved) await writePrivateTextFile(identityFile, JSON.stringify(material));
  const key = Buffer.from(material.key, 'base64url');
  const aad = Buffer.from(
    JSON.stringify(['remote-v1', material.identity.signPublic, material.identity.dhPublic]),
  );
  function read(): Binding[] {
    if (!raw) return [];
    const { iv, tag, data } = JSON.parse(raw);
    const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    cipher.setAAD(aad);
    cipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(
      Buffer.concat([cipher.update(Buffer.from(data, 'base64url')), cipher.final()]).toString(),
    );
  }
  return {
    identity: material.identity,
    read,
    async save(bindings: Map<string, Binding>) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      const data = Buffer.concat([
        cipher.update(JSON.stringify([...bindings.values()])),
        cipher.final(),
      ]);
      await writePrivateTextFile(
        bindingsFile,
        JSON.stringify({
          iv: iv.toString('base64url'),
          tag: cipher.getAuthTag().toString('base64url'),
          data: data.toString('base64url'),
        }),
      );
    },
  };
}

export async function createRemoteHost(directory: string, options: RemoteHostOptions) {
  const { accounts } = options;
  const store = await bindingStore(directory);
  const signingKey = createPrivateKey({ key: store.identity.signPrivateJwk, format: 'jwk' });
  const signer = {
    publicKey: store.identity.signPublic,
    sign(message: string) {
      return sign(null, Buffer.from('hh-push-v1\n' + message), signingKey).toString('base64url');
    },
  };
  const bindings = new Map<string, Binding>();
  // Private Gateway handles are random, local to this host and never written to disk.
  const handles = new Map<string, string>();
  const byHandle = new Map<string, string>();
  function bind(binding: Binding) {
    const handle = randomBytes(32).toString('base64url');
    const id = binding.device.deviceId;
    bindings.set(id, binding);
    handles.set(id, handle);
    byHandle.set(handle, id);
    if (displayPlatform(binding.device) === 'ios')
      options.pushRegistry?.attach(handle, {
        signer,
        belongsTo: (ctx) => sameOwner(binding, ctx),
        deviceId: binding.grantId,
        read: () => (handles.get(id) === handle ? bindings.get(id)?.push : undefined),
        async isActive() {
          const current = fromHandle(handle);
          const verified = await verify(current, false);
          const session = await options.checkDeviceSession(verified);
          return (
            verified.device?.platform === 'ios' &&
            session.device?.deviceId === current.grantId &&
            handles.get(id) === handle
          );
        },
        save(next, expected) {
          return serialize(async () => {
            const current = fromHandle(handle);
            if (expected && current.push !== expected) return;
            if (next) await verify(current, false);
            if (!next && !current.push) return;
            const updated = { ...current };
            if (next) updated.push = next;
            else delete updated.push;
            await store.save(new Map(bindings).set(id, updated));
            bindings.set(id, updated);
          });
        },
      });
  }
  function remove(binding: Binding) {
    const id = binding.device.deviceId;
    bindings.delete(id);
    options.pushRegistry?.detach(handles.get(id)!);
    byHandle.delete(handles.get(id)!);
    handles.delete(id);
  }
  function keyOf(device: DeviceRegistration) {
    return { hostId: store.identity.id, signPublic: device.signPublic, dhPublic: device.dhPublic };
  }
  function sessionOf(binding: Binding) {
    return { ...keyOf(binding.device), sessionId: binding.sessionId };
  }
  let stopped = false;
  let writes = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>) {
    const result = writes.then(operation);
    writes = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async function verify(binding: Binding, touch = true) {
    if (!binding.sessionId) denied();
    const session = await accounts.authenticateDeviceKey(sessionOf(binding), { touch });
    const { context, device } = session;
    if (
      stopped ||
      !sameOwner(binding, context) ||
      device?.deviceId !== binding.grantId ||
      device.grantSource !== 'pairing'
    )
      denied();
    return session;
  }
  async function activeBinding(binding: Binding) {
    try {
      await verify(binding, false);
      return true;
    } catch (error) {
      if (error instanceof ApplicationError && error.code === 'unauthenticated' && !stopped)
        return false;
      throw error;
    }
  }
  const records = store.read();
  for (const binding of records) {
    if (!(await activeBinding(binding))) continue;
    bind(binding);
  }
  if (records.length !== bindings.size) await store.save(bindings);
  function lookup(device: DeviceRegistration) {
    const binding = bindings.get(device.deviceId);
    if (
      !binding ||
      device.signPublic !== binding.device.signPublic ||
      device.dhPublic !== binding.device.dhPublic
    )
      denied();
    return binding;
  }
  function fromHandle(handle: string) {
    const binding = bindings.get(byHandle.get(handle) ?? '');
    if (stopped || !binding) denied();
    return binding;
  }
  async function updateProfile(
    binding: Binding,
    changes: Partial<Pick<Binding['device'], 'alias' | 'deviceName' | 'deviceModel'>>,
  ) {
    return serialize(async () => {
      const current = lookup(binding.device);
      if (current.sessionId !== binding.sessionId) denied();
      await verify(current);
      const updated = { ...current, device: { ...current.device, ...changes } };
      await store.save(new Map(bindings).set(current.device.deviceId, updated));
      bindings.set(current.device.deviceId, updated);
      return updated;
    });
  }
  const deps = options.createDirectGatewayDependencies((handle) => verify(fromHandle(handle)));
  const gateway = await startHubLoopbackGateway(
    {
      ...deps,
      accounts: {
        ...deps.accounts!,
        async logout(token) {
          const binding = fromHandle(token);
          await verify(binding);
          await accounts.logoutDeviceKey(sessionOf(binding));
        },
      },
      async updateDeviceProfile(token, body) {
        const binding = fromHandle(token);
        await updateProfile(binding, {
          deviceName: cleanLabel(body.deviceName) || 'Unknown Device',
          ...(body.deviceModel !== undefined ? { deviceModel: cleanLabel(body.deviceModel) } : {}),
        });
        return { ok: true };
      },
    },
    options.syncIntervalMs,
  );
  const host = await createSecureHost({
    hostIdentity: store.identity,
    ...bridge(gateway.url, (id) => handles.get(id) ?? denied()),
    authority: {
      getDevice: (id) => bindings.get(id)?.device,
      async authorize(device) {
        const binding = lookup(device);
        const session = await verify(binding)
          .then(options.checkDeviceSession)
          .catch((error) => {
            if (error instanceof ApplicationError && error.code === 'unauthenticated') denied();
            throw Object.assign(new Error('device_session_unavailable'), { status: 503 });
          });
        if (
          stopped ||
          session.device?.deviceId !== binding.grantId ||
          !sameOwner(binding, session.account) ||
          bindings.get(device.deviceId)?.sessionId !== binding.sessionId
        )
          denied();
      },
      pair(code, device, clientIp) {
        return serialize(async () => {
          if (stopped) denied();
          const previous = bindings.get(device.deviceId);
          if (previous && (await activeBinding(previous))) return false;
          const result = await accounts
            .exchangeKeyPairing({
              pairingCode: code,
              device: { deviceName: device.deviceName, platform: displayPlatform(device) },
              key: keyOf(device),
              clientKey: clientIp,
            })
            .catch((error) => {
              if (error instanceof ApplicationError && error.code === 'pairing_invalid')
                return null;
              throw error;
            });
          if (!result) return false;
          const { owner } = result;
          const binding: Binding = {
            tenantId: owner.scope.tenantId,
            accountId: owner.scope.accountId,
            device,
            grantId: result.device.deviceId,
            sessionId: result.sessionId,
          };
          try {
            if (previous && !sameOwner(previous, owner)) denied();
            await verify(binding).then(options.checkDeviceSession);
            if (previous) {
              // Logout or expiry invalidates a session without removing its device grant.
              // Retire it only after a new single-use pairing, before publishing replacement keys.
              await accounts.revokeDevice(owner, previous.grantId);
              await options.pushRegistry?.forgetDevice(previous.grantId);
              remove(previous);
              host.disconnectDevice(device.deviceId);
            }
            const next = new Map(bindings).set(device.deviceId, binding);
            await store.save(next);
            if (stopped) denied();
            bind(binding);
            return true;
          } catch (error) {
            await accounts.revokeDevice(owner, binding.grantId);
            throw error;
          }
        });
      },
    },
  }).catch(async (error) => {
    await gateway.close();
    throw error;
  });
  function deviceProfile(binding: Binding, owner: RequestContext) {
    const registration = binding.push?.registration;
    const registered = binding.push?.scope === pushScope(owner) && !!registration;
    const kinds = registered && 'v' in registration ? registration.kinds : undefined;
    const { deviceName, deviceId, alias, deviceModel } = binding.device;
    return {
      deviceId: binding.grantId,
      ...(registered ? { mobilePushRegistered: true } : {}),
      ...(kinds ? { mobileReminderKinds: [...kinds] } : {}),
      deviceName,
      online: host.isOnline(deviceId),
      ...(alias !== undefined ? { alias } : {}),
      ...(deviceModel ? { deviceModel } : {}),
    };
  }
  async function forget(owner: AccountRequestContext, grantId: string) {
    return serialize(async () => {
      const entry = [...bindings.values()].find(
        (item) => item.grantId === grantId && sameOwner(item, owner),
      );
      if (!entry) return;
      remove(entry);
      host.disconnectDevice(entry.device.deviceId);
      await store.save(bindings);
    });
  }
  return {
    host,
    forget,
    async isPairedOwner(owner: AccountRequestContext) {
      // Pairing requires both an account and the local host credential. Shared hosts
      // cannot infer a single owner from bindings for different accounts.
      const paired = [...bindings.values()];
      if (!paired.every((binding) => sameOwner(binding, owner))) return false;
      for (const binding of paired) {
        if (await activeBinding(binding)) return true;
      }
      return false;
    },
    invite(owner: RequestContext, input: Parameters<typeof host.createPairInvite>[0]) {
      return serialize(async () => {
        if (stopped) denied();
        const issued = await accounts.createPairing(owner, host.hostId);
        return host.createPairInvite(input, issued);
      });
    },
    profiles(owner: RequestContext) {
      const profiles = new Map<string, ReturnType<typeof deviceProfile>>();
      for (const binding of bindings.values()) {
        if (sameOwner(binding, owner)) profiles.set(binding.grantId, deviceProfile(binding, owner));
      }
      return profiles;
    },
    async rename(owner: RequestContext, id: string, alias: string) {
      const binding = [...bindings.values()].find(
        (item) => item.grantId === id && sameOwner(item, owner),
      );
      if (!binding) return false;
      const updated = await updateProfile(binding, { alias: cleanLabel(alias) });
      return deviceProfile(updated, owner);
    },
    async close() {
      stopped = true;
      for (const handle of byHandle.keys()) options.pushRegistry?.detach(handle);
      byHandle.clear();
      handles.clear();
      host.closeAll();
      await writes;
      await gateway.close();
    },
  };
}
export type RemoteHost = Awaited<ReturnType<typeof createRemoteHost>>;
