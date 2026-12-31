import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { distributionRoot } from '../../scripts/dev/distribution.mjs';
import {
  acpEntryIdentity,
  createHarnessInstallations,
  dshDesktopCommands,
  kimiLoginCommand,
  probeHarness,
  probeHarnessVersion,
  traeLoginStatus,
  traeModelStatus,
  workBuddySource,
} from '../../apps/runtime-service/dist/install/harness-tools.js';
import { createDshSetupManager } from '../../apps/runtime-service/dist/install/dsh-setup.js';
import {
  createKimiSetupManager,
  parseKimiLoginDeviceCode,
} from '../../apps/runtime-service/dist/install/kimi-setup.js';
import { kimiRelease } from '../../apps/runtime-service/dist/install/kimi.js';
import {
  applyGeminiAuthEnvironment,
  createGeminiSetupManager,
  readSavedGeminiApiKey,
  saveGeminiApiKey,
  geminiLaunch,
} from '../../apps/runtime-service/dist/install/gemini-setup.js';
import { createWorkBuddySetupManager } from '../../apps/runtime-service/dist/install/workbuddy-setup.js';
import {
  provisionBundledCodex,
  windowsNpmCodexCommands,
} from '../../apps/runtime-service/dist/install/codex.js';
import { piCli } from '../fixtures/pi-cli.mjs';
import { cliFixture, cliName } from '../support/cli-fixture.mjs';
import { codexTarget, writeCodexBinaries } from '../support/codex-package.mjs';

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hh-install-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('environment probe runs only --version without starting an RPC peer', async (t) => {
  const dir = await temporary(t);
  const binary = join(dir, cliName('pi'));
  const trace = join(dir, 'args.json');
  await writeFile(
    binary,
    await cliFixture(
      `require('node:fs').writeFileSync(${JSON.stringify(trace)}, JSON.stringify(process.argv.slice(2))); console.log('1.5.2');`,
    ),
    { mode: 0o700 },
  );
  assert.equal(await probeHarnessVersion({ command: binary, args: [] }), '1.5.2');
  assert.deepEqual(JSON.parse(await readFile(trace, 'utf8')), ['--version']);
});

test('Pi discovery requires the packaged Extension and RPC peer to select a model', async (t) => {
  const dir = await temporary(t);
  const impostor = join(dir, cliName('pi'));
  await writeFile(
    impostor,
    await cliFixture("console.log(process.argv.includes('--help') ? '--mode rpc' : '1.5.2')"),
    { mode: 0o700 },
  );
  assert.equal(await probeHarness('pi', { command: impostor, args: [] }), undefined);
  assert.match(
    await probeHarness('pi', { command: piCli.command, args: piCli.commandArgs }),
    /\d+\.\d+\.\d+/,
  );
});

function acpPeerSource(name, version, trace, agentVersion = '1.0.0') {
  return `
    if (process.argv.includes('--version')) {
      console.log(${JSON.stringify(version)});
    } else if (process.argv.includes('acp') || process.argv.includes('--acp')) {
      require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const request = JSON.parse(line);
        if (request.method !== 'initialize') process.exit(1);
        require('node:fs').appendFileSync(${JSON.stringify(trace)}, 'initialize\\n');
        console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {
          protocolVersion: 1, agentInfo: { name: ${JSON.stringify(name)}, version: ${JSON.stringify(agentVersion)} },
          agentCapabilities: { loadSession: true, mcpCapabilities: { http:true } }
        }}));
      });
    } else process.exit(1);
  `;
}

function acpPeer(name, version, trace, agentVersion = '1.0.0') {
  return cliFixture(acpPeerSource(name, version, trace, agentVersion));
}

test('dsh install reuses a verified prerelease and shares its probe across concurrent requests', async (t) => {
  const dir = await temporary(t);
  const managed = join(dir, 'harnesses/tools/dsh-0.2.1-rc.1-managed');
  const command = join(managed, 'runtime/node_modules/node/bin', cliName('node'));
  const script = join(managed, 'node_modules/@deepseek-ai/dsh/lib/bin.js');
  const trace = join(dir, 'calls');
  await mkdir(dirname(command), { recursive: true });
  await mkdir(dirname(script), { recursive: true });
  await writeFile(script, '');
  await writeFile(command, await acpPeer('deepseek-harness-acp', '0.2.1-rc.1', trace), {
    mode: 0o700,
  });

  const manager = createHarnessInstallations(dir, dir);
  const expected = { command, args: [script], version: '0.2.1-rc.1' };
  assert.equal(await manager.hasEntry('dsh'), true);
  await assert.rejects(stat(trace), { code: 'ENOENT' });
  assert.deepEqual(await manager.discover('dsh', true), expected);
  await writeFile(trace, '');
  const first = manager.install('dsh');
  const attempt = manager.progress()[0];
  assert.equal(attempt.phase, 'preparing');
  assert.equal(attempt.kind, 'dsh');
  const result = await Promise.all([first, manager.install('dsh')]);
  assert.deepEqual(manager.progress(), [{ ...attempt, phase: 'succeeded' }]);
  assert.deepEqual(result, [expected, expected]);
  assert.equal(await readFile(trace, 'utf8'), 'initialize\n');
  assert.equal(manager.installPlans().dsh.privateNode, true);
  assert.equal(manager.installPlans()['qwen-code'].version, '0.30.9');
  assert.equal(manager.installPlans()['qwen-code'].privateNode, true);
  assert.ok((manager.installPlans()['qwen-code'].estimatedBytes ?? 0) > 0);
  assert.equal(manager.installPlans().trae.version, '0.226.0');
  assert.equal(manager.installPlans().trae.privateNode, false);
  assert.equal(manager.installPlans().trae.estimatedBytes, 197_745_345);
  await manager.install('dsh');
  assert.notEqual(manager.progress()[0].attemptId, attempt.attemptId);
});

test('Qwen Code entry identity changes with Qwen settings and credential revisions', async (t) => {
  const dir = await temporary(t);
  const qwenHome = join(dir, 'qwen-home');
  await mkdir(qwenHome, { recursive: true });
  const env = { QWEN_HOME: qwenHome };
  const entry = { command: process.execPath, args: [], version: '0.30.9' };
  const initial = await acpEntryIdentity(entry, { kind: 'qwen-code', env });
  assert.equal(await acpEntryIdentity(entry, { kind: 'qwen-code', env }), initial);
  await writeFile(join(qwenHome, 'settings.json'), JSON.stringify({ model: { name: 'first' } }));
  const afterSettings = await acpEntryIdentity(entry, { kind: 'qwen-code', env });
  assert.notEqual(afterSettings, initial);
  await writeFile(join(qwenHome, 'oauth_creds.json'), JSON.stringify({ access_token: 'token' }));
  const afterCredentials = await acpEntryIdentity(entry, { kind: 'qwen-code', env });
  assert.notEqual(afterCredentials, afterSettings);
  assert.equal(
    await acpEntryIdentity(entry, { kind: 'dsh', env }),
    await acpEntryIdentity(entry, { kind: 'dsh', env }),
  );
});

test('TRAE CLI entry identity changes with TRAE config and credential revisions', async (t) => {
  const dir = await temporary(t);
  const traeHome = join(dir, 'trae-home');
  await mkdir(join(traeHome, 'cli', 'secrets'), { recursive: true });
  const env = { TRAE_HOME: traeHome };
  const entry = { command: process.execPath, args: [], version: '0.226.0' };
  const initial = await acpEntryIdentity(entry, { kind: 'trae', env });
  assert.equal(await acpEntryIdentity(entry, { kind: 'trae', env }), initial);
  await writeFile(join(traeHome, 'traecli.toml'), 'model = "trae-pro"\n');
  const afterConfig = await acpEntryIdentity(entry, { kind: 'trae', env });
  assert.notEqual(afterConfig, initial);
  await writeFile(join(traeHome, 'cli', 'auth.json'), JSON.stringify({ token: 'first' }));
  const afterAuth = await acpEntryIdentity(entry, { kind: 'trae', env });
  assert.notEqual(afterAuth, afterConfig);
  await writeFile(join(traeHome, 'cli', 'secrets', 'traecli_auth.age'), 'encrypted');
  const afterSecret = await acpEntryIdentity(entry, { kind: 'trae', env });
  assert.notEqual(afterSecret, afterAuth);
});

test('TRAE CLI probe uses ACP initialize without requiring a signed-in account', async (t) => {
  const dir = await temporary(t);
  const trace = join(dir, 'calls');
  const peer = join(dir, 'trae-peer.cjs');
  await writeFile(peer, acpPeerSource('traecli-acp', '0.226.0', trace, '0.226.0'));
  assert.equal(await probeHarness('trae', { command: process.execPath, args: [peer] }), '0.226.0');
  assert.equal(await readFile(trace, 'utf8'), 'initialize\n');
});

test('TRAE CLI login and model status distinguish signed out, signed in without access, and available models', async (t) => {
  const dir = await temporary(t);
  const binary = join(dir, cliName('traecli'));
  await writeFile(
    binary,
    await cliFixture(`
      const args = process.argv.slice(2);
      if (args[0] === 'login' && args[1] === 'status') {
        if (process.env.TRAE_TEST_LOGIN === 'signed_in') process.exit(0);
        process.stderr.write('没有本地 TRAE 登录。\\n');
        process.exit(1);
      }
      if (args[0] === 'models' && args[1] === '--json') {
        console.log(process.env.TRAE_TEST_MODELS === 'available' ? '[{"id":"trae-pro"}]' : '[]');
        process.exit(0);
      }
      process.exit(2);
    `),
    { mode: 0o700 },
  );
  const entry = { command: binary, args: [] };
  assert.equal(
    await traeLoginStatus(entry, { ...process.env, TRAE_TEST_LOGIN: 'signed_out' }),
    'signed_out',
  );
  assert.equal(
    await traeLoginStatus(entry, { ...process.env, TRAE_TEST_LOGIN: 'signed_in' }),
    'signed_in',
  );
  assert.equal(
    await traeModelStatus(entry, { ...process.env, TRAE_TEST_MODELS: 'empty' }),
    'unavailable',
  );
  assert.equal(
    await traeModelStatus(entry, { ...process.env, TRAE_TEST_MODELS: 'available' }),
    'available',
  );
});

test('DeepSeek Harness desktop launchers cover the default and registered install locations', () => {
  const localAppData = join('Users', 'fixture', 'AppData', 'Local');
  assert.deepEqual(dshDesktopCommands(localAppData), [
    join(localAppData, 'Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd'),
    join(localAppData, 'deepseek-harness/bin/dsh.cmd'),
  ]);
  assert.deepEqual(dshDesktopCommands(localAppData, ['D:/Apps/DeepSeek Harness']), [
    join(localAppData, 'Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd'),
    join(localAppData, 'deepseek-harness/bin/dsh.cmd'),
    join('D:/Apps/DeepSeek Harness', 'resources/runtime/cli/bin/dsh.cmd'),
  ]);
  assert.deepEqual(
    dshDesktopCommands(localAppData, [join(localAppData, 'Programs/DeepSeek Harness')]),
    [
      join(localAppData, 'Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd'),
      join(localAppData, 'deepseek-harness/bin/dsh.cmd'),
    ],
  );
});

test(
  'Windows dsh discovery uses the DeepSeek Harness desktop dsh.cmd launcher',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const dir = await temporary(t);
    const localAppData = join(dir, 'LocalAppData');
    const bin = join(
      localAppData,
      'Programs',
      'DeepSeek Harness',
      'resources',
      'runtime',
      'cli',
      'bin',
    );
    await mkdir(bin, { recursive: true });
    const trace = join(dir, 'calls');
    const peer = join(dir, 'dsh-peer.cjs');
    await writeFile(peer, acpPeerSource('deepseek-harness-acp', '0.3.0-rc.4', trace));
    const launcher = join(bin, 'dsh.cmd');
    await writeFile(launcher, `@echo off\r\n"${process.execPath}" "${peer}" %*\r\n`);
    const previous = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = localAppData;
    t.after(() => {
      if (previous === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = previous;
    });
    usePath(t, dir);

    const manager = createHarnessInstallations(dir, dir);
    const found = await manager.discover('dsh', true);
    assert.equal(found?.command, launcher);
    assert.deepEqual(found?.args, []);
    assert.equal(found?.version, '0.3.0-rc.4');
    assert.equal(await readFile(trace, 'utf8'), 'initialize\n');
  },
);

test(
  'Windows dsh configure cancellation stops the cmd.exe shim and its long-lived CLI child',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const dir = await temporary(t);
    const pidFile = join(dir, 'pids.json');
    const cli = join(dir, 'dsh-cli.cjs');
    await writeFile(
      cli,
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid, shell: process.ppid })); setInterval(() => {}, 1000);\n`,
    );
    const launcher = join(dir, 'dsh.cmd');
    await writeFile(launcher, `@echo off\r\n"${process.execPath}" "${cli}" %*\r\n`);
    const previousDshHome = process.env.DSH_HOME;
    const previousDeepSeekKey = process.env.DEEPSEEK_API_KEY;
    process.env.DSH_HOME = join(dir, 'dsh-home');
    delete process.env.DEEPSEEK_API_KEY;
    t.after(() => {
      if (previousDshHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previousDshHome;
      if (previousDeepSeekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = previousDeepSeekKey;
    });
    const manager = createDshSetupManager({
      discover: async () => ({ command: launcher, args: [], version: '0.3.0-rc.4' }),
      localRuntime: true,
    });
    t.after(() => manager.dispose());

    const started = await manager.startDshConfigure(true);
    assert.equal(started.status, 'started');
    let pids;
    for (let i = 0; i < 150 && !pids; i++) {
      const text = await readFile(pidFile, 'utf8').catch(() => '');
      if (text) pids = JSON.parse(text);
      else await delay(100);
    }
    assert.ok(pids?.pid && pids?.shell, 'the fixture child did not start');

    assert.equal((await manager.cancelDshConfigure(true)).status, 'cancelled');
    for (const pid of [pids.pid, pids.shell]) {
      let alive = true;
      for (let i = 0; i < 50 && alive; i++) {
        try {
          process.kill(pid, 0);
          await delay(100);
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
          alive = false;
        }
      }
      assert.equal(alive, false, `process ${pid} is still running after cancel`);
    }
  },
);

function usePath(t, ...directories) {
  const previous = process.env.PATH;
  process.env.PATH = directories.join(delimiter);
  t.after(() => {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  });
}

test('discovery reuses an earlier managed CLI and keeps Runtime credentials out of probes', async (t) => {
  const dir = await temporary(t);
  usePath(t, dir);
  const original = process.env.HH_INSTALL_TEST_SECRET;
  process.env.HH_INSTALL_TEST_SECRET = 'fixture';
  t.after(() => {
    if (original === undefined) delete process.env.HH_INSTALL_TEST_SECRET;
    else process.env.HH_INSTALL_TEST_SECRET = original;
  });
  const bin = join(
    dir,
    'harnesses',
    'tools',
    'opencode-1.19.4-managed',
    'node_modules',
    'opencode-ai',
    'bin',
  );
  await mkdir(bin, { recursive: true });
  const command = join(bin, 'opencode.exe');
  await writeFile(
    command,
    await cliFixture(
      "if(process.env.HH_INSTALL_TEST_SECRET)process.exit(1);console.log(process.argv.includes('--version') ? '1.19.4' : 'serve')",
    ),
    { mode: 0o700 },
  );
  const manager = createHarnessInstallations(dir, dir);
  assert.deepEqual(await manager.discover('opencode', false, undefined, 'http'), {
    command,
    args: [],
    version: '1.19.4',
  });
});

test('OpenCode discovery checks v-prefixed versions with the matching protocol and skips unusable CLIs', async (t) => {
  const dir = await temporary(t);
  usePath(t, dir);
  async function opencode(version, { acp = false } = {}) {
    const bin = join(
      dir,
      'harnesses',
      'tools',
      'opencode-' + version + '-managed',
      'node_modules',
      version.startsWith('1.') ? 'opencode-ai' : '@opencode/cli',
      'bin',
    );
    await mkdir(bin, { recursive: true });
    const command = join(bin, 'opencode.exe');
    const trace = join(bin, 'calls');
    const binary = acp
      ? await acpPeer('OpenCode', 'opencode v' + version, trace, version)
      : await cliFixture(`
          require('node:fs').appendFileSync(${JSON.stringify(trace)}, JSON.stringify(process.argv.slice(2)) + '\\n');
          console.log(process.argv.includes('--version') ? 'opencode v${version}' : 'serve');
        `);
    await writeFile(command, binary, { mode: 0o700 });
    return {
      command,
      calls: async () => new Set((await readFile(trace, 'utf8')).trim().split('\n')),
    };
  }
  // Discovery tries the newer directories first. A version banner alone does not prove ACP support.
  const unsupported = await opencode('3.0.0');
  const broken = await opencode('2.4.6');
  const acp = await opencode('2.4.5', { acp: true });
  const http = await opencode('1.19.4');
  const local = { command: broken.command, args: [] };
  assert.equal(await probeHarnessVersion(local), '2.4.6');
  assert.equal(await probeHarness('opencode', local), undefined);
  const manager = createHarnessInstallations(dir, dir);
  const expected = { command: acp.command, args: [], version: '2.4.5' };
  assert.deepEqual(await manager.discover('opencode'), expected);
  assert.deepEqual(await manager.discover('opencode', true), expected);
  assert.deepEqual(await manager.install('opencode'), expected);
  // Saved HTTP profiles still need a 1.x CLI. Never run serve --help on newer versions.
  assert.deepEqual(await manager.discover('opencode', false, undefined, 'http'), {
    command: http.command,
    args: [],
    version: '1.19.4',
  });
  assert.deepEqual([...(await unsupported.calls())], ['["--version"]', '["acp"]']);
  assert.deepEqual([...(await broken.calls())], ['["--version"]', '["acp"]']);
  assert.ok((await http.calls()).has('["serve","--help"]'));

  // A newer CLI is usable if its peer still confirms the expected protocol and tools.
  const compatible = await opencode('3.0.1', { acp: true });
  const future = { command: compatible.command, args: [], version: '3.0.1' };
  assert.deepEqual(await manager.discover('opencode', false, undefined, 'acp'), future);
  assert.deepEqual(await manager.install('opencode'), future);
});

test('OpenCode follows PATH across protocol changes before trying aliases or managed installs', async (t) => {
  const dir = await temporary(t);
  const first = join(dir, 'first');
  const second = join(dir, 'second');
  const managed = join(dir, 'harnesses/tools/opencode-2.x-managed/node_modules/@opencode/cli/bin');
  for (const bin of [first, second, managed]) await mkdir(bin, { recursive: true });
  const trace = join(dir, 'calls');
  const legacy = join(second, cliName('opencode'));
  const alias = join(first, cliName('opencode2'));
  const modern = join(first, cliName('opencode'));
  await writeFile(
    legacy,
    await cliFixture("console.log(process.argv.includes('--version') ? '1.19.6' : 'serve')"),
    { mode: 0o700 },
  );
  await writeFile(alias, await acpPeer('OpenCode', '2.5.1', trace, '2.5.1'), { mode: 0o700 });
  await writeFile(
    join(managed, 'opencode.exe'),
    await acpPeer('OpenCode', '2.6.0', trace, '2.6.0'),
    { mode: 0o700 },
  );
  usePath(t, first, second);
  const manager = createHarnessInstallations(dir, dir);
  assert.equal((await manager.discover('opencode', true)).command, legacy);
  assert.equal((await manager.install('opencode')).command, legacy);
  await assert.rejects(stat(trace), { code: 'ENOENT' });
  assert.equal((await manager.discover('opencode', false, undefined, 'acp')).command, alias);
  await writeFile(modern, await acpPeer('OpenCode', '2.4.6', trace, '2.4.6'), { mode: 0o700 });
  assert.equal((await manager.discover('opencode')).command, modern);
  assert.equal((await manager.discover('opencode', false, undefined, 'http')).command, legacy);
  process.env.PATH = [second, first].join(delimiter);
  assert.equal((await manager.discover('opencode')).command, legacy);
});

test('OpenCode reuses the installed 2.x package and reports the actual CLI version after restart', async (t) => {
  const dir = await temporary(t);
  usePath(t, dir);
  const bin = join(dir, 'harnesses/tools/opencode-2.x-managed/node_modules/@opencode/cli/bin');
  await mkdir(bin, { recursive: true });
  const command = join(bin, 'opencode.exe');
  const version = '2.5.1';
  await writeFile(command, await acpPeer('OpenCode', version, join(dir, 'calls'), version), {
    mode: 0o700,
  });
  const expected = { command, args: [], version };
  const manager = createHarnessInstallations(dir, dir);
  assert.deepEqual(await manager.install('opencode'), expected);
  assert.deepEqual(await createHarnessInstallations(dir, dir).discover('opencode', true), expected);
});

test('a failed bundled installation preserves the old CLI and a later corrected install succeeds', async (t) => {
  const dir = await temporary(t);
  const resources = join(dir, 'resources');
  const source = join(resources, 'codex-cli');
  const old = await writeCodexBinaries(join(dir, 'codex-cli', '0.1.0', 'bin'), '0.1.0');
  const target = join(dir, 'codex-cli', process.platform === 'darwin' ? codexTarget : '', '0.2.0');
  const manager = createHarnessInstallations(dir, resources);
  const version = '0.2.0';
  await writeCodexBinaries(join(source, 'bin'), version);
  await writeFile(
    join(source, 'codex-package.json'),
    JSON.stringify({ target: codexTarget, version }),
  );
  await writeFile(
    join(resources, 'codex-distribution.json'),
    JSON.stringify({ distribution: 'hi-harness', mode: 'bundled', target: codexTarget, version }),
  );
  await writeFile(
    join(source, 'bin', cliName('codex-code-mode-host')),
    await cliFixture('process.exit(1)'),
    { mode: 0o700 },
  );
  await assert.rejects(provisionBundledCodex(dir, resources), /codex_bundle_probe_failed/);
  await assert.rejects(stat(target), { code: 'ENOENT' });
  assert.equal((await manager.discover('codex')).command, old);
  await writeCodexBinaries(join(source, 'bin'), version);
  await provisionBundledCodex(dir, resources);
  assert.equal((await manager.install('codex')).command, join(target, 'bin', cliName('codex')));
  assert.equal(
    await readFile(join(target, 'codex-package.json'), 'utf8'),
    await readFile(join(source, 'codex-package.json'), 'utf8'),
  );
});

test('Windows npm Codex covers nested, hoisted and bundled native binaries without a shell shim', async (t) => {
  const dir = await temporary(t);
  const prefix = join(dir, 'npm prefix');
  const scope = join(prefix, 'node_modules/@openai');
  const paths = [...windowsNpmCodexCommands(['relative', prefix, prefix], {}, 'x64')];
  for (const root of ['codex/node_modules/@openai/codex-win32-x64', 'codex-win32-x64', 'codex']) {
    assert.ok(paths.includes(join(scope, root, 'vendor/x86_64-pc-windows-msvc/bin/codex.exe')));
  }
  assert.ok(paths.includes(join(scope, 'codex/vendor/x86_64-pc-windows-msvc/codex/codex.exe')));
  assert.ok(paths.every((path) => path.startsWith(prefix) && path.endsWith('codex.exe')));
  const arm = [...windowsNpmCodexCommands([], { npm_config_prefix: prefix }, 'arm64')];
  assert.ok(
    arm.includes(join(scope, 'codex-win32-arm64/vendor/aarch64-pc-windows-msvc/bin/codex.exe')),
  );
  assert.ok(!arm.some((path) => path.includes('x86_64')));
  const exe = join(
    dir,
    'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
  );
  const native = await writeCodexBinaries(dirname(exe), '0.2.0');
  if (exe !== native) await copyFile(native, exe);
  const matches = [];
  for (const command of windowsNpmCodexCommands([], { APPDATA: dir }, 'x64')) {
    const version = await probeHarness('codex', { command, args: [] });
    if (version) matches.push({ command, version });
  }
  assert.deepEqual(matches, [{ command: exe, version: '0.2.0' }]);
});

test(
  'Windows discovers npm codex.exe after an incomplete PATH entry and never runs codex.cmd',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const dir = await temporary(t);
    const prefix = join(dir, 'npm prefix');
    const bad = await writeCodexBinaries(join(dir, 'bad'), '0.1.0');
    await rm(join(dirname(bad), 'codex-code-mode-host.exe'));
    const [npm] = windowsNpmCodexCommands([prefix]);
    await writeCodexBinaries(dirname(npm), '0.2.0');
    const shim = join(prefix, 'codex.cmd');
    const trace = join(dir, 'shim-called');
    await writeFile(shim, '@echo off\r\necho shim > "' + trace + '"\r\n');
    await writeFile(join(dir, 'desktop-settings.json'), JSON.stringify({ chosenCodexPath: shim }));
    usePath(t, dirname(bad), '"' + prefix + '"');
    const manager = createHarnessInstallations(dir, dir);
    assert.equal((await manager.discover('codex', true))?.command, npm);
    assert.equal((await manager.discover('codex'))?.command, npm);
    assert.equal((await manager.codexStatus(true)).runningPath, npm);
    await assert.rejects(stat(trace), { code: 'ENOENT' });
  },
);

test('a trusted Windows picker can select an unlisted exe and failed probes preserve the active CLI', async (t) => {
  const dir = await temporary(t);
  usePath(t, dir);
  const pickerToken = 'a'.repeat(64);
  const manager = createHarnessInstallations(
    dir,
    dir,
    {},
    {
      windowsCodexPickerToken: pickerToken,
      darwinLoginPathDirs: async () => [],
    },
  );
  const cache = join(dir, 'harnesses', 'codex-entry.json');
  async function fixture(name, source) {
    const bin = join(dir, name);
    const native = await writeCodexBinaries(bin, '0.1.0', source);
    const exe = join(bin, 'codex.exe');
    if (native !== exe) await copyFile(native, exe);
    return exe;
  }
  const selected = await fixture('manual CLI');
  const marker = join(dir, 'not-authorized');
  const untrusted = await fixture(
    'untrusted',
    'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "ran")',
  );
  const shim = join(dir, 'codex.cmd');
  await copyFile(untrusted, shim);
  await assert.rejects(manager.selectCodex(untrusted), /harness_unknown_entry/);
  await assert.rejects(manager.selectCodex(untrusted, 'b'.repeat(64)), /harness_unknown_entry/);
  await assert.rejects(
    createHarnessInstallations(dir, dir).selectCodex(untrusted, pickerToken),
    /harness_unknown_entry/,
  );
  await assert.rejects(manager.selectCodex(shim, pickerToken), /harness_unknown_entry/);
  await assert.rejects(stat(marker), { code: 'ENOENT' });
  assert.equal(await manager.selectCodex(selected, pickerToken), true);
  assert.equal((await manager.discover('codex')).command, selected);
  const saved = await readFile(cache, 'utf8');
  const incomplete = await fixture('missing helper');
  await rm(join(dirname(incomplete), cliName('codex-code-mode-host')));
  const invalid = await fixture('wrong version', 'console.log("other-cli 0.1.0")');
  const broken = await fixture(
    'bad server',
    'if (process.argv.includes("app-server")) process.exit(1); console.log("codex-cli 0.1.0")',
  );
  for (const path of ['relative.exe', invalid, incomplete, broken]) {
    await assert.rejects(manager.selectCodex(path, pickerToken), /harness_unknown_entry/);
    assert.equal(await readFile(cache, 'utf8'), saved);
    assert.equal((await manager.discover('codex')).command, selected);
  }
});

test('Codex reuses a verified CLI across managers and discovers a replacement when it disappears', async (t) => {
  const dir = await temporary(t);
  const cache = join(dir, 'harnesses', 'codex-entry.json');
  await mkdir(join(dir, 'harnesses'));
  const previous = await writeCodexBinaries(join(dir, 'first', 'bin'), '0.1.0');
  const replacement = await writeCodexBinaries(join(dir, 'second', 'bin'), '0.2.0');
  await writeFile(cache, JSON.stringify({ lastVerified: previous, fallback: replacement }));
  assert.equal((await createHarnessInstallations(dir, dir).discover('codex')).command, previous);
  await rm(previous);
  const manager = createHarnessInstallations(dir, dir);
  const [a, b] = await Promise.all([manager.discover('codex'), manager.discover('codex')]);
  assert.deepEqual(a, b);
  assert.equal(a.command, replacement);
  assert.equal(JSON.parse(await readFile(cache, 'utf8')).lastVerified, replacement);
});

test(
  'a saved managed Codex from the other Mac architecture does not shadow a matching legacy install',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = await temporary(t);
    const other = process.arch === 'arm64' ? 'x86_64-apple-darwin' : 'aarch64-apple-darwin';
    const wrong = await writeCodexBinaries(join(dir, 'codex-cli', other, '0.3.0', 'bin'), '0.3.0');
    const legacy = join(dir, 'codex-cli', '0.1.0');
    const good = await writeCodexBinaries(join(legacy, 'bin'), '0.1.0');
    await writeFile(
      join(legacy, 'codex-package.json'),
      JSON.stringify({ target: codexTarget, version: '0.1.0' }),
    );
    const newer = join(dir, 'codex-cli', '0.2.0');
    await writeCodexBinaries(join(newer, 'bin'), '0.2.0');
    await writeFile(
      join(newer, 'codex-package.json'),
      JSON.stringify({ target: other, version: '0.2.0' }),
    );
    await mkdir(join(dir, 'harnesses'));
    await writeFile(
      join(dir, 'harnesses', 'codex-entry.json'),
      JSON.stringify({ selected: wrong }),
    );
    assert.equal((await createHarnessInstallations(dir, dir).discover('codex')).command, good);
  },
);

function workBuddyScript(dir, scenario, version) {
  const fixture = new URL(
    '../../packages/harness-driver-workbuddy/tests/fixtures/codebuddy.mjs',
    import.meta.url,
  );
  return `
    if (process.argv.includes('--version')) {
      console.log(${JSON.stringify(version)});
      process.exit(0);
    }
    process.argv.splice(2, 0, ${JSON.stringify(dir)}, ${JSON.stringify(scenario)});
    void import(${JSON.stringify(fixture.href)});
  `;
}

test('WorkBuddy discovers previous managed versions and verifies domestic login support without signing in', async (t) => {
  const dir = await temporary(t);
  const script = join(
    dir,
    'harnesses/tools/workbuddy-2.191.3-managed/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy',
  );
  await mkdir(dirname(script), { recursive: true });
  const entry = { command: process.execPath, args: [script] };
  await writeFile(script, "console.log('2.191.3')");
  assert.equal(await probeHarness('workbuddy', entry), undefined);
  await writeFile(script, workBuddyScript(dir, 'international', '2.191.3'));
  assert.equal(await probeHarness('workbuddy', entry), undefined);
  await writeFile(script, workBuddyScript(dir, 'login-npm', '2.191.3'));
  const manager = createHarnessInstallations(dir, dir);
  const expected = { ...entry, version: '2.191.3' };
  assert.deepEqual(await manager.discover('workbuddy', true), expected);
  assert.equal(await readFile(join(dir, 'methods'), 'utf8'), 'initialize\ninitialize\n');
});

test('WorkBuddy cancels only the active npm transfer and never publishes the partial release', async (t) => {
  const dir = await temporary(t);
  const npmCli = join(dir, 'npm-cli.cjs');
  await writeFile(
    npmCli,
    `
    process.send({ type: 'download', received: 2048, remaining: 6144, platform: false });
    setTimeout(() => process.exit(1), 10000);
  `,
  );
  const manager = createHarnessInstallations(dir, dir, {}, { npmCli });
  const cancelled = assert.rejects(manager.install('workbuddy'), /harness_install_cancelled/);
  await t.waitFor(() => assert.equal(manager.progress()[0]?.cancellable, true));
  const attempt = manager.progress()[0];
  assert.equal(attempt.phase, 'downloading');
  assert.equal(attempt.download.receivedBytes, 2048);
  assert.equal(await manager.cancelInstall('workbuddy', 'stale'), false);
  assert.equal(await manager.cancelInstall('workbuddy', attempt.attemptId), true);
  await cancelled;
  assert.equal(manager.progress()[0].phase, 'cancelled');
  await assert.rejects(stat(join(dir, 'harnesses/tools/workbuddy-releases.json')), {
    code: 'ENOENT',
  });
});

test('WorkBuddy resolves npm latest on each install and keeps the working CLI if the next release fails its probe', async (t) => {
  const dir = await temporary(t);
  const npmCli = join(dir, 'npm-cli.cjs');
  const tag = join(dir, 'latest');
  const calls = join(dir, 'installs');
  await writeFile(
    npmCli,
    `
    const fs = require('node:fs');
    const path = require('node:path');
    const args = process.argv.slice(2);
    require('node:assert/strict').equal(args[0], 'install');
    fs.appendFileSync(${JSON.stringify(calls)}, args.at(-1) + '\\n');
    const bin = path.join(args[args.indexOf('--prefix') + 1], 'node_modules/@tencent-ai/codebuddy-code/bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.copyFileSync(${JSON.stringify(tag)}, path.join(bin, 'codebuddy'));
  `,
  );
  const manager = createHarnessInstallations(dir, dir, {}, { npmCli });
  await writeFile(tag, workBuddyScript(dir, 'login-npm', '2.191.3'));
  const install = () => manager.install('workbuddy');
  const plan = manager.installPlans().workbuddy;
  assert.equal(plan.version, undefined);
  assert.equal(plan.privateNode, false);
  const firstInstall = install();
  const attempt = manager.progress()[0];
  assert.equal(attempt.kind, 'workbuddy');
  assert.equal(attempt.phase, 'preparing');
  const [first, concurrent] = await Promise.all([firstInstall, install()]);
  assert.deepEqual(manager.progress(), [{ ...attempt, phase: 'succeeded' }]);
  assert.equal(first.version, '2.191.3');
  assert.deepEqual(concurrent, first);
  await writeFile(tag, workBuddyScript(dir, 'login-npm', '2.192.0'));
  assert.deepEqual(await manager.discover('workbuddy'), first);
  const updated = await install();
  assert.equal(updated.version, '2.192.0');
  assert.deepEqual(
    await createHarnessInstallations(dir, dir).findWorkBuddySource(workBuddySource(first)),
    first,
  );
  assert.deepEqual(await install(), updated);
  await writeFile(
    tag,
    "if (!__dirname.includes('.download-')) process.exit(1);" +
      workBuddyScript(dir, 'login-npm', '2.193.0'),
  );
  await assert.rejects(install(), /harness_install_probe_failed/);
  assert.equal(manager.progress()[0].phase, 'failed');
  assert.equal(manager.progress()[0].errorCode, 'harness_install_probe_failed');
  assert.deepEqual(await manager.discover('workbuddy'), updated);
  assert.equal(await probeHarness('workbuddy', updated), updated.version);
  await writeFile(tag, workBuddyScript(dir, 'international', '3.0.0'));
  await assert.rejects(install(), /harness_install_probe_failed/);
  assert.deepEqual(await createHarnessInstallations(dir, dir).discover('workbuddy'), updated);
  assert.equal(await readFile(calls, 'utf8'), '@tencent-ai/codebuddy-code@latest\n'.repeat(5));
});

async function blockedWorkBuddyProbe(t) {
  const dir = await temporary(t);
  const path = join(
    dir,
    'harnesses/tools/workbuddy-latest-managed/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy',
  );
  await mkdir(dirname(path), { recursive: true });
  const ready = join(dir, 'started');
  const release = join(dir, 'release');
  await writeFile(
    path,
    `
    if(process.argv.includes('--version')) {
      const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(ready)},'');
      const until = Date.now()+3500;
      while (!fs.existsSync(${JSON.stringify(release)}) && Date.now()<until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
    }
  ` + workBuddyScript(dir, 'normal', '2.190.0'),
  );
  const manager = createHarnessInstallations(dir, dir);
  const source = workBuddySource({ command: process.execPath, args: [path] });
  return {
    manager,
    source,
    async replace() {
      await t.waitFor(() => stat(ready));
      await writeFile(path, workBuddyScript(dir, 'normal', '2.191.0'));
    },
    release: () => writeFile(release, ''),
  };
}

test('WorkBuddy in-flight status returns the new script revision and preserves its cached probe', async (t) => {
  const { manager, replace, release } = await blockedWorkBuddyProbe(t);
  const old = manager.discover('workbuddy', true);
  try {
    await replace();
    assert.equal((await manager.discover('workbuddy', true)).version, '2.191.0');
  } finally {
    await release();
  }
  assert.equal((await old)?.version, '2.191.0');
  assert.equal((await manager.discover('workbuddy', true)).version, '2.191.0');
});

test('WorkBuddy rechecks the original session source when its script changes mid-probe', async (t) => {
  const { manager, source, replace, release } = await blockedWorkBuddyProbe(t);
  const pending = manager.findWorkBuddySource(source);
  try {
    await replace();
  } finally {
    await release();
  }
  const current = await pending;
  assert.equal(current?.version, '2.191.0');
  assert.equal(workBuddySource(current), source);
});

test('WorkBuddy cancellation stops a superseded status probe without returning a replacement', async (t) => {
  const { manager, replace, release } = await blockedWorkBuddyProbe(t);
  const controller = new AbortController();
  const pending = manager.discover('workbuddy', true, controller.signal);
  try {
    await replace();
    controller.abort();
    assert.equal(await pending, undefined);
  } finally {
    await release();
  }
  assert.equal((await manager.discover('workbuddy', true)).version, '2.191.0');
});

test('WorkBuddy setup rechecks existing credentials without login and discards a superseded login', async (t) => {
  const dir = await temporary(t);
  const script = fileURLToPath(
    new URL(
      '../../packages/harness-driver-workbuddy/tests/fixtures/codebuddy.mjs',
      import.meta.url,
    ),
  );
  let scenario = 'partial';
  let invalidations = 0;
  const manager = () => {
    const setup = createWorkBuddySetupManager({
      localRuntime: true,
      discover: async () => ({
        command: process.execPath,
        args: [script, dir, scenario],
        version: '2.191.0',
      }),
      invalidate: async () => {
        invalidations++;
      },
    });
    t.after(() => setup.dispose());
    return setup;
  };
  const setup = manager();
  assert.equal((await setup.start()).status, 'completed');
  assert.equal((await manager().status()).modelReady, true);
  scenario = 'login-wait';
  assert.equal((await setup.status()).modelReady, false);
  assert.ok(!(await readFile(join(dir, 'methods'), 'utf8')).includes('authenticate'));
  assert.equal((await setup.start()).status, 'started');
  scenario = 'login-npm';
  const current = await setup.status();
  assert.equal(current.modelReady, false);
  assert.equal(current.actionPending, false);
  assert.equal(invalidations, 1);
  scenario = 'external';
  assert.equal((await setup.start()).status, 'started');
  await t.waitFor(async () => assert.equal((await setup.status()).modelReady, true));
  assert.equal(invalidations, 2);
});

test('Antigravity discovery requires an ACP peer handshake', async (t) => {
  const dir = await temporary(t);
  const impostor = join(dir, cliName('agy'));
  await writeFile(impostor, await cliFixture("console.log('1.5.26')"), { mode: 0o700 });
  assert.equal(await probeHarness('antigravity', { command: impostor, args: [] }), undefined);

  const mockAcp = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-antigravity/tests/fixtures/mock-acp.mjs',
  );
  assert.equal(
    await probeHarness('antigravity', { command: process.execPath, args: [mockAcp, 'acp'] }),
    '1.5.27',
  );
});

test('Gemini discovery requires an ACP peer handshake', async (t) => {
  const dir = await temporary(t);
  const impostor = join(dir, cliName('gemini'));
  await writeFile(impostor, await cliFixture("console.log('0.73.0')"), { mode: 0o700 });
  assert.equal(await probeHarness('gemini', { command: impostor, args: [] }), undefined);

  const mockAcp = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-gemini/tests/fixtures/mock-acp.mjs',
  );
  assert.equal(
    await probeHarness('gemini', { command: process.execPath, args: [mockAcp, '--acp'] }),
    '0.73.0',
  );
});

test('Claude Code prefers a working PATH entry and falls back to a verified managed installation', async (t) => {
  const dir = await temporary(t);
  usePath(t, dir);
  const impostor = join(dir, cliName('claude'));
  await writeFile(impostor, await cliFixture("console.log('2.1.337 (Claude Code)')"), {
    mode: 0o700,
  });
  assert.equal(await probeHarness('claude-code', { command: impostor, args: [] }), undefined);

  const mockClaude = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-claude-code/tests/fixtures/mock-claude.mjs',
  );
  assert.equal(
    await probeHarness('claude-code', { command: process.execPath, args: [mockClaude] }),
    '2.1.337',
  );
  const cli = await cliFixture(`import(${JSON.stringify(pathToFileURL(mockClaude).href)})`);
  const managed = join(
    dir,
    'harnesses/tools/claude-code-2.1.337-managed/node_modules/@anthropic-ai/claude-code/bin/claude.exe',
  );
  await mkdir(dirname(managed), { recursive: true });
  await writeFile(managed, cli, { mode: 0o700 });
  const manager = createHarnessInstallations(dir, dir);
  const expected = { command: managed, args: [], version: '2.1.337' };
  assert.deepEqual(await manager.discover('claude-code', true), expected);
  assert.deepEqual(await manager.install('claude-code'), expected);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(distributionRoot, 'dist/desktop.js'), 'inspect-onboarding-harnesses', dir, dir],
    { env: { ...process.env, HOME: dir, USERPROFILE: dir } },
  );
  const early = JSON.parse(stdout);
  assert.equal(early['claude-code'], true);
  assert.equal(typeof early.antigravity, 'boolean');
  assert.equal(typeof early.gemini, 'boolean');
  assert.equal(typeof early.workbuddy, 'boolean');
  assert.deepEqual(early.installPlans, manager.installPlans());
  assert.equal(
    early.claudeCodeLoginCommand,
    (process.platform === 'win32' ? '& ' : '') + `'${managed}' auth login`,
  );
  await writeFile(impostor, cli);
  assert.deepEqual(await manager.install('claude-code'), { ...expected, command: impostor });
});

async function geminiCatalog(t, beforeReply) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const key = req.headers['x-goog-api-key'];
    requests.push(key);
    await beforeReply?.(key);
    if (!req.url.startsWith('/v1beta/models?') || !key || key === 'rejected-by-server') {
      res.writeHead(401).end();
      return;
    }
    if (key === 'invalid-response') {
      res.writeHead(200).end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        models: [
          { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
        ],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const old = process.env.GEMINI_API_BASE_URL;
  process.env.GEMINI_API_BASE_URL = 'http://127.0.0.1:' + server.address().port;
  t.after(() => {
    if (old === undefined) delete process.env.GEMINI_API_BASE_URL;
    else process.env.GEMINI_API_BASE_URL = old;
    server.close();
  });
  return requests;
}

async function antigravitySetup(t, beforeReply) {
  const requests = await geminiCatalog(t, beforeReply);
  const directory = await temporary(t);
  const mock = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-antigravity/tests/fixtures/mock-acp.mjs',
  );
  const priorUrl = process.env.GOOGLE_GEMINI_BASE_URL;
  const priorKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  process.env.GOOGLE_GEMINI_BASE_URL = process.env.GEMINI_API_BASE_URL;
  t.after(() => {
    if (priorUrl === undefined) delete process.env.GOOGLE_GEMINI_BASE_URL;
    else process.env.GOOGLE_GEMINI_BASE_URL = priorUrl;
    if (priorKey !== undefined) process.env.GEMINI_API_KEY = priorKey;
  });
  return { directory, mock, requests };
}

test(
  'A pending key verification cannot undo a clear or replace a newer save',
  { timeout: 15000 },
  async (t) => {
    const gates = new Map();
    const { directory, mock } = await antigravitySetup(t, async (key) => {
      const gate = gates.get(key);
      if (gate) {
        gate.started.resolve();
        await gate.release.promise;
      }
    });
    let invalidated = 0;
    const manager = createGeminiSetupManager({
      directory,
      kind: 'antigravity',
      localRuntime: true,
      invalidate: async () => {
        invalidated++;
      },
      discover: async () => ({ command: process.execPath, args: [mock, 'acp'], version: '1.5.26' }),
    });
    for (const action of [{ clear: true }, { apiKey: 'newest-key' }]) {
      const apiKey = action.clear ? 'prior-to-clear' : 'prior-to-save';
      const gate = { started: Promise.withResolvers(), release: Promise.withResolvers() };
      gates.set(apiKey, gate);
      const pending = manager.configure({ apiKey }, true);
      try {
        await gate.started.promise;
        assert.equal((await manager.configure(action, true)).status, 'completed');
      } finally {
        gate.release.resolve();
      }
      const previous = await pending;
      assert.equal(await readSavedGeminiApiKey(directory, 'antigravity'), action.apiKey);
      assert.equal(previous.status, 'cancelled');
    }
    assert.equal(invalidated, 2);
  },
);

test(
  'a committed save or clear stays completed when a later key is rejected',
  { timeout: 15000 },
  async (t) => {
    const { directory, mock } = await antigravitySetup(t);
    for (const input of [{ apiKey: 'first' }, { clear: true }]) {
      const written = Promise.withResolvers();
      const release = Promise.withResolvers();
      const manager = createGeminiSetupManager({
        directory,
        kind: 'antigravity',
        localRuntime: true,
        discover: async () => ({
          command: process.execPath,
          args: [mock, 'acp'],
          version: '1.5.31',
        }),
        invalidate: async () => {
          written.resolve();
          await release.promise;
        },
      });
      const pending = manager.configure(input, true);
      try {
        await written.promise;
        const failed = await manager.configure({ apiKey: 'rejected-by-server' }, true);
        assert.equal(failed.status, 'failed');
      } finally {
        release.resolve();
      }
      assert.equal((await pending).status, 'completed');
      assert.equal(await readSavedGeminiApiKey(directory, 'antigravity'), input.apiKey);
    }
  },
);

test('credential corruption during verification leaves the file intact until an explicit reset', async (t) => {
  const damaged = Buffer.from('{"api-key":');
  const { directory, mock } = await antigravitySetup(t, async () => {
    await writeFile(file, damaged);
  });
  const file = join(directory, 'auth', 'antigravity.json');
  await mkdir(dirname(file), { recursive: true });
  let invalidated = 0;
  const manager = createGeminiSetupManager({
    directory,
    kind: 'antigravity',
    localRuntime: true,
    discover: async () => ({ command: process.execPath, args: [mock, 'acp'], version: '1.5.31' }),
    invalidate: async () => {
      invalidated++;
    },
  });
  const result = await manager.configure({ apiKey: 'valid' }, true);
  assert.equal(result.status, 'failed');
  assert.equal(result.setup.savedCredentialUnreadable, true);
  assert.equal(invalidated, 0);
  assert.deepEqual(await readFile(file), damaged);
  assert.equal((await manager.configure({ clear: true }, true)).status, 'completed');
  assert.equal(invalidated, 1);
});

test('Antigravity key probes leave the host ACP login alone on failure, save, status and clear', async (t) => {
  const { directory, mock } = await antigravitySetup(t);
  const home = join(directory, 'host');
  const cache = join(home, '.gemini', 'antigravity-cli', 'cache');
  await mkdir(cache, { recursive: true });
  const path = join(cache, 'acp-auth-state.json');
  const login = JSON.stringify({ methodId: 'oauth-personal' });
  await writeFile(path, login);
  for (const [name, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    MOCK_REQUIRE_GEMINI_AUTH: 'probe',
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const create = () =>
    createGeminiSetupManager({
      directory,
      kind: 'antigravity',
      localRuntime: true,
      discover: async () => ({ command: process.execPath, args: [mock, 'acp'], version: '1.5.31' }),
      invalidate: async () => {},
    });
  const manager = create();
  assert.equal((await manager.configure({ apiKey: 'rejected-by-server' }, true)).status, 'failed');
  assert.equal(await readFile(path, 'utf8'), login);
  assert.equal((await manager.configure({ apiKey: 'valid' }, true)).status, 'completed');
  assert.equal((await create().status('antigravity', true)).apiKeyVerified, true);
  await manager.configure({ clear: true }, true);
  assert.equal(await readFile(path, 'utf8'), login);
});

test('Antigravity verifies its own API key and clearing restores the original CLI environment', async (t) => {
  const { directory, mock, requests } = await antigravitySetup(t);
  await saveGeminiApiKey(directory, 'other-secret');
  let invalidated = 0;
  const manager = createGeminiSetupManager({
    directory,
    kind: 'antigravity',
    localRuntime: true,
    invalidate: async () => {
      invalidated++;
    },
    discover: async (kind) => {
      assert.equal(kind, 'antigravity');
      return { command: process.execPath, args: [mock, 'acp'], version: '1.5.26' };
    },
  });
  await assert.rejects(manager.status('antigravity', false), { code: 'forbidden' });
  await assert.rejects(manager.configure({ apiKey: 'forbidden' }, false), { code: 'forbidden' });
  assert.equal((await manager.status('antigravity', true)).maskedCredential, undefined);
  const key = 'local-antigravity-credential';
  const saved = await manager.configure({ apiKey: key }, true);
  assert.equal(saved.status, 'completed');
  assert.equal(saved.setup.kind, 'antigravity');
  assert.equal(saved.setup.apiKeyVerified, true);
  assert.equal(saved.setup.modelReady, false);
  assert.equal(saved.setup.maskedCredential, 'loca••••tial');
  assert.ok(!JSON.stringify(saved).includes(key));
  const rejected = await manager.configure({ apiKey: 'rejected-by-server' }, true);
  assert.equal(rejected.status, 'failed');
  assert.equal(await readSavedGeminiApiKey(directory, 'antigravity'), key);
  assert.equal(invalidated, 1);
  const original = { HOME: join(directory, 'my-home'), GEMINI_API_KEY: 'ambient' };
  const config = join(original.HOME, '.gemini', 'antigravity-cli', 'settings.json');
  const rules = JSON.stringify({
    permissions: { deny: ['command(*)'] },
    sandbox: { enabled: true },
  });
  await mkdir(dirname(config), { recursive: true });
  await writeFile(config, rules);
  const launch = await geminiLaunch('antigravity', original, directory, key);
  assert.equal(launch.env.GEMINI_API_KEY, key);
  assert.equal(launch.env.HOME, original.HOME);
  assert.equal(original.GEMINI_API_KEY, 'ambient');
  assert.equal(saved.setup.configHome, join(homedir(), '.gemini'));
  assert.equal(launch.useGeminiApiKey, true);
  assert.equal(await readFile(config, 'utf8'), rules);
  const cleared = await manager.configure({ clear: true }, true);
  assert.equal(cleared.setup.maskedCredential, undefined);
  assert.equal(await readSavedGeminiApiKey(directory, 'antigravity'), undefined);
  assert.deepEqual(await geminiLaunch('antigravity', original, directory), { env: original });
  assert.equal(await readSavedGeminiApiKey(directory), 'other-secret');
  assert.equal(invalidated, 2);
  assert.deepEqual(requests, [key, 'rejected-by-server']);
});

test('Gemini rejects an unverified replacement even when ACP still lists models', async (t) => {
  const requests = await geminiCatalog(t);
  const directory = await temporary(t);
  const mock = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-gemini/tests/fixtures/mock-acp.mjs',
  );
  let invalidated = 0;
  const manager = createGeminiSetupManager({
    directory,
    localRuntime: true,
    invalidate: async () => {
      invalidated++;
    },
    discover: async () => ({ command: process.execPath, args: [mock, '--acp'], version: '0.73.0' }),
  });
  assert.equal((await manager.configure({ apiKey: 'original-key' }, true)).status, 'completed');
  for (const key of ['rejected-by-server', 'invalid-response', 'rejected-by-server']) {
    const result = await manager.configure({ apiKey: key }, true);
    assert.equal(result.status, 'failed');
    assert.equal(result.setup.maskedCredential, 'orig••••-key');
    assert.equal(result.setup.apiKeyVerified, true);
    assert.equal(result.setup.modelReady, false);
    assert.equal(await readSavedGeminiApiKey(directory), 'original-key');
    assert.equal(invalidated, 1);
  }
  assert.deepEqual(requests, [
    'original-key',
    'rejected-by-server',
    'invalid-response',
    'rejected-by-server',
  ]);
});

test('Gemini reports native sign-in and inference as unverified without a managed key', async (t) => {
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT_ID']) {
    const old = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (old !== undefined) process.env[name] = old;
      else delete process.env[name];
    });
  }
  const directory = await temporary(t);
  const manager = createGeminiSetupManager({
    directory,
    localRuntime: true,
    invalidate: async () => {},
    discover: async () => ({ command: process.execPath, args: [], version: '0.73.0' }),
  });
  const status = await manager.status('gemini', true);
  assert.equal(status.installed, true);
  assert.equal(status.maskedCredential, undefined);
  assert.equal(status.providerConfigured, undefined);
  assert.equal(status.apiKeyVerified, undefined);
  assert.equal(status.modelReady, false);
});

test('Gemini setup stores credentials in SecretStore, prioritizes saved key over env, enforces canManage, and caches probes', async (t) => {
  await geminiCatalog(t);
  const dir = await temporary(t);
  const countFile = join(dir, 'acp-invocations.txt');
  const mockAcp = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-gemini/tests/fixtures/mock-acp.mjs',
  );
  const countingWrapper = join(dir, 'counting-gemini.mjs');
  await writeFile(
    countingWrapper,
    `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(countFile)}, process.env.GEMINI_API_KEY + '|' + (process.env.GEMINI_CLI_AUTH_OVERRIDE ?? '') + '\\n');\nawait import(${JSON.stringify('file://' + mockAcp)});\n`,
  );

  const merged = await applyGeminiAuthEnvironment(
    { GEMINI_API_KEY: 'AIza-ambient-old' },
    dir,
    'AIza-saved-new',
  );
  assert.equal(merged.GEMINI_API_KEY, 'AIza-saved-new');
  assert.equal(merged.GEMINI_CLI_AUTH_OVERRIDE, 'gemini-api-key');

  const settingsPath = join(merged.GEMINI_CLI_HOME, '.gemini', 'settings.json');
  const settings = await readFile(settingsPath, 'utf8');
  assert.equal(JSON.parse(settings).security.auth.selectedType, 'gemini-api-key');
  assert.ok(!settings.includes('AIza'));
  const untouched = await applyGeminiAuthEnvironment(
    { GEMINI_API_KEY: 'AIza-ambient-old' },
    dir,
    undefined,
  );
  assert.equal(untouched.GEMINI_API_KEY, 'AIza-ambient-old');
  assert.equal(untouched.GEMINI_CLI_AUTH_OVERRIDE, undefined);

  let invalidated = 0;
  const manager = createGeminiSetupManager({
    directory: dir,
    discover: async () => ({
      command: process.execPath,
      args: [countingWrapper, '--acp'],
      version: '0.73.0',
    }),
    localRuntime: true,
    invalidate: async () => {
      invalidated += 1;
    },
  });

  await assert.rejects(() => manager.status('gemini', false), { code: 'forbidden' });
  await assert.rejects(() => manager.configure({ apiKey: 'AIza-test-123456' }, false), {
    code: 'forbidden',
  });

  const configured = await manager.configure({ apiKey: 'AIza-saved-secret-9999' }, true);
  assert.equal(configured.status, 'completed');
  assert.equal(configured.setup.apiKeyVerified, true);
  assert.equal(configured.setup.modelReady, false);
  assert.equal(configured.setup.maskedCredential, 'AIza••••9999');
  assert.equal(invalidated, 1);
  assert.equal(await readSavedGeminiApiKey(dir), 'AIza-saved-secret-9999');
  await assert.rejects(() => stat(join(dir, 'harnesses', 'gemini-credentials.json')));

  // Repeated GET status calls reuse the cached probe without spawning another ACP process.
  const s1 = await manager.status('gemini', true);
  const s2 = await manager.status('gemini', true);
  assert.equal(s1.apiKeyVerified, true);
  assert.equal(s2.apiKeyVerified, true);
  const lines = (await readFile(countFile, 'utf8')).trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(lines[0], 'AIza-saved-secret-9999|gemini-api-key');

  const cleared = await manager.configure({ clear: true }, true);
  assert.equal(cleared.status, 'completed');
  assert.equal(await readSavedGeminiApiKey(dir), undefined);
  assert.equal(invalidated, 2);
});

test('Gemini setup caches failed probes only briefly so transient errors recover automatically', async (t) => {
  await geminiCatalog(t);
  const dir = await temporary(t);
  const countFile = join(dir, 'probe-count.txt');
  const failFlag = join(dir, 'fail-flag');
  await writeFile(failFlag, 'fail');
  const mockAcp = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-gemini/tests/fixtures/mock-acp.mjs',
  );
  const flakyWrapper = join(dir, 'flaky-gemini.mjs');
  await writeFile(
    flakyWrapper,
    `import { appendFileSync, existsSync } from 'node:fs';\nappendFileSync(${JSON.stringify(countFile)}, '1\\n');\nif (existsSync(${JSON.stringify(failFlag)})) process.exit(1);\nawait import(${JSON.stringify('file://' + mockAcp)});\n`,
  );

  let currentTime = 1_000;
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'AIza-transient-test-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  });

  const manager = createGeminiSetupManager({
    directory: dir,
    discover: async () => ({
      command: process.execPath,
      args: [flakyWrapper, '--acp'],
      version: '0.73.0',
    }),
    localRuntime: true,
    invalidate: async () => {},
    failureProbeTtlMs: 10_000,
    now: () => currentTime,
  });

  // Initial failure returns apiKeyVerified: false and caches briefly within the failure TTL.
  assert.equal((await manager.status('gemini', true)).apiKeyVerified, false);
  currentTime += 5_000;
  assert.equal((await manager.status('gemini', true)).apiKeyVerified, false);
  assert.equal((await readFile(countFile, 'utf8')).trim().split('\n').length, 1);

  // Once the transient error clears and the failure TTL expires, the next status recovers cleanly.
  await rm(failFlag, { force: true });
  currentTime += 5_000;
  const recovered = await manager.status('gemini', true);
  assert.equal(recovered.apiKeyVerified, true);
  assert.equal(recovered.maskedCredential, undefined);
  assert.equal((await readFile(countFile, 'utf8')).trim().split('\n').length, 2);

  // Successful probes remain cached afterwards.
  currentTime += 60_000;
  assert.equal((await manager.status('gemini', true)).apiKeyVerified, true);
  assert.equal((await readFile(countFile, 'utf8')).trim().split('\n').length, 2);
});

test('Gemini setup rejected API key preserves prior OAuth config and saved credentials', async (t) => {
  await geminiCatalog(t);
  const dir = await temporary(t);
  const fakeHome = join(dir, 'home');
  const geminiDir = join(fakeHome, '.gemini');
  const settingsPath = join(geminiDir, 'settings.json');
  await mkdir(geminiDir, { recursive: true });
  const initialSettings =
    JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }, null, 2) + '\n';
  await writeFile(settingsPath, initialSettings);

  const prevHome = process.env.HOME;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.HOME = fakeHome;
  delete process.env.GEMINI_API_KEY;
  t.after(() => {
    process.env.HOME = prevHome;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  });

  const envLog = join(dir, 'env-log.txt');
  const mockAcp = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-gemini/tests/fixtures/mock-acp.mjs',
  );
  const authCheckWrapper = join(dir, 'auth-check-gemini.mjs');
  await writeFile(
    authCheckWrapper,
    `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(envLog)}, (process.env.GEMINI_API_KEY ?? '') + '|' + (process.env.GEMINI_CLI_AUTH_OVERRIDE ?? '') + '\\n');\nif (process.env.GEMINI_API_KEY === 'AIza-rejected-key') process.env.MOCK_ACP_AUTH_ERROR = '1';\nawait import(${JSON.stringify('file://' + mockAcp)});\n`,
  );

  const manager = createGeminiSetupManager({
    directory: dir,
    discover: async () => ({
      command: process.execPath,
      args: [authCheckWrapper, '--acp'],
      version: '0.73.0',
    }),
    localRuntime: true,
    invalidate: async () => {},
  });

  // Rejected key when unconfigured fails cleanly and leaves ~/.gemini/settings.json untouched.
  const firstReject = await manager.configure({ apiKey: 'AIza-rejected-key' }, true);
  assert.equal(firstReject.status, 'failed');
  assert.equal(firstReject.setup.providerConfigured, undefined);
  assert.equal(firstReject.setup.apiKeyVerified, undefined);
  assert.equal(firstReject.setup.modelReady, false);
  assert.equal(await readSavedGeminiApiKey(dir), undefined);
  assert.equal(await readFile(settingsPath, 'utf8'), initialSettings);

  // Saving a valid key succeeds, and a later rejected key preserves both the saved key and OAuth settings.
  const validSave = await manager.configure({ apiKey: 'AIza-valid-existing-9999' }, true);
  assert.equal(validSave.status, 'completed');
  assert.equal(validSave.setup.apiKeyVerified, true);

  const secondReject = await manager.configure({ apiKey: 'AIza-rejected-key' }, true);
  assert.equal(secondReject.status, 'failed');
  assert.equal(secondReject.setup.apiKeyVerified, true);
  assert.equal(await readSavedGeminiApiKey(dir), 'AIza-valid-existing-9999');
  assert.equal(await readFile(settingsPath, 'utf8'), initialSettings);
  assert.equal(
    JSON.parse(await readFile(settingsPath, 'utf8')).security.auth.selectedType,
    'oauth-personal',
  );

  const logLines = (await readFile(envLog, 'utf8')).trim().split('\n');
  assert.ok(logLines.includes('AIza-rejected-key|gemini-api-key'));
  assert.ok(logLines.includes('AIza-valid-existing-9999|gemini-api-key'));
});

test(
  'macOS login-shell PATH searches all directories for opencode before falling back to opencode2',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = await temporary(t);
    const empty = join(dir, 'empty');
    const first = join(dir, 'first');
    const second = join(dir, 'second');
    for (const bin of [empty, first, second]) await mkdir(bin, { recursive: true });
    const alias = join(first, cliName('opencode2'));
    const primary = join(second, cliName('opencode'));
    await writeFile(
      alias,
      await cliFixture("console.log(process.argv.includes('--version') ? '1.19.5' : 'serve')"),
      { mode: 0o700 },
    );
    await writeFile(
      primary,
      await cliFixture("console.log(process.argv.includes('--version') ? '1.19.6' : 'serve')"),
      { mode: 0o700 },
    );
    usePath(t, empty);
    const manager = createHarnessInstallations(
      dir,
      dir,
      {},
      { darwinLoginPathDirs: async () => [first, second] },
    );
    const found = await manager.discover('opencode', true);
    assert.equal(found?.command, primary);
    assert.equal(found?.version, '1.19.6');
  },
);

test('probe cache invalidates an expired positive entry when an unchanged executable stops passing', async (t) => {
  const dir = await temporary(t);
  const bin = join(dir, 'bin');
  await mkdir(bin, { recursive: true });
  const failFlag = join(dir, 'fail-flag');
  const countFile = join(dir, 'probe-count.txt');
  const wrapper = join(bin, cliName('opencode'));
  await writeFile(
    wrapper,
    await cliFixture(
      `const fs = require('node:fs');
if (process.argv.includes('--version')) fs.appendFileSync(${JSON.stringify(countFile)}, '1\\n');
if (fs.existsSync(${JSON.stringify(failFlag)})) process.exit(1);
console.log(process.argv.includes('--version') ? '1.19.6' : 'serve');`,
    ),
    { mode: 0o700 },
  );
  usePath(t, bin);
  let currentTime = 1_000;
  const manager = createHarnessInstallations(
    dir,
    dir,
    {},
    { now: () => currentTime, probeCacheTtlMs: 10_000 },
  );
  const readCount = async () =>
    (await readFile(countFile, 'utf8')).trim().split('\n').filter(Boolean).length;

  // Initial probe succeeds and caches within TTL.
  const initial = await manager.discover('opencode', true);
  assert.equal(initial?.command, wrapper);
  assert.equal(initial?.version, '1.19.6');
  assert.equal(await readCount(), 1);

  currentTime += 5_000;
  const cached = await manager.discover('opencode', true);
  assert.equal(cached?.version, '1.19.6');
  assert.equal(await readCount(), 1);

  // Break the unchanged executable's external dependency and advance past TTL.
  await writeFile(failFlag, 'broken');
  currentTime += 10_000;
  await manager.discover('opencode', true);
  // Wait for the background refresh triggered on expiry to observe the failure and evict the entry.
  for (let i = 0; i < 100 && (await readCount()) < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok((await readCount()) >= 2);

  // After the failed refresh, discovery must no longer report the runtime as ready.
  const afterFailure = await manager.discover('opencode', true);
  assert.equal(afterFailure, undefined);

  // Once the dependency recovers, discovery succeeds again.
  await rm(failFlag, { force: true });
  const recovered = await manager.discover('opencode', true);
  assert.equal(recovered?.command, wrapper);
  assert.equal(recovered?.version, '1.19.6');
});

test('Kimi managed installation reuses PATH before managed entry and tracks local auth file revisions', async (t) => {
  const dir = await temporary(t);
  usePath(t, dir);
  const impostor = join(dir, cliName('kimi'));
  await writeFile(impostor, await cliFixture("console.log('2.11.0')"), { mode: 0o700 });
  assert.equal(await probeHarness('kimi', { command: impostor, args: [] }), undefined);

  const mockKimi = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-kimi/tests/fixtures/mock-acp.mjs',
  );
  assert.equal(
    await probeHarness('kimi', { command: process.execPath, args: [mockKimi] }),
    '2.10.2',
  );

  const managedBinary = join(
    dir,
    'harnesses/tools/kimi-2.11.0-managed',
    process.platform === 'win32' ? 'kimi.exe' : 'kimi',
  );
  await mkdir(dirname(managedBinary), { recursive: true });
  await writeFile(
    managedBinary,
    await cliFixture(
      `process.env.MOCK_KIMI_VERSION = '2.11.0'; import(${JSON.stringify(pathToFileURL(mockKimi).href)})`,
    ),
    { mode: 0o700 },
  );

  // Verify standalone release metadata for all supported platforms uses code.kimi.com + SHA-256.
  for (const target of [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64',
    'linux-x64',
    'windows-arm64',
    'windows-x64',
  ]) {
    const release = kimiRelease(target);
    assert.ok(release.url.startsWith('https://code.kimi.com/kimi-code/binaries/2.11.0/'));
    assert.match(release.sha256, /^[a-f0-9]{64}$/);
    assert.equal(release.binary, target.startsWith('windows-') ? 'kimi.exe' : 'kimi');
  }
  assert.throws(() => kimiRelease('freebsd-x64'), /harness_install_unsupported/);

  const manager = createHarnessInstallations(dir, dir);
  assert.deepEqual(manager.installPlans().kimi, {
    version: '2.11.0',
    estimatedBytes: 61_957_754,
    privateNode: false,
  });
  const expectedManaged = { command: managedBinary, args: [], version: '2.11.0' };
  assert.deepEqual(await manager.discover('kimi', true), expectedManaged);
  const installing = manager.install('kimi');
  assert.equal(manager.install('kimi'), installing);
  assert.deepEqual(await installing, expectedManaged);

  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(distributionRoot, 'dist/desktop.js'), 'inspect-onboarding-harnesses', dir, dir],
    { env: { ...process.env, HOME: dir, USERPROFILE: dir, PATH: dir } },
  );
  const early = JSON.parse(stdout);
  assert.equal(early.kimi, true);
  assert.equal(early.kimiLoginCommand, kimiLoginCommand(expectedManaged));

  // External PATH entry takes precedence over the managed installation.
  const externalCli = await cliFixture(
    `process.env.MOCK_KIMI_VERSION = '2.11.0'; import(${JSON.stringify(pathToFileURL(mockKimi).href)})`,
  );
  await writeFile(impostor, externalCli, { mode: 0o700 });
  assert.deepEqual(await manager.discover('kimi', true), {
    command: impostor,
    args: [],
    version: '2.11.0',
  });
  assert.deepEqual(await manager.install('kimi'), {
    command: impostor,
    args: [],
    version: '2.11.0',
  });

  // acpEntryIdentity tracks local Kimi credential revisions so Recheck sees external kimi login updates.
  const kimiHome = join(dir, '.kimi-code');
  const credFile = join(kimiHome, 'credentials', 'kimi-code.json');
  const env = { HOME: dir, USERPROFILE: dir, KIMI_CODE_HOME: kimiHome };
  const idBefore = await acpEntryIdentity(expectedManaged, { kind: 'kimi', env });
  await mkdir(dirname(credFile), { recursive: true });
  await writeFile(credFile, JSON.stringify({ access_token: 'tok-1' }));
  const idAfterFirst = await acpEntryIdentity(expectedManaged, { kind: 'kimi', env });
  assert.notEqual(idAfterFirst, idBefore);
  await delay(20);
  await writeFile(credFile, JSON.stringify({ access_token: 'tok-2-longer' }));
  const idAfterUpdate = await acpEntryIdentity(expectedManaged, { kind: 'kimi', env });
  assert.notEqual(idAfterUpdate, idAfterFirst);
  await writeFile(join(kimiHome, 'config.json'), '{"provider":"test"}');
  assert.notEqual(await acpEntryIdentity(expectedManaged, { kind: 'kimi', env }), idAfterUpdate);
});

test('Kimi setup manager runs browser sign-in with cancellation, invalidation, and credential probing', async (t) => {
  const dir = await temporary(t);
  const kimiHome = join(dir, '.kimi-code');
  const credFile = join(kimiHome, 'credentials', 'kimi-code.json');
  const waitFlag = join(dir, 'hold-login');
  await writeFile(waitFlag, 'hold');

  const prevHome = process.env.HOME;
  const prevKimiHome = process.env.KIMI_CODE_HOME;
  const prevShare = process.env.KIMI_SHARE_DIR;
  const prevApiKey = process.env.KIMI_API_KEY;
  process.env.HOME = dir;
  process.env.KIMI_CODE_HOME = kimiHome;
  process.env.KIMI_SHARE_DIR = join(dir, '.kimi');
  delete process.env.KIMI_API_KEY;
  t.after(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevKimiHome === undefined) delete process.env.KIMI_CODE_HOME;
    else process.env.KIMI_CODE_HOME = prevKimiHome;
    if (prevShare === undefined) delete process.env.KIMI_SHARE_DIR;
    else process.env.KIMI_SHARE_DIR = prevShare;
    if (prevApiKey === undefined) delete process.env.KIMI_API_KEY;
    else process.env.KIMI_API_KEY = prevApiKey;
  });

  const mockKimi = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../packages/harness-driver-kimi/tests/fixtures/mock-acp.mjs',
  );
  const regionLog = join(dir, 'region-log.txt');
  const wrapper = join(dir, 'kimi-login-wrapper.mjs');
  await writeFile(
    wrapper,
    `import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const credFile = ${JSON.stringify(credFile)};
const waitFlag = ${JSON.stringify(waitFlag)};
const regionLog = ${JSON.stringify(regionLog)};
if (process.argv[2] === 'login') {
  if (existsSync(waitFlag + '.fail')) process.exit(1);
  if (existsSync(waitFlag + '.pause')) {
    writeFileSync(waitFlag + '.pid', String(process.pid));
    await new Promise((resolve) => setTimeout(resolve, 30000));
  }
  const idx = process.argv.indexOf('--region');
  const region = idx >= 0 ? process.argv[idx + 1] : 'mainland-cn';
  appendFileSync(regionLog, region + '\\n');
  const code = region === 'global' ? 'GLOB-1234' : 'ABCD-EFGH';
  const host = region === 'global' ? 'auth.kimi.ai' : 'auth.kimi.com';
  process.stderr.write(
    \`\\nOpening browser for Kimi device login: https://\${host}/activate?user_code=\${code}\\n\` +
    \`If the browser did not open, paste the URL above and enter code: \${code.slice(0,4)}\`,
  );
  await new Promise((resolve) => setTimeout(resolve, 25));
  process.stderr.write(
    \`\${code.slice(4)}\\n\` +
    \`Code expires in 1800s.\\nWaiting for authorization to complete…\\n\`,
  );
  while (existsSync(waitFlag)) {
    await new Promise((r) => setTimeout(r, 40));
  }
  mkdirSync(dirname(credFile), { recursive: true });
  writeFileSync(credFile, JSON.stringify({ access_token: 'oauth-token', region }));
  process.exit(0);
}
process.env.MOCK_KIMI_REQUIRE_CREDENTIAL_FILE = '1';
await import(${JSON.stringify(pathToFileURL(mockKimi).href)});
`,
  );

  // Verify ANSI-safe stderr device-code parser accepts HTTPS URLs and ignores non-HTTPS URLs.
  assert.deepEqual(
    parseKimiLoginDeviceCode(
      '\x1b[36mOpening browser for Kimi device login: https://auth.kimi.ai/activate?user_code=GLOB-1234\x1b[0m\n' +
        'If the browser did not open, paste the URL above and enter code: glob-1234\n',
    ),
    {
      verificationUrl: 'https://auth.kimi.ai/activate?user_code=GLOB-1234',
      userCode: 'GLOB-1234',
    },
  );
  assert.deepEqual(
    parseKimiLoginDeviceCode('Opening: http://insecure.example/auth\nenter code: SAFE-9999\n'),
    { userCode: 'SAFE-9999' },
  );

  let invalidated = 0;
  const setup = createKimiSetupManager({
    discover: async () => ({ command: process.execPath, args: [wrapper], version: '2.11.0' }),
    localRuntime: true,
    invalidate: async () => {
      invalidated += 1;
    },
  });
  t.after(() => setup.dispose());

  const initial = await setup.status(true);
  assert.equal(initial.installed, true);
  assert.equal(initial.providerConfigured, false);
  assert.equal(initial.modelReady, false);
  assert.equal(initial.actionPending, false);
  assert.equal(initial.region, 'mainland-cn');

  // Cancel synchronously, before the default region has even been read.
  const starting = setup.start();
  await setup.cancel();
  assert.equal((await starting).status, 'cancelled');
  await assert.rejects(readFile(regionLog), { code: 'ENOENT' });
  assert.equal((await setup.start(false)).status, 'failed');

  // A child can already exist while the start request is still awaiting device details.
  await writeFile(waitFlag + '.pause', '');
  const awaitingCode = setup.start(true, 'global');
  await t.waitFor(
    async () => {
      await stat(waitFlag + '.pid');
    },
    { timeout: 5000 },
  );
  const pid = Number(await readFile(waitFlag + '.pid', 'utf8'));
  await rm(waitFlag + '.pause');
  const stopping = setup.cancel();
  const restarting = setup.start(true, 'global');
  await stopping;
  assert.equal((await awaitingCode).status, 'cancelled');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal((await restarting).setup.userCode, 'GLOB-1234');
  await setup.cancel();

  await writeFile(waitFlag + '.fail', '');
  const failed = await setup.start(true, 'global');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.setup.actionPending, false);
  await rm(waitFlag + '.fail');

  // Start global browser login while waitFlag holds the process open: parses URL/code, then cancels.
  const started = await setup.start(true, 'global');
  assert.equal(started.status, 'started');
  assert.equal(started.setup.actionPending, true);
  assert.equal(started.setup.region, 'global');
  assert.equal(started.setup.verificationUrl, 'https://auth.kimi.ai/activate?user_code=GLOB-1234');
  assert.equal(started.setup.userCode, 'GLOB-1234');
  assert.match(started.setup.commandHint ?? '', /--region global/);

  const repeated = await setup.start(true, 'global');
  assert.equal(repeated.setup.userCode, 'GLOB-1234');
  assert.equal((await setup.cancel(false)).status, 'failed');
  const restricted = await setup.status(false);
  assert.equal(restricted.actionPending, true);
  assert.equal(restricted.verificationUrl, undefined);
  assert.equal(restricted.userCode, undefined);
  const cancelled = await setup.cancel(true);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.setup.actionPending, false);
  assert.equal(cancelled.setup.verificationUrl, undefined);
  assert.equal(cancelled.setup.userCode, undefined);
  assert.equal(cancelled.setup.modelReady, false);

  assert.equal((await setup.start(true, 'global')).status, 'started');
  const switched = await setup.start(true, 'mainland-cn');
  assert.equal(switched.setup.userCode, 'ABCD-EFGH');
  await setup.cancel();

  // Allow login to finish and verify immediate invalidation + model readiness + cleared device code.
  await rm(waitFlag, { force: true });
  const completed = await setup.start(true, 'mainland-cn');
  for (let i = 0; i < 50 && (await setup.status(true)).actionPending; i++) {
    await delay(40);
  }
  const finalStatus = completed.status === 'completed' ? completed.setup : await setup.status(true);
  assert.equal(finalStatus.providerConfigured, true);
  assert.equal(finalStatus.modelReady, true);
  assert.equal(finalStatus.actionPending, false);
  assert.equal(finalStatus.verificationUrl, undefined);
  assert.equal(finalStatus.userCode, undefined);
  assert.ok(invalidated >= 1);
  assert.deepEqual((await readFile(regionLog, 'utf8')).trim().split('\n'), [
    'global',
    'global',
    'global',
    'mainland-cn',
    'mainland-cn',
  ]);
  await writeFile(waitFlag, 'hold');
  assert.equal((await setup.start()).status, 'started');
  await setup.dispose();
  assert.equal((await setup.status()).actionPending, false);
  assert.equal((await setup.start()).status, 'failed');
});
