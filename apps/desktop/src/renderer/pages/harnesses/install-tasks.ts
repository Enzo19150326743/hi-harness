import {
  installableHarnessKinds,
  type InstallableHarnessKind as Kind,
  type HarnessInstallProgress,
} from '@hi-harness/contracts';
import type { client } from '../../host/chat-client.js';

type Source = Pick<
  typeof client,
  'harnessInstallProgress' | 'installHarness' | 'cancelHarnessInstall' | 'updateCodex'
>;
export type InstallTask = HarnessInstallProgress & {
  version?: string;
  stale?: boolean;
  queued?: boolean;
  cancelling?: boolean;
};
type Tasks = Partial<Record<Kind, InstallTask>>;
type Settled = (kind: Kind, result: InstallTask | undefined) => void;

export function active(progress?: InstallTask) {
  return (
    progress &&
    progress.phase !== 'succeeded' &&
    progress.phase !== 'failed' &&
    progress.phase !== 'cancelled'
  );
}

export function downloadMetrics({ download, stale }: InstallTask): {
  fill?: number;
  percent?: number;
  seconds?: number;
} {
  if (!download || download.totalKind === 'unknown' || !download.totalBytes) return {};
  const { totalBytes, receivedBytes, bytesPerSecond } = download;
  const pending = totalBytes - receivedBytes;
  if (pending < 0 || (!pending && download.totalKind === 'estimated')) return {};
  const fill = (100 * receivedBytes) / totalBytes;
  return {
    fill,
    percent: Math.min(99, Math.floor(fill)),
    ...(!stale && bytesPerSecond && pending > 0 && { seconds: pending / bytesPerSecond }),
  };
}

// The command belongs to the desktop session. Only the visible settings page owns polling.
export function createInstallTasks(source: Source) {
  let tasks: Tasks = {};
  const listeners = new Set<() => void>();
  const observers = new Set<Settled>();
  const commands = new Set<Kind>();
  // Install POSTs stay open until the probe finishes. Reserve connections for
  // progress, settings and chat even on an HTTP/1 desktop bridge.
  const queue = new Map<Kind, () => void>();
  const limit = 3;
  function release(kind: Kind) {
    if (!commands.delete(kind)) return;
    const first = queue.keys().next().value;
    if (first !== undefined) {
      const resume = queue.get(first)!;
      queue.delete(first);
      commands.add(first);
      resume();
    }
  }
  const refreshOnReturn = new Map<Kind, InstallTask | undefined>();
  const completed = new Map<Kind, string>();
  const dismissals = new Set<ReturnType<typeof setTimeout>>();
  let revision = 0;
  let supported = true;
  let delay = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading: Promise<HarnessInstallProgress[] | undefined> | undefined;

  function publish(next: Tasks) {
    tasks = next;
    for (const notify of listeners) notify();
  }

  function remove(kind: Kind) {
    const next = { ...tasks };
    delete next[kind];
    publish(next);
  }

  function finish(kind: Kind, result?: InstallTask) {
    release(kind);
    if (result?.attemptId) completed.set(kind, result.attemptId);
    if (result) publish({ ...tasks, [kind]: result });
    else remove(kind);
    if (!observers.size) refreshOnReturn.set(kind, result);
    for (const onSettled of observers) onSettled(kind, result);
    if (result?.phase === 'succeeded' || result?.phase === 'cancelled') {
      const timeout = setTimeout(() => {
        dismissals.delete(timeout);
        if (tasks[kind] === result) remove(kind);
      }, 1050);
      dismissals.add(timeout);
    }
    if (!Object.values(tasks).some(active)) clearTimeout(timer);
  }

  async function read() {
    if (!supported) return;
    if (reading) return reading;
    const scope = revision;
    reading = source
      .harnessInstallProgress()
      .catch((error: unknown): undefined => {
        if (scope !== revision) return;
        const code = error instanceof Error ? error.message : String(error);
        // An older Gateway or desktop bridge can reject this route. Keep the original POST.
        if (
          [
            'invalid_input',
            'invalid_request',
            'gateway_http_400',
            'gateway_http_404',
            'not_found',
            'forbidden',
            'not_implemented',
          ].includes(code)
        )
          supported = false;
        else delay = Math.min(5000, (delay || 500) * 2);
      })
      .finally(() => {
        if (scope === revision) reading = undefined;
      });
    return reading;
  }

  function schedule() {
    clearTimeout(timer);
    if (!observers.size || !supported) return;
    const inProgress = Object.values(tasks).filter(active);
    if (inProgress.length || (delay > 0 && delay < 5000)) {
      const downloading = inProgress.some(
        (item) =>
          item.phase === 'preparing' ||
          item.phase === 'downloading' ||
          item.activity === 'dependencies',
      );
      timer = setTimeout(poll, delay || (downloading ? 500 : 1000));
    }
  }

  // A poll started before a retry or a command receipt must not overwrite that newer state.
  async function poll() {
    if (!observers.size || reading || !supported) return;
    clearTimeout(timer);
    const scope = revision;
    const before = tasks;
    const records = await read();
    if (revision !== scope || !observers.size) return;
    if (records) delay = 0;
    const next = { ...tasks };
    const settled: Kind[] = [];
    for (const kind of installableHarnessKinds) {
      const current = tasks[kind];
      if (current !== before[kind] || current?.queued) continue;
      const record = records?.find((item) => item.kind === kind);
      if (record && !active(record) && !commands.has(kind) && !active(current))
        completed.set(kind, record.attemptId);
      if (!records) {
        if (current && active(current)) {
          if (!supported && !commands.has(kind)) settled.push(kind);
          else if (!supported)
            next[kind] = { kind, attemptId: current.attemptId, phase: 'installing' };
          else next[kind] = { ...current, stale: true };
        }
      } else if (record && active(record)) {
        next[kind] =
          current?.cancelling && current.attemptId === record.attemptId
            ? { ...record, cancelling: true }
            : record;
      } else if (current && active(current) && !commands.has(kind)) {
        // A restored task may have expired or the service may have restarted.
        settled.push(kind);
      }
    }
    publish(next);
    for (const kind of settled) {
      // If progress was offline from the start, the first visible receipt can already be final.
      const id = tasks[kind]?.attemptId;
      const terminal = records?.find(
        (item) =>
          item.kind === kind &&
          (id ? item.attemptId === id : item.attemptId !== completed.get(kind)),
      );
      finish(kind, terminal);
    }
    schedule();
  }

  async function install(kind: Kind, codexUpdateVersion?: string) {
    if (active(tasks[kind])) throw new Error('harness_connecting');
    const scope = revision;
    if (commands.size >= limit) {
      publish({ ...tasks, [kind]: { kind, attemptId: '', phase: 'preparing', queued: true } });
      await new Promise<void>((resolve) => queue.set(kind, resolve));
      if (scope !== revision) return;
    } else commands.add(kind);
    const previousAttempt = completed.get(kind);
    publish({
      ...tasks,
      [kind]: { kind, phase: supported ? 'preparing' : 'installing', attemptId: '' },
    });
    let version: string;
    try {
      const command =
        kind === 'codex' && codexUpdateVersion
          ? source.updateCodex(codexUpdateVersion).then(() => ({ version: codexUpdateVersion }))
          : source.installHarness(kind);
      void poll();
      ({ version } = await command);
    } catch (error) {
      if (scope !== revision) throw error;
      // A broken POST connection doesn't prove the service stopped. Ask for a fresh result
      // after any earlier GET, including the sanitized failure code when available.
      await reading;
      if (scope !== revision) throw error;
      const records = await read();
      if (scope !== revision) throw error;
      const current = tasks[kind];
      if (current && !records && supported) {
        // Neither transport can confirm the outcome. Keep the task until the next successful GET.
        release(kind);
        publish({ ...tasks, [kind]: { ...current, stale: true } });
        schedule();
        throw new Error('harness_install_unconfirmed', { cause: error });
      }
      const id = current?.attemptId;
      const record = records?.find(
        (item) =>
          item.kind === kind &&
          (id
            ? item.attemptId === id
            : item.attemptId !== previousAttempt && item.phase !== 'succeeded'),
      );
      release(kind);
      if (record && active(record)) {
        publish({ ...tasks, [kind]: record });
        schedule();
        throw new Error('harness_install_unconfirmed', { cause: error });
      }
      finish(
        kind,
        record ?? {
          kind,
          attemptId: tasks[kind]?.attemptId ?? '',
          phase: 'failed',
          errorCode: 'harness_install_failed',
        },
      );
      schedule();
      if (record?.phase === 'cancelled')
        throw new Error('harness_install_cancelled', { cause: error });
      if (record?.phase !== 'succeeded') throw error;
      return;
    }
    if (scope === revision) {
      finish(kind, { kind, phase: 'succeeded', version, attemptId: tasks[kind]?.attemptId ?? '' });
    }
  }

  return {
    getSnapshot: () => tasks,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    watch(onSettled: Settled) {
      observers.add(onSettled);
      for (const [kind, result] of refreshOnReturn) onSettled(kind, result);
      refreshOnReturn.clear();
      void poll();
      return () => {
        observers.delete(onSettled);
        if (!observers.size) clearTimeout(timer);
      };
    },
    reset() {
      revision++;
      clearTimeout(timer);
      for (const timeout of dismissals) clearTimeout(timeout);
      dismissals.clear();
      completed.clear();
      observers.clear();
      commands.clear();
      for (const resume of queue.values()) resume();
      queue.clear();
      refreshOnReturn.clear();
      reading = undefined;
      supported = true;
      delay = 0;
      publish({});
    },
    install,
    async cancel(kind: Kind, attemptId: string) {
      const current = tasks[kind];
      if (
        !current?.cancellable ||
        !active(current) ||
        current.cancelling ||
        !attemptId ||
        current.attemptId !== attemptId
      )
        return;
      const scope = revision;
      publish({ ...tasks, [kind]: { ...current, cancelling: true } });
      try {
        await source.cancelHarnessInstall(kind, attemptId);
        if (scope === revision) void poll();
      } catch (error) {
        const latest = tasks[kind];
        if (scope !== revision || !latest || latest.attemptId !== attemptId || !active(latest))
          return;
        publish({ ...tasks, [kind]: { ...latest, cancelling: false } });
        throw error;
      }
    },
    clearFailure(kind: Kind) {
      if (tasks[kind]?.phase === 'failed') remove(kind);
    },
  };
}
