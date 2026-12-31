import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Linking,
  PermissionsAndroid,
  Platform,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { AppBottomSheet, Button, ListRow, SectionHeader, StatusLabel } from '../../ui';

const steps = {
  developer: { title: 'wireless.developer', body: 'wireless.build', action: 'wireless.about' },
  notifications: {
    title: 'wireless.notifications',
    body: 'wireless.allow',
    action: 'wireless.openNotifications',
  },
  ready: { title: 'wireless.start', action: 'wireless.open' },
  offline: { title: 'wireless.offline', body: 'wireless.reconnect', action: 'wireless.open' },
  usb: { title: 'computerUse.usbWaiting', body: 'computerUse.usbGuide', action: 'common.cancel' },
  usbFailed: { title: 'wireless.offline', body: 'computerUse.usbFailed', action: 'common.retry' },
} as const;

type Step = keyof typeof steps;
type BackgroundStatus = 'off' | 'on' | 'disconnected' | 'connecting' | 'usb';

interface ComputerUseModule {
  execute(action: string): Promise<string>;
  addListener(event: 'onBackgroundChange', listener: () => void): { remove(): void };
  backgroundStatus(): Promise<BackgroundStatus>;
  disableBackground(): Promise<void>;
  wirelessStatus(
    checkNotifications: boolean,
  ): Promise<Exclude<Step, 'usb' | 'usbFailed'> | 'paired'>;
  openWirelessSettings(notifications: boolean): Promise<boolean>;
  activateUsb(): Promise<boolean>;
  cancelUsb(): void;
}

export function getComputerUse() {
  const native = globalThis.expo?.modules?.HhComputerUse as ComputerUseModule | undefined;
  return native?.backgroundStatus ? native : undefined;
}

export function ComputerUseSettings({ native }: { native: ComputerUseModule }) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const [accessible, setAccessible] = useState<boolean>();
  const [mode, setMode] = useState<BackgroundStatus | 'unknown' | 'disabling'>();
  const [step, setStep] = useState<Step>();
  const awaitingSettings = useRef<'notifications' | 'device' | null>(null);

  const readMode = useCallback(async () => {
    try {
      const status = await native.backgroundStatus();
      setMode(status);
      if (status === 'on') setStep(undefined);
      if (status === 'usb') setStep('usb');
    } catch {
      setMode('unknown');
    }
  }, [native]);

  const connect = useCallback(
    async (checkNotifications = false) => {
      setMode('connecting');
      try {
        const next = await native.wirelessStatus(checkNotifications);
        setStep(next === 'paired' ? undefined : next);
      } catch {
        setStep('offline');
      }
      await readMode();
    },
    [native, readMode],
  );

  useEffect(() => {
    async function readAccess() {
      try {
        const status = JSON.parse(await native.execute(JSON.stringify({ type: 'status' })));
        setAccessible(status.accessibility);
      } catch {
        setAccessible(undefined);
      }
    }

    void readAccess();
    void readMode();
    const changes = native.addListener('onBackgroundChange', () => void readMode());
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void readAccess();
      const destination = awaitingSettings.current;
      awaitingSettings.current = null;
      if (destination) void connect(destination === 'notifications');
      else void readMode();
    });
    return () => {
      subscription.remove();
      changes.remove();
    };
  }, [native, connect, readMode]);

  async function disable() {
    setMode('disabling');
    try {
      await native.disableBackground();
    } catch {
      Alert.alert(t('computerUse.disableFailed'));
    }
    await readMode();
  }

  async function openSettings() {
    try {
      if (
        Platform.OS === 'android' &&
        Platform.Version >= 33 &&
        (step === 'ready' || step === 'offline')
      ) {
        const permission = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
        );
        if (permission !== PermissionsAndroid.RESULTS.GRANTED) {
          setStep('notifications');
          return;
        }
      }
      awaitingSettings.current = step === 'notifications' ? 'notifications' : 'device';
      if (!(await native.openWirelessSettings(step === 'notifications'))) {
        awaitingSettings.current = null;
        setStep('notifications');
      }
    } catch {
      awaitingSettings.current = null;
      Alert.alert(t('wireless.unavailable'));
    }
  }

  async function activateUsb() {
    setStep('usb');
    const activated = await native.activateUsb().catch(() => false);
    setStep((current) => (current === 'usb' ? (activated ? undefined : 'usbFailed') : current));
    await readMode();
  }

  function closeSetup() {
    setStep(undefined);
    if (step === 'usb') native.cancelUsb();
  }

  const setup = step && steps[step];
  const primaryAction =
    step === 'usb' ? closeSetup : step === 'usbFailed' ? activateUsb : openSettings;
  const enabled = mode === 'on' || mode === 'disconnected';
  const toggle = () => void (enabled ? disable() : connect());
  const pressRow = mode === 'disconnected' ? () => void connect() : toggle;
  const busy = !mode || mode === 'connecting' || mode === 'disabling' || mode === 'usb';
  return (
    <>
      <SectionHeader label={t('computerUse.title')} />
      <ListRow
        icon="accessibility"
        title={t('computerUse.service')}
        subtitle={t('computerUse.foreground')}
        trailingText={
          accessible === undefined
            ? undefined
            : t(accessible ? 'computerUse.enabled' : 'computerUse.disabled')
        }
        showChevron
        onPress={() => {
          void Linking.sendIntent('android.settings.ACCESSIBILITY_SETTINGS').catch(() => {
            Alert.alert(t('wireless.unavailable'));
          });
        }}
      />
      <SectionHeader label={t('computerUse.advanced')} />
      <ListRow
        icon="rectangle"
        title={t('computerUse.background')}
        subtitle={t(
          mode === 'disconnected' ? 'computerUse.disconnected' : 'computerUse.independent',
        )}
        trailing={
          busy ? (
            <StatusLabel
              tone="neutral"
              label={t(
                mode === 'disabling'
                  ? 'computerUse.disabling'
                  : mode
                    ? 'wireless.checking'
                    : 'common.loading',
              )}
            />
          ) : mode === 'unknown' ? (
            <Button
              size="pill-sm"
              variant="secondary"
              label={t('common.retry')}
              onPress={readMode}
            />
          ) : (
            <Switch
              accessibilityLabel={t('computerUse.background')}
              value={enabled}
              onValueChange={toggle}
              trackColor={{ false: theme.colors.borderStrong, true: theme.colors.inkStrong }}
              thumbColor={theme.colors.canvas}
            />
          )
        }
        onPress={!busy && mode !== 'unknown' ? pressRow : undefined}
      />

      {setup && (
        <AppBottomSheet visible title={t(setup.title)} onClose={closeSetup}>
          <View style={styles.body}>
            {'body' in setup ? (
              <Text style={[theme.typography.body, { color: theme.colors.inkSecondary }]}>
                {t(setup.body)}
              </Text>
            ) : (
              <View>
                <ListRow icon="wifi" title={t('wireless.enable')} subtitle={t('wireless.code')} />
                <ListRow
                  icon="bell"
                  title={t('wireless.pullDown')}
                  subtitle={t('wireless.reply')}
                />
              </View>
            )}
            <View style={styles.actions}>
              <Button
                fullWidth
                variant={step === 'usb' ? 'secondary' : 'primary'}
                label={t(setup.action)}
                onPress={primaryAction}
              />
              {step !== 'usb' && step !== 'usbFailed' && (
                <Button
                  fullWidth
                  variant="ghost"
                  label={t('computerUse.usb')}
                  onPress={activateUsb}
                />
              )}
            </View>
          </View>
        </AppBottomSheet>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 4, paddingBottom: 8, gap: 18 },
  actions: { gap: 6 },
});
