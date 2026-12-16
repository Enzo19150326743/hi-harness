import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { distributionRoot } from '../../scripts/dev/distribution.mjs';
import {
  createHarnessInstallations,
  probeHarness,
  probeHarnessVersion,
} from '../../apps/runtime-service/dist/install/harness-tools.js';
import {
  applyGeminiAuthEnvironment,
  createGeminiSetupManager,
  readSavedGeminiApiKey,
  saveGeminiApiKey,
  geminiLaunch,
} from '../../apps/runtime-service/dist/install/gemini-setup.js';
import { provisionBundledCodex } from '../../apps/runtime-service/dist/install/codex.js';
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

function acpPeer(name, version, trace, agentVersion = '1.0.0') {
  return cliFixture(`
    if (process.argv.includes('--version')) {
      console.log(${JSON.stringify(version)});
    } else if (process.argv.includes('acp')) {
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
  `);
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
  assert.deepEqual(await manager.discover('dsh', true), expected);
  await writeFile(trace, '');
  const result = await Promise.all([manager.install('dsh'), manager.install('dsh')]);
  assert.deepEqual(result, [expected, expected]);
  assert.equal(await readFile(trace, 'utf8'), 'initialize\n');
});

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
