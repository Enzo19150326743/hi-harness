import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act } from 'react';
import { initializeLanguage } from '../../../i18n/locale.js';

test('unchanged message times skip formatting and follow the local calendar, language and time zone', async (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = 'UTC';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2025-01-04T23:59:59Z') });
  const { window, document } = parseHTML('<html><body></body></html>');
  let locale = 'en';
  Object.assign(globalThis, {
    window,
    document,
    screen: {},
    BroadcastChannel: undefined,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: () => locale },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  initializeLanguage();
  const { QuotableMessage } = await import('./message-quote.js');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(() => act(() => root.unmount()));
  const createdAt = '2025-01-04T18:12:00Z';
  const render = async (iso = createdAt) => {
    await act(() =>
      root.render(
        <QuotableMessage
          agentName="Agent"
          message={{ id: 'one', role: 'user', createdAt: iso, text: 'Hello' }}
          enabled
          onJump={() => {}}
          onQuote={() => {}}
        >
          Hello
        </QuotableMessage>,
      ),
    );
    const element = document.querySelector('time')!;
    assert.equal(element.getAttribute('dateTime') ?? element.getAttribute('datetime'), iso);
    return { label: element.textContent, tooltip: element.getAttribute('data-ui-tooltip') };
  };
  const date = new Date(createdAt);
  const clock = () =>
    date.toLocaleTimeString(locale, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  const tooltip = () => date.toLocaleString(locale, { hourCycle: 'h23' });
  const full = () =>
    date.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' }) +
    ' ' +
    clock();
  assert.deepEqual(await render(), { label: clock(), tooltip: tooltip() });
  t.mock.timers.tick(1000);
  assert.deepEqual(await render(), {
    label: date.toLocaleDateString(locale, { weekday: 'short' }) + ' ' + clock(),
    tooltip: tooltip(),
  });
  t.mock.timers.tick(86_400_000);
  const previous = await render();
  assert.deepEqual(previous, { label: full(), tooltip: tooltip() });
  const timeCalls = t.mock.method(Date.prototype, 'toLocaleTimeString');
  const dateCalls = t.mock.method(Date.prototype, 'toLocaleDateString');
  const tooltipCalls = t.mock.method(Date.prototype, 'toLocaleString');
  assert.deepEqual(await render(), previous);
  assert.equal(
    timeCalls.mock.callCount() + dateCalls.mock.callCount() + tooltipCalls.mock.callCount(),
    0,
  );

  locale = 'zh-CN';
  initializeLanguage();
  assert.deepEqual(await render(), { label: full(), tooltip: tooltip() });
  process.env.TZ = 'Asia/Shanghai';
  assert.deepEqual(await render(), { label: full(), tooltip: tooltip() });
  const updated = '2025-01-04T19:13:00Z';
  assert.equal(
    (await render(updated)).tooltip,
    new Date(updated).toLocaleString(locale, { hourCycle: 'h23' }),
  );
});
