import { createDeviceClient } from '@hi-harness/client-sdk';
import type { MobileNotice } from '@hi-harness/contracts';
import type { ActiveSessionContext } from './connection-manager';
import { iosPushModule } from './ios-push';

const refreshers = new WeakMap<ActiveSessionContext, () => void>();

export function syncDelivered(session: ActiveSessionContext) {
  refreshers.get(session)?.();
}

// Read the OS list on workspace sync, on tap and after a local read. Only the
// authenticated host can turn a reference into a route or confirm a read.
export function watchPushInbox(
  session: ActiveSessionContext,
  open: (notice: MobileNotice) => void,
  onError: (error: unknown) => void,
) {
  const native = iosPushModule();
  if (!native || !('hostId' in session.profile)) return;
  const client = createDeviceClient(session.transport);
  const { deviceId } = session.profile;
  let active = true,
    busy = false,
    rerun = false;
  async function sync() {
    if (!active || !native) return;
    if (busy) {
      rerun = true;
      return;
    }
    busy = true;
    try {
      const pending = await native.pendingOpen(deviceId);
      const delivered = await native.delivered(deviceId);
      const ids = [...new Set(pending ? [pending, ...delivered] : delivered)];
      while (ids.length && active) {
        const { items } = await client.resolvePushNotices(ids.splice(0, 64));
        if (!active) return;
        const target = items.find((row) => row.reference === pending);
        if (target && (await native.finishOpen(deviceId, target.reference)) && active)
          open(target.notice);
        const read = items.filter((row) => row.read).map((row) => row.reference);
        if (active && read.length) await native.clearRead(deviceId, read);
      }
    } catch (error) {
      if (active) onError(error);
    } finally {
      busy = false;
      if (active && rerun) {
        rerun = false;
        void sync();
      }
    }
  }
  const listener = native.addListener('opened', sync);
  refreshers.set(session, sync);
  void sync();
  return () => {
    active = false;
    listener.remove();
    refreshers.delete(session);
  };
}
