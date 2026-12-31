import type { SyncServerMessage } from '@hi-harness/contracts';
import type { SyncTransport } from '@hi-harness/client-sdk';

export function nativeSyncTransport(
  bridge: { postMessage(input: unknown): Promise<unknown> },
  target: EventTarget = window,
  identity?: string,
): SyncTransport {
  return (cursor, receiver) => {
    const id = crypto.randomUUID();
    let closed = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let pingStarted: number | undefined;
    let baseline = false;
    let waiting = false;
    function sendPing() {
      waiting = false;
      pingStarted = performance.now();
      deadline = setTimeout(() => {
        if (!closed && pingStarted !== undefined)
          receiver.error(new Error('Sync heartbeat timed out'));
      }, 10000);
      void bridge
        .postMessage({ method: 'chatSyncPing', id })
        .catch(() => receiver.error(new Error('Native sync connection failed')));
    }
    const receive = (message: Event) => {
      const detail = (
        message as CustomEvent<{ id: string; type: string; event: SyncServerMessage }>
      ).detail;
      if (closed || detail?.id !== id) return;
      if (detail.type === 'message') {
        // With no cursor the server sends ready before awaiting the initial sync cursor.
        const type = detail.event.type;
        if (
          !baseline &&
          (type === 'invalidate' ||
            type === 'snapshot' ||
            type === 'caught_up' ||
            (type === 'ready' && cursor))
        ) {
          baseline = true;
          if (waiting) sendPing();
        }
        if (detail.event.type === 'pong' && pingStarted !== undefined) {
          const elapsed = Math.round(performance.now() - pingStarted);
          clearTimeout(deadline);
          pingStarted = undefined;
          target.dispatchEvent(new CustomEvent('hh-sync-latency', { detail: elapsed }));
        }
        receiver.message(detail.event);
      } else if (detail.type === 'close') receiver.close();
    };
    target.addEventListener('hh-chat-sync', receive);
    void bridge
      .postMessage({
        method: 'chatSyncOpen',
        id,
        ...(identity ? { identity } : {}),
        ...(cursor ? { cursor } : {}),
      })
      .then(() => {
        // React cleanup may run while the native open is still in flight.
        if (closed) void bridge.postMessage({ method: 'chatSyncClose', id }).catch(() => {});
      })
      .catch(() => {
        if (!closed) receiver.error(new Error('Native sync connection failed'));
      });
    return {
      close() {
        clearTimeout(deadline);
        closed = true;
        target.removeEventListener('hh-chat-sync', receive);
        void bridge.postMessage({ method: 'chatSyncClose', id }).catch(() => {});
      },
      ping() {
        if (closed || waiting || pingStarted !== undefined) return;
        if (baseline) sendPing();
        else waiting = true;
      },
    };
  };
}
