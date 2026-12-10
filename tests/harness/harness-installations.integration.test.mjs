import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  createHarnessInstallations,
  probeHarness,
  probeHarnessVersion,
} from '../../apps/runtime-service/dist/install/harness-tools.js';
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

function acpPeer(name, version, trace) {
  return cliFixture(`
    if (process.argv.includes('--version')) {
      console.log(${JSON.stringify(version)});
    } else if (process.argv.includes('acp')) {
      require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const request = JSON.parse(line);
        if (request.method !== 'initialize') process.exit(1);
        require('node:fs').appendFileSync(${JSON.stringify(trace)}, 'initialize\\n');
        console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {
          protocolVersion: 1, agentInfo: { name: ${JSON.stringify(name)}, version: '1.0.0' },
          agentCapabilities: { loadSession: true }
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

test('discovery reuses an earlier managed CLI and keeps Runtime credentials out of probes', async (t) => {
  const dir = await temporary(t);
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
  const entry = await manager.discover('opencode');
  assert.deepEqual(entry, { command, args: [], version: '1.19.4' });
  assert.deepEqual(await manager.install('opencode'), entry);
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

test('Claude Code discovery requires a stream-json control handshake', async (t) => {
  const dir = await temporary(t);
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
});
