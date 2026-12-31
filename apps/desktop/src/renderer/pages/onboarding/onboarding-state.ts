import {
  dataScopeKey,
  type AccountSessionView,
  type ChannelApplication,
  type CodexInstallationStatus,
} from '@hi-harness/contracts';

export function onboardingApplications<T extends Pick<ChannelApplication, 'pluginId'>>(
  applications: readonly T[],
  notificationPluginId?: string,
) {
  const messaging = applications.filter((app) => ['dingtalk', 'feishu'].includes(app.pluginId));
  return notificationPluginId
    ? [...applications.filter((app) => app.pluginId === notificationPluginId), ...messaging]
    : messaging;
}

export type OnboardingStage =
  | 'welcome'
  | 'agent'
  | 'access'
  | 'models'
  | 'connectors'
  | 'opening'
  | 'guide'
  | 'dismissed';
// UI progress only. Connection, runtime and Goal results are read from their own services.
export function onboardingKey(session: AccountSessionView): string {
  return (
    'hh-onboarding:' +
    dataScopeKey({
      tenantId: session.account.tenantId,
      accountId: session.account.accountId,
      agentId: session.agent.agentId,
    })
  );
}
export function readOnboarding(
  storage: Pick<Storage, 'getItem'>,
  key: string,
): OnboardingStage | undefined {
  const value = storage.getItem(key);
  if (value === 'account') return 'welcome';
  return value === 'welcome' ||
    value === 'agent' ||
    value === 'access' ||
    value === 'models' ||
    value === 'connectors' ||
    value === 'opening' ||
    value === 'guide' ||
    value === 'dismissed'
    ? value
    : undefined;
}

export function codexSetupState(
  status: Pick<CodexInstallationStatus, 'cliAvailability' | 'requiresLocalLogin' | 'loginStatus'>,
) {
  const signedIn = !['unknown', 'signedOut'].includes(status.loginStatus);
  if (status.cliAvailability === 'unavailable') return { state: 'missing', signedIn } as const;
  if (status.cliAvailability === 'unknown') return { state: 'failed', signedIn } as const;
  return { state: signedIn || !status.requiresLocalLogin ? 'ready' : 'login', signedIn } as const;
}
