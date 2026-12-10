import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeLanguage } from '../dist/renderer/i18n/locale.js';
import { referenceDisplayTitle } from '../dist/renderer/pages/chat/messages/message-references.js';

test('authorization and reference labels follow the App language while source labels stay intact', async (context) => {
  const page = Object.assign(new EventTarget(), {
    webkit: { messageHandlers: { hh: {} } },
    __hhDesktopLanguage: 'en',
  });
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const osLanguage = (language) =>
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language } });
  osLanguage('zh-CN');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { documentElement: { lang: '' } },
  });
  context.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
    if (navigator) Object.defineProperty(globalThis, 'navigator', navigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
  const { authorizationChoiceText, connectionFailure } = await import(
    '../dist/renderer/pages/connections/channel-authorization.js'
  );
  const legacy = {
    status: 'choose',
    label: 'External setup',
    choices: [{ id: '1', label: '团队 & <R&D> · 1' }],
  };
  const current = { ...legacy, label: '请选择项目', labels: { en: 'Choose a project' } };
  const choose = (label) => ({ label, choices: legacy.choices });
  initializeLanguage();
  assert.deepEqual(authorizationChoiceText(current), choose('Choose a project'));
  assert.deepEqual(authorizationChoiceText(legacy), choose('External setup'));
  assert.equal(
    connectionFailure(new Error('unauthorized')),
    'Could not authorize this connection. Check your account or try connecting again.',
  );
  assert.equal(referenceDisplayTitle(' '), 'Untitled chat');
  assert.equal(referenceDisplayTitle('团队 {name}'), '团队 {name}');

  page.__hhDesktopLanguage = 'zh-CN';
  osLanguage('en-US');
  initializeLanguage();
  assert.deepEqual(authorizationChoiceText(current), choose('请选择项目'));
  assert.equal(referenceDisplayTitle(''), '未命名会话');
  assert.equal(
    connectionFailure(new Error('unauthorized')),
    '无法完成此连接的授权。请检查账号或重新连接。',
  );
});
