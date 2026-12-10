import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { after } from 'node:test';
import { createDesktopDiagnosticReports } from '../../apps/runtime-service/dist/bootstrap/desktop-diagnostic-reports.js';

const owner = {
  scope: { tenantId: 'test', accountId: 'alice', agentId: 'pa' },
  principalId: 'alice',
  requestId: 'diagnostic-test',
  traceId: 'diagnostic-test',
};
const report = () => ({
  id: randomUUID(),
  deviceId: randomUUID(),
  formatVersion: 1,
  encoding: 'json',
  kind: 'runtime_exit',
  capturedAt: new Date().toISOString(),
  os: { release: '24.1', arch: 'arm64', name: 'macOS', version: 'Sequoia 15.1' },
  payload: { build: { version: '1.0.1' }, selectedRuntime: 'codex' },
});
const directories = [];
after(async () => {
  await Promise.all(directories.map((path) => rm(path, { recursive: true, force: true })));
});
async function directory() {
  const path = await mkdtemp(join(tmpdir(), 'hh-diagnostic-receiver-'));
  directories.push(path);
  return path;
}
async function until(predicate) {
  const deadline = Date.now() + 4_000;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, '等待诊断交付超时');
    await delay(10);
  }
}
async function receipts(dir) {
  const names = (await readdir(dir)).filter((name) => name.endsWith('.json'));
  return Promise.all(
    names.map(async (name) => JSON.parse(await readFile(join(dir, name), 'utf8'))),
  );
}

test('接收回执可跨重启；重复提交及并发详情升级沿用报告 ID，非幂等通知只尝试一次', async (t) => {
  const dir = await directory();
  const original = report();
  const details = {
    ...original,
    payload: { ...original.payload, nodeReport: { stack: 'synthetic' } },
  };
  const files = [];
  let notifications = 0;
  let notificationStateAtSend;
  const firstUpload = Promise.withResolvers();
  const reporter = {
    async upload(_context, entry) {
      files.push(entry);
      if (files.length === 1) await firstUpload.promise;
    },
    async prepareNotification() {
      return async () => {
        notificationStateAtSend = (await receipts(dir))[0].notification;
        notifications++;
        throw new Error('unknown_outcome');
      };
    },
  };
  let service = await createDesktopDiagnosticReports(dir, reporter);
  assert.deepEqual(await service.accept(owner, original), { reportId: original.id });
  await service.close();
  assert.equal((await receipts(dir))[0].file, 'pending');
  service = await createDesktopDiagnosticReports(dir, reporter);
  t.after(() => service.close());
  await until(() => files.length === 1 && notifications === 1);
  await Promise.all([
    service.accept(owner, details),
    service.accept(owner, details),
    service.accept(owner, original),
  ]);
  firstUpload.resolve();
  await until(async () => (await receipts(dir))[0].notification === 'failed');
  await service.close();
  service = await createDesktopDiagnosticReports(dir, reporter);
  await until(async () => (await receipts(dir))[0].file === 'delivered');
  assert.equal(files.length, 2);
  assert.ok(files[1].payload.nodeReport);
  assert.equal(notifications, 1);
  assert.equal(notificationStateAtSend, 'attempted');
  assert.equal((await receipts(dir))[0].report, undefined);
  await service.close();
});

test('启动期异步加载回执：损坏回执拒绝覆盖、临时目录不可读失败后可恢复、关闭安全排空', async (t) => {
  const dir = await directory();
  const item = report();
  const uploaded = [];
  const reporter = {
    async upload(_context, entry) {
      uploaded.push(entry);
    },
  };

  // Seed one corrupt receipt and one valid pending receipt on disk without triggering delivery backoff.
  const second = report();
  let seedUploads = 0;
  const noUploadReporter = {
    async upload() {
      seedUploads++;
      throw new Error('should_not_run_during_seed');
    },
  };
  const seedCorrupt = await createDesktopDiagnosticReports(dir, noUploadReporter);
  await seedCorrupt.accept(owner, second);
  await seedCorrupt.close();
  const [corruptFile] = (await readdir(dir)).filter((name) => name.endsWith('.json'));
  assert.ok(corruptFile);
  await writeFile(join(dir, corruptFile), '{corrupt', 'utf8');

  const seedValid = await createDesktopDiagnosticReports(dir, noUploadReporter);
  await seedValid.accept(owner, item);
  await seedValid.close();
  assert.equal(seedUploads, 0);

  // Corrupt receipt is still rejected after async startup load completes; valid receipt delivers.
  const service = await createDesktopDiagnosticReports(dir, reporter);
  t.after(() => service.close());
  await assert.rejects(service.accept(owner, second), /unavailable/i);
  await until(() => uploaded.some((entry) => entry.id === item.id));
  await service.close();
  await assert.rejects(service.accept(owner, report()), /closed/i);

  // Transient unreadable directory recovers on retry once permissions are restored (POSIX non-root).
  if (
    process.platform !== 'win32' &&
    typeof process.getuid === 'function' &&
    process.getuid() !== 0
  ) {
    const blockedDir = await directory();
    await chmod(blockedDir, 0o000);
    t.after(() => chmod(blockedDir, 0o700).catch(() => {}));
    const recovering = await createDesktopDiagnosticReports(blockedDir, reporter);
    t.after(() => recovering.close());
    await assert.rejects(recovering.accept(owner, report()), /unavailable/i);
    await chmod(blockedDir, 0o700);
    const fresh = report();
    assert.deepEqual(await recovering.accept(owner, fresh), { reportId: fresh.id });
    await until(() => uploaded.some((entry) => entry.id === fresh.id));
    await recovering.close();
  }
});
