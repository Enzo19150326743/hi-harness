import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  act,
  createContext,
  createElement,
  useContext,
  useImperativeHandle,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';

test('iOS sheets dismiss the previous keyboard once and allow editing inside the sheet', async (t) => {
  const events = [];
  const inside = createContext(null);
  const platform = { OS: 'ios' };
  let frame, field;
  globalThis.sheetHost = {
    platform,
    dismiss: () => events.push('blur'),
    useSheet: () => useContext(inside),
    input: (props) => {
      field = { ...props, inSheet: false };
      return null;
    },
    sheetInput: (props) => {
      field = { ...props, inSheet: true };
      return null;
    },
    Modal({ ref, children }) {
      const [open, setOpen] = useState(false);
      useImperativeHandle(ref, () => ({
        present() {
          events.push('present');
          setOpen(true);
        },
        dismiss() {},
      }));
      return open ? createElement(inside.Provider, { value: {} }, children) : null;
    },
  };
  const mocks = {
    'react-native': `export const {platform:Platform,input:TextInput}=globalThis.sheetHost,
      Keyboard={dismiss:globalThis.sheetHost.dismiss},BackHandler={addEventListener:()=>({remove(){}})},
      StyleSheet={create:x=>x},View=({children})=>children,Text=()=>null,Pressable=View`,
    '@gorhom/bottom-sheet': `export const {Modal:BottomSheetModal,sheetInput:BottomSheetTextInput,
      useSheet:useBottomSheetInternal}=globalThis.sheetHost, BottomSheetBackdrop=()=>null,
      BottomSheetScrollView=({children})=>children`,
    'react-native-safe-area-context': 'export const useSafeAreaInsets=()=>({bottom:34})',
    '../i18n/locale': 'export const useLocale=()=>({t:key=>key})',
    '../theme/theme':
      'export const useTheme=()=>({theme:{colors:{},radius:{},typography:{},spacing:{}}})',
    './Icon': 'export const MobileIcon=()=>null',
  };
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (!context.parentURL?.includes('/mobile/dist/ui/')) return next(id, context);
      if (mocks[id])
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mocks[id]) };
      return next(id.startsWith('.') && !id.endsWith('.js') ? id + '.js' : id, context);
    },
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { HTMLIFrameElement: class {}, document: {} };
  globalThis.requestAnimationFrame = (callback) => (frame = callback);
  globalThis.cancelAnimationFrame = () => {
    frame = undefined;
  };
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  t.after(async () => {
    await act(async () => root.unmount());
    hooks.deregister();
    for (const key of [
      'window',
      'sheetHost',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'IS_REACT_ACT_ENVIRONMENT',
    ])
      delete globalThis[key];
  });
  const { AppBottomSheet } = await import('../dist/ui/AppBottomSheet.js');
  const { SearchField } = await import('../dist/ui/SearchField.js');
  const { TextField } = await import('../dist/ui/TextField.js');
  const render = (visible, input) =>
    act(async () =>
      root.render(createElement(AppBottomSheet, { visible, title: 'Chats', onClose() {} }, input)),
    );
  await act(async () => root.render(createElement(TextField, { value: 'draft' })));
  assert.equal(field.inSheet, false);
  await render(false);
  assert.deepEqual(events, []);
  const search = (value) => createElement(SearchField, { value, onChangeText: renderSearch });
  const renderSearch = (value) => render(true, search(value));
  await renderSearch('');
  await act(async () => frame());
  assert.deepEqual(events, ['blur', 'present']);
  await field.onChangeText('Book');
  assert.equal(field.value, 'Book');
  assert.equal(field.inSheet, true);
  await render(true, createElement(TextField, { autoFocus: true, value: 'Rename' }));
  assert.ok(field.inSheet && field.autoFocus);
  assert.deepEqual(events, ['blur', 'present']);
  await render(false);
  await renderSearch('');
  await act(async () => frame());
  assert.deepEqual(events, ['blur', 'present', 'blur', 'present']);
  await render(false);
  platform.OS = 'android';
  await renderSearch('');
  await act(async () => frame());
  assert.equal(field.inSheet, false);
  assert.deepEqual(events.slice(4), ['present']);
});
