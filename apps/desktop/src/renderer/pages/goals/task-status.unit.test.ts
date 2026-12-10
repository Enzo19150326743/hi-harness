import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeLanguage } from '../../i18n/locale.js';
import { assigneeLabel, matchesTaskFilter } from './task-status.js';

test('needs-me includes unfinished human work and agent tasks waiting for a decision', () => {
  const tasks = [
    { id: 'decide', worker: 'agent', state: 'awaiting_confirmation' },
    { id: 'delegate', worker: 'agent', state: 'in_progress' },
    { id: 'mine', worker: 'human', state: 'open' },
    { id: 'history', worker: 'human', state: 'done' },
  ] as const;
  assert.deepEqual(
    tasks.filter((task) => matchesTaskFilter(task, 'needs_me')).map((task) => task.id),
    ['decide', 'mine'],
  );
});

test('the assignee label names the configured assistant instead of a fixed product name', () => {
  const nativeWindow = {
    navigator: { language: 'zh-CN' },
    __hhDesktopLanguage: 'zh-CN' as unknown,
    webkit: { messageHandlers: { hh: { postMessage: async () => null } } },
  };
  const documentElement = { lang: '' };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: nativeWindow });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement } });
  try {
    initializeLanguage();
    assert.equal(assigneeLabel('agent', '小嗨'), '小嗨负责');
    assert.equal(assigneeLabel('human', '小嗨'), '我负责');
    nativeWindow.__hhDesktopLanguage = 'en';
    initializeLanguage();
    assert.equal(assigneeLabel('agent', 'hi bot'), 'Assigned to hi bot');
    assert.equal(assigneeLabel('human', 'hi bot'), 'Assigned to me');
  } finally {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  }
});
