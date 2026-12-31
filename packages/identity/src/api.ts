import type {
  AccountRequestContext,
  AgentView,
  AgentDefinition,
  CreateAgentInput,
  DeviceGrantView,
  DevicePlatform,
  RequestContext,
  AccountView,
  AccountCredentials,
  AccountPasswordChange,
} from '@hi-harness/contracts';

export interface DeviceClientMetadata {
  deviceId?: string;
  platform: DevicePlatform;
  deviceName: string;
}

/** Internal lookup after the transport has verified possession. Never a wire credential. */
export interface DeviceKeySession {
  hostId: string;
  signPublic: string;
  dhPublic: string;
  sessionId: string;
}

export interface AuthenticatedSession {
  context: AccountRequestContext;
  device: DeviceGrantView | null;
}

export interface IssuedPairingCode {
  pairingCode: string;
  expiresAt: string;
}

export interface AccountAuthentication {
  /** Trusted server-side provider result; never accept this identity from a client request. */
  loginExternal(identity: {
    provider: string;
    subject: string;
    displayName: string;
    email?: string;
  }): Promise<{
    account: AccountView;
    token: string;
    expiresAt: string;
  }>;
  register(
    input: AccountCredentials,
    guest?: AccountRequestContext['scope'],
  ): Promise<{ account: AccountView; token: string; expiresAt: string }>;
  login(
    input: AccountCredentials,
    guest?: AccountRequestContext['scope'],
  ): Promise<{ account: AccountView; token: string; expiresAt: string }>;
  authenticate(token: string): Promise<AccountRequestContext>;
  authenticateSession(token: string): Promise<AuthenticatedSession>;
  logout(token: string): Promise<void>;
  account(context: AccountRequestContext): Promise<AccountView | null>;
  setDisplayName(context: AccountRequestContext, displayName: string): Promise<void>;
  setAvatar(context: AccountRequestContext, dataUrl: string): Promise<void>;
  changePassword(
    context: AccountRequestContext,
    input: AccountPasswordChange,
    deviceId?: string | null,
  ): Promise<{ account: AccountView; token: string; expiresAt: string }>;
  createPairing(context: AccountRequestContext, keyHostId?: string): Promise<IssuedPairingCode>;
  exchangeKeyPairing(input: {
    pairingCode: string;
    device: Omit<DeviceClientMetadata, 'deviceId'>;
    key: Omit<DeviceKeySession, 'sessionId'>;
    clientKey?: string;
  }): Promise<{ owner: AccountRequestContext; device: DeviceGrantView; sessionId: string }>;
  authenticateDeviceKey(
    key: DeviceKeySession,
    options?: { touch: boolean },
  ): Promise<AuthenticatedSession>;
  logoutDeviceKey(key: DeviceKeySession): Promise<void>;
  clearPairing(context: AccountRequestContext): Promise<void>;
  exchangePairing(input: {
    pairingCode: string;
    device: DeviceClientMetadata;
    clientKey?: string;
  }): Promise<{
    account: AccountView;
    device: DeviceGrantView;
    token: string;
    expiresAt: string;
  }>;
  loginDevice(input: { credentials: AccountCredentials; device: DeviceClientMetadata }): Promise<{
    account: AccountView;
    device: DeviceGrantView;
    token: string;
    expiresAt: string;
  }>;
  listDevices(
    context: AccountRequestContext,
    currentDeviceId?: string | null,
  ): Promise<DeviceGrantView[]>;
  revokeDevice(context: AccountRequestContext, deviceId: string): Promise<boolean>;
  list(): Promise<AccountRequestContext[]>;
}
export interface DeviceIdentity {
  deviceId: string;
  accountId: string;
  principalId: string;
  platform: DevicePlatform;
}
export interface IdentityService {
  authenticate(input: { bearerToken: string }): Promise<AccountRequestContext>;
  pair(
    context: AccountRequestContext,
    input: { pairingCode: string; deviceId: string },
  ): Promise<DeviceIdentity>;
  revokeDevice(context: AccountRequestContext, deviceId: string): Promise<void>;
}

export interface AgentDirectory {
  readReplyStyle(
    context: RequestContext,
    signal?: AbortSignal,
  ): Promise<import('@hi-harness/contracts').ReplyStyle>;
  changeReplyStyle(
    context: RequestContext,
    change: import('@hi-harness/contracts').ReplyStyleChange,
  ): Promise<import('@hi-harness/contracts').ReplyStyle>;
  ensureDefault(context: AccountRequestContext): Promise<AgentView>;
  list(context: AccountRequestContext): Promise<readonly AgentView[]>;
  create(context: AccountRequestContext, input: CreateAgentInput): Promise<AgentView>;
  rename(context: AccountRequestContext, agentId: string, name: string): Promise<AgentView>;
  resolve(context: AccountRequestContext, agentId?: string): Promise<RequestContext>;
  /** Backend only; checks membership before calling the configured provider. */
  getDefinition(context: RequestContext): Promise<AgentDefinition>;
}
