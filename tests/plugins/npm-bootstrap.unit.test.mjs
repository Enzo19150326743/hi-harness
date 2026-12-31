import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { latestPluginRelease } from '../../apps/runtime-service/dist/install/harness-tools.js';
import { createNpmBootstrap } from '../../apps/runtime-service/dist/install/npm-bootstrap.js';
import { testDirectory } from '../support/test-directory.mjs';

async function fixture() {
  const cwd = await testDirectory('installer-');
  await mkdir(join(cwd, 'package/bin'), { recursive: true });
  await writeFile(join(cwd, 'package/bin/npm-cli.js'), 'fixture');
  await promisify(execFile)('tar', ['-czf', 'npm.tgz', 'package'], { cwd });
  const bytes = await readFile(join(cwd, 'npm.tgz'));
  return { bytes, digest: createHash('sha512').update(bytes).digest('base64') };
}

test('packaged npm shares a single verified download across concurrent installs and permission review', async () => {
  const { bytes, digest } = await fixture();
  let downloads = 0;
  const bootstrap = createNpmBootstrap(digest, async (_, report) => {
    downloads++;
    report(1);
    await Promise.resolve();
    report(bytes.length);
    return bytes;
  });
  const first = await testDirectory('review-');
  const second = await testDirectory('concurrent-');
  const reports = [[], []];
  const [review, other] = await Promise.all([
    bootstrap(first, (count) => reports[0].push(count)),
    bootstrap(second, (count) => reports[1].push(count)),
  ]);
  assert.deepEqual(reports, [
    [1, bytes.length],
    [1, bytes.length],
  ]);
  assert.equal(downloads, 1);
  assert.equal(await readFile(review, 'utf8'), 'fixture');
  await writeFile(review, 'changed');
  assert.equal(await readFile(other, 'utf8'), 'fixture');
  await rm(first, { recursive: true });
  const approved = await bootstrap(await testDirectory('approved-'), () =>
    assert.fail('cached download'),
  );
  assert.equal(await readFile(approved, 'utf8'), 'fixture');
  assert.equal(downloads, 1);
});

test('a corrupt npm archive is rejected before extraction and does not poison the cache', async () => {
  const { bytes, digest } = await fixture();
  let downloads = 0;
  const bootstrap = createNpmBootstrap(digest, async () =>
    ++downloads === 1 ? Buffer.from('bad') : bytes,
  );
  const scratch = await testDirectory('integrity-');
  await assert.rejects(bootstrap(scratch), /harness_install_integrity/);
  assert.equal(downloads, 1);
  assert.equal(await readFile(await bootstrap(scratch), 'utf8'), 'fixture');
  assert.equal(downloads, 2);
});

test('a transient npm TLS error retries only once and a failed transfer can be retried later', async () => {
  const { bytes, digest } = await fixture();
  let downloads = 0;
  const bootstrap = createNpmBootstrap(digest, async () => {
    if (++downloads <= 2) throw Object.assign(new Error('connection reset'), { code: 35 });
    return bytes;
  });
  const scratch = await testDirectory('network-');
  await assert.rejects(bootstrap(scratch), /connection reset/);
  assert.equal(downloads, 2);
  assert.equal(await readFile(await bootstrap(scratch), 'utf8'), 'fixture');
  assert.equal(downloads, 3);
});

test('registry checks retry transient failures within the same deadline and keep the release fresh', async (t) => {
  const name = 'sample-plugin';
  let requests = 0;
  const deadlines = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/' + name + '/latest');
    assert.equal(options.redirect, 'error');
    deadlines.push(options.signal);
    if (++requests === 1) return new Response(null, { status: 503 });
    if (requests === 3) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    return Response.json({ name, version: requests === 2 ? '1.0.0' : '2.0.0' });
  });
  assert.equal((await latestPluginRelease(name)).version, '1.0.0');
  assert.equal((await latestPluginRelease(name)).version, '2.0.0');
  assert.equal(requests, 4);
  assert.equal(deadlines[0], deadlines[1]);
  assert.equal(deadlines[2], deadlines[3]);
});

test('registry checks stop after one retry and never retry a missing or malformed release', async (t) => {
  const name = 'sample-plugin';
  let requests = 0;
  const responses = [
    new Response(null, { status: 503 }),
    new Response(null, { status: 503 }),
    new Response(null, { status: 404 }),
    Response.json({ name, version: 'invalid' }),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses[requests++]);
  await assert.rejects(latestPluginRelease(name), /Could not read npm plugin release/);
  assert.equal(requests, 2);
  await assert.rejects(latestPluginRelease(name), /Could not read npm plugin release/);
  assert.equal(requests, 3);
  await assert.rejects(latestPluginRelease(name), /Invalid npm plugin version/);
  assert.equal(requests, 4);
});
