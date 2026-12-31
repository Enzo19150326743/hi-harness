import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { modelName } from 'expo-device';
import NetInfo from '@react-native-community/netinfo';
import type { AgentView, DeviceGrantSource } from '@hi-harness/contracts';
import {
  GatewayClientError,
  createDeviceClient,
  loginDevice,
  pairWithTicket,
} from '@hi-harness/client-sdk';
import {
  DirectTlsError,
  clearAllDirectTlsSessions,
  createAuthenticatedTransport,
  createDirectTlsFetch,
  parseDirectUrl,
  type DirectTlsTrust,
  type MobileAuthenticatedTransport,
} from '../transport/direct-tls';
import { parseMobilePairingUri, type Identity } from '@hi-harness/secure-transport/client';
import { createMobileEncryptedTransport, pairEncryptedMobileDevice } from '../transport/encrypted';
import type { MobileNoticeKind } from '@hi-harness/contracts';
import { attachAndroidExecutor } from './android-executor';
import { createIosPush, iosPushModule, type PushStatus } from './ios-push';
import { clearLogin, commitLogin, loadCredential, retryIdentityCleanup } from '../storage/logins';
import {
  bindEncryptedProfile,
  getActiveSavedProfile,
  listSavedLogins,
  loginId,
  profileIdFor,
  setActiveSavedProfile,
  updateProfileActiveAgent,
  upsertSavedProfile,
  type SavedRuntimeProfile,
} from '../storage/profiles';
import { hashPairUrl, MobileAppStateStore, type ConnectionProfileRecord } from '../state/app-state';

function toProfileRecord(profile: SavedRuntimeProfile, agentId: string): ConnectionProfileRecord {
  return {
    profileId: profile.profileId,
    runtimeId: profile.runtimeId,
    hostName: profile.hostName,
    endpoint: profile.endpoint,
    ...('hostId' in profile
      ? {
          transportKind: profile.transportKind,
          ...(profile.tlsFingerprintSha256
            ? { tlsFingerprintSha256: profile.tlsFingerprintSha256 }
            : {}),
          hostId: profile.hostId,
          ...(profile.keyId ? { keyId: profile.keyId } : {}),
          ...(profile.encryptedRoutes ? { encryptedRoutes: profile.encryptedRoutes } : {}),
          hostSignPublic: profile.hostSignPublic,
          hostDhPublic: profile.hostDhPublic,
        }
      : {
          transportKind: 'direct' as const,
          trustMode: profile.trustMode,
          ...(profile.tlsFingerprintSha256
            ? { tlsFingerprintSha256: profile.tlsFingerprintSha256 }
            : {}),
        }),
    accountId: profile.accountId,
    accountEmail: profile.accountEmail,
    deviceId: profile.deviceId,
    lastAgentId: agentId,
  };
}

export type ConnectionPhase =
  | 'booting'
  | 'unauthenticated'
  | 'connecting'
  | 'connected'
  | 'failed'
  | 'expired';

export interface ActiveSessionContext {
  readonly profile: SavedRuntimeProfile;
  readonly token?: string;
  readonly grantSource?: DeviceGrantSource;
  readonly agentId: string;
  readonly agents: readonly AgentView[];
  readonly transport: MobileAuthenticatedTransport;
  readonly epoch: number;
  readonly attempt: number;
}

export interface ConnectionFailure {
  readonly kind: 'network' | 'tls' | 'auth' | 'pairing' | 'unknown';
  readonly message: string;
  readonly untrustedIssuer?: boolean;
  readonly endpoint?: string;
}

type LastAttempt =
  | { type: 'restore'; loginId: string }
  | {
      type: 'manual';
      baseUrl: string;
      username: string;
      password: string;
      existingProfile?: SavedRuntimeProfile;
    };

export interface ConnectionContextValue {
  readonly phase: ConnectionPhase;
  readonly session: ActiveSessionContext | null;
  readonly activeProfile: SavedRuntimeProfile | null;
  readonly profiles: readonly SavedRuntimeProfile[];
  readonly connectingHostLabel: string | null;
  readonly failure: ConnectionFailure | null;
  readonly appState: MobileAppStateStore;
  pairWithUri(uri: string): Promise<boolean>;
  loginManually(input: {
    baseUrl: string;
    username: string;
    password: string;
    existingProfile?: SavedRuntimeProfile | undefined;
  }): Promise<boolean>;
  readonly canRetry: boolean;
  switchProfile(loginId: string): Promise<void>;
  removeProfile(loginId: string): Promise<void>;
  selectAgent(agentId: string): Promise<void>;
  refreshAgents(): Promise<void>;
  signOut(): Promise<void>;
  retryLastConnection(): Promise<void>;
  cancelConnecting(): void;
  enterOfflineMode(): void;
  handleAuthInvalidated(source: ActiveSessionContext, reason?: string): Promise<void>;
  readonly isOfflineBrowsing: boolean;
  readonly isNetworkOnline: boolean;
  readonly foregroundCount: number;
  readonly iosPush:
    | (PushStatus & {
        enable(): void;
        disable(): void;
        sendTest(): void;
        kinds: readonly MobileNoticeKind[];
        setKind(kind: MobileNoticeKind, allowed: boolean): void;
      })
    | null;
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null);

function detectDevicePlatform(): 'ios' | 'android' {
  return Platform.OS === 'ios' ? 'ios' : 'android';
}

const iosModel = Platform.OS === 'ios' ? modelName?.trim() : undefined;

function defaultDeviceName(): string {
  return Platform.OS === 'ios' ? iosModel || 'iPhone' : 'Android Device';
}

function trustFromProfile(
  profile: Pick<SavedRuntimeProfile, 'trustMode' | 'tlsFingerprintSha256'>,
): DirectTlsTrust {
  if (profile.trustMode === 'pin' && profile.tlsFingerprintSha256) {
    return { trustMode: 'pin', tlsFingerprintSha256: profile.tlsFingerprintSha256 };
  }
  return { trustMode: 'ca' };
}

function scopedTransportFor(
  profile: SavedRuntimeProfile,
  credential: string | Identity,
  agentId?: string,
  signal?: AbortSignal,
) {
  if ('hostId' in profile) {
    if (typeof credential === 'string' || (profile.keyId ?? profile.deviceId) !== credential.id)
      throw new Error('Invalid E2EE identity');
    return createMobileEncryptedTransport(
      {
        ...(profile.transportKind === 'direct-e2ee'
          ? {
              directUrl: profile.endpoint,
              ...(profile.tlsFingerprintSha256
                ? { tlsFingerprintSha256: profile.tlsFingerprintSha256 }
                : {}),
            }
          : { relayUrl: profile.endpoint }),
        hostId: profile.hostId,
        hostSignPublic: profile.hostSignPublic,
        deviceIdentity: credential,
        ...(agentId ? { agentId } : {}),
      },
      signal,
    );
  }
  if (typeof credential !== 'string') throw new Error('Missing Direct credential');
  return createAuthenticatedTransport({
    baseUrl: profile.endpoint,
    trust: trustFromProfile(profile),
    token: credential,
    ...(signal ? { signal } : {}),
    ...(agentId ? { agentId } : {}),
  });
}

function classifyError(error: unknown, endpoint?: string): ConnectionFailure {
  if (error instanceof GatewayClientError) {
    if (error.status === 401 || error.code === 'unauthorized' || error.code === 'device_revoked') {
      return { kind: 'auth', message: error.message, ...(endpoint ? { endpoint } : {}) };
    }
    if (
      error.code === 'pairing_expired' ||
      error.code === 'pairing_invalid' ||
      error.status === 400 ||
      error.status === 410
    ) {
      return { kind: 'pairing', message: error.message, ...(endpoint ? { endpoint } : {}) };
    }
    return { kind: 'network', message: error.message, ...(endpoint ? { endpoint } : {}) };
  }
  if (error instanceof DirectTlsError) {
    if (error.code === 'tls_untrusted_issuer' && Platform.OS === 'ios')
      return {
        kind: 'tls',
        untrustedIssuer: true,
        message: error.message,
        ...(endpoint ? { endpoint } : {}),
      };
    const lower = error.message.toLowerCase();
    if (
      error.code === 'tls_verification_failed' ||
      error.code === 'tls_config_error' ||
      error.code === 'insecure_scheme' ||
      error.code === 'redirect_blocked' ||
      lower.includes('certificate') ||
      lower.includes('ssl') ||
      lower.includes('tls') ||
      lower.includes('fingerprint') ||
      lower.includes('spki') ||
      lower.includes('trust')
    ) {
      return { kind: 'tls', message: error.message, ...(endpoint ? { endpoint } : {}) };
    }
    return { kind: 'network', message: error.message, ...(endpoint ? { endpoint } : {}) };
  }
  if (
    error instanceof Error &&
    [
      'invalid_or_expired_pair_code',
      'invalid_or_expired_invite',
      'Pairing ticket has expired',
      'pairing_rejected',
    ].includes(error.message)
  )
    return { kind: 'pairing', message: error.message };
  const message = error instanceof Error ? error.message : 'Unable to reach Runtime';
  return { kind: 'unknown', message, ...(endpoint ? { endpoint } : {}) };
}

export function isAuthError(error: unknown): error is GatewayClientError {
  if (error instanceof GatewayClientError) {
    return (
      error.status === 401 ||
      error.code === 'unauthorized' ||
      error.code === 'device_revoked' ||
      error.code === 'session_expired'
    );
  }
  return false;
}

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const appStateRef = useRef<MobileAppStateStore | null>(null);
  if (!appStateRef.current) {
    appStateRef.current = new MobileAppStateStore();
  }
  const appState = appStateRef.current;

  const [phase, setPhase] = useState<ConnectionPhase>('booting');
  const [profiles, setProfiles] = useState<SavedRuntimeProfile[]>([]);
  const [activeProfile, setActiveProfile] = useState<SavedRuntimeProfile | null>(null);
  const [session, setSession] = useState<ActiveSessionContext | null>(null);
  const [connectingHostLabel, setConnectingHostLabel] = useState<string | null>(null);
  const [failure, setFailure] = useState<ConnectionFailure | null>(null);
  const [isOfflineBrowsing, setIsOfflineBrowsing] = useState(false);
  const [isNetworkOnline, setIsNetworkOnline] = useState(true);
  const [foregroundCount, setForegroundCount] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const attemptIdRef = useRef(0);
  const rejectedCode = useRef<string | null>(null);
  const lastAttemptRef = useRef<LastAttempt | null>(null);
  const sessionRef = useRef<ActiveSessionContext | null>(null);
  sessionRef.current = session;
  const activeProfileRef = useRef<SavedRuntimeProfile | null>(null);
  activeProfileRef.current = activeProfile;

  useEffect(
    () => () => {
      session?.transport.close?.();
    },
    [session?.transport],
  );
  useEffect(() => {
    if (phase === 'connected' && isNetworkOnline && !isOfflineBrowsing && session?.transport)
      return attachAndroidExecutor(session.transport, session.grantSource, modelName || 'Android');
  }, [phase, isNetworkOnline, isOfflineBrowsing, session?.transport, session?.grantSource]);

  const reloadProfiles = useCallback(() => {
    const all = listSavedLogins();
    setProfiles(all);
    return all;
  }, []);

  const stopAttempt = useCallback(() => {
    attemptIdRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    lastAttemptRef.current = null;
  }, []);
  useEffect(() => stopAttempt, [stopAttempt]);

  const beginAttempt = useCallback(
    (retry: LastAttempt | null, profile: SavedRuntimeProfile | null = null) => {
      stopAttempt();
      const controller = new AbortController();
      abortRef.current = controller;
      lastAttemptRef.current = retry;
      setActiveProfile(profile);
      setSession(null);
      setIsOfflineBrowsing(false);
      setConnectingHostLabel(null);
      setFailure(null);
      setPhase('connecting');
      return { attempt: attemptIdRef.current, controller };
    },
    [stopAttempt],
  );

  const cancelConnecting = useCallback(() => {
    stopAttempt();
    sessionRef.current?.transport.close?.();
    clearAllDirectTlsSessions();
    setActiveSavedProfile(null);
    reloadProfiles();
    setSession(null);
    setActiveProfile(null);
    setIsOfflineBrowsing(false);
    setConnectingHostLabel(null);
    setFailure(null);
    setPhase('unauthenticated');
  }, [reloadProfiles, stopAttempt]);

  const establishAuthenticatedSession = useCallback(
    async (
      profile: SavedRuntimeProfile,
      credential: string | Identity,
      expectedAttempt: number,
      preferredAgentId?: string,
    ): Promise<boolean> => {
      const signal = abortRef.current?.signal;
      const restoring = lastAttemptRef.current?.type === 'restore';
      const bootstrapTransport = await scopedTransportFor(profile, credential, undefined, signal);
      if (attemptIdRef.current !== expectedAttempt) {
        bootstrapTransport.close?.();
        return false;
      }
      const close = () => bootstrapTransport.close?.();
      signal?.addEventListener('abort', close, { once: true });
      const deviceClient = createDeviceClient(bootstrapTransport);
      const [sessionInfo, meInfo, agentsResponse] = await Promise.all([
        deviceClient.session(),
        bootstrapTransport.gateway.me(),
        bootstrapTransport.gateway.agents(),
      ]).finally(() => {
        signal?.removeEventListener('abort', close);
        close();
      });
      if (attemptIdRef.current !== expectedAttempt) return false;

      const verified = 'hostId' in profile ? bindEncryptedProfile(profile, sessionInfo) : profile;
      if (
        verified.accountId !== (sessionInfo.account?.accountId ?? meInfo.accountId) ||
        (sessionInfo.runtimeId && verified.runtimeId !== sessionInfo.runtimeId)
      ) {
        throw new Error('Runtime account mismatch');
      }
      const agents = agentsResponse.items;
      const selectedAgent =
        preferredAgentId ??
        verified.activeAgentId ??
        listSavedLogins().find(
          (p) => p.runtimeId === verified.runtimeId && p.accountId === verified.accountId,
        )?.activeAgentId;
      const chosenAgent = agents.find((item) => item.agentId === selectedAgent) ?? agents[0];
      const resolvedAgentId = chosenAgent?.agentId ?? 'default';

      const updatedProfile: SavedRuntimeProfile = {
        ...verified,
        accountId: sessionInfo.account?.accountId ?? meInfo.accountId,
        accountName:
          sessionInfo.account?.displayName ||
          sessionInfo.account?.username ||
          profile.accountName ||
          'Account',
        accountEmail: sessionInfo.account?.username || profile.accountEmail,
        activeAgentId: resolvedAgentId,
        isActive: true,
        lastConnectedAt: new Date().toISOString(),
      };

      const scopedTransport = await scopedTransportFor(
        updatedProfile,
        credential,
        resolvedAgentId,
        signal,
      );
      if (attemptIdRef.current !== expectedAttempt) {
        scopedTransport.close?.();
        return false;
      }
      try {
        const current = () => attemptIdRef.current === expectedAttempt;
        if (!(await commitLogin(updatedProfile, credential, current, restoring)) || !current()) {
          scopedTransport.close?.();
          return false;
        }
        abortRef.current = null;
        lastAttemptRef.current = { type: 'restore', loginId: loginId(updatedProfile) };
      } catch (error) {
        scopedTransport.close?.();
        throw error;
      }
      reloadProfiles();
      setActiveProfile(updatedProfile);

      const { epoch } = appState.activateScope(
        toProfileRecord(updatedProfile, resolvedAgentId),
        resolvedAgentId,
      );
      appState.setConnectionStatus(epoch, 'connected');

      setSession({
        profile: updatedProfile,
        ...(sessionInfo.device ? { grantSource: sessionInfo.device.grantSource } : {}),
        ...(typeof credential === 'string' ? { token: credential } : {}),
        agentId: resolvedAgentId,
        agents,
        transport: scopedTransport,
        attempt: expectedAttempt,
        epoch,
      });
      setFailure(null);
      setIsOfflineBrowsing(false);
      setConnectingHostLabel(null);
      setPhase('connected');

      // Older encrypted logins used a generic label. Keep the optional update off the login path.
      if (
        restoring &&
        'hostId' in updatedProfile &&
        updatedProfile.deviceName === 'iPhone' &&
        iosModel &&
        iosModel !== 'iPhone'
      ) {
        void createDeviceClient(scopedTransport)
          .updateProfile({ deviceName: iosModel, deviceModel: iosModel })
          .then(() => {
            if (attemptIdRef.current !== expectedAttempt) return;
            const active = getActiveSavedProfile();
            if (
              active &&
              loginId(active) === loginId(updatedProfile) &&
              active.deviceId === updatedProfile.deviceId
            )
              upsertSavedProfile({ ...active, deviceName: iosModel });
          })
          .catch(() => {
            // Leave the generic label in place for a later restore.
          });
      }
      return true;
    },
    [appState, reloadProfiles],
  );

  const handleAuthInvalidated = useCallback(
    async (
      source: { profile: SavedRuntimeProfile; attempt: number; epoch?: number },
      reason?: string,
    ) => {
      if (source.attempt !== attemptIdRef.current) return;
      const { profile } = source;
      if (source.epoch !== undefined && !appState.isEpochCurrent(source.epoch)) return;
      stopAttempt();
      sessionRef.current?.transport.close?.();
      clearAllDirectTlsSessions();
      setActiveSavedProfile(null);
      setSession(null);
      setIsOfflineBrowsing(false);
      setConnectingHostLabel(null);
      setFailure({
        kind: 'auth',
        message: reason ?? 'Your device authorization is no longer valid.',
        endpoint: profile.endpoint,
      });
      setPhase('expired');
      await clearLogin(profile, appState, false);
    },
    [appState, stopAttempt],
  );

  const restoreProfile = useCallback(
    async (profile: SavedRuntimeProfile) => {
      const { attempt } = beginAttempt({ type: 'restore', loginId: loginId(profile) }, profile);
      setConnectingHostLabel(profile.hostName || profile.endpoint);
      try {
        const credential = await loadCredential(profile);
        if (attemptIdRef.current !== attempt) return;
        if (!credential) {
          lastAttemptRef.current = null;
          setActiveSavedProfile(null);
          setConnectingHostLabel(null);
          setPhase('expired');
          return;
        }

        await establishAuthenticatedSession(profile, credential, attempt, profile.activeAgentId);
      } catch (error) {
        if (attemptIdRef.current !== attempt) return;
        if (isAuthError(error)) {
          await handleAuthInvalidated({ profile, attempt }, error.message);
          return;
        }
        setSession(null);
        setConnectingHostLabel(null);
        setFailure(classifyError(error, profile.endpoint));
        setPhase('failed');
      }
    },
    [beginAttempt, establishAuthenticatedSession, handleAuthInvalidated],
  );

  useEffect(() => {
    reloadProfiles();
    void retryIdentityCleanup();
    // Do not clobber a pairing/login flow already initiated during cold-start deep link handling.
    if (attemptIdRef.current > 0) return;
    const active = getActiveSavedProfile();
    if (!active) {
      setPhase('unauthenticated');
      return;
    }
    void restoreProfile(active);
  }, [reloadProfiles, restoreProfile]);

  const pairWithUri = useCallback(
    async (rawUri: string): Promise<boolean> => {
      // Single-use invitations are never replayed by Retry, reachability or foreground events.
      const { attempt, controller } = beginAttempt(null);
      let ticket: ReturnType<typeof parseMobilePairingUri>;
      let digest: string;
      try {
        ticket = parseMobilePairingUri(rawUri);
        digest = hashPairUrl('transport' in ticket ? ticket.pairCode : ticket.pairingCode);
        if (rejectedCode.current === digest) throw new Error('invalid_or_expired_pair_code');
      } catch (error) {
        setFailure({
          kind: 'pairing',
          message: error instanceof Error ? error.message : 'Invalid pairing code',
        });
        setPhase('failed');
        return false;
      }

      if ('transport' in ticket) {
        try {
          const invite = ticket;
          setConnectingHostLabel(invite.hostName);
          const transportKind = invite.transport;
          const deviceName = defaultDeviceName();
          const paired = await pairEncryptedMobileDevice(rawUri, {
            platform: detectDevicePlatform(),
            deviceName,
            ...(iosModel ? { deviceModel: iosModel } : {}),
            signal: controller.signal,
          });
          if (attemptIdRef.current !== attempt) return false;
          rejectedCode.current = digest;
          const profile: SavedRuntimeProfile = {
            profileId: '',
            runtimeId: '',
            transportKind,
            hostId: invite.hostId,
            hostName: invite.hostName,
            hostSignPublic: invite.hostSignPublic,
            hostDhPublic: invite.hostDhPublic,
            endpoint: paired.baseUrl,
            ...(paired.tlsFingerprintSha256
              ? { tlsFingerprintSha256: paired.tlsFingerprintSha256 }
              : {}),
            deviceId: paired.deviceId,
            deviceName,
            accountId: '',
            accountEmail: '',
            accountName: '',
            isActive: true,
            lastConnectedAt: new Date().toISOString(),
          };
          return await establishAuthenticatedSession(profile, paired.deviceIdentity, attempt);
        } catch (error) {
          if (attemptIdRef.current !== attempt) return false;
          setConnectingHostLabel(null);
          const failed = classifyError(error);
          if (failed.kind === 'pairing' || failed.kind === 'auth') rejectedCode.current = digest;
          setFailure(failed.kind === 'auth' ? { ...failed, kind: 'pairing' } : failed);
          setPhase('failed');
          return false;
        }
      }
      setConnectingHostLabel(ticket.hostName);
      setFailure(null);
      setPhase('connecting');

      const trust: DirectTlsTrust =
        ticket.trustMode === 'pin'
          ? { trustMode: 'pin', tlsFingerprintSha256: ticket.tlsFingerprintSha256 ?? '' }
          : { trustMode: 'ca' };

      let lastError: unknown = new Error('Could not reach any Runtime endpoint');
      let lastEndpoint: string | undefined;

      try {
        const pinnedFetch = createDirectTlsFetch(trust, {
          timeoutMs: 15_000,
          signal: controller.signal,
        });
        let pairedResult: Awaited<ReturnType<typeof pairWithTicket>> | null = null;
        let pairedEndpoint: string | null = null;

        for (const endpoint of ticket.endpoints) {
          if (attemptIdRef.current !== attempt) return false;
          lastEndpoint = endpoint;
          try {
            pairedResult = await pairWithTicket(
              ticket,
              endpoint,
              { deviceName: defaultDeviceName(), platform: detectDevicePlatform() },
              ticket.trustMode === 'pin'
                ? {
                    fetch: pinnedFetch,
                    ...(ticket.tlsFingerprintSha256
                      ? { pinnedFingerprint: ticket.tlsFingerprintSha256 }
                      : {}),
                    timeoutMs: 15_000,
                  }
                : { fetch: pinnedFetch, timeoutMs: 15_000 },
            );
            pairedEndpoint = endpoint;
            break;
          } catch (error) {
            lastError = error;
            // Do not keep trying fallback endpoints on hard security or invalid-code errors
            const classified = classifyError(error, endpoint);
            if (
              classified.kind === 'tls' ||
              classified.kind === 'pairing' ||
              classified.kind === 'auth'
            ) {
              break;
            }
          }
        }

        if (attemptIdRef.current !== attempt) return false;
        if (!pairedResult || !pairedEndpoint) {
          setConnectingHostLabel(null);
          const failed = classifyError(lastError, lastEndpoint);
          if (failed.kind === 'pairing' || failed.kind === 'auth') rejectedCode.current = digest;
          setFailure(failed.kind === 'auth' ? { ...failed, kind: 'pairing' } : failed);
          setPhase('failed');
          return false;
        }

        const accountId = pairedResult.account.accountId;
        const pid = profileIdFor(pairedResult.runtimeId, accountId);
        rejectedCode.current = digest;

        const profile: SavedRuntimeProfile = {
          profileId: pid,
          runtimeId: pairedResult.runtimeId,
          hostName: ticket.hostName,
          endpoint: pairedEndpoint,
          trustMode: ticket.trustMode,
          ...(ticket.tlsFingerprintSha256
            ? { tlsFingerprintSha256: ticket.tlsFingerprintSha256 }
            : {}),
          accountId,
          accountName:
            pairedResult.account.displayName || pairedResult.account.username || 'Account',
          accountEmail: pairedResult.account.username,
          deviceId: pairedResult.device.deviceId,
          deviceName: pairedResult.device.deviceName,
          isActive: true,
          lastConnectedAt: new Date().toISOString(),
        };

        return await establishAuthenticatedSession(profile, pairedResult.token, attempt);
      } catch (error) {
        if (attemptIdRef.current !== attempt) return false;
        setConnectingHostLabel(null);
        setFailure(classifyError(error, lastEndpoint));
        setPhase('failed');
        return false;
      }
    },
    [beginAttempt, establishAuthenticatedSession],
  );

  const loginManually = useCallback(
    async (input: {
      baseUrl: string;
      username: string;
      password: string;
      existingProfile?: SavedRuntimeProfile | undefined;
    }): Promise<boolean> => {
      if (input.existingProfile && 'hostId' in input.existingProfile) return false;
      const normalizedUrl = input.baseUrl.trim().replace(/\/+$/, '');
      const { attempt, controller } = beginAttempt({
        type: 'manual',
        baseUrl: normalizedUrl,
        username: input.username.trim(),
        password: input.password,
        ...(input.existingProfile ? { existingProfile: input.existingProfile } : {}),
      });

      const existing = input.existingProfile;
      const trust: DirectTlsTrust =
        existing && existing.trustMode === 'pin' && existing.tlsFingerprintSha256
          ? { trustMode: 'pin', tlsFingerprintSha256: existing.tlsFingerprintSha256 }
          : { trustMode: 'ca' };

      let hostLabel = existing?.hostName ?? normalizedUrl;
      try {
        hostLabel = existing?.hostName ?? parseDirectUrl(normalizedUrl).host;
      } catch {
        // Keep raw label
      }

      setConnectingHostLabel(hostLabel);
      setFailure(null);
      setPhase('connecting');

      try {
        const tlsFetch = createDirectTlsFetch(trust, {
          timeoutMs: 15_000,
          signal: controller.signal,
        });
        const loginResult = await loginDevice(
          normalizedUrl,
          {
            username: input.username.trim(),
            password: input.password,
            deviceName:
              existing?.deviceName && existing.deviceName !== 'iPhone'
                ? existing.deviceName
                : defaultDeviceName(),
            platform: detectDevicePlatform(),
            ...(existing?.deviceId ? { deviceId: existing.deviceId } : {}),
          },
          trust.trustMode === 'pin'
            ? {
                trustMode: 'pin',
                tlsFingerprintSha256: trust.tlsFingerprintSha256,
                fetch: tlsFetch,
                ...(existing?.runtimeId ? { expectedRuntimeId: existing.runtimeId } : {}),
                timeoutMs: 15_000,
              }
            : {
                trustMode: 'ca',
                fetch: tlsFetch,
                ...(existing?.runtimeId ? { expectedRuntimeId: existing.runtimeId } : {}),
                timeoutMs: 15_000,
              },
        );

        if (attemptIdRef.current !== attempt) return false;

        const accountId = loginResult.account.accountId;
        const pid = profileIdFor(loginResult.runtimeId, accountId);

        const profile: SavedRuntimeProfile = {
          profileId: pid,
          runtimeId: loginResult.runtimeId,
          hostName: existing?.hostName ?? hostLabel,
          endpoint: parseDirectUrl(normalizedUrl).origin,
          trustMode: trust.trustMode,
          ...(trust.trustMode === 'pin'
            ? { tlsFingerprintSha256: trust.tlsFingerprintSha256 }
            : {}),
          accountId,
          accountName:
            loginResult.account.displayName ||
            loginResult.account.username ||
            input.username.trim(),
          accountEmail: loginResult.account.username,
          deviceId: loginResult.device.deviceId,
          deviceName: loginResult.device.deviceName,
          ...(existing?.activeAgentId ? { activeAgentId: existing.activeAgentId } : {}),
          isActive: true,
          lastConnectedAt: new Date().toISOString(),
        };

        // Clear raw password from memory immediately after login
        lastAttemptRef.current = null;
        return await establishAuthenticatedSession(profile, loginResult.token, attempt);
      } catch (error) {
        if (attemptIdRef.current !== attempt) return false;
        setConnectingHostLabel(null);
        setFailure(classifyError(error, normalizedUrl));
        setPhase('failed');
        return false;
      }
    },
    [beginAttempt, establishAuthenticatedSession],
  );

  const switchProfile = useCallback(
    async (id: string) => {
      const target = listSavedLogins().find((p) => loginId(p) === id);
      if (!target) return;
      sessionRef.current?.transport.close?.();
      clearAllDirectTlsSessions();
      await restoreProfile(target);
    },
    [restoreProfile],
  );

  const removeProfile = useCallback(
    async (id: string) => {
      const target = listSavedLogins().find((p) => loginId(p) === id);
      if (!target) return;
      const active = activeProfileRef.current;
      if (active && loginId(active) === id) cancelConnecting();
      await clearLogin(target, appState, true);
      reloadProfiles();
    },
    [appState, cancelConnecting, reloadProfiles],
  );

  const selectAgent = useCallback(
    async (agentId: string) => {
      const current = sessionRef.current;
      if (!current || current.agentId === agentId) return;
      const attempt = ++attemptIdRef.current;
      let nextTransport: MobileAuthenticatedTransport;
      try {
        const credential =
          'hostId' in current.profile ? await loadCredential(current.profile) : current.token;
        if (attempt !== attemptIdRef.current) return;
        if (!credential) {
          await handleAuthInvalidated({ ...current, attempt });
          return;
        }
        nextTransport = await scopedTransportFor(current.profile, credential, agentId);
        if (attempt !== attemptIdRef.current || sessionRef.current?.epoch !== current.epoch) {
          nextTransport.close?.();
          return;
        }
      } catch (error) {
        if (attempt !== attemptIdRef.current) return;
        if (isAuthError(error)) await handleAuthInvalidated({ ...current, attempt }, error.message);
        else {
          setFailure(classifyError(error, current.profile.endpoint));
          setPhase('failed');
        }
        return;
      }
      const nextEpoch = appState.switchAgent(agentId);
      updateProfileActiveAgent(current.profile.profileId, agentId);
      const updatedProfile: SavedRuntimeProfile = {
        ...current.profile,
        activeAgentId: agentId,
      };
      setActiveProfile(updatedProfile);
      reloadProfiles();

      setSession({
        ...current,
        profile: updatedProfile,
        agentId,
        transport: nextTransport,
        attempt,
        epoch: nextEpoch,
      });
    },
    [appState, reloadProfiles, handleAuthInvalidated],
  );

  const refreshAgents = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    try {
      const result = await current.transport.gateway.agents();
      if (attemptIdRef.current !== current.attempt) return;
      setSession((prev) =>
        prev?.epoch === current.epoch ? { ...prev, agents: result.items } : prev,
      );
    } catch (error) {
      if (isAuthError(error)) await handleAuthInvalidated(current, error.message);
    }
  }, [handleAuthInvalidated]);

  const signOut = useCallback(async () => {
    const current = sessionRef.current;
    const currentProfile = current?.profile ?? activeProfileRef.current;
    stopAttempt();
    const signingOut = attemptIdRef.current;
    if (current) {
      try {
        await createDeviceClient(current.transport).logout();
      } catch {
        // Best-effort server logout
      } finally {
        current.transport.close?.();
      }
    }

    try {
      if (currentProfile) await clearLogin(currentProfile, appState, false);
    } finally {
      if (signingOut === attemptIdRef.current) cancelConnecting();
    }
  }, [appState, cancelConnecting, stopAttempt]);

  const retryLastConnection = useCallback(async () => {
    const last = lastAttemptRef.current;
    if (!last) return;
    if (last.type === 'manual') await loginManually(last);
    else await switchProfile(last.loginId);
  }, [loginManually, switchProfile]);

  const enterOfflineMode = useCallback(() => {
    if (!activeProfileRef.current) return;
    const prof = activeProfileRef.current;
    const resolvedAgent = prof.activeAgentId ?? 'default';
    appState.activateScope(toProfileRecord(prof, resolvedAgent), resolvedAgent);
    setIsOfflineBrowsing(true);
  }, [appState]);

  const offlineRef = useRef(isOfflineBrowsing);
  offlineRef.current = isOfflineBrowsing;
  const networkOnlineRef = useRef(isNetworkOnline);
  networkOnlineRef.current = isNetworkOnline;

  // Monitor network reachability for weak-network banner & silent reconnect
  useEffect(() => {
    let wasOffline = false;
    const unsubscribe = NetInfo.addEventListener((state) => {
      // Use link connectivity rather than public internet reachability so LAN-only Runtimes
      // never show a false offline banner when connected over local Wi-Fi.
      const online = state.isConnected !== false;
      setIsNetworkOnline(online);
      if (
        online &&
        wasOffline &&
        offlineRef.current &&
        lastAttemptRef.current?.type === 'restore'
      ) {
        void retryLastConnection();
      }
      wasOffline = !online;
    });
    return () => unsubscribe();
  }, [retryLastConnection]);

  // Monitor AppState foreground/background transitions for catch-up sync & lock-screen revocation check
  useEffect(() => {
    let previousState: AppStateStatus = AppState.currentState;
    const sub = AppState.addEventListener('change', (nextState) => {
      const resumed =
        (previousState === 'background' || previousState === 'inactive') && nextState === 'active';
      previousState = nextState;
      if (!resumed) return;

      void retryIdentityCleanup();
      setForegroundCount((count) => count + 1);
      const currentSession = sessionRef.current;
      if (currentSession) {
        // Lightweight session check catches revocation that occurred while backgrounded or locked
        const deviceClient = createDeviceClient(currentSession.transport);
        void deviceClient.session().catch((err) => {
          if (isAuthError(err)) void handleAuthInvalidated(currentSession, err.message);
        });
      } else if (
        offlineRef.current &&
        networkOnlineRef.current &&
        lastAttemptRef.current?.type === 'restore'
      ) {
        void retryLastConnection();
      }
    });
    return () => sub.remove();
  }, [handleAuthInvalidated, retryLastConnection]);

  const [iosPush, setIosPush] = useState<ConnectionContextValue['iosPush']>(null);
  const pushRef = useRef<ReturnType<typeof createIosPush> | null>(null);
  useEffect(() => {
    const native = Platform.OS === 'ios' && iosPushModule();
    if (!session || !native || !('hostId' in session.profile)) {
      setIosPush(null);
      return;
    }
    const push = createIosPush(
      native,
      session.profile,
      session.transport.gateway,
      () => attemptIdRef.current === session.attempt,
      (state) =>
        setIosPush({
          ...state,
          enable: () => void push.register(true),
          disable: push.disable,
          sendTest: push.sendTest,
          kinds: push.kinds(),
          setKind: push.setKind,
        }),
      (error) => {
        if (isAuthError(error)) void handleAuthInvalidated(session, error.message);
      },
      () => AppState.currentState === 'active' && networkOnlineRef.current,
    );
    pushRef.current = push;
    void push.register(false);
    return () => {
      push.stop();
      pushRef.current = null;
    };
  }, [session, handleAuthInvalidated]);

  useEffect(() => {
    void pushRef.current?.register(false);
  }, [foregroundCount]);

  useEffect(() => {
    if (isNetworkOnline) pushRef.current?.retryIfNeeded();
  }, [isNetworkOnline]);

  const value = useMemo<ConnectionContextValue>(
    () => ({
      phase,
      canRetry: phase === 'failed' && lastAttemptRef.current !== null,
      session,
      activeProfile,
      profiles,
      connectingHostLabel,
      failure,
      appState,
      pairWithUri,
      loginManually,
      switchProfile,
      removeProfile,
      selectAgent,
      refreshAgents,
      signOut,
      retryLastConnection,
      cancelConnecting,
      enterOfflineMode,
      handleAuthInvalidated,
      isOfflineBrowsing,
      isNetworkOnline,
      foregroundCount,
      iosPush,
    }),
    [
      phase,
      session,
      activeProfile,
      profiles,
      connectingHostLabel,
      failure,
      appState,
      pairWithUri,
      loginManually,
      switchProfile,
      removeProfile,
      selectAgent,
      refreshAgents,
      signOut,
      retryLastConnection,
      cancelConnecting,
      enterOfflineMode,
      handleAuthInvalidated,
      isOfflineBrowsing,
      isNetworkOnline,
      foregroundCount,
      iosPush,
    ],
  );

  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

export function useConnection(): ConnectionContextValue {
  const ctx = useContext(ConnectionContext);
  if (!ctx) throw new Error('useConnection must be used within ConnectionProvider');
  return ctx;
}
