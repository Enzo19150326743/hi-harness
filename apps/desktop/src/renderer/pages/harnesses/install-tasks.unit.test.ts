import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import type { HarnessInstallProgress } from '@hi-harness/contracts';
import { createInstallTasks, downloadMetrics } from './install-tasks.js';

function command() {
  let succeed!: (value: { version: string }) => void;
  let fail!: (error: Error) => void;
  const result = new Promise<{ version: string }>((resolve, reject) => {
    succeed = resolve;
    fail = reject;
  });
  return { result, succeed, fail };
}

const downloading = {
  kind: 'dsh',
  attemptId: 'first',
  phase: 'downloading',
  download: {
    totalKind: 'estimated',
    receivedBytes: 154_000_000,
    totalBytes: 308_000_000,
    bytesPerSecond: 6_000_000,
  },
} as const;

test('download metrics use the current transfer only and never infer completion', () => {
  const bytes = downloading.download;
  assert.deepEqual(downloadMetrics(downloading), { fill: 50, percent: 50, seconds: 154 / 6 });
  assert.deepEqual(downloadMetrics({ ...downloading, stale: true }), { fill: 50, percent: 50 });
  assert.equal(
    downloadMetrics({ ...downloading, download: { ...bytes, bytesPerSecond: 0 } }).seconds,
    undefined,
  );
  assert.deepEqual(
    downloadMetrics({ ...downloading, download: { ...bytes, totalBytes: 100 } }),
    {},
  );
  assert.deepEqual(
    downloadMetrics({
      ...downloading,
      download: { ...bytes, totalBytes: bytes.receivedBytes, totalKind: 'exact' },
    }),
    { fill: 100, percent: 99 },
  );
  assert.deepEqual(
    downloadMetrics({ ...downloading, download: { ...bytes, totalKind: 'unknown' } }),
    {},
  );
});

test('one visible subscriber follows concurrent tasks, restores a hidden completion and stops while idle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const post = command();
  const refresh: string[] = [];
  let remote: HarnessInstallProgress[] = [downloading];
  let reads = 0;
  const tasks = createInstallTasks({
    async cancelHarnessInstall() {
      assert.fail();
    },
    async harnessInstallProgress() {
      reads++;
      return remote;
    },
    installHarness: () => post.result,
    async updateCodex() {
      assert.fail();
    },
  });
  const watch = () => tasks.watch((kind) => refresh.push(kind));
  const stop = watch();
  await settle();
  assert.equal(tasks.getSnapshot().dsh?.phase, 'downloading');
  await assert.rejects(tasks.install('dsh'), /harness_connecting/);
  remote = [downloading, { kind: 'pi', attemptId: 'second', phase: 'checking' }];
  const install = tasks.install('pi');
  await settle();
  assert.equal(tasks.getSnapshot().pi?.phase, 'checking');
  stop();
  const before = reads;
  post.succeed({ version: '1.5.2' });
  await install;
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(reads, before);
  assert.deepEqual(refresh, []);
  remote = [
    { kind: 'dsh', attemptId: 'first', phase: 'failed', errorCode: 'harness_install_integrity' },
  ];
  const stopAgain = watch();
  await settle();
  assert.equal(tasks.getSnapshot().dsh?.errorCode, 'harness_install_integrity');
  assert.deepEqual(refresh, ['pi', 'dsh']);
  tasks.clearFailure('dsh');
  t.mock.timers.tick(10_000);
  await settle();
  assert.deepEqual(tasks.getSnapshot(), {});
  assert.equal(reads, before + 1);
  stopAgain();
});

test('a failed POST consults the final sanitized snapshot, then a retry ignores that old receipt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let post = command();
  let remote: HarnessInstallProgress = downloading;
  const tasks = createInstallTasks({
    async cancelHarnessInstall() {
      assert.fail();
    },
    async harnessInstallProgress() {
      return [remote];
    },
    installHarness: () => post.result,
    async updateCodex() {
      assert.fail();
    },
  });
  const first = tasks.install('dsh');
  const stop = tasks.watch(() => {});
  await settle();
  remote = {
    kind: 'dsh',
    attemptId: 'first',
    phase: 'failed',
    errorCode: 'harness_download_failed',
  };
  post.fail(new Error('gateway_http_500'));
  await assert.rejects(first, /gateway_http_500/);
  assert.equal(tasks.getSnapshot().dsh?.errorCode, 'harness_download_failed');
  post = command();
  const retry = tasks.install('dsh');
  await settle();
  assert.equal(tasks.getSnapshot().dsh?.phase, 'preparing');
  remote = { ...downloading, attemptId: 'second' };
  t.mock.timers.tick(500);
  await settle();
  assert.equal(tasks.getSnapshot().dsh?.attemptId, 'second');
  post.succeed({ version: '0.2.2-rc.5' });
  await retry;
  assert.equal(tasks.getSnapshot().dsh?.phase, 'succeeded');
  assert.equal(tasks.getSnapshot().dsh?.download, undefined);
  t.mock.timers.tick(2000);
  assert.deepEqual(tasks.getSnapshot(), {});
  stop();
});

test('a disconnected Codex update stays unconfirmed until its own progress settles', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let remote: HarnessInstallProgress | undefined;
  let offline = false;
  let post = command();
  const tasks = createInstallTasks({
    async harnessInstallProgress() {
      if (offline) throw new Error('network');
      return remote ? [remote] : [];
    },
    async updateCodex() {
      await post.result;
    },
    async installHarness() {
      assert.fail();
    },
    async cancelHarnessInstall() {
      assert.fail();
    },
  });
  const settled: string[] = [];
  const stop = tasks.watch((kind, result) => settled.push(kind + '/' + result?.phase));
  await settle();
  for (const phase of ['failed', 'succeeded'] as const) {
    post = command();
    offline = phase === 'failed';
    remote = { kind: 'codex', attemptId: phase, phase: 'downloading' };
    const update = tasks.install('codex', '1.2.3');
    await settle();
    post.fail(new Error('network'));
    await assert.rejects(update, /harness_install_unconfirmed/);
    assert.equal(settled.length, 0);
    offline = false;
    remote = { ...remote, phase };
    t.mock.timers.tick(5000);
    await settle();
    assert.equal(tasks.getSnapshot().codex?.phase, phase);
    assert.deepEqual(settled.splice(0), ['codex/' + phase]);
  }
  stop();
  tasks.reset();
});

test('identity changes discard stale Codex receipts and an older Gateway still installs via POST', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const post = command();
  const tasks = createInstallTasks({
    async cancelHarnessInstall() {
      assert.fail();
    },
    async harnessInstallProgress() {
      reads++;
      throw new Error('invalid_request');
    },
    async installHarness() {
      return { version: '1.5.2' };
    },
    async updateCodex(version) {
      assert.equal(version, '1.2.3');
      await post.result;
    },
  });
  const stop = tasks.watch(() => {});
  await settle();
  const update = tasks.install('codex', '1.2.3');
  await tasks.install('pi');
  assert.equal(tasks.getSnapshot().pi?.phase, 'succeeded');
  t.mock.timers.tick(5000);
  assert.equal(reads, 1);
  stop();
  tasks.reset();
  post.succeed({ version: '1.2.3' });
  await update;
  assert.deepEqual(tasks.getSnapshot(), {});
});

test('long installs leave spare HTTP connections and queued work never crosses identities', async () => {
  const waiting = command();
  const opened: string[] = [];
  const tasks = createInstallTasks({
    async cancelHarnessInstall() {
      assert.fail();
    },
    async harnessInstallProgress() {
      return [];
    },
    installHarness(kind) {
      opened.push(kind);
      return waiting.result;
    },
    async updateCodex() {
      assert.fail();
    },
  });
  const jobs = (['pi', 'dsh', 'gemini', 'openclaw'] as const).map((kind) => tasks.install(kind));
  assert.deepEqual(opened, ['pi', 'dsh', 'gemini']);
  assert.equal(tasks.getSnapshot().openclaw?.queued, true);
  waiting.succeed({ version: '1' });
  await Promise.all(jobs);
  assert.equal(opened.at(-1), 'openclaw');
  tasks.reset();
  opened.length = 0;
  const beforeSwitch = (['pi', 'dsh', 'gemini', 'opencode'] as const).map((kind) =>
    tasks.install(kind),
  );
  tasks.reset();
  await Promise.all(beforeSwitch);
  assert.equal(opened.includes('opencode'), false);
  assert.deepEqual(tasks.getSnapshot(), {});
});

test('cancellation follows one cancellable attempt across remounts and never cancels its retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  let post = command();
  const cancel = command();
  let remote: HarnessInstallProgress = downloading;
  const tasks = createInstallTasks({
    async harnessInstallProgress() {
      return [remote];
    },
    installHarness: () => post.result,
    async updateCodex() {
      assert.fail();
    },
    async cancelHarnessInstall(kind, id) {
      calls.push(kind + '/' + id);
      await cancel.result;
    },
  });
  const watch = () => tasks.watch(() => {});
  const install = tasks.install('dsh');
  const stop = watch();
  await settle();
  await tasks.cancel('dsh', 'first');
  assert.deepEqual(calls, []);
  remote = { ...downloading, cancellable: true };
  t.mock.timers.tick(500);
  await settle();
  const request = tasks.cancel('dsh', 'first');
  stop();
  const restored = watch();
  await settle();
  assert.equal(tasks.getSnapshot().dsh?.cancelling, true);
  await tasks.cancel('dsh', 'first');
  assert.deepEqual(calls, ['dsh/first']);
  remote = { kind: 'dsh', attemptId: 'first', phase: 'cancelled' };
  post.fail(new Error('cancelled'));
  await assert.rejects(install, /harness_install_cancelled/);
  assert.equal(tasks.getSnapshot().dsh?.phase, 'cancelled');
  post = command();
  remote = { ...downloading, attemptId: 'second', cancellable: true };
  const retry = tasks.install('dsh');
  await settle();
  cancel.succeed({ version: '1' });
  await request;
  await tasks.cancel('dsh', 'first');
  await settle();
  assert.equal(tasks.getSnapshot().dsh?.attemptId, 'second');
  assert.equal(tasks.getSnapshot().dsh?.cancelling, undefined);
  assert.deepEqual(calls, ['dsh/first']);
  post.succeed({ version: '1' });
  await retry;
  restored();
  tasks.reset();
});

test('rejected cancellation keeps the active transfer and allows another request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let remote: HarnessInstallProgress = { ...downloading, cancellable: true };
  const tasks = createInstallTasks({
    async harnessInstallProgress() {
      return [remote];
    },
    async installHarness() {
      assert.fail();
    },
    async updateCodex() {
      assert.fail();
    },
    async cancelHarnessInstall() {
      if (++calls === 1) throw new Error('network');
      remote = { kind: 'dsh', attemptId: 'first', phase: 'cancelled' };
    },
  });
  const stop = tasks.watch(() => {});
  await settle();
  await assert.rejects(tasks.cancel('dsh', 'first'), /network/);
  assert.equal(tasks.getSnapshot().dsh?.phase, 'downloading');
  assert.equal(tasks.getSnapshot().dsh?.cancelling, false);
  await tasks.cancel('dsh', 'first');
  await settle();
  assert.equal(tasks.getSnapshot().dsh?.phase, 'cancelled');
  stop();
  tasks.reset();
});
