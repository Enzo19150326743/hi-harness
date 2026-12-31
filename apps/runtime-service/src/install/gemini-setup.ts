import { createHash } from 'node:crypto';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import type { NativeCliActionResult, NativeCliSetupStatus } from '@hi-harness/contracts';
import { ApplicationError } from '@hi-harness/contracts';
import { createRuntimeSecretStore, isUnreadableCredentialError } from '@hi-harness/credentials';
import {
  ensurePrivateDirectory,
  updatePrivateTextFile,
  withPrivateTempDirectory,
} from '@hi-harness/fs';
import { createHarness } from '@hi-harness/harness-adapter';
import { clearStaleAntigravityKey } from './antigravity-auth-state.js';
import { createAntigravityLogin, loginCommand } from './antigravity-login.js';
import { localHarnessEnvironment } from '../launch/environment.js';

type GeminiRuntime = 'gemini' | 'antigravity';
type DiscoveredEntry = { command: string; args: string[]; version: string };

const GEMINI_API_KEY_SECRET = 'api-key';

function geminiSecretStore(directory: string, kind: GeminiRuntime) {
  return createRuntimeSecretStore(join(directory, 'auth', kind + '.json'));
}

function safeUsername(): string {
  try {
    return userInfo().username || process.env.USER || process.env.USERNAME || 'unknown';
  } catch {
    return process.env.USER || process.env.USERNAME || 'unknown';
  }
}

async function readGeminiCredential(
  directory: string,
  kind: GeminiRuntime,
): Promise<{ key?: string; unreadable?: true }> {
  try {
    const key = (await geminiSecretStore(directory, kind).read(GEMINI_API_KEY_SECRET))?.trim();
    if (key && /[\r\n\0]/.test(key)) return { unreadable: true };
    return key ? { key } : {};
  } catch (error) {
    if (!isUnreadableCredentialError(error)) throw error;
    // Keep the file intact and let the CLI use its native sign-in.
    return { unreadable: true };
  }
}

export async function readSavedGeminiApiKey(
  directory: string,
  kind: GeminiRuntime = 'gemini',
): Promise<string | undefined> {
  return (await readGeminiCredential(directory, kind)).key;
}

export async function saveGeminiApiKey(
  directory: string,
  apiKey?: string,
  kind: GeminiRuntime = 'gemini',
): Promise<void> {
  const store = geminiSecretStore(directory, kind);
  const trimmed = apiKey?.trim();
  if (trimmed) {
    await store.write(GEMINI_API_KEY_SECRET, trimmed);
  } else {
    await store.delete(GEMINI_API_KEY_SECRET, { resetInvalidFile: true });
  }
}

/**
 * Applies a managed Gemini API key on top of the child environment so saved keys take
 * precedence over ambient host variables without mutating the user's global CLI config.
 */
export async function applyGeminiAuthEnvironment(
  env: NodeJS.ProcessEnv,
  directory: string,
  savedKey?: string,
): Promise<NodeJS.ProcessEnv> {
  const trimmed = savedKey?.trim();
  if (!trimmed) return env;
  // Gemini CLI consumes the override at startup and reads settings again on session/new.
  // Keep a stable CLI home across restarts, with only the auth method (never the key) on disk.
  const home = join(directory, 'harnesses', 'gemini-home');
  await ensurePrivateDirectory(home);
  await updatePrivateTextFile(join(home, '.gemini', 'settings.json'), (current) => {
    const settings = current ? JSON.parse(current) : {};
    settings.security ??= {};
    settings.security.auth ??= {};
    if (current && settings.security.auth.selectedType === 'gemini-api-key') return current;
    settings.security.auth.selectedType = 'gemini-api-key';
    return JSON.stringify(settings);
  });
  return {
    ...env,
    GEMINI_CLI_HOME: home,
    GEMINI_API_KEY: trimmed,
    GEMINI_CLI_AUTH_OVERRIDE: 'gemini-api-key',
  };
}

export async function geminiLaunch(
  kind: GeminiRuntime,
  env: NodeJS.ProcessEnv,
  directory: string,
  savedKey?: string,
): Promise<{ env: NodeJS.ProcessEnv; useGeminiApiKey?: boolean }> {
  const key = savedKey?.trim();
  if (!key) return { env };
  if (kind === 'gemini') return { env: await applyGeminiAuthEnvironment(env, directory, key) };
  return { useGeminiApiKey: true, env: { ...env, GEMINI_API_KEY: key } };
}

function maskApiKey(key: string): string {
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function probeSignature(
  kind: GeminiRuntime,
  entry: DiscoveredEntry,
  effectiveKey: string | undefined,
  env: NodeJS.ProcessEnv,
): string {
  const keyDigest = effectiveKey ? createHash('sha256').update(effectiveKey).digest('hex') : '';
  return JSON.stringify([
    entry.command,
    entry.version,
    ...entry.args,
    keyDigest,
    kind === 'antigravity' ? env.GOOGLE_GEMINI_BASE_URL : env.GEMINI_API_BASE_URL,
    kind === 'gemini' ? env.GEMINI_CLI_HOME : undefined,
    env.GOOGLE_CLOUD_PROJECT?.trim() ?? '',
    env.GOOGLE_CLOUD_PROJECT_ID?.trim() ?? '',
  ]);
}

async function verifyGeminiCatalog(
  kind: GeminiRuntime,
  entry: DiscoveredEntry,
  launch: Awaited<ReturnType<typeof geminiLaunch>>,
): Promise<boolean> {
  return withPrivateTempDirectory(async (cwd) => {
    const harness = createHarness(kind, {
      cwd,
      command: entry.command,
      commandArgs: entry.args,
      requireAuthenticatedCatalog: true,
      ...launch,
    });
    try {
      return (await harness.listModels()).length > 0;
    } catch {
      return false;
    } finally {
      await harness.dispose();
    }
  });
}

const DEFAULT_FAILURE_PROBE_TTL_MS = 10_000;

export function createGeminiSetupManager(options: {
  directory: string;
  kind?: GeminiRuntime;
  antigravityHome?: string;
  discover(kind: GeminiRuntime): Promise<DiscoveredEntry | undefined>;
  localRuntime: boolean;
  invalidate(): Promise<void>;
  failureProbeTtlMs?: number;
  now?: () => number;
}) {
  const target = options.kind ?? 'gemini';
  const login = createAntigravityLogin(
    () => options.discover('antigravity'),
    async () => {
      const refresh = () => refreshCredentials(true);
      const result = writes.then(refresh, refresh);
      writes = result;
      await result;
    },
  );
  const failureProbeTtlMs = options.failureProbeTtlMs ?? DEFAULT_FAILURE_PROBE_TTL_MS;
  const now = options.now ?? Date.now;
  async function refreshCredentials(reconcile: boolean) {
    try {
      if (reconcile) await clearOverride();
    } finally {
      await options.invalidate();
    }
  }
  async function clearOverride() {
    if (target !== 'antigravity' || !options.antigravityHome || process.env.GEMINI_API_KEY?.trim())
      return;
    const saved = await readGeminiCredential(options.directory, target);
    if (!saved.key && !saved.unreadable) await clearStaleAntigravityKey(options.antigravityHome);
  }
  let generation = 0;
  let writes: Promise<unknown> = Promise.resolve();
  let cachedProbe: { signature: string; apiKeyVerified: boolean; expiresAt?: number } | undefined;
  let inFlightProbe: { signature: string; promise: Promise<boolean> } | undefined;

  async function probeOnce(
    signature: string,
    entry: DiscoveredEntry,
    launch: Awaited<ReturnType<typeof geminiLaunch>>,
  ): Promise<boolean> {
    if (
      cachedProbe?.signature === signature &&
      (cachedProbe.expiresAt === undefined || now() < cachedProbe.expiresAt)
    ) {
      return cachedProbe.apiKeyVerified;
    }
    if (cachedProbe?.expiresAt !== undefined && now() >= cachedProbe.expiresAt) {
      cachedProbe = undefined;
    }
    if (inFlightProbe?.signature === signature) return inFlightProbe.promise;
    const promise = verifyGeminiCatalog(target, entry, launch)
      .then((apiKeyVerified) => {
        if (inFlightProbe?.promise === promise)
          cachedProbe = apiKeyVerified
            ? { signature, apiKeyVerified: true }
            : { signature, apiKeyVerified: false, expiresAt: now() + failureProbeTtlMs };
        return apiKeyVerified;
      })
      .finally(() => {
        if (inFlightProbe?.promise === promise) inFlightProbe = undefined;
      });
    inFlightProbe = { signature, promise };
    return promise;
  }

  async function status(kind: GeminiRuntime, canManage: boolean): Promise<NativeCliSetupStatus> {
    if (!canManage) {
      throw new ApplicationError(
        'forbidden',
        'Runtime installation management requires an administrator credential',
      );
    }
    if (kind !== target) throw new ApplicationError('invalid_request', 'Mismatched runtime');
    const host = hostname();
    const user = safeUsername();
    const [entry, { key: savedKey, unreadable }, baseEnv] = await Promise.all([
      options.discover(kind),
      readGeminiCredential(options.directory, target),
      localHarnessEnvironment(process.env),
    ]);
    const launch = await geminiLaunch(target, baseEnv, options.directory, savedKey);
    const effectiveEnv = launch.env;
    const effectiveKey = savedKey || effectiveEnv.GEMINI_API_KEY?.trim() || undefined;
    // Project IDs and a native login are independent. Do not start interactive OAuth on a status read.
    const phase =
      kind === 'antigravity' && entry && !options.localRuntime && !effectiveKey
        ? (await login.run({ action: 'inspect' }, 'inspect')).phase
        : undefined;
    const apiKeyVerified =
      entry && effectiveKey
        ? await probeOnce(probeSignature(kind, entry, effectiveKey, effectiveEnv), entry, launch)
        : false;
    return {
      kind,
      installed: Boolean(entry),
      ...(effectiveKey ? { providerConfigured: true } : {}),
      actionPending: false,
      ...(entry && effectiveKey ? { apiKeyVerified } : {}),
      // Setup does not send an inference request.
      modelReady: false,
      ...(phase && {
        cliLogin: phase === 'required' || phase === 'signedIn' ? phase : ('unverified' as const),
      }),
      host,
      user,
      configHome: join((kind === 'gemini' && effectiveEnv.GEMINI_CLI_HOME) || homedir(), '.gemini'),
      ...(savedKey ? { maskedCredential: maskApiKey(savedKey) } : {}),
      ...(unreadable && { savedCredentialUnreadable: true }),
      ...(kind === 'antigravity' &&
        entry && {
          commandHint: loginCommand(entry),
        }),
      ...(kind === 'gemini' && { commandHint: 'export GEMINI_API_KEY="<your-api-key>"' }),
      canManage,
      localRuntime: options.localRuntime,
    };
  }

  async function configure(
    input: { apiKey?: string; clear?: boolean },
    canManage: boolean,
  ): Promise<NativeCliActionResult> {
    if (!canManage) {
      throw new ApplicationError(
        'forbidden',
        'Runtime installation management requires an administrator credential',
      );
    }
    const key = input.clear ? undefined : input.apiKey?.trim();
    if (!input.clear && (!key || /[\r\n\0]/.test(key))) {
      throw new ApplicationError('invalid_request', 'Invalid Gemini API key');
    }
    const request = ++generation;
    let verified: typeof cachedProbe;
    if (key) {
      if ((await readGeminiCredential(options.directory, target)).unreadable) {
        return {
          status: request === generation ? 'failed' : 'cancelled',
          setup: await status(target, canManage),
        };
      }
      const entry = await options.discover(target);
      if (!entry) throw new ApplicationError('unavailable', 'harness_cli_missing');
      const baseEnv = await localHarnessEnvironment(process.env);
      const launch = await geminiLaunch(target, baseEnv, options.directory, key);
      if (await verifyGeminiCatalog(target, entry, launch)) {
        verified = {
          signature: probeSignature(target, entry, key, launch.env),
          apiKeyVerified: true,
        };
      } else {
        return {
          status: request === generation ? 'failed' : 'cancelled',
          setup: await status(target, canManage),
        };
      }
    }

    // Verification can run concurrently. Serialize only writes so clear never waits
    // for an older network request, even when a secret-store write is already in progress.
    const commit = async (): Promise<Omit<NativeCliActionResult, 'setup'>> => {
      if (key && request !== generation) return { status: 'cancelled' };
      try {
        await saveGeminiApiKey(options.directory, key, target);
      } catch (error) {
        // Verification can outlive a change to the credential file. Keep unreadable data intact.
        if (key && isUnreadableCredentialError(error)) return { status: 'failed' };
        throw error;
      }
      inFlightProbe = undefined;
      cachedProbe = verified;
      try {
        await refreshCredentials(!key);
      } catch (error) {
        if (target !== 'antigravity' || key) throw error;
        return { status: 'completed', refreshFailed: true };
      }
      // Later requests cannot cancel a write that has already reached disk.
      return { status: 'completed' };
    };
    const result = writes.then(commit, commit);
    writes = result;
    return {
      ...(await result),
      setup: await status(target, canManage),
    };
  }

  return { status, configure, login };
}
