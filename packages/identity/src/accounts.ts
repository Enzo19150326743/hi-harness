import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  ApplicationError,
  type AccountCredentials,
  type AccountView,
  type AccountRequestContext,
  type DeviceGrantView,
  type DevicePlatform,
} from '@hi-harness/contracts';
import type { AccountStore, StoredAccount, StoredDeviceGrant } from '@hi-harness/storage';
import type { AccountAuthentication, DeviceClientMetadata, DeviceKeySession } from './api.js';

const DEVICE_PLATFORMS: ReadonlySet<string> = new Set<DevicePlatform>([
  'desktop',
  'ios',
  'android',
  'web',
]);
const PAIRING_TTL_MS = 3 * 60_000;
const DEVICE_TOUCH_INTERVAL_MS = 5 * 60_000;

function validateDeviceMetadata(device: DeviceClientMetadata): {
  deviceId?: string;
  platform: DevicePlatform;
  deviceName: string;
} {
  if (!device || typeof device !== 'object') {
    throw new ApplicationError('invalid_request', 'Device metadata is required');
  }
  if (typeof device.platform !== 'string' || !DEVICE_PLATFORMS.has(device.platform)) {
    throw new ApplicationError('invalid_request', 'Unsupported device platform');
  }
  const deviceName = typeof device.deviceName === 'string' ? device.deviceName.trim() : '';
  if (!deviceName || deviceName.length > 80 || /[\u0000-\u001f\u007f]/.test(deviceName)) {
    throw new ApplicationError(
      'invalid_request',
      'Device name must contain 1–80 characters without control characters',
    );
  }
  let deviceId: string | undefined;
  if (device.deviceId !== undefined) {
    if (typeof device.deviceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(device.deviceId)) {
      throw new ApplicationError('invalid_request', 'Invalid deviceId');
    }
    deviceId = device.deviceId;
  }
  return {
    ...(deviceId ? { deviceId } : {}),
    platform: device.platform as DevicePlatform,
    deviceName,
  };
}

function toDeviceGrantView(grant: StoredDeviceGrant, current = false): DeviceGrantView {
  return {
    deviceId: grant.deviceId,
    platform: grant.platform,
    deviceName: grant.deviceName,
    grantSource: grant.grantSource,
    createdAt: grant.createdAt,
    lastSeenAt: grant.lastSeenAt,
    ...(current ? { current: true as const } : {}),
  };
}

const MAX_TRACKED_RATE_LIMIT_KEYS = 4096;

function normalizeClientKey(value?: string): string {
  const trimmed = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!trimmed) return 'pairing';
  const unmapped = trimmed.startsWith('::ffff:') ? trimmed.slice('::ffff:'.length) : trimmed;
  return unmapped.slice(0, 128) || 'pairing';
}

function createAuthRateLimiter(options: {
  maxInFlight: number;
  maxPerMinute: number;
  maxPerMinutePerKey?: number;
  maxFailuresPerKey: number;
  lockoutMs: number;
}) {
  let inFlight = 0;
  let windowStart = Date.now();
  let attempts = 0;
  const perKeyWindow = new Map<string, { count: number; windowStart: number }>();
  const failed = new Map<string, { count: number; until: number }>();
  function setBounded<V>(map: Map<string, V>, key: string, value: V) {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
  return {
    async run<T>(key: string, operation: () => Promise<T>): Promise<T> {
      const now = Date.now();
      if (now - windowStart >= 60_000) {
        windowStart = now;
        attempts = 0;
      }
      for (const [entryKey, value] of failed) if (value.until <= now) failed.delete(entryKey);
      if (options.maxPerMinutePerKey !== undefined) {
        for (const [entryKey, value] of perKeyWindow) {
          if (now - value.windowStart >= 60_000) perKeyWindow.delete(entryKey);
        }
      }
      // Enforce per-key lockout and per-key throttling before consuming the global budget
      // so one abusive source cannot lock out or starve legitimate clients.
      if ((failed.get(key)?.count ?? 0) >= options.maxFailuresPerKey) {
        throw new ApplicationError(
          'rate_limited',
          'Too many authentication attempts; try again later',
        );
      }
      if (options.maxPerMinutePerKey !== undefined) {
        const existing = perKeyWindow.get(key);
        const active = existing && now - existing.windowStart < 60_000 ? existing : undefined;
        const nextCount = (active?.count ?? 0) + 1;
        setBounded(perKeyWindow, key, {
          count: nextCount,
          windowStart: active?.windowStart ?? now,
        });
        if (nextCount > options.maxPerMinutePerKey) {
          throw new ApplicationError(
            'rate_limited',
            'Too many authentication attempts; try again later',
          );
        }
      }
      if (inFlight >= options.maxInFlight || ++attempts > options.maxPerMinute) {
        throw new ApplicationError(
          'rate_limited',
          'Too many authentication attempts; try again later',
        );
      }
      inFlight++;
      try {
        return await operation();
      } finally {
        inFlight--;
      }
    },
    recordFailure(key: string) {
      const now = Date.now();
      const previous = failed.get(key);
      const active = previous && previous.until > now ? previous : undefined;
      setBounded(failed, key, {
        count: (active?.count ?? 0) + 1,
        until: active?.until ?? now + options.lockoutMs,
      });
    },
    clearFailure(key: string) {
      failed.delete(key);
    },
  };
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
// A public key session has no bearer preimage. Only the verified transport can resolve it.
function keySessionHash({ hostId, signPublic, dhPublic, sessionId }: DeviceKeySession) {
  return 'key:' + hash(JSON.stringify([hostId, signPublic, dhPublic, sessionId]));
}
const context = (
  account: Pick<StoredAccount, 'tenantId' | 'accountId'>,
): AccountRequestContext => ({
  scope: { tenantId: account.tenantId, accountId: account.accountId },
  principalId: account.accountId,
  requestId: randomUUID(),
  traceId: randomUUID(),
});
const email = z.email().max(254);
function credentials(input: AccountCredentials, requireEmail = false) {
  const username = typeof input.username === 'string' ? input.username.trim().toLowerCase() : '';
  // Old local accounts retain their original login name and password-change flow.
  const validUsername =
    email.safeParse(username).success ||
    (!requireEmail && /^[a-z0-9][a-z0-9_.-]{2,63}$/.test(username));
  if (
    !validUsername ||
    typeof input.password !== 'string' ||
    input.password.length < 10 ||
    Buffer.byteLength(input.password) > 256
  )
    throw new ApplicationError(
      'invalid_request',
      'Use a valid email and a password of at least 10 characters (at most 256 bytes)',
    );
  return { username, password: input.password };
}
function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(
      password,
      salt,
      32,
      { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}

/** Local service accounts. Passwords use salted scrypt; only token hashes are persisted. */
export function createAccountAuthentication(
  store: AccountStore,
  checkTransferWorkspace?: (owner: AccountRequestContext) => Promise<void>,
): AccountAuthentication {
  async function publicAccount(account: StoredAccount): Promise<AccountView> {
    const avatarDataUrl = await store.avatarDataUrl(account.tenantId, account.accountId);
    return {
      tenantId: account.tenantId,
      accountId: account.accountId,
      username: account.username,
      displayName:
        (await store.displayName(account.tenantId, account.accountId)) ?? account.username,
      kind: account.externalProvider ? 'external' : 'registered',
      ...(avatarDataUrl ? { avatarDataUrl } : {}),
      ...(account.externalProvider ? { providerId: account.externalProvider } : {}),
    };
  }
  const localLimiter = createAuthRateLimiter({
    maxInFlight: 2,
    maxPerMinute: 30,
    maxFailuresPerKey: 8,
    lockoutMs: 300_000,
  });
  // Separate limiters isolate direct-access traffic from local Desktop sign-in / password changes.
  const deviceLoginLimiter = createAuthRateLimiter({
    maxInFlight: 2,
    maxPerMinute: 20,
    maxFailuresPerKey: 8,
    lockoutMs: 300_000,
  });
  const pairingLimiter = createAuthRateLimiter({
    maxInFlight: 4,
    maxPerMinute: 120,
    maxPerMinutePerKey: 15,
    maxFailuresPerKey: 8,
    lockoutMs: 300_000,
  });
  const pairingsByHash = new Map<
    string,
    { tenantId: string; accountId: string; expiresAtMs: number; keyHostId?: string }
  >();
  const pairingHashByAccount = new Map<string, string>();
  const lastTouchedAt = new Map<string, number>();
  const accountKey = (tenantId: string, accountId: string) => JSON.stringify([tenantId, accountId]);
  function clearAccountPairing(tenantId: string, accountId: string) {
    const key = accountKey(tenantId, accountId);
    const existingHash = pairingHashByAccount.get(key);
    if (existingHash) {
      pairingsByHash.delete(existingHash);
      pairingHashByAccount.delete(key);
    }
  }
  async function issue(account: StoredAccount, passwordHash?: string, deviceId?: string | null) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const session = {
      tokenHash: hash(token),
      tenantId: account.tenantId,
      accountId: account.accountId,
      expiresAt,
      ...(deviceId !== undefined ? { deviceId } : {}),
    };
    const now = new Date().toISOString();
    const created =
      passwordHash === undefined
        ? await store.createSession(session, now, account.passwordHash)
        : await store.changePassword({
            expectedPasswordHash: account.passwordHash!,
            passwordHash,
            session,
            now,
          });
    if (!created) throw new ApplicationError('conflict', 'Credentials changed; sign in again');
    return { account: await publicAccount(account), token, expiresAt };
  }
  async function issueDeviceSession(input: {
    account: StoredAccount;
    device: ReturnType<typeof validateDeviceMetadata>;
    grantSource: 'pairing' | 'password';
    expectedPasswordHash?: string | null;
    key?: Omit<DeviceKeySession, 'sessionId'>;
  }) {
    const token = randomBytes(32).toString('base64url');
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString();
    const publicView = await publicAccount(input.account);
    const grant = await store.createDeviceSession({
      grant: {
        ...(input.device.deviceId ? { deviceId: input.device.deviceId } : {}),
        tenantId: input.account.tenantId,
        accountId: input.account.accountId,
        platform: input.device.platform,
        deviceName: input.device.deviceName,
        grantSource: input.grantSource,
        createdAt: nowIso,
        lastSeenAt: nowIso,
      },
      session: {
        tokenHash: input.key ? keySessionHash({ ...input.key, sessionId: token }) : hash(token),
        tenantId: input.account.tenantId,
        accountId: input.account.accountId,
        expiresAt,
      },
      now: nowIso,
      ...(input.expectedPasswordHash !== undefined
        ? { expectedPasswordHash: input.expectedPasswordHash }
        : {}),
    });
    if (!grant) return null;
    lastTouchedAt.set(grant.deviceId, nowMs);
    return {
      account: publicView,
      device: toDeviceGrantView(grant, true),
      token,
      expiresAt,
    };
  }
  async function verifyAccountPassword(
    account: StoredAccount | null,
    password: string,
  ): Promise<boolean> {
    const [, salt, stored] = account?.passwordHash?.split('$') ?? [];
    const key = await derive(password, salt ?? '00000000000000000000000000000000');
    const expected = Buffer.from(stored ?? '00'.repeat(32), 'hex');
    return Boolean(
      account?.passwordHash && expected.length === key.length && timingSafeEqual(key, expected),
    );
  }
  async function pairingAccount(owner: AccountRequestContext) {
    if (owner.principalId !== owner.scope.accountId)
      return { eligibility: 'owner_required' as const };
    const account = await store.get(owner.scope.tenantId, owner.scope.accountId);
    return account
      ? { eligibility: 'eligible' as const, account }
      : { eligibility: 'guest' as const };
  }
  async function exchange(
    input: Parameters<AccountAuthentication['exchangePairing']>[0],
    key?: Omit<DeviceKeySession, 'sessionId'>,
  ) {
    const device = validateDeviceMetadata(input.device);
    const rateLimitKey = normalizeClientKey(input.clientKey);
    return pairingLimiter.run(rateLimitKey, async () => {
      const nowMs = Date.now();
      for (const [codeHash, entry] of pairingsByHash) {
        if (entry.expiresAtMs <= nowMs) {
          pairingsByHash.delete(codeHash);
          const key = accountKey(entry.tenantId, entry.accountId);
          if (pairingHashByAccount.get(key) === codeHash) pairingHashByAccount.delete(key);
        }
      }
      const pairingCode = typeof input.pairingCode === 'string' ? input.pairingCode.trim() : '';
      const codeHash = /^[A-Za-z0-9_-]{24,64}$/.test(pairingCode) ? hash(pairingCode) : '';
      const pending = codeHash ? pairingsByHash.get(codeHash) : undefined;
      if (!pending || pending.keyHostId !== key?.hostId || pending.expiresAtMs <= nowMs) {
        pairingLimiter.recordFailure(rateLimitKey);
        throw new ApplicationError('pairing_invalid', 'Invalid or expired pairing code');
      }
      clearAccountPairing(pending.tenantId, pending.accountId);
      const account = await store.get(pending.tenantId, pending.accountId);
      if (!account) {
        pairingLimiter.recordFailure(rateLimitKey);
        throw new ApplicationError('pairing_invalid', 'Invalid or expired pairing code');
      }
      const issued = await issueDeviceSession({
        account,
        device,
        grantSource: 'pairing',
        ...(key ? { key } : {}),
      });
      if (!issued) {
        pairingLimiter.recordFailure(rateLimitKey);
        throw new ApplicationError('pairing_invalid', 'Invalid or expired pairing code');
      }
      pairingLimiter.clearFailure(rateLimitKey);
      return issued;
    });
  }
  async function lookupSession(digest: string, touch = true) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const lookup = await store.sessionWithDevice(digest, nowIso);
    if (!lookup) throw new ApplicationError('unauthenticated', 'Invalid or expired session');
    if (touch && lookup.device) {
      const prevTouch = lastTouchedAt.get(lookup.device.deviceId) ?? 0;
      if (nowMs - prevTouch >= DEVICE_TOUCH_INTERVAL_MS) {
        lastTouchedAt.set(lookup.device.deviceId, nowMs);
        void store
          .touchDeviceGrant(
            lookup.account.tenantId,
            lookup.account.accountId,
            lookup.device.deviceId,
            nowIso,
          )
          .catch(() => undefined);
      }
    }
    return {
      context: context(lookup.account),
      device: lookup.device ? toDeviceGrantView(lookup.device, true) : null,
    };
  }
  return {
    async loginExternal(identity) {
      const {
        provider,
        subject,
        displayName,
        email: verifiedEmail,
      } = z
        .object({
          provider: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
          subject: z.string().min(1).max(254),
          // Provider names can include both a full name and an email address.
          displayName: z
            .string()
            .min(1)
            .max(512)
            .regex(/^[^\u0000-\u001f\u007f]+$/),
          email: email.optional(),
        })
        .parse(identity);
      let account = await store.findExternal(provider, subject);
      if (!account) {
        const created: StoredAccount = {
          tenantId: 'local',
          accountId: randomUUID(),
          username: `${provider}:${subject}`,
          passwordHash: null,
          externalProvider: provider,
          externalSubject: subject,
          createdAt: new Date().toISOString(),
        };
        if (await store.create(created)) {
          await store.setDisplayName(created.tenantId, created.accountId, displayName);
          account = created;
        } else {
          account = await store.findExternal(provider, subject);
          if (!account)
            throw new ApplicationError('conflict', 'External account could not be created');
        }
      }
      if (verifiedEmail && displayName !== verifiedEmail) {
        // Upgrade the old email-only default without overwriting a user-edited nickname.
        await store.setDisplayName(account.tenantId, account.accountId, displayName, verifiedEmail);
      }
      return issue(account);
    },
    async register(input, guest) {
      const { username, password } = credentials(input, true);
      return localLimiter.run(username, async () => {
        const salt = randomBytes(16).toString('hex');
        const key = await derive(password, salt);
        const account: StoredAccount = {
          tenantId: 'local',
          accountId: randomUUID(),
          username,
          passwordHash: `scrypt$${salt}$${key.toString('hex')}`,
          createdAt: new Date().toISOString(),
        };
        if (guest) return issue(await store.claimGuest(account, guest, true));
        if (!(await store.create(account)))
          throw new ApplicationError('conflict', 'Username is already registered');
        return issue(account);
      });
    },
    async login(input, guest) {
      const { username, password } = credentials(input, Boolean(guest));
      return localLimiter.run(username, async () => {
        const account = await store.find(username);
        if (!(await verifyAccountPassword(account, password)) || !account) {
          localLimiter.recordFailure(username);
          throw new ApplicationError('unauthenticated', 'Incorrect username or password');
        }
        localLimiter.clearFailure(username);
        if (guest) await checkTransferWorkspace?.(context(account));
        return issue(guest ? await store.claimGuest(account, guest, false) : account);
      });
    },
    async authenticateSession(token) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token))
        throw new ApplicationError('unauthenticated', 'Invalid or expired session');
      return lookupSession(hash(token));
    },
    async authenticate(token) {
      return (await this.authenticateSession(token)).context;
    },
    async logout(token) {
      await store.revokeSession(hash(token));
    },
    async account(owner) {
      if (owner.principalId !== owner.scope.accountId) return null;
      const account = await store.get(owner.scope.tenantId, owner.scope.accountId);
      return account ? publicAccount(account) : null;
    },
    async setDisplayName(owner, displayName) {
      if (owner.principalId !== owner.scope.accountId)
        throw new ApplicationError('forbidden', 'Account owner required');
      if (
        typeof displayName !== 'string' ||
        !displayName.trim() ||
        displayName.trim().length > 80 ||
        /[\u0000-\u001f\u007f]/.test(displayName)
      )
        throw new ApplicationError(
          'invalid_request',
          'Display name must contain 1–80 characters without control characters',
        );
      await store.setDisplayName(owner.scope.tenantId, owner.scope.accountId, displayName.trim());
    },
    async setAvatar(owner, dataUrl) {
      if (owner.principalId !== owner.scope.accountId)
        throw new ApplicationError('forbidden', 'Account owner required');
      const prefix = 'data:image/jpeg;base64,';
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix) || dataUrl.length > 88_000)
        throw new ApplicationError('invalid_request', 'Avatar must be a JPEG of at most 64 KiB');
      const encoded = dataUrl.slice(prefix.length);
      const bytes = Buffer.from(encoded, 'base64');
      if (
        bytes.length < 4 ||
        bytes.length > 64 * 1024 ||
        bytes.toString('base64') !== encoded ||
        bytes[0] !== 0xff ||
        bytes[1] !== 0xd8 ||
        bytes.at(-2) !== 0xff ||
        bytes.at(-1) !== 0xd9
      )
        throw new ApplicationError('invalid_request', 'Invalid JPEG avatar');
      await store.setAvatar(owner.scope.tenantId, owner.scope.accountId, dataUrl);
    },
    async changePassword(owner, input, deviceId) {
      if (owner.principalId !== owner.scope.accountId)
        throw new ApplicationError('forbidden', 'Account owner required');
      const account = await store.get(owner.scope.tenantId, owner.scope.accountId);
      if (!account?.passwordHash)
        throw new ApplicationError(
          'invalid_request',
          'Configured local accounts do not have a login password',
        );
      const { password } = credentials({ username: account.username, password: input.newPassword });
      if (
        typeof input.currentPassword !== 'string' ||
        Buffer.byteLength(input.currentPassword) > 256
      )
        throw new ApplicationError('invalid_request', 'Current password is required');
      return localLimiter.run(account.username, async () => {
        if (!(await verifyAccountPassword(account, input.currentPassword))) {
          localLimiter.recordFailure(account.username);
          throw new ApplicationError('forbidden', 'Current password is incorrect');
        }
        const nextSalt = randomBytes(16).toString('hex');
        const nextKey = await derive(password, nextSalt);
        const result = await issue(
          account,
          `scrypt$${nextSalt}$${nextKey.toString('hex')}`,
          deviceId,
        );
        localLimiter.clearFailure(account.username);
        return result;
      });
    },
    async createPairing(owner, keyHostId) {
      const result = await pairingAccount(owner);
      if (result.eligibility === 'owner_required')
        throw new ApplicationError('forbidden', 'Account owner required');
      if (result.eligibility === 'guest')
        throw new ApplicationError(
          'forbidden',
          'A registered or external account is required for multi-device pairing',
        );
      const { account } = result;
      clearAccountPairing(account.tenantId, account.accountId);
      const pairingCode = randomBytes(24).toString('base64url');
      const expiresAtMs = Date.now() + PAIRING_TTL_MS;
      const codeHash = hash(pairingCode);
      pairingsByHash.set(codeHash, {
        tenantId: account.tenantId,
        accountId: account.accountId,
        expiresAtMs,
        ...(keyHostId ? { keyHostId } : {}),
      });
      pairingHashByAccount.set(accountKey(account.tenantId, account.accountId), codeHash);
      return { pairingCode, expiresAt: new Date(expiresAtMs).toISOString() };
    },
    async clearPairing(owner) {
      if (owner.principalId !== owner.scope.accountId)
        throw new ApplicationError('forbidden', 'Account owner required');
      clearAccountPairing(owner.scope.tenantId, owner.scope.accountId);
    },
    exchangePairing: (input) => exchange(input),
    async exchangeKeyPairing({ pairingCode, device, key, clientKey }) {
      const issued = await exchange(
        {
          pairingCode,
          device: { deviceName: device.deviceName, platform: device.platform },
          clientKey: 'e2ee:' + (clientKey || 'unknown'),
        },
        key,
      );
      return { owner: context(issued.account), device: issued.device, sessionId: issued.token };
    },
    authenticateDeviceKey: (key, options) => lookupSession(keySessionHash(key), options?.touch),
    logoutDeviceKey: (key) => store.revokeSession(keySessionHash(key)),
    async loginDevice(input) {
      const device = validateDeviceMetadata(input.device);
      const { username, password } = credentials(input.credentials, false);
      return deviceLoginLimiter.run(username, async () => {
        const account = await store.find(username);
        if (!(await verifyAccountPassword(account, password)) || !account) {
          deviceLoginLimiter.recordFailure(username);
          throw new ApplicationError('unauthenticated', 'Incorrect username or password');
        }
        const issued = await issueDeviceSession({
          account,
          device,
          grantSource: 'password',
          expectedPasswordHash: account.passwordHash,
        });
        if (!issued) {
          throw new ApplicationError('conflict', 'Credentials changed; sign in again');
        }
        deviceLoginLimiter.clearFailure(username);
        return issued;
      });
    },
    async listDevices(owner, currentDeviceId) {
      if (owner.principalId !== owner.scope.accountId)
        throw new ApplicationError('forbidden', 'Account owner required');
      const grants = await store.listDeviceGrants(owner.scope.tenantId, owner.scope.accountId);
      return grants.map((grant) =>
        toDeviceGrantView(grant, Boolean(currentDeviceId && grant.deviceId === currentDeviceId)),
      );
    },
    async revokeDevice(owner, deviceId) {
      if (owner.principalId !== owner.scope.accountId)
        throw new ApplicationError('forbidden', 'Account owner required');
      if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(deviceId))
        throw new ApplicationError('invalid_request', 'Invalid deviceId');
      const revoked = await store.revokeDeviceGrant(
        owner.scope.tenantId,
        owner.scope.accountId,
        deviceId,
        new Date().toISOString(),
      );
      if (revoked) lastTouchedAt.delete(deviceId);
      return revoked;
    },
    async list() {
      return (await store.list()).map(context);
    },
  };
}
