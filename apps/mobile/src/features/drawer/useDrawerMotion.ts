import { useCallback, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import { Easing, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { completeSwipe } from '../../state/navigation';
import { useTheme } from '../../theme/theme';
import { edgePan } from '../../ui/NavigationPage';

const timing = { duration: 190, easing: Easing.out(Easing.cubic) };

export function useDrawerMotion(initialOpen: boolean, refresh: () => Promise<void>) {
  const { theme } = useTheme();
  const { width } = useWindowDimensions();
  const drawerWidth = Math.min(
    Math.round(width * theme.metrics.drawerWidthRatio),
    theme.metrics.drawerMaxWidth,
  );
  const progress = useSharedValue(initialOpen ? 1 : 0);
  const [visible, setVisible] = useState(initialOpen);
  const [navigating, setNavigating] = useState(false);
  const pending = useRef<(() => void) | undefined>(undefined);
  const begin = useCallback(() => {
    Keyboard.dismiss();
    setVisible(true);
  }, []);
  const closed = useCallback(() => {
    setVisible(false);
    setNavigating(false);
    const next = pending.current;
    pending.current = undefined;
    next?.();
  }, []);
  const opened = useCallback(() => {
    void refresh();
  }, [refresh]);
  const open = () => {
    begin();
    progress.value = withTiming(1, timing, (finished) => {
      if (finished) scheduleOnRN(opened);
    });
  };
  const close = (next?: () => void) => {
    if (pending.current) return;
    pending.current = next;
    if (next) setNavigating(true);
    progress.value = withTiming(0, timing, (finished) => {
      if (finished) scheduleOnRN(closed);
    });
  };

  const openGesture = useMemo(
    () =>
      edgePan()
        .onStart(() => {
          'worklet';
          scheduleOnRN(begin);
        })
        .onUpdate(({ translationX }) => {
          'worklet';
          progress.value = Math.min(1, Math.max(0, translationX / drawerWidth));
        })
        .onEnd(({ translationX, velocityX }, success) => {
          'worklet';
          const show = success && completeSwipe(translationX, velocityX, drawerWidth);
          progress.value = withTiming(show ? 1 : 0, timing, (finished) => {
            if (finished) scheduleOnRN(show ? opened : closed);
          });
        }),
    [begin, closed, drawerWidth, opened, progress],
  );

  const closeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(Platform.OS === 'ios' && !navigating)
        .maxPointers(1)
        .activeOffsetX(-12)
        .failOffsetX(6)
        .failOffsetY([-8, 8])
        .onUpdate(({ translationX }) => {
          'worklet';
          progress.value = Math.min(1, Math.max(0, 1 + translationX / drawerWidth));
        })
        .onEnd(({ translationX, velocityX }, success) => {
          'worklet';
          const hide = success && completeSwipe(-translationX, -velocityX, drawerWidth);
          progress.value = withTiming(hide ? 0 : 1, timing, (finished) => {
            if (hide && finished) scheduleOnRN(closed);
          });
        }),
    [closed, drawerWidth, progress, navigating],
  );

  return { visible, progress, drawerWidth, open, close, openGesture, closeGesture };
}
