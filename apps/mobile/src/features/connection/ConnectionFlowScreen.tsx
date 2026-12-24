import { useDetailBack } from '../../ui/NavigationPage';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PairingScanner } from './PairingScanner';
import { SavedLogins, methodLabel } from './SavedLogins';
import { SwitchLoginButton } from './SwitchLoginButton';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { detectQrFromImageUri } from '../../transport/hub-crypto';
import {
  isPairingLink,
  parseMobilePairingUri,
  type HubPairingInvite,
} from '@hi-harness/secure-transport/client';
import type { ParsedPairingTicket } from '@hi-harness/client-sdk';
import { useTheme } from '../../theme/theme';
import { PrivacyPolicy } from '../privacy/PrivacyPolicy';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import {
  AppBar,
  AppBottomSheet,
  Button,
  HaiAvatar,
  IconButton,
  MobileIcon,
  StatusLabel,
  TextField,
} from '../../ui';
import type { SavedRuntimeProfile } from '../../storage/profiles';

type ConnectStep = 'welcome' | 'scan' | 'manual';

export function ConnectionFlowScreen({
  onOpenWorkbench,
  onCancelAdding,
}: {
  onOpenWorkbench?: (() => void) | undefined;
  onCancelAdding?: (() => void) | undefined;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const {
    phase,
    activeProfile,
    profiles,
    connectingHostLabel,
    failure,
    pairWithUri,
    loginManually,
    canRetry,
    retryLastConnection,
    cancelConnecting,
    enterOfflineMode,
  } = useConnection();

  const [step, setStep] = useState<ConnectStep>('welcome');
  const [pasteSheetOpen, setPasteSheetOpen] = useState(false);
  const [pasteValue, setPasteValue] = useState('');
  const [runtimeUrl, setRuntimeUrl] = useState('');
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [targetRelogin, setTargetRelogin] = useState<SavedRuntimeProfile | null>(null);
  const scanLockedRef = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current++;
      scanLockedRef.current = false;
    },
    [step, phase],
  );

  const connecting = phase === 'connecting' || phase === 'booting';
  const problem = !onCancelAdding && (phase === 'failed' || phase === 'expired');

  function navigate(next: ConnectStep = 'welcome') {
    generation.current++;
    scanLockedRef.current = false;
    if (connecting || problem) cancelConnecting();
    setPasteSheetOpen(false);
    setPasteValue('');
    setPassword('');
    setShowPassword(false);
    setFormError(null);
    setStep(next);
  }

  const back = () => {
    if (!connecting && !problem && step === 'welcome') onCancelAdding?.();
    else navigate();
  };
  useDetailBack(onCancelAdding && step !== 'welcome' ? back : null);
  const openScan = () => navigate('scan');
  const openPaste = () => {
    navigate();
    setPasteSheetOpen(true);
  };
  const openManual = (saved?: SavedRuntimeProfile) => {
    navigate('manual');
    setTargetRelogin(saved ?? null);
    setRuntimeUrl(saved?.endpoint ?? '');
    setAccount(saved?.accountEmail ?? '');
  };

  useEffect(() => {
    if (pasteSheetOpen || (!problem && !connecting && step === 'welcome' && !onCancelAdding))
      return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      back();
      return true;
    });
    return () => sub.remove();
  });
  const backButton = (
    <IconButton icon="chevron-left" accessibilityLabel={t('common.back')} onPress={back} />
  );

  const parsedPaste = useMemo<{
    ticket?: ParsedPairingTicket | HubPairingInvite;
    error?: string;
  }>(() => {
    const trimmed = pasteValue.trim();
    if (!trimmed) return {};
    try {
      return { ticket: parseMobilePairingUri(trimmed) };
    } catch {
      return { error: t('connect.pasteInvalid') };
    }
  }, [pasteValue, t]);

  const handleSubmitManual = async () => {
    const trimmedUrl = runtimeUrl.trim();
    const trimmedAccount = account.trim();
    if (!trimmedUrl || !trimmedAccount || !password) return;
    if (!/^https:\/\//i.test(trimmedUrl)) {
      setFormError(t('connect.httpsRequired'));
      return;
    }
    setFormError(null);
    const matchingExisting =
      targetRelogin &&
      targetRelogin.endpoint.replace(/\/+$/, '').toLowerCase() ===
        trimmedUrl.replace(/\/+$/, '').toLowerCase()
        ? targetRelogin
        : undefined;
    setStep('welcome');
    setPassword('');
    await loginManually({
      baseUrl: trimmedUrl,
      username: trimmedAccount,
      password,
      existingProfile: matchingExisting,
    });
  };

  const handleSubmitPaste = async () => {
    const trimmed = pasteValue.trim();
    if (!trimmed || !parsedPaste.ticket) return;
    setPasteSheetOpen(false);
    setPasteValue('');
    await pairWithUri(trimmed);
  };

  const pairScannedCode = (data: string) => {
    const uri = data.trim();
    if (!isPairingLink(uri)) return false;
    scanLockedRef.current = true;
    setStep('welcome');
    void pairWithUri(uri);
    return true;
  };

  const scanFromPhoto = async () => {
    if (scanLockedRef.current) return;
    const request = ++generation.current;
    scanLockedRef.current = true;
    try {
      const photo = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
      });
      if (photo.canceled || request !== generation.current) return;
      const uri = photo.assets[0]?.uri;
      const data = uri && (await detectQrFromImageUri(uri));
      if (request !== generation.current) return;
      if (!data || !pairScannedCode(data)) Alert.alert(t('connect.noPairingQr'));
    } catch {
      if (request === generation.current) Alert.alert(t('connect.photoError'));
    } finally {
      if (request === generation.current) scanLockedRef.current = false;
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const value = (await Clipboard.getStringAsync()).trim();
      if (value) setPasteValue(value);
      else Alert.alert(t('connect.clipboardEmpty'));
    } catch {
      Alert.alert(t('connect.clipboardError'));
    }
  };

  // Screen 109 · Connecting
  if (connecting) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
        <AppBar title={t('connect.subtitle')} left={backButton} />
        <View style={styles.centeredState}>
          <ActivityIndicator size="small" color={theme.colors.ink} />
          <Text style={[styles.stateTitle, { color: theme.colors.inkStrong, marginTop: 18 }]}>
            {t('connect.connectingTitle')}
          </Text>
          {connectingHostLabel ? (
            <Text style={[styles.stateSubtitle, { color: theme.colors.inkMuted }]}>
              {connectingHostLabel}
            </Text>
          ) : null}
        </View>
        {phase === 'connecting' ? (
          <View style={styles.bottomFooter}>
            <Pressable
              onPress={back}
              style={styles.textLinkButton}
              accessibilityRole="button"
              accessibilityLabel={t('common.cancel')}
            >
              <Text style={[styles.textLinkLabel, { color: theme.colors.ink }]}>
                {t('common.cancel')}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </SafeAreaView>
    );
  }

  if (problem) {
    const expired = phase === 'expired';
    const message = expired
      ? 'connect.expiredBody'
      : failure?.kind === 'tls'
        ? 'connect.failedTls'
        : failure?.kind === 'pairing'
          ? 'connect.failedPairing'
          : failure?.kind === 'auth'
            ? 'connect.failedAuth'
            : 'connect.failedGeneric';
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
        <AppBar title={t('connect.subtitle')} left={backButton} />
        <ScrollView contentContainerStyle={styles.centeredState}>
          <MobileIcon
            name={expired ? 'shield-alert' : 'wifi-off'}
            size={34}
            color={theme.colors.calloutBar}
          />
          <Text style={[styles.stateTitle, { color: theme.colors.inkStrong, marginTop: 16 }]}>
            {t(expired ? 'connect.expiredTitle' : 'connect.failedTitle')}
          </Text>
          <Text style={[styles.stateSubtitle, { color: theme.colors.inkSecondary }]}>
            {t(message)}
          </Text>
          {failure?.untrustedIssuer && (
            <Text
              style={[
                styles.stateSubtitle,
                { color: theme.colors.inkSecondary, textAlign: 'left' },
              ]}
            >
              {t('connect.iosRootGuide')}
            </Text>
          )}
          {activeProfile && (
            <Text style={[styles.hostHint, { color: theme.colors.inkMuted }]}>
              {t(methodLabel(activeProfile, 'short'))} · {activeProfile.hostName} ·{' '}
              {activeProfile.endpoint}
            </Text>
          )}
          {!expired && activeProfile && failure?.kind !== 'auth' && failure?.kind !== 'pairing' && (
            <SwitchLoginButton />
          )}
        </ScrollView>
        <View style={[styles.bottomFooter, { gap: 8 }]}>
          <Button label={t('connect.rescan')} leadingIcon="scan" fullWidth onPress={openScan} />
          {canRetry && failure?.kind !== 'pairing' && (
            <Button
              label={t('common.retry')}
              fullWidth
              variant="outline"
              onPress={() => void retryLastConnection()}
            />
          )}
          {expired && activeProfile && !('hostId' in activeProfile) && (
            <Button
              label={t('connect.connectManually')}
              fullWidth
              variant="outline"
              onPress={() => openManual(activeProfile)}
            />
          )}
          <Button label={t('connect.backToLogin')} variant="ghost" fullWidth onPress={back} />
          {!expired && activeProfile && failure?.kind === 'network' && (
            <Button
              label={t('connect.viewOffline')}
              variant="ghost"
              fullWidth
              onPress={enterOfflineMode}
            />
          )}
        </View>
      </SafeAreaView>
    );
  }

  if (step === 'scan') {
    return (
      <PairingScanner
        onBack={back}
        onCode={(data) => {
          if (!scanLockedRef.current) pairScannedCode(data);
        }}
        onPhoto={scanFromPhoto}
        onPaste={openPaste}
      />
    );
  }

  // Screen 108 · Manual connection
  if (step === 'manual') {
    const canSubmit = Boolean(runtimeUrl.trim() && account.trim() && password);
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
        <AppBar title={t('connect.manualTitle')} left={backButton} />
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ScrollView contentContainerStyle={styles.formScroll} keyboardShouldPersistTaps="handled">
            <Text style={[styles.manualHint, { color: theme.colors.inkSecondary }]}>
              {t('connect.manualHint')}
            </Text>
            <Button
              label={t('connect.scanQr')}
              leadingIcon="scan"
              variant="outline"
              fullWidth
              onPress={openScan}
              style={{ marginBottom: 18 }}
            />
            <View style={styles.fieldGroup}>
              <TextField
                label={t('connect.runtimeUrl')}
                value={runtimeUrl}
                onChangeText={(value) => {
                  setRuntimeUrl(value);
                  setFormError(null);
                }}
                placeholder={t('connect.runtimeUrlPlaceholder')}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                style={[
                  theme.typography.body,
                  styles.input,
                  { color: theme.colors.ink, backgroundColor: theme.colors.surface },
                ]}
              />
            </View>

            <View style={styles.fieldGroup}>
              <TextField
                label={t('connect.account')}
                value={account}
                onChangeText={(value) => {
                  setAccount(value);
                  setFormError(null);
                }}
                placeholder={t('connect.accountPlaceholder')}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                style={[
                  theme.typography.body,
                  styles.input,
                  { color: theme.colors.ink, backgroundColor: theme.colors.surface },
                ]}
              />
            </View>

            <View style={styles.fieldGroup}>
              <TextField
                label={t('connect.password')}
                value={password}
                onChangeText={(value) => {
                  setPassword(value);
                  setFormError(null);
                }}
                placeholder={t('connect.passwordPlaceholder')}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  theme.typography.body,
                  styles.input,
                  { color: theme.colors.ink, backgroundColor: theme.colors.surface },
                  styles.passwordInput,
                ]}
              />
              <Pressable
                onPress={() => setShowPassword((prev) => !prev)}
                style={styles.eyeButton}
                accessibilityLabel={t(
                  showPassword ? 'connect.hidePassword' : 'connect.showPassword',
                )}
                accessibilityRole="button"
              >
                <MobileIcon
                  name={showPassword ? 'eye-off' : 'eye'}
                  size={18}
                  color={theme.colors.inkMuted}
                />
              </Pressable>
            </View>

            {formError ? (
              <Text style={[styles.formError, { color: theme.colors.danger }]}>{formError}</Text>
            ) : null}
          </ScrollView>

          <View style={styles.bottomFooter}>
            <Button
              label={t('connect.connectAction')}
              variant="primary"
              fullWidth
              disabled={!canSubmit}
              onPress={() => void handleSubmitManual()}
            />
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  }

  function renderPasteSheet() {
    return (
      <AppBottomSheet
        visible={pasteSheetOpen}
        title={t('connect.pasteTitle')}
        onClose={() => setPasteSheetOpen(false)}
      >
        <View style={styles.pasteSheetContent}>
          <TextField
            accessibilityLabel={t('connect.pasteTitle')}
            value={pasteValue}
            onChangeText={setPasteValue}
            placeholder={t('connect.pastePlaceholder')}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.pasteInput, { color: theme.colors.ink }]}
          />
          <Pressable
            onPress={pasteFromClipboard}
            style={styles.clipboardButton}
            accessibilityRole="button"
          >
            <MobileIcon name="clipboard" size={15} color={theme.colors.inkSecondary} />
            <Text style={[styles.clipboardLabel, { color: theme.colors.inkSecondary }]}>
              {t('connect.pasteFromClipboard')}
            </Text>
          </Pressable>

          {parsedPaste.ticket ? (
            <View
              style={[
                styles.ticketPreview,
                { backgroundColor: theme.colors.drawerActive, borderColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.ticketHost, { color: theme.colors.inkStrong }]}>
                {t('connect.pasteValidHost', { host: parsedPaste.ticket.hostName })}
              </Text>
              <Text style={[styles.ticketMeta, { color: theme.colors.inkSecondary }]}>
                {'hostId' in parsedPaste.ticket
                  ? (parsedPaste.ticket.directUrl ?? parsedPaste.ticket.relayUrl)
                  : parsedPaste.ticket.endpoints[0]}
              </Text>
              {'hostId' in parsedPaste.ticket ? (
                <StatusLabel
                  tone="neutral"
                  icon="shield"
                  label={t(parsedPaste.ticket.directUrl ? 'connect.directE2ee' : 'connect.hubE2ee')}
                />
              ) : (
                <Text style={[styles.ticketTrust, { color: theme.colors.calloutBar }]}>
                  {parsedPaste.ticket.trustMode === 'pin'
                    ? t('connect.pasteTrustPin')
                    : t('connect.pasteTrustCa')}
                </Text>
              )}
            </View>
          ) : parsedPaste.error ? (
            <>
              <Text style={[styles.formError, { color: theme.colors.danger }]}>
                {parsedPaste.error}
              </Text>
              <Button
                label={t('connect.rescan')}
                leadingIcon="scan"
                variant="ghost"
                onPress={openScan}
              />
            </>
          ) : null}

          <View style={styles.pasteSubmitWrap}>
            <Button
              label={t('connect.connectAction')}
              variant="primary"
              fullWidth
              disabled={!parsedPaste.ticket}
              onPress={() => void handleSubmitPaste()}
            />
          </View>
        </View>
      </AppBottomSheet>
    );
  }

  // Screen 106 · First launch / Welcome
  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.canvas }]}>
      <View style={styles.topUtilityRow}>
        {onCancelAdding ? (
          <IconButton
            icon="chevron-left"
            accessibilityLabel={t('common.back')}
            onPress={onCancelAdding}
          />
        ) : (
          <View style={styles.headerSpacer} />
        )}
        {onOpenWorkbench ? (
          <IconButton
            icon="workbench"
            size={18}
            color={theme.colors.inkMuted}
            accessibilityLabel={t('nav.workbench')}
            onPress={onOpenWorkbench}
          />
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={styles.welcomeBody}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.brandBlock}>
          <HaiAvatar size={profiles.length ? 62 : 112} unclipped />
          <Text style={[styles.brandWordmark, { color: theme.colors.inkStrong }]}>
            {t('brand')}
          </Text>
          <Text style={[styles.brandSubtitle, { color: theme.colors.inkMuted }]}>
            {t('connect.scanIntro')}
          </Text>
          <PrivacyPolicy />
        </View>

        {!onCancelAdding && <SavedLogins />}
      </ScrollView>
      <View style={styles.bottomFooter}>
        <Button
          label={t('connect.scanQr')}
          leadingIcon="scan"
          variant="primary"
          fullWidth
          onPress={openScan}
        />
        <View style={styles.alternatives}>
          <Button
            label={t('connect.scanPhoto')}
            leadingIcon="photo"
            variant="ghost"
            size="pill-sm"
            onPress={scanFromPhoto}
          />
          <Button
            label={t('connect.pasteCode')}
            leadingIcon="clipboard"
            variant="ghost"
            size="pill-sm"
            onPress={openPaste}
          />
        </View>
        <Button
          label={t('connect.connectManually')}
          variant="outline"
          fullWidth
          onPress={() => openManual()}
        />
      </View>
      {renderPasteSheet()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  topUtilityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: 4,
  },
  headerSpacer: {
    width: 40,
    height: 40,
  },
  welcomeBody: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  brandBlock: {
    alignItems: 'center',
    paddingVertical: 12,
  },
  brandWordmark: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.6,
    marginTop: 14,
  },
  brandSubtitle: {
    textAlign: 'center',
    lineHeight: 21,
    fontSize: 15,
    marginTop: 8,
  },
  alternatives: {
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    flexWrap: 'wrap',
    marginVertical: 8,
  },
  manualHint: { fontSize: 14, lineHeight: 20, marginBottom: 12 },
  bottomFooter: {
    paddingHorizontal: 20,
    paddingBottom: 18,
    paddingTop: 10,
  },
  textLinkButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  textLinkLabel: {
    fontSize: 14,
    fontWeight: '500',
  },
  centeredState: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  stateTitle: {
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  stateSubtitle: {
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    marginTop: 8,
  },
  hostHint: {
    fontSize: 13,
    marginTop: 10,
    textAlign: 'center',
  },
  formScroll: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 24,
  },
  fieldGroup: {
    marginBottom: 18,
  },
  input: { minHeight: 48 },
  passwordInput: { paddingRight: 48 },
  eyeButton: {
    position: 'absolute',
    bottom: 2,
    right: 2,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  formError: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 6,
  },
  pasteSheetContent: {
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  pasteInput: {
    minHeight: 84,
    fontSize: 13,
    textAlignVertical: 'top',
  },
  clipboardButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingVertical: 10,
  },
  clipboardLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
  ticketPreview: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    marginTop: 4,
    gap: 3,
  },
  ticketHost: {
    fontSize: 14,
    fontWeight: '600',
  },
  ticketMeta: {
    fontSize: 13,
  },
  ticketTrust: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  pasteSubmitWrap: {
    marginTop: 14,
  },
});
