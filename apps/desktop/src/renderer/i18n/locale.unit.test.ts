import assert from 'node:assert/strict';
import test from 'node:test';
import { en, zhCN, type MessageKey } from './locale-messages.js';
import {
  connectionAccountLabel,
  desktopAgentName,
  desktopLanguage,
  initializeLanguage,
  modelUsageGroupTitle,
  preferredDesktopLanguage,
  saveDesktopLanguage,
  t,
} from './locale.js';

const parameters = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort();

test('English messages preserve the named parameters of the Chinese messages', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zhCN).sort());
  for (const key of Object.keys(zhCN) as MessageKey[]) {
    assert.ok(en[key].trim(), key);
    assert.doesNotMatch(en[key], /\p{Script=Han}/u, key);
    assert.deepEqual(parameters(en[key]), parameters(zhCN[key]), key);
  }
});

test('the assistant assignee label interpolates the assistant name in both languages', () => {
  assert.deepEqual(parameters(zhCN['desktop.task.assistant']), ['{name}']);
  assert.deepEqual(parameters(en['desktop.task.assistant']), ['{name}']);
  assert.deepEqual(parameters(zhCN['desktop.task.mine']), []);
  assert.deepEqual(parameters(en['desktop.task.mine']), []);
});

test('system language supplies the default and saved changes apply immediately', async (context) => {
  const nativeWindow = {
    navigator: { language: 'zh-Hant-TW' },
    __hhDesktopLanguage: undefined as unknown,
    webkit: {
      messageHandlers: {
        hh: { postMessage: context.mock.fn(async (_input: unknown) => null) },
      },
    },
  };
  const documentElement = { lang: '' };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: nativeWindow });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement },
  });
  try {
    for (const value of [undefined, '', 'unsupported']) {
      nativeWindow.__hhDesktopLanguage = value;
      initializeLanguage();
      assert.equal(desktopLanguage(), 'zh-CN');
      assert.equal(preferredDesktopLanguage(), 'zh-CN');
      assert.equal(documentElement.lang, 'zh-CN');
      assert.equal(t('settings.nav.general'), '通用');
      assert.equal(desktopAgentName({ name: 'HH', usesDefaultName: true }), '小嗨');
      assert.equal(desktopAgentName({ name: 'HH' }), 'HH');
    }
    nativeWindow.navigator.language = 'de-DE';
    initializeLanguage();
    assert.equal(desktopLanguage(), 'en');
    nativeWindow.__hhDesktopLanguage = 'zh-CN';
    initializeLanguage();
    assert.equal(desktopLanguage(), 'zh-CN');
    assert.equal(nativeWindow.webkit.messageHandlers.hh.postMessage.mock.callCount(), 0);

    await saveDesktopLanguage('en');
    assert.deepEqual(nativeWindow.webkit.messageHandlers.hh.postMessage.mock.calls[0]?.arguments, [
      { method: 'setDesktopLanguage', locale: 'en' },
    ]);
    assert.equal(preferredDesktopLanguage(), 'en');
    assert.equal(desktopLanguage(), 'en');

    nativeWindow.__hhDesktopLanguage = 'en';
    initializeLanguage();
    assert.equal(documentElement.lang, 'en');
    assert.equal(t('settings.nav.general'), 'General');
    assert.equal(t('setup.thisMac'), 'This Mac');
    assert.equal(t('desktop.chat.mainChat'), 'Main Chat');
    assert.equal(t('desktop.chat.waiting'), 'Queued');
    assert.equal(
      t('desktop.goal.updateDeliveryUnconfirmed'),
      'Changes saved. Couldn’t confirm delivery. Check the related chat for the update. Don’t submit the changes again.',
    );
    assert.equal(
      t('desktop.items.statusUnconfirmed', { count: 2 }),
      'Couldn’t confirm task updates (2). Check their status before retrying.',
    );
    assert.equal(
      t('desktop.chat.agentPanelFor', { action: 'Open', name: '研发 {count} & <Ops>' }),
      'Open assistant panel for 研发 {count} & <Ops>',
    );
    assert.equal(t('settings.accountForm.signInToHh'), 'Sign in to hi harness');
    assert.equal(desktopAgentName({ name: 'HH', usesDefaultName: true }), 'hi bot');
    assert.equal(desktopAgentName({ name: '小嗨' }), '小嗨');
    assert.equal(desktopAgentName({ name: 'HH' }), 'HH');
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  }
});

test('installed Windows loads the host language and saves changes through WebView2', async (context) => {
  const host = Object.assign(new EventTarget(), {
    postMessage(input: { id: string; action: string; value: string }) {
      assert.equal(input.action, 'setDesktopLanguage');
      assert.equal(input.value, 'zh-CN');
      host.dispatchEvent(new MessageEvent('message', { data: { id: input.id, value: null } }));
    },
  });
  const page = Object.assign(new EventTarget(), {
    __hhWindowsHost: true,
    __hhInstalledWindows: true,
    chrome: { webview: host },
  });
  const documentElement = { lang: 'en' };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement } });
  context.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });
  initializeLanguage();
  assert.equal(t('settings.nav.general'), 'General');
  await saveDesktopLanguage('zh-CN');
  assert.equal(preferredDesktopLanguage(), 'zh-CN');
  assert.equal(desktopLanguage(), 'zh-CN');
  documentElement.lang = 'zh-CN';
  initializeLanguage();
  assert.equal(t('settings.nav.general'), '通用');
});

test('named desktop destinations and brand labels use their canonical spelling', () => {
  for (const [key, text] of Object.entries(en)) {
    assert.doesNotMatch(
      text,
      /\b(?:Main chat|main chat|Hi Bot|Hi bot|hi Bot|Hi Harness|hi Harness|API Key|Model Settings)\b/,
      key,
    );
  }
  for (const key of [
    'settings.modelUsage.mainChat',
    'settings.ingestion.mainChat',
    'settings.schedules.mainChat',
    'desktop.chat.mainChat',
  ] as const)
    assert.equal(en[key], 'Main Chat');
  assert.equal(en['desktop.chat.modelSettingsMenu'], en['settings.nav.models'] + '…');
  assert.equal(en['settings.decisionSettings.apiKey'], 'API key');
  assert.equal(en['settings.harnessSettings.currentRuntime'], 'Current runtime');
  assert.equal(en['settings.harnessSettings.setRuntime'], 'Set as runtime');
  assert.doesNotMatch(
    en['settings.harnessSettings.usesInstalledPi'],
    /\b(?:includes|built-in|bundled)\b/i,
  );
  assert.doesNotMatch(zhCN['settings.harnessSettings.usesInstalledPi'], /内置/);
});

test('device and usage labels follow the app language while external titles remain unchanged', (context) => {
  const host = { __hhDesktopLanguage: 'en', webkit: { messageHandlers: { hh: {} } } };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: host });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: {} },
  });
  context.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });
  for (const locale of ['en', 'zh-CN']) {
    host.__hhDesktopLanguage = locale;
    initializeLanguage();
    const english = locale === 'en';
    const device = { pluginId: 'macos-notifications', account: '这台 Mac' };
    assert.equal(connectionAccountLabel(device, true), english ? 'This Mac' : '这台 Mac');
    assert.equal(connectionAccountLabel(device, false), english ? 'Source Mac' : '来源 Mac');
    for (const local of [true, false])
      assert.equal(
        connectionAccountLabel({ ...device, account: 'Studio Mac' }, local),
        'Studio Mac',
      );
    assert.equal(connectionAccountLabel({ pluginId: 'macos-notifications' }, false), undefined);
    assert.equal(
      connectionAccountLabel({ pluginId: 'feishu', account: '这台 Mac' }, true),
      '这台 Mac',
    );
    const group = {
      scenario: 'memory_generation' as const,
      title: '团队 Ω',
      sessionId: 'chat-123',
    };
    assert.equal(modelUsageGroupTitle(group), '团队 Ω');
    assert.equal(
      modelUsageGroupTitle({ ...group, scenario: 'side_chat', sessionId: 'memory-recall' }),
      '团队 Ω',
    );
    for (const [sessionId, label] of [
      ['memory-compress', english ? 'Memory generation' : '记忆生成'],
      ['memory-recall', english ? 'Memory recall evaluation' : '记忆召回判断'],
      ['memory-embedding', english ? 'Memory embedding' : '记忆向量'],
    ] as const)
      assert.equal(modelUsageGroupTitle({ ...group, sessionId }), label);
    assert.equal(
      modelUsageGroupTitle({ ...group, scenario: 'memory_graph', sessionId: 'graph-generate' }),
      t('desktop.developerTools.memoryGraph'),
    );
    assert.equal(
      modelUsageGroupTitle({ ...group, scenario: 'event_decision' }),
      english ? 'Event decision' : '事件判断',
    );
  }
});
