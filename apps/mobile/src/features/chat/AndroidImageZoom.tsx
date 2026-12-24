import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useLocale } from '../../i18n/locale';
import type { ChatImageSource } from './image-file';

const initial = { scale: 1, x: 0, y: 0 };

// Android ScrollView has no zoomScale. Transform the image, keeping the touch
// target fixed so that a pinch or double tap can zoom about its focal point.
export function AndroidImageZoom({
  image,
  onLongPress,
}: {
  image: ChatImageSource;
  onLongPress(): void;
}) {
  const { t } = useLocale();
  const viewport = useSharedValue({ width: 0, height: 0 });
  const aspect = useSharedValue(1);
  const transform = useSharedValue(initial);
  const anchor = useSharedValue(initial);
  const position = useAnimatedStyle(() => {
    const { x, y, scale } = transform.value;
    return { transform: [{ translateX: x }, { translateY: y }, { scale }] };
  });

  function move(scale: number, x: number, y: number) {
    'worklet';
    const { width, height } = viewport.value;
    const limitX = Math.max(0, (Math.min(width, height * aspect.value) * scale - width) / 2);
    const limitY = Math.max(0, (Math.min(height, width / aspect.value) * scale - height) / 2);
    transform.value = {
      scale,
      x: Math.min(limitX, Math.max(-limitX, x)),
      y: Math.min(limitY, Math.max(-limitY, y)),
    };
  }

  const pinch = Gesture.Pinch()
    .onStart(({ focalX, focalY }) => {
      'worklet';
      const { scale, x, y } = transform.value;
      anchor.value = {
        scale,
        x: (focalX - viewport.value.width / 2 - x) / scale,
        y: (focalY - viewport.value.height / 2 - y) / scale,
      };
    })
    .onUpdate(({ focalX, focalY, scale }) => {
      'worklet';
      const next = Math.min(5, Math.max(1, anchor.value.scale * scale));
      move(
        next,
        focalX - viewport.value.width / 2 - anchor.value.x * next,
        focalY - viewport.value.height / 2 - anchor.value.y * next,
      );
    });
  const pan = Gesture.Pan()
    .averageTouches(true)
    .onChange(({ changeX, changeY, numberOfPointers }) => {
      'worklet';
      const { scale, x, y } = transform.value;
      if (numberOfPointers === 1 && scale > 1) move(scale, x + changeX, y + changeY);
    });
  const tap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDuration(280)
    .onEnd(({ x, y }, success) => {
      'worklet';
      if (!success) return;
      if (transform.value.scale > 1) transform.value = initial;
      else move(2.5, (viewport.value.width / 2 - x) * 1.5, (viewport.value.height / 2 - y) * 1.5);
    });
  const hold = Gesture.LongPress().onStart(() => {
    'worklet';
    scheduleOnRN(onLongPress);
  });

  return (
    <GestureDetector gesture={Gesture.Simultaneous(pan, pinch, Gesture.Race(hold, tap))}>
      <View
        style={styles.viewport}
        accessible
        accessibilityRole="imagebutton"
        accessibilityLabel={image.label}
        accessibilityActions={[{ name: 'zoom', label: t('chat.zoomImage') }]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === 'zoom') move(transform.value.scale > 1 ? 1 : 2.5, 0, 0);
        }}
        onLayout={({ nativeEvent: { layout } }) => {
          viewport.value = { width: layout.width, height: layout.height };
          transform.value = initial;
        }}
      >
        <Animated.Image
          source={{ uri: image.uri }}
          resizeMode="contain"
          style={[styles.image, position]}
          onLoad={({ nativeEvent: { source } }) => {
            if (source.width && source.height) aspect.value = source.width / source.height;
          }}
        />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden' },
  image: { flex: 1 },
});
