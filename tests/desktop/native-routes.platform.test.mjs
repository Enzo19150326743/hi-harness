import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

test(
  'native harness installation routes allow status, install and cancellation together',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-native-routes-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const executable = join(directory, 'routes-check');
    await exec(
      'xcrun',
      [
        'swiftc',
        'apps/desktop/native/DesktopLocation.swift',
        'tests/desktop/native-routes.swift',
        '-o',
        executable,
      ],
      { signal: t.signal },
    );
    const { stdout } = await exec(executable, [], { signal: t.signal });
    assert.match(stdout, /native harness install route checks passed/);
  },
);
