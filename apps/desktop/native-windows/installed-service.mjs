import { accountPipe, takePipeKey, listenAccountPipe } from './account-pipe.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { waitForReady } from '../dev/windows-ready.mjs';

const isStorageStartupOperationId = (value) =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value);

function parseSupervisorCommand(line) {
  if (line.length > 8192) return null;
  if (line === '{"kind":"apply_embedding_settings"}' || line === '{"kind":"apply_codex_account"}') {
    return { kind: JSON.parse(line).kind, raw: line };
  }
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.kind === 'apply_storage_primary') {
    const operationId = parsed.storageStartupOperationId;
    if (operationId !== undefined && !isStorageStartupOperationId(operationId)) return null;
    const relaunchDesktop = operationId === undefined && parsed.relaunchDesktop === true;
    return {
      kind: 'apply_storage_primary',
      operationId,
      relaunchDesktop,
      raw: JSON.stringify({
        kind: 'apply_storage_primary',
        ...(operationId ? { storageStartupOperationId: operationId } : {}),
        ...(relaunchDesktop ? { relaunchDesktop: true } : {}),
      }),
    };
  }
  if (
    parsed.kind === 'abort_startup' &&
    typeof parsed.attemptId === 'string' &&
    parsed.attemptId.length > 0 &&
    parsed.attemptId.length <= 128
  ) {
    return {
      kind: 'abort_startup',
      attemptId: parsed.attemptId,
      raw: JSON.stringify({ kind: 'abort_startup', attemptId: parsed.attemptId }),
    };
  }
  return null;
}

export async function runInstalledService(data, resources, pipe, edition, options) {
  const settings = options && typeof options === 'object' ? options : {};
  const busyRetryMs = settings.busyRetryMs ?? 12_000;
  const key = takePipeKey(pipe);
  let worker,
    transport,
    stopping = false;
  let pendingStorageRestart;
  let activeStorageOperationId;
  let recoveringStorageOperationId;

  function stop() {
    stopping = true;
    transport?.close();
    worker?.stdin.end();
  }

  function writeWorkerLine(line) {
    if (
      !worker ||
      worker.exitCode !== null ||
      worker.signalCode !== null ||
      !worker.stdin?.writable
    )
      return Promise.reject(Object.assign(new Error('runtime_unavailable'), { status: 503 }));
    return new Promise((resolve, reject) => {
      worker.stdin.write(line + '\n', (error) =>
        error
          ? reject(Object.assign(new Error('runtime_unavailable'), { status: 503 }))
          : resolve(),
      );
    });
  }

  async function scheduleStorageRestart({ action, operationId }) {
    if (
      stopping ||
      !worker ||
      worker.exitCode !== null ||
      worker.signalCode !== null ||
      !worker.stdin?.writable
    ) {
      throw Object.assign(new Error('runtime_unavailable'), { status: 503 });
    }
    if (pendingStorageRestart) {
      throw Object.assign(new Error('conflict'), { status: 409 });
    }
    const validOperationId =
      operationId !== undefined && isStorageStartupOperationId(operationId)
        ? operationId
        : undefined;
    if (operationId !== undefined && !validOperationId) {
      throw Object.assign(new Error('invalid_response'), { status: 502 });
    }
    const relaunchDesktop = validOperationId === undefined && action === 'requestPrimary';
    const command = {
      kind: 'apply_storage_primary',
      ...(validOperationId ? { storageStartupOperationId: validOperationId } : {}),
      ...(relaunchDesktop ? { relaunchDesktop: true } : {}),
    };
    pendingStorageRestart = {
      ...(validOperationId ? { operationId: validOperationId } : {}),
      relaunchDesktop,
    };
    try {
      await writeWorkerLine(JSON.stringify(command));
    } catch (error) {
      pendingStorageRestart = undefined;
      throw error;
    }
  }

  function emitStorageProgress(progress, elapsed) {
    if (stopping) return;
    if (!progress) {
      process.stdout.write('storage-progress null\n');
      return;
    }
    process.stdout.write(
      'storage-progress ' +
        JSON.stringify({
          phase: progress.phase,
          ...(progress.completed !== undefined ? { completed: progress.completed } : {}),
          ...(progress.total !== undefined ? { total: progress.total } : {}),
          elapsed,
        }) +
        '\n',
    );
  }

  const commands = createInterface({ input: process.stdin });
  commands.once('close', stop);
  commands.on('line', (line) => {
    if (stopping) return;
    const command = parseSupervisorCommand(line);
    if (!command) return;
    if (command.kind === 'apply_storage_primary') {
      if (pendingStorageRestart) return;
      pendingStorageRestart = {
        ...(command.operationId ? { operationId: command.operationId } : {}),
        relaunchDesktop: command.relaunchDesktop,
      };
      void writeWorkerLine(command.raw).catch(() => {
        pendingStorageRestart = undefined;
      });
      return;
    }
    void writeWorkerLine(command.raw).catch(() => {});
  });

  let until = Date.now() + busyRetryMs;
  let originalServiceId;
  let readyLabel = 'ready ';
  try {
    while (!stopping) {
      const nonce = randomUUID();
      const workerEnv = {
        ...process.env,
        HH_DESKTOP_START_STARTED_AT: String(Date.now()),
      };
      if (activeStorageOperationId) {
        workerEnv.HH_STORAGE_STARTUP_OPERATION_ID = activeStorageOperationId;
      } else {
        delete workerEnv.HH_STORAGE_STARTUP_OPERATION_ID;
      }
      worker = spawn(
        process.execPath,
        [join(resources, 'app/dist/desktop.js'), 'serve', data, resources, nonce],
        {
          cwd: data,
          env: workerEnv,
          stdio: ['pipe', 'ignore', 'inherit'],
          windowsHide: true,
        },
      );
      worker.stdin.on('error', (error) => {
        if (error.code !== 'EPIPE') throw error;
      });
      const closed = once(worker, 'close').then(([code]) => code ?? 1);
      let ready;
      try {
        ready = await Promise.race([
          waitForReady(data, nonce, worker, worker.pid, {
            ...(settings.startupTimeoutMs !== undefined
              ? { startupTimeoutMs: settings.startupTimeoutMs }
              : {}),
            ...(settings.migrationTimeoutMs !== undefined
              ? { migrationTimeoutMs: settings.migrationTimeoutMs }
              : {}),
            ...(settings.pollMs !== undefined ? { pollMs: settings.pollMs } : {}),
            ...(settings.abortGraceMs !== undefined ? { abortGraceMs: settings.abortGraceMs } : {}),
            onMigrationProgress: emitStorageProgress,
          }),
          closed,
        ]);
      } catch (error) {
        if (error?.timedOut) {
          if (worker.exitCode === null && worker.signalCode === null) {
            worker.stdin.end();
            worker.kill();
          }
          await closed;
          ready = 79;
        } else {
          throw error;
        }
      }
      if (typeof ready === 'number') {
        if (ready === 75 && Date.now() < until) {
          await delay(100);
          continue;
        }
        if (
          !stopping &&
          ready === 79 &&
          activeStorageOperationId &&
          !recoveringStorageOperationId
        ) {
          recoveringStorageOperationId = activeStorageOperationId;
          activeStorageOperationId = undefined;
          readyLabel = 'storage-recovered ';
          until = Date.now() + busyRetryMs;
          continue;
        }
        if (!stopping) throw new Error('runtime_exited_' + ready);
        return;
      }
      if (!stopping) {
        activeStorageOperationId = undefined;
        recoveringStorageOperationId = undefined;
        transport = accountPipe(ready.config, data, key, {
          requiresLogin: true,
          allowLocal: edition === 'public',
          ownsManagementTarget: true,
          ...(ready.storageControlToken
            ? {
                storageControl: {
                  token: ready.storageControlToken,
                  scheduleRestart: scheduleStorageRestart,
                  restartPending: () => Boolean(pendingStorageRestart),
                },
              }
            : {}),
        });
        if (originalServiceId && originalServiceId !== transport.serviceId)
          throw new Error('runtime_workspace_changed');
        await listenAccountPipe(transport, pipe, readyLabel);
        originalServiceId = transport.serviceId;
      }
      const code = await closed;
      const pendingRestart = pendingStorageRestart;
      pendingStorageRestart = undefined;
      // 76: codex, 77: embedding, 78: storage restart, 80: storage desktop restart.
      if (!stopping && (code === 76 || code === 77 || code === 78 || code === 80)) {
        if (code === 78) {
          readyLabel = 'storage-ready ';
          activeStorageOperationId = pendingRestart?.operationId;
          recoveringStorageOperationId = undefined;
        } else if (code === 80) {
          readyLabel = 'storage-desktop-restart ';
          activeStorageOperationId = undefined;
          recoveringStorageOperationId = undefined;
        } else {
          readyLabel = code === 77 ? 'embedding-ready ' : 'codex-ready ';
          activeStorageOperationId = undefined;
          recoveringStorageOperationId = undefined;
        }
        const disconnected = once(transport.httpServer, 'close');
        transport.close();
        transport = undefined;
        await disconnected;
        until = Date.now() + busyRetryMs;
        continue;
      }
      if (
        !stopping &&
        code === 79 &&
        pendingRestart?.operationId &&
        !recoveringStorageOperationId
      ) {
        recoveringStorageOperationId = pendingRestart.operationId;
        activeStorageOperationId = undefined;
        readyLabel = 'storage-recovered ';
        const disconnected = once(transport.httpServer, 'close');
        transport.close();
        transport = undefined;
        await disconnected;
        until = Date.now() + busyRetryMs;
        continue;
      }
      if (!stopping) throw new Error('runtime_exited_' + code);
    }
  } finally {
    stop();
    commands.close();
  }
}
