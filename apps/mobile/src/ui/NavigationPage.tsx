import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector, type PanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { completeSwipe, edgeWidth } from '../state/navigation';

export function edgePan() {
  return Gesture.Pan()
    .enabled(Platform.OS === 'ios')
    .hitSlop({ left: 0, width: edgeWidth })
    .maxPointers(1)
    .activeOffsetX(12)
    .failOffsetX(-6)
    .failOffsetY([-8, 8]);
}

const LocalBack = createContext<((back: (() => void) | null) => void) | null>(null);

// Pages with their own detail view use exactly the same action for the chevron and swipe.
export function useDetailBack(back: (() => void) | null) {
  const register = useContext(LocalBack);
  const latest = useRef(back);
  latest.current = back;
  const active = back !== null;
  useLayoutEffect(() => {
    if (!register || !active) return;
    register(() => latest.current?.());
    return () => register(null);
  }, [active, register]);
}

export function NavigationPage({
  children,
  covered,
  onBack,
  openGesture,
}: {
  children: ReactNode;
  covered: boolean;
  onBack?: (() => void) | undefined;
  openGesture?: PanGesture | undefined;
}) {
  const { width } = useWindowDimensions();
  const [detail, setDetail] = useState<(() => void) | null>(null);
  const register = useRef((fn: (() => void) | null) => setDetail(() => fn)).current;
  const back = detail ?? onBack;
  const offset = useSharedValue(0);
  const position = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));
  const gesture = edgePan()
    .onUpdate(({ translationX }) => {
      'worklet';
      // Only a stacked page has a mounted predecessor to reveal underneath.
      if (!detail) offset.value = Math.max(0, translationX);
    })
    .onEnd(({ translationX, velocityX }, success) => {
      'worklet';
      if (success && back && completeSwipe(translationX, velocityX, width)) {
        if (detail) scheduleOnRN(back);
        else
          offset.value = withTiming(width, { duration: 120 }, (finished) => {
            if (finished) scheduleOnRN(back);
          });
      } else offset.value = withTiming(0, { duration: 150 });
    });

  const edge = back ? gesture : openGesture;
  const content = (
    <Animated.View style={[styles.page, position]}>
      <LocalBack.Provider value={register}>{children}</LocalBack.Provider>
    </Animated.View>
  );
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents={covered ? 'none' : 'auto'}
      accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
    >
      {edge ? <GestureDetector gesture={edge}>{content}</GestureDetector> : content}
    </View>
  );
}

const styles = StyleSheet.create({ page: { flex: 1 } });
