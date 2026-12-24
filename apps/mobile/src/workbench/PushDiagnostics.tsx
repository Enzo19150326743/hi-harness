import { ActivityIndicator, Alert } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useLocale } from '../i18n/locale';
import { useConnection } from '../session/connection-manager';
import { ListRow, SectionHeader } from '../ui';

export function PushDiagnostics() {
  const { iosPush } = useConnection();
  const { t } = useLocale();
  if (!iosPush?.fingerprint) return null;
  const { fingerprint, phase, sendTest } = iosPush;
  const copy = async () => {
    try {
      const copied = await Clipboard.setStringAsync(fingerprint);
      Alert.alert(t(copied ? 'push.copied' : 'push.copyFailed'));
    } catch {
      Alert.alert(t('push.copyFailed'));
    }
  };
  return (
    <>
      <SectionHeader label={t('push.diagnostics')} />
      {phase !== 'bindingFailed' && (
        <ListRow
          title={t('push.test')}
          icon="bell"
          subtitle={phase === 'accepted' || phase === 'sendFailed' ? t(`push.${phase}`) : undefined}
          trailing={phase === 'sending' ? <ActivityIndicator /> : null}
          showDivider
          onPress={phase === 'sending' || phase === 'registering' ? undefined : sendTest}
        />
      )}
      <ListRow
        title={t('push.copy')}
        subtitle={fingerprint.slice(0, 12) + '…' + fingerprint.slice(-12)}
        icon="copy"
        showDivider
        onPress={() => void copy()}
      />
    </>
  );
}
