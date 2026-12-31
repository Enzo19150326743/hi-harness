import { ActivityIndicator, Image, StyleSheet, View, type ImageSourcePropType } from 'react-native';
import type { SidechatSummary } from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { MobileIcon } from '../../ui';
import codex from '../../assets/runtime/codex.png';
import opencode from '../../assets/runtime/opencode.png';
import antigravity from '../../assets/runtime/antigravity.png';
import claude from '../../assets/runtime/claude.png';
import deepseek from '../../assets/runtime/deepseek.png';
import gemini from '../../assets/runtime/gemini.png';
import kimi from '../../assets/runtime/kimi.png';
import openclaw from '../../assets/runtime/openclaw.png';
import pi from '../../assets/runtime/pi.png';
import workbuddy from '../../assets/runtime/workbuddy.png';

// Raster variants of the desktop source-* marks, sized for a 3x display.
const icons: Record<string, ImageSourcePropType> = {
  codex,
  opencode,
  antigravity,
  'claude-code': claude,
  dsh: deepseek,
  gemini,
  kimi,
  openclaw,
  pi,
  workbuddy,
};

export function RuntimeIcon({
  kind,
  status,
  size = 23,
}: {
  kind: string;
  status?: SidechatSummary['status'];
  size?: number;
}) {
  const { theme } = useTheme();
  const source = Object.hasOwn(icons, kind) ? icons[kind] : undefined;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.mark, { width: size, height: size }]}
    >
      {source ? (
        <Image source={source} resizeMode="contain" style={{ width: size - 2, height: size - 2 }} />
      ) : (
        <MobileIcon name="harness" color={theme.colors.inkSecondary} size={size - 3} />
      )}
      {status && (
        <View style={[styles.state, { backgroundColor: theme.colors.drawerCanvas }]}>
          {status === 'running' ? (
            <ActivityIndicator size="small" color={theme.colors.success} style={styles.spinner} />
          ) : (
            <MobileIcon
              name={
                status === 'attention'
                  ? 'pause-circle'
                  : status === 'review'
                    ? 'clock'
                    : 'check-circle'
              }
              size={13}
              color={
                status === 'attention'
                  ? theme.colors.warning
                  : status === 'review'
                    ? theme.colors.calloutBar
                    : theme.colors.success
              }
            />
          )}
        </View>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  mark: {
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
  },
  state: {
    position: 'absolute',
    bottom: -5,
    right: -6,
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spinner: { transform: [{ scale: 0.68 }] },
});
