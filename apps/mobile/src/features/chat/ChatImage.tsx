import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ActionSheetIOS,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { requireNativeModule } from 'expo';
import * as Sharing from 'expo-sharing';
import { useLocale } from '../../i18n/locale';
import { AppBottomSheet, ListRow } from '../../ui';
import { ImagePreview } from './ImagePreview';
import { imageBytes, withImageFile, type ChatImageSource } from './image-file';

export const ImageReferenceContext = createContext<
  ((image: ChatImageSource) => Promise<boolean>) | undefined
>(undefined);

export const ImageVisibilityContext = createContext<((open: boolean) => void) | undefined>(
  undefined,
);

type ImageAction = { label: string; run(): void };

export function ChatImage({
  image,
  children,
  style,
}: {
  image: ChatImageSource;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useLocale();
  const reference = useContext(ImageReferenceContext);
  const [open, setOpen] = useState(false);
  const [showActions, setShowActions] = useState(false);
  const resetZoom = useRef<(() => boolean) | null>(null);
  const closePreview = () => {
    // Let iOS restore its transform before Fabric recycles this scroll view.
    if (resetZoom.current?.()) requestAnimationFrame(() => setOpen(false));
    else setOpen(false);
  };
  const visibility = useContext(ImageVisibilityContext);
  useLayoutEffect(() => {
    if (!open) return;
    visibility?.(true);
    return () => visibility?.(false);
  }, [open, visibility]);
  const busy = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = async (source: ChatImageSource) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const photos = requireNativeModule<{
        saveImage(base64: string): Promise<'denied' | 'saved'>;
      }>('HhPhotos');
      const result = await photos.saveImage(imageBytes(source).base64);
      if (result === 'denied') {
        Alert.alert(t('chat.saveImage'), t('chat.imageSaveDenied'), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('chat.openSettings'), onPress: () => void Linking.openSettings() },
        ]);
      } else {
        Alert.alert(t('chat.imageSaved'));
      }
    } catch {
      Alert.alert(t('chat.imageSaveFailed'));
    } finally {
      busy.current = false;
    }
  };

  const share = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing unavailable');
      await withImageFile(image, (file) =>
        Sharing.shareAsync(file.uri, { dialogTitle: image.label }),
      );
    } catch {
      Alert.alert(t('chat.imageShareFailed'));
    } finally {
      busy.current = false;
    }
  };

  const actions: ImageAction[] = [];
  if (Platform.OS === 'ios' || Platform.OS === 'android')
    actions.push({ label: t('chat.saveImage'), run: () => void save(image) });
  if (reference) {
    actions.push({
      label: t('chat.referenceImage'),
      run: () => {
        closePreview();
        void reference(image);
      },
    });
  }
  const items = [...actions, { label: t('chat.artifactShare'), run: share }];
  const menu = () => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...items.map((item) => item.label), t('common.cancel')],
          cancelButtonIndex: items.length,
        },
        (index) => {
          if (mounted.current) items[index]?.run();
        },
      );
    } else {
      setShowActions(true);
    }
  };

  const sheet = showActions ? (
    <AppBottomSheet visible title={image.label} onClose={() => setShowActions(false)}>
      {items.map((item) => (
        <ListRow
          key={item.label}
          title={item.label}
          onPress={() => {
            setShowActions(false);
            item.run();
          }}
        />
      ))}
      <ListRow title={t('common.cancel')} onPress={() => setShowActions(false)} />
    </AppBottomSheet>
  ) : null;
  const preview = open ? (
    <ImagePreview
      image={image}
      resetZoom={resetZoom}
      onClose={closePreview}
      onSave={save}
      onReference={reference}
      onShare={share}
      onLongPress={menu}
    />
  ) : null;

  return (
    <>
      <Pressable
        style={style}
        accessibilityRole="imagebutton"
        accessibilityLabel={image.label}
        onPress={() => setOpen(true)}
        onLongPress={menu}
      >
        {children}
      </Pressable>
      {preview ? (
        <Modal
          animationType="fade"
          onRequestClose={() => (showActions ? setShowActions(false) : closePreview())}
        >
          <SafeAreaProvider>
            {Platform.OS === 'android' ? (
              // Android modals have their own window. Keep gestures and the sheet above it.
              <GestureHandlerRootView style={{ flex: 1 }}>
                <BottomSheetModalProvider>
                  {preview}
                  {sheet}
                </BottomSheetModalProvider>
              </GestureHandlerRootView>
            ) : (
              preview
            )}
          </SafeAreaProvider>
        </Modal>
      ) : (
        sheet
      )}
    </>
  );
}
