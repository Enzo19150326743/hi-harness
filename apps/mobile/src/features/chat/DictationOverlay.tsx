import { memo, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { MobileIcon } from '../../ui';
import type { LevelListener } from './useDictation';

const baseHeight = 82;
const cancelBand = 124;
const diameter = 64;
const circleTop = 20;
export const cancelCenter = baseHeight + cancelBand - circleTop - diameter / 2;

const barCount = 42;

function WaveBar({
  heights,
  index,
  color,
}: {
  heights: SharedValue<number[]>;
  index: number;
  color: string;
}) {
  const style = useAnimatedStyle(() => ({
    transform: [{ scaleY: heights.value[index]! / 6 }],
  }));
  return <Animated.View style={[styles.bar, { backgroundColor: color }, style]} />;
}

const Waveform = memo(function Waveform({ meter, color }: { meter: LevelListener; color: string }) {
  // Android recognizers can omit RMS samples. Keep bars hidden until the first one.
  const heights = useSharedValue(Array<number>(barCount).fill(Platform.OS === 'android' ? 0 : 3));
  useEffect(() => {
    // Only real RMS samples advance the history. Interpolate the whole row on
    // the UI thread, without reading shared values or laying out bars on JS.
    let history = Array<number>(barCount).fill(3);
    meter.current = (level) => {
      history = [...history.slice(1), 3 + level * level * 22];
      heights.value = withTiming(history, { duration: 55, easing: Easing.linear });
    };
    return () => {
      meter.current = null;
    };
  }, [heights, meter]);
  return (
    <View style={styles.wave} accessible={false}>
      {Array.from({ length: barCount }, (_, index) => (
        <WaveBar key={index} heights={heights} index={index} color={color} />
      ))}
    </View>
  );
});

export function SpokenText({ text, color }: { text: string; color: string }) {
  const { theme } = useTheme();
  const scroll = useRef<ScrollView>(null);
  const follow = () => scroll.current?.scrollToEnd({ animated: false });
  return (
    <ScrollView
      ref={scroll}
      style={styles.preview}
      onLayout={follow}
      onContentSizeChange={follow}
      bounces={false}
    >
      <Text style={[theme.typography.body, styles.transcript, { color }]}>{text}</Text>
    </ScrollView>
  );
}

export function DictationOverlay({
  meter,
  transcript,
  cancelling,
  finishing,
  bottom,
  height,
  onCancel,
  onFinish,
}: {
  meter: LevelListener;
  transcript: string;
  cancelling: boolean;
  finishing: boolean;
  bottom: number;
  height: number;
  onCancel(): void;
  onFinish(): void;
}) {
  const { t } = useLocale();
  const { theme, mode } = useTheme();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (finishing) return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [finishing]);
  const time = [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  const dark = mode === 'dark';
  const charcoal = dark ? '#E4E4E7' : '#27272A';
  const target = useAnimatedStyle(() => ({
    transform: [{ scale: withTiming(cancelling ? 1.17 : 1, { duration: 115 }) }],
  }));

  return (
    <View
      style={[styles.overlay, { bottom: -bottom, height: Math.min(height, 590 + bottom) }]}
      pointerEvents="box-none"
      accessibilityViewIsModal
    >
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <LinearGradient id="recordingShade" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor="#0C0D10" stopOpacity={0} />
            <Stop offset="27%" stopColor="#0C0D10" stopOpacity={0.3} />
            <Stop offset="62%" stopColor="#0C0D10" stopOpacity={dark ? 0.8 : 0.73} />
            <Stop offset="100%" stopColor="#0C0D10" stopOpacity={0.94} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#recordingShade)" />
      </Svg>
      <View
        pointerEvents="none"
        style={[
          styles.bubble,
          { backgroundColor: dark ? '#29292D' : '#FAFAFB' },
          cancelling && styles.dim,
        ]}
      >
        <View style={[styles.status, cancelling && styles.quiet]}>
          <Waveform meter={meter} color={charcoal} />
          <Text style={[theme.typography.subtext, styles.clock, { color: charcoal }]}>{time}</Text>
        </View>
        <View>
          <View style={cancelling && styles.invisible} accessibilityElementsHidden={cancelling}>
            {transcript ? (
              <SpokenText text={transcript} color={charcoal} />
            ) : (
              <Text style={[theme.typography.body, { color: theme.colors.inkSecondary }]}>
                {t('chat.dictation.listening')}
              </Text>
            )}
          </View>
          {cancelling && (
            <View style={[StyleSheet.absoluteFill, styles.center]}>
              <Text style={[theme.typography.bodyStrong, styles.centerText, { color: charcoal }]}>
                {t('chat.dictation.discardHint')}
              </Text>
            </View>
          )}
        </View>
      </View>
      <View style={[styles.cancelBand, finishing && styles.invisible]} pointerEvents="box-none">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.dictation.cancel')}
          disabled={finishing}
          onPress={onCancel}
          hitSlop={12}
        >
          <Animated.View style={[styles.circle, cancelling && styles.red, target]}>
            <MobileIcon name="close" size={35} strokeWidth={1.7} color="#FAFAFA" />
          </Animated.View>
        </Pressable>
        <Text style={[theme.typography.subtext, styles.cancelHint]}>
          {t(cancelling ? 'chat.dictation.cancelOnRelease' : 'chat.dictation.hint')}
        </Text>
      </View>
      <View style={[styles.base, { height: baseHeight + bottom }, cancelling && styles.quiet]}>
        <Svg
          style={StyleSheet.absoluteFill}
          height="100%"
          width="100%"
          viewBox="0 0 400 120"
          preserveAspectRatio="none"
          pointerEvents="none"
        >
          <Path d="M0 38 Q200 -38 400 38 V120 H0 Z" fill={dark ? '#3A3A3F' : '#F1F1F3'} />
        </Svg>
        <Pressable
          onPress={onFinish}
          accessibilityRole="button"
          accessibilityLabel={t('chat.dictation.finish')}
          disabled={finishing || cancelling}
          style={styles.release}
        >
          <Text style={[theme.typography.bodyStrong, styles.centerText, { color: charcoal }]}>
            {t(finishing ? 'chat.dictation.finishing' : 'chat.dictation.release')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  bubble: {
    width: '84%',
    maxWidth: 390,
    paddingHorizontal: 18,
    paddingVertical: 14,
    gap: 8,
    borderRadius: 22,
  },
  status: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  wave: {
    flex: 1,
    height: 26,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  bar: { width: 3, height: 6, borderRadius: 2 },
  clock: { fontWeight: '500', fontVariant: ['tabular-nums'] },
  preview: { maxHeight: 120, flexGrow: 0 },
  transcript: { fontSize: 16, lineHeight: 24 },
  center: { justifyContent: 'center', alignItems: 'center' },
  centerText: { textAlign: 'center' },
  dim: { opacity: 0.78 },
  quiet: { opacity: 0.45 },
  invisible: { opacity: 0 },
  cancelBand: { height: cancelBand, paddingTop: circleTop, alignItems: 'center' },
  circle: {
    width: diameter,
    height: diameter,
    borderRadius: diameter / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.32)',
  },
  red: { backgroundColor: '#E04145', borderColor: 'transparent' },
  cancelHint: { marginTop: 9, color: '#FAFAFA', fontWeight: '500' },
  base: { width: '100%', alignItems: 'center' },
  release: {
    height: baseHeight,
    justifyContent: 'center',
    paddingBottom: 4,
    paddingHorizontal: 18,
  },
});
