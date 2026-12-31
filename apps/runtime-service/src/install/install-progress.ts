import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { localFileSize, isLocalRegularFile } from '@hi-harness/fs';
import { createLogger } from '@hi-harness/observability';
import { z } from 'zod';
import type { HarnessInstallProgress, InstallableHarnessKind } from '@hi-harness/contracts';
import type { CodexUpdateProgress } from './codex.js';

type Activity = HarnessInstallProgress['activity'];
type Download = NonNullable<HarnessInstallProgress['download']>;
const log = createLogger('harness-install');

// Compressed payloads observed on arm64 macOS. For npm include repeat transfers,
// exclude its bootstrap and report the private Node payload on a separate scale.
export const estimatedBytes = {
  codex: 175_895_402,
  pi: 48_068_183,
  antigravity: 102_184_103,
  'claude-code': 154_533_910,
  opencode: 113_218_990,
  openclaw: 167_768_343,
  gemini: 21_881_797,
  'qwen-code': 120_000_000,
  trae: 197_745_345,
  kimi: 61_957_754,
  dsh: 308_000_000,
  workbuddy: 113_119_804,
  node: 47_440_849,
} satisfies Record<InstallableHarnessKind | 'node', number>;

function failureCode(error: unknown, state: HarnessInstallProgress) {
  // Child process errors can contain full URLs, stderr and the user's home path.
  const message = error instanceof Error ? error.message : '';
  const { code, killed } = (error as { code?: number | string; killed?: boolean }) ?? {};
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    return 'harness_install_permission';
  if (code === 'ENOSPC') return 'harness_install_disk_full';
  if (killed || code === 28 || message === 'harness_install_timeout')
    return 'harness_install_timeout';
  if (message === 'harness_install_integrity' || message === 'desktop_codex_update_integrity')
    return 'harness_install_integrity';
  if (message === 'harness_install_unsupported' || message === 'desktop_codex_update_unsupported')
    return 'harness_install_unsupported';
  if (message === 'harness_install_probe_failed' || state.phase === 'checking')
    return 'harness_install_probe_failed';
  if (
    message === 'harness_download_failed' ||
    message === 'desktop_codex_download_failed' ||
    message === 'desktop_codex_release_unavailable' ||
    state.phase === 'downloading' ||
    state.download
  )
    return 'harness_download_failed';
  return 'harness_install_failed';
}

/** One writer per installation attempt. A late callback cannot mutate a newer attempt. */
export class InstallProgress {
  private state: HarnessInstallProgress;
  private readonly samples: { time: number; bytes: number }[] = [];
  private finishedAt?: number;
  private transfer: ChildProcess | undefined;
  private cancelled = false;
  private onStopped?: () => void;

  // Only bind a private transfer. Shared bootstrap, verification and activation
  // must finish without interruption.
  watch(transfer: ChildProcess) {
    this.transfer = transfer;
    transfer.once('close', () => {
      if (this.transfer === transfer) this.transfer = undefined;
    });
  }

  private get cancellable() {
    const child = this.transfer;
    return (
      this.active &&
      !this.cancelled &&
      !!child &&
      !child.killed &&
      child.exitCode === null &&
      child.signalCode === null &&
      (this.state.phase === 'downloading' ||
        (this.state.activity === 'node' && !!this.state.download))
    );
  }

  async cancel(attemptId: string) {
    if (this.state.attemptId !== attemptId || !this.cancellable || !this.transfer?.kill('SIGKILL'))
      return false;
    this.cancelled = true;
    // Reply only after the installer has released its staging directory.
    await new Promise<void>((resolve) => {
      this.onStopped = resolve;
    });
    return true;
  }

  constructor(
    readonly kind: InstallableHarnessKind,
    private readonly now: () => number,
  ) {
    this.state = { kind, attemptId: randomUUID(), phase: 'preparing' };
  }

  phase(phase: HarnessInstallProgress['phase'], activity?: Activity, errorCode?: string) {
    if (this.finishedAt !== undefined) return;
    const { kind, attemptId } = this.state;
    this.state = {
      kind,
      attemptId,
      phase,
      ...(activity && { activity }),
      ...(errorCode && { errorCode }),
    };
    this.samples.length = 0;
    if (phase === 'succeeded' || phase === 'failed' || phase === 'cancelled')
      this.finishedAt = this.now();
  }

  download(
    activity: 'package' | 'node' | 'npm',
    receivedBytes: number,
    options: { exact?: number; remaining?: number; platformPackage?: boolean } = {},
  ) {
    if (this.finishedAt !== undefined) return;
    const previous = this.state.download;
    const retry = previous && previous.receivedBytes > receivedBytes;
    if (retry || this.state.activity !== activity) this.samples.length = 0;
    const time = this.now();
    if (!previous || previous.receivedBytes !== receivedBytes)
      this.samples.push({ time, bytes: receivedBytes });
    while (this.samples.length > 1 && this.samples[1]!.time <= time - 3000) this.samples.shift();

    const minimum = receivedBytes + (options.remaining ?? 0);
    const baseline = estimatedBytes[activity === 'node' ? 'node' : this.kind];
    // The two wrapper CLIs transfer a tiny entry point followed by a native payload.
    // Do not mistake the size of the first response for the whole dependency tree.
    const estimate = options.platformPackage ? minimum : Math.max(baseline, minimum);
    const totalBytes = options.exact ?? estimate;
    const totalKind = options.exact ? 'exact' : 'estimated';
    const download: Download =
      totalBytes > receivedBytes || (options.exact && totalBytes === receivedBytes)
        ? { receivedBytes, totalBytes, totalKind }
        : { receivedBytes, totalKind: 'unknown' };
    this.state = {
      kind: this.kind,
      attemptId: this.state.attemptId,
      phase: activity === 'package' ? 'downloading' : 'preparing',
      activity: retry && activity === 'package' ? 'retrying' : activity,
      download,
    };
  }

  readonly codex = (event: CodexUpdateProgress, transfer?: ChildProcess) => {
    // Do not retry the next mirror after an explicit cancellation.
    if (this.cancelled) throw new Error('harness_install_cancelled');
    if (transfer) this.watch(transfer);
    switch (event.phase) {
      case 'downloading':
        this.download('package', event.receivedBytes, { exact: event.totalBytes });
        break;
      case 'preparing':
        this.phase('preparing', this.state.phase === 'preparing' ? undefined : 'retrying');
        break;
      case 'verifying':
        this.phase('installing', 'verifying');
        break;
      case 'installing':
        this.phase('installing', 'extracting');
        break;
      case 'checking':
        this.phase('checking');
    }
  };

  get active() {
    return this.finishedAt === undefined;
  }

  snapshot(): HarnessInstallProgress | undefined {
    const time = this.now();
    if (this.finishedAt !== undefined && time - this.finishedAt >= 30_000) return;
    const state = this.cancellable ? { ...this.state, cancellable: true } : this.state;
    const { download } = state;
    const start = this.samples[0];
    if (
      !download ||
      !start ||
      time - start.time < 500 ||
      (!download.receivedBytes && time - start.time < 3000)
    )
      return state;
    const last = this.samples.at(-1)!;
    const bytesPerSecond =
      time - last.time >= 3000
        ? 0
        : Math.round(((download.receivedBytes - start.bytes) * 1000) / (time - start.time));
    return { ...state, download: { ...download, bytesPerSecond } };
  }

  async run<T>(action: (progress: InstallProgress) => Promise<T>) {
    try {
      const result = await action(this);
      if (this.cancelled) throw new Error('harness_install_cancelled');
      this.phase('succeeded');
      return result;
    } catch (error) {
      if (this.cancelled) {
        this.phase('cancelled');
        throw new Error('harness_install_cancelled');
      }
      this.phase('failed', undefined, failureCode(error, this.state));
      throw error;
    } finally {
      this.onStopped?.();
    }
  }
}

// curl writes the body directly into its private destination and streams headers
// separately. Keep only the size from the final response, never the raw headers.
export function observeArchive(progress: InstallProgress, headers: Readable, path: string) {
  let total = 0;
  let buffer = '';
  headers.setEncoding('latin1').on('data', (part: string) => {
    buffer += part;
    let end: number;
    while ((end = buffer.indexOf('\r\n\r\n')) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 4);
      if (!/^HTTP\/[\d.]+ 200\b/.test(block)) continue;
      const size = Number(/^content-length:\s*(\d+)\s*$/im.exec(block)?.[1]);
      total = Number.isSafeInteger(size) && size > 0 ? size : 0;
    }
    if (buffer.length > 64 * 1024) buffer = '';
  });

  let pending: Promise<void> | undefined;
  const sample = async () => {
    try {
      const size = await localFileSize(path);
      if (size !== null) progress.download('package', size, total ? { exact: total } : {});
    } catch {
      clearInterval(timer);
      log.warn('harness.archive_progress_unavailable', { kind: progress.kind });
    }
  };
  const timer = setInterval(() => {
    pending ??= sample().finally(() => {
      pending = undefined;
    });
  }, 250);
  return async () => {
    clearInterval(timer);
    await pending;
    await sample();
  };
}

const npmSample = z.union([
  z.object({ type: z.enum(['dependencies', 'scripts', 'unavailable']) }),
  z.object({
    type: z.literal('download'),
    received: z.number().int().nonnegative(),
    remaining: z.number().int().nonnegative(),
    platform: z.boolean(),
  }),
]);

/** A separate IPC channel leaves npm's own streams and lifecycle output untouched. */
export async function installWithProgress(
  node: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeout: number;
    windowsHide: boolean;
    maxBuffer: number;
  },
  progress: InstallProgress,
  runtime: boolean,
) {
  const observer = new URL('./npm-progress.js', import.meta.url);
  const available = await isLocalRegularFile(fileURLToPath(observer)).catch(() => false);
  if (!available) {
    log.warn('harness.npm_observer_missing', { kind: progress.kind });
    return false;
  }
  const { maxBuffer, ...spawnOptions } = options;
  const child = spawn(node, ['--import', observer.href, ...args], {
    ...spawnOptions,
    // npm may intercept SIGTERM and keep reading the network past the deadline.
    // This process owns only the disposable staging directory.
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  progress.watch(child);
  let exceeded = false;
  let networkError = false;
  for (const stream of [child.stdout, child.stderr]) {
    let bytes = 0;
    stream?.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBuffer && !exceeded) {
        exceeded = true;
        child.kill('SIGKILL');
      }
      if (
        stream === child.stderr &&
        /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH)\b/.test(
          chunk.toString(),
        )
      )
        networkError = true;
    });
  }
  child.on('message', (message) => {
    const result = npmSample.safeParse(message);
    if (!result.success) return;
    const sample = result.data;
    if (sample.type === 'download') {
      const { kind } = progress;
      const minimum = sample.received + sample.remaining;
      progress.download(runtime ? 'node' : 'package', sample.received, {
        ...(runtime && sample.remaining && { exact: minimum }),
        remaining: sample.remaining,
        platformPackage: (kind === 'opencode' || kind === 'claude-code') && sample.platform,
      });
    } else {
      if (sample.type === 'unavailable')
        log.warn('harness.npm_progress_unavailable', { kind: progress.kind });
      if (runtime) progress.phase('preparing', 'node');
      else progress.phase('installing', sample.type === 'scripts' ? 'scripts' : 'dependencies');
    }
  });

  const [status] = await once(child, 'close');
  if (exceeded) throw new Error('harness_install_output_limit');
  if (child.killed) throw new Error('harness_install_timeout');
  if (status !== 0)
    throw new Error(networkError ? 'harness_download_failed' : 'harness_install_failed');
  return true;
}
