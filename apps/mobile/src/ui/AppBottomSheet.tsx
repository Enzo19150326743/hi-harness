import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { BackHandler, Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetScrollView,
  type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocale } from '../i18n/locale';
import { useTheme } from '../theme/theme';
import { MobileIcon } from './Icon';

function PresentedBottomSheet({
  title,
  onClose,
  onClosing,
  onBack,
  children,
}: {
  title: string;
  onClose: () => void;
  onClosing?: (() => void) | undefined;
  onBack?: (() => void) | undefined;
  children: ReactNode;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const insets = useSafeAreaInsets();
  const modalRef = useRef<BottomSheetModal>(null);

  useEffect(() => {
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (onBack) onBack();
      else modalRef.current?.dismiss();
      return true;
    });
    return () => handler.remove();
  }, [onBack]);

  useEffect(() => {
    // Blur the presenting screen before the sheet mounts its own autofocus fields.
    if (Platform.OS === 'ios') Keyboard.dismiss();
    const frame = requestAnimationFrame(() => {
      modalRef.current?.present();
    });
    return () => {
      cancelAnimationFrame(frame);
      modalRef.current?.dismiss();
    };
  }, []);

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        pressBehavior="close"
        opacity={theme.mode === 'dark' ? 0.62 : 0.34}
      />
    ),
    [theme.mode],
  );

  return (
    <BottomSheetModal
      ref={modalRef}
      enableDynamicSizing
      enablePanDownToClose
      keyboardBlurBehavior={Platform.OS === 'ios' ? 'restore' : 'none'}
      maxDynamicContentSize={620}
      onAnimate={(_from, to) => {
        if (to === -1) onClosing?.();
      }}
      onDismiss={onClose}
      backdropComponent={renderBackdrop}
      backgroundStyle={{
        backgroundColor: theme.colors.sheet,
        borderTopLeftRadius: theme.radius.sheet,
        borderTopRightRadius: theme.radius.sheet,
      }}
      handleIndicatorStyle={{
        backgroundColor: theme.colors.sheetHandle,
        width: 36,
        height: 4,
      }}
    >
      <BottomSheetScrollView
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            {onBack ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('common.back')}
                onPress={onBack}
                hitSlop={8}
                style={({ pressed }) => [styles.headerIcon, pressed && { opacity: 0.55 }]}
              >
                <MobileIcon name="chevron-left" size={20} color={theme.colors.ink} />
              </Pressable>
            ) : null}
            <Text
              numberOfLines={1}
              style={[
                theme.typography.sheetTitle,
                { color: theme.colors.inkStrong, flexShrink: 1 },
              ]}
            >
              {title}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            onPress={() => modalRef.current?.dismiss()}
            hitSlop={8}
            style={({ pressed }) => [styles.headerIcon, pressed && { opacity: 0.55 }]}
          >
            <MobileIcon name="close" size={18} color={theme.colors.inkSecondary} />
          </Pressable>
        </View>
        {children}
      </BottomSheetScrollView>
    </BottomSheetModal>
  );
}

/**
 * Single canonical bottom sheet primitive across the entire mobile app,
 * powered by @gorhom/bottom-sheet and mounted only while visible.
 */
export function AppBottomSheet({
  visible,
  title,
  onClose,
  onClosing,
  onBack,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  onClosing?: (() => void) | undefined;
  onBack?: (() => void) | undefined;
  children: ReactNode;
}) {
  if (!visible) return null;
  return (
    <PresentedBottomSheet title={title} onClose={onClose} onClosing={onClosing} onBack={onBack}>
      {children}
    </PresentedBottomSheet>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 20,
    paddingTop: 4,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
    gap: 12,
  },
  headerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerIcon: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
