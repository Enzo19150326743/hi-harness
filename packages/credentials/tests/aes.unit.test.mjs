import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntimeSecretStore, createFileSecretStore } from '../dist/index.js';
test('GCM migrates legacy values, authenticates before mutation and shares the auto key', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'aes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  delete process.env.HH_CREDENTIAL_KEY;
  const file = join(root, 'auth.json');
  process.env.HH_CREDENTIAL_KEY_FILE = join(root, 'keys', 'master');
  await writeFile(file, JSON.stringify({ old: 'legacy-value' }));
  const store = createRuntimeSecretStore(file);
  assert.equal(await store.read('old'), 'legacy-value');
  await Promise.all([
    store.write('new', 'secret-value'),
    createFileSecretStore(join(root, 'second')).write('x', 'second-value'),
  ]);
  assert.equal((await stat(process.env.HH_CREDENTIAL_KEY_FILE)).mode & 0o777, 0o600);
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /legacy-value|secret-value/);
  const key = await readFile(process.env.HH_CREDENTIAL_KEY_FILE, 'utf8');
  for (const encoding of ['hex', 'base64']) {
    process.env.HH_CREDENTIAL_KEY = Buffer.from(key, 'hex').toString(encoding);
    assert.equal(await createFileSecretStore(file).read('new'), 'secret-value');
  }
  process.env.HH_CREDENTIAL_KEY = randomBytes(32).toString('hex');
  await assert.rejects(createRuntimeSecretStore(file).write('x', 'bad'), /decryption_failed/);
  assert.equal(await readFile(file, 'utf8'), text);
  const data = JSON.parse(text);
  const bytes = Buffer.from(data.aes256gcm, 'base64');
  bytes[14] ^= 1;
  await writeFile(file, JSON.stringify({ ...data, aes256gcm: bytes.toString('base64') }));
  await assert.rejects(store.read('old'), /decryption_failed/);
  await assert.rejects(store.delete('old', { resetInvalidFile: true }), /decryption_failed/);
  process.env.HH_CREDENTIAL_KEY = 'short';
  assert.throws(() => createFileSecretStore(file), /invalid_credential_key/);
});

test('oversized encrypted migration leaves the readable legacy store unchanged', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'aes-limit-'));
  const previous = process.env.HH_CREDENTIAL_KEY;
  t.after(async () => {
    if (previous === undefined) delete process.env.HH_CREDENTIAL_KEY;
    else process.env.HH_CREDENTIAL_KEY = previous;
    await rm(root, { recursive: true, force: true });
  });
  process.env.HH_CREDENTIAL_KEY = randomBytes(32).toString('hex');
  const file = join(root, 'auth.json');
  const large = '界'.repeat(273_000);
  const legacy = JSON.stringify({ large, small: 'keep' });
  await writeFile(file, legacy);
  const store = createFileSecretStore(file);
  await assert.rejects(store.write('new', 'value'), /credential_file_too_large/);
  await assert.rejects(store.delete('small'), /credential_file_too_large/);
  assert.equal(await readFile(file, 'utf8'), legacy);
  assert.equal(await store.read('large'), large);
  await store.delete('large');
  await store.write('new', 'value');
  assert.equal(await store.read('small'), 'keep');
  assert.equal(await store.read('new'), 'value');
});
