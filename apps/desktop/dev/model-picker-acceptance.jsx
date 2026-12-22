import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ModelPicker } from '../src/renderer/pages/models/model-picker';
import { ChatView } from '../src/renderer/pages/chat/chat';
import { client } from '../src/renderer/host/chat-client';

const profiles = [{ profileId: 'codex', kind: 'codex', hostId: 'local', availability: 'ready' }];
const models = ['carbon', 'neon']
  .map((id) => ({
    id,
    name: id,
    source: 'native',
    reasoningEfforts: ['low', 'high'],
    defaultReasoningEffort: 'high',
  }))
  .concat([{ id: 'single', name: 'single', source: 'native' }]);
const emptyFavorites = { entries: [], toggle: () => {} };
const stub = () => {};

let update;
let calls = [];
function Fixture() {
  const [selected, setSelected] = useState({ id: 'carbon', reasoningEffort: 'low' });
  update = setSelected;
  return (
    <>
      <button id="outside">outside</button>
      <ModelPicker
        profileId="codex"
        kind="codex"
        profiles={profiles}
        catalogs={new Map([['codex', { profileId: 'codex', loading: false, items: models }]])}
        selected={selected}
        scope="main"
        label="Model"
        placeholder="none"
        disabled={false}
        busy={false}
        favorites={emptyFavorites}
        loadProfiles={stub}
        loadCatalog={stub}
        onSelectExecution={(patch) => {
          calls.push(patch);
          if (patch.model) setSelected(patch.model);
        }}
        onSettings={stub}
      />
    </>
  );
}
const root = createRoot(document.getElementById('root'));
const check = (value, message) => {
  if (!value) throw Error(message);
};
const click = async (selector) =>
  act(async () => {
    const e = document.querySelector(selector);
    check(e, selector);
    e.click();
  });
const open = async () =>
  act(async () => {
    const e = document.querySelector('.model-picker-trigger');
    e.focus();
    e.click();
  });
const choice = (name) =>
  [...document.querySelectorAll('.model-picker-choice')].find((e) => e.textContent.includes(name));

await act(async () => root.render(<Fixture />));
await open();
check(!document.querySelector('.model-picker-adjust'), 'no redundant sliders button on rows');
check(!choice('carbon')?.querySelector('small'), 'no redundant effort badge on multi-variant rows');
await act(async () => {
  const carbonChoice = choice('carbon');
  check(carbonChoice, 'carbon choice');
  carbonChoice.focus();
  carbonChoice.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
});
check(
  document.activeElement?.classList.contains('model-picker-level'),
  'ArrowRight focuses reasoning levels',
);
await act(async () => {
  document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }),
  );
});
check(
  document.activeElement?.tagName === 'INPUT',
  'ArrowLeft returns focus to models column search',
);

// Selecting a model commits immediately while keeping the popover open for effort adjustment.
await act(async () => choice('neon').click());
check(
  calls.length === 1 &&
    calls[0].model?.id === 'neon' &&
    calls[0].model?.reasoningEffort === 'low' &&
    Boolean(document.querySelector('.model-picker-panel')),
  'model click commits and keeps popover open',
);
await click('.model-picker-level:last-child');
check(
  calls.length === 2 &&
    calls[1].model?.id === 'neon' &&
    calls[1].model?.reasoningEffort === 'high' &&
    Boolean(document.querySelector('.model-picker-panel')),
  'effort click updates immediately and stays open',
);

// External selection updates must not trigger a reverting callback when dismissing.
calls = [];
await act(async () => update({ id: 'carbon', reasoningEffort: 'low' }));
await click('.model-picker-trigger');
check(
  calls.length === 0 && !document.querySelector('.model-picker-panel'),
  'external update must not revert',
);

// Escape closes the popover cleanly without emitting extra selection calls.
await open();
await act(async () =>
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
);
check(
  calls.length === 0 && !document.querySelector('.model-picker-panel'),
  'escape dismisses popover',
);

// Footer settings button closes popover without emitting extra selection calls.
await open();
await click('.model-picker-footer button');
check(
  calls.length === 0 && !document.querySelector('.model-picker-panel'),
  'settings closes popover',
);

// Selecting a model without reasoning levels omits reasoningEffort.
await open();
await act(async () => choice('single').click());
check(
  calls.length === 1 &&
    calls[0].model?.id === 'single' &&
    !Object.hasOwn(calls[0].model ?? {}, 'reasoningEffort'),
  'single commits without effort',
);

// Disabled models keep focus inside the popover.
const disabledModels = [
  { id: 'unavailable', name: 'unavailable', source: 'native', available: false },
  { id: 'available', name: 'available', source: 'native' },
];
const focusPicker = (options) => (
  <ModelPicker
    profileId="codex"
    kind="codex"
    profiles={profiles}
    catalogs={new Map([['codex', { profileId: 'codex', loading: false, items: options }]])}
    selected={{ id: options[0].id }}
    scope="main"
    label="Model"
    placeholder="none"
    disabled={false}
    busy={false}
    favorites={emptyFavorites}
    loadProfiles={stub}
    loadCatalog={stub}
    onSelectExecution={stub}
    onSettings={stub}
  />
);
await act(async () => root.render(focusPicker(disabledModels)));
await open();
check(
  document.querySelector('.model-picker-panel')?.contains(document.activeElement),
  'focus stays in popover with unavailable selected model',
);
await act(async () => root.render(null));
await act(async () =>
  root.render(focusPicker(disabledModels.map((m) => ({ ...m, available: false })))),
);
await open();
check(
  document.querySelector('.model-picker-panel')?.contains(document.activeElement),
  'all disabled keeps focus in popover',
);

// ChatView optimistic switch and rollback on failure.
await act(async () => root.render(null));
client.profiles = async () => [{ profileId: 'codex', kind: 'codex', availability: 'ready' }];
client.harnessInstallations = async () => ({ codex: true, canManage: true });
client.models = async () => [
  { id: 'first', name: 'First', source: 'native' },
  { id: 'second', name: 'Second', source: 'native' },
];
client.watch = () => ({ close() {}, refresh() {} });
let rejectSwitch;
client.selectRuntime = () =>
  new Promise((resolve, reject) => {
    rejectSwitch = reject;
  });
const chat = {
  conversationId: 'fixture',
  profileId: 'codex',
  kind: 'codex',
  purpose: 'main',
  model: { id: 'first' },
  messages: [],
  events: [],
  runs: [],
  status: 'running',
  runId: 'run',
  canSend: true,
};
await act(async () =>
  root.render(
    <ChatView
      desktopMain
      agentName="Fixture"
      initialChat={chat}
      harnessRevision={0}
      modelSettingsRevision={0}
      onOpenSettings={stub}
    />,
  ),
);
await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
await open();
await act(async () => choice('Second').click());
check(
  document.querySelector('.model-picker-trigger').textContent.includes('Second'),
  'optimistic trigger',
);
await act(async () => rejectSwitch(Error('fixture failure')));
check(
  document.querySelector('.model-picker-trigger').textContent.includes('First'),
  'failed switch reverts trigger',
);
document.documentElement.dataset.verification = 'passed';
