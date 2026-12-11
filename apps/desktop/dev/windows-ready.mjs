import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const DEFAULT_STARTUP_TIMEOUT_MS = 90_000;
const DEFAULT_MIGRATION_TIMEOUT_MS = 600_000;
const DEFAULT_POLL_MS = 150;
const DEFAULT_ABORT_GRACE_MS = 5_000;

function isMigrationProgress(value) {
  if (!value || typeof value !== 'object') return false;
  const { phase, completed, total } = value;
  return (
    (phase === 'schema' || phase === 'copy' || phase === 'check' || phase === 'verify') &&
    (completed === undefined || (Number.isSafeInteger(completed) && completed >= 0)) &&
    (total === undefined || (Number.isSafeInteger(total) && total > 0)) &&
    (completed === undefined || total === undefined || completed <= total)
  );
}

async function readJsonOptional(filePath) {
  let contents;
  try {
    contents = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'EBUSY' || error?.code === 'EPERM') {
      return undefined;
    }
    throw error;
  }
  try {
    return JSON.parse(contents);
  } catch {
    return undefined;
  }
}

export async function waitForReady(data, nonce, child, expectedPid, options = {}) {
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const migrationTimeoutMs = options.migrationTimeoutMs ?? DEFAULT_MIGRATION_TIMEOUT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const abortGraceMs = options.abortGraceMs ?? DEFAULT_ABORT_GRACE_MS;
  const onMigrationProgress = options.onMigrationProgress;
  const onAbortStartup = options.onAbortStartup;

  const startedAt = Date.now();
  let extended = false;
  let lastAttemptId;
  let lastPhase;
  let lastPhaseStartedAt;
  let lastProgressKey = '';

  const readStartupState = async () => {
    const state = await readJsonOptional(join(data, 'desktop-startup.json'));
    if (
      !state ||
      typeof state !== 'object' ||
      state.nonce !== nonce ||
      (expectedPid !== undefined && state.hostPid !== expectedPid) ||
      typeof state.attemptId !== 'string' ||
      state.attemptId.length === 0
    ) {
      return undefined;
    }
    return state;
  };

  while (child.exitCode === null && child.signalCode === null) {
    const startupState = await readStartupState();
    if (startupState) {
      lastAttemptId = startupState.attemptId;
      if (isMigrationProgress(startupState.migration)) {
        extended = true;
        const progress = startupState.migration;
        const phaseStartedAt =
          typeof startupState.migrationPhaseStartedAt === 'number' &&
          Number.isFinite(startupState.migrationPhaseStartedAt)
            ? startupState.migrationPhaseStartedAt
            : undefined;
        if (phaseStartedAt !== lastPhaseStartedAt || progress.phase !== lastPhase) {
          lastPhase = progress.phase;
          lastPhaseStartedAt = phaseStartedAt ?? Date.now();
        }
        const elapsed = Math.max(0, Math.floor((Date.now() - lastPhaseStartedAt) / 1000));
        const key = `${progress.phase}:${progress.completed ?? ''}:${progress.total ?? ''}:${elapsed}`;
        if (key !== lastProgressKey) {
          lastProgressKey = key;
          onMigrationProgress?.(progress, elapsed);
        }
      }
    }

    const limit = extended ? migrationTimeoutMs : startupTimeoutMs;
    if (Date.now() - startedAt >= limit) {
      if (extended) onMigrationProgress?.(null, 0);
      if (lastAttemptId) {
        if (onAbortStartup) {
          onAbortStartup(lastAttemptId);
        } else if (child.stdin?.writable) {
          child.stdin.write(
            JSON.stringify({ kind: 'abort_startup', attemptId: lastAttemptId }) + '\n',
          );
        }
        const abortUntil = Date.now() + abortGraceMs;
        while (child.exitCode === null && child.signalCode === null && Date.now() < abortUntil) {
          await delay(Math.min(50, pollMs));
        }
      }
      if (child.exitCode !== null) return child.exitCode;
      throw Object.assign(new Error('runtime_ready_timeout'), {
        code: 'runtime_ready_timeout',
        timedOut: true,
        ...(lastAttemptId ? { attemptId: lastAttemptId } : {}),
      });
    }

    const ready = await readJsonOptional(join(data, 'desktop-ready.json'));
    if (ready && typeof ready === 'object' && ready.nonce === nonce) {
      if (expectedPid !== undefined && expectedPid !== ready.hostPid)
        throw new Error('unexpected_worker_pid');
      if (
        startupState?.workerPid !== undefined &&
        ready.workerPid !== undefined &&
        ready.workerPid !== startupState.workerPid
      ) {
        await delay(pollMs);
        continue;
      }
      if (!ready.config || typeof ready.config !== 'object')
        throw new Error('invalid_runtime_connection');
      const url = new URL(ready.config.url);
      if (
        url.protocol !== 'http:' ||
        url.hostname !== '127.0.0.1' ||
        url.username ||
        url.password ||
        !url.port ||
        url.pathname !== '/' ||
        url.search ||
        url.hash ||
        typeof ready.config.token !== 'string' ||
        !ready.config.token
      )
        throw new Error('invalid_runtime_connection');
      const response = await fetch(new URL('/v1/auth/session', url), {
        headers: { authorization: 'Bearer ' + ready.config.token },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('runtime_authentication_failed');
      if (extended) onMigrationProgress?.(null, 0);
      const storageControlToken =
        typeof ready.storageControlToken === 'string' &&
        /^[a-f0-9]{64}$/.test(ready.storageControlToken)
          ? ready.storageControlToken
          : undefined;
      return {
        config: ready.config,
        ...(storageControlToken ? { storageControlToken } : {}),
        ...(typeof ready.workerPid === 'number' ? { workerPid: ready.workerPid } : {}),
        ...(typeof ready.hostPid === 'number' ? { hostPid: ready.hostPid } : {}),
      };
    }

    await delay(pollMs);
  }
  if (extended) onMigrationProgress?.(null, 0);
  if (child.exitCode !== null) return child.exitCode;
  throw new Error('runtime_not_ready');
}
