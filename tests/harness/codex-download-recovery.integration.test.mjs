import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { cleanupCodexDownloads } from '../../apps/runtime-service/dist/install/codex.js';
import { codexTarget } from '../support/codex-package.mjs';
import { testDirectory } from '../support/test-directory.mjs';

function installRoot(directory) {
  return join(directory, 'codex-cli', process.platform === 'darwin' ? codexTarget : '');
}

test(
  'recovery preserves a live transfer and reclaims it after the writer exits',
  { timeout: 30000 },
  async () => {
    const directory = await testDirectory('hh-codex-recovery-');
    const root = installRoot(directory);
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { withInstallDownloadDirectory } from ${JSON.stringify(new URL('../../packages/fs/dist/index.js', import.meta.url).href)};
    import { writeFile, appendFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { once } from 'node:events';
    await withInstallDownloadDirectory(process.argv[1], async stage => {
      const archive = join(stage, 'codex.tar.gz');
      await writeFile(archive, 'partial');
      process.send(stage);
      await once(process, 'message');
      await appendFile(archive, ' download');
      process.send('appended');
      await once(process, 'message');
    });
  `,
        root,
      ],
      { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
    );
    const exit = once(child, 'exit');
    try {
      const [stage] = await Promise.race([
        once(child, 'message'),
        exit.then(() => {
          throw Error('writer exited before staging');
        }),
      ]);
      await cleanupCodexDownloads(directory);
      const appended = once(child, 'message');
      child.send('continue');
      await appended;
      assert.equal(await readFile(join(stage, 'codex.tar.gz'), 'utf8'), 'partial download');
      child.kill('SIGKILL');
      await exit;
      await Promise.all([cleanupCodexDownloads(directory), cleanupCodexDownloads(directory)]);
      assert.deepEqual(await readdir(root), []);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exit;
    }
  },
);

test('legacy recovery requires a closed, truncated archive and preserves rollback and unrelated files', async () => {
  const directory = await testDirectory('hh-legacy-download-');
  const root = installRoot(directory);
  await mkdir(root, { recursive: true });
  const complete = gzipSync('fixture archive');
  const partial = complete.subarray(0, -8);
  async function stage(bytes) {
    const scratch = await mkdtemp(join(root, '.download-'));
    await mkdir(join(scratch, 'payload'));
    await writeFile(join(scratch, 'codex.tar.gz'), bytes);
    return scratch;
  }
  const interrupted = await stage(partial);
  const valid = await stage(complete);
  const backup = await stage(partial);
  await mkdir(join(backup, 'previous'));
  const installed = join(root, '0.2.0');
  await mkdir(installed);
  await writeFile(join(installed, 'marker'), 'installed');
  const link = join(root, '.download-Ab1234');
  await symlink(installed, link, 'junction');

  const writer = await open(join(interrupted, 'codex.tar.gz'), 'a');
  try {
    await cleanupCodexDownloads(directory);
    assert.deepEqual(await readFile(join(interrupted, 'codex.tar.gz')), partial);
  } finally {
    await writer.close();
  }
  await cleanupCodexDownloads(directory);
  const canInspect =
    process.platform !== 'linux' ||
    (await access('/usr/bin/lsof').then(
      () => true,
      () => false,
    ));
  if (canInspect) await assert.rejects(access(interrupted), { code: 'ENOENT' });
  else assert.deepEqual(await readFile(join(interrupted, 'codex.tar.gz')), partial);
  assert.deepEqual(await readFile(join(valid, 'codex.tar.gz')), complete);
  assert.deepEqual(await readFile(join(backup, 'codex.tar.gz')), partial);
  assert.equal(await readFile(join(link, 'marker'), 'utf8'), 'installed');
});
