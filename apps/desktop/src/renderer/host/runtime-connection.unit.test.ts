import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

test('settings observe one native sync connection with or without a chat', async (t) => {
  const view = new EventTarget();
  let pings = 0;
  const open = new Set<string>();
  const host = {
    async postMessage({ method, id }: { method: string; id: string }) {
      if (method === 'chatSyncOpen') {
        assert.equal(open.size, 0);
        open.add(id);
      }
      if (method === 'chatSyncPing') pings++;
      if (method === 'chatSyncClose') open.delete(id);
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(view, { webkit: { messageHandlers: { hh: host } } }),
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const { client, runtimeConnection } = await import('./chat-client.js');
  const notify = async (type: 'message' | 'close', event: object = { type: 'ready' }) => {
    assert.equal(open.size, 1);
    const [id] = open;
    view.dispatchEvent(new CustomEvent('hh-chat-sync', { detail: { id, type, event } }));
    await setImmediate();
  };
  const unsubscribe = runtimeConnection.subscribe(() => {});
  await notify('message');
  const samples: number[] = [];
  view.addEventListener('hh-sync-latency', (e) => samples.push((e as CustomEvent<number>).detail));
  runtimeConnection.ping();
  assert.equal(pings, 0);
  await notify('message', { type: 'invalidate', cursor: 'base' });
  assert.equal(pings, 1);
  await notify('message', { type: 'pong' });
  await notify('message', { type: 'pong' });
  assert.equal(samples.length, 1);
  assert.ok(samples[0]! >= 0);
  const initial = runtimeConnection.getSnapshot();
  await notify('close');
  assert.equal(runtimeConnection.getSnapshot().reconnecting, true);
  assert.equal(runtimeConnection.isConnected(), false);
  const changes: (string[] | undefined)[] = [];
  view.addEventListener('hh-sidechats-changed', (event) =>
    changes.push((event as CustomEvent<string[]>).detail),
  );
  const chat = client.watch('test', { cursor: 'new-chat', onState() {}, onSnapshot() {} });
  await notify('message');
  assert.deepEqual(runtimeConnection.getSnapshot(), {
    terminal: false,
    reconnecting: false,
    revision: initial.revision + 1,
  });
  assert.equal(runtimeConnection.isConnected(), true);
  assert.deepEqual(changes, [undefined]);
  await notify('message', { type: 'invalidate', cursor: '1', conversationIds: [] });
  await notify('message', { type: 'invalidate', cursor: '2', conversationIds: ['worker'] });
  assert.deepEqual(changes, [undefined, ['worker']]);
  chat.close();
  await notify('message');
  assert.equal(runtimeConnection.getSnapshot().revision, initial.revision + 2);
  await notify('message', { type: 'error', code: 'unauthenticated', message: 'expired' });
  assert.equal(runtimeConnection.getSnapshot().terminal, true);
  runtimeConnection.reconnect();
  assert.equal(runtimeConnection.getSnapshot().terminal, false);
  await notify('message');
  assert.equal(runtimeConnection.isConnected(), true);
  unsubscribe();
  assert.equal(open.size, 0);
  assert.equal(runtimeConnection.isConnected(), false);
});

for (const delay of [9900, 11000]) {
  test(`a ${delay} ms initial cursor delay leaves the full heartbeat timeout after ping`, async (t) => {
    const { nativeSyncTransport } = await import('./native-sync.js');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const target = new EventTarget();
    let id: string | undefined;
    let errors = 0;
    const transport = nativeSyncTransport(
      {
        async postMessage(input) {
          id = (input as { id: string }).id;
        },
      },
      target,
    );
    const socket = transport(undefined, {
      message() {},
      close() {},
      error() {
        errors++;
      },
    });
    t.after(() => socket.close());
    socket.ping();
    t.mock.timers.tick(delay);
    assert.equal(errors, 0);
    target.dispatchEvent(
      new CustomEvent('hh-chat-sync', {
        detail: { id, type: 'message', event: { type: 'invalidate', cursor: 'first' } },
      }),
    );
    t.mock.timers.tick(9999);
    assert.equal(errors, 0);
    t.mock.timers.tick(1);
    assert.equal(errors, 1);
  });
}
