import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { act, Children, createElement, Fragment, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import { chatInlineImagePath } from '@hi-harness/client-sdk';
import { createImageViewport } from '../dist/features/chat/image-viewport.js';

test('chat renders scoped images in order, loads visible ones and previews cached bytes', async (t) => {
  const viewport = createImageViewport();
  viewport.innerViewRef.current = {};
  const imageScope = { conversationId: 'chat', viewport };
  const path = chatInlineImagePath('chat', 'reply', 0);
  const calls = [];
  const transport = {
    async fetchBinaryBase64(url, { signal }) {
      calls.push({ url, signal });
      return { status: 200, headers: { 'content-type': 'image/png' }, bodyBase64: 'YWJj' };
    },
  };

  // Mount the chat, Markdown, viewport and SDK code with native host views represented in JS.
  const output = [];
  let image, press, dismiss, longPress, menu, markup, zoomActions;
  let acceptAttachment = true;
  const buttons = new Map();
  const sheetRows = new Map();
  const platform = { OS: 'ios' };
  const click = (label) =>
    act(async () => {
      const button = buttons.get(label);
      assert.ok(button && !button.disabled, 'expected an enabled ' + label);
      await button.onPress();
    });
  let saveResult = 'saved';
  const copied = [],
    saved = [],
    alerts = [],
    references = [];
  const photos = {
    async saveImage(data) {
      saved.push(data);
      return saveResult;
    },
  };
  globalThis.chatHost = {
    platform,
    async setStringAsync(text) {
      copied.push(text);
      return true;
    },
    ListRow({ title, onPress }) {
      sheetRows.set(title, onPress);
      return null;
    },
    AndroidImageZoom({ image: source, onLongPress }) {
      longPress = onLongPress;
      image = { source };
      return null;
    },
    session: { transport, epoch: 1 },
    requireNativeView(name) {
      assert.equal(name, 'HhPhotos');
      return function MarkupView(props) {
        markup = props;
        useImperativeHandle(
          props.ref,
          () => ({
            async exportImage() {
              return { id: 'edit-1', base64: 'cG5n', thumbnail: 'aWNvbg==' };
            },
          }),
          [],
        );
        return null;
      };
    },
    AppBar({ left, right }) {
      return createElement(Fragment, null, left, right);
    },
    Screen({ header, children }) {
      return createElement(Fragment, null, header, children);
    },
    IconButton(props) {
      buttons.set(props.accessibilityLabel, props);
      return null;
    },
    requireNativeModule(name) {
      assert.equal(name, 'HhPhotos');
      return photos;
    },
    alert(...args) {
      alerts.push(args);
    },
    ActionSheetIOS: {
      showActionSheetWithOptions({ options, cancelButtonIndex }, select) {
        menu = { options, cancelButtonIndex, select };
      },
    },
    View({ children, ref }) {
      useImperativeHandle(
        ref,
        () => ({
          measureLayout(_, report) {
            report(0, 800, 340, 208);
          },
        }),
        [],
      );
      if (ref) output.push('[frame]');
      return children;
    },
    Text({ children }) {
      output.push(
        Children.toArray(children)
          .map((child) => child.props?.children ?? child)
          .join(''),
      );
      return null;
    },
    Pressable({
      children,
      onPress,
      onLongPress,
      accessibilityRole,
      accessibilityLabel,
      accessibilityActions,
      disabled,
    }) {
      if (accessibilityRole === 'button') buttons.set(accessibilityLabel, { onPress, disabled });
      if (accessibilityActions) zoomActions = accessibilityActions;
      if (accessibilityRole === 'imagebutton') {
        press = onPress;
        longPress = onLongPress;
      }
      return children;
    },
    Image(props) {
      image = props;
      return null;
    },
    Modal({ children, onRequestClose }) {
      dismiss = onRequestClose;
      return children;
    },
  };
  const mocks = {
    expo: 'export const {requireNativeModule,requireNativeView}=globalThis.chatHost',
    'react-native': `export const {View,Text,Pressable,Image,Modal,ActionSheetIOS}=globalThis.chatHost,
      Platform=globalThis.chatHost.platform,
      ScrollView=View,StyleSheet={create:v=>v},ActivityIndicator=()=>null,Linking={},Alert={alert:globalThis.chatHost.alert}`,
    'react-native-safe-area-context': 'export const SafeAreaProvider=({children})=>children',
    'react-native-gesture-handler': 'export const GestureHandlerRootView=({children})=>children',
    '@gorhom/bottom-sheet': 'export const BottomSheetModalProvider=({children})=>children',
    './AndroidImageZoom': 'export const {AndroidImageZoom}=globalThis.chatHost',
    'expo-clipboard': 'export const {setStringAsync}=globalThis.chatHost',
    'expo-file-system': `export const File = class {
      write(data,{encoding}) { if(encoding!=='base64')throw Error('expected original bytes');this.data=data;this.exists=true; }
      delete(){ this.exists=false; }
    }, Paths = {}`,
    'expo-sharing': 'export {}',
    '../../session/connection-manager': 'export const useConnection=()=>globalThis.chatHost',
    '../../ui': `export const {AppBar,IconButton,Screen}=globalThis.chatHost;export const NullView=()=>null,
      HaiAvatar=NullView,MobileIcon=NullView,StatusLabel=NullView,ListRow=globalThis.chatHost.ListRow,
      AppBottomSheet=({visible,children})=>visible?children:null,
      Button=NullView,TextField=NullView`,
    './Icon': 'export const MobileIcon=()=>null',
  };
  const hooks = registerHooks({
    resolve(id, ctx, next) {
      if (!ctx.parentURL?.includes('/mobile/dist/')) return next(id, ctx);
      const mock = id.endsWith('/theme/theme')
        ? 'export const useTheme=()=>({mode:"light",theme:{colors:{},typography:{},spacing:{}}})'
        : id.endsWith('/i18n/locale')
          ? 'export const useLocale=()=>({t:key=>key})'
          : mocks[id];
      if (mock)
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mock) };
      return next(id.startsWith('.') && !id.endsWith('.js') ? id + '.js' : id, ctx);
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
    delete globalThis.chatHost;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const { AssistantMessage, StreamingAssistantBlock } = await import(
    '../dist/features/chat/MessageItem.js'
  );
  const { ImageReferenceContext } = await import('../dist/features/chat/ChatImage.js');
  const { imageBytes, withImageFile } = await import('../dist/features/chat/image-file.js');
  const render = (text, attachments = [], readOnly = false) =>
    act(async () =>
      root.render(
        createElement(
          ImageReferenceContext.Provider,
          {
            value: readOnly
              ? undefined
              : async (item) => {
                  if (acceptAttachment) references.push(item);
                  return acceptAttachment;
                },
          },
          createElement(AssistantMessage, {
            assistantName: 'Agent',
            imageScope,
            message: { id: 'reply', role: 'assistant', text, attachments },
          }),
        ),
      ),
    );
  const stream = (streamingText) => {
    output.length = 0;
    buttons.delete('chat.sheet.copyText');
    return act(async () =>
      root.render(
        createElement(StreamingAssistantBlock, {
          assistantName: 'Agent',
          status: 'running',
          streamingText,
        }),
      ),
    );
  };
  const scroll = (top) => act(async () => viewport.scroll({ top, height: 400 }));

  await stream('![pending](/Users/me/private');
  assert.deepEqual(output, ['Agent', 'pending']);

  await t.test('shorter and mismatched fences stay inside a tilde block with CRLF', async () => {
    output.length = 0;
    await render(['~~~~text', '~~~', '````', '~~~~md', '~~~~', 'After'].join('\r\n'));
    assert.deepEqual(output, ['Agent', 'text', 'chat.wrapCode', '~~~\n````\n~~~~md', 'After']);
  });

  const example = `![example](${path})`;
  for (const [name, open, body, close, quote = ''] of [
    [
      'streaming and copying preserve literal Markdown image examples',
      '```',
      '```md\n' + example,
      '````',
    ],
    ['a tilde after backticks keeps the fence literal', '```', 'line\n```~\n' + example, '```'],
    ['a backtick after tildes keeps the fence literal', '~~~', 'line\n~~~`\n' + example, '~~~'],
    [
      'a four-space indent keeps the fence and following line in the code',
      '```',
      'before\n    ```\nafter',
      '   ``` \t',
    ],
    ['a leading tab keeps a top-level fence literal', '~~~', 'before\n\t~~~\nafter', '~~~'],
    [
      'a tab after two quote markers keeps the fence and image example in the code',
      '~~~',
      'before\n\t~~~\n' + example,
      '~~~',
      '> > ',
    ],
    [
      'a space and tab after a single quote prefix close the code before the paragraph',
      '~~~',
      'before\n' + example,
      ' \t~~~',
      '> ',
    ],
    ['a trailing tab allows the fence to close', '```', 'line', '```\t'],
  ]) {
    await t.test(name, async () => {
      const partial = [open + 'text', ...body.split('\n')].map((line) => quote + line).join('\n');
      const complete = [partial, quote + close, quote + 'After'].join('\n');
      copied.length = 0;
      await stream(partial);
      assert.deepEqual(output, ['Agent', 'text', 'chat.wrapCode', body]);
      await stream(complete);
      assert.deepEqual(output, ['Agent', 'text', 'chat.wrapCode', body, 'After']);
      await click('chat.sheet.copyText');
      assert.deepEqual(copied, [body]);

      output.length = 0;
      buttons.delete('chat.sheet.copyText');
      await render(complete);
      assert.deepEqual(output, ['Agent', 'text', 'chat.wrapCode', body, 'After']);
      await click('chat.sheet.copyText');
      assert.deepEqual(copied, [body, body]);
    });
  }

  await t.test('each quoted fence uses its own column before a lazy continuation', async () => {
    output.length = 0;
    copied.length = 0;
    await render('> ~~~~text\n>  \t~~~\n  > \t~~~~\n>  \t~~~~\n> After\nTail');
    assert.deepEqual(output, ['Agent', 'text', 'chat.wrapCode', ' \t~~~\n\t~~~~', 'After\nTail']);
    await click('chat.sheet.copyText');
    assert.deepEqual(copied, [' \t~~~\n\t~~~~']);
  });

  output.length = 0;
  await render(
    `Before\n![diagram](${path})\nAfter\n\n![web](https://example.org/image.png)\n\n\`\`\`\n![code](${path})\n\`\`\``,
    [{ attachmentId: 'document', kind: 'file', name: 'notes.pdf' }],
  );
  assert.deepEqual(output, [
    'Agent',
    'Before',
    '[frame]',
    'After',
    'web',
    'code',
    'chat.wrapCode',
    `![code](${path})`,
    'notes.pdf',
  ]);
  await scroll(0);
  assert.equal(calls.length, 0);
  await scroll(700);
  assert.equal(calls[0].url, path);
  assert.equal(image.source.uri, 'data:image/png;base64,YWJj');
  await act(async () => image.onLoad());
  await act(async () => longPress());
  assert.deepEqual(menu.options, [
    'chat.saveImage',
    'chat.referenceImage',
    'chat.artifactShare',
    'common.cancel',
  ]);
  await act(async () => menu.select(menu.cancelButtonIndex));
  assert.equal(saved.length, 0);
  await act(async () => menu.select(0));
  assert.deepEqual(saved, ['YWJj']);
  assert.deepEqual(alerts.pop(), ['chat.imageSaved']);
  await act(async () => menu.select(1));
  assert.deepEqual(references, [
    { sourceKey: path, label: 'diagram', uri: 'data:image/png;base64,YWJj' },
  ]);
  assert.deepEqual(imageBytes(references[0]), { filename: 'diagram.png', base64: 'YWJj' });
  assert.equal(imageBytes({ ...references[0], label: '../../图像.jpg' }).filename, '图像.png');
  assert.throws(() => imageBytes({ uri: 'file:///private/data', label: 'image' }));
  assert.throws(() => imageBytes({ uri: 'data:text/html;base64,YWJj', label: 'image' }));
  let temporary;
  await assert.rejects(
    withImageFile(references[0], async (file) => {
      temporary = file;
      assert.equal(file.data, 'YWJj');
      throw new Error('upload failed');
    }),
    /upload failed/,
  );
  assert.equal(temporary.exists, false);
  assert.equal(calls.length, 1);
  await act(async () => press());
  assert.equal(zoomActions[0].label, 'chat.zoomImage');
  for (const action of ['chat.saveImage', 'chat.referenceImage', 'chat.markup'])
    assert.ok(buttons.has(action));
  assert.equal(image.accessibilityLabel, 'diagram');
  assert.equal(image.source.uri, 'data:image/png;base64,YWJj');
  await act(async () => dismiss());
  await scroll(0);
  assert.equal(calls[0].signal.aborted, true);
  await scroll(700);
  assert.equal(calls.length, 1);

  const attachment = { attachmentId: 'example-image', kind: 'image', name: 'photo.png' };
  await render('attached', [attachment]);
  assert.ok(calls.at(-1).url.endsWith('/attachments/example-image/content'));
  await act(async () => longPress());
  saveResult = 'denied';
  await act(async () => menu.select(0));
  assert.equal(alerts[0][1], 'chat.imageSaveDenied');
  assert.equal(alerts[0][2][1].text, 'chat.openSettings');
  await act(async () => menu.select(1));
  assert.equal(references.at(-1).attachmentId, 'example-image');
  await act(async () => press());
  await click('chat.markup');
  assert.equal(markup.imageData.base64, 'YWJj');
  assert.equal(buttons.get('chat.markup.attach').disabled, true);
  await act(async () => markup.onMarkupChange({ nativeEvent: { count: 1 } }));
  const source = markup.imageData;
  await click('chat.markup.rectangle');
  assert.equal(markup.tool, 'rectangle');
  assert.deepEqual(markup.imageData, source);
  saveResult = 'saved';
  await click('chat.markup.save');
  assert.equal(saved.at(-1), 'cG5n');
  assert.equal(references.length, 2);
  acceptAttachment = false;
  await click('chat.markup.attach');
  assert.equal(alerts.at(-1)[0], 'chat.markup.attachFailed');
  acceptAttachment = true;
  await click('chat.markup.attach');
  assert.equal(references.length, 3);
  const marked = references.at(-1);
  assert.equal(marked.attachmentId, undefined);
  assert.equal(marked.sourceKey, 'markup:edit-1');
  assert.equal(marked.uri, 'data:image/png;base64,cG5n');
  assert.equal(marked.thumbnailUri, 'data:image/png;base64,aWNvbg==');
  buttons.clear();
  await render('attached', [attachment], true);
  await act(async () => longPress());
  assert.deepEqual(menu.options, ['chat.saveImage', 'chat.artifactShare', 'common.cancel']);
  await act(async () => press());
  assert.equal(image.accessibilityLabel, 'photo.png');
  assert.equal(buttons.has('chat.markup'), false);
  assert.equal(buttons.has('chat.referenceImage'), false);
  await act(async () => dismiss());

  platform.OS = 'android';
  buttons.clear();
  await render('attached', [attachment]);
  await act(async () => longPress());
  assert.deepEqual(
    [...sheetRows.keys()],
    ['chat.saveImage', 'chat.referenceImage', 'chat.artifactShare', 'common.cancel'],
  );
  await act(async () => sheetRows.get('chat.saveImage')());
  assert.equal(saved.at(-1), 'YWJj');
  await act(async () => press());
  assert.equal(image.source.label, 'photo.png');
  sheetRows.clear();
  await act(async () => longPress());
  assert.ok(sheetRows.has('chat.artifactShare'));
  await act(async () => dismiss()); // Android back dismisses the sheet before the preview.
  await click('chat.markup');
  assert.equal(markup.imageData.base64, 'YWJj');
  await act(async () => markup.onMarkupChange({ nativeEvent: { count: 1 } }));
  await click('chat.markup.attach');
  assert.equal(references.length, 4);
  assert.equal(references.at(-1).uri, 'data:image/png;base64,cG5n');

  transport.fetchBinaryBase64 = async () => ({ status: 404, headers: {} });
  await render(`![missing](${chatInlineImagePath('chat', 'reply', 1)})`);
  assert.ok(output.includes('missing · chat.imageUnavailable'));
  assert.ok(output.includes('common.retry'));

  copied.length = 0;
  const code = '  const text = "![code](' + path + ')";  \n\n\t// end\n';
  await render('~~~ts\n' + code + '\n~~~');
  const before = calls.length;
  await click('chat.wrapCode');
  await click('chat.sheet.copyText');
  assert.deepEqual(copied, [code]);
  assert.equal(calls.length, before);
});
