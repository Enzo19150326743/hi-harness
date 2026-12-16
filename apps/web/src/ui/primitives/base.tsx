import type { ReactNode, PropsWithChildren } from 'react';
import type { TextProps, ViewProps, ViewStyle } from 'react-native';
import { Text, View, SafeAreaView, StyleSheet, Pressable, ActivityIndicator } from '../rn.js';
import { useTheme, useCopy, type ClientTheme } from '../theme/index.js';
import { Icon, type IconName } from './Icon.js';

export const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fill: { flex: 1, minWidth: 0 },
  center: { alignItems: 'center', justifyContent: 'center' },
  mono: { fontFamily: 'var(--font-mono)' },
});
export function Label({
  variant = 'body',
  style,
  ...props
}: TextProps & { variant?: keyof ClientTheme['typography'] }) {
  const t = useTheme();
  return (
    <Text
      {...props}
      style={[
        { color: t.colors.ink, fontFamily: 'inherit' },
        t.typography[variant],
        variant === 'mono' && styles.mono,
        style,
      ]}
    />
  );
}
export function Row({ style, ...props }: ViewProps) {
  return <View {...props} style={[styles.row, style]} />;
}
export function Screen({ children, centered = false }: PropsWithChildren<{ centered?: boolean }>) {
  const { colors, metrics } = useTheme();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.canvas }}>
      <View
        style={{
          flex: 1,
          width: '100%',
          alignSelf: 'center',
          maxWidth: centered ? metrics.desktopContentMaxWidth : undefined,
        }}
      >
        {children}
      </View>
    </SafeAreaView>
  );
}
export interface IconButtonProps {
  icon: IconName;
  label: string;
  onPress: () => void;
  color?: string;
  background?: string;
  disabled?: boolean;
  size?: number;
}
export function IconButton({
  icon,
  label,
  onPress,
  color,
  background,
  disabled,
  size = 36,
}: IconButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.center,
        {
          height: size,
          width: size,
          borderRadius: size / 2,
          backgroundColor: background,
          opacity: disabled ? 0.42 : pressed ? 0.55 : 1,
        },
      ]}
    >
      <Icon name={icon} size={Math.min(20, size * 0.56)} color={color} />
    </Pressable>
  );
}
export interface AppBarProps {
  title: string;
  subtitle?: string | undefined;
  left?: ReactNode;
  actions?: ReactNode;
  align?: 'center' | 'leading';
}
export function AppBar({ title, subtitle, left, actions, align = 'center' }: AppBarProps) {
  const { colors, metrics } = useTheme(),
    center = align === 'center';
  return (
    <Row
      style={{
        height: metrics.headerHeight,
        paddingHorizontal: 10,
        borderBottomWidth: metrics.hairline,
        borderColor: colors.border,
      }}
    >
      <Row style={center && styles.fill}>{left}</Row>
      <View style={{ flexShrink: 1, alignItems: center ? 'center' : 'flex-start' }}>
        <Label numberOfLines={1} variant="title">
          {title}
        </Label>
        {subtitle && (
          <Label variant="meta" numberOfLines={1} style={{ color: colors.inkMuted }}>
            {subtitle}
          </Label>
        )}
      </View>
      <Row style={[styles.fill, { justifyContent: 'flex-end', gap: 0 }]}>{actions}</Row>
    </Row>
  );
}
export interface ButtonProps {
  label: string;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  icon?: IconName;
  onPress?: (() => void) | undefined;
}
export function Button({
  label,
  variant = 'primary',
  size = 'md',
  loading,
  disabled,
  fullWidth,
  icon,
  onPress,
}: ButtonProps) {
  const { colors: c, radius, metrics } = useTheme(),
    small = size === 'sm';
  const [backgroundColor, color] =
    variant === 'ghost'
      ? (['transparent', c.inkSecondary] as const)
      : ([c[`${variant}Button`], c[`${variant}ButtonText`]] as const);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: loading, disabled: disabled || loading }}
      disabled={disabled || loading}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        styles.center,
        {
          minHeight: small ? 34 : size === 'md' ? metrics.rowMinHeight : 50,
          paddingHorizontal: small ? 14 : 18,
          gap: 8,
          alignSelf: fullWidth ? 'stretch' : 'center',
          width: fullWidth ? '100%' : undefined,
          borderRadius: small ? radius.pill : radius.md,
          backgroundColor,
          opacity: disabled ? 0.45 : pressed ? 0.7 : 1,
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={color} />
      ) : (
        icon && <Icon name={icon} size={16} color={color} />
      )}
      <Label variant="bodyStrong" style={[{ color }, small && { fontSize: 13, lineHeight: 19 }]}>
        {label}
      </Label>
    </Pressable>
  );
}
export function InitialAvatar({
  name,
  size = 32,
  children,
}: PropsWithChildren<{ name: string; size?: number }>) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityLabel={name}
      style={[
        styles.center,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: colors.avatarSurface,
        },
      ]}
    >
      {children ?? (
        <Label
          style={{
            fontSize: size * 0.46,
            lineHeight: size,
            fontWeight: '600',
            color: colors.avatarText,
          }}
        >
          {Array.from(name.trim())[0]?.toUpperCase()}
        </Label>
      )}
    </View>
  );
}
const haiAvatar = new URL('../../assets/hai-avatar.png', import.meta.url).href;
export function HaiAvatar({
  size = 24,
  unclipped = false,
}: {
  size?: number;
  unclipped?: boolean;
}) {
  return (
    <img
      alt=""
      src={haiAvatar}
      width={size}
      height={size}
      style={{ objectFit: 'contain', borderRadius: unclipped ? 0 : '50%' }}
    />
  );
}
export function Divider() {
  const { colors, metrics } = useTheme();
  return <View style={{ height: metrics.hairline, backgroundColor: colors.border }} />;
}
export function DateSeparator({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <Row style={{ alignSelf: 'center' }}>
      <View style={{ width: 24 }}>
        <Divider />
      </View>
      <Label variant="meta" style={{ color: colors.inkMuted, letterSpacing: 1 }}>
        {label}
      </Label>
      <View style={{ width: 24 }}>
        <Divider />
      </View>
    </Row>
  );
}
export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent';
export function useTone(tone: Tone = 'neutral') {
  const { colors: c } = useTheme();
  return {
    color: tone === 'neutral' ? c.inkSecondary : c[tone],
    backgroundColor: tone === 'neutral' ? c.secondaryButton : c[`${tone}Soft`],
  };
}
export interface StatusProps {
  label: string;
  tone?: Tone;
}
export function StatusLabel({ label, tone = 'neutral' }: StatusProps) {
  const { color } = useTone(tone);
  const icons = {
    success: 'check-circle',
    warning: 'spinner',
    danger: 'shield-alert',
    neutral: 'circle',
    accent: 'spinner',
  } as const;
  return (
    <Row style={{ gap: 6 }}>
      <Icon name={icons[tone]} color={color} size={15} />
      <Label variant="meta" style={{ color, fontWeight: '500' }}>
        {label}
      </Label>
    </Row>
  );
}
export function Badge({ label, tone }: StatusProps) {
  const { color, backgroundColor } = useTone(tone);
  return (
    <Label
      variant="meta"
      style={{
        color,
        backgroundColor,
        overflow: 'hidden',
        borderRadius: 12,
        paddingHorizontal: 8,
        paddingVertical: 2,
        fontWeight: '500',
      }}
    >
      {label}
    </Label>
  );
}
export interface ListRowProps {
  title: string;
  subtitle?: string | undefined;
  leading?: ReactNode;
  trailing?: ReactNode;
  value?: string;
  chevron?: boolean;
  active?: boolean | undefined;
  danger?: boolean;
  onPress?: (() => void) | undefined;
  style?: ViewStyle;
}
export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  value,
  chevron,
  active,
  danger,
  onPress,
  style,
}: ListRowProps) {
  const { colors: c, metrics } = useTheme();
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        {
          width: '100%',
          minHeight: metrics.rowMinHeight,
          paddingVertical: 8,
          gap: 12,
          opacity: pressed ? 0.55 : 1,
        },
        style,
      ]}
    >
      {leading}
      <View style={[styles.fill, { gap: 2 }]}>
        <Label
          variant={active ? 'bodyStrong' : 'body'}
          numberOfLines={active === undefined ? 0 : 1}
          style={{ color: danger ? c.danger : c.ink }}
        >
          {title}
        </Label>
        {subtitle && (
          <Label variant="meta" numberOfLines={2} style={{ color: c.inkMuted }}>
            {subtitle}
          </Label>
        )}
      </View>
      {value && (
        <Label variant="subtext" style={{ color: c.inkMuted }}>
          {value}
        </Label>
      )}
      {trailing}
      {chevron && <Icon name="chevron-right" size={16} color={c.inkMuted} />}
    </Pressable>
  );
}
export function SectionHeader({ title, action }: { title: string; action?: ReactNode }) {
  const { colors: c } = useTheme();
  return (
    <Row style={{ minHeight: 32 }}>
      <Label
        variant="sectionLabel"
        style={[styles.fill, { textTransform: 'uppercase', letterSpacing: 1, color: c.inkMuted }]}
      >
        {title}
      </Label>
      {action}
    </Row>
  );
}
export interface BannerProps extends StatusProps {
  action?: ButtonProps | undefined;
  trailing?: ReactNode;
  icon?: IconName;
}
export function Banner({ label, tone, icon, action, trailing }: BannerProps) {
  const { color, backgroundColor } = useTone(tone);
  return (
    <Row
      style={{
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: 12,
        backgroundColor,
        flexWrap: 'wrap',
        gap: 8,
      }}
    >
      {icon && <Icon name={icon} color={color} size={17} />}
      <Label variant="subtext" style={{ color, flexGrow: 1, flexBasis: 76 }}>
        {label}
      </Label>
      {trailing}
      {action && <Button variant="ghost" size="sm" {...action} />}
    </Row>
  );
}
export interface StateProps {
  title?: string;
  description?: string;
  action?: ButtonProps | undefined;
  icon?: IconName;
}
function State({
  title,
  description,
  action,
  icon = 'bell',
  loading = false,
  error = false,
}: StateProps & { loading?: boolean; error?: boolean }) {
  const { colors: c } = useTheme(),
    t = useCopy();
  return (
    <View style={[styles.center, { padding: 24, gap: 8 }]}>
      {loading ? (
        <ActivityIndicator color={c.accent} />
      ) : (
        <Icon name={icon} size={26} color={error ? c.danger : c.inkMuted} />
      )}
      <Label variant="subtext">
        {title ??
          (loading
            ? t('加载中…', 'Loading…')
            : error
              ? t('加载失败', 'Could not load')
              : t('暂无内容', 'Nothing here yet'))}
      </Label>
      {description && (
        <Label variant="meta" style={{ color: c.inkMuted, textAlign: 'center' }}>
          {description}
        </Label>
      )}
      {action && <Button size="sm" variant="secondary" {...action} />}
    </View>
  );
}
export function EmptyState(props: StateProps) {
  return <State {...props} />;
}
export function ErrorState(props: StateProps) {
  return <State icon="alert" error {...props} />;
}
export function LoadingState(props: StateProps) {
  return <State loading {...props} />;
}
