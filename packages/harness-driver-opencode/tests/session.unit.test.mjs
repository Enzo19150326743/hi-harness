import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenCodeDriver } from '@hi-harness/harness-driver-opencode';

const snapshot = { fingerprint: 'original', systemPrompt: '', cwd: '/work', tools: [] };
const options = { baseUrl: 'http://opencode.invalid', directory: '/default' };

test('closing and restoring a session with its original binding never deletes native history', async (t) => {
  const calls = [];
  let metadata;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([init.method, url.pathname, url.searchParams.get('directory')]);
    if (init.method === 'POST') metadata = JSON.parse(init.body).metadata;
    return Response.json({ id: 'ses-1', metadata });
  });
  const driver = new OpenCodeDriver(options);
  const id = await driver.create(snapshot);
  await driver.close(id);
  await driver.dispose();
  const next = new OpenCodeDriver(options);
  await next.resume(id, snapshot);
  await next.dispose();
  assert.deepEqual(calls, [
    ['POST', '/session', '/work'],
    ['GET', '/session/ses-1', '/work'],
  ]);
});

test('an altered native configuration fails before binding tools', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ id: 'ses-1', metadata: { hhHarnessConfig: 'changed' } }),
  );
  const driver = new OpenCodeDriver(options);
  await assert.rejects(driver.resume('ses-1', snapshot), /configuration mismatch/);
  assert.equal(request.mock.callCount(), 1);
  await driver.dispose();
});
