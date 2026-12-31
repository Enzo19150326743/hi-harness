import { requireNativeView } from 'expo';
import { useEffect, useMemo, useState } from 'react';
import {
  AppState,
  Keyboard,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewProps,
} from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { MobileIcon, type MobileIconName } from '../../ui';

type Preview = { runId: string | null; manual: boolean };
interface Control {
  preview(): Promise<Preview>;
  addListener(name: 'onPreviewChange', update: (state: Preview) => void): { remove(): void };
  takeControl(id: string, take: boolean): Promise<void>;
  previewBack(id: string): Promise<void>;
  endPreview(id: string): Promise<void>;
}

const native =
  Platform.OS === 'android'
    ? (globalThis.expo?.modules?.HhComputerUse as Control | undefined)
    : undefined;
const Surface = native?.preview
  ? requireNativeView<ViewProps & { runId: string }>('HhComputerUse')
  : null;

export function ComputerUseWindow({
  runId,
  running,
  onStop,
}: {
  runId: string | undefined;
  running: boolean;
  onStop: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<Preview>();
  useEffect(() => {
    if (!native?.preview) return;
    const read = () => void native.preview().then(setPreview);
    const events = native.addListener('onPreviewChange', setPreview);
    const resume = AppState.addEventListener('change', (state) => {
      if (state === 'active') read();
    });
    read();
    return () => {
      events.remove();
      resume.remove();
    };
  }, []);
  useEffect(() => {
    if (runId && preview?.runId === runId && !running) void native?.endPreview(runId);
  }, [runId, running, preview?.runId]);
  if (!runId || !running || !native || !Surface || preview?.runId !== runId) return null;
  return (
    <WindowContent
      key={runId}
      id={runId}
      manual={preview.manual}
      control={native}
      onStop={onStop}
    />
  );
}

function WindowContent({
  id,
  manual,
  control,
  onStop,
}: {
  id: string;
  manual: boolean;
  control: Control;
  onStop: () => Promise<void>;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const [mode, setMode] = useState<'small' | 'large' | 'hidden'>('small');
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [corner, setCorner] = useState({ right: true, bottom: true });
  const [drag, setDrag] = useState({ x: 0, y: 0 });
  function expand() {
    Keyboard.dismiss();
    setMode('large');
  }
  const hidden = mode === 'hidden';
  const large = mode === 'large' || manual;
  const pad = 12;
  const bar = large ? 44 : hidden ? 0 : 34;
  const width = hidden
    ? 46
    : Math.floor(
        Math.min(
          large ? area.width - 2 * pad : area.width * 0.36,
          (area.height - 2 * pad - bar) / 2,
        ),
      );
  const height = hidden ? 46 : width * 2 + bar;
  const maxX = area.width - width - pad,
    maxY = area.height - height - pad;
  const left = large
    ? (area.width - width) / 2
    : Math.max(pad, Math.min(maxX, (corner.right ? maxX : pad) + drag.x));
  const top = large
    ? (area.height - height) / 2
    : Math.max(pad, Math.min(maxY, (corner.bottom ? maxY : pad) + drag.y));
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, g) => !large && Math.hypot(g.dx, g.dy) > 5,
        onPanResponderMove: (_, g) => setDrag({ x: g.dx, y: g.dy }),
        onPanResponderRelease: (_, g) => {
          setCorner({
            right: (corner.right ? maxX : pad) + g.dx + width / 2 > area.width / 2,
            bottom: (corner.bottom ? maxY : pad) + g.dy + height / 2 > area.height / 2,
          });
          setDrag({ x: 0, y: 0 });
        },
        onPanResponderTerminate: () => setDrag({ x: 0, y: 0 }),
      }),
    [area.width, area.height, corner, height, large, maxX, maxY, width],
  );
  const bg = theme.colors.canvas,
    ink = theme.colors.inkStrong;
  const accent = manual ? '#C26A13' : '#129269';
  function button(name: MobileIconName, label: string, press: () => void) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={4}
        style={styles.button}
        onPress={press}
      >
        <MobileIcon name={name} color={ink} size={17} />
      </Pressable>
    );
  }
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="box-none"
      onLayout={(e) => setArea(e.nativeEvent.layout)}
    >
      {large ? (
        <Pressable
          style={styles.scrim}
          accessibilityLabel={t('cua.minimize')}
          onPress={() => !manual && setMode('small')}
        />
      ) : null}
      {area.height > 90 && width > 0 && Surface ? (
        <View
          {...pan.panHandlers}
          style={[
            styles.frame,
            {
              width,
              height,
              left,
              top,
              borderRadius: hidden ? 23 : 16,
              backgroundColor: bg,
              borderColor: accent,
            },
          ]}
        >
          {hidden ? (
            <Pressable
              style={styles.center}
              accessibilityLabel={t('cua.show')}
              onPress={() => setMode('small')}
            >
              <MobileIcon name="rectangle" size={23} color={ink} />
              <View style={[styles.dot, styles.live, { backgroundColor: accent }]} />
            </Pressable>
          ) : (
            <>
              <View style={[styles.bar, { height: bar }]}>
                {manual
                  ? button('chevron-left', t('cua.back'), () => void control.previewBack(id))
                  : null}
                <Pressable
                  style={styles.title}
                  disabled={large}
                  onPress={expand}
                  accessibilityLabel={large ? t('cua.preview') : t('cua.expand')}
                >
                  <View style={[styles.dot, { backgroundColor: accent }]} />
                  <Text numberOfLines={1} style={[styles.label, { color: ink }]}>
                    {t(manual ? 'cua.control' : 'cua.preview')}
                  </Text>
                </Pressable>
                {large ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void control.takeControl(id, !manual)}
                    style={styles.action}
                  >
                    <Text style={[styles.label, { color: accent }]}>
                      {t(manual ? 'cua.resume' : 'cua.take')}
                    </Text>
                  </Pressable>
                ) : null}
                {large
                  ? button('stop', t('cua.stop'), async () => {
                      await control.takeControl(id, true);
                      await onStop();
                    })
                  : null}
                {!manual
                  ? button('chevron-down', t('cua.minimize'), () =>
                      setMode(large ? 'small' : 'hidden'),
                    )
                  : null}
              </View>
              <View style={styles.image}>
                <Surface
                  runId={id}
                  pointerEvents={manual ? 'auto' : 'none'}
                  style={StyleSheet.absoluteFill}
                />
                {!large ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('cua.expand')}
                    style={StyleSheet.absoluteFill}
                    onPress={expand}
                  />
                ) : null}
              </View>
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', borderWidth: 1.5, overflow: 'hidden', elevation: 8 },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.36)' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
  title: { flex: 1, flexDirection: 'row', gap: 5, alignItems: 'center', paddingLeft: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  live: { position: 'absolute', right: 8, top: 9 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  button: { width: 30, height: '100%', alignItems: 'center', justifyContent: 'center' },
  action: { paddingHorizontal: 7, height: '100%', justifyContent: 'center' },
  label: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  image: { flex: 1, overflow: 'hidden' },
});
