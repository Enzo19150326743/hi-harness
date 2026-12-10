import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeLanguage, t } from '../src/renderer/i18n/locale.js';
import { MemorySettingsPage } from '../src/renderer/pages/memory/memory-settings.js';
import { DesktopToastLayer } from '../src/renderer/ui/result-toast.js';

const routeMissing = { error: 'not_found' };
const embedding = {
  selected: 'keyword',
  active: 'keyword',
  localAvailable: true,
  localReady: false,
  localDownloadBytes: 1024,
};
const graphStatus = (enabled) => ({
  embedding: { state: 'disabled' },
  graph: {
    configuredEnabled: enabled,
    effectiveEnabled: enabled,
    state: enabled ? 'ready' : 'disabled',
  },
});

function section(key) {
  const group = [...document.querySelectorAll('.settings-field-group')].find(
    (element) => element.querySelector('h3')?.textContent === t(key),
  );
  if (!group) throw new Error('Missing settings group: ' + key);
  return group;
}

function expectText(element, key) {
  if (!element.textContent.includes(t(key))) throw new Error('Missing text: ' + key);
}

async function verify(language) {
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  let embeddingResponse = Promise.withResolvers();
  let graphResponse = Promise.withResolvers();
  let graphWrites = 0;
  window.fetch = async (url, options) => {
    switch (url) {
      case '/hh-api/v1/memory-store/embedding/settings':
        return Response.json(...(await embeddingResponse.promise));
      case '/hh-api/v1/memory-store/status':
        return Response.json(...(await graphResponse.promise));
      case '/hh-api/v1/memory-store/graph/settings': {
        const { enabled } = JSON.parse(options.body);
        if (options.method !== 'POST' || enabled !== true)
          throw new Error('Unexpected graph write');
        graphWrites++;
        graphResponse = { promise: Promise.resolve([graphStatus(true)]) };
        return Response.json({ enabled });
      }
      case '/hh-api/v1/chat/memory-documents/generation-config':
        return Response.json({ model: null });
      default:
        return Response.json([]);
    }
  };

  const root = createRoot(document.querySelector('#root'));
  const render = (key) =>
    act(async () =>
      root.render(
        <>
          <MemorySettingsPage key={key} />
          <DesktopToastLayer />
        </>,
      ),
    );
  const graph = () => section('settings.memorySettings.graphExtraction');
  const vector = () => section('settings.embedding.title');
  const graphSwitch = () => graph().querySelector('[role="switch"]');
  const vectorSelect = () => vector().querySelector('[role="combobox"]');
  const retry = (group) =>
    [...group.querySelectorAll('button')].find(
      (button) => button.textContent === t('settings.memorySettings.retryLoad'),
    );
  const visibleToasts = () => document.body.querySelectorAll('[data-slot="toast-title"]');
  try {
    await render('missing');
    expectText(graph(), 'settings.memorySettings.loadingGraphStatus');
    expectText(vector(), 'settings.embedding.loadingSettings');

    await act(async () => {
      graphResponse.resolve([routeMissing, { status: 404 }]);
      embeddingResponse.resolve([routeMissing, { status: 404 }]);
    });
    expectText(graph(), 'settings.memorySettings.graphSettingsUnavailable');
    expectText(vector(), 'settings.embedding.managementUnavailable');
    if (
      graphSwitch() ||
      vectorSelect() ||
      retry(graph()) ||
      retry(vector()) ||
      visibleToasts().length
    )
      throw new Error('Missing optional routes should show only availability information');

    graphResponse = Promise.withResolvers();
    await render('graph-only');
    await act(async () => graphResponse.resolve([graphStatus(false)]));
    if (graphSwitch()?.getAttribute('aria-checked') !== 'false')
      throw new Error('An available but disabled graph should still expose its switch');
    expectText(vector(), 'settings.embedding.managementUnavailable');

    graphResponse = Promise.withResolvers();
    embeddingResponse = Promise.withResolvers();
    await render('failure');
    await act(async () => {
      graphResponse.resolve([{ error: { code: 'unavailable' } }, { status: 503 }]);
      embeddingResponse.resolve([{ error: { code: 'forbidden' } }, { status: 403 }]);
    });
    const errors = [...visibleToasts()].map((element) => element.textContent);
    for (const key of [
      'settings.memorySettings.couldNotLoadGraphStatus',
      'settings.embedding.loadError',
    ])
      if (!errors.includes(t(key))) throw new Error('Missing read-error feedback: ' + key);

    graphResponse = Promise.withResolvers();
    embeddingResponse = Promise.withResolvers();
    await act(async () => {
      retry(graph()).click();
      retry(vector()).click();
    });
    expectText(graph(), 'settings.memorySettings.loadingGraphStatus');
    expectText(vector(), 'settings.embedding.loadingSettings');
    await act(async () => {
      graphResponse.resolve([graphStatus(false)]);
      embeddingResponse.resolve([embedding]);
    });
    expectText(vector(), 'settings.embedding.mode.keyword');
    if (!vectorSelect() || vectorSelect().disabled || retry(graph()) || retry(vector()))
      throw new Error('Successful retry should restore the supported controls');

    await act(async () => graphSwitch().click());
    if (graphWrites !== 1 || graphSwitch().getAttribute('aria-checked') !== 'true')
      throw new Error('Supported graph settings should remain editable');
  } finally {
    await act(async () => root.unmount());
  }
}

window.IS_REACT_ACT_ENVIRONMENT = true;
for (const language of ['zh-CN', 'en']) await verify(language);
document.documentElement.dataset.verification = 'passed';
