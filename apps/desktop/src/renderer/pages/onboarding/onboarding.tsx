import { WorkBuddySetup } from '../harnesses/workbuddy-setup.js';
import { CodexRemoteAccount } from '../harnesses/codex-remote-account.js';
import { remoteGateway } from '../../host/gateway-state.js';
import { warnOnboardingStyle } from '../settings/assistant-style.js';
import { Button } from '@heroui/react/button';
import { FeedbackToast } from '../../ui/result-toast.js';
import { prefetchOnboardingConnections } from '../connections/connections.js';
import { transitionSetup } from './setup-transition.js';
import { hasSetup } from '../../app/desktop-presentation.js';
import {
  desktopBridge,
  desktopCodexBridge,
  windowsCodexBridge,
} from '../../host/desktop-bridge.js';
import { localizeChannelPresentation } from '@hi-harness/plugin-sdk/browser';
import { desktopAgentName, desktopLanguage, t } from '../../i18n/locale.js';
import {
  useInstallations,
  cancelInstallation,
  setupHarness,
  setupLabel,
  useHarnessSetup,
} from '../harnesses/harness-setup-progress.js';
import { LoadingLabel, LoadingSpinner } from '../../ui/loading.js';
import { UiSearchField } from '../../ui/ui-search-field.js';
import { SetupRuntimeChoice } from './setup-runtime-choice.js';
import { modelKey } from '../models/model-catalog.js';
import { useRuntimeCatalogs } from '../models/use-runtime-catalogs.js';
import { RuntimeTransfer } from '../harnesses/install-progress.js';
import { active as isInstalling } from '../harnesses/install-tasks.js';
import { CodexAccountButtons } from '../harnesses/codex-account.js';
import { CliCode } from '../../ui/cli-code.js';
import {
  useCallback,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  runtimeKinds,
  isInstallableHarnessKind,
  type AccountSessionView,
  type ChatProfile,
  type InstallableHarnessKind,
  type RuntimeKind,
} from '@hi-harness/contracts';
import { LocalNameForm } from '../accounts/account-form.js';
import { changeIdentity, useAccountLoginOptions } from '../accounts/accounts.js';
import { accountRequest, desktopIdentity } from '../../host/account-client.js';
import { client, runtimeConnection, runtimeRecoveryRevision } from '../../host/chat-client.js';
import { KimiSetupCard } from '../harnesses/kimi-setup-card.js';
import { classifyKimiUnavailable } from '../harnesses/kimi-status.js';
import type { CodexCliProgress } from '../harnesses/harness-settings.js';
import { harnessLabels, runtimeDisplayOrder, runtimeSearch } from '../harnesses/runtime-labels.js';
import { useScreenView } from '../../host/analytics.js';
import { SetupPage, SetupPrimaryLabel, SetupProgress } from './setup-frame.js';
import { EnvironmentProgress } from './installed-setup.js';
import { Icon, type IconName } from '../../ui/components.js';
import { useLaunchContent } from '../../app/launch-content.js';
import { codexSetupState, onboardingKey, readOnboarding } from './onboarding-state.js';
import { useSetupScrollFade } from './setup-scroll-fade.js';
import './onboarding.css';
import { FirstLogin, FirstConnectors } from '../../app/desktop-presentation.js';

import { SetupAfterHarness } from './setup-after-harness.js';

const setupSteps = { welcome: 1, agent: 2, access: 3, models: 4 } as const;

async function onboardingCodexStatus(profileId?: string) {
  const status = await client.codexInstallation(true, profileId);
  return {
    remoteStatus: status,
    ...codexSetupState(status),
    canInstall: status.canRepair,
    detail: '',
    path: status.pendingPath ?? status.runningPath,
    version: status.currentVersion ?? '',
    accountManageable: status.accountManageable,
    ...(status.localAccountKey ? { localAccountKey: status.localAccountKey } : {}),
    usingLocalAccount: status.loginStatus === 'localChatgpt',
    preferLocalAccount: status.preferLocalAccount,
  };
}

type CodexStatuses = Map<string, Awaited<ReturnType<typeof onboardingCodexStatus>>>;
type AgentScan = {
  key: string;
  catalog: { kind: RuntimeKind; read: ReturnType<typeof client.profiles> }[];
  detection: ReturnType<typeof client.harnessInstallations>;
  defaultCodex: Promise<Awaited<ReturnType<typeof onboardingCodexStatus>> | undefined>;
  codex: Promise<CodexStatuses | undefined>;
  profiles: ChatProfile[];
  pendingKinds: RuntimeKind[];
  failedKinds: RuntimeKind[];
  installed?: Awaited<ReturnType<typeof client.harnessInstallations>>;
  codexResult?: CodexStatuses | undefined;
  detectionDone: boolean;
  codexDone: boolean;
};
// The selection catalog includes default profiles even when the CLI is missing.
// Probe these profiles directly so a working custom command also remains selectable.
function needsProfileProbe(kind: RuntimeKind) {
  return (
    kind === 'dsh' ||
    kind === 'claude-code' ||
    kind === 'gemini' ||
    kind === 'antigravity' ||
    kind === 'workbuddy' ||
    kind === 'qwen-code' ||
    kind === 'trae' ||
    kind === 'kimi'
  );
}

export function scanSelectionProfiles(
  readProfiles: typeof client.profiles = (...args) => client.profiles(...args),
): { kind: RuntimeKind; read: ReturnType<typeof client.profiles> }[] {
  const allProfiles = readProfiles(undefined, 'selection');
  return runtimeKinds.map((kind) => ({
    kind,
    read: needsProfileProbe(kind)
      ? readProfiles(kind).then((items) => items.filter((item) => item.kind === kind))
      : allProfiles.then(
          (items) => items.filter((item) => item.kind === kind),
          () =>
            readProfiles(kind, 'selection').then((items) =>
              items.filter((item) => item.kind === kind),
            ),
        ),
  }));
}

export function beginAgentScan(
  key: string,
  native: boolean,
  deps: {
    readProfiles?: typeof client.profiles;
    readInstallations?: typeof client.harnessInstallations;
    readCodexStatus?: typeof onboardingCodexStatus;
  } = {},
): AgentScan {
  const readProfiles = deps.readProfiles ?? ((...args) => client.profiles(...args));
  const readInstallations = deps.readInstallations ?? (() => client.harnessInstallations());
  const readCodexStatus = deps.readCodexStatus ?? onboardingCodexStatus;
  const catalog = scanSelectionProfiles(readProfiles);
  const detection = readInstallations();
  async function scanCodex(): Promise<CodexStatuses> {
    if (remoteGateway()) {
      const profiles = await catalog.find((item) => item.kind === 'codex')!.read;
      if (profiles.length) {
        const statuses: CodexStatuses = new Map();
        await Promise.all(
          profiles.map(async ({ profileId }) => {
            try {
              statuses.set(profileId, await readCodexStatus(profileId));
            } catch {
              /* A failed profile must not hide other working accounts. */
            }
          }),
        );
        if (!statuses.size) throw new Error('Codex status unavailable');
        return statuses;
      }
    }
    return new Map([['codex', await readCodexStatus()]]);
  }
  const codex = native
    ? scanCodex().catch(async (error) => {
        if (!(await detection).canManage) return undefined;
        throw error;
      })
    : Promise.resolve(undefined);
  const snapshot: AgentScan = {
    key,
    catalog,
    detection,
    defaultCodex: codex.then(
      (items) => items?.get('codex'),
      () => undefined,
    ),
    codex,
    profiles: [],
    pendingKinds: [...runtimeKinds],
    failedKinds: [],
    detectionDone: false,
    codexDone: !native,
  };
  for (const { kind, read } of catalog)
    void read
      .then(
        (items) => {
          snapshot.profiles.push(...items.filter((item) => item.kind === kind));
        },
        () => {
          snapshot.failedKinds.push(kind);
        },
      )
      .finally(() => {
        snapshot.pendingKinds = snapshot.pendingKinds.filter((item) => item !== kind);
      });
  void detection
    .then(
      (value) => {
        snapshot.installed = value;
      },
      () => {},
    )
    .finally(() => {
      snapshot.detectionDone = true;
    });
  void codex
    .then(
      (value) => {
        snapshot.codexResult = value;
      },
      () => {},
    )
    .finally(() => {
      snapshot.codexDone = true;
    });
  return snapshot;
}

export function OnboardingGate({
  session,
  onUpdated,
  children,
}: {
  session: AccountSessionView;
  onUpdated: (session: AccountSessionView) => void;
  children: ReactNode;
}) {
  const scan = useRef<AgentScan>(undefined);
  const [revision, setRevision] = useState(0);
  const key = onboardingKey(session);
  const [stage, setStage] = useState(() => readOnboarding(localStorage, key));
  useEffect(() => {
    if (!stage || !Object.hasOwn(setupSteps, stage)) return;
    void prefetchOnboardingConnections().pending.catch(() => {});
    scan.current ??= beginAgentScan(
      JSON.stringify([desktopIdentity(), 0, 0]),
      Boolean(desktopCodexBridge()),
    );
  }, [key, stage]);
  useLaunchContent(stage === 'welcome');
  useScreenView(stage && Object.hasOwn(setupSteps, stage) ? 'onboarding_' + stage : undefined);
  const [lastSelection, setLastSelection] = useState<string>();
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key) setStage(readOnboarding(localStorage, key));
    };
    window.addEventListener('storage', sync);
    setStage(readOnboarding(localStorage, key));
    return () => window.removeEventListener('storage', sync);
  }, [key]);
  const preferredKind = runtimeKinds.find((kind) => kind === localStorage.getItem(key + ':kind'));
  const profileKey = key + ':profile';
  const preferredProfile = localStorage.getItem(profileKey) ?? '';
  const [reviewLogin, setReviewLogin] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [modelsBusy, setModelsBusy] = useState(false);
  if (hasSetup(session.account.providerId) && (stage === 'agent' || stage === 'connectors')) {
    const name = desktopAgentName(session.agent);
    if (reviewLogin)
      return (
        <FirstLogin name={name}>
          <button className="hh-first-start" onClick={() => setReviewLogin(false)}>
            {t('first.continue')}
          </button>
        </FirstLogin>
      );
    return (
      <FirstConnectors
        name={name}
        back={() => setReviewLogin(true)}
        enter={() => {
          localStorage.setItem(key, 'opening');
          location.hash = '#chat';
          setStage('opening');
        }}
      />
    );
  }
  function advance(next: 'welcome' | 'agent' | 'access' | 'models' | 'guide') {
    if (next === 'guide') {
      void desktopBridge()
        ?.postMessage({ method: 'finishOnboarding' })
        .catch(() => {});
      localStorage.removeItem(key + ':kind');
    }
    if (next === 'guide') localStorage.removeItem(profileKey);
    localStorage.setItem(key, next);
    if (next === 'guide') transitionSetup(() => setStage(next), true);
    else transitionSetup(() => setStage(next), false, true);
  }
  function renderStage() {
    if (stage === 'welcome')
      return (
        <AccountStep
          session={session}
          onBusyChange={setAccountBusy}
          onEnter={(updated) => {
            onUpdated(updated);
            advance('agent');
          }}
        />
      );
    if (stage === 'access' || stage === 'models')
      return (
        <SetupAfterHarness
          session={session}
          stage={stage}
          advance={advance}
          preferredKind={preferredKind}
          codexStatus={scan.current?.defaultCodex}
          preferredProfile={preferredProfile}
          modelsBusy={modelsBusy}
          onModelBusyChange={setModelsBusy}
        />
      );
    if (stage !== 'agent') return children;
    return (
      <AgentSelection
        draftKey={key + ':model:'}
        scan={scan}
        revision={revision}
        recheck={() => setRevision((value) => value + 1)}
        onBack={(selection) => {
          setLastSelection(selection);
          advance('welcome');
        }}
        initialProfile={lastSelection || preferredProfile}
        initialKind={preferredKind}
        onEnter={(profileId, kind) => {
          setLastSelection(undefined);
          if (kind) localStorage.setItem(key + ':kind', kind);
          else localStorage.removeItem(key + ':kind');
          if (profileId) localStorage.setItem(profileKey, profileId);
          else localStorage.removeItem(profileKey);
          advance('access');
        }}
      />
    );
  }
  if (stage !== 'welcome' && stage !== 'agent' && stage !== 'access' && stage !== 'models')
    return children;
  return (
    <SetupPage
      agentName={desktopAgentName(session.agent)}
      step={setupSteps[stage]}
      busy={accountBusy || modelsBusy}
      className={
        stage === 'welcome'
          ? 'onboarding'
          : stage === 'agent'
            ? 'onboarding onboarding-agent-select'
            : 'onboarding onboarding-agent-select setup-followup'
      }
    >
      {renderStage()}
    </SetupPage>
  );
}

function AccountStep({
  session,
  onEnter,
  onBusyChange,
}: {
  session: AccountSessionView;
  onEnter(session: AccountSessionView): void;
  onBusyChange(busy: boolean): void;
}) {
  const { options, error } = useAccountLoginOptions();
  return (
    <section className="onboarding-panel setup-stage-panel" aria-label={t('setup.askName')}>
      <SetupProgress step={1} />
      <div className="setup-step-body">
        <LocalNameForm
          initialName={session.account.displayName}
          transferGuest={options?.transferGuest}
          emailError={error}
          submitEmail={
            options && !options.items.some(({ exclusive }) => exclusive)
              ? ({ action, input }) => changeIdentity(action, input)
              : undefined
          }
          onBusyChange={onBusyChange}
          submit={async (displayName, voice) => {
            const identity = desktopIdentity();
            const updated =
              displayName === session.account.displayName
                ? session
                : await accountRequest('updateProfile', { displayName });
            if (desktopIdentity() !== identity) throw new Error('identity_changed');
            if (voice) {
              void client.changeReplyStyle({ key: 'voice', value: voice }).catch(() => {
                if (desktopIdentity() === identity) warnOnboardingStyle();
              });
            }
            onEnter(updated);
          }}
        />
      </div>
    </section>
  );
}

const prewarmedCodexIdentities = new Set<string>();

export function maybePrewarmStep2Codex({
  hasBridge,
  identity,
  codex,
  codexAction,
  selectedProfileId,
  selectedProfileKind,
  hasReadyCodex,
  prewarmed = prewarmedCodexIdentities,
  startDefault = (retry) => client.startDesktopDefault(retry),
}: {
  hasBridge: boolean;
  identity: string | null | undefined;
  codex: { state: 'ready' | 'missing' | 'failed' | 'login'; signedIn?: boolean } | undefined;
  codexAction: string | undefined;
  selectedProfileId?: string | undefined;
  selectedProfileKind: RuntimeKind | undefined;
  hasReadyCodex: boolean;
  prewarmed?: Set<string>;
  startDefault?: (retry: boolean) => Promise<unknown>;
}): boolean {
  if (!hasBridge) return false;
  if (codex?.state !== 'ready' || codex.signedIn !== true) return false;
  if (codexAction) return false;
  const targetsCodex = selectedProfileKind
    ? selectedProfileKind === 'codex' && selectedProfileId === 'codex'
    : hasReadyCodex;
  if (!targetsCodex) return false;
  const key = identity ?? '';
  if (prewarmed.has(key)) return false;
  prewarmed.add(key);
  void startDefault(false).catch(() => {});
  return true;
}

function AgentSelection({
  draftKey,
  initialProfile,
  initialKind,
  scan,
  revision,
  recheck,
  onBack,
  onEnter,
}: {
  draftKey: string;
  initialProfile: string;
  initialKind: RuntimeKind | undefined;
  scan: React.RefObject<AgentScan | undefined>;
  revision: number;
  recheck(): void;
  onBack(selection: string): void;
  onEnter(profileId?: string, kind?: RuntimeKind): void;
}) {
  const bridge = useRef(desktopCodexBridge()).current;
  const list = useSetupScrollFade();
  const { reconnecting, terminal } = useSyncExternalStore(
    runtimeConnection.subscribe,
    runtimeConnection.getSnapshot,
  );
  const connectionRevision = runtimeRecoveryRevision();
  const [confirmedProfiles, setProfiles] = useState<ChatProfile[] | undefined>(
    scan.current?.profiles,
  );
  const profiles = confirmedProfiles ?? [];
  const [installed, setInstalled] = useState<
    Partial<Awaited<ReturnType<typeof client.harnessInstallations>>>
  >(scan.current?.installed ?? {});
  const [statuses, setStatuses] = useState(scan.current?.codexResult);
  const codex = statuses?.get('codex');
  const remoteProfiles =
    remoteGateway() && bridge ? profiles.filter((p) => p.kind === 'codex') : [];

  const [drawer, setDrawer] = useState<string>();
  const [more, setMore] = useState(false);
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [recheckingClaude, setRecheckingClaude] = useState(false);
  const [codexAction, setCodexAction] = useState<
    'install' | 'login' | 'choose' | 'local' | 'logout'
  >();
  const [codexError, setCodexError] = useState('');
  const codexActionPending = useRef(false);
  const recheckingLogin = useRef(false);
  const [codexProgress, setCodexProgress] = useState<CodexCliProgress | null>(null);
  useEffect(() => {
    const update = (event: Event) => {
      const progress = (event as CustomEvent<CodexCliProgress | null>).detail;
      if (codexActionPending.current && !progress) return;
      setCodexProgress(progress);
    };
    const eventName =
      bridge === windowsCodexBridge ? 'hh-windows-codex-progress' : 'hh-codex-cli-progress';
    window.addEventListener(eventName, update);
    return () => window.removeEventListener(eventName, update);
  }, [bridge]);
  const [unverified, setUnverified] = useState<RuntimeKind[]>(scan.current?.failedKinds ?? []);
  const [selection, setSelected] = useState(initialProfile);
  const [failedKinds, setFailedKinds] = useState<RuntimeKind[]>([]);
  const [pendingKinds, setPendingKinds] = useState<readonly RuntimeKind[]>(
    scan.current?.pendingKinds ?? runtimeKinds,
  );
  const catalogPending = pendingKinds.length > 0;
  const [detectionPending, setDetectionPending] = useState(
    !scan.current?.detectionDone && Boolean(bridge),
  );
  const [codexPending, setCodexPending] = useState(!scan.current?.codexDone && Boolean(bridge));
  const setup = useHarnessSetup();
  const tasks = useInstallations({
    enabled: !!installed.canManage && !reconnecting,
    connectionRevision,
    onSettled(kind) {
      if (!setup.active[kind] && !(kind === 'codex' && codexActionPending.current)) recheck();
    },
  });
  const busy = Object.keys(setup.active).length > 0 || Object.values(tasks).some(isInstalling);
  const actionPending = useRef(false);
  const [error, setError] = useState('');
  const loading = catalogPending || detectionPending || codexPending;
  function checkingKind(kind: RuntimeKind) {
    return (
      pendingKinds.includes(kind) ||
      (kind === 'codex' && codexPending) ||
      (kind !== 'codex' &&
        isInstallableHarnessKind(kind) &&
        installed[kind] === undefined &&
        detectionPending)
    );
  }
  useLaunchContent(!checkingKind('codex'));
  const ready = profiles.filter(
    (item) =>
      !checkingKind(item.kind) &&
      !item.recovering &&
      isInstallableHarnessKind(item.kind) &&
      !isInstalling(tasks[item.kind]) &&
      !setup.active[item.kind] &&
      (item.kind === 'codex' && bridge && (statuses || installed.canManage)
        ? statuses?.get(remoteGateway() ? item.profileId : 'codex')?.state === 'ready'
        : (needsProfileProbe(item.kind) ||
            (item.kind === 'opencode' && installed.unsupportedOpenCode) ||
            installed[item.kind] !== false) &&
          item.availability === 'ready'),
  );
  const identity = desktopIdentity();
  const hasDesktopBridge = Boolean(bridge);
  const { catalogs, ensureCatalog } = useRuntimeCatalogs(
    client,
    identity,
    setup.revision,
    revision,
    connectionRevision,
  );
  useEffect(() => {
    for (const item of ready) if (!catalogs.has(item.profileId)) void ensureCatalog(item.profileId);
  }, [ready, catalogs, ensureCatalog]);
  function runtimeModel(profile: ChatProfile) {
    const models = catalogs
      .get(profile.profileId)
      ?.items.filter((model) => model.available !== false);
    if (!models?.length) return;
    const draft = localStorage.getItem(draftKey + encodeURIComponent(profile.profileId));
    return (
      models.find((model) => modelKey(model) === draft) ??
      models.find((model) => model.isDefault) ??
      models[0]
    );
  }
  // Only pick a default once. Opening a drawer or installing a CLI must not change it.
  // Resolve a legacy kind once. An explicit profile must never switch accounts on logout.
  const firstReady = initialKind
    ? ready.find((item) => item.kind === initialKind)?.profileId
    : runtimeDisplayOrder.map((kind) => ready.find((item) => item.kind === kind)).find(Boolean)
        ?.profileId;
  useEffect(() => {
    if (!loading && !selection && firstReady) setSelected(firstReady);
  }, [firstReady, selection, loading]);
  const selectedProfile = ready.find((item) => item.profileId === selection);
  const selected = selectedProfile?.profileId ?? '';
  const selectedProfileId = selectedProfile?.profileId;
  const selectedProfileKind = selectedProfile?.kind;
  const hasReadyCodex = ready.some((item) => item.kind === 'codex' && item.profileId === 'codex');
  useEffect(() => {
    maybePrewarmStep2Codex({
      hasBridge: hasDesktopBridge,
      identity,
      codex,
      codexAction,
      selectedProfileId,
      selectedProfileKind,
      hasReadyCodex,
    });
  }, [
    hasDesktopBridge,
    identity,
    codex,
    codexAction,
    selectedProfileId,
    selectedProfileKind,
    hasReadyCodex,
  ]);
  function goBack() {
    if (busy || codexAction) return;
    onBack(selected || selection);
  }

  useEffect(() => {
    let active = true;
    const identity = desktopIdentity();
    const current = () => active && desktopIdentity() === identity;
    // Connection recovery is not a request to discard completed environment scans.
    const key = JSON.stringify([identity, revision, setup.revision]);
    if (scan.current?.key !== key) scan.current = beginAgentScan(key, Boolean(bridge));
    const snapshot = scan.current;
    setPendingKinds(snapshot.pendingKinds);
    setFailedKinds(snapshot.failedKinds);
    setDetectionPending(!snapshot.detectionDone);
    setCodexPending(!snapshot.codexDone);
    setUnverified([]);
    if (snapshot.installed) setInstalled(snapshot.installed);
    setStatuses(snapshot.codexResult);
    setProfiles(snapshot.profiles);
    void Promise.all(
      snapshot.catalog.map(async ({ kind, read }) => {
        try {
          const items = await read;
          if (current())
            setProfiles((previous) => [
              ...(previous ?? []).filter((p) => p.kind !== kind),
              ...items.filter((p) => p.kind === kind),
            ]);
        } catch {
          if (current()) {
            setFailedKinds((previous) => [...previous, kind]);
            setProfiles((previous) => previous?.filter((p) => p.kind !== kind));
          }
        } finally {
          if (current()) setPendingKinds((previous) => previous.filter((item) => item !== kind));
        }
      }),
    );

    {
      const detection = snapshot.detection;
      void (async () => {
        try {
          const detected = await detection;
          if (current()) setInstalled(detected);
        } catch {
          if (!current()) return;
          setUnverified((previous) => [...previous, ...runtimeDisplayOrder]);
        } finally {
          if (current()) setDetectionPending(false);
        }
      })();
      if (bridge)
        void (async () => {
          try {
            const status = await snapshot.codex;
            if (current()) setStatuses(status);
          } catch {
            if (!current()) return;
            setUnverified((previous) => [...previous, 'codex']);
          } finally {
            if (current()) setCodexPending(false);
          }
        })();
    }
    return () => {
      active = false;
    };
  }, [revision, bridge, setup.revision]);
  useEffect(() => {
    setError('');
    setCodexError('');
  }, [connectionRevision]);
  const refreshCodex = useCallback(async () => {
    if (!bridge || !installed.canManage) return;
    const identity = desktopIdentity();
    scan.current = undefined;
    if (remoteGateway()) return recheck();
    const status = await onboardingCodexStatus();
    if (desktopIdentity() !== identity) return;
    setStatuses(new Map([['codex', status]]));
    if (status.state === 'ready' || status.state === 'login') {
      const items = await client.profiles('codex', 'selection');
      if (desktopIdentity() === identity) {
        setFailedKinds((previous) => previous.filter((kind) => kind !== 'codex'));
        setProfiles((previous) => [
          ...(previous ?? []).filter((item) => item.kind !== 'codex'),
          ...items,
        ]);
      }
    }
  }, [bridge, installed.canManage, recheck]);

  useEffect(() => {
    const refreshApplied = () => {
      if (!codexActionPending.current) void refreshCodex().catch(() => {});
    };
    window.addEventListener('hh-codex-cli-applied', refreshApplied);
    return () => {
      window.removeEventListener('hh-codex-cli-applied', refreshApplied);
    };
  }, [refreshCodex]);

  async function connect(kind: RuntimeKind) {
    if (actionPending.current || !isInstallableHarnessKind(kind)) return;
    actionPending.current = true;
    const wasInstalled = !!installed[kind];
    setError('');
    try {
      await setupHarness(kind, wasInstalled);
      if (desktopIdentity() !== identity) return;
      setMore(false);
      setQuery('');
      if ((kind === 'claude-code' || kind === 'workbuddy' || kind === 'kimi') && !wasInstalled) {
        setDrawer(kind);
        setInstalled((current) => {
          if (current[kind] !== false) return current;
          const next = { ...current };
          delete next[kind];
          return next;
        });
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'harness_install_cancelled') return;
      setError(
        t(
          error instanceof Error && error.message === 'harness_install_failed'
            ? 'settings.harnessSettings.installFailed'
            : 'settings.onboarding.setupIsUnconfirmedCheckThe',
        ),
      );
    } finally {
      actionPending.current = false;
    }
  }
  const windowsCliLogin =
    !remoteGateway() && bridge === windowsCodexBridge && codex?.accountManageable === false;
  async function configureCodex(action: 'install' | 'login' | 'local' | 'logout', key?: string) {
    if (!bridge || !installed.canManage || codexActionPending.current || codexPending) return;
    codexActionPending.current = true;
    setCodexAction(action);
    setCodexProgress(null);
    setCodexError('');
    try {
      if (action === 'install') {
        await setupHarness('codex', false);
        setMore(false);
        setQuery('');
        setDrawer('codex');
      } else if (action === 'login' && windowsCliLogin) {
        await bridge.postMessage({ method: 'loginCodex', identity: desktopIdentity() });
      } else {
        await bridge.postMessage({
          method: 'changeCodexAccount',
          mode: action === 'login' ? 'browser' : action,
          ...(action === 'local' ? { key } : {}),
          waitForActivation: true,
          identity: desktopIdentity(),
        });
      }
      await refreshCodex();
    } catch (error) {
      if (action === 'login' && recheckingLogin.current) return;
      if (error instanceof Error && error.message === 'harness_install_cancelled') return;
      setCodexError(
        t(
          action === 'login'
            ? 'settings.onboarding.codexSignInFailed'
            : action === 'local' || action === 'logout'
              ? 'settings.codexAccount.failed'
              : 'settings.harnessSettings.couldNotRepairCodexCheck',
        ),
      );
    } finally {
      if (recheckingLogin.current) {
        recheckingLogin.current = false;
        recheck();
      }
      codexActionPending.current = false;
      setCodexAction(undefined);
      setCodexProgress(null);
    }
  }
  async function checkAgain() {
    if (codexAction !== 'login') {
      recheck();
      return;
    }
    if (recheckingLogin.current) return;
    recheckingLogin.current = true;
    try {
      await bridge!.postMessage({ method: 'cancelCodexLogin', identity: desktopIdentity() });
      // The original sign-in settles after the native process exits, then refreshes status.
    } catch {
      recheckingLogin.current = false;
      setCodexError(t('settings.onboarding.setupIsUnconfirmedCheckThe'));
    }
  }
  async function recheckClaudeCode() {
    if (
      reconnecting ||
      busy ||
      loading ||
      recheckingClaude ||
      (!!codexAction && codexAction !== 'login')
    )
      return;
    const currentIdentity = desktopIdentity();
    setRecheckingClaude(true);
    try {
      await client.harnessInstallation('claude-code');
    } catch {
      // Continue into the standard onboarding recheck so failures surface through the scan.
    } finally {
      setRecheckingClaude(false);
    }
    if (desktopIdentity() === currentIdentity) recheck();
  }

  const rows = runtimeDisplayOrder.flatMap((kind) =>
    kind === 'codex' && remoteProfiles.length
      ? remoteProfiles.map((profile) => buildRow(kind, profile))
      : [buildRow(kind)],
  );
  function buildRow(kind: InstallableHarnessKind, profile?: ChatProfile) {
    const codex = statuses?.get(profile?.profileId ?? 'codex');
    const entries = profile
      ? ready.filter((item) => item === profile)
      : ready.filter((item) => item.kind === kind);
    const managed = isInstallableHarnessKind(kind);
    const task = managed ? tasks[kind] : undefined;
    const transfer = isInstalling(task) ? task : undefined;
    const progress = managed ? setup.active[kind] : undefined;
    const pending = !!progress || !!transfer || (kind === 'codex' && codexAction === 'install');
    const checking = checkingKind(kind);
    const nativeCodex = kind === 'codex' && !!bridge && (!!statuses || !!installed.canManage);
    const failed =
      failedKinds.includes(kind) ||
      (managed && unverified.includes(kind) && installed[kind] === undefined);
    const recovering = profile
      ? !!profile.recovering
      : profiles.some((item) => item.kind === kind && item.recovering);
    const missing =
      !entries.length &&
      !pending &&
      !recovering &&
      !checking &&
      !failed &&
      managed &&
      installed.canManage === true &&
      (nativeCodex ? codex?.state === 'missing' && codex.canInstall : installed[kind] === false);
    return {
      kind,
      entries,
      profile,
      transfer,
      progress,
      pending,
      checking,
      nativeCodex,
      failed,
      recovering,
      missing,
    };
  }
  const missing = rows.filter((item) => item.missing);
  const detected = rows.filter((item) => !item.missing);
  const { term, matches: matchesRuntime } = runtimeSearch(query);
  function matches({ kind, entries, profile }: (typeof rows)[number]) {
    return (
      !term ||
      matchesRuntime(
        kind,
        (profile ? [profile] : entries).flatMap((item) => [
          item.profileId,
          runtimeModel(item)?.name,
        ]),
      )
    );
  }
  const visible = detected.filter(matches);
  const others = term || more || !detected.length ? missing.filter(matches) : [];
  const title = t('settings.onboarding.chooseMainRuntime');
  const label = t('settings.onboarding.searchRuntimes');
  const blocked = reconnecting || busy || !!codexAction;
  const canRescan = !reconnecting && !busy && !loading && (!codexAction || codexAction === 'login');
  useLayoutEffect(() => {
    if (drawer)
      list.current?.querySelector('[data-open=true]')?.scrollIntoView({ block: 'nearest' });
  }, [drawer, loading]);
  useLayoutEffect(() => {
    if (query && list.current) list.current.scrollTop = 0;
    if (!more && !query)
      list.current?.querySelector('[data-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [more, query]);
  function collapse() {
    setQuery('');
    setMore(false);
    setDrawer(undefined);
    requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }));
  }
  function choose(profileId: string) {
    setSelected(profileId);
    setDrawer(undefined);
    setMore(false);
    setQuery('');
  }

  function renderRow({
    kind,
    entries,
    profile,
    transfer,
    progress,
    pending,
    checking,
    nativeCodex,
    failed,
    recovering,
    missing,
  }: (typeof rows)[number]) {
    const incompatible =
      kind === 'opencode' && installed[kind] === false ? installed.unsupportedOpenCode : undefined;
    const canConnect = (kind === 'openclaw' || kind === 'opencode') && installed[kind] === true;

    const kimiUnavailableKind =
      kind === 'kimi'
        ? classifyKimiUnavailable(
            profiles.find((entry) => entry.kind === kind && entry.unavailableReason)
              ?.unavailableReason,
          )
        : undefined;

    const estimate = isInstallableHarnessKind(kind)
      ? installed.installPlans?.[kind]?.estimatedBytes
      : undefined;
    return (entries.length ? entries : [undefined]).map((item, index) => {
      const profileId = profile?.profileId;
      const codex = statuses?.get(profileId ?? 'codex');

      const drawerKey = profileId && remoteProfiles.length > 1 ? 'codex:' + profileId : kind;
      const repair = nativeCodex && codex?.state === 'failed' && codex.canInstall;
      const signIn = nativeCodex && codex?.state === 'login';
      const model = item && runtimeModel(item);
      const configurable =
        index === 0 &&
        !missing &&
        !repair &&
        ((kind === 'kimi' && !item && installed[kind] !== false) ||
          (nativeCodex && !!codex && codex.state !== 'missing') ||
          ((kind === 'claude-code' || kind === 'workbuddy') &&
            installed[kind] === true &&
            !!installed.canManage));
      const expanded = configurable && drawer === drawerKey && !checking && !pending;
      function statusText() {
        if (progress) return setupLabel(progress);
        if (checking) return t('settings.onboarding.checking');
        if (item)
          return model?.groupLabel || model?.name || t('settings.harnessSettings.available');
        if (failed || (profile && !codex)) return t('settings.harnessSettings.unavailable');
        if (recovering) return t('desktop.chat.reconnecting');
        if (incompatible)
          return t('settings.harnessSettings.opencodeVersionUnsupported', {
            version: incompatible.version,
          });
        if (kimiUnavailableKind === 'auth') return t('settings.onboarding.needsSignIn');
        if (signIn) return t('settings.codexAccount.signedOut');
        if (kind === 'trae' && installed.traeLoginStatus === 'signed_out')
          return t('settings.codexAccount.signedOut');
        if (
          kind === 'trae' &&
          installed.traeLoginStatus === 'signed_in' &&
          installed.traeModelStatus === 'unavailable'
        )
          return t('settings.harnessSettings.traeNoCliAccess');
        if (missing && estimate) return Math.round(estimate / 1e6) + ' MB';
        if (missing || (isInstallableHarnessKind(kind) && installed[kind] === false))
          return t('settings.onboarding.notInstalled');
        return canConnect
          ? t('settings.harnessSettings.disconnected')
          : t('settings.onboarding.needsConfiguration');
      }
      function actionText() {
        if (expanded) return t('cap.less');
        if (missing)
          return incompatible
            ? t('settings.harnessSettings.installVersion', { version: incompatible.managedVersion })
            : t('settings.harnessSettings.installCli');
        if (repair) return t('settings.harnessSettings.repairOrReinstallCodex');
        if (signIn) return t('settings.accountForm.signIn');
        if (configurable) return t('settings.onboarding.configure');
        if (!item && canConnect) return t('settings.harnessSettings.connect');
      }
      const button = actionText();
      function action() {
        if (missing || repair) {
          setDrawer(undefined);
          if (!term) setMore(true);
          if (nativeCodex) void configureCodex('install');
          else void connect(kind);
        } else if (signIn && windowsCliLogin) {
          void configureCodex('login');
        } else if (
          configurable &&
          (kind === 'kimi' || kind === 'claude-code' || kind === 'codex' || kind === 'workbuddy')
        ) {
          setDrawer(expanded ? undefined : drawerKey);
        } else if (canConnect) void connect(kind);
      }
      const attemptId = transfer?.attemptId;
      return (
        <SetupRuntimeChoice
          key={profileId ?? item?.profileId ?? kind}
          kind={kind}
          profileId={item?.profileId}
          profileLabel={
            profileId
              ? remoteProfiles.length > 1
                ? profileId
                : undefined
              : entries.length > 1
                ? item?.profileId
                : undefined
          }
          checked={!!item && selected === item.profileId}
          disabled={reconnecting || !!codexAction}
          missing={missing}
          pending={checking || pending || recovering}
          status={statusText()}
          progress={transfer && <RuntimeTransfer progress={transfer} mini showSpeed />}
          onSelect={choose}
          action={
            isInstallableHarnessKind(kind) && transfer?.cancellable && attemptId ? (
              <Button
                className="gd-action"
                size="sm"
                variant="ghost"
                isDisabled={!!transfer.cancelling}
                onPress={() =>
                  void cancelInstallation(kind, attemptId).catch(() =>
                    setError(t('settings.install.cancelFailed')),
                  )
                }
              >
                {t('settings.install.cancel')}
              </Button>
            ) : !pending && !checking && !recovering && !failed && button ? (
              <Button
                className="gd-action"
                variant="ghost"
                size="sm"
                aria-label={button + ' ' + harnessLabels[kind]}
                {...(configurable ? { 'aria-expanded': expanded } : {})}
                isDisabled={blocked}
                onPress={action}
              >
                {button}
                {item && <Icon name="chevron" />}
              </Button>
            ) : null
          }
        >
          {expanded && (
            <div className="gd-tools">
              {kind === 'kimi' ? (
                <KimiSetupCard
                  compact
                  status={
                    failed
                      ? 'error'
                      : profiles.some((entry) => entry.kind === kind)
                        ? 'unavailable'
                        : 'disconnected'
                  }
                  unavailableKind={kimiUnavailableKind}
                  canManage={installed.canManage === true}
                  loginCommand={installed.kimiLoginCommand}
                  disabled={blocked}
                  onRefreshed={recheck}
                />
              ) : kind === 'codex' && codex ? (
                <>
                  {codex.path && (
                    <div className="gd-cli">
                      <span>{t('settings.codexAccount.cliPath')}</span>
                      <CliCode inline>{codex.path}</CliCode>
                      {codex.version && <CliCode inline>{codex.version}</CliCode>}
                    </div>
                  )}
                  {remoteGateway() ? (
                    !installed.canManage ? (
                      <p>
                        {t(loading ? 'settings.gateways.loading' : 'settings.gateways.restricted')}
                      </p>
                    ) : codex.remoteStatus?.browserAuthSupported ? (
                      <CodexRemoteAccount
                        profileId={profileId}
                        status={codex.remoteStatus}
                        busy={blocked}
                        checking={loading}
                        refresh={recheck}
                      />
                    ) : (
                      <p>{t('settings.gateways.networkHint')}</p>
                    )
                  ) : codexAction === 'login' ? (
                    <div role="status" className="gd-wait">
                      <LoadingSpinner />
                      {t('settings.codexAccount.waitBrowser')}
                      <Button variant="ghost" size="sm" onPress={() => void checkAgain()}>
                        {t('settings.codexAccount.cancel')}
                      </Button>
                    </div>
                  ) : (
                    (codex.signedIn || signIn) &&
                    !windowsCliLogin && (
                      <CodexAccountButtons
                        local={codex.usingLocalAccount === true}
                        signedIn={codex.signedIn === true}
                        localKey={codex.localAccountKey}
                        disabled={blocked}
                        onLocal={(key) => void configureCodex('local', key)}
                        onBrowser={() => void configureCodex('login')}
                        onLogout={() => void configureCodex('logout')}
                      />
                    )
                  )}
                  {codexAction === 'local' && (
                    <p role="status">{t('settings.codexAccount.usingLocal')}</p>
                  )}
                  {codex.state === 'failed' && codex.detail && <p>{codex.detail}</p>}
                </>
              ) : kind === 'workbuddy' ? (
                <WorkBuddySetup disabled={blocked} ready={!!item} onRefreshed={recheck} />
              ) : (
                <>
                  <p>{t('settings.harnessSettings.claudeCodeSignIn')}</p>
                  <div className="gd-cli">
                    <CliCode>{installed.claudeCodeLoginCommand ?? 'claude auth login'}</CliCode>
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={!canRescan || recheckingClaude}
                      onPress={() => void recheckClaudeCode()}
                    >
                      {recheckingClaude ? (
                        <LoadingLabel>{t('settings.onboarding.checking')}</LoadingLabel>
                      ) : (
                        t('settings.onboarding.checkAgain')
                      )}
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </SetupRuntimeChoice>
      );
    });
  }
  return (
    <section
      className="onboarding-panel setup-stage-panel gd-panel"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || codexAction) return;
        if (e.key === 'Escape') {
          if (drawer) setDrawer(undefined);
          else if (query) setQuery('');
          else if (more) collapse();
        }
        if (
          (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key === 'k')) &&
          e.target !== input.current
        ) {
          e.preventDefault();
          setDrawer(undefined);
          input.current?.focus();
          input.current?.select();
        }
      }}
    >
      <SetupProgress step={2} back={goBack} />
      <div className="setup-step-body">
        <div className="auth-title gd-title setup-enter-0">
          <h2>{title}</h2>
          <Button
            size="sm"
            variant="ghost"
            className="gd-rescan"
            isDisabled={!terminal && !canRescan}
            onPress={() => (terminal ? runtimeConnection.reconnect() : void checkAgain())}
          >
            {!terminal && (loading || reconnecting) ? <LoadingSpinner /> : <Icon name="refresh" />}
            {terminal
              ? t('desktop.chat.reconnect')
              : reconnecting
                ? t('desktop.chat.reconnecting')
                : loading
                  ? t('settings.onboarding.checking')
                  : t('settings.onboarding.checkAgain')}
          </Button>
        </div>
        <div className="gd-find">
          <UiSearchField
            ref={input}
            ariaLabel={label}
            placeholder={label}
            value={query}
            isDisabled={!!codexAction && codexAction !== 'install'}
            onChange={(value) => {
              setQuery(value);
              setDrawer(undefined);
            }}
          />
        </div>
        <div className="gd-list harness-pick-list" ref={list} role="radiogroup" aria-label={title}>
          {term && visible.length > 0 && <h3 className="gd-more">{t('settings.runtime.added')}</h3>}
          {visible.map(renderRow)}
          {!term && detected.length > 0 && missing.length > 0 && (
            <button
              type="button"
              className="gd-more"
              ref={toggle}
              disabled={!!codexAction && codexAction !== 'install'}
              aria-expanded={more}
              onClick={() => (more ? collapse() : setMore(true))}
            >
              <span>{t('settings.onboarding.addRuntime')}</span>
              <span className="gd-count">
                {t('settings.onboarding.installableCount', { count: missing.length })}
              </span>
              <Icon name="chevron" />
            </button>
          )}
          {term && others.length > 0 && (
            <h3 className="gd-more">{t('settings.onboarding.addRuntime')}</h3>
          )}
          {others.map(renderRow)}
          {!visible.length && !others.length && (
            <div className="gd-none" role="status">
              <Icon name="search" />
              <strong>{t('settings.onboarding.noMatchingRuntimes')}</strong>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  input.current?.focus();
                }}
              >
                {t('desktop.search.clear')}
              </button>
            </div>
          )}
        </div>
        {codexAction === 'install' && codexProgress && !tasks.codex && (
          <EnvironmentProgress progress={codexProgress} />
        )}
        {codexError && <FeedbackToast tone="danger">{codexError}</FeedbackToast>}
        {!reconnecting && unverified.length > 0 && (
          <FeedbackToast blocking>{t('settings.onboarding.someLocalAgentsCouldNot')}</FeedbackToast>
        )}
        {!reconnecting && (error || (!loading && failedKinds.length === runtimeKinds.length)) && (
          <FeedbackToast tone="danger">
            {error || t('settings.onboarding.couldNotVerifyAgentStatus')}
          </FeedbackToast>
        )}
        <footer className="setup-nav-actions">
          <Button
            type="button"
            variant="ghost"
            className="account-link setup-back-action"
            isDisabled={!!busy || Boolean(codexAction)}
            onPress={goBack}
          >
            {t('setup.back')}
          </Button>
          <Button
            type="button"
            variant="primary"
            className="pill primary auth-submit"
            isDisabled={blocked || !selected}
            onPress={() => onEnter(selected, selectedProfileKind)}
          >
            <SetupPrimaryLabel>{t('settings.accountForm.next')}</SetupPrimaryLabel>
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="account-link"
            isDisabled={blocked}
            onPress={() => onEnter()}
          >
            {t('setup.skip')}
          </Button>
        </footer>
      </div>
    </section>
  );
}

function WelcomeAction({
  title,
  description,
  icon,
  done = false,
  onClick,
}: {
  title: string;
  description: string;
  icon: IconName;
  done?: boolean;
  onClick(): void;
}) {
  return (
    <li>
      <button type="button" className="welcome-action" onClick={onClick}>
        <Icon name={icon} />
        <span className="welcome-action-copy">
          <strong>{title}</strong>
          <span>{description}</span>
        </span>
        <span className="welcome-action-indicator" data-done={done}>
          <Icon name={done ? 'check' : 'chevron'} />
        </span>
      </button>
    </li>
  );
}

export function OnboardingCard({
  session,
  active,
  hasGoal,
  onNavigate,
  onCompose,
  onGoal,
  onDismiss,
}: {
  session: AccountSessionView;
  active: boolean;
  hasGoal: boolean;
  onNavigate(page: string): void;
  onCompose(text: string): void;
  onGoal(): void;
  onDismiss(): void;
}) {
  const key = onboardingKey(session);
  const [connections, setConnections] = useState<Awaited<ReturnType<typeof client.connections>>>(
    [],
  );
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active) return;
    let current = true;
    void client.connections().then(
      (items) => {
        if (current) {
          setConnections(items.filter((item) => item.state === 'connected'));
          setError('');
        }
      },
      () => {
        if (current) {
          setConnections([]);
          setError(t('settings.onboarding.couldNotReadConnectionStatus'));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [active, key]);
  const language = desktopLanguage();
  const connectedApps = [
    ...new Set(
      connections.map((item) => localizeChannelPresentation(item.presentation, language).name),
    ),
  ];
  return (
    <section className="onboarding-card" aria-label={t('settings.onboarding.getStarted')}>
      <p className="bubble assistant onboarding-intro">
        {t('settings.onboarding.welcomeGreeting', { name: desktopAgentName(session.agent) })}
      </p>
      <div className="welcome-choices">
        <div className="welcome-choices-heading">
          <strong>{t('settings.onboarding.startQuestion')}</strong>
          <button
            type="button"
            className="welcome-dismiss"
            onClick={onDismiss}
            aria-label={t('settings.onboarding.dismiss')}
            data-ui-tooltip={t('settings.onboarding.dismiss')}
          >
            <Icon name="close" />
          </button>
        </div>
        <ul>
          <WelcomeAction
            title={t(
              connectedApps.length
                ? 'settings.onboarding.viewConnections'
                : 'settings.onboarding.connectSource',
            )}
            description={
              error ||
              (connectedApps.length
                ? t('settings.onboarding.connectedApps', {
                    names: new Intl.ListFormat(language).format(connectedApps),
                  })
                : t('settings.onboarding.connectWorkSources'))
            }
            done={connectedApps.length > 0}
            icon="plug-connection"
            onClick={() => onNavigate('connections')}
          />
          <WelcomeAction
            title={t('settings.onboarding.writeUpdate')}
            description={t('settings.onboarding.shareYourPrioritiesUpcomingPlans')}
            icon="chat"
            onClick={() => onCompose(t('settings.onboarding.updateDraft'))}
          />
          <WelcomeAction
            title={t(hasGoal ? 'settings.onboarding.viewGoals' : 'settings.onboarding.seeIdeas')}
            description={t(
              hasGoal
                ? 'settings.onboarding.goalCreated'
                : 'settings.onboarding.pickSomethingToFollowOver',
            )}
            icon="goals"
            done={hasGoal}
            onClick={onGoal}
          />
        </ul>
      </div>
    </section>
  );
}
