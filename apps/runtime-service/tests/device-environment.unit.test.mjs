import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { testDirectory } from '../../../tests/support/test-directory.mjs';
import {
  readAppDisplayLanguage,
  renderCurrentTime,
  renderDeviceEnvironment,
} from '../dist/bootstrap/device-environment.js';

test('reports app and system languages separately and uses the first available fact for a turn update', async () => {
  const directory = await testDirectory('communication-language-');
  const file = join(directory, 'desktop-environment.json');
  const snapshot = { operatingSystem: 'macOS', systemLanguage: 'ja-JP', timeZone: 'Asia/Shanghai' };
  await writeFile(file, JSON.stringify({ ...snapshot, interfaceLanguage: 'en' }));
  const main = await renderDeviceEnvironment(file);
  assert.equal(main.languageField, 'app display language: English');
  assert.deepEqual(main.fields.split(' · '), [
    main.languageField,
    'System language: ja-JP',
    'Time zone: Asia/Shanghai',
    'Operating system: macOS',
  ]);

  await writeFile(file, JSON.stringify({ ...snapshot, interfaceLanguage: 'zh-CN' }));
  const goal = await renderDeviceEnvironment(file, 'main-id');
  assert.equal(goal.languageField, 'app display language: Simplified Chinese');
  assert.match(goal.fields, /Owning main conversation ID: main-id/);

  await writeFile(file, JSON.stringify(snapshot));
  const systemOnly = await renderDeviceEnvironment(file);
  assert.equal(await readAppDisplayLanguage(file), 'en');
  assert.equal(systemOnly.languageField, 'System language: ja-JP');
  assert.doesNotMatch(systemOnly.fields, /app display language/);

  await writeFile(file, JSON.stringify({ systemLanguage: 'und', timeZone: 'Asia/Shanghai' }));
  assert.deepEqual(await renderDeviceEnvironment(file), {
    fields: 'Time zone: Asia/Shanghai',
    languageField: undefined,
  });
  assert.deepEqual(await renderDeviceEnvironment(), { fields: '', languageField: undefined });
  await writeFile(file, JSON.stringify({ interfaceLanguage: 'fr', systemLanguage: 'zh-CN' }));
  assert.equal(await readAppDisplayLanguage(file), 'en');
});

test('Windows reports the displayed language across a WebView reload', async () => {
  const directory = await testDirectory('windows-communication-language-');
  const settings = join(directory, 'desktop-language');
  await mkdir(join(directory, '.runtime'));
  const file = join(directory, '.runtime/desktop-environment.json');
  await writeFile(file, JSON.stringify({ operatingSystem: 'Windows', systemLanguage: 'en-US' }));
  for (const [saved, expected] of [
    [null, 'Simplified Chinese'],
    ['en', 'English'],
    ['invalid', 'Simplified Chinese'],
  ]) {
    if (saved !== null) await writeFile(settings, saved);
    assert.equal(
      (await renderDeviceEnvironment(file)).languageField,
      'app display language: ' + expected,
    );
  }
});


test('renders a compact current-time tag for the device language and timezone', async () => {
  const directory = await testDirectory('current-time-');
  const file = join(directory, 'desktop-environment.json');
  const now = Date.parse('2026-12-10T08:19:00.000Z');

  await writeFile(
    file,
    JSON.stringify({ interfaceLanguage: 'en', timeZone: 'Asia/Shanghai' }),
  );
  assert.equal(
    await renderCurrentTime(file, now),
    '<current_time>2026-12-10 16:19 Thu</current_time>',
  );

  await writeFile(
    file,
    JSON.stringify({ interfaceLanguage: 'zh-CN', timeZone: 'Asia/Shanghai' }),
  );
  assert.equal(
    await renderCurrentTime(file, now),
    '<current_time>2026-12-10 16:19 周四 农历十一月初二</current_time>',
  );

  await writeFile(
    file,
    JSON.stringify({ systemLanguage: 'zh-CN', timeZone: 'Asia/Shanghai' }),
  );
  assert.match(
    await renderCurrentTime(file, now),
    /^<current_time>\d{4}-\d{2}-\d{2} \d{2}:\d{2} 周四 农历.+<\/current_time>$/,
  );
});
