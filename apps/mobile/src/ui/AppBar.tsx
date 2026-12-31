import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme';
import { MobileIcon, type MobileIconName } from './Icon';

export function IconButton({
  icon,
  accessibilityLabel,
  onPress,
  size = 20,
  color,
  disabled = false,
}: {
  icon: MobileIconName;
  accessibilityLabel: string;
  onPress?: () => void;
  size?: number;
  color?: string;
  disabled?: boolean;
}) {
  const { theme } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled || !onPress}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [
        styles.iconButton,
        pressed && !disabled && { opacity: 0.55 },
        disabled && { opacity: 0.35 },
      ]}
    >
      <MobileIcon name={icon} size={size} color={color ?? theme.colors.ink} />
    </Pressable>
  );
}

export function AppBar({
  title,
  subtitle,
  titleLeading,
  titleDropdown = false,
  onTitlePress,
  left,
  right,
  showDivider = true,
}: {
  title: string;
  subtitle?: string | undefined;
  titleLeading?: ReactNode;
  titleDropdown?: boolean;
  onTitlePress?: () => void;
  left?: ReactNode;
  right?: ReactNode;
  showDivider?: boolean;
}) {
  const { theme } = useTheme();
  const heading = (
    <View style={{ flex: 1, alignItems: 'center', paddingVertical: 4 }}>
      <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center' }}>
        {titleLeading}
        <Text
          numberOfLines={1}
          style={[theme.typography.title, { color: theme.colors.inkStrong, flexShrink: 1 }]}
        >
          {title}
        </Text>
        {titleDropdown && (
          <MobileIcon name="chevron-down" size={14} color={theme.colors.inkMuted} />
        )}
      </View>
      {subtitle && (
        <Text numberOfLines={1} style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
          {subtitle}
        </Text>
      )}
    </View>
  );
  return (
    <View
      style={[
        styles.bar,
        {
          minHeight: theme.metrics.headerHeight,
          backgroundColor: theme.colors.canvas,
          borderBottomWidth: showDivider ? theme.metrics.hairline : 0,
          borderBottomColor: theme.colors.border,
        },
      ]}
    >
      <View style={styles.side}>{left}</View>
      {onTitlePress ? (
        <Pressable
          accessibilityRole="button"
          onPress={onTitlePress}
          style={({ pressed }) => [styles.titleButton, pressed && { opacity: 0.65 }]}
        >
          {heading}
        </Pressable>
      ) : (
        <View style={styles.titleButton}>{heading}</View>
      )}
      <View style={[styles.side, styles.sideRight]}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
  },
  side: {
    width: 44,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  sideRight: {
    alignItems: 'flex-end',
  },
  titleButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 8,
  },
  iconButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
