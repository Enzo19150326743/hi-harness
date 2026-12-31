import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { observeVisibleReceipts } from './visible-receipts.js';

function fixture(t: TestContext, send: (ids: string[]) => Promise<void>) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let intersect: (node: HTMLElement, visible: boolean) => void;
  const view = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
    IntersectionObserver: class {
      constructor(notify: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        intersect = (target, isIntersecting) =>
          notify([{ target, isIntersecting, intersectionRect: { height: 20 } as DOMRectReadOnly }]);
      }
      observe() {}
      disconnect() {}
    },
  });
  const page = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    hasFocus: () => true,
  });
  const restore: (() => void)[] = [];
  for (const [name, value] of Object.entries({ window: view, document: page })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    restore.push(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const targets = new Map<HTMLElement, string>();
  const local: string[][] = [];
  const calls: string[][] = [];
  const start = () => {
    const { dispose } = observeVisibleReceipts(
      targets,
      new Set(),
      (ids) => local.push(ids),
      (ids) => {
        calls.push(ids);
        return send(ids);
      },
    );
    return dispose;
  };
  let dispose = start();
  t.after(() => {
    dispose();
    for (const reset of restore) reset();
  });
  return {
    calls,
    local,
    page,
    show(id: string) {
      const node = { isConnected: true } as HTMLElement;
      targets.set(node, id);
      intersect(node, true);
      return () => intersect(node, false);
    },
    replace() {
      dispose();
      targets.clear();
      dispose = start();
    },
    close: () => dispose(),
    async tick(ms: number) {
      t.mock.timers.tick(ms);
      await setImmediate();
    },
  };
}

test('a visible item retries a lost receipt without another intersection or focus event', async (t) => {
  let offline = true;
  const f = fixture(t, async () => {
    if (offline) throw new Error('connection lost');
  });
  f.show('reply');
  await f.tick(150);
  assert.deepEqual(f.calls, [['reply']]);
  offline = false;
  await f.tick(499);
  assert.equal(f.calls.length, 1);
  await f.tick(1);
  assert.deepEqual(f.calls, [['reply'], ['reply']]);
  assert.deepEqual(f.local, [['reply']]);
  window.dispatchEvent(new Event('focus'));
  await f.tick(10_000);
  assert.equal(f.calls.length, 2);
});

test('backoff keeps pending IDs separate from new cards and drops cards no longer visible', async (t) => {
  const f = fixture(t, async (ids) => {
    if (ids.includes('old')) throw new Error('offline');
  });
  const hide = f.show('old');
  f.show('remaining');
  await f.tick(150);
  hide();
  f.show('new');
  await f.tick(150);
  await f.tick(350);
  assert.deepEqual(f.calls, [['old', 'remaining'], ['new'], ['remaining']]);
  assert.deepEqual(f.local, [['old', 'remaining'], ['new']]);
});

test('repeated failures stop after three delayed retries and a hidden page sends nothing', async (t) => {
  const f = fixture(t, async () => {
    throw new Error('offline');
  });
  f.show('task');
  for (const delay of [150, 500, 1000, 2000]) await f.tick(delay);
  await f.tick(60_000);
  assert.equal(f.calls.length, 4);
  f.page.visibilityState = 'hidden';
  f.show('another');
  await f.tick(150);
  assert.equal(f.calls.length, 4);
});

test('changing scope cancels backoff and unmount cancels the new observer too', async (t) => {
  const f = fixture(t, async () => {
    throw new Error('offline');
  });
  f.show('progress');
  await f.tick(150);
  f.replace();
  await f.tick(500);
  assert.equal(f.calls.length, 1);
  f.show('progress');
  await f.tick(150);
  f.close();
  await f.tick(500);
  assert.equal(f.calls.length, 2);
});

test('a late failure from a previous scope cannot retry or invalidate a new receipt', async (t) => {
  let reject!: (error: Error) => void;
  const first = new Promise<void>((_, fail) => {
    reject = fail;
  });
  let attempts = 0;
  const f = fixture(t, async () => {
    if (++attempts === 1) return first;
  });
  f.show('same-id');
  await f.tick(150);
  f.replace();
  f.show('same-id');
  await f.tick(150);
  reject(new Error('old connection lost'));
  await f.tick(0);
  window.dispatchEvent(new Event('focus'));
  await f.tick(5_000);
  assert.equal(f.calls.length, 2);
});
