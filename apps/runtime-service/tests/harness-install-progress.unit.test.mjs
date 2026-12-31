import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import {
  InstallProgress,
  installWithProgress,
  observeArchive,
} from '../dist/install/install-progress.js';

test('download samples separate the private runtime from app bytes and stop on stalls', async () => {
  let now = 0;
  const progress = new InstallProgress('dsh', () => now);
  progress.download('node', 150, { exact: 500 });
  assert.equal(progress.snapshot().phase, 'preparing');
  assert.equal(progress.snapshot().download.totalKind, 'exact');
  progress.phase('preparing', 'dependencies');
  progress.download('package', 100);
  now += 1000;
  progress.download('package', 500);
  assert.equal(progress.snapshot().download.bytesPerSecond, 400);
  assert.equal(progress.snapshot().download.totalKind, 'estimated');
  const estimate = progress.snapshot().download.totalBytes;
  now += 3100;
  assert.equal(progress.snapshot().download.bytesPerSecond, 0);
  progress.download('package', estimate, { remaining: 60 });
  assert.equal(progress.snapshot().download.totalBytes, estimate + 60);
  progress.download('package', estimate + 100);
  assert.equal(progress.snapshot().download.totalKind, 'unknown');
  progress.phase('installing', 'scripts');
  assert.equal(progress.snapshot().download, undefined);
  await assert.rejects(
    progress.run(async () => {
      progress.phase('checking');
      throw new Error('failed probe with private path');
    }),
    /failed probe/,
  );
  progress.download('package', 1);
  const result = progress.snapshot();
  assert.equal(result.phase, 'failed');
  assert.equal(result.errorCode, 'harness_install_probe_failed');
  assert.ok(!JSON.stringify(result).includes('private path'));
  now += 30000;
  assert.equal(progress.snapshot(), undefined);
});

test('installation reports storage failures without disclosing local paths', async () => {
  for (const [code, expected] of [
    ['EACCES', 'harness_install_permission'],
    ['EPERM', 'harness_install_permission'],
    ['EROFS', 'harness_install_permission'],
    ['ENOSPC', 'harness_install_disk_full'],
  ]) {
    const progress = new InstallProgress('pi', () => 0);
    await assert.rejects(
      progress.run(async () => {
        throw Object.assign(new Error('Cannot write /private/path'), { code });
      }),
    );
    assert.equal(progress.snapshot().errorCode, expected);
    assert.ok(!JSON.stringify(progress.snapshot()).includes('/private/path'));
  }
});

test('archive uses the final response after a redirect and samples the actual file size', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-archive-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const progress = new InstallProgress('pi', () => 0);
  const path = join(dir, 'payload');
  const headers = new PassThrough();
  const stop = observeArchive(progress, headers, path);
  try {
    headers.write('HTTP/1.1 302 Found\r\nContent-Length: 99\r\n\r\nHTTP/2 200\r\ncontent-');
    headers.end('length: 8000\r\n\r\n');
    await writeFile(path, Buffer.alloc(2000));
  } finally {
    await stop();
  }
  assert.deepEqual(progress.snapshot().download, {
    receivedBytes: 2000,
    totalBytes: 8000,
    totalKind: 'exact',
  });
});

test('npm observer counts only consumed archive bytes, including repeated transfers', async (t) => {
  const progress = new InstallProgress('opencode', () => performance.now());
  const snapshots = [];
  const server = createServer(async (request, response) => {
    if (request.url === '/metadata') return response.end('not a package body');
    if (request.url === '/redirect.tgz')
      return response.writeHead(302, { location: '/x.tgz' }).end('redirect');
    response.writeHead(200, { 'Content-Length': 1000 });
    response.write(Buffer.alloc(500));
    const target = snapshots.length ? 1500 : 500;
    for (let i = 0; i < 80 && progress.snapshot()?.download?.receivedBytes !== target; i++)
      await delay(25);
    snapshots.push(progress.snapshot().download);
    response.end(Buffer.alloc(500));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const run = `
    import {get} from 'node:http';
    import {once} from 'node:events';
    for (const path of ['/metadata', '/redirect.tgz', '/cli-linux-x64-2.0.0.tgz', '/cli-linux-x64-2.0.0.tgz']) {
      const [response] = await once(get(process.argv[1] + path), 'response');
      response.resume();
      await once(response, 'end');
    }
    await new Promise(resolve => setImmediate(resolve));
    process.emit('time', 'start', 'build:run:postinstall');
  `;
  const observed = await installWithProgress(
    process.execPath,
    ['--input-type=module', '--eval', run, 'http://127.0.0.1:' + server.address().port],
    { cwd: tmpdir(), env: {}, timeout: 10000, maxBuffer: 100000, windowsHide: true },
    progress,
    false,
  );
  assert.ok(observed);
  assert.deepEqual(
    snapshots.map(({ receivedBytes, totalBytes }) => [receivedBytes, totalBytes]),
    [
      [500, 1000],
      [1500, 2000],
    ],
  );
  assert.equal(progress.snapshot().activity, 'scripts');
});

test('a managed install cannot delay the timeout by handling SIGTERM', async () => {
  const progress = new InstallProgress('opencode', Date.now);
  await assert.rejects(
    progress.run(() =>
      installWithProgress(
        process.execPath,
        [
          '--eval',
          "process.on('SIGTERM', () => process.stderr.write('ignored')); setTimeout(() => {}, 3500)",
        ],
        { cwd: tmpdir(), env: {}, timeout: 900, maxBuffer: 5, windowsHide: true },
        progress,
        false,
      ),
    ),
    /harness_install_timeout/,
  );
  assert.equal(progress.snapshot().errorCode, 'harness_install_timeout');
});

test('only the current private download can be cancelled, and cancellation waits for cleanup', async () => {
  const progress = new InstallProgress('opencode', Date.now);
  let cleaned = false;
  const task = progress.run(async () => {
    try {
      return await installWithProgress(
        process.execPath,
        [
          '--eval',
          "process.send({type:'download',received:42,remaining:64,platform:false}); setTimeout(() => {}, 9000)",
        ],
        { cwd: tmpdir(), env: {}, timeout: 10000, maxBuffer: 1000, windowsHide: true },
        progress,
        false,
      );
    } finally {
      await delay(10);
      cleaned = true;
    }
  });
  const rejected = assert.rejects(task, /harness_install_cancelled/);
  const { attemptId } = progress.snapshot();
  assert.equal(await progress.cancel(attemptId), false);
  for (let i = 0; i < 120 && !progress.snapshot().cancellable; i++) await delay(25);
  assert.equal(progress.snapshot().download.receivedBytes, 42);
  assert.equal(await progress.cancel('previous'), false);
  const stopped = progress.cancel(attemptId);
  assert.equal(await progress.cancel(attemptId), false);
  assert.equal(await stopped, true);
  assert.equal(cleaned, true);
  await rejected;
  assert.deepEqual(progress.snapshot(), { kind: 'opencode', attemptId, phase: 'cancelled' });
  const retry = new InstallProgress('opencode', Date.now);
  assert.notEqual(retry.snapshot().attemptId, attemptId);
  await retry.run(async () => retry.phase('checking'));
  assert.equal(retry.snapshot().phase, 'succeeded');
});
