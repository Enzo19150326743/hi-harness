import { DesktopToastLayer, FeedbackToast } from '../src/renderer/ui/result-toast.js';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from '../src/renderer/pages/chat/chat';
import { client } from '../src/renderer/host/chat-client';
import { SettingsDetailContext } from '../src/renderer/ui/components';
import { initializeLanguage, t } from '../src/renderer/i18n/locale';
import { SettingsFormDialog } from '../src/renderer/pages/settings/settings-form-dialog';
import { SettingsDialog } from '../src/renderer/pages/settings/settings';

const chat = {
  conversationId: 'fixture',
  profileId: 'codex',
  kind: 'codex',
  purpose: 'main',
  model: { id: 'fixture' },
  messages: [],
  events: [],
  runs: [],
  status: 'running',
  runId: 'run',
  canSend: true,
};
const noop = () => {};
function ChatWithSettings({ initialChat = chat }) {
  const [page, setPage] = useState(null);
  const [models, setModels] = useState(null);
  const [runtime, setRuntime] = useState(null);
  const [host, setHost] = useState(null);
  const close = () => setPage(null);
  return (
    <>
      <button id="open-settings" onClick={() => setPage('about')}>
        Settings
      </button>
      <ChatView
        desktopMain
        agentName="Fixture"
        initialChat={initialChat}
        harnessRevision={0}
        modelSettingsRevision={0}
        modelSettingsContainer={models}
        runtimeSettingsContainer={runtime}
        onOpenSettings={setPage}
      />
      {page && (
        <SettingsDetailContext.Provider value={{ host, closeSettings: close }}>
          <SettingsDialog
            page={page}
            onNavigate={setPage}
            onClose={close}
            extraPages={[]}
            storageSpaceAvailable={false}
            runtimeCountRef={noop}
            detailHostRef={setHost}
          >
            {page === 'models' && <div ref={setModels} />}
            {page === 'runtime' && <div ref={setRuntime} />}
          </SettingsDialog>
        </SettingsDetailContext.Provider>
      )}
    </>
  );
}

const lightweightModels = [
  {
    selection: { configurationId: 'bfc42657-7687-44b4-b997-c983691fc8dd', model: 'flash' },
    label: 'Saved Flash',
  },
  { selection: { profileId: 'codex', model: 'mini' }, label: 'Native Mini' },
  { selection: { accountProviderId: 'edition', model: 'fast' }, label: 'Account Fast' },
];
let titleModel = null;
let availableTitleModels = lightweightModels;
let rejectTitleSave = false;
const titleWrites = [];
client.sidechatTitleSettings = async () => ({ model: titleModel });
client.outputReviewModels = async () => ({ options: availableTitleModels, incomplete: false });
client.saveSidechatTitleSettings = async (input) => {
  if (rejectTitleSave) {
    rejectTitleSave = false;
    throw Error('unavailable');
  }
  titleWrites.push(input);
  titleModel = input.model;
  return input;
};

async function verifyTitleModel(language) {
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  client.profiles = async () => [{ profileId: 'codex', kind: 'codex', availability: 'ready' }];
  client.models = async () => [];
  client.watch = () => ({ close: noop, refresh: noop });
  const label = language === 'en' ? 'Side chat title model' : '旁聊标题模型';
  const follow = language === 'en' ? 'Use the first-turn model' : '使用首轮对话的模型';
  const root = createRoot(document.querySelector('#root'));
  const press = (element) => act(async () => element.click());
  async function open() {
    await press(document.querySelector('#open-settings'));
    await press(
      [...document.querySelectorAll('dialog[open] nav button')].find(
        (button) => button.textContent === t('settings.nav.models'),
      ),
    );
    const row = [...document.querySelectorAll('dialog[open] .settings-form-row')].find(
      (item) => item.querySelector('h3')?.textContent === label,
    );
    if (!row) throw Error('Missing ' + label + ' under Settings → Models');
    const select = row.querySelector('select');
    if (!select) throw Error('Missing model selector');
    return select;
  }
  async function selectOption(select, optionLabel) {
    const choice = [...select.options].find((option) => option.text === optionLabel);
    if (!choice) throw Error('Missing title model choice ' + optionLabel);
    await act(async () => {
      select.value = choice.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  try {
    await act(async () => root.render(<ChatWithSettings />));
    const select = await open();
    if (select.selectedOptions[0]?.text !== follow) throw Error('Missing first-turn model default');
    for (const model of lightweightModels) await selectOption(select, model.label);
    await press(document.querySelector('dialog[open] .settings-heading-actions button'));
    const reopened = await open();
    if (reopened.selectedOptions[0]?.text !== 'Account Fast')
      throw Error('Title model was not restored');
    rejectTitleSave = true;
    await selectOption(reopened, follow);
    if (reopened.selectedOptions[0]?.text !== 'Account Fast')
      throw Error('Unconfirmed save changed the persisted choice');
    await press(document.querySelector('dialog[open] .settings-heading-actions button'));
    availableTitleModels = [];
    const unavailable = await open();
    if (unavailable.selectedOptions[0]?.text !== 'fast')
      throw Error('Missing saved choice when the catalog is empty');
    await selectOption(unavailable, follow);
    const expected = [
      ...lightweightModels.map(({ selection }) => ({ model: selection })),
      { model: null },
    ];
    if (JSON.stringify(titleWrites.splice(0)) !== JSON.stringify(expected))
      throw Error('Incorrect title model save or reset');
  } finally {
    availableTitleModels = lightweightModels;
    await act(async () => root.unmount());
  }
}

async function verify(language, replyAt) {
  window.__hhDesktopLanguage = language;
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  if (document.documentElement.lang !== language) throw new Error('Unexpected display language');
  const probe = Promise.withResolvers();
  client.profiles = () => probe.promise;
  client.watch = () => ({ close: noop, refresh: noop });
  client.models = async () => [];
  client.interrupt = async () => {
    throw new Error('fixture interrupt failed');
  };
  const root = createRoot(document.querySelector('#root'));
  const click = (selector) => act(async () => document.querySelector(selector).click());
  const alerts = (selector) =>
    [...document.querySelectorAll(selector)].map((el) => el.textContent.trim());
  function expectAlerts(selector, expected) {
    const actual = alerts(selector);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(language + ' ' + selector + ': ' + JSON.stringify(actual));
    }
  }
  const settingsAlert =
    'dialog[open] [data-slot="toast"]:not([data-exiting]) [data-slot="toast-title"]';
  const chatAlert =
    'body > [data-slot="toast-region"] [data-slot="toast"]:not([data-exiting]) [data-slot="toast-title"]';
  const warning = t('desktop.chat.selectedAssistantUnavailable');
  const stopError = t('desktop.chat.stopUnconfirmed');
  const close = () => click('dialog[open] .settings-heading-actions button');
  async function openModels() {
    await click('#open-settings');
    if (document.activeElement !== document.querySelector('#settings-title'))
      throw new Error('Settings should focus its title on open');
    const buttons = document.querySelectorAll('.settings-sidebar nav button');
    await act(async () =>
      [...buttons].find((button) => button.textContent === t('settings.nav.models')).click(),
    );
  }
  try {
    await act(async () =>
      root.render(
        <>
          <ChatWithSettings />
          <DesktopToastLayer />
        </>,
      ),
    );
    expectAlerts(chatAlert, []);
    if (replyAt !== 'chat') await openModels();
    if (replyAt === 'after-close') await close();
    await act(async () =>
      probe.resolve([{ profileId: 'codex', kind: 'codex', availability: 'unavailable' }]),
    );
    if (replyAt === 'chat') {
      expectAlerts(chatAlert, [warning]);
      await openModels();
    }
    if (replyAt !== 'after-close') {
      expectAlerts(settingsAlert, [warning]);
      await close();
    }
    if (document.querySelector('dialog[open]')) throw new Error('Settings is still open');
    expectAlerts(chatAlert, []);
    await click('.stop-execution');
    expectAlerts(chatAlert, [stopError]);
    await openModels();
    expectAlerts(settingsAlert, [warning]);
    await close();
    expectAlerts(chatAlert, [stopError]);
  } finally {
    await act(async () => root.unmount());
  }
}

async function verifyMissingRuntime(language) {
  window.__hhDesktopLanguage = language;
  localStorage.setItem('hh.desktop.language', language);
  initializeLanguage();
  client.profiles = async () => [];
  client.mainConversation = async () => undefined;
  client.watch = () => ({ close: noop, refresh: noop });
  const root = createRoot(document.querySelector('#root'));
  try {
    await act(async () =>
      root.render(
        <>
          <ChatWithSettings initialChat={null} />
          <DesktopToastLayer />
        </>,
      ),
    );
    await act(async () => document.querySelector('#open-settings').click());
    const settings = document.querySelector('dialog[open]');
    await act(async () =>
      [...settings.querySelectorAll('nav button')]
        .find((button) => button.textContent === t('settings.nav.runtime'))
        .click(),
    );
    const toast = settings.querySelector('[data-slot="toast"].toast--danger');
    const message = t('desktop.chat.noAssistant');
    if (toast?.querySelector('[data-slot="toast-title"]')?.textContent !== message)
      throw new Error('Runtime settings should show the missing assistant as a danger toast');
    await act(async () => toast.querySelector('[data-slot="toast-close"]').click());
    if (
      settings.querySelector('.settings-body').innerText.includes(message) ||
      settings.querySelector('[data-slot="toast"]:not([data-exiting])')
    )
      throw new Error('Runtime error should disappear when dismissed');
  } finally {
    await act(async () => root.unmount());
  }
}

async function verifyModelDialogReturnFocus() {
  const settings = document.createElement('dialog');
  const back = document.createElement('button');
  const catalog = document.createElement('button');
  settings.append(back, catalog);
  document.body.append(settings);
  settings.showModal();
  // On macOS a pointer can open the catalog while Back still owns keyboard focus.
  back.focus();
  const root = createRoot(document.querySelector('#root'));
  try {
    await act(async () =>
      root.render(
        <SettingsFormDialog title="Models" returnFocusTo={catalog} onClose={noop}>
          Models
        </SettingsFormDialog>,
      ),
    );
    await act(async () => root.render(null));
    if (document.activeElement !== catalog) throw new Error('Focus did not return to the catalog');
  } finally {
    await act(async () => root.unmount());
    settings.close();
    settings.remove();
  }
}

async function verifyToastLifetime() {
  const root = createRoot(document.querySelector('#root'));
  const toast = (variant) =>
    document.querySelector(`[data-slot="toast"].toast--${variant}:not([data-exiting])`);
  try {
    await act(async () =>
      root.render(
        <>
          <DesktopToastLayer />
          <FeedbackToast>Saved</FeedbackToast>
          <FeedbackToast blocking>Permission required</FeedbackToast>
        </>,
      ),
    );
    if (!toast('default') || !toast('danger')) throw new Error('Unexpected toast variants');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5600)));
    if (toast('default') || !toast('danger')) throw new Error('Unexpected toast lifetime');
    await act(async () => toast('danger').querySelector('[data-slot="toast-close"]').click());
    if (toast('danger')) throw new Error('Blocking toast did not dismiss');
  } finally {
    await act(async () => root.unmount());
  }
}

window.IS_REACT_ACT_ENVIRONMENT = true;
await verifyModelDialogReturnFocus();
await verifyToastLifetime();
for (const language of ['zh-CN', 'en']) {
  await verifyTitleModel(language);
  for (const replyAt of ['chat', 'settings', 'after-close']) await verify(language, replyAt);
  await verifyMissingRuntime(language);
}
document.documentElement.dataset.verification = 'passed';
