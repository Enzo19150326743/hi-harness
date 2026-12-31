import { remoteGateway } from '../../host/gateway-state.js';
import { Button } from '@heroui/react/button';
import { Card } from '@heroui/react/card';
import { Disclosure } from '@heroui/react/disclosure';
import { Label } from '@heroui/react/label';
import { ListBox } from '@heroui/react/list-box';
import { ProgressBar } from '@heroui/react/progress-bar';
import { Select } from '@heroui/react/select';
import { FeedbackToast, useResultToast } from '../../ui/result-toast.js';
import { UiSearchField } from '../../ui/ui-search-field.js';
import { OverlayPresence } from '../../ui/overlay-presence.js';
import {
  desktopBridge,
  desktopCodexBridge,
  installedWindows,
  windowsHost,
  windowsCodexBridge,
} from '../../host/desktop-bridge.js';
import { CodexAccount } from './codex-account.js';
import { CodexRemoteAccount } from './codex-remote-account.js';
import { OpenCodeLogin } from './opencode-login.js';
import { WorkBuddySetup } from './workbuddy-setup.js';
import { DshSetupCard } from './dsh-setup-card.js';
import { GeminiSetupCard } from './gemini-setup-card.js';
import { KimiSetupCard } from './kimi-setup-card.js';
import { classifyKimiUnavailable } from './kimi-status.js';
import { CliCode } from '../../ui/cli-code.js';
import { HarnessSignInHint } from './harness-sign-in-hint.js';
import { ModelSettingsPanel } from '../models/model-settings.js';
import { t } from '../../i18n/locale.js';
import type { MessageKey } from '../../i18n/locale-messages.js';
import {
  HarnessSetupProgress,
  useInstallations,
  installHarness,
  setupHarness,
  setupLabel,
  useHarnessSetup,
} from './harness-setup-progress.js';
import { LoadingLabel } from '../../ui/loading.js';
import {
  startTransition,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  dataScopeKey,
  runtimeKinds,
  isInstallableHarnessKind,
  type ChatProfile,
  type DataScope,
  type InstallableHarnessKind,
  type RuntimeKind,
  type RuntimeModelSelection,
} from '@hi-harness/contracts';
import { desktopIdentity } from '../../host/account-client.js';
import { client, runtimeConnection } from '../../host/chat-client.js';
import { Icon } from '../../ui/components.js';
import { RuntimeGroups, type RuntimeSettingsRow } from './runtime-index.js';
import { RuntimeTransfer, installFailure } from './install-progress.js';
import { active as installing } from './install-tasks.js';
import { modelKey } from '../models/model-catalog.js';
import { RuntimeModelList } from '../models/runtime-models.js';
import { SettingsFormDialog } from '../settings/settings-form-dialog.js';

import type { CodexCliAvailability, CodexLoginStatus } from '@hi-harness/contracts';
import { codexReleaseLabel, codexStatusSummary } from './codex-status.js';

import { harnessLabels, runtimeIcons, runtimeDisplayOrder } from './runtime-labels.js';
import { checkRuntimeReady } from './runtime-readiness.js';
import {
  rememberHarnessInstallations,
  useRuntimeCatalogs,
} from '../models/use-runtime-catalogs.js';
export { harnessLabels, runtimeIcons };
const descriptions = {
  pi: 'settings.harnessSettings.usesInstalledPi',
  'claude-code': 'settings.harnessSettings.usesYourConfiguredClaudeCode',
  openclaw: 'settings.harnessSettings.startsADedicatedGatewayWith',
  opencode: 'settings.harnessSettings.startsADedicatedServiceWith',
  antigravity: 'settings.harnessSettings.usesYourConfiguredAntigravity',
  gemini: 'settings.harnessSettings.usesYourConfiguredGemini',
  'qwen-code': 'settings.harnessSettings.usesYourConfiguredQwenCode',
  trae: 'settings.harnessSettings.usesYourConfiguredTrae',
  workbuddy: 'settings.harnessSettings.workBuddyDescription',
  kimi: 'settings.harnessSettings.usesYourConfiguredKimi',
} as const;
export type CodexCliStatus = {
  accountManageable?: boolean;
  browserAuthSupported?: boolean;
  preferLocalAccount?: boolean;
  localAccountKey?: string;
  accountChangePending?: boolean;
  browserLoginPending?: boolean;
  runningPath?: string;
  candidates?: string[];
  pendingPath?: string;
  cliAvailability?: CodexCliAvailability;
  loginStatus?: CodexLoginStatus;
  currentVersion?: string | null;
  recommendedVersion: string | null;
  latestVersionIsCached: boolean;
  canUpdate: boolean;
  canRepair: boolean;
  helperFailures: string[];
  restartRequired: boolean;
  canApplyCodex?: boolean;
  devCodexRestartPending?: boolean;
};
export type CodexCliProgress =
  | { phase: 'checking' | 'verifying' | 'installing' | 'activating' }
  | { phase: 'downloading'; receivedBytes: number; totalBytes: number };

const codexUpdateLabel = {
  checking: 'settings.harnessSettings.checkingForCodexUpdates',
  downloading: 'settings.harnessSettings.downloadingCodexCli',
  verifying: 'settings.harnessSettings.verifyingDownload',
  installing: 'settings.harnessSettings.installingAndCheckingCodexCli',
  activating: 'settings.onboarding.activatingCodex',
} as const;
type Feedback = { state: 'success' | 'error'; message: MessageKey; dismissed?: boolean };
const configFailure = 'settings.harnessSettings.couldNotLoadLocalConfiguration';

// Keep only the current identity's settings snapshot, including reads still in flight.
type SettingsRead<T> = { value?: T | undefined; pending?: Promise<T>; failed?: boolean };
function refreshSettingsRead<T>(entry: SettingsRead<T>, load: () => Promise<T>): Promise<T> {
  if (entry.pending) return entry.pending;
  const pending = load()
    .then(
      (value) => {
        entry.value = value;
        entry.failed = false;
        return value;
      },
      (error: unknown) => {
        entry.failed = true;
        throw error;
      },
    )
    .finally(() => {
      delete entry.pending;
    });
  entry.pending = pending;
  return pending;
}
type RuntimeSettingsCache = {
  scope: string;
  connectionRevision?: number;
  identity: string | null;
  profiles: Partial<Record<RuntimeKind, SettingsRead<ChatProfile[]>>>;
  installed: SettingsRead<{
    harnessSetupAvailable?: boolean;
    settingsAvailable?: boolean;
    harnessSetupKinds?: string[];
  }>;
  local: SettingsRead<Awaited<ReturnType<typeof client.harnessInstallation>>>;
  codex: SettingsRead<CodexCliStatus>;
};
let settingsCache: RuntimeSettingsCache | undefined;
function runtimeSettingsCache(scope: DataScope): RuntimeSettingsCache {
  const key = dataScopeKey(scope);
  const identity = desktopIdentity();
  if (!settingsCache || settingsCache.scope !== key || settingsCache.identity !== identity) {
    settingsCache = { scope: key, identity, profiles: {}, installed: {}, local: {}, codex: {} };
  }
  return settingsCache;
}
window.addEventListener('hh-identity-changed', () => {
  settingsCache = undefined;
});

export type RuntimeSelection = {
  currentProfileId: string;
  currentModel: RuntimeModelSelection | undefined;
  pendingProfile: ChatProfile | null;
  selectionLocked: boolean;
  desktopMain?: boolean;
  onSelectProfile(profile: ChatProfile, checkReady: () => Promise<boolean>): void;
};

function RuntimeModelCatalog({
  children,
  model,
}: {
  children(query: string): ReactNode;
  model?: string | undefined;
}) {
  const [query, setQuery] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        fullWidth
        className="cr-navigation cr-catalog"
        aria-haspopup="dialog"
        onPress={() => {
          setQuery('');
          setOpen(true);
        }}
      >
        <span>{t('desktop.developerTools.model')}</span>
        <span className="rt-value">{model}</span>
        <Icon name="chevron" />
      </Button>
      <OverlayPresence>
        {open && trigger.current && (
          <SettingsFormDialog
            title={t('settings.codexAccount.models')}
            className="cr-model-dialog"
            returnFocusTo={trigger.current}
            onClose={() => setOpen(false)}
          >
            <UiSearchField
              ariaLabel={t('desktop.modelPicker.search')}
              placeholder={t('desktop.modelPicker.search')}
              value={query}
              onChange={setQuery}
              onKeyDown={(e) => {
                if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (query) setQuery('');
                else setOpen(false);
              }}
            />
            <div className="cr-model-results">{children(query)}</div>
          </SettingsFormDialog>
        )}
      </OverlayPresence>
    </>
  );
}

export function HarnessSettingsPanel({
  scope,
  codexWarning,
  initiallyExpandCodex,
  codexProgress: hostProgress,
  onProfilesChanged,
  onConfigureModel,
  onModelsChanged,
  modelSettingsRevision,
  selection,
  countSlot,
  isolation,
  defaultConnectionRevision = 0,
  onDefaultConnectionChanged,
}: {
  scope: DataScope;
  codexWarning: string | undefined;
  initiallyExpandCodex: boolean;
  codexProgress: CodexCliProgress | null | undefined;
  onProfilesChanged?(): void;
  onConfigureModel(): void;
  onModelsChanged(): void;
  modelSettingsRevision: number;
  selection: RuntimeSelection;
  countSlot: HTMLSpanElement | null;
  isolation?: ReactNode;
  defaultConnectionRevision?: number;
  onDefaultConnectionChanged?(): void;
}) {
  const bridge = useRef(desktopBridge()).current;
  const windows = Boolean(windowsHost());
  const hasWindowsCodex = windows && window.__hhWindowsCodex === true;
  const canBrowseCodex = !remoteGateway() && hasWindowsCodex && installedWindows();
  const codexBridge = useRef(remoteGateway() ? undefined : desktopCodexBridge()).current;
  const platformName = windows
    ? 'Windows'
    : (
        [
          ['Android', 'Android'],
          ['iPhone', 'iOS'],
          ['iPad', 'iPadOS'],
          ['Windows', 'Windows'],
          ['Macintosh', 'macOS'],
          ['Linux', 'Linux'],
        ] as const
      ).find(([marker]) => navigator.userAgent.includes(marker))?.[1];
  const [windowsProgress, setWindowsProgress] = useState<CodexCliProgress | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const cancelledWindowsLogin = useRef(false);
  const codexProgress = hostProgress ?? windowsProgress;
  useEffect(() => {
    const receive = (event: Event) =>
      setWindowsProgress((event as CustomEvent<CodexCliProgress>).detail);
    window.addEventListener('hh-windows-codex-progress', receive);
    return () => window.removeEventListener('hh-windows-codex-progress', receive);
  }, []);
  const { reconnecting, revision: connectionRevision } = useSyncExternalStore(
    runtimeConnection.subscribe,
    runtimeConnection.getSnapshot,
  );
  const [cache] = useState(() => runtimeSettingsCache(scope));
  const [profiles, setProfiles] = useState<Partial<Record<RuntimeKind, ChatProfile[] | null>>>(() =>
    Object.fromEntries(
      runtimeKinds.map((kind) => [
        kind,
        cache.profiles[kind]?.value ?? (cache.profiles[kind]?.failed ? null : undefined),
      ]),
    ),
  );
  const [profileErrors, setProfileErrors] = useState<Partial<Record<RuntimeKind, boolean>>>(() =>
    Object.fromEntries(runtimeKinds.map((kind) => [kind, cache.profiles[kind]?.failed])),
  );

  const [settingsAvailable, setSettingsAvailable] = useState(
    cache.installed.value?.settingsAvailable === true,
  );
  const [configError, setConfigError] = useState<{ message: typeof configFailure } | undefined>(
    () => (cache.installed.failed ? { message: configFailure } : undefined),
  );
  const [revision, setRevision] = useState(0);
  const [dshRevision, setDshRevision] = useState(0);
  const [geminiRevision, setGeminiRevision] = useState(0);
  const setup = useHarnessSetup();

  const [feedback, setFeedback] = useState<Partial<Record<InstallableHarnessKind, Feedback>>>({});
  const [localHarnesses, setLocalHarnesses] = useState<
    Awaited<ReturnType<typeof client.harnessInstallation>> | null | undefined
  >(cache.local.value ?? (cache.local.failed ? null : undefined));
  const tasks = useInstallations({
    enabled: localHarnesses?.canManage === true && !reconnecting,
    connectionRevision,
    onSettled(kind, result) {
      if (setup.active[kind] || (kind === 'codex' && updatingCodex)) return;
      void recheckCli(kind);
      if (kind === 'codex') {
        recheckCodex();
        if (result?.phase === 'failed')
          reportCodexError(
            result.errorCode === 'harness_download_failed'
              ? 'settings.harnessSettings.couldNotDownloadCodexCli'
              : 'settings.install.failed',
          );
        else if (!result) reportCodexError('settings.harnessSettings.theUpdateResultIsUnconfirmed');
      }
    },
  });
  const { catalogs, ensureCatalog } = useRuntimeCatalogs(
    client,
    cache.identity,
    setup.revision,
    modelSettingsRevision,
    revision,
  );
  useEffect(() => {
    if (reconnecting) return;
    for (const kind of runtimeDisplayOrder) {
      const ready = profiles[kind]?.filter((p) => p.availability === 'ready');
      const profile = ready?.find((p) => p.profileId === selection.currentProfileId) ?? ready?.[0];
      if (profile) void ensureCatalog(profile.profileId);
    }
  }, [
    profiles,
    ensureCatalog,
    selection.currentProfileId,
    reconnecting,
    modelSettingsRevision,
    revision,
  ]);
  const [checkingAll, setCheckingAll] = useState(false);
  const profileReads = useRef(new Map<RuntimeKind, Promise<ChatProfile[]>>());
  const { toast, showToast } = useResultToast('default', 1800);
  const [localError, setLocalError] = useState(cache.local.failed === true);
  const [selectedKind, setSelectedKind] = useState<RuntimeKind | null>(null);
  useEffect(() => {
    if (initiallyExpandCodex) setSelectedKind('codex');
  }, [initiallyExpandCodex]);
  const [codex, setCodex] = useState<CodexCliStatus | null | undefined>(
    cache.codex.value ?? (cache.codex.failed ? null : undefined),
  );
  const [advancedCodex, setAdvancedCodex] = useState(false);
  const cliTrigger = useRef<HTMLButtonElement>(null);
  const [cliPortal, setCliPortal] = useState<HTMLDialogElement>();

  const [codexHealthError, setCodexHealthError] = useState(false);
  const [codexCheck, setCodexCheck] = useState(0);
  const [readingCodex, setReadingCodex] = useState(false);
  const [updatingCodex, setUpdatingCodex] = useState(false);
  const [choosingCodex, setChoosingCodex] = useState(false);
  const [codexUpdateError, setCodexUpdateError] = useState<{ message: MessageKey }>();
  const reportCodexError = (message: MessageKey) => setCodexUpdateError({ message });
  const [retryingDefault, setRetryingDefault] = useState(false);
  const [startingOpenCode, setStartingOpenCode] = useState(false);
  const selectionLocked = selection.selectionLocked || startingOpenCode;
  const activeScope = useRef(false);
  useEffect(() => {
    activeScope.current = true;
    return () => {
      activeScope.current = false;
    };
  }, []);
  const { tenantId, accountId, agentId } = scope;
  const codexBusy =
    updatingCodex ||
    Boolean(codexProgress || codex?.accountChangePending || codex?.browserLoginPending);
  const cliSelectionDisabled = choosingCodex || codexBusy || loggingIn || reconnecting;
  async function chooseCodex(path?: string) {
    if (cliSelectionDisabled || (path === undefined && !canBrowseCodex)) return;
    const identity = desktopIdentity();
    const current = () =>
      activeScope.current &&
      settingsCache === cache &&
      identity === desktopIdentity() &&
      cache.connectionRevision === connectionRevision;
    setChoosingCodex(true);
    setCodexUpdateError(undefined);
    try {
      if (path !== undefined) await client.selectCodexEntry(path);
      else if (!(await windowsCodexBridge.postMessage({ method: 'chooseCodexCli', identity })))
        return;
      if (!current()) return;
      cache.codex = {};
      recheckCodex();
      if (canBrowseCodex) void recheckCli('codex');
    } catch {
      if (current()) reportCodexError('settings.codexAccount.chooseFailed');
    } finally {
      setChoosingCodex(false);
    }
  }
  function recheckCodex() {
    setReadingCodex(true);
    setCodexUpdateError(undefined);
    setCodexCheck((value) => value + 1);
  }
  const lastKnownVersion = codex === null ? cache.codex.value?.currentVersion : undefined;
  const currentCodexVersion = lastKnownVersion ?? codex?.currentVersion;
  const codexDescription = !localHarnesses?.canManage
    ? t(windows ? 'settings.codex.windowsDevStatus' : 'settings.codex.desktopStatus')
    : codex === undefined
      ? t('settings.codex.checkingStatus')
      : codexStatusSummary(codex);

  useEffect(() => {
    if (cache.connectionRevision === connectionRevision) return;
    cache.connectionRevision = connectionRevision;
    // Reads started against the previous worker must not satisfy the new baseline.
    cache.local = { value: cache.local.value };
    cache.codex = { value: cache.codex.value };
    for (const kind of runtimeKinds) cache.profiles[kind] = { value: cache.profiles[kind]?.value };
  }, [connectionRevision, cache]);

  useEffect(() => {
    let active = true;
    const timers = new Map<RuntimeKind, ReturnType<typeof setTimeout>>();
    const load = (kind: RuntimeKind) => {
      if (!active) return;
      const entry = (cache.profiles[kind] ??= {});
      const current = () => active && cache.profiles[kind] === entry;
      const request =
        selection.desktopMain && kind === 'codex'
          ? client.profiles(kind, true)
          : refreshSettingsRead(entry, () => client.profiles(kind));
      profileReads.current.set(kind, request);
      void request.then(
        (items) => {
          if (!current()) return;
          if (selection.desktopMain && kind === 'codex') cache.profiles.codex = { value: items };
          startTransition(() => {
            setProfiles((current) => ({ ...current, [kind]: items }));
            setProfileErrors((current) => ({ ...current, [kind]: false }));
          });
          if (items.some((item) => item.recovering || item.desktopDefaultConnection))
            timers.set(
              kind,
              setTimeout(() => load(kind), 3000),
            );
        },
        () => {
          if (!current()) return;
          setProfiles((current) => ({ ...current, [kind]: current[kind] ?? null }));
          setProfileErrors((current) => ({
            ...current,
            [kind]: cache.profiles[kind]?.value === undefined,
          }));
          if (selection.desktopMain && kind === 'codex')
            timers.set(
              kind,
              setTimeout(() => load(kind), 3000),
            );
        },
      );
    };
    runtimeKinds.forEach(load);
    return () => {
      active = false;
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, [
    revision,
    modelSettingsRevision,
    defaultConnectionRevision,
    connectionRevision,
    setup.revision,
    selection.desktopMain,
    tenantId,
    accountId,
    agentId,
  ]);

  useEffect(() => {
    if (!bridge || remoteGateway()) return;
    let active = true;
    void refreshSettingsRead(cache.installed, () =>
      bridge.postMessage({ method: 'installedStatus', identity: desktopIdentity() }),
    )
      .then((value) => {
        const status = value as {
          harnessSetupAvailable?: boolean;
          settingsAvailable?: boolean;
          harnessSetupKinds?: string[];
        };
        if (!active) return;

        setSettingsAvailable(status.settingsAvailable === true);
        setConfigError(undefined);
      })
      .catch(() => {
        if (active) setConfigError({ message: configFailure });
      });
    return () => {
      active = false;
    };
  }, [bridge, revision, tenantId, accountId, agentId]);

  useEffect(() => {
    let active = true;
    void refreshSettingsRead(cache.local, () => client.harnessInstallations()).then(
      (value) => {
        if (!active) return;
        rememberHarnessInstallations(desktopIdentity(), value);
        startTransition(() => {
          setLocalHarnesses(value);
          setLocalError(false);
        });
      },
      () => {
        if (!active) return;
        setLocalHarnesses((current) => current ?? null);
        setLocalError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [revision, connectionRevision, setup.revision, tenantId, accountId, agentId]);

  useEffect(() => {
    let active = true;
    if (!localHarnesses?.canManage) {
      setCodex(undefined);
      setCodexHealthError(false);
      setReadingCodex(false);
      return;
    }
    setReadingCodex(true);
    void refreshSettingsRead(cache.codex, () => client.codexInstallation()).then(
      (value) => {
        if (!active) return;
        setCodex(value);
        setCodexHealthError(false);
        setReadingCodex(false);
      },
      () => {
        if (!active) return;
        setCodex((current) => current ?? null);
        setCodexHealthError(true);
        setReadingCodex(false);
      },
    );
    return () => {
      active = false;
    };
  }, [
    localHarnesses?.canManage,
    codexBridge,
    codexCheck,
    revision,
    connectionRevision,
    tenantId,
    accountId,
    agentId,
  ]);

  useEffect(() => {
    const refresh = () => {
      cache.codex = { value: cache.codex.value };
      cache.profiles.codex = { value: cache.profiles.codex?.value };
      setRevision((value) => value + 1);
    };
    window.addEventListener('hh-codex-cli-applied', refresh);
    window.addEventListener('hh-codex-health-changed', refresh);
    return () => {
      window.removeEventListener('hh-codex-cli-applied', refresh);
      window.removeEventListener('hh-codex-health-changed', refresh);
    };
  }, []);

  useEffect(() => {
    if (!checkingAll) return;
    let current = true;
    void Promise.allSettled([
      ...profileReads.current.values(),
      cache.installed.pending,
      cache.local.pending,
      cache.codex.pending,
    ]).then((results) => {
      if (!current) return;
      setCheckingAll(false);
      const failed = results.some((result) => result.status === 'rejected');
      showToast(
        t(
          failed
            ? 'settings.harnessSettings.couldNotLoadConnectionStatus'
            : 'settings.runtime.checked',
        ),
        failed ? 'danger' : 'default',
      );
      onProfilesChanged?.();
    });
    return () => {
      current = false;
    };
  }, [revision, checkingAll, connectionRevision]);
  async function updateCodex() {
    if (!codex || codexBusy) return;
    const repair = codex.canRepair;
    if (!repair && (!codex.canUpdate || !codex.recommendedVersion)) return;
    setUpdatingCodex(true);
    setCodexUpdateError(undefined);
    try {
      await installHarness('codex', repair ? undefined : codex.recommendedVersion!);
      if (!activeScope.current || settingsCache !== cache || cache.identity !== desktopIdentity())
        return;
      cache.codex = { value: { ...codex, canUpdate: false, canRepair: false } };
      cache.profiles.codex = { value: cache.profiles.codex?.value };
      setCodex(cache.codex.value);
      setRevision((value) => value + 1);
    } catch (failure) {
      const code = failure instanceof Error ? failure.message : String(failure);
      if (code === 'harness_install_cancelled' || code === 'harness_install_unconfirmed') return;
      if (code.includes('codex_repair_required')) {
        setRevision((value) => value + 1);
        return;
      }
      if (code.includes('codex_release_changed')) {
        reportCodexError('settings.harnessSettings.theLatestStableVersionChanged');
        setCodex({ ...codex, canUpdate: false });
        setRevision((value) => value + 1);
        return;
      }
      if (code.includes('codex_release_unavailable'))
        reportCodexError('settings.harnessSettings.couldNotCheckTheLatest');
      else if (code.includes('codex_download_failed'))
        reportCodexError('settings.harnessSettings.couldNotDownloadCodexCli');
      else if (code.includes('codex_update_integrity'))
        reportCodexError('settings.harnessSettings.theDownloadCouldNotBe');
      else if (code.includes('codex_update_configuration_changed'))
        reportCodexError('settings.harnessSettings.codexConfigurationChangedDuringThe');
      else if (code.includes('conflict'))
        reportCodexError('settings.harnessSettings.codexSetupIsInProgress');
      else
        reportCodexError(
          repair
            ? 'settings.harnessSettings.couldNotRepairCodexCheck'
            : 'settings.harnessSettings.theUpdateResultIsUnconfirmed',
        );
    } finally {
      setUpdatingCodex(false);
      setWindowsProgress(null);
    }
  }

  function selectProfile(profile: ChatProfile) {
    selection.onSelectProfile(profile, () =>
      checkRuntimeReady(profile, {
        useReadyPi: Boolean(selection.desktopMain),
        onDefault(status) {
          setProfiles((current) => ({
            ...current,
            codex: current.codex?.map((item) =>
              item.profileId === status.profileId ? status : item,
            ) ?? [status],
          }));
        },
        async probe() {
          const kind = profile.kind;
          const items = await refreshSettingsRead((cache.profiles[kind] ??= {}), () =>
            client.profiles(kind),
          ).catch((error: unknown) => {
            setProfileErrors((current) => ({ ...current, [kind]: true }));
            throw error;
          });
          setProfiles((current) => ({ ...current, [kind]: items }));
          setProfileErrors((current) => ({ ...current, [kind]: false }));
          return items;
        },
      }),
    );
  }

  async function retryDefaultConnection() {
    const identity = desktopIdentity();
    setRetryingDefault(true);
    try {
      const status = await client.startDesktopDefault(true);
      if (identity !== desktopIdentity()) return;
      setProfiles((current) => ({
        ...current,
        codex: current.codex?.map((profile) =>
          profile.profileId === status.profileId ? status : profile,
        ) ?? [status],
      }));
      onDefaultConnectionChanged?.();
    } catch {
      if (identity === desktopIdentity())
        setProfileErrors((current) => ({ ...current, codex: true }));
    } finally {
      if (identity === desktopIdentity()) setRetryingDefault(false);
    }
  }

  async function recheckCli(kind: InstallableHarnessKind) {
    const local = cache.local;
    const profile: SettingsRead<ChatProfile[]> = { value: cache.profiles[kind]?.value };
    cache.profiles[kind] = profile;
    const current = () =>
      settingsCache === cache && cache.local === local && cache.profiles[kind] === profile;
    setProfiles((previous) => ({ ...previous, [kind]: undefined }));
    setProfileErrors((previous) => ({ ...previous, [kind]: false }));
    try {
      // A background refresh of cached installations must settle before the scoped update.
      if (local.pending) {
        await local.pending.catch(() => undefined);
        if (!current()) return;
      }
      const discovery = client.harnessInstallation(kind);
      const profiles = refreshSettingsRead(profile, async () => {
        await discovery;
        return client.profiles(kind);
      });
      const [status, items] = await Promise.all([discovery, profiles]);
      if (!current()) return;
      const next = { ...local.value, ...status };
      if (!(kind in status)) delete next[kind];
      if (kind === 'claude-code' && !status.claudeCodeLoginCommand)
        delete next.claudeCodeLoginCommand;
      if (kind === 'qwen-code' && !status.qwenCodeSignInCommand) delete next.qwenCodeSignInCommand;
      if (kind === 'trae') {
        if (!status.traeSignInCommand) delete next.traeSignInCommand;
        if (!status.traeLoginStatus) delete next.traeLoginStatus;
        if (!status.traeModelStatus) delete next.traeModelStatus;
      }
      if (kind === 'kimi' && !status.kimiLoginCommand) delete next.kimiLoginCommand;
      if (kind === 'opencode') {
        if (!status.openCodeVersion) delete next.openCodeVersion;
        if (!status.openCodeAcpVersion) delete next.openCodeAcpVersion;
        if (!status.unsupportedOpenCode) delete next.unsupportedOpenCode;
      }
      local.value = next;
      rememberHarnessInstallations(desktopIdentity(), next);
      setLocalHarnesses(next);
      setLocalError(false);
      setProfiles((previous) => ({ ...previous, [kind]: items }));
      if (kind === 'dsh') setDshRevision((value) => value + 1);
      if (kind === 'gemini' || kind === 'antigravity') setGeminiRevision((value) => value + 1);
      onProfilesChanged?.();
    } catch {
      if (!current()) return;
      setProfiles((previous) => ({ ...previous, [kind]: profile.value ?? null }));
      setProfileErrors((previous) => ({ ...previous, [kind]: true }));
    }
  }

  async function connect(kind: InstallableHarnessKind) {
    if (setup.active[kind] || installing(tasks[kind])) return;
    const installed = !!localHarnesses?.[kind];
    const activate = kind === 'opencode' && installed;
    if (activate) {
      if (selectionLocked) return;
      setStartingOpenCode(true);
    }
    const current = () =>
      activeScope.current &&
      settingsCache === cache &&
      cache.identity === desktopIdentity() &&
      cache.connectionRevision === connectionRevision;
    const report = (state: 'success' | 'error', message: MessageKey) =>
      setFeedback((current) => ({ ...current, [kind]: { state, message } }));
    setFeedback((current) => ({ ...current, [kind]: undefined }));
    try {
      const result = await setupHarness(kind, installed);
      if (!current()) return;
      const [items, status] = await Promise.all([
        client.profiles(kind),
        kind === 'dsh' ||
        kind === 'antigravity' ||
        kind === 'claude-code' ||
        kind === 'gemini' ||
        kind === 'workbuddy' ||
        kind === 'qwen-code' ||
        kind === 'trae' ||
        kind === 'kimi'
          ? client.harnessInstallation(kind).catch(() => undefined)
          : undefined,
      ]);
      if (!current()) return;
      cache.profiles[kind] = { value: items };
      if (status) {
        const next = { ...cache.local.value, ...status };
        cache.local.value = next;
        rememberHarnessInstallations(desktopIdentity(), next);
        setLocalHarnesses(next);
      }
      setProfiles((current) => ({ ...current, [kind]: items }));
      onProfilesChanged?.();
      const connected =
        result &&
        items.find((item) => item.profileId === result.profileId && item.availability === 'ready');
      if ((result || activate) && !connected) throw new Error('harness_start_failed');
      report(
        'success',
        kind === 'antigravity' ||
          (kind === 'opencode' && !connected) ||
          ((kind === 'dsh' ||
            kind === 'workbuddy' ||
            kind === 'gemini' ||
            kind === 'qwen-code' ||
            kind === 'trae' ||
            kind === 'claude-code' ||
            kind === 'kimi') &&
            !items.some((item) => item.availability === 'ready'))
          ? 'settings.harnessSettings.cliInstalled'
          : 'settings.harnessSettings.connectedYouCanNowSelect',
      );
    } catch (failure) {
      if (!current()) return;

      const code = failure instanceof Error ? failure.message : String(failure);
      if (
        code === 'harness_install_cancelled' ||
        code === 'harness_install_unconfirmed' ||
        code === 'harness_install_failed'
      )
        return;
      report(
        'error',
        code.includes('harness_cli_missing')
          ? 'settings.harnessSettings.cliUnavailable'
          : code.includes('harness_connect_timeout')
            ? 'settings.harnessSettings.setupIsStillInProgress'
            : 'settings.harnessSettings.connectionFailed',
      );
    } finally {
      if (activate) setStartingOpenCode(false);
      if (current()) {
        cache.profiles[kind] = { value: cache.profiles[kind]?.value };
        cache.local = { value: cache.local.value };
        setRevision((value) => value + 1);
      }
    }
  }

  return (
    <section
      className="harness-settings"
      aria-label={t('settings.harnessSettings.runtimeConnections')}
    >
      {toast}
      {reconnecting && <p role="status">{t('desktop.chat.reconnecting')}</p>}
      <RuntimeGroups
        recheck={() => {
          setCheckingAll(true);
          setRevision((v) => v + 1);
        }}
        checking={checkingAll || reconnecting}
        pending={selection.pendingProfile}
        selectedKind={selectedKind}
        onView={setSelectedKind}
        currentProfileId={selection.currentProfileId}
        locked={reconnecting || selectionLocked}
        onChoose={selectProfile}
        countSlot={countSlot}
        rows={runtimeDisplayOrder.flatMap<RuntimeSettingsRow>((kind) => {
          const result = profiles[kind];
          const configured = result ?? [];
          const readyProfiles = configured.filter((profile) => profile.availability === 'ready');
          const ready = readyProfiles.length > 0;
          const isDsh = kind === 'dsh';
          const isPi = kind === 'pi';
          const isClaudeCode = kind === 'claude-code';
          const isWorkBuddy = kind === 'workbuddy';
          const isQwenCode = kind === 'qwen-code';
          const isTrae = kind === 'trae';
          const isKimi = kind === 'kimi';
          const showCliStatus =
            isDsh || isClaudeCode || isQwenCode || isTrae || isWorkBuddy || isKimi;
          if (
            showCliStatus &&
            result &&
            !configured.length &&
            localHarnesses &&
            !(kind in localHarnesses)
          )
            return [];
          const chosen = readyProfiles.find((p) => p.profileId === selection.currentProfileId);
          const modelProfile = chosen ?? readyProfiles[0];
          const models = modelProfile
            ? catalogs.get(modelProfile.profileId)?.items.filter((m) => m.available !== false)
            : undefined;
          const activeModel = chosen ? selection.currentModel : undefined;
          const summary = activeModel
            ? (models?.find((m) => modelKey(m) === modelKey(activeModel)) ??
              models?.find((m) => m.id === activeModel.id))
            : (models?.find((m) => m.isDefault) ?? models?.[0]);
          const model = summary?.groupLabel ?? summary?.name ?? activeModel?.id;
          const catalog = ready && !isDsh && !profileErrors[kind] && (
            <RuntimeModelCatalog model={model}>
              {(query) =>
                readyProfiles.map((profile) => {
                  const current = profile.profileId === selection.currentProfileId;
                  return (
                    <RuntimeModelList
                      kind={kind}
                      query={query}
                      key={profile.profileId}
                      revision={modelSettingsRevision}
                      profileId={profile.profileId}
                      showProfileName={configured.length > 1}
                      current={current}
                      selected={current ? selection.currentModel : undefined}
                      showUnlistedSelection={kind !== 'codex'}
                      showSavedConfigurations={kind === 'pi'}
                    />
                  );
                })
              }
            </RuntimeModelCatalog>
          );
          const recovering = configured.some((profile) => profile.recovering);
          const pendingDefault = selection.desktopMain
            ? configured.find(
                (profile) => profile.desktopDefaultConnection && profile.availability !== 'ready',
              )
            : undefined;
          const startableDefault =
            pendingDefault && !pendingDefault.recovering && !pendingDefault.connectionFailure
              ? pendingDefault
              : undefined;
          const local = isInstallableHarnessKind(kind);
          const isAntigravity = kind === 'antigravity';
          const isGemini = kind === 'gemini';
          const kimiUnavailableKind = isKimi
            ? classifyKimiUnavailable(
                configured.find((profile) => profile.unavailableReason)?.unavailableReason,
              )
            : undefined;

          const installed = local ? localHarnesses?.[kind] : undefined;
          const acpVersion = kind === 'opencode' ? localHarnesses?.openCodeAcpVersion : undefined;
          const openCodeVersion =
            kind === 'opencode' ? (localHarnesses?.openCodeVersion ?? acpVersion) : undefined;
          const useInstalledOpenCode =
            kind === 'opencode' && installed && !ready && !recovering && !!result;
          const incompatible =
            kind === 'opencode' && installed === false && !ready
              ? localHarnesses?.unsupportedOpenCode
              : undefined;
          const activity = local ? feedback[kind] : undefined;
          const task = local ? tasks[kind] : undefined;
          const progress = local ? setup.active[kind] : undefined;
          const job =
            installing(task) || (!progress && task?.phase === 'succeeded' && !ready)
              ? task
              : undefined;
          const failed = task?.phase === 'failed' && !ready;
          const [reason, recovery] = installFailure(task?.errorCode);

          const needsInstall =
            !ready &&
            installed === false &&
            !!result &&
            !profileErrors[kind] &&
            !localError &&
            !recovering &&
            !progress &&
            !job;
          const missing = needsInstall && !!localHarnesses?.canManage && !incompatible;
          const plan = local ? localHarnesses?.installPlans?.[kind] : undefined;
          const downloadSize =
            plan?.estimatedBytes === undefined ? undefined : (plan.estimatedBytes / 1e6).toFixed(1);
          const checking =
            result === undefined ||
            (isClaudeCode && !ready && !recovering && localHarnesses === undefined && !localError);
          const status =
            result === null || (isClaudeCode && (profileErrors[kind] || (!ready && localError))) ? (
              t('settings.harnessSettings.unknown')
            ) : checking ? (
              <LoadingLabel>{t('settings.harnessSettings.loading')}</LoadingLabel>
            ) : ready ? (
              t(
                isAntigravity
                  ? 'settings.harnessSettings.cliAvailable'
                  : 'settings.harnessSettings.available',
              )
            ) : recovering ? (
              t('settings.harnessSettings.preparing')
            ) : installed === false ? (
              t('settings.harnessSettings.notInstalled')
            ) : configured.length ? (
              t('settings.harnessSettings.unavailable')
            ) : (
              t('settings.harnessSettings.disconnected')
            );
          const needsAttention =
            kind === 'codex' && (Boolean(codexWarning) || codex?.cliAvailability === 'unavailable');
          const cliAvailabilityInHeader =
            kind === 'codex' &&
            localHarnesses?.canManage &&
            localHarnesses.codex &&
            codex?.cliAvailability === 'available';
          const statusText = needsInstall
            ? status
            : needsAttention
              ? t('settings.harnessSettings.actionNeeded')
              : progress
                ? setupLabel(progress)
                : status;
          const showConnect =
            local &&
            (!showCliStatus || !checking) &&
            (!isClaudeCode || (!localError && !profileErrors[kind])) &&
            !ready &&
            !recovering &&
            (localHarnesses?.canManage || installed) &&
            (installed === false || (kind === 'openclaw' && !!result));
          const installLabel = failed
            ? t('settings.connections.retry')
            : incompatible
              ? t('settings.harnessSettings.installVersion', {
                  version: incompatible.managedVersion,
                })
              : t(
                  installed === false
                    ? 'settings.harnessSettings.installCli'
                    : 'settings.harnessSettings.connect',
                );
          const setupUnavailable = reconnecting || !localHarnesses || !(kind in localHarnesses);
          const installCodex =
            kind === 'codex' && codex?.canRepair && codex.currentVersion === null;
          const connectAction = showConnect && (
            <button
              className="channel-connect"
              aria-label={`${installLabel} ${harnessLabels[kind]}`}
              disabled={!!progress || setupUnavailable || (kind === 'codex' && choosingCodex)}
              onClick={() => {
                setSelectedKind(kind);
                void connect(kind);
              }}
            >
              {progress ? <LoadingLabel>{setupLabel(progress)}</LoadingLabel> : installLabel}
            </button>
          );
          const selectable =
            ready && !profileErrors[kind] && !needsAttention && !installCodex && !progress && !job;
          const current =
            selectable &&
            readyProfiles.some((profile) => profile.profileId === selection.currentProfileId);
          const switching =
            selection.pendingProfile?.kind === kind || (kind === 'opencode' && startingOpenCode);
          function describeRuntime() {
            if (kind === 'codex') return codexDescription;
            if (incompatible)
              return t('settings.harnessSettings.opencodeVersionUnsupported', incompatible);
            if (isPi) {
              const runtime = harnessLabels.pi;
              if (progress) return t('settings.harnessSettings.cliInstalling', { runtime });
              if (!ready) {
                if (localError || localHarnesses === null)
                  return t('settings.harnessSettings.couldNotDetectCliTools');
                if (localHarnesses === undefined)
                  return t('settings.harnessSettings.lookingForAvailableCliTools');
                if (installed === false) {
                  return t(
                    localHarnesses.canManage
                      ? 'settings.harnessSettings.cliMissing'
                      : 'settings.harnessSettings.cliNeedsAdmin',
                    { runtime },
                  );
                }
              }
              return t(descriptions.pi);
            }
            if (isKimi) {
              const runtime = harnessLabels.kimi;
              if (reconnecting) return t('desktop.chat.reconnecting');
              if (progress || job) return t('settings.harnessSettings.cliInstalling', { runtime });
              if (switching) return t('settings.harnessSettings.cliSwitching', { runtime });
              if (profileErrors[kind])
                return t('settings.harnessSettings.couldNotLoadConnectionStatus');
              if (current) return t('settings.harnessSettings.cliCurrent', { runtime });
              if (ready) return t('settings.harnessSettings.cliReady', { runtime });
              if (recovering) return t('settings.harnessSettings.preparing');
              if (localError || result === null)
                return t('settings.harnessSettings.couldNotDetectCliTools');
              if (checking || localHarnesses === undefined)
                return t('settings.harnessSettings.lookingForAvailableCliTools');
              if (installed === false) {
                if (activity?.state === 'error') return t(activity.message, { runtime });
                return t(
                  localHarnesses?.canManage
                    ? 'settings.harnessSettings.cliMissing'
                    : 'settings.harnessSettings.cliNeedsAdmin',
                  { runtime },
                );
              }
              if (configured.length) {
                if (kimiUnavailableKind === 'auth')
                  return t('settings.harnessSettings.kimiAuthRequired');
                if (kimiUnavailableKind === 'missing_cli')
                  return t('settings.harnessSettings.kimiCliMissing');
                return t('settings.harnessSettings.cliProfileUnavailable', { runtime });
              }
              return t(descriptions.kimi);
            }
            if (!showCliStatus) return t(descriptions[kind]);
            const runtime = harnessLabels[kind];
            if (reconnecting) return t('desktop.chat.reconnecting');
            if (progress) return t('settings.harnessSettings.cliInstalling', { runtime });
            if (switching) return t('settings.harnessSettings.cliSwitching', { runtime });
            if (profileErrors[kind])
              return t('settings.harnessSettings.couldNotLoadConnectionStatus');
            if (current) return t('settings.harnessSettings.cliCurrent', { runtime });
            if (isClaudeCode && ready) return t(descriptions[kind]);
            if (ready) return t('settings.harnessSettings.cliReady', { runtime });
            if (recovering) return t('settings.harnessSettings.preparing');
            if (localError || result === null)
              return t('settings.harnessSettings.couldNotDetectCliTools');
            if (result === undefined || localHarnesses === undefined)
              return t('settings.harnessSettings.lookingForAvailableCliTools');
            if (installed === false) {
              if (activity?.state === 'error') return t(activity.message, { runtime });
              if (isWorkBuddy && localHarnesses?.canManage) return t(descriptions.workbuddy);
              return t(
                localHarnesses?.canManage
                  ? 'settings.harnessSettings.cliMissing'
                  : 'settings.harnessSettings.cliNeedsAdmin',
                { runtime },
              );
            }
            if (isWorkBuddy && installed) return t(descriptions.workbuddy);
            if (installed)
              return t(
                configured.length
                  ? 'settings.harnessSettings.cliProfileUnavailable'
                  : 'settings.harnessSettings.cliNeedsProfile',
                { runtime },
              );
            return t('settings.harnessSettings.setupUnavailable');
          }
          const description = describeRuntime();
          const chooseLabel = t('settings.runtime.setMain');
          const currentLabel = t('settings.harnessSettings.currentRuntime');
          const selectAction = (useInstalledOpenCode ||
            (startableDefault && !needsAttention && !installCodex)) && (
            <button
              type="button"
              className="channel-connect"
              disabled={reconnecting || selectionLocked || retryingDefault}
              onClick={() =>
                useInstalledOpenCode ? void connect('opencode') : void retryDefaultConnection()
              }
            >
              {t('settings.harnessSettings.connect')}
            </button>
          );
          return [
            {
              kind,
              choices: selectable ? readyProfiles : [],
              missing,
              description: failed
                ? t('settings.install.failed')
                : selectable
                  ? (model ?? t('settings.harnessSettings.available'))
                  : useInstalledOpenCode && !job && !progress
                    ? t('settings.harnessSettings.disconnected')
                    : missing && downloadSize
                      ? t('settings.install.approximate', { size: downloadSize })
                      : '',
              status: statusText,
              action:
                local && missing && showConnect
                  ? {
                      label: installLabel,
                      title: downloadSize && t('settings.install.estimate', { size: downloadSize }),
                      disabled: setupUnavailable,
                      run: () => void connect(kind),
                    }
                  : useInstalledOpenCode && !job && !progress
                    ? {
                        label: t('settings.harnessSettings.connect'),
                        disabled: !!switching || reconnecting || selectionLocked,
                        run: () => void connect('opencode'),
                      }
                    : undefined,
              progress: job ? (
                <RuntimeTransfer progress={job} mini />
              ) : progress ? (
                <span className="settings-list-status">{setupLabel(progress)}</span>
              ) : null,
              detail: () => (
                <section
                  className="runtime-inspector"
                  data-kind={kind}
                  key={kind}
                  aria-label={t('settings.runtime.detail', { runtime: harnessLabels[kind] })}
                >
                  <div className={kind === 'codex' ? 'cr-drawer' : undefined}>
                    <div className="channel-detail-scroll">
                      <div className="channel-detail-identity">
                        <span className="channel-logo">
                          <img src={runtimeIcons[kind]} alt="" />
                        </span>
                        <div className="rt-identity">
                          <h2>{harnessLabels[kind]}</h2>
                          {!job && !progress && (
                            <span className={'settings-list-status' + (selectable ? ' ready' : '')}>
                              {ready && isGemini
                                ? t('settings.harnessSettings.runtimeConnected')
                                : statusText}
                              {openCodeVersion && ' · ' + openCodeVersion}
                            </span>
                          )}
                        </div>
                      </div>
                      {job ? (
                        <RuntimeTransfer progress={job} />
                      ) : progress ? (
                        <HarnessSetupProgress progress={progress} />
                      ) : local && needsInstall ? (
                        <div className="rt-install">
                          {failed ? (
                            <div className="rt-failed" role="alert">
                              <strong>{reason}</strong>
                              <p>{recovery}</p>
                            </div>
                          ) : (
                            <p>
                              {incompatible || !localHarnesses?.canManage
                                ? description
                                : t(`settings.runtime.${kind}`)}
                            </p>
                          )}
                          <div className="rt-package">
                            <div>
                              <strong>
                                {harnessLabels[kind]} {plan?.version}
                              </strong>
                              {downloadSize && (
                                <span>
                                  {t('settings.install.estimate', { size: downloadSize })}
                                </span>
                              )}
                            </div>
                            {connectAction}
                          </div>
                          {plan?.privateNode && <small>{t('settings.install.includesNode')}</small>}
                        </div>
                      ) : (
                        kind !== 'codex' &&
                        !selectable &&
                        !useInstalledOpenCode && <p>{description}</p>
                      )}
                      {!job && !progress && !needsInstall && (
                        <div className="rt-primary">
                          {useInstalledOpenCode && <span>{t('settings.runtime.opencode')}</span>}
                          {useInstalledOpenCode
                            ? selectAction
                            : connectAction ||
                              (pendingDefault && !startableDefault ? (
                                <button
                                  className="channel-connect"
                                  disabled={retryingDefault || recovering}
                                  onClick={() => void retryDefaultConnection()}
                                >
                                  {t('settings.connections.retryConnection')}
                                </button>
                              ) : startableDefault && !selectable ? (
                                selectAction
                              ) : installCodex ? (
                                <button
                                  className="channel-connect"
                                  disabled={codexBusy || choosingCodex}
                                  onClick={() => void updateCodex()}
                                >
                                  {t('settings.version.downloadNow')}
                                </button>
                              ) : isPi && result && !ready ? (
                                <button className="channel-connect" onClick={onConfigureModel}>
                                  {t('settings.nav.models')}
                                </button>
                              ) : null)}
                        </div>
                      )}
                      {(profileErrors[kind] || (kind === 'codex' && codexHealthError)) && (
                        <FeedbackToast blocking>
                          {t('settings.harnessSettings.couldNotLoadConnectionStatus')}
                        </FeedbackToast>
                      )}
                      {configured.length > 1 && (
                        <ul>
                          {configured.map((profile) => (
                            <li key={profile.profileId}>
                              {profile.profileId}
                              {kind === 'opencode' &&
                                profile.capabilities?.version &&
                                ' · ' + profile.capabilities.version}{' '}
                              ·{' '}
                              {selectable && profile.availability === 'ready' ? (
                                profile.profileId === selection.currentProfileId ? (
                                  currentLabel
                                ) : (
                                  <button
                                    className="runtime-profile-action"
                                    disabled={reconnecting || selectionLocked}
                                    onClick={() => selectProfile(profile)}
                                  >
                                    {chooseLabel}
                                  </button>
                                )
                              ) : profile.availability === 'ready' ? (
                                statusText
                              ) : (
                                t('settings.harnessSettings.unavailable')
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      {kind === 'codex' && !localHarnesses?.canManage && isolation}
                      {kind === 'codex' && !job && !progress && localHarnesses?.canManage && (
                        <div className="grouped-settings cr-groups">
                          <Card className="settings-group cr-account-group">
                            {codexBridge &&
                              (hasWindowsCodex || settingsAvailable) &&
                              codex?.accountManageable &&
                              codex.cliAvailability === 'available' && (
                                <CodexAccount
                                  bridge={codexBridge}
                                  status={codex}
                                  busy={codexBusy || choosingCodex || selectionLocked}
                                  checking={readingCodex}
                                  refresh={recheckCodex}
                                  manualRestart={hasWindowsCodex && !codex.canApplyCodex}
                                />
                              )}
                            {codex?.browserAuthSupported &&
                              codex.cliAvailability === 'available' &&
                              !(
                                codexBridge &&
                                (hasWindowsCodex || settingsAvailable) &&
                                codex.accountManageable
                              ) && (
                                <CodexRemoteAccount
                                  status={codex}
                                  busy={codexBusy || selectionLocked}
                                  checking={readingCodex}
                                  refresh={() => {
                                    recheckCodex();
                                    onModelsChanged();
                                    onProfilesChanged?.();
                                  }}
                                />
                              )}
                            {catalog}
                            {hasWindowsCodex && !codex?.accountManageable && loggingIn && (
                              <Button
                                size="sm"
                                variant="secondary"
                                className="cr-windows-login"
                                onPress={() => {
                                  cancelledWindowsLogin.current = true;
                                  void windowsCodexBridge
                                    .postMessage({
                                      method: 'cancelCodexLogin',
                                      identity: desktopIdentity(),
                                    })
                                    .catch(() =>
                                      reportCodexError('settings.codex.windowsLoginFailed'),
                                    );
                                }}
                              >
                                {t('settings.codexAccount.cancel')}
                              </Button>
                            )}
                            {hasWindowsCodex &&
                              !codex?.accountManageable &&
                              !loggingIn &&
                              codex?.cliAvailability === 'available' && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  className="cr-windows-login"
                                  isDisabled={loggingIn || codexBusy || choosingCodex}
                                  onPress={async () => {
                                    setLoggingIn(true);
                                    cancelledWindowsLogin.current = false;
                                    setCodexUpdateError(undefined);
                                    try {
                                      await windowsCodexBridge.postMessage({
                                        method: 'loginCodex',
                                        identity: desktopIdentity(),
                                      });
                                    } catch {
                                      if (!cancelledWindowsLogin.current)
                                        reportCodexError('settings.codex.windowsLoginFailed');
                                    } finally {
                                      setLoggingIn(false);
                                      setCodexCheck((v) => v + 1);
                                    }
                                  }}
                                >
                                  {t('settings.codex.windowsLogin')}
                                </Button>
                              )}
                          </Card>
                          <Card
                            role="region"
                            aria-label={t('settings.codexAccount.cli')}
                            className="settings-group cr-section cr-release"
                          >
                            <div className="cr-row">
                              <div className="cr-copy">
                                <h3>{t('settings.runtime.cliVersion')}</h3>
                                <p>
                                  {(lastKnownVersion || codex?.devCodexRestartPending) &&
                                    t(
                                      lastKnownVersion
                                        ? 'settings.codex.lastKnownVersion'
                                        : codex?.devCodexRestartPending
                                          ? 'settings.codex.installedVersion'
                                          : 'settings.harnessSettings.currentVersion',
                                    )}{' '}
                                  {currentCodexVersion != null ? (
                                    <span>{currentCodexVersion}</span>
                                  ) : codex?.currentVersion === null ? (
                                    t(
                                      codex.pendingPath
                                        ? 'settings.codexAccount.pendingRestart'
                                        : 'settings.harnessSettings.notInstalled',
                                    )
                                  ) : codex === undefined ? (
                                    <LoadingLabel>
                                      {t('settings.harnessSettings.loading2')}
                                    </LoadingLabel>
                                  ) : (
                                    t('settings.harnessSettings.unavailable2')
                                  )}
                                  {codex?.recommendedVersion && <> · {codexReleaseLabel(codex)}</>}
                                </p>
                              </div>
                              <div className="cr-row-actions">
                                {canBrowseCodex && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    isDisabled={cliSelectionDisabled}
                                    onPress={() => void chooseCodex()}
                                  >
                                    {t('settings.onboarding.chooseCodexCliFile')}
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  isDisabled={readingCodex || codexBusy || choosingCodex}
                                  onPress={recheckCodex}
                                >
                                  {t(
                                    readingCodex
                                      ? 'settings.version.checkingUpdate'
                                      : 'settings.version.check',
                                  )}
                                </Button>
                                {codex &&
                                  !needsInstall &&
                                  (codex.canRepair || codex.canUpdate || codexBusy) && (
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      isDisabled={codexBusy || readingCodex || choosingCodex}
                                      onPress={() => void updateCodex()}
                                    >
                                      {codex.canRepair
                                        ? codexBusy
                                          ? t('settings.harnessSettings.installing')
                                          : codex.currentVersion === null
                                            ? t('settings.version.downloadNow')
                                            : t('settings.harnessSettings.repairOrReinstallCodex')
                                        : codexBusy
                                          ? t('settings.harnessSettings.updating')
                                          : t('settings.harnessSettings.updateNow')}
                                    </Button>
                                  )}
                              </div>
                            </div>
                            {codex?.devCodexRestartPending && (
                              <FeedbackToast>{t('settings.codex.devRestartPending')}</FeedbackToast>
                            )}
                            {codexWarning && !(codex?.canRepair && codex.helperFailures.length) && (
                              <FeedbackToast blocking>{codexWarning}</FeedbackToast>
                            )}
                            {codex?.canRepair && codex.helperFailures.length > 0 && (
                              <>
                                <FeedbackToast blocking>
                                  {t(
                                    'settings.harnessSettings.codexInstallationIsIncompleteRepair',
                                  )}
                                </FeedbackToast>
                                <Disclosure>
                                  <Disclosure.Heading>
                                    <Disclosure.Trigger className="cr-navigation">
                                      <span>{t('settings.harnessSettings.technicalDetails')}</span>
                                      <Disclosure.Indicator />
                                    </Disclosure.Trigger>
                                  </Disclosure.Heading>
                                  <Disclosure.Content>
                                    <Disclosure.Body>
                                      {t('settings.harnessSettings.componentsThatFailedToStart')}
                                      {codex.helperFailures.join('、')}
                                    </Disclosure.Body>
                                  </Disclosure.Content>
                                </Disclosure>
                              </>
                            )}
                            {codex?.restartRequired && (
                              <p role="status">
                                {codex.canApplyCodex
                                  ? t('settings.harnessSettings.hhWillSwitchCodexVersions')
                                  : t('settings.harnessSettings.hhWillSwitchCodexVersions2')}
                              </p>
                            )}
                            {codexBusy && (
                              <div className="codex-update-progress">
                                <p role="status">
                                  {t(codexUpdateLabel[codexProgress?.phase ?? 'checking'])}
                                </p>
                                {codexProgress?.phase === 'downloading' && (
                                  <ProgressBar
                                    size="sm"
                                    aria-label={t(
                                      'settings.harnessSettings.codexCliDownloadProgress',
                                    )}
                                    value={codexProgress.receivedBytes}
                                    maxValue={codexProgress.totalBytes}
                                  >
                                    <ProgressBar.Output />
                                    <ProgressBar.Track>
                                      <ProgressBar.Fill />
                                    </ProgressBar.Track>
                                  </ProgressBar>
                                )}
                              </div>
                            )}
                            {codex === null && (
                              <FeedbackToast tone="danger">
                                {t('settings.harnessSettings.couldNotCheckForUpdates2')}
                              </FeedbackToast>
                            )}
                            {codexUpdateError && (
                              <FeedbackToast
                                event={codexUpdateError}
                                tone="danger"
                                onDismiss={() =>
                                  setCodexUpdateError((current) =>
                                    current === codexUpdateError ? undefined : current,
                                  )
                                }
                              >
                                {t(codexUpdateError.message)}
                              </FeedbackToast>
                            )}
                          </Card>
                          {isolation && (
                            <Disclosure className="settings-group cr-advanced rt-isolation">
                              <Disclosure.Heading>
                                <Disclosure.Trigger className="cr-navigation">
                                  <span>{t('settings.runtime.isolation')}</span>
                                  <Disclosure.Indicator />
                                </Disclosure.Trigger>
                              </Disclosure.Heading>
                              <Disclosure.Content>
                                <Disclosure.Body>{isolation}</Disclosure.Body>
                              </Disclosure.Content>
                            </Disclosure>
                          )}
                          <Disclosure
                            className="settings-group cr-advanced"
                            isExpanded={advancedCodex}
                            onExpandedChange={setAdvancedCodex}
                          >
                            <Disclosure.Heading>
                              <Disclosure.Trigger className="cr-navigation">
                                <span>{t('settings.codexAccount.advanced')}</span>
                                <Disclosure.Indicator />
                              </Disclosure.Trigger>
                            </Disclosure.Heading>
                            <Disclosure.Content>
                              <Disclosure.Body>
                                <div className="cr-row cr-path">
                                  <div className="cr-copy">
                                    <span>{t('settings.codexAccount.cliPath')}</span>
                                    <CliCode>{codex?.runningPath || '—'}</CliCode>
                                  </div>
                                </div>
                                {codex?.pendingPath && (
                                  <div className="cr-row cr-path">
                                    <div className="cr-copy">
                                      <span>{t('settings.codexAccount.nextCliPath')}</span>
                                      <CliCode>{codex.pendingPath}</CliCode>
                                    </div>
                                  </div>
                                )}
                                {codex?.candidates && codex.candidates.length > 1 && (
                                  <Select
                                    fullWidth
                                    variant="secondary"
                                    className="cr-cli-picker"
                                    value={codex.pendingPath ?? codex.runningPath ?? null}
                                    onOpenChange={(open) => {
                                      if (open)
                                        setCliPortal(
                                          cliTrigger.current?.closest('dialog') ?? undefined,
                                        );
                                    }}
                                    isDisabled={cliSelectionDisabled}
                                    onChange={(path) => {
                                      if (typeof path === 'string') void chooseCodex(path);
                                    }}
                                  >
                                    <Label>{t('settings.onboarding.chooseCodexCli')}</Label>
                                    <Select.Trigger ref={cliTrigger}>
                                      <Select.Value />
                                      <Select.Indicator />
                                    </Select.Trigger>
                                    <Select.Popover
                                      className="cr-cli-options"
                                      placement="bottom start"
                                      isNonModal
                                      {...(cliPortal && {
                                        boundaryElement: cliPortal,
                                        UNSTABLE_portalContainer: cliPortal,
                                      })}
                                    >
                                      <ListBox>
                                        {codex.candidates.map((path) => (
                                          <ListBox.Item key={path} id={path} textValue={path}>
                                            {path}
                                            <ListBox.ItemIndicator />
                                          </ListBox.Item>
                                        ))}
                                      </ListBox>
                                    </Select.Popover>
                                  </Select>
                                )}
                              </Disclosure.Body>
                            </Disclosure.Content>
                          </Disclosure>
                        </div>
                      )}
                      {local &&
                        !job &&
                        !needsInstall &&
                        !useInstalledOpenCode &&
                        !selectable &&
                        !isDsh &&
                        !isPi &&
                        !isAntigravity &&
                        !isClaudeCode &&
                        !isWorkBuddy &&
                        !isKimi &&
                        !activity &&
                        !progress &&
                        !incompatible &&
                        !cliAvailabilityInHeader && (
                          <p>
                            {localHarnesses === undefined
                              ? t('settings.harnessSettings.lookingForAvailableCliTools')
                              : localHarnesses === null
                                ? t('settings.harnessSettings.couldNotDetectCliTools')
                                : localHarnesses[kind]
                                  ? t('settings.harnessSettings.foundAUsableCli')
                                  : t('settings.harnessSettings.installACompatibleCliThen')}
                          </p>
                        )}
                      {isClaudeCode &&
                        !job &&
                        !progress &&
                        installed &&
                        localHarnesses?.canManage &&
                        !localError && (
                          <>
                            <p>{t('settings.harnessSettings.claudeCodeSignIn')}</p>
                            <CliCode>
                              {localHarnesses.claudeCodeLoginCommand ?? 'claude auth login'}
                            </CliCode>
                          </>
                        )}
                      {isQwenCode && (
                        <HarnessSignInHint
                          visible={Boolean(
                            installed && localHarnesses?.canManage && !localError && !progress,
                          )}
                          message="settings.harnessSettings.qwenCodeSignIn"
                          command={localHarnesses?.qwenCodeSignInCommand}
                          fallback="qwen"
                        />
                      )}
                      {isTrae && (
                        <>
                          {localHarnesses?.traeLoginStatus === 'signed_in' &&
                          localHarnesses?.traeModelStatus === 'unavailable' ? (
                            <p>{t('settings.harnessSettings.traeNoCliAccess')}</p>
                          ) : (
                            <HarnessSignInHint
                              visible={Boolean(
                                installed &&
                                  localHarnesses?.canManage &&
                                  !localError &&
                                  !progress &&
                                  localHarnesses?.traeLoginStatus !== 'signed_in',
                              )}
                              message="settings.harnessSettings.traeSignIn"
                              command={localHarnesses?.traeSignInCommand}
                              fallback="traecli login"
                            />
                          )}
                        </>
                      )}
                      {(isGemini || isAntigravity) &&
                        (ready || localHarnesses?.[kind]) &&
                        !progress && (
                          <GeminiSetupCard
                            key={kind}
                            kind={kind}
                            revision={revision + geminiRevision}
                            canManage={localHarnesses?.canManage === true}
                            disabled={reconnecting || switching || result === undefined}
                            onRefreshed={() => {
                              void recheckCli(kind);
                              onModelsChanged();
                              onProfilesChanged?.();
                            }}
                          />
                        )}
                      {isWorkBuddy &&
                        localHarnesses?.canManage &&
                        installed &&
                        !job &&
                        !progress && (
                          <WorkBuddySetup
                            ready={ready}
                            disabled={reconnecting || switching || checking}
                            onRefreshed={() => {
                              void recheckCli('workbuddy');
                              onModelsChanged();
                              onProfilesChanged?.();
                            }}
                          />
                        )}
                      {isDsh && (ready || localHarnesses?.[kind]) && !progress && (
                        <DshSetupCard
                          kind={kind}
                          revision={revision + dshRevision}
                          disabled={reconnecting || switching || result === undefined}
                          onRefreshed={() => {
                            void recheckCli(kind);
                            onModelsChanged();
                            onProfilesChanged?.();
                          }}
                        />
                      )}
                      {isKimi &&
                        !job &&
                        !progress &&
                        !needsInstall &&
                        (ready || installed || configured.length > 0) && (
                          <KimiSetupCard
                            status={
                              profileErrors[kind] || result === null
                                ? 'error'
                                : checking
                                  ? 'checking'
                                  : ready
                                    ? 'ready'
                                    : configured.length
                                      ? 'unavailable'
                                      : 'disconnected'
                            }
                            unavailableKind={kimiUnavailableKind}
                            canManage={localHarnesses?.canManage === true}
                            loginCommand={localHarnesses?.kimiLoginCommand}
                            revision={revision}
                            disabled={reconnecting || switching || checking}
                            showBlockingToast
                            onRefreshed={() => {
                              void recheckCli('kimi');
                              onModelsChanged();
                              onProfilesChanged?.();
                            }}
                          />
                        )}
                      {kind === 'opencode' &&
                        acpVersion &&
                        localHarnesses?.canManage &&
                        !progress && <OpenCodeLogin revision={revision} />}
                      {local &&
                        !isDsh &&
                        !isAntigravity &&
                        !isClaudeCode &&
                        !isWorkBuddy &&
                        !isKimi &&
                        !ready &&
                        setupUnavailable && <p>{t('settings.harnessSettings.setupUnavailable')}</p>}
                      {local && localError && localHarnesses && (
                        <FeedbackToast blocking>
                          {t('settings.harnessSettings.couldNotDetectCliTools')}
                        </FeedbackToast>
                      )}
                      {isInstallableHarnessKind(kind) &&
                        activity &&
                        !activity.dismissed &&
                        !job &&
                        !progress && (
                          <FeedbackToast
                            event={activity}
                            tone={activity.state === 'error' ? 'danger' : 'default'}
                            onDismiss={() =>
                              setFeedback((current) =>
                                current[kind] === activity
                                  ? { ...current, [kind]: { ...activity, dismissed: true } }
                                  : current,
                              )
                            }
                          >
                            {t(activity.message, { runtime: harnessLabels[kind] })}
                          </FeedbackToast>
                        )}

                      {kind === 'pi' && !needsInstall && !progress && !job && (
                        <ModelSettingsPanel
                          actionsOnly
                          protocols={['responses', 'chat-completions']}
                          onChanged={onModelsChanged}
                        />
                      )}
                      {!job &&
                        !progress &&
                        (kind !== 'codex' || !localHarnesses?.canManage) &&
                        catalog && (
                          <div className="grouped-settings cr-groups">
                            <Card className="settings-group cr-account-group">{catalog}</Card>
                          </div>
                        )}
                    </div>
                  </div>
                </section>
              ),
            },
          ];
        })}
      />

      {!localHarnesses?.canManage && !codexBridge && (
        <p className="runtime-help">
          {t(
            platformName
              ? 'settings.harnessSettings.platformSetupUnavailable'
              : 'settings.harnessSettings.externalSetupUnavailable',
            { platform: platformName ?? '' },
          )}
        </p>
      )}
      {configError && (
        <FeedbackToast
          event={configError}
          tone="danger"
          onDismiss={() =>
            setConfigError((current) => (current === configError ? undefined : current))
          }
        >
          {t(configError.message)}
        </FeedbackToast>
      )}
    </section>
  );
}
