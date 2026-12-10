import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localHarnessEnvironment } from '../dist/launch/environment.js';

test(
  'local harnesses share a successful shell lookup and keep their own environments',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'hh-shell-path-'));
    const originalHome = process.env.HOME;
    process.env.HOME = home;
    t.after(async () => {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      await rm(home, { recursive: true, force: true });
    });
    await writeFile(
      join(home, '.zshrc'),
      [
        'print lookup >> "$HOME/lookups"',
        '[[ -e "$HOME/ready" ]] || exit 1',
        'print startup-banner',
        'export PATH="$HOME/user tools::relative:$HOME/user tools:/usr/bin"',
        'export HH_SHELL_ONLY=private',
      ].join('\n'),
    );
    const first = { PATH: '/first:/usr/bin', HOME: '/private/first' };
    const second = { PATH: '/second', HOME: '/private/second' };
    assert.deepEqual(await localHarnessEnvironment(first), first);
    await writeFile(join(home, 'ready'), '');
    const tools = join(home, 'user tools');
    const results = await Promise.all([first, second].map(localHarnessEnvironment));
    assert.deepEqual(results, [
      { ...first, PATH: '/first:/usr/bin:' + tools },
      { ...second, PATH: '/second:' + tools + ':/usr/bin' },
    ]);
    assert.deepEqual(await localHarnessEnvironment({}), { PATH: tools + ':/usr/bin' });
    assert.equal(await readFile(join(home, 'lookups'), 'utf8'), 'lookup\nlookup\n');
  },
);
