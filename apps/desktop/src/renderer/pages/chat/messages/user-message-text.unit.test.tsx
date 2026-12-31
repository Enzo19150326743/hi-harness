import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act } from 'react';
import { UserMessageText } from './user-message-text.js';

test('a page of user bubbles measures all text before invalidating styles', async () => {
  const { window, document } = parseHTML('<html><body><main></main></body></html>');
  const observed = new Set<Element>();
  let resize: () => void;
  Object.assign(globalThis, {
    window,
    document,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      constructor(callback: (entries: { target: Element }[]) => void) {
        resize = () => callback(Array.from(observed, (target) => ({ target })));
      }
      observe(target: Element) {
        observed.add(target);
      }
      unobserve(target: Element) {
        observed.delete(target);
      }
    },
  });
  const container = document.querySelector('main')!;
  const wrappedCount = () => container.querySelectorAll('[data-multiline]').length;
  let narrow = true;
  const measurements: number[] = [];
  // Stand in for line boxes. A style change between reads can force a recalculation per row.
  Object.assign(document, {
    createRange() {
      return {
        selectNodeContents() {},
        getClientRects() {
          measurements.push(wrappedCount());
          const line = { top: 0, bottom: 10, width: 80, height: 10 };
          return narrow ? [line, { ...line, top: 10, bottom: 20 }] : [line];
        },
      };
    },
  });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <>
        <UserMessageText text="First wrapped message" />
        <UserMessageText text="第二条换行的消息" />
        <UserMessageText text="">
          <button>Attachment</button>
        </UserMessageText>
      </>,
    );
  });
  try {
    resize!();
    assert.equal(wrappedCount(), 2);
    assert.deepEqual(measurements, [0, 0]);
    measurements.length = 0;
    narrow = false;
    resize!();
    assert.equal(wrappedCount(), 0);
    assert.deepEqual(measurements, [2, 2]);
  } finally {
    await act(async () => root.unmount());
  }
  assert.equal(observed.size, 0);
});
