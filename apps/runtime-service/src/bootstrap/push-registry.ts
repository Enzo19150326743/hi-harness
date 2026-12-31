import { createHash, randomUUID } from 'node:crypto';
import {
  ApplicationError,
  dataScopeKey,
  mobileReminderDeviceLimit,
  type RequestContext,
  type MobileNotice,
  type PushRegistration,
} from '@hi-harness/contracts';

export type PushTarget = { scope: string; registration: PushRegistration };
export type PushSource = 'mac_test' | 'ios_test' | MobileNotice['kind'];
export type PushTrace = (event: string, fields: Record<string, string | number>) => void;
export type PushSigner = { publicKey: string; sign(message: string): string };
export interface PushProvider {
  reportRead?: (signer: PushSigner, traceId: string) => Promise<number>;
  (data: {
    signer: PushSigner;
    target: PushRegistration;
    binding: string;
    source: PushSource;
    traceId: string;
    thread?: string;
  }): Promise<number>;
}
type Slot = {
  signer: PushSigner;
  deviceId: string;
  belongsTo: (ctx: RequestContext) => boolean;
  read: () => PushTarget | undefined;
  save: (next: PushTarget | undefined, expected?: PushTarget) => Promise<void>;
  isActive: () => Promise<boolean>;
};
const digest = (id: string) => createHash('sha256').update(id).digest('hex');
export const pushScope = (ctx: RequestContext) =>
  JSON.stringify([dataScopeKey(ctx.scope), ctx.principalId]);
function unavailable(): never {
  throw new ApplicationError('unavailable', 'Push service is not configured');
}
function missing(): never {
  throw new ApplicationError('conflict', 'Enable notifications on the selected phone first');
}

// Persistent slots reference the encrypted pairing record. A local handle is only an
// index for the current process. Only the paired host can sign for this slot.
export function createPushRegistry(provider: PushProvider | undefined, trace: PushTrace) {
  const slots = new Map<string, Slot>();

  function remove(session: string) {
    slots.delete(session);
  }
  function current(session: string, slot: Slot, target: PushTarget) {
    const current = slot.read();
    if (slots.get(session) !== slot || !current || current.scope !== target.scope) return false;
    const a = target.registration,
      b = current.registration;
    if (a.token !== b.token) return false;
    if ('v' in a && 'v' in b) return a.installationId === b.installationId && a.appId === b.appId;
    return !('v' in a) && !('v' in b);
  }
  async function send(
    session: string,
    slot: Slot,
    target: PushTarget,
    source: PushSource,
    traceId: string,
    thread?: string,
  ) {
    if (!provider) unavailable();
    if (!current(session, slot, target)) missing();
    if (!slot.signer) throw new ApplicationError('forbidden', 'Encrypted device pairing required');
    const binding = digest(slot.deviceId);
    const fields = { source, traceId, device: binding.slice(0, 12), provider: 'apns' };
    trace('dispatch', fields);
    let status: number;
    try {
      status = await provider({
        signer: slot.signer,
        target: target.registration,
        binding,
        source,
        traceId,
        ...(thread ? { thread } : {}),
      });
    } catch {
      trace('unknown', fields);
      throw new ApplicationError('unknown_outcome', 'Could not confirm push acceptance');
    }
    trace('result', { ...fields, status });
    switch (status) {
      case 200:
        return 'accepted' as const;
      case 202:
        trace('muted_on_device', fields);
        return 'muted' as const;
      case 410:
        if (current(session, slot, target)) await slot.save(undefined, target);
        throw new ApplicationError('conflict', 'APNs rejected this device token');
      case 403:
        throw new ApplicationError(
          'forbidden',
          'Push authorization is no longer valid for this device',
        );
      case 0:
        if (source === 'mac_test' || source === 'ios_test')
          throw new ApplicationError('unavailable', 'Cannot connect to push service');
        return 'retry' as const;
      case 429:
        if (source !== 'mac_test' && source !== 'ios_test') return 'retry' as const;
        throw new ApplicationError('rate_limited', 'Wait before sending another notification');
      default:
        throw new ApplicationError('unavailable', 'Push service did not confirm acceptance');
    }
  }
  function candidates(ctx: RequestContext, devices: string[]) {
    const owner = pushScope(ctx);
    return [...slots].reverse().flatMap(([session, slot]) => {
      if (!devices.includes(slot.deviceId)) return [];
      const target = slot.read();
      return target?.scope === owner ? [{ session, slot, target }] : [];
    });
  }
  async function test(ctx: RequestContext, deviceId: string, session?: string) {
    const source = session ? 'ios_test' : 'mac_test';
    const traceId = randomUUID();
    if (!provider) {
      trace('unconfigured', { source, traceId });
      unavailable();
    }
    for (const entry of candidates(ctx, [deviceId])) {
      if (session && session !== entry.session) continue;
      if (!(await entry.slot.isActive())) continue;
      const delivery = await send(entry.session, entry.slot, entry.target, source, traceId);
      return { traceId, muted: delivery === 'muted' };
    }
    trace('no_registration', { source, traceId, device: digest(deviceId).slice(0, 12) });
    missing();
  }
  return {
    pairedDevices(ctx: RequestContext) {
      const ids = new Set<string>();
      for (const slot of slots.values()) {
        if (slot.belongsTo(ctx)) ids.add(slot.deviceId);
      }
      return [...ids];
    },
    registeredDevices(ctx: RequestContext) {
      const devices = new Set<string>();
      const owner = pushScope(ctx);
      for (const slot of slots.values()) {
        if (slot.read()?.scope === owner) devices.add(slot.deviceId);
        if (devices.size === mobileReminderDeviceLimit) break;
      }
      return [...devices];
    },
    attach(handle: string, slot: Slot) {
      slots.set(digest(handle), slot);
      if (slot.read())
        trace('restored', { device: digest(slot.deviceId).slice(0, 12), provider: 'apns' });
    },
    detach(handle: string) {
      remove(digest(handle));
    },
    async register(
      session: string,
      deviceId: string,
      registration: PushRegistration,
      ctx: RequestContext,
    ) {
      const slot = slots.get(session);
      if (!slot?.signer || slot.deviceId !== deviceId || !slot.belongsTo(ctx))
        throw new ApplicationError('forbidden', 'Encrypted device pairing required');
      const previous = slot.read();
      const next = { scope: pushScope(ctx), registration };
      const same = JSON.stringify(previous) === JSON.stringify(next);
      if (!same) await slot.save(next);
      trace(same ? 'refreshed' : 'registered', {
        device: digest(deviceId).slice(0, 12),
        provider: 'apns',
        version: 'v' in registration ? registration.v : 1,
        traceId: randomUUID(),
      });
    },
    async forgetSession(session: string) {
      const slot = slots.get(session);
      if (!slot) return;
      await slot.save(undefined);
      trace('removed', { device: digest(slot.deviceId).slice(0, 12) });
    },
    async forgetDevice(deviceId: string) {
      for (const [session, slot] of slots)
        if (slot.deviceId === deviceId) {
          remove(session);
        }
      trace('revoked', { device: digest(deviceId).slice(0, 12) });
    },
    test,
    async reportRead(ctx: RequestContext, traceId: string, devices: string[]) {
      if (!provider?.reportRead) return;
      for (const { session, slot, target } of candidates(ctx, devices)) {
        if (!(await slot.isActive()) || !current(session, slot, target)) continue;
        const status = await provider.reportRead(slot.signer, traceId);
        trace('read_receipt', { traceId, status });
        return;
      }
    },
    async prepare(ctx: RequestContext, devices: string[]) {
      const available = candidates(ctx, devices);
      const active = await Promise.allSettled(available.map(({ slot }) => slot.isActive()));
      return async (notice: MobileNotice, selected: string[], id: string) => {
        const tokens = new Set<string>(),
          installs = new Set<string>();
        const accepted: string[] = [],
          retry: string[] = [];
        const thread =
          notice.kind === 'speak' ? digest(digest(id) + '\n' + notice.conversationId) : undefined;
        const results = await Promise.allSettled(
          available.map(async ({ session, slot, target }, i) => {
            const verified = active[i]!;
            if (
              verified.status === 'rejected' ||
              !verified.value ||
              !selected.includes(slot.deviceId) ||
              !current(session, slot, target)
            )
              return;
            // The service filters after submission using the phone's current choice.
            // A concurrent snapshot change must not cancel the host's dispatch.
            const latest = slot.read();
            if (!latest) return;
            const reg = latest.registration;
            const install = 'v' in reg ? reg.appId + '/' + reg.installationId : reg.token;
            if (tokens.has(reg.token) || installs.has(install)) return;
            tokens.add(reg.token);
            installs.add(install);
            const outcome = await send(session, slot, latest, notice.kind, id, thread);
            if (outcome === 'accepted') accepted.push(slot.deviceId);
            if (outcome === 'retry') retry.push(slot.deviceId);
          }),
        );
        if (!tokens.size) trace('no_eligible_device', { source: notice.kind, traceId: id });
        if (results.some((r) => r.status === 'rejected'))
          trace('unconfirmed', { source: notice.kind, traceId: id });
        return { accepted, retry };
      };
    },
  };
}
