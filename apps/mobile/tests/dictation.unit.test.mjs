import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { act, createElement, useImperativeHandle, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';

test(
  'native dictation preserves intra-task resets and meters actual audio windows',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-dictation-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const run = promisify(execFile);
    const binary = join(directory, 'native-dictation');
    await run(
      'xcrun',
      [
        'swiftc',
        '../modules/hh-dictation/ios/DictationTranscript.swift',
        '../modules/hh-dictation/ios/DictationMeter.swift',
        'native-dictation.swift',
        '-o',
        binary,
      ],
      { cwd: import.meta.dirname },
    );
    await run(binary);
  },
);

for (const platform of ['ios', 'android']) {
  test(`${platform} dictation only commits a reviewed draft and ignores previous sessions`, (t) =>
    verifyDictation(t, platform));
}

async function verifyDictation(t, platform) {
  const actions = new Map();
  const calls = [];
  const selections = [];
  const alerts = [];
  const displayed = new Set();
  const tools = [];
  let preview;
  let viewRenders = 0;
  const samples = [];
  let followed = 0;
  let hold,
    keyboardFocus = 0,
    online = true;
  let listener,
    input,
    id,
    language = 'zh-CN';
  const speech = {
    addListener(name, callback) {
      assert.equal(name, 'onDictation');
      listener = callback;
      return {
        remove() {
          if (listener === callback) listener = undefined;
        },
      };
    },
    allowsOnlineRecognition() {
      return online;
    },
    setOnlineRecognition(value) {
      online = value;
    },
    async prepare(token, locale) {
      id = token;
      calls.push(['prepare', locale]);
    },
    async start(token) {
      calls.push(['start', token]);
    },
    async enteredCancelTarget(token) {
      calls.push(['feedback', token]);
    },
    async finish(token) {
      calls.push(['finish', token]);
    },
    async cancel(token) {
      calls.push(['cancel', token]);
    },
  };
  const button = (props) => {
    const { accessibilityLabel: label, onPress, disabled, children } = props;
    useLayoutEffect(() => {
      if (label) actions.set(label, disabled ? undefined : onPress);
      return () => {
        actions.delete(label);
      };
    });
    return children ?? null;
  };
  globalThis.dictationHost = {
    speech,
    samples,
    useLocale: () => ({ language, t: (key) => key }),
    Button: button,
    Text({ children }) {
      displayed.add(children);
      return null;
    },
    ScrollView(props) {
      if (props.onContentSizeChange) preview = props;
      useImperativeHandle(props.ref, () => ({ scrollToEnd: () => followed++ }), []);
      return props.children;
    },
    View(props) {
      viewRenders++;
      if (props.onResponderGrant) hold = props;
      return props.children;
    },
    alert: (...args) => alerts.push(args),
    TextInput(props) {
      input = props;
      useImperativeHandle(
        props.ref,
        () => ({
          focus: () => keyboardFocus++,
          setSelection: (start, end) => selections.push([start, end]),
        }),
        [],
      );
      return null;
    },
  };
  const mocks = {
    expo: `export const requireOptionalNativeModule=name=>name==='HhDictation'?globalThis.dictationHost.speech:null`,
    'react-native': `export const {TextInput,View,Button:Pressable}=globalThis.dictationHost,
      Platform={OS:'${platform}'},Keyboard={dismiss(){}}, Alert={alert:globalThis.dictationHost.alert},Linking={},StyleSheet={create:v=>v},
      useWindowDimensions=()=>({width:402,height:874}),
      {Text,ScrollView}=globalThis.dictationHost,Image=Text,ActivityIndicator=Text;`,
    'react-native-safe-area-context': 'export const useSafeAreaInsets=()=>({bottom:34})',
    'react-native-reanimated': `export default {View:globalThis.dictationHost.View};
      export const useAnimatedStyle=fn=>fn(), Easing={linear:value=>value},
        useSharedValue=value=>({value}), withTiming=value=>{
          if (Array.isArray(value)) globalThis.dictationHost.samples.push(value);
          return value;
        };`,
    'react-native-svg': `export default ()=>null;
      export const Defs=()=>null,LinearGradient=Defs,Path=Defs,Rect=Defs,Stop=Defs;`,
    '../../ui': 'export const IconButton=globalThis.dictationHost.Button,MobileIcon=()=>null',
    '../../i18n/locale': 'export const {useLocale}=globalThis.dictationHost',
    '../../theme/theme':
      'export const useTheme=()=>({theme:{colors:{},spacing:{},typography:{},radius:{}}})',
  };
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (!context.parentURL?.includes('/mobile/dist/')) return next(id, context);
      // Load a fresh host and module graph for each platform.
      if (mocks[id])
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(mocks[id]) + '#' + platform,
        };
      if (!id.startsWith('.')) return next(id, context);
      return next((id.endsWith('.js') ? id : id + '.js') + '?' + platform, context);
    },
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { HTMLIFrameElement: class {}, document: {} };
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  t.after(async () => {
    await act(async () => root.unmount());
    hooks.deregister();
    delete globalThis.window;
    delete globalThis.dictationHost;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const { Composer } = await import('../dist/features/chat/Composer.js?' + platform);
  const { dictationPreference } = await import('../dist/features/chat/useDictation.js?' + platform);
  assert.equal(dictationPreference.get(), true);
  dictationPreference.set(false);
  assert.equal(dictationPreference.get(), false);
  dictationPreference.set(true);
  const changes = [],
    sends = [];
  // LiveChatScreen feeds the committed value back through its controlled input.
  const composer = (value, dictationScope, extra) =>
    createElement(Composer, {
      value,
      dictationScope,
      assistantName: 'Demo',
      modelLabel: 'local',
      permission: 'auto',
      pendingAttachments: [{ kind: 'image', name: 'image.png', attachmentId: 'image' }],
      onChangeText: (next) => {
        changes.push(next);
        root.render(composer(next, dictationScope));
      },
      onOpenModel: () => tools.push('model'),
      onOpenPermission: () => tools.push('permission'),
      onOpenAdd: () => tools.push('add'),
      onSend: () => sends.push(value),
      onSteer: () => sends.push('steer'),
      onStop: () => sends.push('stop'),
      ...extra,
    });
  const render = (value, dictationScope = 'main', extra) =>
    act(async () => {
      actions.clear();
      root.render(composer(value, dictationScope, extra));
    });
  const press = (key) =>
    act(async () => {
      const click = actions.get('chat.' + key);
      assert.equal(typeof click, 'function', key);
      click();
    });
  const event = (kind, text = '', reason) =>
    act(async () => {
      displayed.clear();
      listener({ id, kind, text, reason });
    });
  const finger = (pageY, pageX = 201, timestamp = 2000) => ({
    nativeEvent: { pageX, pageY, timestamp },
  });
  const begin = async () => {
    await event('ready');
    assert.equal(hold.onStartShouldSetResponder(), true);
    await act(async () => hold.onResponderGrant(finger(790, 201, 1000)));
    assert.deepEqual(calls.at(-1), ['start', id]);
    await event('started');
  };
  const original = '前文旧词后文';
  await render('', 'main', { pendingAttachments: [] });
  assert.equal(actions.has('chat.action.send'), platform === 'android');
  assert.equal(actions.get('chat.action.send'), undefined);
  assert.equal(typeof actions.get('chat.sheet.addToMessage'), 'function');
  assert.equal(typeof actions.get('chat.dictate'), 'function');
  await render('', 'main', { pendingAttachments: [], isRunning: true });
  assert.equal(typeof actions.get('chat.action.stop'), 'function');
  await render('');
  assert.equal(typeof actions.get('chat.action.send'), 'function');
  assert.equal(typeof actions.get('chat.sheet.addToMessage'), 'function');
  await render(original);
  input.onSelectionChange({ nativeEvent: { selection: { start: 2, end: 4 } } });
  await press('dictate');
  assert.deepEqual(calls, [['prepare', 'zh-CN']]);
  assert.equal(hold.onStartShouldSetResponder(), false);
  await event('ready');
  assert.equal(typeof actions.get('chat.action.send'), 'function');
  assert.ok(displayed.has('chat.dictation.hold'));
  await press('sheet.selectModel');
  await press('sheet.permission');
  await press('sheet.addToMessage');
  assert.deepEqual(tools, ['model', 'permission', 'add']);
  await render(original, 'main', { dictationPaused: true });
  assert.equal(listener, undefined);
  await render(original);
  await begin();
  assert.equal(actions.get('chat.action.send'), undefined);
  assert.equal(actions.get('chat.sheet.selectModel'), undefined);
  await event('partial', '新');
  assert.ok(displayed.has('新'));
  await event('partial', '新内容');
  assert.ok(displayed.has('新内容'));
  preview.onContentSizeChange();
  assert.equal(followed, 1);
  const stale = listener,
    first = id;
  const beforeLevels = viewRenders;
  assert.equal(samples.length, 0);
  for (const level of [0, 0.8, 0]) {
    await act(async () => listener({ id, kind: 'level', level }));
  }
  assert.equal(viewRenders, beforeLevels);
  assert.equal(samples.length, 3);
  assert.ok(samples[1].at(-1) > samples[0].at(-1));
  assert.equal(samples[2].at(-2), samples[1].at(-1));
  assert.equal(samples[2].at(-1), samples[0].at(-1));
  assert.ok(displayed.has('chat.dictation.release'));
  // A swipe next to the circle should not cancel or buzz.
  await act(async () => hold.onResponderMove(finger(663, 88)));
  assert.equal(hold.accessibilityLabel, 'chat.dictation.finish');
  assert.equal(
    calls.some(([kind]) => kind === 'feedback'),
    false,
  );
  await act(async () => hold.onResponderMove(finger(701)));
  assert.equal(hold.accessibilityLabel, 'chat.dictation.cancelOnRelease');
  assert.ok(displayed.has('chat.dictation.cancelOnRelease'));
  assert.ok(displayed.has('chat.dictation.discardHint'));
  await act(async () => hold.onResponderMove(finger(670)));
  await act(async () => hold.onResponderMove(finger(715)));
  assert.deepEqual(
    calls.filter(([kind]) => kind === 'feedback'),
    [['feedback', first]],
  );
  await act(async () => hold.onResponderRelease(finger(701)));
  assert.ok(displayed.has(original));
  assert.deepEqual(changes, []);
  assert.ok(calls.some(([name, token]) => name === 'cancel' && token === first));
  assert.notEqual(id, first);
  await event('ready');
  await press('dictation.keyboard');
  assert.equal(input.value, original);
  assert.deepEqual(selections.at(-1), [2, 4]);
  await press('dictate');
  await begin();
  await act(async () => stale({ id: first, kind: 'final', text: '迟到的回调' }));
  assert.deepEqual(changes, []);
  await event('partial', '第一');
  await event('partial', '第一段');
  // A reset within one task, followed by a scheduled rotation and a late final.
  await event('segment', '第一段');
  await event('partial', '第二');
  assert.ok(displayed.has('第一段第二'));
  await event('segment', '第二段');
  await event('partial', '第三');
  await act(async () => hold.onResponderMove(finger(700)));
  await act(async () => hold.onResponderMove(finger(786)));
  assert.equal(hold.accessibilityLabel, 'chat.dictation.finish');
  await act(async () => hold.onResponderRelease(finger(786)));
  assert.deepEqual(calls.at(-1), ['finish', id]);
  assert.deepEqual(changes, []);
  // Opening a model picker after releasing the hold must not cancel the final.
  const finishing = listener;
  await press('sheet.selectModel');
  await render(original, 'main', { dictationPaused: true });
  assert.equal(listener, finishing);
  await event('final', '第三段');
  const draft = '前文第一段第二段第三段后文';
  assert.deepEqual(changes, [draft]);
  assert.ok(displayed.has(draft));
  await begin();
  await event('partial', '第四段');
  await act(async () => hold.onResponderRelease(finger(790)));
  await event('final', '');
  const more = '前文第一段第二段第三段第四段后文';
  assert.equal(changes.at(-1), more);
  await event('ready');
  await press('dictation.edit');
  assert.equal(input.editable, true);
  assert.deepEqual(selections.at(-1), [14, 14]);
  assert.equal(input.value, more);
  assert.equal(keyboardFocus, 2);
  assert.equal(listener, undefined);

  language = 'en';
  await render('Hello');
  input.onSelectionChange({ nativeEvent: { selection: { start: 5, end: 5 } } });
  await press('dictate');
  assert.deepEqual(calls.at(-1), ['prepare', 'en-US']);
  await event('ready');
  await act(async () => hold.onAccessibilityTap());
  assert.deepEqual(calls.at(-1), ['start', id]);
  await event('partial', 'world');
  await event('error', 'world', 'timeout');
  assert.ok(displayed.has('world'));
  assert.equal(changes.length, 2);
  await press('dictation.keep');
  assert.equal(changes.at(-1), 'Hello world');
  await event('ready');
  assert.deepEqual(sends, []);
  await press('action.send');
  assert.deepEqual(sends, ['Hello world']);
  await render('', 'main', { submitting: true });
  assert.equal(actions.has('chat.dictate'), false);
  assert.equal(listener, undefined);
  await render('', 'main', { pendingAttachments: [] });
  await event('ready');
  assert.equal(actions.has('chat.action.send'), false);
  assert.equal(typeof actions.get('chat.sheet.addToMessage'), 'function');
  assert.equal(typeof actions.get('chat.dictation.keyboard'), 'function');
  await begin();
  const quickTap = id;
  await act(async () => hold.onResponderRelease(finger(790, 201, 1100)));
  assert.ok(calls.some(([kind, token]) => kind === 'cancel' && token === quickTap));
  // The recognizer can replace a spoken number in place before release.
  await begin();
  for (const partial of ['五', '五三', '530']) {
    await event('partial', partial);
    assert.ok(displayed.has(partial));
  }
  assert.equal(changes.at(-1), 'Hello world');
  await act(async () => hold.onResponderRelease(finger(790)));
  await event('final', '530');
  assert.equal(changes.at(-1), '530');
  assert.deepEqual(sends, ['Hello world']);
  await event('ready');
  await render('', 'main', { pendingAttachments: [] });
  await begin();
  await event('partial', 'Another message');
  await act(async () => hold.onResponderRelease(finger(790)));
  await event('final', 'Another message');
  assert.equal(changes.at(-1), 'Another message');
  await event('ready');
  await render('Another message', 'main', { isRunning: true, pendingAttachments: [] });
  await press('action.steer');
  assert.deepEqual(sends, ['Hello world', 'steer']);
  await press('dictation.keyboard');
  await press('dictate');
  await event('error', '', 'micDenied');
  assert.equal(alerts.at(-1)[1], 'chat.dictation.micDenied');
  assert.equal(alerts.at(-1)[2][1].text, 'chat.openSettings');
  await press('dictate');
  await begin();
  await event('partial', 'unfinished');
  const oldListener = listener,
    oldID = id;
  await render('Other draft', 'side');
  await act(async () => oldListener({ id: oldID, kind: 'final', text: 'old' }));
  assert.equal(input.value, 'Other draft');
  assert.equal(listener, undefined);
  await press('dictate');
  await begin();
  await event('partial', 'ignored');
  const oldTake = id;
  await render('Externally changed draft', 'side');
  assert.notEqual(id, oldTake);
  await event('ready');
  await press('dictation.keyboard');
  assert.equal(input.value, 'Externally changed draft');
  assert.equal(input.editable, true);
  assert.equal(listener, undefined);
  await press('dictate');
  await begin();
  await act(async () => hold.onResponderTerminate());
  assert.ok(displayed.has('Externally changed draft'));
  const waiting = listener,
    waitingID = id;
  await press('dictation.keyboard');
  await act(async () => waiting({ id: waitingID, kind: 'ready', text: '' }));
  assert.equal(input.editable, true);
  assert.deepEqual(calls.at(-1), ['cancel', waitingID]);
  await press('dictate');
  await event('ready');
  await act(async () => hold.onAccessibilityTap());
  await act(async () => hold.onAccessibilityTap());
  assert.deepEqual(calls.at(-1), ['finish', id]);
  await event('error', '', 'noSpeech');
  await event('ready');
  await press('dictation.keyboard');
  assert.equal(input.value, 'Externally changed draft');
  if (platform === 'android') {
    await press('dictate');
    await event('error', '', 'unsupported');
    assert.equal(alerts.at(-1)[1], 'chat.dictation.unsupported');
    assert.equal(listener, undefined);
    assert.equal(input.editable, true);
    assert.equal(input.value, 'Externally changed draft');
  }
  await render('Covered', null);
  assert.equal(actions.has('chat.dictate'), false);
  assert.deepEqual(changes, [draft, more, 'Hello world', '530', 'Another message']);
  assert.deepEqual(sends, ['Hello world', 'steer']);
}
