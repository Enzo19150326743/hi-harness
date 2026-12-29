import '../../scripts/dev/distribution.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';

const exec = promisify(execFile);

test(
  'macOS native bridge allows and executes only the WorkBuddy Settings requests sent by the desktop client',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const windowSource = await readFile('apps/desktop/native/DesktopWindow.swift', 'utf8');
    assert.match(
      windowSource,
      /DesktopLocation\.allowsWorkBuddyRoute\(verb:\s*verb,\s*path:\s*path\)/,
    );

    const folder = await mkdtemp(join(tmpdir(), 'hh-native-workbuddy-'));
    const nativeDataDir = join(folder, 'desktop-native');
    const hostToken = randomBytes(32).toString('base64url');
    const runtimeConfigPath = join(folder, 'profiles.json');
    await writeFile(
      runtimeConfigPath,
      JSON.stringify({
        profiles: [{ profileId: 'workbuddy', kind: 'workbuddy', cwd: folder }],
      }),
    );

    const fixture = fileURLToPath(
      new URL(
        '../../packages/harness-driver-workbuddy/tests/fixtures/codebuddy.mjs',
        import.meta.url,
      ),
    );
    let installed = false;
    const entry = {
      command: process.execPath,
      args: [fixture, folder, 'login-wait'],
      version: '2.191.3',
    };
    const installations = {
      discover: async (kind) => (kind === 'workbuddy' && installed ? entry : undefined),
      cancelInstall: async (kind, attemptId) => kind === 'workbuddy' && attemptId === 'download-id',
      install: async (kind) => {
        assert.equal(kind, 'workbuddy');
        installed = true;
        return entry;
      },
      codexStatus: async () => ({ runningPath: '' }),
      selectCodex: async () => false,
      updateCodex: async () => false,
    };

    const service = await startRuntimeService(
      readConfig(
        {},
        {
          version: 1,
          logLevel: 'silent',
          gateway: { port: 0 },
          runtimeConfigPath,
          storage: { dataRoot: folder },
          accounts: [
            {
              tenantId: 'native-mac',
              accountId: 'local-user',
              token: hostToken,
              manageHarnesses: true,
            },
          ],
          agent: { config: { workspaceRoot: join(folder, 'agents') } },
        },
      ),
      { harnessInstallations: installations },
    );
    t.after(async () => {
      await service.stop();
      await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    });

    const binary = join(folder, 'workbuddy-routes');
    await exec(
      'xcrun',
      [
        'swiftc',
        '-target',
        process.arch === 'arm64' ? 'arm64-apple-macos14.0' : 'x86_64-apple-macos14.0',
        'apps/desktop/native/DesktopLocation.swift',
        'apps/desktop/native/DesktopIdentity.swift',
        'apps/desktop/native/DesktopAccounts.swift',
        'apps/desktop/native/DesktopSync.swift',
        'tests/desktop/native-workbuddy.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );

    const requests = [];
    const hh = { postMessage: async (message) => requests.push(message) };
    globalThis.window = Object.assign(new EventTarget(), { webkit: { messageHandlers: { hh } } });
    t.after(() => delete globalThis.window);
    const { client } = await import('../../apps/desktop/dist/renderer/host/chat-client.js');
    await client.cancelHarnessInstall('workbuddy', 'download-id');
    await client.installHarness('workbuddy');
    await client.harnessInstallation('workbuddy');
    await client.profiles('workbuddy');
    await client.profiles('workbuddy', true);
    await client.profiles('workbuddy', 'selection', 'workbuddy');
    await client.startWorkBuddyLogin();
    await client.harnessSetupStatus('workbuddy');
    await client.cancelWorkBuddyLogin();
    assert.equal(requests.length, 9);

    const out = await exec(
      binary,
      [JSON.stringify(requests), service.url, hostToken, nativeDataDir],
      { signal: t.signal },
    );
    assert.match(out.stdout, /native workbuddy bridge passed/);
  },
);
