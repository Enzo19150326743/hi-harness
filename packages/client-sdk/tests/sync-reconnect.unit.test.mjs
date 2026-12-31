import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createSyncConnection } from '../dist/index.js';
import { watchChat } from '../dist/chat-sync.js';

const caughtUp = (cursor) => ({ type: 'caught_up', cursor });
const failure = (code) => ({ type: 'error', code, message: 'Sync stopped', requestId: 'test' });
const ready = { type: 'ready', protocolVersion: 1, accountId: 'account', agentId: 'default' };

function fixture(t, { beforeReturn, onEvent, ...options } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attempts = [];
  const events = [];
  const states = [];
  const errors = [];
  const connection = createSyncConnection(
    (cursor, receiver) => {
      const attempt = { cursor, receiver, closes: 0, pings: 0 };
      attempts.push(attempt);
      beforeReturn?.(attempt, attempts.length);
      return {
        close: () => attempt.closes++,
        ping: () => attempt.pings++,
      };
    },
    {
      cursor: 'stream:1',
      onState: (state) => states.push(state),
      onError: (error) => errors.push(error.message),
      onEvent(event) {
        events.push(event);
        return onEvent?.(event);
      },
      ...options,
    },
  );
  t.after(() => connection.close());
  return { attempts, connection, events, states, errors };
}

async function advance(t, delay) {
  await setImmediate();
  t.mock.timers.tick(delay);
  await setImmediate();
}

for (const [code, expectedCursor] of [
  ['cursor_expired', undefined],
  ['unavailable', 'stream:2'],
  ['internal_error', 'stream:2'],
]) {
  test(`queued frames after ${code} cannot change the reconnect cursor`, async (t) => {
    const { attempts, connection, events, errors } = fixture(t);
    const committed = caughtUp('stream:2');
    const rejected = failure(code);
    const { receiver } = attempts[0];
    receiver.message(committed);
    receiver.message(rejected);
    receiver.message(caughtUp('stream:99'));
    receiver.close();

    await advance(t, 500);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1].cursor, expectedCursor);
    assert.equal(connection.cursor(), expectedCursor);
    assert.deepEqual(events, [committed, rejected]);
    assert.deepEqual(errors, [code + ': Sync stopped']);
    assert.equal(attempts[0].closes, 1);

    const replacement = caughtUp('replacement:3');
    attempts[1].receiver.message(replacement);
    await setImmediate();
    assert.equal(connection.cursor(), 'replacement:3');
    assert.deepEqual(events, [committed, rejected, replacement]);
  });
}

test('terminal authentication failure drains once and does not reconnect', async (t) => {
  const { attempts, connection, states, events, errors } = fixture(t);
  const denied = failure('unauthenticated');
  const { receiver } = attempts[0];
  receiver.message(denied);
  receiver.message(caughtUp('stream:99'));
  receiver.close();

  await advance(t, 5_000);
  connection.close();
  assert.deepEqual(events, [denied]);
  assert.deepEqual(states, ['connecting', 'disconnected']);
  assert.deepEqual(errors, ['unauthenticated: Sync stopped']);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].closes, 1);
});

for (const signal of ['close', 'error']) {
  test(`a transport which signals ${signal} before returning still releases its socket`, async (t) => {
    const { attempts, connection, errors } = fixture(t, {
      beforeReturn({ receiver }, count) {
        if (count !== 1) return;
        if (signal === 'error') receiver.error(new Error('offline'));
        else receiver.close();
      },
    });
    connection.ping();
    assert.equal(attempts[0].closes, 1);
    assert.equal(attempts[0].pings, 0);

    await advance(t, 500);
    connection.ping();
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1].cursor, 'stream:1');
    assert.equal(attempts[1].pings, 1);
    assert.deepEqual(errors, signal === 'error' ? ['offline'] : []);
  });
}

test('a handshake error and its close schedule just one retry and stop pinging the retired socket', async (t) => {
  const { attempts, connection, errors } = fixture(t);
  const [initial] = attempts;
  connection.ping();
  initial.receiver.error(new Error('handshake failed'));
  initial.receiver.close();
  initial.receiver.error(new Error('duplicate error'));
  connection.ping();

  assert.equal(initial.pings, 1);
  assert.equal(initial.closes, 1);
  await advance(t, 500);
  assert.equal(attempts.length, 2);
  assert.deepEqual(errors, ['handshake failed']);
});

test('reconnect disabled drains accepted frames and releases the connection once', async (t) => {
  const { attempts, connection, states } = fixture(t, { reconnect: false });
  attempts[0].receiver.message(caughtUp('stream:2'));
  attempts[0].receiver.close();

  await advance(t, 5_000);
  connection.close();
  connection.close();

  assert.equal(connection.cursor(), 'stream:2');
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].closes, 1);
  assert.deepEqual(states, ['connecting', 'disconnected']);
});

test('explicit close cancels a scheduled retry and ignores old transport callbacks', async (t) => {
  const { attempts, connection, events, errors, states } = fixture(t);
  attempts[0].receiver.close();
  await setImmediate();
  connection.close();
  connection.close();
  attempts[0].receiver.message(caughtUp('stream:old'));
  attempts[0].receiver.error(new Error('late transport error'));
  await advance(t, 5_000);

  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].closes, 1);
  assert.equal(connection.cursor(), 'stream:1');
  assert.deepEqual(events, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(states, ['connecting', 'reconnecting', 'disconnected']);
});

for (const finish of ['resolve', 'reject']) {
  test(`a consumer that finishes with ${finish} after explicit close stays silent`, async (t) => {
    const work = Promise.withResolvers();
    const { attempts, connection, events, errors, states } = fixture(t, {
      onEvent: () => work.promise,
    });
    const frame = caughtUp('stream:2');
    attempts[0].receiver.message(frame);
    await setImmediate();
    assert.deepEqual(events, [frame]);
    connection.close();
    work[finish](new Error('late consumer error'));
    await advance(t, 5_000);

    assert.equal(connection.cursor(), 'stream:1');
    assert.equal(attempts.length, 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(states, ['connecting', 'disconnected']);
  });
}

test('queue overflow resumes from the last applied frame and drops the pending backlog', async (t) => {
  const work = Promise.withResolvers();
  const { attempts, connection, events, errors } = fixture(t, {
    onEvent: () => work.promise,
  });
  const active = caughtUp('stream:2');
  const { receiver } = attempts[0];
  receiver.message(active);
  await setImmediate();
  for (let index = 0; index < 1_000; index++) {
    receiver.message(caughtUp(`queued:${index}`));
  }
  assert.equal(attempts[0].closes, 0);
  receiver.message(caughtUp('overflow'));
  assert.equal(attempts[0].closes, 1);
  assert.deepEqual(errors, ['Sync consumer is too slow']);

  await advance(t, 5_000);
  assert.equal(attempts.length, 1, 'wait for the active consumer to acknowledge the frame');
  work.resolve();
  await advance(t, 500);
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].cursor, 'stream:2');
  assert.equal(connection.cursor(), 'stream:2');
  assert.deepEqual(events, [active]);
});

test('failed opens back off to five seconds and a ready frame resets the delay', async (t) => {
  const { attempts, states, errors } = fixture(t, {
    beforeReturn(_attempt, count) {
      if (count <= 6) throw new Error('not available');
    },
  });
  for (const [index, delay] of [500, 1_000, 2_000, 4_000, 5_000, 5_000].entries()) {
    await advance(t, delay - 1);
    assert.equal(attempts.length, index + 1);
    await advance(t, 1);
    assert.equal(attempts.length, index + 2);
  }
  assert.equal(errors.length, 6);
  attempts[6].receiver.message(ready);
  await setImmediate();
  assert.equal(states.at(-1), 'connected');
  attempts[6].receiver.close();
  await advance(t, 499);
  assert.equal(attempts.length, 7);
  await advance(t, 1);
  assert.equal(attempts.length, 8);
});

test('manual recovery replaces one socket, retaining only committed cursors and cancelling backoff', async (t) => {
  const { attempts, connection, states } = fixture(t);
  const first = attempts[0];
  first.receiver.message(ready);
  first.receiver.message(caughtUp('stream:2'));
  await setImmediate();
  first.receiver.close();
  await setImmediate();
  connection.reconnectNow();
  assert.equal(first.closes, 1);
  assert.equal(attempts[1].cursor, 'stream:2');
  first.receiver.message(caughtUp('stream:99'));
  attempts[1].receiver.message(ready);
  await advance(t, 6000);
  assert.equal(attempts.length, 2);
  assert.equal(connection.cursor(), 'stream:2');
  assert.equal(states.at(-1), 'connected');
  connection.close();
  connection.reconnectNow();
  assert.equal(attempts.length, 2);
});

test('explicit retry can recover after an auth failure without scheduling automatic auth loops', async (t) => {
  const { attempts, connection, states } = fixture(t);
  attempts[0].receiver.message(failure('unauthenticated'));
  await advance(t, 10000);
  assert.equal(attempts.length, 1);
  assert.equal(states.at(-1), 'disconnected');
  connection.reconnectNow();
  attempts[1].receiver.message(ready);
  await setImmediate();
  assert.equal(states.at(-1), 'connected');
});

for (const state of ['disconnected', 'reconnecting']) {
  test(`reconnecting ignores a snapshot started before ${state}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const first = Promise.withResolvers();
    const seen = [];
    let callbacks;
    let reads = 0;
    const watcher = watchChat(
      {
        connect(options) {
          callbacks = options;
          return { close() {} };
        },
      },
      'chat',
      {
        onState() {},
        onSnapshot(snapshot) {
          seen.push(snapshot.cursor);
        },
      },
      async () => (++reads === 1 ? first.promise : { cursor: 'new' }),
    );
    t.after(() => watcher.close());
    watcher.refresh();
    await advance(t, 25);
    callbacks.onState(state);
    callbacks.onState('connected');
    first.resolve({ cursor: 'old' });
    await advance(t, 25);
    assert.deepEqual(seen, ['new']);
  });
}
