import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/theme';
import { MobileIcon } from './Icon';

export function SectionHeader({
  label,
  collapsible = false,
  collapsed = false,
  onToggleCollapse,
  onAdd,
  addAccessibilityLabel,
}: {
  label: string;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onAdd?: () => void;
  addAccessibilityLabel?: string;
}) {
  const { theme } = useTheme();
  return (
    <View style={[styles.row, collapsible && styles.drawerHeader]}>
      <Pressable
        accessibilityRole={collapsible ? 'button' : 'header'}
        accessibilityState={collapsible ? { expanded: !collapsed } : undefined}
        disabled={!collapsible || !onToggleCollapse}
        onPress={onToggleCollapse}
        style={[styles.labelButton, collapsible && { minHeight: 44 }]}
      >
        <Text style={[theme.typography.sectionLabel, { color: theme.colors.inkMuted }]}>
          {label}
        </Text>
        {collapsible ? (
          <View style={collapsed ? styles.collapsedChevron : undefined}>
            <MobileIcon name="chevron-down" size={14} color={theme.colors.inkFaint} />
          </View>
        ) : null}
      </Pressable>
      {onAdd ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={addAccessibilityLabel ?? label}
          onPress={onAdd}
          style={({ pressed }) => [styles.addButton, pressed && { opacity: 0.55 }]}
        >
          <MobileIcon name="plus" size={18} color={theme.colors.inkSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingTop: 18,
    paddingBottom: 6,
  },
  drawerHeader: { paddingTop: 6, paddingBottom: 0, paddingLeft: 12, paddingRight: 0 },
  labelButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingRight: 8,
  },
  collapsedChevron: {
    transform: [{ rotate: '-90deg' }],
  },
  addButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
