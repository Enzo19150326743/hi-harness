import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act } from 'react';
import { ChatMessages } from './chat-messages.js';

test('turn preview width follows available space without invalidating the message history', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window,
    document,
    localStorage: { getItem: () => 'en' },
    getComputedStyle: () => ({ paddingLeft: '0px', scrollPaddingTop: '12px' }),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    cancelAnimationFrame() {},
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(() => act(() => root.unmount()));
  const property = '--chat-turn-preview-width';
  const render = async (width: number) => {
    Object.assign(window, { innerWidth: width });
    await act(() =>
      root.render(
        <ChatMessages
          ref={null}
          composerActions={null}
          conversationId="chat"
          panelOpen={false}
          turns={[{ id: 'one', text: 'Question' }]}
          lastMessageText="Question"
          hasEarlier={false}
          petOverlapComposer={null}
          onReachTop={() => {}}
        >
          <div data-chat-turn="one">Question</div>
        </ChatMessages>,
      ),
    );
    const layout = document.querySelector<HTMLElement>('.chat-messages-layout')!;
    const rail = layout.querySelector<HTMLElement>('.chat-turn-rail')!;
    assert.equal(rail.querySelector('button')?.getAttribute('aria-current'), 'location');
    assert.ok(
      !layout.style.getPropertyValue(property),
      'The width must not cascade into the message viewport',
    );
    return rail.style.getPropertyValue(property);
  };

  assert.equal(await render(240), '200px');
  assert.equal(await render(1000), '300px');
});
