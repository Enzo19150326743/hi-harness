import { useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { IconButton, MobileIcon } from '../../ui';
import { cancelCenter, DictationOverlay, SpokenText } from './DictationOverlay';
import type { DictationPhase, LevelListener } from './useDictation';

export function DictationControls({
  phase,
  draft,
  transcript,
  meter,
  capsule,
  actions,
  hasPrimary,
  onKeyboard,
  onStart,
  onFinish,
  onCancel,
  onEnterCancel,
}: {
  phase: DictationPhase;
  draft: string;
  transcript: string;
  meter: LevelListener;
  capsule: StyleProp<ViewStyle>;
  actions: ReactNode;
  hasPrimary: boolean;
  onKeyboard(): void;
  onStart(): void;
  onFinish(): void;
  onCancel(): void;
  onEnterCancel(): void;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const { width, height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const press = useRef<{ time: number; cancelling: boolean } | null>(null);
  const [sliding, setSliding] = useState(false);
  const listening = phase === 'listening';
  const finishing = phase === 'finishing';
  const cancelling = listening && sliding;
  const waiting = phase === 'preparing' || finishing;

  // The circle has a little extra reach. Use a larger exit radius to avoid
  // repeated haptics if the finger rests on its boundary.
  const inside = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) =>
    Math.hypot(pageX - width / 2, pageY - (height - bottom - cancelCenter)) <=
    (press.current?.cancelling ? 58 : 48);

  if (phase === 'review') {
    return (
      <View style={[capsule, styles.review]}>
        <SpokenText text={transcript} color={theme.colors.inkStrong} />
        <View style={styles.row}>
          <IconButton
            icon="close"
            accessibilityLabel={t('chat.dictation.cancel')}
            onPress={onCancel}
          />
          <Text style={[styles.label, theme.typography.subtext, { color: theme.colors.inkStrong }]}>
            {t('chat.dictation.review')}
          </Text>
          <IconButton
            icon="check"
            accessibilityLabel={t('chat.dictation.keep')}
            onPress={onFinish}
          />
        </View>
      </View>
    );
  }

  const label = waiting
    ? t(`chat.dictation.${phase}`)
    : cancelling
      ? t('chat.dictation.cancelOnRelease')
      : listening
        ? t('chat.dictation.finish')
        : t('chat.dictation.hold');

  return (
    <>
      {/* Keep the responder mounted and stationary underneath the recording UI. */}
      <View style={[capsule, (listening || finishing) && styles.covered]}>
        {draft ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('chat.dictation.edit', { text: draft })}
            onPress={onKeyboard}
            disabled={listening || waiting}
            style={styles.draft}
          >
            <Text
              numberOfLines={3}
              ellipsizeMode="head"
              style={[styles.flex, theme.typography.body, { color: theme.colors.inkStrong }]}
            >
              {draft}
            </Text>
            <MobileIcon name="edit" size={16} color={theme.colors.inkSecondary} />
          </Pressable>
        ) : null}
        <View style={styles.row}>
          <View style={styles.side}>
            <IconButton
              icon="keyboard"
              size={25}
              disabled={listening || finishing}
              accessibilityLabel={t('chat.dictation.keyboard')}
              onPress={onKeyboard}
            />
          </View>
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={t('chat.dictation.accessible')}
            accessibilityState={{ disabled: waiting, busy: waiting }}
            onAccessibilityTap={listening ? onFinish : onStart}
            onAccessibilityEscape={listening ? onCancel : undefined}
            onStartShouldSetResponder={() => phase === 'ready'}
            onResponderGrant={(event) => {
              press.current = { time: event.nativeEvent.timestamp, cancelling: false };
              setSliding(false);
              onStart();
            }}
            onResponderMove={(event) => {
              const current = press.current;
              if (!current) return;
              const hit = inside(event);
              if (hit === current.cancelling) return;
              current.cancelling = hit;
              setSliding(hit);
              if (hit) onEnterCancel();
            }}
            onResponderRelease={(event) => {
              const current = press.current;
              if (!current) return;
              const discard = inside(event) || event.nativeEvent.timestamp - current.time < 140;
              press.current = null;
              if (discard) onCancel();
              else onFinish();
            }}
            onResponderTerminationRequest={() => false}
            onResponderTerminate={() => {
              if (press.current) onCancel();
              press.current = null;
            }}
            style={[styles.hold, hasPrimary && styles.balance]}
          >
            {waiting ? (
              <ActivityIndicator size="small" color={theme.colors.inkMuted} />
            ) : (
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={[styles.holdText, { color: theme.colors.inkStrong }]}
              >
                {t('chat.dictation.hold')}
              </Text>
            )}
          </View>
          {actions}
        </View>
      </View>
      {(listening || finishing) && (
        <DictationOverlay
          meter={meter}
          transcript={transcript}
          cancelling={cancelling}
          finishing={finishing}
          bottom={bottom}
          height={height}
          onCancel={onCancel}
          onFinish={onFinish}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  review: { gap: 6, padding: 14 },
  covered: { opacity: 0 },
  row: { flexDirection: 'row', alignItems: 'center' },
  side: { width: 42, height: 44, alignItems: 'center', justifyContent: 'center' },
  draft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 3,
  },
  flex: { flex: 1 },
  label: { flex: 1, textAlign: 'center' },
  hold: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  balance: { paddingLeft: 42 },
  holdText: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
});
