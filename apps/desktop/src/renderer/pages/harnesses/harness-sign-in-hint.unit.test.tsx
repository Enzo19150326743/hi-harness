import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';

let HarnessSignInHint: typeof import('./harness-sign-in-hint.js').HarnessSignInHint;
before(async () => {
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener() {},
      localStorage: { getItem: () => 'en' },
      navigator: { language: 'en' },
    },
    configurable: true,
  });
  ({ HarnessSignInHint } = await import('./harness-sign-in-hint.js'));
  Object.defineProperty(globalThis, 'document', {
    value: { documentElement: { lang: '' } },
    configurable: true,
  });
});
after(() => {
  Reflect.deleteProperty(globalThis, 'window');
  Reflect.deleteProperty(globalThis, 'document');
});

test('Qwen Code sign-in hint renders a resolved private-install command', () => {
  const command = "'/private/node' '/private/qwen/cli-entry.js'";
  const html = renderToStaticMarkup(
    <HarnessSignInHint
      visible
      message="settings.harnessSettings.qwenCodeSignIn"
      command={command}
      fallback="qwen"
    />,
  );
  assert.match(html, /<code class="cli-code">/);
  assert.ok(html.includes(command.replaceAll("'", '&#x27;')));
  assert.doesNotMatch(html, /<code class="cli-code">qwen<\/code>/);
});

test('TRAE CLI sign-in hint renders the resolved login command', () => {
  const command = "'/private/traecli' login";
  const html = renderToStaticMarkup(
    <HarnessSignInHint
      visible
      message="settings.harnessSettings.traeSignIn"
      command={command}
      fallback="traecli login"
    />,
  );
  assert.match(html, /<code class="cli-code">/);
  assert.ok(html.includes(command.replaceAll("'", '&#x27;')));
});

test('Qwen Code sign-in hint falls back to the PATH command and hides without permission', () => {
  const fallback = renderToStaticMarkup(
    <HarnessSignInHint
      visible
      message="settings.harnessSettings.qwenCodeSignIn"
      command={undefined}
      fallback="qwen"
    />,
  );
  assert.match(fallback, /<code class="cli-code">qwen<\/code>/);

  const hidden = renderToStaticMarkup(
    <HarnessSignInHint
      visible={false}
      message="settings.harnessSettings.qwenCodeSignIn"
      command="'/private/qwen'"
      fallback="qwen"
    />,
  );
  assert.equal(hidden, '');
});
