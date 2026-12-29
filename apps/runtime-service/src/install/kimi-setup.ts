import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir, hostname, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import type {
  KimiLoginRegion,
  NativeCliActionResult,
  NativeCliSetupStatus,
} from '@hi-harness/contracts';
import { listRegularFiles, readOptionalTextFile, withPrivateTempDirectory } from '@hi-harness/fs';
import { createHarness } from '@hi-harness/harness-adapter';
import { localHarnessEnvironment } from '../launch/environment.js';
import { killWindowsProcessTree, windowsShimCommand } from './environment.js';
import { acpEntryIdentity, kimiLoginCommand } from './harness-tools.js';

type Entry = { command: string; args: string[]; version?: string };
type ProbeResult = 'ready' | 'signed_out' | 'failed';

const ansiEscapePattern = /\x1b\[[0-9;]*[a-zA-Z]/g;
const maxDeviceStderrBytes = 16 * 1024;

function safeUsername(): string {
  try {
    return userInfo().username || process.env.USER || process.env.USERNAME || 'unknown';
  } catch {
    return process.env.USER || process.env.USERNAME || 'unknown';
  }
}

function isNonEmptyJsonObject(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Boolean(
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length,
    );
  } catch {
    return false;
  }
}

export function parseKimiLoginDeviceCode(raw: string): {
  verificationUrl?: string;
  userCode?: string;
} {
  const clean = raw.replace(ansiEscapePattern, '');
  let verificationUrl: string | undefined;
  for (const match of clean.matchAll(/https:\/\/[^\s<>"'`)\]]+/g)) {
    const candidate = match[0].replace(/[.,;:]+$/, '');
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:' && parsed.hostname) {
        verificationUrl = parsed.href;
        break;
      }
    } catch {
      // Ignore malformed URLs in stderr.
    }
  }
  const codeMatch =
    /(?:enter\s+code|user\s+code|code)\s*:\s*([A-Za-z0-9][A-Za-z0-9-]{3,31})\b/i.exec(clean);
  const userCode = codeMatch?.[1]?.toUpperCase();
  return {
    ...(verificationUrl ? { verificationUrl } : {}),
    ...(userCode ? { userCode } : {}),
  };
}

export function kimiHomeDir(env: Readonly<Record<string, string | undefined>> = process.env) {
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME)?.trim() || homedir();
  return resolve(env.KIMI_CODE_HOME?.trim() || join(home, '.kimi-code'));
}

export async function readKimiRegionHint(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<KimiLoginRegion> {
  const raw = await readOptionalTextFile(join(kimiHomeDir(env), 'region')).catch(() => undefined);
  return raw?.trim() === 'global' ? 'global' : 'mainland-cn';
}

export async function isKimiProviderConfigured(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<boolean> {
  if (env.KIMI_API_KEY?.trim()) return true;
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME)?.trim() || homedir();
  const dirs = [kimiHomeDir(env), resolve(env.KIMI_SHARE_DIR?.trim() || join(home, '.kimi'))];
  for (const dir of dirs) {
    const credDir = join(dir, 'credentials');
    for (const file of await listRegularFiles(credDir)) {
      if (!file.endsWith('.json')) continue;
      const text = await readOptionalTextFile(join(credDir, file)).catch(() => undefined);
      if (text && isNonEmptyJsonObject(text)) return true;
    }
    const configToml = await readOptionalTextFile(join(dir, 'config.toml')).catch(() => undefined);
    if (configToml && /\b(?:api_key|apiKey|oauth)\s*=/.test(configToml)) return true;
    const configJson = await readOptionalTextFile(join(dir, 'config.json')).catch(() => undefined);
    if (configJson && isNonEmptyJsonObject(configJson)) return true;
  }
  return false;
}

function terminateChild(child: ChildProcess, shell = false): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const killed = shell ? killWindowsProcessTree(child) : (child.kill(), Promise.resolve());
  const force = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (shell) void killWindowsProcessTree(child);
    else child.kill('SIGKILL');
  }, 1000);
  force.unref();
  return Promise.all([closed, killed]).then(() => {
    clearTimeout(force);
  });
}

export function createKimiSetupManager(options: {
  discover(): Promise<Entry | undefined>;
  localRuntime: boolean;
  invalidate(): Promise<void>;
}) {
  let pending: ReturnType<typeof startLoginProcess> | undefined;
  let generation = 0;
  let disposed = false;
  let lastConfirmedReady: boolean | undefined;
  let failedAtIdentity: string | undefined;
  let cachedProbe:
    | { identity: string; result: 'ready' | 'signed_out'; expiresAt: number }
    | undefined;

  async function entryIdentity(entry: Entry, env: NodeJS.ProcessEnv): Promise<string> {
    const base = await acpEntryIdentity(
      { ...entry, version: entry.version ?? '' },
      { kind: 'kimi', env },
    );
    return `${base ?? ''}:${Boolean(env.KIMI_API_KEY?.trim())}`;
  }

  async function probeModels(
    entry: Entry,
    env: NodeJS.ProcessEnv,
    identity: string,
  ): Promise<ProbeResult> {
    if (cachedProbe && cachedProbe.identity === identity && Date.now() < cachedProbe.expiresAt) {
      return cachedProbe.result;
    }
    const probeGeneration = generation;
    const result = await withPrivateTempDirectory(async (cwd): Promise<ProbeResult> => {
      const harness = createHarness('kimi', {
        cwd,
        command: entry.command,
        commandArgs: entry.args,
        env,
      });
      try {
        return (await harness.listModels()).length > 0 ? 'ready' : 'signed_out';
      } catch (error) {
        const authFailed =
          typeof error === 'object' &&
          error !== null &&
          (error as { reason?: unknown }).reason === 'model_authorization_failed';
        return authFailed ? 'signed_out' : 'failed';
      } finally {
        await harness.dispose();
      }
    }).catch((): ProbeResult => 'failed');
    if (probeGeneration === generation && (result === 'ready' || result === 'signed_out')) {
      cachedProbe = { identity, result, expiresAt: Date.now() + 60_000 };
    }
    return result;
  }

  function startLoginProcess(entry: Entry, id: number, region: KimiLoginRegion) {
    let child: ChildProcess | undefined;
    let shell = false;
    let aborted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveDeviceReady!: () => void;
    let deviceReadySettled = false;
    const settleDeviceReady = () => {
      if (deviceReadySettled) return;
      deviceReadySettled = true;
      resolveDeviceReady();
    };
    const deviceCodeReady = new Promise<void>((resolve) => {
      resolveDeviceReady = resolve;
    });
    const record: {
      id: number;
      entry: Entry;
      region: KimiLoginRegion;
      verificationUrl?: string;
      userCode?: string;
      deviceCodeReady: Promise<void>;
      cancel(): Promise<void>;
      outcome: Promise<'completed' | 'failed' | 'cancelled'>;
    } = {
      id,
      entry,
      region,
      deviceCodeReady,
      cancel: async () => {
        aborted = true;
        clearTimeout(timer);
        settleDeviceReady();
        if (child) await terminateChild(child, shell);
      },
      outcome: Promise.resolve('cancelled'),
    };

    record.outcome = withPrivateTempDirectory(
      async (cwd): Promise<'completed' | 'failed' | 'cancelled'> => {
        const env = await localHarnessEnvironment(process.env);
        if (aborted || disposed) return 'cancelled';
        const shim = windowsShimCommand(entry.command);
        shell = shim.shell;
        // Read only bounded stderr in memory to extract the fallback device-code URL and user code.
        // Never write stderr or device-code URLs to logs.
        const proc = spawn(shim.command, [...entry.args, 'login', '--region', region], {
          cwd,
          env,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          ...(shim.shell ? { shell: true } : {}),
        });
        child = proc;
        let stderrBuffer = '';
        let stderrBytes = 0;
        proc.stderr?.on('data', (chunk: Buffer) => {
          if (record.verificationUrl && record.userCode) return;
          if (stderrBytes >= maxDeviceStderrBytes) return;
          const slice =
            stderrBytes + chunk.length > maxDeviceStderrBytes
              ? chunk.subarray(0, maxDeviceStderrBytes - stderrBytes)
              : chunk;
          stderrBytes += slice.length;
          stderrBuffer += slice.toString('utf8');
          // A pipe chunk can end halfway through a valid-looking URL or code.
          const parsed = parseKimiLoginDeviceCode(
            stderrBuffer.slice(0, stderrBuffer.lastIndexOf('\n') + 1),
          );
          if (parsed.verificationUrl) record.verificationUrl = parsed.verificationUrl;
          if (parsed.userCode) record.userCode = parsed.userCode;
          if (record.verificationUrl && record.userCode) {
            stderrBuffer = '';
            settleDeviceReady();
          }
        });
        timer = setTimeout(() => {
          aborted = true;
          void terminateChild(proc, shim.shell);
        }, 300_000);
        timer.unref();
        if (aborted || disposed) {
          await terminateChild(proc, shim.shell);
          return 'cancelled';
        }
        const exitCode = await new Promise<number>((resolve) => {
          proc.once('error', () => resolve(1));
          proc.once('close', (code) => resolve(code ?? 1));
        });
        clearTimeout(timer);
        stderrBuffer = '';
        cachedProbe = undefined;
        if (aborted || disposed) return 'cancelled';
        if (exitCode === 0) {
          failedAtIdentity = undefined;
          lastConfirmedReady = true;
          await options.invalidate();
          return 'completed';
        }
        failedAtIdentity = await entryIdentity(entry, env);
        return 'failed';
      },
    )
      .catch((): 'failed' => 'failed')
      .finally(() => {
        clearTimeout(timer);
        settleDeviceReady();
        if (pending?.id === id) pending = undefined;
      });
    return record;
  }

  async function status(canManage = true, entryArg?: Entry): Promise<NativeCliSetupStatus> {
    const local = options.localRuntime && !disposed;
    const host = local ? hostname() : '';
    const user = local ? safeUsername() : '';
    const env = await localHarnessEnvironment(process.env);
    const configHome = kimiHomeDir(env);
    const region = pending?.region ?? (await readKimiRegionHint(env));
    // Poll the running child even if its executable disappears during an update.
    const entry = !disposed
      ? (pending?.entry ?? entryArg ?? (await options.discover()))
      : undefined;
    if (!entry) {
      return {
        kind: 'kimi',
        installed: false,
        providerConfigured: false,
        actionPending: false,
        modelReady: false,
        host,
        user,
        ...(canManage && local ? { configHome } : {}),
        commandHint: region === 'global' ? 'kimi login --region global' : 'kimi login',
        region,
        canManage,
        localRuntime: local,
      };
    }
    const commandHint = canManage
      ? kimiLoginCommand(entry, region)
      : region === 'global'
        ? 'kimi login --region global'
        : 'kimi login';
    if (pending) {
      const exposeDeviceCode = canManage && local;
      return {
        kind: 'kimi',
        installed: true,
        providerConfigured: false,
        actionPending: true,
        modelReady: false,
        host,
        user,
        ...(exposeDeviceCode ? { configHome } : {}),
        ...(exposeDeviceCode && pending.verificationUrl
          ? { verificationUrl: pending.verificationUrl }
          : {}),
        ...(exposeDeviceCode && pending.userCode ? { userCode: pending.userCode } : {}),
        region: pending.region,
        commandHint,
        canManage,
        localRuntime: local,
      };
    }
    const [configuredOnDisk, identity] = await Promise.all([
      isKimiProviderConfigured(env),
      entryIdentity(entry, env),
    ]);
    if (failedAtIdentity && failedAtIdentity !== identity) {
      failedAtIdentity = undefined;
    }
    const probe = await probeModels(entry, env, identity);
    let modelReady = probe === 'ready';
    if (probe === 'ready' || probe === 'signed_out') {
      if (
        (lastConfirmedReady !== undefined && lastConfirmedReady !== modelReady) ||
        (lastConfirmedReady === undefined && !modelReady)
      ) {
        await options.invalidate().catch(() => {});
      }
      lastConfirmedReady = modelReady;
    }
    if (failedAtIdentity === identity) {
      modelReady = false;
    }
    return {
      kind: 'kimi',
      installed: true,
      providerConfigured: configuredOnDisk || modelReady,
      actionPending: false,
      modelReady,
      host,
      user,
      ...(canManage && local ? { configHome } : {}),
      region,
      commandHint,
      canManage,
      localRuntime: local,
    };
  }

  let stopping: Promise<void> | undefined;
  function stop() {
    if (stopping) return stopping;
    const current = pending;
    if (!current) return;
    stopping = (async () => {
      try {
        await current.cancel();
        await current.outcome;
      } finally {
        stopping = undefined;
      }
    })();
    return stopping;
  }

  async function start(
    canManage = true,
    requestedRegion?: KimiLoginRegion,
  ): Promise<NativeCliActionResult> {
    // Reserve the request before any await, including environment and region lookup.
    if (!canManage || !options.localRuntime || disposed) {
      return { status: 'failed', setup: await status(canManage) };
    }
    const startedGeneration = ++generation;
    if (stopping) await stopping;
    const region =
      requestedRegion ?? (await readKimiRegionHint(await localHarnessEnvironment(process.env)));
    if (startedGeneration === generation && pending && pending.region !== region) await stop();
    const entry =
      startedGeneration === generation ? (pending?.entry ?? (await options.discover())) : undefined;
    if (startedGeneration !== generation || !entry) {
      return {
        status: startedGeneration !== generation ? 'cancelled' : 'failed',
        setup: await status(canManage, entry),
      };
    }
    failedAtIdentity = undefined;
    cachedProbe = undefined;
    if (!pending) {
      pending = startLoginProcess(entry, startedGeneration, region);
    }
    const active = pending;
    const early = await Promise.race([
      active.outcome,
      active.deviceCodeReady.then(() => 'running' as const),
      delay(600, 'running' as const, { ref: false }),
    ]);
    const setup = await status(canManage, entry);
    if (startedGeneration !== generation) return { status: 'cancelled', setup };
    if (early === 'running' && pending === active && setup.actionPending) {
      return { status: 'started', setup };
    }
    const outcome = await active.outcome;
    return { status: outcome, setup: setup.actionPending ? await status(canManage, entry) : setup };
  }

  return {
    status: (canManage = true) => status(canManage),
    start: (canManage = true, region?: KimiLoginRegion) => start(canManage, region),
    async cancel(canManage = true): Promise<NativeCliActionResult> {
      if (!canManage) return { status: 'failed', setup: await status(false) };
      const hadPending = Boolean(pending);
      generation++;
      await stop();
      cachedProbe = undefined;
      failedAtIdentity = undefined;
      if (hadPending) await options.invalidate().catch(() => {});
      return { status: 'cancelled', setup: await status(canManage) };
    },
    async dispose() {
      disposed = true;
      generation++;
      await stop();
    },
  };
}
