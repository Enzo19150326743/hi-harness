import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { requireNativeView } from 'expo';
import { CHAT_ATTACHMENT_MAX_BYTES } from '@hi-harness/contracts';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { AppBar, IconButton, MobileIcon, Screen, type MobileIconName } from '../../ui';
import { imageBytes, type ChatImageSource } from './image-file';
import { AndroidImageZoom } from './AndroidImageZoom';

type Tool = 'pen' | 'rectangle';
interface MarkupHandle {
  undo(): Promise<void>;
  clear(): Promise<void>;
  exportImage(maxBytes: number): Promise<{ base64: string; thumbnail: string; id: string }>;
}

const MarkupView =
  Platform.OS === 'ios' || Platform.OS === 'android'
    ? requireNativeView<{
        ref: Ref<MarkupHandle>;
        style: StyleProp<ViewStyle>;
        imageData: { id: string; base64: string };
        tool: Tool;
        onMarkupChange(event: { nativeEvent: { count: number } }): void;
        onImageError(): void;
      }>('HhPhotos')
    : null;

interface Action {
  icon: MobileIconName;
  label: string;
  run(): void;
  selected?: boolean;
  disabled?: boolean;
}

export function ImagePreview({
  resetZoom,
  image,
  onClose,
  onSave,
  onReference,
  onShare,
  onLongPress,
}: {
  image: ChatImageSource;
  resetZoom: Ref<() => boolean>;
  onClose(): void;
  onSave(image: ChatImageSource): Promise<void>;
  onReference: ((image: ChatImageSource) => Promise<boolean>) | undefined;
  onShare(): void;
  onLongPress(): void;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const scroll = useRef<ScrollView>(null);
  const size = useRef({ width: 0, height: 0 });
  const lastTap = useRef(0);
  const zoomed = useRef(false);
  const editor = useRef<MarkupHandle>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [hasMarks, setHasMarks] = useState(false);
  const [exporting, setExporting] = useState(false);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useImperativeHandle(
    resetZoom,
    () => () => {
      const { width, height } = size.current;
      if (Platform.OS !== 'ios' || !zoomed.current || !width || !height || !scroll.current)
        return false;
      scroll.current.scrollResponderZoomTo({ x: 0, y: 0, width, height }, false);
      return true;
    },
    [],
  );
  const canMarkup = Boolean(
    MarkupView && onReference && /^data:image\/(png|jpeg|gif|webp);base64,/i.test(image.uri),
  );
  const editing = tool !== null;
  const previewID = useId();
  const pixels = useMemo(
    () =>
      editing ? { id: previewID + ':' + image.sourceKey, base64: imageBytes(image).base64 } : null,
    [editing, previewID, image.sourceKey, image.uri],
  );

  const toggleZoom = (x = size.current.width / 2, y = size.current.height / 2) => {
    const { width, height } = size.current;
    if (!width || !height || Platform.OS !== 'ios') return;
    const scale = zoomed.current ? 1 : 2.5;
    const w = width / scale,
      h = height / scale;
    scroll.current?.scrollResponderZoomTo({
      x: Math.max(0, Math.min(width - w, x - w / 2)),
      y: Math.max(0, Math.min(height - h, y - h / 2)),
      width: w,
      height: h,
      animated: true,
    });
  };

  const cancel = () => {
    setHasMarks(false);
    setTool(null);
  };
  const exportMarkup = async (attach: boolean) => {
    if (!editor.current || !hasMarks || exporting) return;
    setExporting(true);
    try {
      const result = await editor.current.exportImage(CHAT_ATTACHMENT_MAX_BYTES);
      if (!active.current) return;
      const marked: ChatImageSource = {
        label: t('chat.markup.name', { name: image.label.replace(/\.(png|jpe?g|gif|webp)$/i, '') }),
        sourceKey: 'markup:' + result.id,
        uri: 'data:image/png;base64,' + result.base64,
        ...(result.thumbnail ? { thumbnailUri: 'data:image/png;base64,' + result.thumbnail } : {}),
      };
      if (attach) {
        const added = await onReference?.(marked);
        if (!active.current) return;
        if (added) onClose();
        else Alert.alert(t('chat.markup.attachFailed'));
      } else {
        await onSave(marked);
      }
    } catch {
      if (active.current) Alert.alert(t('chat.markup.failed'));
    } finally {
      if (active.current) setExporting(false);
    }
  };

  const actions: Action[] = [];
  if (editing) {
    actions.push(
      {
        icon: 'edit',
        label: t('chat.markup.pen'),
        selected: tool === 'pen',
        run: () => setTool('pen'),
      },
      {
        icon: 'rectangle',
        label: t('chat.markup.rectangle'),
        selected: tool === 'rectangle',
        run: () => setTool('rectangle'),
      },
      {
        icon: 'undo',
        label: t('chat.markup.undo'),
        disabled: !hasMarks,
        run: () => void editor.current?.undo(),
      },
      {
        icon: 'trash',
        label: t('chat.markup.clear'),
        disabled: !hasMarks,
        run: () => void editor.current?.clear(),
      },
      {
        icon: 'download',
        label: t('chat.markup.save'),
        disabled: !hasMarks,
        run: () => void exportMarkup(false),
      },
    );
  } else {
    if (Platform.OS === 'ios' || Platform.OS === 'android')
      actions.push({ icon: 'download', label: t('chat.saveImage'), run: () => void onSave(image) });
    if (onReference)
      actions.push({
        icon: 'quote',
        label: t('chat.referenceImage'),
        run: () => {
          onClose();
          void onReference(image);
        },
      });
    if (canMarkup)
      actions.push({ icon: 'edit', label: t('chat.markup'), run: () => setTool('pen') });
  }

  const canvas =
    tool && MarkupView && pixels ? (
      <MarkupView
        ref={editor}
        style={styles.fill}
        imageData={pixels}
        tool={tool}
        onMarkupChange={({ nativeEvent }) => setHasMarks(nativeEvent.count > 0)}
        onImageError={() => {
          cancel();
          Alert.alert(t('chat.markup.failed'));
        }}
      />
    ) : null;

  return (
    <Screen
      header={
        editing ? (
          <AppBar
            title={t('chat.markup')}
            subtitle={t('chat.markup.hint')}
            left={
              <IconButton
                icon="close"
                accessibilityLabel={t('common.cancel')}
                disabled={exporting}
                onPress={cancel}
              />
            }
            right={
              exporting ? (
                <ActivityIndicator color={theme.colors.calloutBar} />
              ) : (
                <IconButton
                  icon="check"
                  size={23}
                  color={theme.colors.calloutBar}
                  accessibilityLabel={t('chat.markup.attach')}
                  disabled={!hasMarks || !onReference}
                  onPress={() => void exportMarkup(true)}
                />
              )
            }
          />
        ) : (
          <AppBar
            title={image.label}
            left={
              <IconButton
                icon="share"
                accessibilityLabel={t('chat.artifactShare')}
                onPress={onShare}
              />
            }
            right={
              <IconButton icon="close" accessibilityLabel={t('common.close')} onPress={onClose} />
            }
          />
        )
      }
    >
      {Platform.OS === 'android' ? (
        <View style={styles.fill} pointerEvents={exporting ? 'none' : 'auto'}>
          {canvas ?? (
            <AndroidImageZoom key={image.sourceKey} image={image} onLongPress={onLongPress} />
          )}
        </View>
      ) : (
        <ScrollView
          ref={scroll}
          style={styles.fill}
          contentContainerStyle={styles.fill}
          onLayout={(event) => {
            size.current = event.nativeEvent.layout;
          }}
          minimumZoomScale={1}
          maximumZoomScale={5}
          pinchGestureEnabled
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={32}
          onScroll={(event) => {
            zoomed.current = event.nativeEvent.zoomScale > 1.01;
          }}
          pointerEvents={exporting ? 'none' : 'auto'}
        >
          {canvas ?? (
            <Pressable
              style={styles.fill}
              accessibilityRole="imagebutton"
              accessibilityLabel={image.label}
              accessibilityActions={[{ name: 'zoom', label: t('chat.zoomImage') }]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === 'zoom') toggleZoom();
              }}
              onLongPress={onLongPress}
              onPress={({ nativeEvent }) => {
                const now = Date.now();
                if (now - lastTap.current < 300) {
                  lastTap.current = 0;
                  toggleZoom(nativeEvent.locationX, nativeEvent.locationY);
                } else lastTap.current = now;
              }}
            >
              <Image
                source={{ uri: image.uri }}
                accessibilityLabel={image.label}
                style={styles.fill}
                resizeMode="contain"
              />
            </Pressable>
          )}
        </ScrollView>
      )}
      {actions.length ? (
        <View style={[styles.toolbar, { borderTopColor: theme.colors.border }]}>
          {actions.map(({ label, icon, selected, disabled, run }) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: !!selected, disabled: exporting || !!disabled }}
              disabled={exporting || disabled}
              onPress={run}
              style={({ pressed }) => [
                styles.action,
                { opacity: exporting || disabled ? 0.32 : pressed ? 0.55 : 1 },
              ]}
            >
              <View
                style={[styles.symbol, selected && { backgroundColor: theme.colors.inkStrong }]}
              >
                <MobileIcon
                  name={icon}
                  size={22}
                  color={selected ? theme.colors.canvas : theme.colors.inkStrong}
                />
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}
    </Screen>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingVertical: 4,
  },
  action: { minWidth: 54, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  symbol: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
