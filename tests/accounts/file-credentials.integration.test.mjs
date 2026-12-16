import { assertPrivatePermissions } from '../support/private-permissions.mjs';
import { testDirectory } from '../support/test-directory.mjs';
import assert from 'node:assert/strict';
import { testFileSymlink } from '../support/file-symlink.mjs';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  createFileSecretStore,
  createRuntimeSecretStore,
  isUnreadableCredentialError,
} from '../../packages/credentials/dist/index.js';
async function fixture(t) {
  const root = await testDirectory('hh-file-secrets-');
  return join(root, 'auth', 'provider.json');
}

test(
  'a Windows reader can briefly hold the old credential file during an atomic update',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const file = await fixture(t);
    const store = createFileSecretStore(file);
    await store.write('key', 'old');
    const reader = spawn(
      join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference = 'Stop'; $stream = [IO.File]::Open($env:HH_FIXTURE_FILE, 'Open', 'Read', 'Read'); try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() } finally { $stream.Dispose() }",
      ],
      { windowsHide: true, env: { ...process.env, HH_FIXTURE_FILE: file } },
    );
    const closed = once(reader, 'close');
    try {
      const locked = await Promise.race([
        once(reader.stdout, 'data').then(([chunk]) => chunk.toString().trim()),
        closed.then(() => 'reader exited before locking'),
      ]);
      assert.equal(locked, 'locked');
      const release = setTimeout(() => reader.stdin.end('\n'), 500);
      try {
        await store.write('key', 'new');
        assert.equal(await store.read('key'), 'new');
      } finally {
        clearTimeout(release);
      }
    } finally {
      if (!reader.stdin.writableEnded) reader.stdin.end('\n');
      assert.equal((await closed)[0], 0);
    }
  },
);

test('parallel instances and processes do not overwrite other credential records', async (t) => {
  const file = await fixture(t);
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      createFileSecretStore(file).write('local-' + i, 'value-' + i),
    ),
  );
  const module = new URL('../../packages/credentials/dist/index.js', import.meta.url).href;
  const script = `import {createFileSecretStore} from ${JSON.stringify(module)};
    const s=createFileSecretStore(process.argv[1]);
    for(let i=0;i<10;i++) await s.write(process.argv[2]+'-'+i,'child-value');`;
  await Promise.all(
    ['one', 'two', 'three'].map((id) =>
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, file, id]),
    ),
  );
  const records = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(Object.keys(records).length, 50);
  assert.equal(records['local-19'], 'value-19');
  assert.equal(records['three-9'], 'child-value');
  await assert.rejects(stat(file + '.lock'), { code: 'ENOENT' });
});

test('invalid files fail explicitly without leaking or overwriting their contents', async (t) => {
  const file = await fixture(t);
  await mkdir(join(file, '..'), { recursive: true });
  const store = createFileSecretStore(file);
  for (const contents of ['private-token-invalid-json', 'null', '[]', '{"key":{}}']) {
    await writeFile(file, contents);
    await assert.rejects(store.read('key'), { message: 'credential_file_invalid' });
    await assert.rejects(store.write('key', 'new'), { message: 'credential_file_invalid' });
    await assert.rejects(store.delete('key'), { message: 'credential_file_invalid' });
    assert.equal(await readFile(file, 'utf8'), contents);
  }
  assert.throws(() => createFileSecretStore('relative.json'), /absolute_path_required/);
});

test('only an explicit Runtime reset can replace invalid bytes and it preserves other valid keys', async (t) => {
  const file = await fixture(t);
  const store = createRuntimeSecretStore(file);
  await mkdir(join(file, '..'), { recursive: true });
  const truncated = Buffer.from([0x7b, 0xc3]);
  await writeFile(file, truncated);
  await assert.rejects(store.delete('key'), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
  assert.deepEqual(await readFile(file), truncated);
  await store.delete('key', { resetInvalidFile: true });
  assert.equal(await store.read('key'), null);
  const oversized = Buffer.alloc(1_048_577, 0x61);
  await writeFile(file, oversized);
  await assert.rejects(store.read('key'), isUnreadableCredentialError);
  await assert.rejects(store.write('key', 'new'), isUnreadableCredentialError);
  await assert.rejects(store.delete('key'), isUnreadableCredentialError);
  assert.ok((await readFile(file)).equals(oversized));
  await store.delete('key', { resetInvalidFile: true });
  assert.equal(await store.read('key'), null);
  await store.write('other', 'kept');
  await store.write('key', 'remove');
  await store.delete('key', { resetInvalidFile: true });
  assert.equal(await store.read('key'), null);
  assert.equal(await store.read('other'), 'kept');
});

test('a stale lock can recover after a crashed writer; updates reject symbolic links', async (t) => {
  const file = await fixture(t);
  await mkdir(join(file, '..'), { recursive: true });
  await mkdir(file + '.lock');
  const past = new Date(Date.now() - 60_000);
  await utimes(file + '.lock', past, past);
  await createFileSecretStore(file).write('key', 'saved');
  assert.equal(await createFileSecretStore(file).read('key'), 'saved');
  const linked = file + '.linked';
  await testFileSymlink(t, file, linked, async () => {
    await assert.rejects(createFileSecretStore(linked).write('key', 'replaced'), /regular file/);
    await assert.rejects(
      createRuntimeSecretStore(linked).delete('key', { resetInvalidFile: true }),
      /regular file/,
    );
    assert.equal(await createFileSecretStore(file).read('key'), 'saved');
  });
});
