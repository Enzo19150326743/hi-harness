import { Alert, Linking, StyleSheet, Switch, Text, View } from 'react-native';
import { mobileNoticeKinds } from '@hi-harness/contracts';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import { useTheme } from '../../theme/theme';
import { Button, Divider, SectionHeader } from '../../ui';

function NotificationSwitch({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const { theme } = useTheme();
  return (
    <View style={styles.row}>
      <Text style={[theme.typography.body, styles.label, { color: theme.colors.ink }]}>
        {label}
      </Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ false: theme.colors.borderStrong, true: theme.colors.inkStrong }}
        thumbColor={theme.colors.canvas}
      />
    </View>
  );
}

export function PushSettings() {
  const { iosPush } = useConnection();
  const { theme } = useTheme();
  const { t } = useLocale();
  if (!iosPush) return null;

  const { phase, enable, disable, kinds, setKind } = iosPush;
  const busy = phase === 'registering' || phase === 'sending' || phase === 'disabling';
  const enabled = !['off', 'disabling', 'disableFailed'].includes(phase);
  const openSettings = () => {
    void Linking.openSettings().catch(() => Alert.alert(t('push.openFailed')));
  };
  function action(message: string, label: string, onPress: () => void) {
    return (
      <View style={styles.action}>
        <Text
          accessibilityLiveRegion="polite"
          style={[theme.typography.subtext, styles.label, { color: theme.colors.inkMuted }]}
        >
          {message}
        </Text>
        <Button size="pill-sm" variant="secondary" label={label} onPress={onPress} />
      </View>
    );
  }

  return (
    <>
      <NotificationSwitch
        label={t('push.manage')}
        value={enabled}
        disabled={phase === 'disabling'}
        onChange={(value) => (value ? enable() : disable())}
      />
      {phase === 'needsPermission' && action(t('push.needsPermission'), t('push.allow'), enable)}
      {phase === 'denied' && action(t('push.denied'), t('push.settings'), openSettings)}
      {phase === 'disableFailed' && action(t('push.disableFailed'), t('push.retry'), disable)}
      {phase === 'registrationFailed' &&
        action(t('push.registrationFailed'), t('push.retry'), enable)}
      {phase === 'bindingFailed' && action(t('push.bindingFailed'), t('push.retry'), enable)}
      {enabled && (
        <>
          <Divider />
          <SectionHeader label={t('push.types')} />
          {mobileNoticeKinds.map((kind, index) => (
            <View key={kind}>
              {index > 0 && <Divider />}
              <NotificationSwitch
                label={t(`push.kind.${kind}`)}
                value={kinds.includes(kind)}
                disabled={busy}
                onChange={(value) => setKind(kind, value)}
              />
            </View>
          ))}
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingVertical: 12,
    gap: 12,
  },
  label: { flex: 1 },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    gap: 12,
    paddingBottom: 16,
  },
});
