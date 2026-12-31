import type { DataScope, RequestContext } from './common.js';

/** PA configuration snapshot, resolved by a local or remote provider after checking ownership. */
export interface AgentDefinition {
  scope: DataScope;
  name: string;
  /** Absolute PA Runtime Service workspace; independent of the native Runtime's cwd/workspace. */
  workspace: string;
  /** Display language at PA creation, used only to seed a missing AGENT.md. */
  initialDisplayLanguage?: 'zh-CN' | 'en';
  /** Absolute user-supplied Soul file path; content loading belongs to Context. */
  soulPath?: string;
}
export interface AgentDefineProvider {
  resolve(context: RequestContext, input: { agent: AgentView }): Promise<AgentDefinition>;
  close?(): Promise<void>;
}

export interface AgentView {
  accountId: string;
  agentId: string;
  name: string;
  createdAt: string;
  /** The display name is supplied by the product and can be localized. */
  usesDefaultName?: true;
}
export interface CreateAgentInput {
  clientAgentId: string;
  name: string;
}

/** Public account metadata. Credentials never belong in this view. */
export interface AccountView {
  tenantId: string;
  accountId: string;
  username: string;
  displayName: string;
  /** Account-owned, bounded JPEG data URL; absent until an avatar is uploaded. */
  avatarDataUrl?: string;
  kind: 'registered' | 'local' | 'external';
  /** Authenticated external login provider; never inferred from the username. */
  providerId?: string;
}
export interface AccountPasswordChange {
  currentPassword: string;
  newPassword: string;
}
export interface AccountCredentials {
  username: string;
  password: string;
}
export interface AccountLoginProviderView {
  exclusive?: boolean;
  id: string;
  label: string;
  defaultLocale?: string;
  labels?: Readonly<Record<string, string>>;
}

export type DevicePlatform = 'desktop' | 'ios' | 'android' | 'web';
export type DeviceGrantSource = 'pairing' | 'password';
export type DirectAccessTrustMode = 'pin' | 'ca';

export interface DeviceGrantView {
  /** A push registration exists for the active account and agent. */
  mobilePushRegistered?: boolean;
  /** Last per-device selection reported to this host. Does not disclose a push address. */
  mobileReminderKinds?: readonly import('./mobile-push.js').MobileNoticeKind[];
  alias?: string;
  deviceModel?: string;
  online?: boolean;
  deviceId: string;
  platform: DevicePlatform;
  deviceName: string;
  grantSource: DeviceGrantSource;
  createdAt: string;
  lastSeenAt: string;
  current?: true;
}

export interface PairingTicketView {
  pairingUri: string;
  runtimeId: string;
  hostName: string;
  trustMode: DirectAccessTrustMode;
  tlsFingerprintSha256?: string;
  endpoints: readonly string[];
  expiresAt: string;
}

export interface HubAccessStatusView {
  enabled: boolean;
  relayUrl: string;
  tokenConfigured: boolean;
  state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
  hostId?: string;
}

export interface HubAccessSettingsUpdate {
  enabled?: boolean;
  relayUrl?: string;
  /** Write-only. Omit to retain the token for the same origin. */
  hostToken?: string;
}

export interface DirectAccessStatusView {
  hubEnabled?: boolean;
  hub?: HubAccessStatusView;
  serviceName?: string;
  computerName?: string;
  enabled: boolean;
  listening: boolean;
  listenAddress?: string;
  publicUrl?: string;
  host?: string;
  configuredPort?: number;
  port: number;
  runtimeId: string;
  hostName: string;
  tlsMode: 'self_signed' | 'custom_cert';
  tlsSource?: 'self_signed' | 'configured' | 'imported';
  hasConfiguredTls?: boolean;
  certificateExpiresAt?: string;
  /** The active Direct listener's public CA. This SHA-256 identifies the certificate, not the pairing SPKI. */
  selfSignedRoot?: { name: string; downloadPath: string; fingerprintSha256: string };
  trustMode: DirectAccessTrustMode;
  tlsFingerprintSha256?: string;
  discoveredEndpoints: readonly string[];
  customEndpoints: readonly string[];
  endpoints: readonly string[];
  error?: string;
}

export interface DirectAccessSettingsUpdate {
  serviceName?: string;
  enabled?: boolean;
  port?: number;
  host?: string;
  customEndpoints?: readonly string[];
  tls?:
    | { source: 'self_signed' | 'configured' }
    | { source: 'imported'; certPem: string; keyPem: string };
}

/** Authenticated endpoints for the same Runtime key. No business credentials. */
export type EncryptedRoute =
  | { transport: 'hub'; relayUrl: string }
  | { transport: 'direct-e2ee'; directUrl: string; tlsFingerprintSha256?: string };

export interface AccountSessionView {
  runtimeId?: string;
  encryptedRoutes?: readonly EncryptedRoute[];
  account: AccountView;
  agent: AgentView;
  device?: DeviceGrantView;
}
/** Only the trusted native transport / development proxy receives this response. */
export interface AccountLoginResult extends AccountSessionView {
  token: string;
  expiresAt: string;
}

export interface DeviceLoginResult extends AccountLoginResult {
  runtimeId: string;
  device: DeviceGrantView;
}
