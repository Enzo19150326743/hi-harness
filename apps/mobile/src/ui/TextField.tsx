import { StyleSheet, Text, View, type TextInputProps } from 'react-native';
import { useTheme } from '../theme/theme';
import { FieldInput } from './FieldInput';

export function TextField({
  label,
  error,
  value,
  onChangeText,
  placeholder,
  disabled = false,
  style,
  ...rest
}: Omit<TextInputProps, 'editable'> & {
  label?: string | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
}) {
  const { theme } = useTheme();
  return (
    <View style={{ gap: theme.spacing.xs }}>
      {label ? (
        <Text style={[theme.typography.meta, { color: theme.colors.inkMuted, fontWeight: '500' }]}>
          {label}
        </Text>
      ) : null}
      <FieldInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.inkFaint}
        editable={!disabled}
        style={[
          styles.input,
          theme.typography.subtext,
          {
            color: theme.colors.inkStrong,
            backgroundColor: theme.colors.surfaceSubtle,
            borderColor: error ? theme.colors.danger : theme.colors.border,
            borderRadius: theme.radius.md,
            paddingHorizontal: theme.spacing.md,
            opacity: disabled ? 0.55 : 1,
          },
          style,
        ]}
        {...rest}
      />
      {error ? (
        <Text style={[theme.typography.meta, { color: theme.colors.danger }]}>{error}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  input: {
    minHeight: 44,
    borderWidth: 1,
    paddingVertical: 10,
  },
});
