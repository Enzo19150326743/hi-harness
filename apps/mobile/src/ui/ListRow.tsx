import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme';
import { MobileIcon, type MobileIconName } from './Icon';

export function ListRow({
  title,
  subtitle,
  icon,
  leading,
  trailingText,
  trailing,
  showChevron = false,
  selected = false,
  active = false,
  expanded,
  destructive = false,
  showDivider = false,
  compact = false,
  onPress,
}: {
  title: string;
  subtitle?: string | undefined;
  icon?: MobileIconName | undefined;
  leading?: ReactNode;
  trailingText?: string | undefined;
  trailing?: ReactNode;
  showChevron?: boolean;
  selected?: boolean;
  active?: boolean;
  expanded?: boolean;
  destructive?: boolean;
  showDivider?: boolean;
  compact?: boolean;
  onPress?: (() => void) | undefined;
}) {
  const { theme } = useTheme();
  const titleColor = destructive ? theme.colors.danger : theme.colors.ink;
  const iconColor = destructive ? theme.colors.danger : theme.colors.inkSecondary;

  return (
    <View>
      <View
        style={[
          styles.row,
          active && { borderRadius: theme.radius.md, backgroundColor: theme.colors.drawerActive },
        ]}
      >
        <Pressable
          accessibilityState={{
            ...(active || selected ? { selected: true } : {}),
            ...(expanded !== undefined ? { expanded } : {}),
          }}
          accessibilityRole={onPress ? 'button' : undefined}
          disabled={!onPress}
          onPress={onPress}
          style={({ pressed }) => [
            styles.row,
            {
              flex: 1,
              minHeight: compact ? 44 : theme.metrics.rowMinHeight,
              paddingVertical: compact ? 8 : 12,
              paddingHorizontal: compact ? 12 : 4,
            },
            pressed && onPress && { opacity: 0.65 },
          ]}
        >
          {(leading || icon) && (
            <View style={styles.leading}>
              {leading ?? (icon ? <MobileIcon name={icon} size={18} color={iconColor} /> : null)}
            </View>
          )}
          <View style={styles.copy}>
            <Text
              numberOfLines={1}
              style={[
                active ? theme.typography.bodyStrong : theme.typography.body,
                { color: titleColor },
              ]}
            >
              {title}
            </Text>
            {subtitle ? (
              <Text
                numberOfLines={compact ? 1 : 2}
                style={[theme.typography.meta, styles.subtitle, { color: theme.colors.inkMuted }]}
              >
                {subtitle}
              </Text>
            ) : null}
          </View>
          <View style={styles.trailing}>
            {trailingText ? (
              <Text
                numberOfLines={1}
                style={[theme.typography.subtext, { color: theme.colors.inkMuted, flexShrink: 1 }]}
              >
                {trailingText}
              </Text>
            ) : null}
            {selected ? (
              <MobileIcon name="check" size={16} color={theme.colors.inkSecondary} />
            ) : null}
            {showChevron || expanded !== undefined ? (
              <MobileIcon
                name={expanded ? 'chevron-down' : 'chevron-right'}
                size={16}
                color={theme.colors.inkFaint}
              />
            ) : null}
          </View>
        </Pressable>
        {trailing ? <View style={styles.action}>{trailing}</View> : null}
      </View>
      {showDivider ? (
        <View
          style={{
            height: theme.metrics.hairline,
            backgroundColor: theme.colors.border,
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  action: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  leading: {
    width: 28,
    alignItems: 'flex-start',
    justifyContent: 'center',
    marginRight: 6,
  },
  copy: {
    flex: 1,
    justifyContent: 'center',
  },
  subtitle: {
    marginTop: 2,
  },
  trailing: {
    maxWidth: '56%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginLeft: 10,
  },
});
